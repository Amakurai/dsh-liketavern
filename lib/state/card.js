/**
 * SillyTavern 角色卡解析。
 * 支持 PNG 内嵌 tEXt / zTXt / iTXt（关键字 chara / ccv3）与纯 JSON 卡，统一归一化为 CharacterCard。
 * 零第三方依赖：PNG chunk 遍历手写实现；读取不校验 CRC，写出时补 CRC 以便其它工具能打开。
 * 第三方卡文件不可信且全部在主进程同步解析：导入入口设字节数硬上限，
 * zTXt/iTXt 解压设输出上限（压缩炸弹防御），超限一律抛 CardParseError。
 */
import { Buffer } from 'node:buffer';
import { crc32, inflateSync } from 'node:zlib';
import { characterDataExtras, hasWrappedCardRawData, isKnownCharacterDataKey, MODELED_CHARACTER_DATA_KEYS } from '../core/characterData.js';
import { extractEmbeddedCardCustomCss, stripEmbeddedCardCustomCss } from '../core/cardCss.js';
import { exportCharacterBook, isSpecCharacterBook, parseLorebook } from './lorebook.js';
import { MAX_CARD_PNG_BYTES } from '../core/cardLimits.js';
import { isRecord } from '../core/guards.js';
import { setOwnField } from '../core/objectSafety.js';
import { toNum, toNumOrNull } from './coerce.js';
/** 角色卡解析失败时抛出，消息使用中文。 */
export class CardParseError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CardParseError';
    }
}
/** PNG 文件签名（8 字节固定魔数）。 */
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// ---------------------------------------------------------------------------
// 导入硬上限（常量只在本文件内部消化，不进公共契约）
// ---------------------------------------------------------------------------
/** 卡 JSON 文本字符数上限（PNG 内嵌 base64 解码后与独立 JSON 卡共用）：纯文本字段，正常卡 <1MB。 */
const MAX_CARD_JSON_CHARS = 8 * 1024 * 1024;
/**
 * zTXt/iTXt 解压输出上限：deflate 极端膨胀比约 1000:1，无输出上限时几十 KB 的
 * 压缩炸弹即可在主进程膨胀出几百 MB、直接耗尽内存。正常卡 JSON（base64 文本）远低于 4MB。
 * 整张 PNG 另设累计解压上限（2 × 单块上限 = 8MB），允许合法双块（chara + ccv3）同时存在，
 * 同时阻止攻击者拆分多块绕过单块上限。
 */
const MAX_INFLATE_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_INFLATE_OUTPUT_BYTES = 2 * MAX_INFLATE_OUTPUT_BYTES;
/** DEFLATE 理论最大膨胀比（1032:1），用于损坏块在尾部校验失败时保守扣减累计解压预算。 */
const MAX_DEFLATE_EXPANSION_RATIO = 1032;
/** 空输出或极短损坏块的最低预算扣减，防止海量空压缩块在主线程堆积同步解压。 */
const MIN_EMPTY_OR_FAILED_INFLATE_CHARGE = 4096;
/** 字段容错转 string：数字/布尔转字符串，对象 JSON.stringify，null/undefined → ''。 */
function toStr(value) {
    if (typeof value === 'string')
        return value;
    if (typeof value === 'number' || typeof value === 'boolean')
        return String(value);
    if (value === null || value === undefined)
        return '';
    try {
        return JSON.stringify(value);
    }
    catch {
        return '';
    }
}
/** 字段容错转 string[]：非数组一律 []，元素逐个走 toStr。 */
function toStrArr(value) {
    return Array.isArray(value) ? value.map(toStr) : [];
}
/** spec 判定：json.spec 优先，其次 PNG chunk 关键字 hint，再按 data 包装/顶层平铺推断。 */
function detectSpec(obj, hint) {
    const spec = obj.spec;
    if (spec === 'chara_card_v2' || spec === 'chara_card_v3' || spec === 'chara_card_v1')
        return spec;
    if (hint !== null)
        return hint;
    if (isRecord(obj.data))
        return 'chara_card_v2';
    return 'chara_card_v1';
}
/**
 * character_book → LorebookFile。
 * 兼容：对象（entries 为数组或 map）、顶层即为条目数组、JSON 字符串。
 */
export function normalizeBook(value) {
    if (value === null || value === undefined || value === '')
        return null;
    if (typeof value === 'string') {
        try {
            return normalizeBook(JSON.parse(value));
        }
        catch {
            return null;
        }
    }
    if (Array.isArray(value)) {
        if (value.length === 0)
            return null;
        return { entries: value, raw: { entries: value } };
    }
    if (!isRecord(value))
        return null;
    const rawEntries = value.entries;
    let entries;
    if (Array.isArray(rawEntries))
        entries = rawEntries;
    else if (isRecord(rawEntries))
        entries = Object.values(rawEntries);
    else
        entries = [];
    // 空壳（无条目且无书名）视为没有内嵌书，避免 UI 误报
    if (entries.length === 0 && typeof value.name !== 'string')
        return null;
    const book = { entries, raw: value };
    if (typeof value.name === 'string')
        book.name = value.name;
    return book;
}
/**
 * 归一化第三方角色卡 / 预设的 regex_scripts 单项：
 * 过滤非对象，按 core/regex 同口径容错规整字段，避免畸形项在编译或存储校验时崩溃；
 * 字段全部合规时按写时复制保留原对象引用，不破坏上游按引用去重（如兼容报告）。
 */
export function normalizeCardRegexScript(raw) {
    if (!isRecord(raw))
        return null;
    let out = null;
    const draft = () => (out ??= { ...raw });
    for (const field of ['id', 'scriptName', 'findRegex', 'replaceString']) {
        if (!Object.hasOwn(raw, field))
            continue;
        const value = raw[field];
        if (typeof value === 'string')
            continue;
        if (typeof value === 'number' || typeof value === 'boolean')
            draft()[field] = String(value);
        else
            delete draft()[field];
    }
    for (const field of ['trimStrings', 'trimStringsRegex']) {
        if (!Object.hasOwn(raw, field))
            continue;
        const value = raw[field];
        if (Array.isArray(value)) {
            if (value.some((item) => typeof item !== 'string')) {
                draft()[field] = value.filter((item) => typeof item === 'string');
            }
        }
        else {
            delete draft()[field];
        }
    }
    if (Object.hasOwn(raw, 'placement')) {
        const value = raw.placement;
        if (Array.isArray(value)) {
            if (value.some((item) => typeof item !== 'number' || !Number.isInteger(item))) {
                draft().placement = value
                    .map((item) => (typeof item === 'number' ? item : typeof item === 'string' && item.trim() !== '' ? Number(item) : Number.NaN))
                    .filter((n) => Number.isInteger(n));
            }
        }
        else {
            delete draft().placement;
        }
    }
    for (const field of ['disabled', 'markdownOnly', 'promptOnly', 'runOnEdit']) {
        if (!Object.hasOwn(raw, field))
            continue;
        const value = raw[field];
        if (typeof value === 'boolean')
            continue;
        if (value === 0 || value === 1)
            draft()[field] = value === 1;
        else if (value === 'true' || value === 'false')
            draft()[field] = value === 'true';
        else
            delete draft()[field];
    }
    if (Object.hasOwn(raw, 'substituteRegex')) {
        const value = raw.substituteRegex;
        if (value === undefined) {
            delete draft().substituteRegex;
        }
        else {
            const n = typeof value === 'number' && Number.isFinite(value) ? value : Number(value);
            const normalized = n === 1 || n === 2 ? n : 0;
            if (value !== normalized)
                draft().substituteRegex = normalized;
        }
    }
    for (const field of ['minDepth', 'maxDepth']) {
        if (!Object.hasOwn(raw, field))
            continue;
        const value = raw[field];
        if (value === undefined) {
            delete draft()[field];
        }
        else {
            const normalized = toNumOrNull(value);
            if (!Object.is(value, normalized))
                draft()[field] = normalized;
        }
    }
    return (out ?? raw);
}
/** 从 data / 顶层 / extensions 挑出 regex_scripts（V3 卡常放在 extensions 里）。 */
export function pickRegexScripts(json, data) {
    const dataExt = isRecord(data.extensions) ? data.extensions : null;
    const jsonExt = isRecord(json.extensions) ? json.extensions : null;
    const candidates = [
        data.regex_scripts,
        json.regex_scripts,
        dataExt?.regex_scripts,
        dataExt?.regexScripts,
        jsonExt?.regex_scripts,
        jsonExt?.regexScripts,
    ];
    for (const c of candidates) {
        if (Array.isArray(c) && c.length > 0) {
            const normalized = c.map(normalizeCardRegexScript).filter((item) => item !== null);
            if (normalized.length > 0)
                return normalized;
        }
    }
    return [];
}
/** 已落盘的归一化卡也可能 regexScripts 为空，从 raw / extensions 补回。 */
export function regexScriptsOf(card) {
    if (Array.isArray(card.regexScripts) && card.regexScripts.length > 0)
        return card.regexScripts;
    const raw = isRecord(card.raw) ? card.raw : {};
    const data = isRecord(raw.data) ? raw.data : {};
    const fromRaw = pickRegexScripts(raw, data);
    if (fromRaw.length > 0)
        return fromRaw;
    const ext = isRecord(card.extensions) ? card.extensions : {};
    return pickRegexScripts({ extensions: ext }, ext);
}
/** 从 V1/V2/V3 JSON 各常见落点挑出内嵌世界书（data / 顶层 / lorebook / extensions）。 */
function pickCharacterBook(json, data) {
    const ext = isRecord(data.extensions) ? data.extensions : isRecord(json.extensions) ? json.extensions : null;
    const candidates = [
        data.character_book,
        json.character_book,
        data.lorebook,
        json.lorebook,
        data.characterBook,
        json.characterBook,
        ext?.character_book,
        ext?.characterBook,
        ext?.world,
    ];
    for (const c of candidates) {
        const book = normalizeBook(c);
        if (book && book.entries.length > 0)
            return book;
    }
    return null;
}
const DIRECT_BOOK_KEYS = ['character_book', 'lorebook', 'characterBook'];
const EXTENSION_BOOK_KEYS = ['character_book', 'characterBook', 'world'];
/** 仅判定解析器会当作有效内嵌书的非空值，不误删同名的其它厂商扩展。 */
function isEmbeddedBook(value) {
    return (normalizeBook(value)?.entries.length ?? 0) > 0;
}
/** 清理 V1/V2/V3 顶层或 data 直接字段中的世界书落点，不触碰 extensions。 */
function stripDirectBooks(input) {
    const output = { ...input };
    for (const key of DIRECT_BOOK_KEYS) {
        if (isEmbeddedBook(input[key]))
            delete output[key];
    }
    return output;
}
/** 仅清理 pickCharacterBook 实际采用的 extensions 来源中三个受支持的键。 */
function stripExtensionBooks(input) {
    const output = { ...input };
    for (const key of EXTENSION_BOOK_KEYS) {
        if (isEmbeddedBook(input[key]))
            delete output[key];
    }
    return output;
}
function stripRawCharacterBooks(value) {
    if (!isRecord(value))
        return value;
    const hasWrappedData = detectSpec(value, null) !== 'chara_card_v1' && isRecord(value.data);
    const rawData = hasWrappedData ? value.data : value;
    const root = stripDirectBooks(value);
    const data = hasWrappedData ? stripDirectBooks(rawData) : root;
    // 用户明确选择“不导入世界书”时，连被 data.extensions 遮蔽的顶层兼容落点也清理，
    // 避免换一个读取器后又把同一 PNG/JSON 中的书识别出来；不支持的 extensions.lorebook 保留。
    if (isRecord(value.extensions))
        root.extensions = stripExtensionBooks(value.extensions);
    if (isRecord(rawData.extensions))
        data.extensions = stripExtensionBooks(rawData.extensions);
    if (hasWrappedData)
        root.data = data;
    return root;
}
/**
 * 用户拒绝导入内嵌世界书时的纯函数清洗：运行字段、兼容镜像和 raw 原文一起清除。
 * raw 仍保留未知 V3 字段与其它 extensions，不原地修改预检得到的卡对象。
 */
export function withoutEmbeddedCharacterBook(card) {
    const extensions = { ...card.extensions };
    const raw = isRecord(card.raw) ? card.raw : null;
    if (raw) {
        const rawData = hasWrappedCardRawData(card.spec, raw) ? raw.data : raw;
        const directKeys = new Set(Object.keys(rawData));
        const extensionSource = isRecord(rawData.extensions) ? rawData.extensions
            : rawData !== raw && isRecord(raw.extensions) ? raw.extensions : null;
        // 旧版曾把直接别名镜像进 extensions；删除镜像后，data.extensions.lorebook
        // 不在解析器支持列表中，若原本存在必须恢复为厂商扩展。
        for (const key of ['lorebook', 'characterBook']) {
            if (!isEmbeddedBook(rawData[key]) || !isEmbeddedBook(extensions[key]))
                continue;
            if (key === 'lorebook' && isRecord(rawData.extensions) && Object.hasOwn(rawData.extensions, key)) {
                extensions[key] = rawData.extensions[key];
            }
            else
                delete extensions[key];
        }
        for (const key of EXTENSION_BOOK_KEYS) {
            if (!extensionSource || !isEmbeddedBook(extensionSource[key]))
                continue;
            // data.world 会在归一化时覆盖同名 extensions.world，但它本身不是世界书落点。
            if (key === 'world' && directKeys.has('world'))
                continue;
            if (isEmbeddedBook(extensions[key]))
                delete extensions[key];
        }
    }
    else {
        // 无 raw 的手工/旧卡无法追溯镜像来源；只清理解析器明确支持的扩展键。
        for (const key of EXTENSION_BOOK_KEYS)
            if (isEmbeddedBook(extensions[key]))
                delete extensions[key];
    }
    return { ...card, characterBook: null, extensions, raw: stripRawCharacterBooks(card.raw) };
}
/** 归一化 depth_prompt：depth 强制为非负安全整数，role 限定为 system/user/assistant。 */
function normalizeDepthPrompt(raw) {
    if (!isRecord(raw))
        return null;
    const prompt = toStr(raw.prompt);
    if (!prompt.trim())
        return null;
    const numeric = toNum(raw.depth, 4);
    const rounded = Math.round(numeric);
    const depth = Number.isSafeInteger(rounded) && rounded >= 0
        ? (rounded || 0)
        : rounded > Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : 0;
    const roleRaw = raw.role;
    let role = 'system';
    if (roleRaw === 'user' || roleRaw === 1 || roleRaw === '1')
        role = 'user';
    else if (roleRaw === 'assistant' || roleRaw === 2 || roleRaw === '2')
        role = 'assistant';
    return { prompt, depth, role };
}
function parseDepthPrompt(ext) {
    return normalizeDepthPrompt(ext.depth_prompt);
}
/**
 * 工作区 card.json 的 UTF-8 字节上限，写入侧与 doctor/backup 共用，保证「运行时写得出，诊断读得进」。
 * 推导：导入闸 MAX_CARD_JSON_CHARS 按紧凑 JSON 的 UTF-16 码元计，每码元 UTF-8 至多 3 字节
 * （代理对 2 码元 → 4 字节），单份卡数据 ≤ 24 MiB；card.json 同时保存 raw、归一化字段与
 * characterBook（entries 与 raw 各序列化一次），世界书文本最多出现 3 份 → ≤ 72 MiB；
 * 再加 2 空格缩进与换行（随嵌套深度增长）取 128 MiB。世界书、脚本库等编辑可使 card.json
 * 超出导入时体积，故所有写入都经 serializeStoredCard 执行同一上限，超限在任何写入前明确拒绝。
 */
export const MAX_STORED_CARD_JSON_BYTES = 128 * 1024 * 1024;
/** 序列化待落盘的 card.json（剔除 pngBytes 后的卡）；超出 MAX_STORED_CARD_JSON_BYTES 抛错。 */
export function serializeStoredCard(cardJson) {
    const text = JSON.stringify(cardJson, null, 2) + '\n';
    if (Buffer.byteLength(text, 'utf8') > MAX_STORED_CARD_JSON_BYTES) {
        throw new CardParseError(`角色卡数据超过存储上限（${MAX_STORED_CARD_JSON_BYTES / 1024 / 1024}MB），未写入`);
    }
    return text;
}
/** 单张角色卡默认绑定的公共库世界书数量上限（与会话绑定附加世界书上限对齐）。 */
export const MAX_CHARACTER_BOUND_LOREBOOKS = 64;
/** 归一化角色卡默认绑定的公共库世界书 ID 列表；strict=true 用于写路径校验，非法即抛错。 */
export function normalizeBoundLorebookIds(value, strict = false) {
    if (value === undefined || value === null)
        return [];
    if (!Array.isArray(value)) {
        if (strict)
            throw new CardParseError('角色绑定世界书列表必须是字符串数组');
        return [];
    }
    const out = [];
    const seen = new Set();
    for (const item of value) {
        if (typeof item !== 'string') {
            if (strict)
                throw new CardParseError('角色绑定世界书 ID 必须是非空字符串');
            continue;
        }
        const id = item.trim();
        if (!id) {
            if (strict)
                throw new CardParseError('角色绑定世界书 ID 不能为空');
            continue;
        }
        if (seen.has(id))
            continue;
        seen.add(id);
        out.push(id);
        if (out.length > MAX_CHARACTER_BOUND_LOREBOOKS) {
            if (strict)
                throw new CardParseError(`角色绑定世界书数量超过上限（最多 ${MAX_CHARACTER_BOUND_LOREBOOKS} 本）`);
            return out.slice(0, MAX_CHARACTER_BOUND_LOREBOOKS);
        }
    }
    return out;
}
/** 提取导入角色卡扩展中的世界书绑定线索（dsh_tavern.boundLorebookIds 与 ST 字符串 extensions.world）。 */
export function extractCardExtensionLorebookHints(card) {
    const hints = [];
    const seen = new Set();
    const push = (raw) => {
        if (typeof raw !== 'string')
            return;
        const id = raw.trim();
        if (!id || seen.has(id))
            return;
        seen.add(id);
        hints.push(id);
    };
    for (const id of card.boundLorebookIds ?? [])
        push(id);
    const dsh = card.extensions.dsh_tavern;
    if (isRecord(dsh) && Array.isArray(dsh.boundLorebookIds)) {
        for (const id of dsh.boundLorebookIds)
            push(id);
    }
    // SillyTavern V2/V3 规范：extensions.world 为字符串时表示该角色卡关联的外部世界书名称。
    if (typeof card.extensions.world === 'string')
        push(card.extensions.world);
    return hints.slice(0, MAX_CHARACTER_BOUND_LOREBOOKS);
}
function stripDshTransientExtension(ext) {
    const withoutCss = stripEmbeddedCardCustomCss(ext);
    const dsh = withoutCss.dsh_tavern;
    if (!isRecord(dsh) || !('boundLorebookIds' in dsh))
        return withoutCss;
    const nextDsh = { ...dsh };
    delete nextDsh.boundLorebookIds;
    const next = { ...withoutCss };
    if (Object.keys(nextDsh).length === 0)
        delete next.dsh_tavern;
    else
        next.dsh_tavern = nextDsh;
    return next;
}
function stripRawDshTransientFields(raw, spec) {
    if (!isRecord(raw))
        return raw;
    const hasWrapped = hasWrappedCardRawData(spec, raw);
    const nextRootExt = isRecord(raw.extensions) ? stripDshTransientExtension(raw.extensions) : raw.extensions;
    const nextDataExt = hasWrapped && isRecord(raw.data.extensions) ? stripDshTransientExtension(raw.data.extensions) : undefined;
    const rootChanged = nextRootExt !== raw.extensions;
    const dataChanged = hasWrapped && isRecord(raw.data.extensions) && nextDataExt !== raw.data.extensions;
    if (!rootChanged && !dataChanged)
        return raw;
    const root = { ...raw };
    if (rootChanged)
        root.extensions = nextRootExt;
    if (dataChanged && hasWrapped) {
        root.data = { ...raw.data, extensions: nextDataExt };
    }
    return root;
}
/**
 * 剥离导入卡中的 dsh_tavern 传输扩展（customCss 与 boundLorebookIds）：
 * - customCss 提取出来单独写入 assets/custom.css，绝不存入 card.json；
 * - boundLorebookIds 归入顶层归一化字段，避免污染 extensions/raw 触发不必要的 standing 缓存失效。
 */
export function stripCardDshTransientFields(card) {
    const customCss = extractEmbeddedCardCustomCss(card.extensions);
    const extensions = stripDshTransientExtension(card.extensions);
    const raw = stripRawDshTransientFields(card.raw, card.spec);
    if (extensions === card.extensions && raw === card.raw) {
        return { card, customCss };
    }
    return {
        card: { ...card, extensions, raw },
        customCss,
    };
}
/** 工作区 card.json 是归一化卡；旧文件可能只有 extensions.depth_prompt 或最小字段集合。 */
export function hydrateStoredCard(record) {
    const ext = isRecord(record.extensions) ? { ...record.extensions } : {};
    const spec = record.spec === 'chara_card_v1' || record.spec === 'chara_card_v2' || record.spec === 'chara_card_v3' || record.spec === 'unknown'
        ? record.spec
        : 'chara_card_v2';
    const str = (v) => (typeof v === 'string' ? v : '');
    const strList = (v) => (Array.isArray(v) ? v.filter((item) => typeof item === 'string') : []);
    const characterBook = isRecord(record.characterBook) && Array.isArray(record.characterBook.entries)
        ? record.characterBook
        : null;
    const boundLorebookIds = normalizeBoundLorebookIds(record.boundLorebookIds);
    const depthPrompt = isRecord(record.depthPrompt) && typeof record.depthPrompt.prompt === 'string' && record.depthPrompt.prompt.trim()
        ? normalizeDepthPrompt(record.depthPrompt)
        : parseDepthPrompt(ext);
    return {
        ...record,
        spec,
        name: str(record.name),
        description: str(record.description),
        personality: str(record.personality),
        scenario: str(record.scenario),
        firstMes: str(record.firstMes),
        alternateGreetings: strList(record.alternateGreetings),
        mesExample: str(record.mesExample),
        systemPrompt: str(record.systemPrompt),
        postHistoryInstructions: str(record.postHistoryInstructions),
        creatorNotes: str(record.creatorNotes),
        creator: str(record.creator),
        characterVersion: str(record.characterVersion),
        tags: strList(record.tags),
        characterBook,
        ...(boundLorebookIds.length > 0 ? { boundLorebookIds } : { boundLorebookIds: undefined }),
        regexScripts: Array.isArray(record.regexScripts)
            ? record.regexScripts.map(normalizeCardRegexScript).filter((item) => item !== null)
            : [],
        extensions: ext,
        depthPrompt,
        pngBytes: null,
        raw: 'raw' in record ? record.raw : record,
    };
}
/** Pygmalion/Gradio 旧卡字段 → V1 字段（对齐 ST 导入）；这些卡没有 spec/name，只有 char_* 字段。 */
const GRADIO_FIELDS = [
    ['char_name', 'name'], ['char_persona', 'description'], ['world_scenario', 'scenario'],
    ['char_greeting', 'first_mes'], ['example_dialogue', 'mes_example'],
];
function fromGradioCard(json) {
    if (json.spec !== undefined || json.data !== undefined || json.name !== undefined || typeof json.char_name !== 'string')
        return json;
    const converted = { ...json };
    for (const [source, target] of GRADIO_FIELDS) {
        delete converted[source];
        if (json[source] !== undefined)
            converted[target] = json[source];
    }
    return converted;
}
function normalizeCardInternal(input, pngBytes, specHint) {
    if (!isRecord(input))
        throw new CardParseError('角色卡 JSON 不是对象');
    // raw 记录转换后的 V1 形态：导出与模板快照不再带回无人认识的 char_* 字段。
    const json = fromGradioCard(input);
    const spec = detectSpec(json, specHint);
    // V2/V3 取 data；data 缺失时回退顶层平铺（部分卡只有顶层字段）。V1 恒为顶层平铺。
    const data = spec !== 'chara_card_v1' && isRecord(json.data) ? json.data : json;
    const name = toStr(data.name);
    if (name === '')
        throw new CardParseError('角色卡缺少 name');
    // 未识别的其余字段（V3 新增字段、自定义字段）一律进 extensions。
    // `__proto__`/`constructor`/`prototype` 这类键必须落成自有数据属性：裸赋值会触发原型 setter，
    // 字段静默丢失并把 extensions 的原型改成外来对象（与 core/characterData.ts 同一口径）。
    const extensions = {};
    if (isRecord(data.extensions)) {
        for (const [key, value] of Object.entries(data.extensions))
            setOwnField(extensions, key, value);
    }
    for (const [key, value] of Object.entries(data)) {
        if ((data === json && (key === 'spec' || key === 'spec_version')) || isKnownCharacterDataKey(key, value))
            continue;
        setOwnField(extensions, key, value);
    }
    return {
        spec,
        name,
        description: toStr(data.description),
        personality: toStr(data.personality),
        scenario: toStr(data.scenario),
        firstMes: toStr(data.first_mes),
        alternateGreetings: toStrArr(data.alternate_greetings),
        mesExample: toStr(data.mes_example),
        systemPrompt: toStr(data.system_prompt),
        postHistoryInstructions: toStr(data.post_history_instructions),
        creatorNotes: toStr(data.creator_notes),
        creator: toStr(data.creator),
        characterVersion: toStr(data.character_version),
        tags: toStrArr(data.tags),
        characterBook: pickCharacterBook(json, data),
        regexScripts: pickRegexScripts(json, data),
        extensions,
        depthPrompt: parseDepthPrompt(extensions),
        pngBytes,
        raw: json,
    };
}
/**
 * 解析 PNG 角色卡：遍历 chunk 找 tEXt / zTXt / iTXt（关键字 chara 或 ccv3，同时存在时优先 ccv3），
 * 其 text 为 Base64 编码的 UTF-8 JSON。读取不校验 CRC，遇 IEND 停止。
 */
export function parsePngCard(bytes) {
    if (bytes.length > MAX_CARD_PNG_BYTES) {
        throw new CardParseError(`PNG 角色卡超过大小上限（${MAX_CARD_PNG_BYTES / 1024 / 1024}MB）`);
    }
    if (bytes.length < PNG_SIGNATURE.length ||
        !PNG_SIGNATURE.every((b, i) => bytes[i] === b)) {
        throw new CardParseError('不是有效的 PNG 文件：文件签名不匹配');
    }
    let offset = PNG_SIGNATURE.length;
    let charaText = null;
    let ccv3Text = null;
    const inflateBudget = { remaining: MAX_TOTAL_INFLATE_OUTPUT_BYTES };
    const shouldParseKeyword = (keyword) => {
        if (ccv3Text !== null)
            return false;
        if (keyword === 'chara')
            return charaText === null;
        return keyword === 'ccv3';
    };
    const take = (keyword, text) => {
        if (text === null || text === '')
            return;
        if (keyword === 'ccv3' && ccv3Text === null)
            ccv3Text = text;
        else if (keyword === 'chara' && charaText === null)
            charaText = text;
    };
    while (offset + 8 <= bytes.length) {
        const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0);
        const type = Buffer.from(bytes.subarray(offset + 4, offset + 8)).toString('latin1');
        const dataStart = offset + 8;
        if (length > bytes.length - dataStart - 4) {
            throw new CardParseError(`PNG 块 ${type} 长度畸形或文件被截断`);
        }
        const data = bytes.subarray(dataStart, dataStart + length);
        if (type === 'tEXt') {
            const parsed = parsePngTextChunk(data, 'tEXt', shouldParseKeyword, inflateBudget);
            if (parsed)
                take(parsed.keyword, parsed.text);
        }
        else if (type === 'zTXt') {
            const parsed = parsePngTextChunk(data, 'zTXt', shouldParseKeyword, inflateBudget);
            if (parsed)
                take(parsed.keyword, parsed.text);
        }
        else if (type === 'iTXt') {
            const parsed = parsePngTextChunk(data, 'iTXt', shouldParseKeyword, inflateBudget);
            if (parsed)
                take(parsed.keyword, parsed.text);
        }
        if (type === 'IEND')
            break;
        offset = dataStart + length + 4; // 跳过 data 与 CRC
    }
    const text = ccv3Text ?? charaText;
    if (text === null) {
        throw new CardParseError('PNG 中未找到角色卡数据（tEXt/zTXt/iTXt 关键字 chara/ccv3）');
    }
    let jsonText;
    try {
        jsonText = Buffer.from(text, 'base64').toString('utf-8');
    }
    catch {
        throw new CardParseError('角色卡数据 Base64 解码失败');
    }
    if (jsonText.length > MAX_CARD_JSON_CHARS) {
        throw new CardParseError(`角色卡 JSON 超过大小上限（${MAX_CARD_JSON_CHARS / 1024 / 1024}MB）`);
    }
    let json;
    try {
        json = JSON.parse(jsonText);
    }
    catch {
        throw new CardParseError('角色卡数据 JSON 解析失败');
    }
    return normalizeCardInternal(json, bytes, ccv3Text !== null ? 'chara_card_v3' : null);
}
/** 解压超限（输出超 maxOutputLength）判定：Node 抛 ERR_BUFFER_TOO_LARGE，按压缩炸弹处理。 */
function isInflateOverflow(error) {
    if (typeof error !== 'object' || error === null)
        return false;
    const code = error.code;
    const message = error instanceof Error ? error.message : '';
    return code === 'ERR_BUFFER_TOO_LARGE' || message.includes('maxOutputLength');
}
/**
 * 带单块与整图累计输出上限的解压：超限（疑似压缩炸弹）抛 CardParseError 让导入方看到明确原因；
 * 其余解压失败（数据损坏）按理论上界扣减预算并返回 null，与既有「坏块静默跳过」口径一致。
 */
function inflateCardText(compressed, budget) {
    if (budget.remaining <= 0) {
        throw new CardParseError(`PNG 文本块累计解压超过 ${MAX_TOTAL_INFLATE_OUTPUT_BYTES / 1024 / 1024}MB 上限，疑似压缩炸弹，已拒绝`);
    }
    const limit = Math.min(MAX_INFLATE_OUTPUT_BYTES, budget.remaining);
    try {
        const inflated = inflateSync(Buffer.from(compressed), { maxOutputLength: limit });
        const consumed = inflated.length > 0 ? inflated.length : Math.max(MIN_EMPTY_OR_FAILED_INFLATE_CHARGE, compressed.length);
        budget.remaining = Math.max(0, budget.remaining - consumed);
        return inflated;
    }
    catch (error) {
        if (isInflateOverflow(error)) {
            const detail = limit < MAX_INFLATE_OUTPUT_BYTES
                ? `PNG 文本块累计解压超过 ${MAX_TOTAL_INFLATE_OUTPUT_BYTES / 1024 / 1024}MB 上限，疑似压缩炸弹，已拒绝`
                : `PNG 文本块解压超过 ${MAX_INFLATE_OUTPUT_BYTES / 1024 / 1024}MB 上限，疑似压缩炸弹，已拒绝`;
            throw new CardParseError(detail);
        }
        const worstCase = Math.min(limit, Math.max(MIN_EMPTY_OR_FAILED_INFLATE_CHARGE, compressed.length * MAX_DEFLATE_EXPANSION_RATIO));
        budget.remaining = Math.max(0, budget.remaining - worstCase);
        return null;
    }
}
function parsePngTextChunk(data, type, shouldParseKeyword, inflateBudget) {
    const sep = data.indexOf(0x00);
    if (sep < 0)
        return null;
    const keyword = Buffer.from(data.subarray(0, sep)).toString('latin1');
    if (keyword !== 'chara' && keyword !== 'ccv3')
        return null;
    if (!shouldParseKeyword(keyword))
        return null;
    try {
        if (type === 'tEXt') {
            return { keyword, text: Buffer.from(data.subarray(sep + 1)).toString('latin1') };
        }
        if (type === 'zTXt') {
            // keyword \0 compression_method compressed
            if (sep + 2 > data.length)
                return null;
            const method = data[sep + 1];
            if (method !== 0)
                return null;
            const inflated = inflateCardText(data.subarray(sep + 2), inflateBudget);
            if (inflated === null)
                return null;
            return { keyword, text: inflated.toString('latin1') };
        }
        // iTXt: keyword \0 compression_flag \0 compression_method \0 language \0 translated \0 text
        let cursor = sep + 1;
        if (cursor + 2 > data.length)
            return null;
        const compressed = data[cursor] === 1;
        const method = data[cursor + 1];
        cursor += 2;
        const langEnd = data.indexOf(0x00, cursor);
        if (langEnd < 0)
            return null;
        cursor = langEnd + 1;
        const transEnd = data.indexOf(0x00, cursor);
        if (transEnd < 0)
            return null;
        const payload = data.subarray(transEnd + 1);
        if (compressed) {
            if (method !== 0)
                return null;
            const inflated = inflateCardText(payload, inflateBudget);
            if (inflated === null)
                return null;
            return { keyword, text: inflated.toString('utf8') };
        }
        return { keyword, text: Buffer.from(payload).toString('utf8') };
    }
    catch (error) {
        // 压缩炸弹（CardParseError）向上抛出让导入方看到原因；其余损坏维持静默跳过
        if (error instanceof CardParseError)
            throw error;
        return null;
    }
}
/** 1×1 透明 PNG，无原图时用来嵌卡。 */
const BLANK_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
function pngChunk(type, data) {
    const header = new Uint8Array(8);
    new DataView(header.buffer).setUint32(0, data.length);
    for (let i = 0; i < 4; i++)
        header[4 + i] = type.charCodeAt(i);
    const crcInput = new Uint8Array(4 + data.length);
    crcInput.set(header.subarray(4, 8), 0);
    crcInput.set(data, 4);
    const crc = new Uint8Array(4);
    new DataView(crc.buffer).setUint32(0, crc32(crcInput) >>> 0);
    const out = new Uint8Array(12 + data.length);
    out.set(header, 0);
    out.set(data, 8);
    out.set(crc, 8 + data.length);
    return out;
}
function isCardKeywordChunk(type, data) {
    if (type !== 'tEXt' && type !== 'zTXt' && type !== 'iTXt')
        return false;
    const sep = data.indexOf(0x00);
    if (sep < 0)
        return false;
    const keyword = Buffer.from(data.subarray(0, sep)).toString('latin1');
    return keyword === 'chara' || keyword === 'ccv3';
}
function textChunkBytes(keyword, b64) {
    return pngChunk('tEXt', Buffer.from(`${keyword}\0${b64}`, 'latin1'));
}
/** 把角色卡 JSON 嵌进 PNG（去掉旧 chara/ccv3 块，在 IEND 前写入 tEXt）。无原图（null）则用 1×1 占位图。 */
export function embedCardInPng(pngBytes, json, spec) {
    const source = pngBytes === null ? BLANK_PNG : pngBytes;
    if (source.length < PNG_SIGNATURE.length ||
        !PNG_SIGNATURE.every((b, i) => source[i] === b)) {
        throw new CardParseError('不是有效的 PNG 文件：文件签名不匹配');
    }
    const b64 = Buffer.from(JSON.stringify(json), 'utf-8').toString('base64');
    const extras = [textChunkBytes('chara', b64)];
    if (spec === 'chara_card_v3')
        extras.push(textChunkBytes('ccv3', b64));
    const kept = [source.subarray(0, PNG_SIGNATURE.length)];
    let offset = PNG_SIGNATURE.length;
    let sawIend = false;
    while (offset + 8 <= source.length) {
        const length = new DataView(source.buffer, source.byteOffset + offset, 4).getUint32(0);
        const type = Buffer.from(source.subarray(offset + 4, offset + 8)).toString('latin1');
        const dataStart = offset + 8;
        if (length > source.length - dataStart - 4)
            break;
        const data = source.subarray(dataStart, dataStart + length);
        const chunkEnd = dataStart + length + 4;
        if (type === 'IEND') {
            for (const extra of extras)
                kept.push(extra);
            kept.push(source.subarray(offset, chunkEnd));
            sawIend = true;
            break;
        }
        if (!isCardKeywordChunk(type, data))
            kept.push(source.subarray(offset, chunkEnd));
        offset = chunkEnd;
    }
    // 源 PNG 在 chara 块后被截断时 parsePngCard 不报错（不要求 IEND），但导出若就此拼接，
    // 产出的是无卡数据也无 IEND 的废图。未遇 IEND 一律拒绝，让调用方看到明确错误。
    if (!sawIend)
        throw new CardParseError('PNG 缺少 IEND 块：文件被截断，无法嵌入角色卡数据');
    const out = new Uint8Array(kept.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of kept) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}
/** V2/V3 导出时必须从外层 envelope 剔除的键：外层结构键、已建模 V1 镜像字段、兼容别名与内嵌书落点。 */
const STRIPPED_ENVELOPE_KEYS = new Set([
    'spec',
    'spec_version',
    'data',
    ...MODELED_CHARACTER_DATA_KEYS,
    'lorebook',
    'characterBook',
    'world',
    'creatorcomment',
    'depth_prompt',
    'regexScripts',
]);
/** 导出 SillyTavern 角色卡 JSON（V2 data 包装；V3 保持 spec）。可选附带仅用于导出迁移的 dsh_tavern 扩展（不回写 card.raw）。 */
export function cardToStJson(card, options) {
    const projected = characterDataExtras(card);
    const extensions = projected.extensions;
    if (card.depthPrompt) {
        extensions.depth_prompt = {
            prompt: card.depthPrompt.prompt,
            depth: card.depthPrompt.depth,
            role: card.depthPrompt.role,
        };
    }
    else {
        delete extensions.depth_prompt;
    }
    const exportCss = typeof options?.customCss === 'string' && options.customCss.trim() ? options.customCss : '';
    const exportBound = options?.includeBoundLorebooks ? normalizeBoundLorebookIds(card.boundLorebookIds) : [];
    if (exportCss || exportBound.length > 0) {
        const existingDsh = isRecord(extensions.dsh_tavern) ? { ...extensions.dsh_tavern } : {};
        if (exportCss)
            existingDsh.customCss = exportCss;
        if (exportBound.length > 0)
            existingDsh.boundLorebookIds = exportBound;
        extensions.dsh_tavern = existingDsh;
    }
    const data = {
        ...projected.fields,
        name: card.name,
        description: card.description,
        personality: card.personality,
        scenario: card.scenario,
        first_mes: card.firstMes,
        alternate_greetings: card.alternateGreetings,
        mes_example: card.mesExample,
        system_prompt: card.systemPrompt,
        post_history_instructions: card.postHistoryInstructions,
        creator_notes: card.creatorNotes,
        creator: card.creator,
        character_version: card.characterVersion,
        tags: card.tags,
        extensions,
    };
    if (card.characterBook && card.characterBook.entries.length > 0) {
        const book = card.characterBook;
        const raw = book.raw ?? { name: book.name ?? card.name, entries: book.entries };
        // 编辑器以原生世界书形态（uid map + key/order/disable）保存卡内书；原样写进卡会让 ST 等读取器无法导入。
        let converted = raw;
        if (!isSpecCharacterBook(raw)) {
            // 无法归一化的旧数据保持原样导出，不让整张卡的导出因卡内书失败。
            try {
                converted = exportCharacterBook(parseLorebook(raw, { source: 'character', sourceRef: card.name }), book.name ?? card.name);
            }
            catch {
                converted = raw;
            }
        }
        data.character_book = converted;
    }
    if (card.regexScripts.length > 0)
        data.regex_scripts = card.regexScripts;
    const spec = card.spec === 'chara_card_v1' || card.spec === 'unknown' ? 'chara_card_v2' : card.spec;
    const raw = isRecord(card.raw) ? card.raw : {};
    const envelopeExtras = hasWrappedCardRawData(card.spec, raw)
        ? Object.fromEntries(Object.entries(raw).filter(([k]) => !STRIPPED_ENVELOPE_KEYS.has(k)))
        : {};
    return {
        spec,
        ...envelopeExtras,
        spec_version: spec === 'chara_card_v3' ? '3.0' : '2.0',
        data,
    };
}
/** 从编辑字段合成一张卡（保留内嵌书、正则与头像字节；V1/unknown 随 raw 统一升级为 V2）。 */
export function applyCharacterPatch(card, patch) {
    // RPC 组装补丁时会显式带上未传字段的 undefined；它表示「未修改」，
    // 不能覆盖旧值并在 JSON 序列化时删除整片角色字段。空串、空数组与 null 仍允许清空。
    const definedPatch = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
    if ('boundLorebookIds' in definedPatch) {
        const normalized = normalizeBoundLorebookIds(definedPatch.boundLorebookIds, true);
        definedPatch.boundLorebookIds = normalized.length > 0 ? normalized : undefined;
    }
    if ('depthPrompt' in definedPatch && definedPatch.depthPrompt !== null) {
        const dp = definedPatch.depthPrompt;
        if (!isRecord(dp)
            || typeof dp.prompt !== 'string'
            || typeof dp.depth !== 'number'
            || !Number.isSafeInteger(dp.depth)
            || dp.depth < 0
            || (dp.role !== 'system' && dp.role !== 'user' && dp.role !== 'assistant')) {
            throw new CardParseError('角色 depthPrompt 无效：depth 必须是非负安全整数，role 必须是 system/user/assistant');
        }
        // 与 hydrateStoredCard / normalizeDepthPrompt 对齐：空白 prompt 归零为 null，非空按规范键序落盘，
        // 防止保存返回的 characterEditRevision 与重载后的修订号不一致。
        definedPatch.depthPrompt = dp.prompt.trim()
            ? { prompt: dp.prompt, depth: dp.depth || 0, role: dp.role }
            : null;
    }
    const next = { ...card, ...definedPatch };
    const extensions = { ...next.extensions };
    if (next.depthPrompt) {
        extensions.depth_prompt = {
            prompt: next.depthPrompt.prompt,
            depth: next.depthPrompt.depth,
            role: next.depthPrompt.role,
        };
    }
    else {
        delete extensions.depth_prompt;
    }
    next.extensions = extensions;
    // 先按原 card.spec 投影 raw（保留 V1 自定义 data 字段），再将 V1/unknown 升级为与新 raw 一致的 V2。
    next.raw = cardToStJson(next);
    if (next.spec === 'chara_card_v1' || next.spec === 'unknown') {
        next.spec = 'chara_card_v2';
    }
    return next;
}
export function createBlankCard(name) {
    const trimmed = name.trim() || '新角色';
    return normalizeCardInternal({
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: trimmed,
            description: '',
            personality: '',
            scenario: '',
            first_mes: `你好，我是${trimmed}。`,
            alternate_greetings: [],
            mes_example: '',
            system_prompt: '',
            post_history_instructions: '',
            creator_notes: '',
            creator: '',
            character_version: '1',
            tags: [],
            extensions: {},
        },
    }, null, null);
}
function measureJsonCharsBounded(value, limit) {
    const ancestors = new Set();
    let total = 0;
    const bump = (delta) => {
        total += delta;
        if (total > limit) {
            throw new CardParseError(`JSON 角色卡超过大小上限（${MAX_CARD_JSON_CHARS / 1024 / 1024}MB）`);
        }
    };
    const stringChars = (text) => {
        let chars = 2 + text.length;
        if (total + chars > limit)
            return chars;
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x0c || code === 0x0a || code === 0x0d || code === 0x09)
                chars++;
            else if (code < 0x20)
                chars += 5;
        }
        return chars;
    };
    const walk = (node, inArray) => {
        if (typeof node === 'object' && node !== null && typeof node.toJSON === 'function') {
            node = node.toJSON();
        }
        if (node === null) {
            bump(4);
            return true;
        }
        switch (typeof node) {
            case 'boolean':
                bump(node ? 4 : 5);
                return true;
            case 'number':
                bump(Number.isFinite(node) ? String(node).length : 4);
                return true;
            case 'string':
                bump(stringChars(node));
                return true;
            case 'bigint': throw new CardParseError('角色卡 JSON 无法序列化（含循环引用？）');
            case 'undefined':
            case 'function':
            case 'symbol':
                if (!inArray)
                    return false;
                bump(4);
                return true;
        }
        if (ancestors.has(node))
            throw new CardParseError('角色卡 JSON 无法序列化（含循环引用？）');
        ancestors.add(node);
        try {
            if (Array.isArray(node)) {
                bump(node.length > 1 ? 2 + node.length - 1 : 2);
                for (let i = 0; i < node.length; i++)
                    walk(node[i], true);
                return true;
            }
            bump(2);
            let first = true;
            for (const key of Object.keys(node)) {
                const prop = node[key];
                const before = total;
                bump((first ? 0 : 1) + stringChars(key) + 1);
                if (!walk(prop, false)) {
                    total = before;
                    continue;
                }
                first = false;
            }
            return true;
        }
        finally {
            ancestors.delete(node);
        }
    };
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol')
        return 0;
    try {
        walk(value, true);
        return total;
    }
    catch (error) {
        if (error instanceof CardParseError)
            throw error;
        throw new CardParseError('角色卡 JSON 无法序列化（含循环引用？）');
    }
}
/** 解析 JSON 角色卡（.json 导入），无 PNG 字节。 */
export function parseJsonCard(json) {
    // 调用方已完成 JSON.parse（内存账已付），这里补一道无大字符串分配的体量闸：挡住绕过文件字节检查、
    // 经 remote 直传的超大对象或循环引用对象。
    measureJsonCharsBounded(json, MAX_CARD_JSON_CHARS);
    return normalizeCardInternal(json, null, null);
}
