import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Buffer } from 'node:buffer';
import { characterEditRevision, jsonEditRevision, personaEditRevision, presetEditRevision, regexEditRevision } from '../state/characterRevision.js';
import { createHash, randomUUID } from 'node:crypto';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { CHAT_WORLDBOOK_PATH, parseChatWorldbookFile, encodeChatWorldbooks, plainChatWorldbook } from '../state/chatWorldbooks.js';
import { characterHelperScripts, characterHelperSettings, helperScriptSettings, parseHelperScriptTrees } from '../core/helperScripts.js';
import { helperJson } from '../core/helperRuntime.js';
import { isRecord } from '../core/guards.js';
import { estimateTokens } from '../core/tokenize.js';
import { compileCardRegexScripts, compilePresetRegexScripts } from '../core/regex.js';
import { CARD_CUSTOM_CSS_FILE, normalizeCardCustomCss } from '../core/cardCss.js';
import { normalizeBook, parseJsonCard, parsePngCard, regexScriptsOf, applyCharacterPatch, cardToStJson, createBlankCard, embedCardInPng, extractCardExtensionLorebookHints, MAX_CHARACTER_BOUND_LOREBOOKS, MAX_STORED_CARD_JSON_BYTES, normalizeBoundLorebookIds, serializeStoredCard, withoutEmbeddedCharacterBook } from '../state/card.js';
import { parseLorebook } from '../state/lorebook.js';
import { parseStoredPreset } from '../state/presetStore.js';
import { MemoryStore } from '../state/memory.js';
import { revokeSessionHelperFrames, revokeStaleBindingHelperFrames } from './helperFrameLease.js';
import { loadTemplateTimers, saveTemplateTimers } from '../state/template.js';
import { Wal } from '../state/wal.js';
import { WorldDeltaStore } from '../state/worlddelta.js';
import { archiveCharacter as archiveCharacterOnDisk, CHARACTER_ARCHIVE_FILE, deleteCharacter as deleteCharacterFromDisk, importCard as importCardToWorkspace, assertValidCardId, listArchivedCharacters, listCharacters, loadCharacter, readCharacterArchiveMetadata, restoreCharacter as restoreCharacterOnDisk, rebuildIndex, } from '../state/workspace.js';
import { mapBounded, WorkspaceFs } from '../state/workspaceFs.js';
import { DRAFT_PREFIXES, sweepOrphanTemps } from '../state/atomicWrite.js';
import { resolveStaleBinding } from '../core/binding.js';
import { parsePersona, pickPersona } from '../core/persona.js';
import { pinStandingText, stableFingerprintHash, standingPinKey } from '../core/standingPin.js';
import { assertBindingFileIdentity, deleteBinding, deleteBindingFilesForCard, listBindingReferencesForCard, loadBinding, parseSessionBinding, saveBinding } from './bindings.js';
import { deleteHostForkAdoption } from './hostForkAdoption.js';
import { deleteHostForkIdentity } from './hostForkIdentity.js';
import { ensurePaths, sessionFile } from './paths.js';
import { assertSessionImportComplete } from './sessionArchiveMarker.js';
import { sameFileStat } from '../state/pathIdentity.js';
import { withWorkspaceLock } from '../state/workspaceLock.js';
import { closeLedger, dirWrittenSince, openLedger, writtenSince } from '../state/writeLedger.js';
import { discardStory, legacyStoryId, newStoryId, readStory, snapshotStory, storyRoot, listStories } from '../state/story.js';
/** 模型元数据缓存 TTL：适配器目录运行期通常不变，但 provider 配置可能热更，过期重解析。 */
const MODEL_INFO_TTL_MS = 5 * 60 * 1000;
/** 触发日志保留的会话数上限（会话关闭无清理事件，防长驻进程无界增长）。 */
const TRIGGER_LOG_SESSIONS_MAX = 64;
/** standing 钉位条数上限（淘汰只会导致重算一次 standing，无正确性影响）。 */
const STANDING_PINS_MAX = 256;
/** 非活跃剧情句柄与角色解析缓存上限：超限时按 LRU 逐出未开启楼层的旧句柄。 */
const WORKSPACES_MAX = 64;
const CARD_WORKSPACES_MAX = 64;
const CARD_CACHE_MAX = 64;
const PRESET_CACHE_MAX = 64;
const LORE_CACHE_MAX = 128;
const PERSONA_CACHE_MAX = 64;
const MODEL_INFO_CACHE_MAX = 128;
const SWEPT_ROOTS_MAX = 512;
const CLEARED_ADOPTIONS_MAX = 512;
function setLru(map, key, value, max) {
    map.delete(key);
    map.set(key, value);
    while (map.size > max) {
        const oldest = map.keys().next().value;
        if (oldest === undefined)
            break;
        map.delete(oldest);
    }
}
/** 真正的 typert 业务错误：内部保留引用身份供测试/诊断，线上 details 只穿透计数。 */
export class CharacterInUseError extends RemoteError {
    references;
    constructor(references) {
        const sessions = references.sessionIds.length;
        const stories = references.stories.length;
        const corrupt = references.corruptBindingFiles.length;
        const reasons = [
            sessions > 0 ? `${sessions} 个会话绑定` : '',
            stories > 0 ? `${stories} 条剧情引用` : '',
            corrupt > 0 ? `${corrupt} 个损坏绑定无法安全归属` : '',
        ].filter(Boolean).join('、');
        super('tavern/character-in-use', `角色仍有${reasons}，请先清理后再永久删除`, { sessionCount: sessions, storyCount: stories, corruptBindingCount: corrupt });
        this.references = references;
    }
}
/** 永久删除只接受当前仍持有有效收纳标记的角色，阻断旧确认框与直接 RPC。 */
class CharacterNotArchivedError extends RemoteError {
    constructor(cause) {
        super('tavern/character-not-archived', '角色不在收纳箱或收纳标记已损坏，已拒绝永久删除', {}, cause === undefined ? undefined : { cause });
    }
}
/** 收纳后只允许原会话原 story 更新选项，不允许新绑定绕过活动列表、导入会话或修改角色资产。 */
export class CharacterArchivedError extends RemoteError {
    constructor(message = '角色已在收纳箱，不能创建新会话或切换剧情') {
        super('tavern/character-archived', message, {});
    }
}
const WINDOWS_RESERVED_ASSET_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CLOCK\$)(?:\.|$)/i;
const MAX_ASSET_FILE_ID_BYTES = 120;
/** 规范化共享资产文件名：避免空串、相对目录、尾点/空白、Windows 保留设备名与超长 UTF-8 文件名。 */
export function safeAssetFileId(name) {
    let out = name.replace(/[^A-Za-z0-9_一-鿿.-]/g, '_');
    const stripped = out.replace(/[. ]+$/, '');
    const hash = () => createHash('sha256').update(name).digest('hex').slice(0, 8);
    if (!stripped || stripped === '.' || stripped === '..') {
        return `asset-${hash()}`;
    }
    if (WINDOWS_RESERVED_ASSET_NAME.test(stripped)) {
        out = `_${stripped}-${hash()}`;
    }
    else if (stripped !== out) {
        out = `${stripped}-${hash()}`;
    }
    if (Buffer.byteLength(out, 'utf8') > MAX_ASSET_FILE_ID_BYTES) {
        const digest = hash();
        const budget = MAX_ASSET_FILE_ID_BYTES - digest.length - 1;
        let prefix = '';
        let bytes = 0;
        for (const ch of out) {
            const chBytes = Buffer.byteLength(ch, 'utf8');
            if (bytes + chBytes > budget)
                break;
            prefix += ch;
            bytes += chBytes;
        }
        prefix = prefix.replace(/[. ]+$/, '');
        if (!prefix || prefix === '.' || prefix === '..')
            return `asset-${digest}`;
        out = `${prefix}-${digest}`;
    }
    return out;
}
/** 从资产 JSON 取非空白字符串字段（非对象/非字符串/空白按缺失返回 null）。 */
function stringField(json, key) {
    if (!json || typeof json !== 'object')
        return null;
    const value = json[key];
    return typeof value === 'string' && value.trim() ? value : null;
}
/** 文件 ID 是人设选择、编辑和删除的定位信息；旧 JSON 内的 id 不能改指另一份资产。 */
function parseStoredPersona(value, fileId) {
    return { ...parsePersona(value), id: fileId };
}
/** 角色卡 raw 可重解析时优先沿用，以保留 data 外的厂商字段；旧空 raw 回退标准导出结构。 */
function preferredCardMetadata(card) {
    if (card.raw && typeof card.raw === 'object' && !Array.isArray(card.raw)) {
        try {
            parseJsonCard(card.raw);
            return card.raw;
        }
        catch {
            // 旧工作区可能只有空对象占位；下方用归一化卡生成完整、可重解析的元数据。
        }
    }
    const fallback = cardToStJson(card);
    if (!fallback || typeof fallback !== 'object' || Array.isArray(fallback)) {
        throw new Error('无法生成角色卡元数据');
    }
    return fallback;
}
/** 在已清掉全部旧别名的元数据上只挂一个 canonical character_book，避免新旧书并存。 */
function attachCharacterBookMetadata(card, book) {
    const metadata = preferredCardMetadata(card);
    const payload = book.raw ?? { name: book.name ?? card.name, entries: book.entries };
    if (metadata.spec !== 'chara_card_v1' && isRecord(metadata.data)) {
        return { ...metadata, data: { ...metadata.data, character_book: payload } };
    }
    return { ...metadata, character_book: payload };
}
/** 元数据已是 V2/V3 包装结构时同步升级顶层 spec，避免 V1 spec 与 V2/V3 raw 失步。 */
function syncedCardSpec(current, metadata) {
    if ((current === 'chara_card_v1' || current === 'unknown')
        && (metadata.spec === 'chara_card_v2' || metadata.spec === 'chara_card_v3')
        && isRecord(metadata.data)) {
        return metadata.spec;
    }
    return current;
}
/** RegexScope / RegexTiming 的合法取值（types.ts 只导出类型，取值集合在此守住落盘边界）。 */
const REGEX_SCOPE_VALUES = ['input', 'output', 'prompt'];
const REGEX_TIMING_VALUES = ['assemble', 'send', 'render'];
const CHAT_ROLE_VALUES = ['system', 'user', 'assistant'];
const REGEX_SOURCE_VALUES = ['user', 'card', 'preset'];
function isMember(value, allowed) {
    return typeof value === 'string' && allowed.includes(value);
}
function isStringArray(value) {
    return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
function isDepthBound(value) {
    return value === null || (typeof value === 'number' && Number.isFinite(value));
}
/**
 * 全局正则规则落盘前的逐条结构校验（问题7修复）：remote 入参是宽松 schema 的任意 JSON，
 * 字段缺失/类型错误的规则一旦落盘，之后渲染/组装（rule.scopes.includes 等）才抛错。
 * 非法规则在这里抛错，不写盘。
 */
function assertValidRegexRules(rules) {
    if (!Array.isArray(rules))
        throw new Error('正则规则必须是数组');
    for (const [index, rule] of rules.entries()) {
        const where = `第 ${index + 1} 条正则规则`;
        if (!rule || typeof rule !== 'object')
            throw new Error(`${where}不是对象`);
        const r = rule;
        if (typeof r.id !== 'string' || !r.id)
            throw new Error(`${where}缺少 id`);
        const label = `${where}（${r.id}）`;
        if (typeof r.name !== 'string')
            throw new Error(`${label}缺少 name`);
        if (typeof r.find !== 'string' || !r.find)
            throw new Error(`${label}的 find 必须是非空字符串`);
        if (typeof r.replace !== 'string')
            throw new Error(`${label}的 replace 必须是字符串`);
        if (typeof r.enabled !== 'boolean')
            throw new Error(`${label}的 enabled 必须是布尔值`);
        if (!Array.isArray(r.scopes) || r.scopes.some((s) => !isMember(s, REGEX_SCOPE_VALUES))) {
            throw new Error(`${label}的 scopes 只能是 input/output/prompt 数组`);
        }
        if (!Array.isArray(r.timing) || r.timing.some((t) => !isMember(t, REGEX_TIMING_VALUES))) {
            throw new Error(`${label}的 timing 只能是 assemble/send/render 数组`);
        }
        if (!isDepthBound(r.minDepth) || !isDepthBound(r.maxDepth)) {
            throw new Error(`${label}的 minDepth/maxDepth 必须是数字或 null`);
        }
        if (r.substituteRegex !== 0 && r.substituteRegex !== 1 && r.substituteRegex !== 2) {
            throw new Error(`${label}的 substituteRegex 只能是 0/1/2`);
        }
        if (!isMember(r.source, REGEX_SOURCE_VALUES))
            throw new Error(`${label}的 source 只能是 user/card/preset`);
        if (r.roles !== undefined && (!Array.isArray(r.roles) || r.roles.some((role) => !isMember(role, CHAT_ROLE_VALUES)))) {
            throw new Error(`${label}的 roles 只能是 system/user/assistant 数组`);
        }
        if (r.trimStrings !== undefined && !isStringArray(r.trimStrings))
            throw new Error(`${label}的 trimStrings 必须是字符串数组`);
        if (r.trimStringsRegex !== undefined && !isStringArray(r.trimStringsRegex)) {
            throw new Error(`${label}的 trimStringsRegex 必须是字符串数组`);
        }
    }
}
export class TavernState {
    paths;
    getConfig;
    warn;
    /** 宿主作用域持有的布局适配器；agent 销毁不影响其它剧情的注册。 */
    presetAdapter;
    workspaces = new Map();
    openingWorkspaces = new Map();
    sweptRoots = new Set();
    triggerLogs = new Map();
    /** 会话当前 turn 号（session/event 的 turn/start 维护；WI/记忆检索按 turn 缓存）。 */
    requestDiagnostics = new Map();
    turnPlans = new Map();
    /** 已成功组装但尚未完成持久化的计划；失败重试只提交快照，不再次执行模板或推进 WI。 */
    pendingTurnPlans = new Map();
    currentTurns = new Map();
    /** 当前 turn 内的 step（pre-step / step/start 维护；turn 开始时为 1）。 */
    currentSteps = new Map();
    /**
     * 步骤收口通知去重标记（sessionId → `turn:nextStep`）：工具执行时注入的【Tavern 步骤】
     * 通知按下一步号去重，防并行工具调用重复注入；turn/end 清除。
     */
    stepNoticeMarks = new Map();
    /**
     * 会话 → 本轮 beginFloor 实际开的楼层（turn/start 记，turn/end 取走）。
     * 同一张卡的并发会话各有独立楼层（`sessionId#tN`），turn 内写入经
     * `WorkspaceFs.withFloor(entry.floor)` 派生实例隔离，互不覆盖（问题1修复）。
     * 不变式：楼层必须由开层那张卡提交。turn 中途换绑/解绑后当前绑定已经是另一张卡，
     * 若按当前绑定提交，开层那张卡的楼层会永远悬在未提交状态；工具写路径也凭
     * entry.cardId 与当前绑定比对，不一致即拒绝写入（见 tools.ts resolveCtx）。
     */
    openFloors = new Map();
    /** 本轮已认领尚未入日志的输入（agent/inbox/claimed 按 turn 经会话队列发布；turn/end 清除）。 */
    pendingInputs = new Map();
    pendingTemplateInputs = new Map();
    /** 会话 standing 钉死（键 = 会话 × 生成场景；绑定指纹不变则复用第一次写入的字节）。 */
    standingPins = new Map();
    /**
     * 本步 system-prompt/assemble 实际写入宿主 system 的 standing（宿主在同一步先组装、后 pre-step）。
     * 布局载体必须记录这份字节；钉位复用旧文本而当轮重算不同（如手改文件未触发修订号）时，
     * 按重算结果建计划会让投影每轮都找不到 standing 而失败。
     */
    appliedStanding = new Map();
    /**
     * 本步 system-prompt/assemble 实际组装的 runtime context `tavern:turn` 文本。
     * 0.2.1-rc.1 起 ReactLoopAgent.step 在 pre-step 后调用 SystemPrompt.refreshContext 重新求值已注册的
     * context provider（不重跑 assemble waterfall）；provider 函数直接返回该文本以保持字节一致。
     */
    appliedTurnContext = new Map();
    /** standing 依赖资产的进程内修订号：经本类写方法编辑/删除即 bump，standing 指纹随内容变化失效重算。 */
    assetRevs = new Map();
    /**
     * 库资产解析缓存（热路径读盘放大治理）：key 与 assetRevs 的修订号键对应，
     * 写方法 bump 修订号时 tag 变化即失效。绕开 TavernState 手改文件不会被捕获
     * （与 standing 钉死同一语义，重启即清）。返回值视为只读，调用方不得原地修改。
     */
    presetCache = new Map();
    loreCache = new Map();
    cardCache = new Map();
    cardCssCache = new Map();
    charLoreCache = new Map();
    personaCache = new Map();
    personaListRev = 0;
    personaListCache = null;
    /** 按会话索引的 MVU 状态变更唤醒等待器，供门控维护零延迟响应提交/放弃/换绑。 */
    mvuWaiters = new Map();
    charScriptCache = new Map();
    presetScriptCache = new Map();
    globalScriptCache = null;
    /** 全局正则规则解析缓存（rulesFor 每 step 调一次；saveRegexRules bump `regex:global`）。 */
    globalRegexCache = null;
    /** 预设内嵌正则编译缓存：以 loadPreset 返回的预设对象为弱引用键，预设修订更新或删除后随旧对象自动释放。 */
    presetRegexCache = new WeakMap();
    /**
     * 卡级正则解析缓存（assets/regex-scripts.json），按 mtime+size 的 stat 指纹失效。
     * 为什么不用 assetRevs 修订号：该文件的写入点都绕开本类写方法——导入走 workspace.ts 的
     * plainFs 直写；指纹能捕获（同 MemoryStore 的指纹缓存思路）。楼层 WAL 回滚只写剧情
     * 草稿根，本缓存读取的是共享卡根（rulesFor → workspace(cardId)），回滚不触及；
     * 旧架构（0.1.8 前回滚写卡根）遗留的 floors.ts 回滚后调用已随重构移除。
     * invalidateCardRegex 保留给同尺寸同刻度的极端直写场景手动兜底。
     */
    cardRegexCache = new Map();
    /** 模型元数据进程内缓存：resolveModelInfo 每步被调（reasoningEffort / 上下文窗口），带 TTL 防配置热更后拿到旧值。 */
    modelInfoCache = new Map();
    /** 待异步压缩的角色工作区（memory_write 超容量时标记；idle 期 runMaintenance 消费，见 memoryMaintenance.ts）。 */
    pendingMemoryCompress = new Set();
    /**
     * 会话事件副作用串行队列。session/event 与 inbox 回调本身不能阻塞平台事件派发，
     * 但 beginFloor / 开场白 / commitFloor / idle maintenance 必须保持事件发生顺序。
     */
    sessionTaskTails = new Map();
    /** 最近一个非后台任务的队尾；它在队列中也等待之前的全部任务，但不等之后排入的后台维护。 */
    sessionCommitTails = new Map();
    activeTaskPromises = new WeakSet();
    /** 轮次进行中请求清理运行态的标记；待当前开层在 finishTurn 收口后再彻底清空。 */
    pendingRuntimeClear = new Set();
    /** 暂缓开层只标记当前宿主轮，不能用它收口旧 MVU 楼层或抹掉待恢复输入。 */
    deferredTurns = new Map();
    /** 实时助手事件的收口回执；只保留最近 256 轮，历史加载不依赖或回放这些回执。 */
    helperTurnClosures = new Map();
    /** warn 是非致命维护问题的日志出口；host 传入 ctx.logger.warn，测试缺省静默。 */
    constructor(paths, getConfig, warn = () => { }) {
        this.paths = paths;
        this.getConfig = getConfig;
        this.warn = warn;
    }
    async init() {
        await ensurePaths(this.paths);
        // 角色与剧情目录较大，改在各自首次打开时清理；这里只覆盖绑定、资产库与草稿。
        await this.sweepTemps(this.paths.root, { skipDir: (rel) => rel === 'characters' });
        // characters 本层的崩溃草稿（.importing-<uuid>）被上面的 skipDir 排除，只能在父层显式回收。
        await this.sweepTemps(this.paths.characters, { draftPrefixes: DRAFT_PREFIXES, recursive: false });
    }
    /** 清理崩溃遗留的原子写临时文件与草稿目录；只是回收空间，失败不能阻断启动或打开剧情。 */
    async sweepTemps(dir, options) {
        await sweepOrphanTemps(dir, options).catch((error) => {
            this.warn(`dsh-tavern: 清理临时文件失败：${error instanceof Error ? error.message : String(error)}`);
        });
    }
    worldInfoFor(binding) { return { ...this.config.worldInfo, ...binding.worldInfo }; }
    get config() {
        return this.getConfig();
    }
    /**
     * 把一个副作用接到同会话队尾；前一任务失败不会毒死后续队列，调用方仍会收到本次异常。
     * 不同会话互不等待，避免把全局运行时退化成单线程。
     */
    enqueueSessionTask(sessionId, task, options) {
        const previous = this.sessionTaskTails.get(sessionId) ?? Promise.resolve();
        const result = previous.then(task);
        const tail = result.then(() => undefined, () => undefined);
        this.activeTaskPromises.add(tail);
        this.sessionTaskTails.set(sessionId, tail);
        void tail.finally(() => {
            this.activeTaskPromises.delete(tail);
            if (this.sessionTaskTails.get(sessionId) === tail)
                this.sessionTaskTails.delete(sessionId);
        });
        // 后台维护（空闲记忆压缩/别名补全）仍与楼层任务串行，但不进入展示读取的提交屏障。
        if (options?.background !== true) {
            this.sessionCommitTails.set(sessionId, tail);
            void tail.finally(() => {
                if (this.sessionCommitTails.get(sessionId) === tail)
                    this.sessionCommitTails.delete(sessionId);
            });
        }
        return result;
    }
    /** 等待调用时已经排入该会话的副作用完成。 */
    async waitForSessionTasks(sessionId) {
        await (this.sessionTaskTails.get(sessionId) ?? Promise.resolve());
    }
    /**
     * 只读展示用的屏障：等待调用时已排入的楼层提交、开场白与编辑等非后台任务落定，
     * 不等待其后排入的后台维护。维护的模型请求可能持续数十秒，展示正文不应被它挡住。
     */
    async waitForSessionCommits(sessionId) {
        await (this.sessionCommitTails.get(sessionId) ?? Promise.resolve());
    }
    // ── 角色工作区 ────────────────────────────────────────────────────────────
    markSweptRoot(key) {
        const normalized = this.assetFileKey(key);
        if (this.sweptRoots.has(normalized))
            return false;
        this.sweptRoots.add(normalized);
        while (this.sweptRoots.size > SWEPT_ROOTS_MAX) {
            const oldest = this.sweptRoots.values().next().value;
            if (oldest === undefined)
                break;
            this.sweptRoots.delete(oldest);
        }
        return true;
    }
    async workspace(cardId) {
        // 工作区根必须始终是 characters/ 下的单层目录；否则 WorkspaceFs 自身的
        // 相对路径保护只会约束在错误根目录内，挡不住 `cardId=..` 先把根挪出去。
        assertValidCardId(cardId);
        const wsKey = this.assetFileKey(cardId);
        const cached = this.workspaces.get(wsKey);
        if (cached) {
            this.workspaces.delete(wsKey);
            this.workspaces.set(wsKey, cached);
            return cached;
        }
        const opening = this.openingWorkspaces.get(wsKey);
        if (opening)
            return opening;
        const promise = Promise.resolve().then(async () => {
            const root = join(this.paths.characters, cardId);
            const wal = new Wal(join(root, 'state', 'wal'));
            const fs = new WorkspaceFs(root, wal);
            const plainFs = new WorkspaceFs(root, null);
            const memory = new MemoryStore(plainFs);
            const deltas = new WorldDeltaStore(plainFs);
            const handle = { fs, plainFs, wal, memory, deltas, plain: { fs: plainFs, memory, deltas } };
            if (this.markSweptRoot(wsKey)) {
                await this.sweepTemps(root, { skipDir: (rel) => rel === 'stories' });
                // stories 本层的崩溃草稿（.preparing-<uuid>）被上面的 skipDir 排除，只能在父层显式回收；
                // 只删点号前缀且 mtime 超龄的目录，已发布的 story-<uuid>/legacy-<hex> 不在删除范围内。
                await this.sweepTemps(join(root, 'stories'), { draftPrefixes: DRAFT_PREFIXES, recursive: false });
            }
            if (this.openingWorkspaces.get(wsKey) === promise) {
                this.workspaces.set(wsKey, handle);
                this.evictInactiveCardWorkspaces(wsKey);
            }
            return handle;
        });
        this.openingWorkspaces.set(wsKey, promise);
        try {
            return await promise;
        }
        finally {
            if (this.openingWorkspaces.get(wsKey) === promise)
                this.openingWorkspaces.delete(wsKey);
        }
    }
    evictInactiveCardWorkspaces(keepKey) {
        let cardCount = 0;
        for (const key of this.workspaces.keys()) {
            if (!key.includes('/'))
                cardCount += 1;
        }
        if (cardCount <= CARD_WORKSPACES_MAX)
            return;
        const activeCards = new Set();
        for (const open of this.openFloors.values()) {
            if (!open.storyId)
                activeCards.add(this.assetFileKey(open.cardId));
        }
        for (const pending of this.pendingTurnPlans.values()) {
            if (!pending.storyId)
                activeCards.add(this.assetFileKey(pending.cardId));
        }
        for (const compressKey of this.pendingMemoryCompress) {
            activeCards.add(this.assetFileKey(compressKey));
        }
        for (const key of this.workspaces.keys()) {
            if (cardCount <= CARD_WORKSPACES_MAX)
                break;
            if (key.includes('/') || key === keepKey || activeCards.has(key) || this.openingWorkspaces.has(key))
                continue;
            this.workspaces.delete(key);
            cardCount -= 1;
        }
    }
    evictInactiveStoryWorkspaces(keepKey) {
        let storyCount = 0;
        for (const key of this.workspaces.keys()) {
            if (key.includes('/'))
                storyCount += 1;
        }
        if (storyCount <= WORKSPACES_MAX)
            return;
        const activeStories = new Set();
        for (const open of this.openFloors.values()) {
            if (open.storyId)
                activeStories.add(this.assetFileKey(`${open.cardId}/${open.storyId}`));
        }
        for (const pending of this.pendingTurnPlans.values()) {
            if (pending.storyId)
                activeStories.add(this.assetFileKey(`${pending.cardId}/${pending.storyId}`));
        }
        const activeStoryIds = new Set();
        for (const compressKey of this.pendingMemoryCompress) {
            activeStoryIds.add(this.assetFileKey(compressKey));
        }
        for (const key of this.workspaces.keys()) {
            if (storyCount <= WORKSPACES_MAX)
                break;
            if (!key.includes('/') || key === keepKey || activeStories.has(key) || this.openingWorkspaces.has(key))
                continue;
            const storyPart = key.slice(key.indexOf('/') + 1);
            if (activeStoryIds.has(storyPart))
                continue;
            this.workspaces.delete(key);
            storyCount -= 1;
        }
    }
    /** 资产初始状态与独立剧情状态共用文件面；storyId 缺省仅供初始状态面板及旧数据迁移。 */
    async storyWorkspace(cardId, storyId) {
        if (!storyId)
            return this.workspace(cardId);
        assertValidCardId(cardId);
        const cardRoot = join(this.paths.characters, cardId);
        const root = storyRoot(cardRoot, storyId);
        const key = this.assetFileKey(`${cardId}/${storyId}`);
        const cached = this.workspaces.get(key);
        if (cached?.storyStat) {
            const ledger = openLedger(cached.fs.root);
            if (cached.storyStat.epoch === ledger.epoch && !writtenSince(ledger, 'story.json', cached.storyStat.revision)) {
                const stat = await cached.plainFs.stat('story.json');
                if (stat && stat.mtimeMs === cached.storyStat.mtimeMs && stat.size === cached.storyStat.size) {
                    if (this.workspaces.get(key) === cached) {
                        this.workspaces.delete(key);
                        this.workspaces.set(key, cached);
                    }
                    return cached;
                }
            }
        }
        if (cached) {
            await readStory(cardRoot, storyId);
            const ledger = openLedger(cached.fs.root);
            const stat = await cached.plainFs.stat('story.json');
            cached.storyStat = stat ? { ...stat, revision: ledger.counter, epoch: ledger.epoch } : undefined;
            if (this.workspaces.get(key) === cached) {
                this.workspaces.delete(key);
                this.workspaces.set(key, cached);
            }
            return cached;
        }
        const opening = this.openingWorkspaces.get(key);
        if (opening)
            return opening;
        const promise = Promise.resolve().then(async () => {
            await readStory(cardRoot, storyId);
            const wal = new Wal(join(root, 'state/wal'));
            const fs = new WorkspaceFs(root, wal);
            const plainFs = new WorkspaceFs(root, null);
            const memory = new MemoryStore(plainFs);
            const deltas = new WorldDeltaStore(plainFs);
            if (this.markSweptRoot(key)) {
                await this.sweepTemps(root);
            }
            const ledger = openLedger(root);
            const stat = await plainFs.stat('story.json');
            const handle = {
                fs, plainFs, wal, memory, deltas,
                plain: { fs: plainFs, memory, deltas },
                storyStat: stat ? { ...stat, revision: ledger.counter, epoch: ledger.epoch } : undefined,
            };
            if (this.openingWorkspaces.get(key) === promise) {
                this.workspaces.set(key, handle);
                this.evictInactiveStoryWorkspaces(key);
            }
            return handle;
        });
        this.openingWorkspaces.set(key, promise);
        try {
            return await promise;
        }
        finally {
            if (this.openingWorkspaces.get(key) === promise)
                this.openingWorkspaces.delete(key);
        }
    }
    async discardUnboundStory(cardId, storyId, sessionId) {
        assertValidCardId(cardId);
        const cardRoot = join(this.paths.characters, cardId);
        await withWorkspaceLock(this.paths.sessions, () => withWorkspaceLock(cardRoot, async () => {
            const binding = await loadBinding(this.paths, sessionId);
            if (binding?.storyId === storyId)
                return;
            // loadBinding 的容错 null 也包含读取失败或损坏；有文件却无法确认归属时保留剧情。
            // rename 已完成而随后的读回暂失败，不能导致刚绑定成功的正文被失败清理删除。
            if (!binding && await new WorkspaceFs(this.paths.sessions, null).exists(basename(sessionFile(this.paths, sessionId))))
                return;
            await discardStory(cardRoot, storyId, sessionId);
            const key = this.assetFileKey(`${cardId}/${storyId}`);
            this.openingWorkspaces.delete(key);
            this.workspaces.delete(key);
            this.sweptRoots.delete(key);
            this.pendingMemoryCompress.delete(storyId);
            this.assetRevs.delete(this.assetRevisionKey(`chatlore:${cardId}:${storyId}`));
        }));
    }
    async listStories(cardId) {
        assertValidCardId(cardId);
        return listStories(join(this.paths.characters, cardId));
    }
    /** 准备子剧情，在副本内撤销未继承楼层；准备失败不改变源剧情，也不发布半成品。 */
    async forkStory(binding, sessionId, prepare, beforePublish) {
        const source = await this.storyWorkspace(binding.cardId, binding.storyId);
        const id = newStoryId();
        await snapshotStory({ cardRoot: join(this.paths.characters, binding.cardId), sourceRoot: source.fs.root,
            id, sessionId, includeWal: true, prepare, beforePublish });
        return id;
    }
    async listCharacters() {
        return listCharacters(this.paths.characters);
    }
    /** 收纳箱是角色资产视图；卡目录不搬动，已绑定剧情仍可按原 ID 继续读写。 */
    async listArchivedCharacters() {
        return listArchivedCharacters(this.paths.characters);
    }
    async archiveCharacter(cardId) {
        // 与 saveBinding/deleteCharacter 共用 sessions → card 锁序：归档与新绑定只能按一个顺序线性化。
        await withWorkspaceLock(this.paths.sessions, () => archiveCharacterOnDisk(this.paths.characters, cardId));
    }
    async restoreCharacter(cardId) {
        await withWorkspaceLock(this.paths.sessions, () => restoreCharacterOnDisk(this.paths.characters, cardId));
        // 角色恢复出收纳箱后，因收纳阻塞的原生分支接管允许在下一次读取时重新尝试一次。
        for (const [sessionId, entry] of [...this.terminalBindingAdoptions.entries()]) {
            if (!(entry.error instanceof CharacterArchivedError))
                continue;
            this.terminalBindingAdoptions.delete(sessionId);
            if (entry.retryWork && !this.clearedAdoptions.has(sessionId)) {
                this.bindingAdoptionRetries.set(sessionId, entry.retryWork);
            }
        }
    }
    /** 收纳箱存在性判定（fail-closed：标记文件存在即视为已收纳，即使内容损坏也不放行写操作）。 */
    async isCharacterArchived(cardId) {
        assertValidCardId(cardId);
        return new WorkspaceFs(join(this.paths.characters, cardId), null).exists(CHARACTER_ARCHIVE_FILE);
    }
    /**
     * 面板写入临界区：按 storyRoot → cardRoot 锁序串行化，与 deleteCharacter（sessions → cardRoot）
     * 互斥且严格遵守全仓 storyRoot → sessions → cardRoot 锁序（无死锁）。
     * 持有两级锁后再复核磁盘上的 card.json 与 story.json 存在性，阻止与 deleteCharacter 竞态时
     * 通过 mkdir({ recursive: true }) 复活已删角色/剧情的僵尸目录。
     */
    async withPanelWorkspaceLock(cardId, storyId, task, onMissingCard) {
        assertValidCardId(cardId);
        const cardRoot = join(this.paths.characters, cardId);
        const targetRoot = storyId ? storyRoot(cardRoot, storyId) : cardRoot;
        return withWorkspaceLock(targetRoot, () => withWorkspaceLock(cardRoot, async () => {
            const cardFs = new WorkspaceFs(cardRoot, null);
            if (!(await cardFs.exists('card.json')) || (await this.loadCharacter(cardId)) === null) {
                throw onMissingCard ? onMissingCard() : new Error(`角色 ${cardId} 不存在`);
            }
            if (storyId) {
                await readStory(cardRoot, storyId);
            }
            const ws = await this.plainWorkspace(cardId, storyId);
            return task(ws);
        }));
    }
    async loadCharacter(cardId) {
        // 解析缓存：card.json 的全部写路径都 bump card:/cardmeta:/charlore: 修订号，tag 变化即失效重读；
        // 仅改非提示词字段（boundLorebookIds）时只 bump cardmeta:，不打穿 standingRevTags。
        // 不缓存 null：磁盘上缺失或损坏的 card.json 修复后无需重启进程即可立即恢复读取。
        const cacheKey = this.assetFileKey(cardId);
        const tagOf = () => `${this.assetRevision(`card:${cardId}`)}:${this.assetRevision(`cardmeta:${cardId}`)}:${this.assetRevision(`charlore:${cardId}`)}`;
        const tag = tagOf();
        const cached = this.cardCache.get(cacheKey);
        if (cached && cached.tag === tag) {
            setLru(this.cardCache, cacheKey, cached, CARD_CACHE_MAX);
            return cached.value.cardId === cardId ? cached.value : { ...cached.value, cardId };
        }
        const value = await loadCharacter(this.paths.characters, cardId);
        if (tagOf() === tag) {
            if (value !== null)
                setLru(this.cardCache, cacheKey, { tag, value }, CARD_CACHE_MAX);
            else
                this.cardCache.delete(cacheKey);
        }
        return value;
    }
    /** 读取角色卡前端自定义 CSS（assets/custom.css）；仅用于前端沙箱 iframe 渲染，绝不进入模型提示词或 standing 指纹。 */
    async loadCharacterCustomCss(cardId) {
        assertValidCardId(cardId);
        const cacheKey = this.assetFileKey(cardId);
        const rev = this.assetRevision(`cardcss:${cardId}`);
        const cached = this.cardCssCache.get(cacheKey);
        if (cached && cached.rev === rev) {
            setLru(this.cardCssCache, cacheKey, cached, CARD_CACHE_MAX);
            return cached.value;
        }
        const raw = await this.plainFs(cardId).readText(CARD_CUSTOM_CSS_FILE);
        let value = '';
        if (raw !== null) {
            try {
                value = normalizeCardCustomCss(raw);
            }
            catch (error) {
                this.warn?.(`dsh-tavern: 角色 ${cardId} 的自定义 CSS 无效，已跳过注入：${error instanceof Error ? error.message : String(error)}`);
                value = '';
            }
        }
        if (this.assetRevision(`cardcss:${cardId}`) === rev) {
            setLru(this.cardCssCache, cacheKey, { rev, value }, CARD_CACHE_MAX);
        }
        return value;
    }
    openFloorSessionsForCard(cardId) {
        const key = (id) => process.platform === 'win32' ? id.toLowerCase() : id;
        const target = key(cardId);
        const sessions = [];
        for (const [sessionId, open] of this.openFloors.entries()) {
            if (key(open.cardId) === target)
                sessions.push(sessionId);
        }
        return sessions;
    }
    /**
     * 永久删除前的只读预检：列出角色的全部剧情并标注是否仍被会话绑定。
     * 当调用方提供宿主会话状态探测回调时，额外区分孤儿会话、宿主已归档会话与活跃会话。
     */
    async characterDeletePlan(cardId, classifySession) {
        assertValidCardId(cardId);
        const cardRoot = join(this.paths.characters, cardId);
        const snapshot = await withWorkspaceLock(this.paths.sessions, () => withWorkspaceLock(cardRoot, async () => {
            const bindingScan = await listBindingReferencesForCard(this.paths, cardId);
            const bound = new Set(bindingScan.storyIds);
            const stories = (await listStories(cardRoot)).map(story => ({ ...story, bound: bound.has(story.id) }));
            const openFloorSessionCount = this.openFloorSessionsForCard(cardId).length;
            return {
                stories,
                sessionIds: bindingScan.sessionIds,
                corruptBindingCount: bindingScan.corruptFiles.length,
                openFloorSessionCount,
            };
        }));
        let orphanSessionCount;
        let archivedSessionCount;
        let activeSessionCount;
        if (classifySession && snapshot.sessionIds.length > 0) {
            let orphan = 0;
            let archived = 0;
            let active = 0;
            let classified = 0;
            const statuses = await mapBounded(snapshot.sessionIds, (sessionId) => classifySession(sessionId).catch(() => 'unknown'));
            for (const status of statuses) {
                if (status === 'orphan') {
                    orphan++;
                    classified++;
                }
                else if (status === 'archived') {
                    archived++;
                    classified++;
                }
                else if (status === 'active') {
                    active++;
                    classified++;
                }
            }
            if (classified > 0) {
                orphanSessionCount = orphan;
                archivedSessionCount = archived;
                activeSessionCount = active;
            }
        }
        return {
            stories: snapshot.stories,
            boundSessionCount: snapshot.sessionIds.length,
            corruptBindingCount: snapshot.corruptBindingCount,
            ...(orphanSessionCount !== undefined ? { orphanSessionCount } : {}),
            ...(archivedSessionCount !== undefined ? { archivedSessionCount } : {}),
            ...(activeSessionCount !== undefined ? { activeSessionCount } : {}),
            ...(snapshot.openFloorSessionCount > 0 ? { openFloorSessionCount: snapshot.openFloorSessionCount } : {}),
        };
    }
    /**
     * 永久删除角色。会话锁先于卡锁，与 saveBinding（绑定 → 剧情快照）同序；
     * 有效收纳标记、引用检查与 rm 处在同一临界区，避免恢复后旧确认或预检后新绑定插入。
     * - 普通模式（force 未启用）：任一绑定、损坏 session JSON 或未确认剧情均拒绝（CharacterInUseError）。
     * - 强制模式（force=true）：仍要求有效收纳标记且当前无该卡进行中的生成楼层；
     *   先抢救内嵌书（若配置保留），定向清理确认归属该卡的会话绑定文件与运行态（不触碰无关损坏文件），
     *   再永久删除角色卡工作区与全部剧情。
     */
    async deleteCharacter(cardId, options = {}) {
        assertValidCardId(cardId);
        const cardRoot = join(this.paths.characters, cardId);
        const confirmed = new Set(options.discardStoryIds ?? []);
        const force = options.force === true;
        return withWorkspaceLock(this.paths.sessions, () => withWorkspaceLock(cardRoot, async () => {
            let archived = null;
            let archiveFailure;
            try {
                archived = await readCharacterArchiveMetadata(this.paths.characters, cardId);
            }
            catch (error) {
                archiveFailure = error;
            }
            if (!archived)
                throw new CharacterNotArchivedError(archiveFailure);
            const bindingScan = await listBindingReferencesForCard(this.paths, cardId);
            const stories = await listStories(cardRoot);
            if (force) {
                if (this.openFloorSessionsForCard(cardId).length > 0) {
                    throw new Error('该角色当前有正在进行中的生成轮次，请等待生成结束后再强制删除');
                }
            }
            else {
                const blocked = bindingScan.sessionIds.length > 0 || bindingScan.corruptFiles.length > 0;
                const references = {
                    sessionIds: bindingScan.sessionIds,
                    // 有绑定时整卡不能删，剧情全部计入引用；否则只报告用户未确认的剧情。
                    stories: blocked ? stories : stories.filter(story => !confirmed.has(story.id)),
                    corruptBindingFiles: bindingScan.corruptFiles,
                };
                if (references.sessionIds.length > 0 || references.stories.length > 0 || references.corruptBindingFiles.length > 0) {
                    throw new CharacterInUseError(references);
                }
            }
            let salvagedLorebook = null;
            if (!this.config.cascadeDeleteEmbeddedBook) {
                const book = await this.loadCharacterLorebookRaw(cardId);
                if (book) {
                    // 抢救只创建独立副本，不能按书内同名身份替换用户已有的库书。
                    salvagedLorebook = await this.salvageLorebook(book.name, book.json);
                }
            }
            let clearedBindingCount = 0;
            try {
                if (force) {
                    clearedBindingCount = await deleteBindingFilesForCard(this.paths, bindingScan.matchedFiles);
                    // 错名副本只清理文件，不能用它声明的会话 ID 撤销其它角色的运行态或分支凭据。
                    for (const sessionId of bindingScan.ownedSessionIds) {
                        this.clearOrDeferSessionRuntime(sessionId);
                        this.notifyMvuChanged(sessionId);
                        await deleteHostForkIdentity(this.paths, sessionId).catch(() => { });
                        await deleteHostForkAdoption(this.paths, sessionId).catch(() => { });
                    }
                }
                await deleteCharacterFromDisk(this.paths.characters, cardId);
            }
            finally {
                closeLedger(cardRoot, { prefix: true });
                this.bumpAssetRev(`card:${cardId}`);
                this.bumpAssetRev(`cardmeta:${cardId}`);
                this.bumpAssetRev(`cardcss:${cardId}`);
                this.bumpAssetRev(`charlore:${cardId}`);
                // 整卡目录已 rm（或 Windows 部分删除失败）：以 `${cardId}/` 为前缀的剧情句柄（含 Wal/MemoryStore）
                // 与正则/世界书/脚本/CSS 缓存一并逐出，避免部分删除失败时在进程内残留陈旧缓存。
                // Windows 的大小写别名指向同一目录，删除请求与已缓存的 cardId 未必同形；
                // 遗漏别名会让 saveBinding 的锁内存在性检查命中旧卡并重建孤儿剧情。
                const storageKey = (key) => process.platform === 'win32' ? key.toLowerCase() : key;
                const deletedKey = storageKey(cardId);
                for (const key of [...this.openingWorkspaces.keys()]) {
                    const normalized = storageKey(key);
                    if (normalized === deletedKey || normalized.startsWith(`${deletedKey}/`))
                        this.openingWorkspaces.delete(key);
                }
                for (const key of [...this.workspaces.keys()]) {
                    const normalized = storageKey(key);
                    if (normalized === deletedKey || normalized.startsWith(`${deletedKey}/`))
                        this.workspaces.delete(key);
                }
                for (const key of [...this.sweptRoots]) {
                    if (key === deletedKey || key.startsWith(`${deletedKey}/`))
                        this.sweptRoots.delete(key);
                }
                for (const key of [...this.pendingMemoryCompress]) {
                    if (storageKey(key) === deletedKey)
                        this.pendingMemoryCompress.delete(key);
                }
                for (const story of stories) {
                    this.pendingMemoryCompress.delete(story.id);
                }
                for (const key of [...this.cardCache.keys()]) {
                    if (storageKey(key) === deletedKey)
                        this.cardCache.delete(key);
                }
                for (const key of [...this.cardCssCache.keys()]) {
                    if (storageKey(key) === deletedKey)
                        this.cardCssCache.delete(key);
                }
                for (const key of [...this.charLoreCache.keys()]) {
                    if (storageKey(key) === deletedKey)
                        this.charLoreCache.delete(key);
                }
                for (const key of [...this.cardRegexCache.keys()]) {
                    if (storageKey(key) === deletedKey)
                        this.cardRegexCache.delete(key);
                }
                for (const key of [...this.charScriptCache.keys()]) {
                    if (storageKey(key) === deletedKey)
                        this.charScriptCache.delete(key);
                }
                const chatLorePrefix = this.assetRevisionKey(`chatlore:${cardId}:`);
                for (const key of [...this.assetRevs.keys()]) {
                    if (key.startsWith(chatLorePrefix))
                        this.assetRevs.delete(key);
                }
            }
            return force ? { salvagedLorebook, clearedBindingCount } : { salvagedLorebook };
        }));
    }
    /** 抢救的分配与写入共用资产锁；按实际路径探测占位，不复用同身份旧后缀或 Windows 别名。 */
    async salvageLorebook(base, json) {
        const fs = await this.rootFs();
        return withWorkspaceLock(fs.root, async () => {
            const clean = this.assetFileId(base.trim() || 'embedded-book');
            const id = await this.probeAvailableAssetId(clean, candidate => fs.exists(`library/lorebooks/${candidate}.json`), await this.assetFileIds(fs, 'library/lorebooks'));
            const path = `library/lorebooks/${id}.json`;
            // 写入前再次确认占位；抢救失败可重试，但绝不能覆盖已有正文。
            if (await fs.exists(path))
                throw new Error('抢救世界书没有可用的空闲文件名，请保留角色并重试');
            const content = stringField(json, 'name') === null && json !== null && typeof json === 'object' && !Array.isArray(json)
                ? { ...json, name: id } : json;
            try {
                await fs.writeText(path, JSON.stringify(content, null, 2) + '\n');
            }
            finally {
                this.bumpAssetRev(`lore:${id}`);
            }
            return id;
        });
    }
    /** 资产锁内按目录占位选择数字后缀，跳过已有文件后复核候选；不依赖时钟，也不重复读取占位正文。 */
    async probeAvailableAssetId(base, taken, occupiedIds) {
        const occupied = new Set(occupiedIds.map(id => this.assetFileKey(id)));
        for (let suffix = 1;; suffix++) {
            const candidate = suffix === 1 ? base : `${base}-${suffix}`;
            if (!occupied.has(this.assetFileKey(candidate)) && !(await taken(candidate)))
                return candidate;
        }
    }
    async readAssetCandidates(fs, dir, base) {
        const baseKey = this.assetFileKey(base);
        const ids = await this.assetFileIds(fs, dir);
        const candidates = ids.filter((candidate) => {
            const key = this.assetFileKey(candidate);
            return key === baseKey || (key.startsWith(`${baseKey}-`) && /^\d+$/.test(key.slice(baseKey.length + 1)));
        });
        const raws = candidates.length > 0 ? await fs.readTextMany(candidates.map((candidate) => `${dir}/${candidate}.json`)) : [];
        const entries = [];
        for (const [index, candidate] of candidates.entries()) {
            const raw = raws[index] ?? null;
            if (raw === null)
                continue;
            let existing = null;
            let existingSourceId = null;
            try {
                const json = JSON.parse(raw);
                existing = stringField(json, 'identifier') ?? stringField(json, 'id') ?? stringField(json, 'name');
                existingSourceId = stringField(json, 'sourceId');
            }
            catch {
                existing = null;
                existingSourceId = null;
            }
            entries.push({ candidate, key: this.assetFileKey(candidate), existing, existingSourceId });
        }
        return { ids, entries };
    }
    /**
     * assetFileId 多对一净化的冲突检测（问题5修复）：不同显示名可能净化成同一文件 id
     * （「主线 设定」/「主线?设定」→「主线_设定」），后保存者会静默覆盖前者。
     * 先在 base 与数字后缀中定位既有身份，再为新资产寻找空槽；不能让较早的空槽
     * 截断身份查找。同身份多份时无法凭修订推断用户选择，必须显式指定文件 ID。
     * 返回目录中的实际拼写，身份字符串仍严格比较；调用方持有整个资产读改写锁。
     */
    async resolveAssetWriteId(fs, dir, name, sameAsset, expectedRevision) {
        const base = this.assetFileId(name);
        const baseKey = this.assetFileKey(base);
        const matches = [];
        const { ids, entries } = await this.readAssetCandidates(fs, dir, base);
        for (const { candidate, key, existing: baseExisting, existingSourceId } of entries) {
            let existing = baseExisting;
            if (existingSourceId !== null && (sameAsset(existingSourceId) || expectedRevision === null))
                existing = existingSourceId;
            // base 是调用方传回的直接目标，保留旧文件缺身份时的修复入口；未知后缀
            // 只接受实际内部身份，不能把坏文件猜成某个资产。Windows fallback 用请求名。
            if (existing !== null ? sameAsset(existing) : key === baseKey && sameAsset(base))
                matches.push(candidate);
        }
        if (matches.length > 1)
            throw new Error('资产身份对应多个文件，请按实际文件 ID 打开后保存');
        if (matches.length === 1)
            return matches[0];
        return this.probeAvailableAssetId(base, async (candidate) => await fs.readText(`${dir}/${candidate}.json`) !== null, ids);
    }
    async resolveExistingAssetId(fs, dir, name) {
        const base = this.assetFileId(name);
        if (base === name)
            return base;
        const baseKey = this.assetFileKey(base);
        const matches = [];
        let fallbackLegacy = null;
        const { entries } = await this.readAssetCandidates(fs, dir, base);
        for (const { candidate, key, existing, existingSourceId } of entries) {
            if (existingSourceId === name || existing === name)
                matches.push(candidate);
            if (key === baseKey && existing === null && existingSourceId === null)
                fallbackLegacy = candidate;
        }
        // 原始身份不是文件定位信息；多份匹配时与保存入口一致，必须由调用方明确选择。
        if (matches.length > 1)
            throw new Error('资产身份对应多个文件，请按实际文件 ID 打开后操作');
        return matches[0] ?? fallbackLegacy;
    }
    /** 会话迁移只收集绑定实际引用的共享资产；调用方持有根资产锁直到快照完成。 */
    async sessionArchiveAssetPaths(binding) {
        const fs = await this.rootFs(), paths = new Set();
        const add = async (directory, id) => {
            if (!id || id === '@dsh/character')
                return;
            const resolved = await this.resolveExistingAssetId(fs, directory, id);
            if (!resolved || !(await fs.exists(`${directory}/${resolved}.json`))) {
                const label = directory === 'library/presets' ? '预设' : directory === 'library/lorebooks' ? '世界书' : '用户人设';
                throw new Error(`会话引用的共享资产不存在，无法完整导出（${label}）`);
            }
            paths.add(`${directory}/${resolved}.json`);
            if (directory === 'personas' && await fs.exists(`${directory}/${resolved}.png`))
                paths.add(`${directory}/${resolved}.png`);
        };
        await add('library/presets', binding.presetId);
        await add('personas', binding.personaId);
        const persona = await this.loadPersona(binding.personaId, true);
        for (const id of new Set([...binding.lorebookIds, ...(binding.characterLorebookIds ?? []), binding.characterLorebookId, persona?.lorebookId])) {
            await add('library/lorebooks', id);
        }
        for (const path of ['library/helper-scripts.json', 'regex/rules.json']) {
            if (!(await fs.exists(path)))
                continue;
            const text = await fs.readText(path);
            if (text !== null) {
                try {
                    const parsed = JSON.parse(text);
                    // 空数组（[]）等价于未配置全局规则/脚本，不随单会话迁出，避免误拦多会话目标工作区。
                    if (Array.isArray(parsed) && parsed.length === 0)
                        continue;
                }
                catch {
                    // 损坏的全局配置文件保留在导出清单中，交由后续严格校验拒绝而非静默忽略。
                }
            }
            paths.add(path);
        }
        return [...paths].sort();
    }
    /** 迁移发布新共享文件后作废已缓存的缺失资产；既有资产从不被导入覆盖。 */
    invalidateSessionArchiveAssets(paths) {
        for (const path of paths) {
            const match = /^(library\/presets|library\/lorebooks|personas)\/([^/]+)\.json$/.exec(path);
            if (match) {
                const kind = match[1] === 'library/presets' ? 'preset' : match[1] === 'library/lorebooks' ? 'lore' : 'persona';
                const fileId = match[2];
                const baseMatch = /^(.+)-\d+$/.exec(fileId);
                this.bumpNamedAssetRev(kind, fileId, baseMatch?.[1]);
                if (kind === 'persona') {
                    this.personaListRev++;
                    this.personaListCache = null;
                }
            }
            if (path === 'library/helper-scripts.json') {
                this.bumpAssetRev('helper:global');
                this.globalScriptCache = null;
            }
            if (path === 'regex/rules.json')
                this.bumpAssetRev('regex:global');
        }
    }
    /** 角色目录可能此前被查询并缓存为缺失；迁移发布后必须使该缓存和卡级正则失效。 */
    invalidateSessionArchiveCard(cardId) {
        this.bumpAssetRev(`card:${cardId}`);
        this.bumpAssetRev(`charlore:${cardId}`);
        this.invalidateCardRegex(cardId);
    }
    /** 文件名比较遵守宿主文件系统，目录清单保留实际拼写以便修订号与缓存定位一致。 */
    assetFileKey(id) {
        return process.platform === 'win32' ? id.toLowerCase() : id;
    }
    async assetFileIds(fs, dir) {
        return (await fs.list(dir, { recursive: false }))
            .filter(file => this.assetFileKey(file).endsWith('.json')).map(file => file.slice(0, -5));
    }
    /** 删除角色卡内嵌世界书（规范字段、兼容别名、独立资产与 PNG 元数据一并清理）。非楼层写入，不记 WAL。 */
    async deleteCharacterLorebook(cardId, beforeWrite) {
        assertValidCardId(cardId);
        return withWorkspaceLock(join(this.paths.characters, cardId), async () => {
            const charWs = await this.loadCharacter(cardId);
            if (!charWs)
                throw new Error(`角色 ${cardId} 不存在`);
            const fs = this.plainFs(cardId);
            if (await fs.exists(CHARACTER_ARCHIVE_FILE)) {
                throw new CharacterArchivedError('角色已在收纳箱，请先恢复后再修改角色资产');
            }
            const cleaned = withoutEmbeddedCharacterBook(charWs.card);
            // 先完成元数据清洗与 PNG 重嵌计算；坏图会在任何删除/写入前失败，不留下半清理状态。
            const metadata = preferredCardMetadata(cleaned);
            const next = { ...cleaned, spec: syncedCardSpec(cleaned.spec, metadata), raw: metadata };
            const currentPng = await fs.readBytes('card.png');
            const rewrittenPng = currentPng
                ? embedCardInPng(currentPng, metadata, next.spec)
                : null;
            const { pngBytes: _png, ...cardJson } = next;
            const cardText = serializeStoredCard(cardJson);
            beforeWrite?.();
            try {
                await fs.delete('assets/character-book.json');
                await fs.writeText('card.json', cardText);
                if (rewrittenPng)
                    await fs.writeBytes('card.png', rewrittenPng);
            }
            finally {
                this.bumpAssetRev(`charlore:${cardId}`);
            }
        });
    }
    /** 将导入角色卡扩展里的世界书线索（dsh_tavern.boundLorebookIds / ST extensions.world）按精确 ID 或唯一内部书名匹配到现有公共库。 */
    async resolveImportedLorebookHints(hints) {
        if (hints.length === 0)
            return [];
        const libraryIds = await this.listLorebooks();
        if (libraryIds.length === 0)
            return [];
        const exactSet = new Set(libraryIds);
        const lowerMap = new Map();
        for (const id of libraryIds) {
            const key = id.toLowerCase();
            const bucket = lowerMap.get(key);
            if (bucket)
                bucket.push(id);
            else
                lowerMap.set(key, [id]);
        }
        let nameMap = null;
        const ensureNameMap = async () => {
            if (nameMap)
                return nameMap;
            nameMap = new Map();
            const loaded = await mapBounded(libraryIds, async (id) => ({
                id,
                json: await this.loadLorebookJson(id).catch(() => null),
            }));
            for (const { id, json } of loaded) {
                const title = stringField(json, 'name');
                if (!title)
                    continue;
                const bucket = nameMap.get(title);
                if (bucket)
                    bucket.push(id);
                else
                    nameMap.set(title, [id]);
            }
            return nameMap;
        };
        const matched = [];
        const seen = new Set();
        for (const hint of hints) {
            let resolved = null;
            if (exactSet.has(hint)) {
                resolved = hint;
            }
            else {
                const byLower = lowerMap.get(hint.toLowerCase());
                if (byLower?.length === 1) {
                    resolved = byLower[0];
                }
                else {
                    const byName = (await ensureNameMap()).get(hint);
                    if (byName?.length === 1)
                        resolved = byName[0];
                }
            }
            if (resolved && !seen.has(resolved)) {
                seen.add(resolved);
                matched.push(resolved);
                if (matched.length >= MAX_CHARACTER_BOUND_LOREBOOKS)
                    break;
            }
        }
        return matched;
    }
    /** 导入角色卡（PNG/JSON 字节），落盘工作区并初始化索引。 */
    async importCharacter(fileName, bytes, opts) {
        const isPng = /\.png$/i.test(fileName);
        if (!isPng && bytes.byteLength > 24 * 1024 * 1024) {
            throw new Error('JSON 角色卡超过大小上限（24MiB）');
        }
        const parsed = isPng ? parsePngCard(bytes) : parseJsonCard(JSON.parse(new TextDecoder().decode(bytes)));
        const boundLorebookIds = await this.resolveImportedLorebookHints(extractCardExtensionLorebookHints(parsed));
        const card = boundLorebookIds.length > 0 ? { ...parsed, boundLorebookIds } : parsed;
        const ws = await importCardToWorkspace(this.paths.characters, card, opts);
        this.bumpAssetRev(`card:${ws.cardId}`);
        this.bumpAssetRev(`cardmeta:${ws.cardId}`);
        this.bumpAssetRev(`cardcss:${ws.cardId}`);
        this.invalidateCardRegex(ws.cardId);
        return ws;
    }
    /**
     * 读取角色卡内嵌世界书原文（card.characterBook 优先，否则 assets/character-book.json）。
     * 供组装管线、工具与设置面板共用，避免只认 library/lorebooks 而漏掉卡内书。
     */
    async loadCharacterLorebookRaw(cardId) {
        const charWs = await this.loadCharacter(cardId);
        if (!charWs)
            return null;
        const book = charWs.card.characterBook;
        if (book) {
            const json = book.raw ?? { name: book.name ?? charWs.card.name, entries: book.entries };
            return { name: book.name ?? charWs.card.name, json, entryCount: book.entries.length };
        }
        const handle = await this.workspace(cardId);
        const file = await handle.fs.readText('assets/character-book.json');
        if (file === null)
            return null;
        try {
            const json = JSON.parse(file);
            const normalized = normalizeBook(json);
            if (!normalized)
                return null;
            return { name: normalized.name ?? charWs.card.name, json: normalized.raw ?? json, entryCount: normalized.entries.length };
        }
        catch {
            return null;
        }
    }
    /** 读取并缓存角色卡内嵌世界书归一化条目（card:/charlore: 修订号变化即失效重算）。 */
    async loadCharacterLorebookEntries(cardId) {
        const cacheKey = this.assetFileKey(cardId);
        const tagOf = () => `${this.assetRevision(`card:${cardId}`)}:${this.assetRevision(`charlore:${cardId}`)}`;
        const tag = tagOf();
        const cached = this.charLoreCache.get(cacheKey);
        if (cached && cached.tag === tag) {
            setLru(this.charLoreCache, cacheKey, cached, CARD_CACHE_MAX);
            return cached.value;
        }
        const embedded = await this.loadCharacterLorebookRaw(cardId);
        const value = embedded ? parseLorebook(embedded.json, { source: 'character', sourceRef: cardId }) : [];
        if (tagOf() === tag) {
            setLru(this.charLoreCache, cacheKey, { tag, value }, CARD_CACHE_MAX);
        }
        return value;
    }
    async saveCharacterLorebook(cardId, json, expectedRevision, beforeWrite) {
        assertValidCardId(cardId);
        return withWorkspaceLock(join(this.paths.characters, cardId), async () => {
            const charWs = await this.loadCharacter(cardId);
            if (!charWs)
                throw new Error(`角色 ${cardId} 不存在`);
            const fs = this.plainFs(cardId);
            if (await fs.exists(CHARACTER_ARCHIVE_FILE)) {
                throw new CharacterArchivedError('角色已在收纳箱，请先恢复后再修改角色资产');
            }
            let book = normalizeBook(json);
            if (!book) {
                if (Array.isArray(json) && json.length === 0) {
                    book = { name: charWs.card.name, entries: [], raw: { name: charWs.card.name, entries: [] } };
                }
                else if (isRecord(json) && (Array.isArray(json.entries) || isRecord(json.entries))) {
                    const raw = { ...json, name: charWs.card.name };
                    book = { name: charWs.card.name, entries: [], raw };
                }
            }
            if (!book)
                throw new Error('内嵌世界书缺少合法结构');
            const storedJson = book.raw ?? json;
            if (expectedRevision !== undefined) {
                const current = await this.loadCharacterLorebookRaw(cardId);
                if ((current ? jsonEditRevision(current.json) : null) !== expectedRevision) {
                    throw new Error('内嵌世界书已被修改或删除，请保留草稿并重新打开后再保存');
                }
            }
            // 旧卡可能同时含 character_book/lorebook/characterBook/world 等兼容落点；
            // 先统一清除，再只写一个 canonical character_book，避免导出时新旧两本书并存。
            const cleaned = withoutEmbeddedCharacterBook(charWs.card);
            const nextWithoutRaw = { ...cleaned, characterBook: book };
            const metadata = attachCharacterBookMetadata(cleaned, book);
            const next = {
                ...nextWithoutRaw,
                spec: syncedCardSpec(cleaned.spec, metadata),
                raw: metadata,
            };
            const { pngBytes: _png, ...cardJson } = next;
            // 先过存储上限，避免只写出独立世界书而 card.json 被拒绝。
            const cardText = serializeStoredCard(cardJson);
            const bookText = JSON.stringify(storedJson, null, 2) + '\n';
            if (Buffer.byteLength(bookText, 'utf8') > MAX_STORED_CARD_JSON_BYTES) {
                throw new Error(`角色内嵌世界书超过存储上限（${MAX_STORED_CARD_JSON_BYTES / 1024 / 1024}MB），未写入`);
            }
            beforeWrite?.();
            try {
                await fs.writeText('assets/character-book.json', bookText);
                await fs.writeText('card.json', cardText);
            }
            finally {
                this.bumpAssetRev(`charlore:${cardId}`);
            }
            return { name: book.name ?? charWs.card.name, entryCount: book.entries.length, revision: jsonEditRevision(storedJson) };
        });
    }
    async saveCharacter(cardId, patch, expectedRevision) {
        assertValidCardId(cardId);
        const { customCss: patchCss, ...cardPatch } = patch;
        const normalizedCss = patchCss === undefined ? undefined : normalizeCardCustomCss(patchCss);
        return withWorkspaceLock(join(this.paths.characters, cardId), async () => {
            const charWs = await this.loadCharacter(cardId);
            if (!charWs)
                throw new Error(`角色 ${cardId} 不存在`);
            const fs = this.plainFs(cardId);
            if (await fs.exists(CHARACTER_ARCHIVE_FILE)) {
                throw new CharacterArchivedError('角色已在收纳箱，请先恢复后再修改角色资产');
            }
            const existingCss = await this.loadCharacterCustomCss(cardId);
            // 工作区锁同时覆盖版本比较和写入；旧编辑器不能把新正文覆盖回去。
            if (expectedRevision !== undefined && expectedRevision !== characterEditRevision(charWs.card, existingCss)) {
                throw new Error('角色已被其他编辑器修改；草稿已保留，请复制草稿后重新打开角色并合并修改');
            }
            if (cardPatch.name !== undefined && !cardPatch.name.trim())
                throw new Error('角色名不能为空');
            const next = applyCharacterPatch(charWs.card, cardPatch);
            const definedKeys = Object.entries(cardPatch)
                .filter(([, value]) => value !== undefined)
                .map(([key]) => key);
            const nonBoundKeys = definedKeys.filter((key) => key !== 'boundLorebookIds');
            // 检查所有传入的非绑定字段（包含测试/扩展路径传入的 characterBook/regexScripts 等）以及 V1→V2 升级。
            const cardDataChanged = (nonBoundKeys.length > 0 && next.spec !== charWs.card.spec)
                || nonBoundKeys.some((key) => JSON.stringify(next[key] ?? null)
                    !== JSON.stringify(charWs.card[key] ?? null));
            const boundChanged = definedKeys.includes('boundLorebookIds')
                && JSON.stringify(next.boundLorebookIds ?? []) !== JSON.stringify(charWs.card.boundLorebookIds ?? []);
            const nextCss = normalizedCss === undefined ? existingCss : normalizedCss;
            const cssChanged = normalizedCss !== undefined && nextCss !== existingCss;
            if (cardDataChanged || boundChanged) {
                const { pngBytes: _png, ...cardJson } = next;
                const cardText = serializeStoredCard(cardJson);
                try {
                    await fs.writeText('card.json', cardText);
                }
                finally {
                    // 仅改绑定世界书时只 bump cardmeta:，不打穿已有会话的 standing 前缀缓存。
                    if (cardDataChanged)
                        this.bumpAssetRev(`card:${cardId}`);
                    else
                        this.bumpAssetRev(`cardmeta:${cardId}`);
                }
            }
            if (cssChanged) {
                try {
                    if (nextCss) {
                        await fs.ensureDir('assets');
                        await fs.writeText(CARD_CUSTOM_CSS_FILE, nextCss);
                    }
                    else {
                        await fs.delete(CARD_CUSTOM_CSS_FILE);
                    }
                }
                finally {
                    // 自定义 CSS 仅用于前端沙箱渲染，独立修订键，绝不打穿 standing 前缀缓存。
                    this.bumpAssetRev(`cardcss:${cardId}`);
                }
            }
            return { cardId, name: next.name, revision: characterEditRevision(next, nextCss) };
        });
    }
    /**
     * 从世界书侧批量维护某本公共库世界书与多张活跃角色卡的默认绑定关系。
     * 仅修改绑定状态真正变化的角色卡，且只 bump `cardmeta:` 不打穿 standing 缓存。
     */
    async setLorebookCharacters(lorebookName, cardIds) {
        const library = await this.listLorebooks();
        if (!library.includes(lorebookName)) {
            throw new Error(`世界书「${lorebookName}」不存在`);
        }
        const desired = new Set();
        for (const id of cardIds) {
            assertValidCardId(id);
            desired.add(id);
        }
        const active = await this.listCharacters();
        const activeSet = new Set(active.map((item) => item.cardId));
        for (const id of desired) {
            if (!activeSet.has(id)) {
                if (await this.isCharacterArchived(id).catch(() => false)) {
                    throw new CharacterArchivedError('所选角色已在收纳箱，请先恢复后再修改绑定世界书');
                }
                throw new Error(`角色 ${id} 不存在`);
            }
        }
        const affectedCardIds = [];
        for (const item of active) {
            const currentBound = item.boundLorebookIds ?? [];
            const hasBook = currentBound.includes(lorebookName);
            const wantBook = desired.has(item.cardId);
            if (hasBook === wantBook)
                continue;
            const cardId = item.cardId;
            const changed = await withWorkspaceLock(join(this.paths.characters, cardId), async () => {
                const charWs = await this.loadCharacter(cardId);
                if (!charWs)
                    return false;
                const fs = this.plainFs(cardId);
                if (await fs.exists(CHARACTER_ARCHIVE_FILE)) {
                    if (wantBook)
                        throw new CharacterArchivedError('所选角色已在收纳箱，请先恢复后再修改绑定世界书');
                    return false;
                }
                const prev = normalizeBoundLorebookIds(charWs.card.boundLorebookIds);
                const already = prev.includes(lorebookName);
                if (already === wantBook)
                    return false;
                if (wantBook && prev.length >= MAX_CHARACTER_BOUND_LOREBOOKS) {
                    throw new Error(`角色「${charWs.card.name}」绑定的世界书已达上限（${MAX_CHARACTER_BOUND_LOREBOOKS}）`);
                }
                const nextList = wantBook ? [...prev, lorebookName] : prev.filter((id) => id !== lorebookName);
                const next = applyCharacterPatch(charWs.card, { boundLorebookIds: nextList });
                const { pngBytes: _png, ...cardJson } = next;
                const cardText = serializeStoredCard(cardJson);
                try {
                    await fs.writeText('card.json', cardText);
                }
                finally {
                    this.bumpAssetRev(`cardmeta:${cardId}`);
                }
                return true;
            });
            if (changed)
                affectedCardIds.push(cardId);
        }
        return { updated: affectedCardIds.length, affectedCardIds };
    }
    async createCharacter(name) {
        const card = createBlankCard(name);
        const ws = await importCardToWorkspace(this.paths.characters, card);
        this.bumpAssetRev(`card:${ws.cardId}`);
        return ws;
    }
    /** 脚本树修订只覆盖脚本资产；用户同时修改描述等其它字段时，保存脚本不得覆盖它们。 */
    async getCharacterHelperScripts(cardId) {
        assertValidCardId(cardId);
        const cacheKey = this.assetFileKey(cardId);
        const rev = this.assetRevision(`card:${cardId}`);
        const cached = this.charScriptCache.get(cacheKey);
        if (cached && cached.rev === rev) {
            setLru(this.charScriptCache, cacheKey, cached, CARD_CACHE_MAX);
            return { cardId, trees: structuredClone(cached.value.trees), revision: cached.value.revision };
        }
        const character = await this.loadCharacter(cardId);
        if (!character)
            throw new Error('角色不存在');
        const trees = characterHelperScripts(character.card.extensions);
        const revision = createHash('sha256').update(JSON.stringify(helperJson(trees, 4 * 1024 * 1024))).digest('hex');
        if (this.assetRevision(`card:${cardId}`) === rev) {
            setLru(this.charScriptCache, cacheKey, { rev, value: { cardId, trees: structuredClone(trees), revision } }, CARD_CACHE_MAX);
        }
        return { cardId, trees, revision };
    }
    async saveCharacterHelperScripts(cardId, revision, input, beforeWrite) {
        assertValidCardId(cardId);
        const trees = parseHelperScriptTrees(input);
        // 归一化后再次校验预算，确保写出的资产下一次能够直接读取。
        parseHelperScriptTrees(trees);
        return withWorkspaceLock(join(this.paths.characters, cardId), async () => {
            const workspace = await this.loadCharacter(cardId);
            if (!workspace)
                throw new Error('角色不存在');
            if (await this.plainFs(cardId).exists(CHARACTER_ARCHIVE_FILE)) {
                throw new CharacterArchivedError('角色已在收纳箱，请先恢复后再修改角色资产');
            }
            const current = await this.getCharacterHelperScripts(cardId);
            beforeWrite?.();
            if (JSON.stringify(current.trees) === JSON.stringify(trees))
                return current;
            if (current.revision !== revision)
                throw new Error('脚本库已被其他编辑器修改，请重新读取后合并');
            const extensions = { ...workspace.card.extensions, tavern_helper: { ...characterHelperSettings(workspace.card.extensions), scripts: trees } };
            delete extensions.TavernHelper_scripts;
            const { pngBytes: _png, ...card } = workspace.card;
            const nextSpec = card.spec === 'chara_card_v1' || card.spec === 'unknown' ? 'chara_card_v2' : card.spec;
            const raw = cardToStJson({ ...card, extensions, pngBytes: null });
            const cardText = serializeStoredCard({ ...card, spec: nextSpec, extensions, raw });
            beforeWrite?.();
            try {
                await this.plainFs(cardId).writeText('card.json', cardText);
            }
            finally {
                this.bumpAssetRev(`card:${cardId}`);
            }
            return this.getCharacterHelperScripts(cardId);
        });
    }
    async exportCharacter(cardId) {
        const charWs = await this.loadCharacter(cardId);
        if (!charWs)
            throw new Error(`角色 ${cardId} 不存在`);
        const customCss = await this.loadCharacterCustomCss(cardId);
        const json = cardToStJson(charWs.card, { customCss, includeBoundLorebooks: true });
        const handle = await this.workspace(cardId);
        const png = await handle.fs.readBytes('card.png');
        const embedded = embedCardInPng(png, json, charWs.card.spec);
        return { json, pngBase64: Buffer.from(embedded).toString('base64'), name: charWs.card.name };
    }
    /** 全局脚本与预设脚本是共享资产；运行变量继续归属当前剧情，不在此处初始化。 */
    async getHelperScriptLibrary(target) {
        if (target.type === 'character') {
            const library = await this.getCharacterHelperScripts(target.cardId);
            return { target: { type: 'character', cardId: library.cardId }, revision: library.revision, trees: library.trees };
        }
        if (target.type === 'global') {
            const fs = await this.rootFs();
            const ledger = openLedger(fs.root);
            const rev = this.assetRevision('helper:global');
            const ledgerRev = ledger.counter;
            const epoch = ledger.epoch;
            const stat = await fs.stat('library/helper-scripts.json');
            const cached = this.globalScriptCache;
            if (cached &&
                cached.rev === rev &&
                cached.epoch === epoch &&
                !writtenSince(ledger, 'library/helper-scripts.json', cached.ledgerRev) &&
                (cached.stat === null || stat === null ? cached.stat === stat : cached.stat.mtimeMs === stat.mtimeMs && cached.stat.size === stat.size)) {
                return { target: { type: 'global' }, trees: structuredClone(cached.value.trees), revision: cached.value.revision };
            }
            const raw = stat === null ? null : await fs.readText('library/helper-scripts.json');
            const input = raw !== null ? JSON.parse(raw) : [];
            const trees = parseHelperScriptTrees(input);
            const revision = createHash('sha256').update(JSON.stringify(helperJson(trees, 4 * 1024 * 1024))).digest('hex');
            const afterStat = await fs.stat('library/helper-scripts.json');
            if (this.assetRevision('helper:global') === rev &&
                !writtenSince(ledger, 'library/helper-scripts.json', ledgerRev) &&
                ledger.epoch === epoch &&
                (afterStat === null || stat === null ? afterStat === stat : afterStat.mtimeMs === stat.mtimeMs && afterStat.size === stat.size)) {
                this.globalScriptCache = { rev, stat, ledgerRev, epoch, value: { target: { type: 'global' }, trees: structuredClone(trees), revision } };
            }
            return { target: { type: 'global' }, trees, revision };
        }
        if (target.type === 'preset') {
            if (!target.presetId)
                throw new Error('预设 ID 不能为空');
            const resolved = this.assetFileId(target.presetId) !== target.presetId ? await this.resolveExistingAssetId(await this.rootFs(), 'library/presets', target.presetId) : this.assetFileId(target.presetId);
            const id = resolved;
            if (!id)
                throw new Error('预设不存在或无法读取');
            const cacheKey = this.assetFileKey(id);
            const rev = this.assetRevision(`preset:${id}`);
            const cached = this.presetScriptCache.get(cacheKey);
            if (cached && cached.rev === rev) {
                setLru(this.presetScriptCache, cacheKey, cached, PRESET_CACHE_MAX);
                return { target: { type: 'preset', presetId: id }, trees: structuredClone(cached.value.trees), revision: cached.value.revision };
            }
            const preset = await this.loadPreset(id);
            if (!preset)
                throw new Error('预设不存在或无法读取');
            const input = helperScriptSettings(preset.helperSettings ?? {}).scripts;
            const trees = parseHelperScriptTrees(input);
            const revision = createHash('sha256').update(JSON.stringify(helperJson(trees, 4 * 1024 * 1024))).digest('hex');
            if (this.assetRevision(`preset:${id}`) === rev) {
                setLru(this.presetScriptCache, cacheKey, { rev, value: { target: { type: 'preset', presetId: id }, trees: structuredClone(trees), revision } }, PRESET_CACHE_MAX);
            }
            return { target: { type: 'preset', presetId: id }, trees, revision };
        }
        throw new Error('脚本库类型无效');
    }
    async saveHelperScriptLibrary(target, revision, input, beforeWrite) {
        if (target.type === 'character') {
            const library = await this.saveCharacterHelperScripts(target.cardId, revision, input, beforeWrite);
            return { target: { type: 'character', cardId: library.cardId }, revision: library.revision, trees: library.trees };
        }
        const trees = parseHelperScriptTrees(parseHelperScriptTrees(input)), fs = await this.rootFs();
        return withWorkspaceLock(fs.root, async () => {
            const current = await this.getHelperScriptLibrary(target);
            beforeWrite?.();
            if (JSON.stringify(current.trees) === JSON.stringify(trees))
                return current;
            if (current.revision !== revision)
                throw new Error('脚本库已被其他编辑器修改，请重新读取后合并');
            if (current.target.type === 'global') {
                try {
                    await fs.writeText('library/helper-scripts.json', JSON.stringify(trees, null, 2) + '\n');
                }
                finally {
                    this.bumpAssetRev('helper:global');
                    this.globalScriptCache = null;
                }
            }
            else if (current.target.type === 'preset') {
                const id = current.target.presetId, preset = await this.loadPreset(id);
                if (!id || !preset)
                    throw new Error('预设不存在或无法读取');
                beforeWrite?.();
                try {
                    await fs.writeText(`library/presets/${id}.json`, JSON.stringify({ ...preset, helperSettings: { ...preset.helperSettings, scripts: trees } }, null, 2) + '\n');
                }
                finally {
                    this.bumpAssetRev(`preset:${id}`);
                }
            }
            return this.getHelperScriptLibrary(current.target);
        });
    }
    /** 沙箱只选择库类型，资产身份始终从绑定中派生；绑定锁覆盖校验到资产落盘。 */
    helperScriptBinding(binding) {
        if (!binding?.storyId)
            throw new Error('会话未绑定可用剧情');
        if (!this.config.interactiveCards || binding.interactiveCards === false)
            throw new Error('交互卡已关闭');
        const revision = createHash('sha256').update(JSON.stringify([binding.cardId, binding.presetId, binding.storyId])).digest('hex');
        const target = (type) => {
            if (type === 'global')
                return { type };
            if (type === 'character')
                return { type, cardId: binding.cardId };
            if (type === 'preset' && binding.presetId)
                return { type, presetId: binding.presetId };
            throw new Error('未绑定目标脚本库');
        };
        return { binding, revision, target };
    }
    /** 仅读取当前脚本库修订号（复核磁盘/缓存），与 getHelperScriptLibrary 复用同一缓存但不深拷贝整棵脚本树。 */
    async getHelperScriptRevision(target) {
        if (target.type === 'character') {
            assertValidCardId(target.cardId);
            const cacheKey = this.assetFileKey(target.cardId);
            const rev = this.assetRevision(`card:${target.cardId}`);
            const cached = this.charScriptCache.get(cacheKey);
            if (cached && cached.rev === rev)
                return cached.value.revision;
            return (await this.getCharacterHelperScripts(target.cardId)).revision;
        }
        if (target.type === 'preset') {
            const id = this.assetFileId(target.presetId);
            const cacheKey = this.assetFileKey(id);
            const rev = this.assetRevision(`preset:${id}`);
            const cached = this.presetScriptCache.get(cacheKey);
            if (cached && cached.rev === rev)
                return cached.value.revision;
            return (await this.getHelperScriptLibrary(target)).revision;
        }
        const fs = await this.rootFs();
        const ledger = openLedger(fs.root);
        const rev = this.assetRevision('helper:global');
        const stat = await fs.stat('library/helper-scripts.json');
        const cached = this.globalScriptCache;
        if (cached &&
            cached.rev === rev &&
            cached.epoch === ledger.epoch &&
            !writtenSince(ledger, 'library/helper-scripts.json', cached.ledgerRev) &&
            sameFileStat(cached.stat, stat)) {
            return cached.value.revision;
        }
        return (await this.getHelperScriptLibrary(target)).revision;
    }
    async getSessionHelperScripts(sessionId, storyId, options) {
        if (options?.waitForAdoption !== false)
            await this.waitForBindingAdoption(sessionId);
        return withWorkspaceLock(this.paths.sessions, async () => {
            const selected = this.helperScriptBinding(await this.loadBindingNow(sessionId, false, 'preserve'));
            if (selected.binding.storyId !== storyId)
                throw new Error('脚本剧情绑定已改变');
            // 已有回复的只读脚本加载不重做提示词组装；预设删除或损坏时按「没有预设脚本」处理，
            // 避免已冻结轮次的显示和自动 MVU 收口依赖当前资产仍可读。首次组装与显式编辑仍严格报错。
            const presetId = selected.binding.presetId;
            const hasPreset = presetId !== null && await this.loadPreset(presetId) !== null;
            const types = ['global', ...(hasPreset ? ['preset'] : []), 'character'];
            if (options?.knownLibraries && options.knownLibraries.length === types.length) {
                const revisions = await Promise.all(types.map(type => this.getHelperScriptRevision(selected.target(type))));
                const matched = types.every((type, index) => {
                    const known = options.knownLibraries.find(item => item.target.type === type);
                    return known !== undefined && known.revision === revisions[index];
                });
                if (matched) {
                    return {
                        storyId,
                        bindingRevision: selected.revision,
                        libraries: types.map(type => {
                            const known = options.knownLibraries.find(item => item.target.type === type);
                            return { type, revision: known.revision, trees: known.trees };
                        }),
                    };
                }
            }
            const libraries = await Promise.all(types.map(async (type) => {
                const library = await this.getHelperScriptLibrary(selected.target(type));
                return { type, revision: library.revision, trees: library.trees };
            }));
            helperJson(libraries, 4 * 1024 * 1024);
            return { storyId, bindingRevision: selected.revision, libraries };
        });
    }
    async commitSessionHelperScripts(sessionId, request, beforeWrite) {
        await this.waitForBindingAdoption(sessionId);
        return withWorkspaceLock(this.paths.sessions, async () => {
            const selected = this.helperScriptBinding(await this.loadBindingNow(sessionId, true, 'preserve'));
            if (selected.binding.storyId !== request.storyId || selected.revision !== request.bindingRevision)
                throw new Error('脚本会话绑定已改变，请重新加载');
            const library = await this.saveHelperScriptLibrary(selected.target(request.type), request.revision, request.trees, () => beforeWrite?.(selected.binding));
            return { type: request.type, revision: library.revision, trees: library.trees };
        });
    }
    async getJournal(cardId, storyId) {
        const handle = await this.storyWorkspace(cardId, storyId);
        return (await handle.fs.readText('journal.md')) ?? '';
    }
    /** 面板保存核对实际读取的正文版本；检查、正文与索引共用剧情/卡锁，内部明确覆盖仍可省略版本。 */
    async saveJournal(cardId, text, storyId, expectedRevision, onMissingCard) {
        // Markdown 按 UTF-8 落盘；版本与幂等比较须使用同一编码后的正文，而不是无法编码的孤立代理项。
        text = Buffer.from(text, 'utf8').toString('utf8');
        return this.withPanelWorkspaceLock(cardId, storyId, async ({ fs }) => {
            if (expectedRevision === null)
                throw new Error('笔记缺少保存版本，请复制草稿并重新读取后合并修改');
            const current = (await fs.readText('journal.md')) ?? '';
            // 正文已落盘而索引重建失败时，同一保存可重试收口；不能让失败回执把自己的新正文变成冲突。
            if (expectedRevision !== undefined && jsonEditRevision(current) !== expectedRevision && current !== text) {
                throw new Error('笔记已被另一窗口或剧情修改，请保留草稿并重新读取后合并修改');
            }
            await fs.writeText('journal.md', text);
            await rebuildIndex(fs, estimateTokens);
            return jsonEditRevision(text);
        }, onMissingCard);
    }
    async getChatLorebook(cardId, storyId) {
        const handle = await this.storyWorkspace(cardId, storyId);
        const raw = await handle.fs.readText('assets/chat-lorebook.json');
        if (raw === null)
            return { entries: {} };
        // 编辑入口不能把损坏正文当作空表，否则下一次保存会永久清空剧情世界书。
        parseChatWorldbookFile(raw);
        return JSON.parse(raw);
    }
    invalidateChatLorebook(cardId, storyId) { assertValidCardId(cardId); this.bumpAssetRev('chatlore:' + cardId + ':' + storyId); }
    /**
     * 读取并缓存剧情聊天世界书归一化条目（结合修订号、WriteLedger 与 stat 指纹，捕获面板保存、卡面桥与 WAL 回滚）。
     * 损坏文件不进缓存，直接抛出供上层决定报错或降级。
     */
    async loadChatLorebookEntries(cardId, storyId, existingHandle) {
        const handle = existingHandle ?? (await this.storyWorkspace(cardId, storyId));
        const ledger = openLedger(handle.fs.root);
        const rev = this.assetRevision(`chatlore:${cardId}${storyId ? ':' + storyId : ''}`);
        const revision = ledger.counter;
        const epoch = ledger.epoch;
        const stat = await handle.fs.stat(CHAT_WORLDBOOK_PATH);
        const cached = handle.chatLoreCache;
        if (cached &&
            cached.rev === rev &&
            cached.epoch === epoch &&
            !writtenSince(ledger, CHAT_WORLDBOOK_PATH, cached.revision) &&
            (cached.stat === null || stat === null ? cached.stat === stat : cached.stat.mtimeMs === stat.mtimeMs && cached.stat.size === stat.size)) {
            return cached.entries;
        }
        if (stat === null) {
            if (!writtenSince(ledger, CHAT_WORLDBOOK_PATH, revision) && ledger.epoch === epoch) {
                handle.chatLoreCache = { rev, stat: null, revision, epoch, entries: [] };
            }
            return [];
        }
        const raw = await handle.fs.readText(CHAT_WORLDBOOK_PATH);
        if (raw === null) {
            const afterStat = await handle.fs.stat(CHAT_WORLDBOOK_PATH);
            if (afterStat === null && !writtenSince(ledger, CHAT_WORLDBOOK_PATH, revision) && ledger.epoch === epoch) {
                handle.chatLoreCache = { rev, stat: null, revision, epoch, entries: [] };
            }
            return [];
        }
        const entries = parseLorebook(JSON.parse(raw), { source: 'chat', sourceRef: 'chat-lorebook' });
        const afterStat = await handle.fs.stat(CHAT_WORLDBOOK_PATH);
        if (afterStat !== null &&
            afterStat.mtimeMs === stat.mtimeMs &&
            afterStat.size === stat.size &&
            !writtenSince(ledger, CHAT_WORLDBOOK_PATH, revision) &&
            ledger.epoch === epoch) {
            handle.chatLoreCache = { rev, stat, revision, epoch, entries };
        }
        return entries;
    }
    async saveChatLorebook(cardId, json, storyId, expectedRevision, onMissingCard) {
        parseLorebook(json, { source: 'chat', sourceRef: 'chat-lorebook' });
        return this.withPanelWorkspaceLock(cardId, storyId, async ({ fs }) => {
            const text = await fs.readText(CHAT_WORLDBOOK_PATH), store = parseChatWorldbookFile(text);
            if (expectedRevision !== undefined && jsonEditRevision(text === null ? { entries: {} } : JSON.parse(text)) !== expectedRevision) {
                throw new Error('聊天世界书已被另一窗口或卡面修改，请保留草稿并重新打开后再保存');
            }
            const id = store.active ?? (!store.books.has('main') ? 'main' : 'book-' + randomUUID()), previous = store.books.get(id);
            store.books.set(id, { ...previous, ...plainChatWorldbook(json) });
            store.active = id;
            const content = encodeChatWorldbooks(store);
            try {
                await fs.writeText(CHAT_WORLDBOOK_PATH, JSON.stringify(content, null, 2) + '\n');
            }
            finally {
                this.bumpAssetRev(`chatlore:${cardId}${storyId ? ':' + storyId : ''}`);
            }
            return jsonEditRevision(content);
        }, onMissingCard);
    }
    // ── 世界书库 ─────────────────────────────────────────────────────────────
    async listLorebooks() {
        const fs = await this.rootFs();
        return (await fs.list('library/lorebooks')).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
    }
    /** 读取世界书原始 JSON（供设置面板编辑）；不存在或损坏返回 null。 */
    async loadLorebookJson(name) {
        if (this.assetFileId(name) !== name) {
            const resolved = await this.resolveExistingAssetId(await this.rootFs(), 'library/lorebooks', name);
            if (!resolved)
                return null;
            name = resolved;
        }
        const id = this.assetFileId(name);
        const fs = await this.rootFs();
        const raw = await fs.readText(`library/lorebooks/${id}.json`);
        if (raw === null)
            return null;
        try {
            return JSON.parse(raw);
        }
        catch {
            return null;
        }
    }
    /** 解析世界书在磁盘上的实际文件 ID（兼容未净化原名与 Windows 大小写别名）；不存在返回 null。 */
    async resolveLorebookFileId(name) {
        if (!name)
            return null;
        const fs = await this.rootFs();
        const candidate = this.assetFileId(name) !== name
            ? await this.resolveExistingAssetId(fs, 'library/lorebooks', name)
            : name;
        if (!candidate)
            return null;
        const ids = await this.assetFileIds(fs, 'library/lorebooks');
        return ids.find((fileId) => this.assetFileKey(fileId) === this.assetFileKey(candidate)) ?? null;
    }
    async loadLorebookEntries(name, source) {
        if (this.assetFileId(name) !== name) {
            const resolved = await this.resolveExistingAssetId(await this.rootFs(), 'library/lorebooks', name);
            if (!resolved)
                return [];
            name = resolved;
        }
        const id = this.assetFileId(name);
        // rev-keyed 解析缓存（source 参与归一化，一并进 key）；归一化抛错不缓存，行为与直读一致。
        const cacheKey = `${this.assetFileKey(id)}\0${source}`;
        const rev = this.assetRevision(`lore:${id}`);
        const cached = this.loreCache.get(cacheKey);
        if (cached && cached.rev === rev) {
            setLru(this.loreCache, cacheKey, cached, LORE_CACHE_MAX);
            return cached.value;
        }
        const fs = await this.rootFs();
        const raw = await fs.readText(`library/lorebooks/${id}.json`);
        if (raw === null)
            return [];
        const value = parseLorebook(JSON.parse(raw), { source, sourceRef: id });
        if (this.assetRevision(`lore:${id}`) === rev) {
            setLru(this.loreCache, cacheKey, { rev, value }, LORE_CACHE_MAX);
        }
        return value;
    }
    /** 落盘并 bump 修订号，返回磁盘上的 id：调用方（服务层/客户端）之后要按这个 id 打开，不能用原始名。 */
    async saveLorebook(name, json, beforeWrite, expectedRevision) {
        return (await this.saveLorebookSnapshot(name, json, expectedRevision, beforeWrite)).name;
    }
    /** 编辑按实际文件 ID 核对版本并写回同一文件；导入与新建仍按内部名称分配身份。 */
    async saveLorebookSnapshot(name, json, expectedRevision, beforeWrite) {
        const fs = await this.rootFs();
        return withWorkspaceLock(fs.root, async () => {
            let id;
            let identity = name;
            let previousName = null;
            let previousSourceId = null;
            if (expectedRevision !== undefined && expectedRevision !== null) {
                // 编辑器返回的 name 是文件定位信息，不能净化后转向另一文件，也不在删除后查找同名副本。
                if (typeof name !== 'string' || !name || name === '.' || name === '..' || this.assetFileId(name) !== name) {
                    throw new Error('非法的世界书文件 ID');
                }
                if (typeof expectedRevision !== 'string' || !expectedRevision) {
                    throw new Error('世界书已被另一窗口修改或删除，请保留草稿并重新打开后再保存');
                }
                const actual = (await this.assetFileIds(fs, 'library/lorebooks')).find(candidate => this.assetFileKey(candidate) === this.assetFileKey(name));
                if (!actual)
                    throw new Error('世界书已被另一窗口修改或删除，请保留草稿并重新打开后再保存');
                id = actual;
                const raw = await fs.readText(`library/lorebooks/${id}.json`);
                if (raw === null)
                    throw new Error('世界书已被另一窗口修改或删除，请保留草稿并重新打开后再保存');
                const previous = JSON.parse(raw);
                if (jsonEditRevision(previous) !== expectedRevision) {
                    throw new Error('世界书已被另一窗口修改或删除，请保留草稿并重新打开后再保存');
                }
                previousName = stringField(previous, 'name');
                previousSourceId = stringField(previous, 'sourceId');
                identity = previousName ?? id;
                const incomingName = stringField(json, 'name');
                if (incomingName !== null && incomingName !== identity)
                    throw new Error('世界书的内部名称不可修改，请保留原身份或另行导入新世界书');
            }
            else {
                // ST 面板导出可能没有 name；本地持久身份需补原始导入名，避免净化撞名的两本书混在一起。
                identity = stringField(json, 'name') ?? name;
                id = await this.resolveAssetWriteId(fs, 'library/lorebooks', name, (existing) => existing === identity);
                if (expectedRevision === null && await fs.readText(`library/lorebooks/${id}.json`) !== null) {
                    throw new Error('世界书已被另一窗口修改或删除，请保留草稿并重新打开后再保存');
                }
            }
            const content = stringField(json, 'name') === null && json !== null && typeof json === 'object' && !Array.isArray(json)
                ? { ...json, name: identity } : json;
            beforeWrite?.();
            try {
                await fs.writeText(`library/lorebooks/${id}.json`, JSON.stringify(content, null, 2) + '\n');
            }
            finally {
                this.bumpNamedAssetRev('lore', id, name, identity, previousName, previousSourceId, stringField(content, 'sourceId'));
            }
            return { name: id, revision: jsonEditRevision(content) };
        });
    }
    async deleteLorebook(name, beforeWrite) {
        const id = this.assetFileId(name);
        const fs = await this.rootFs();
        await withWorkspaceLock(fs.root, async () => {
            beforeWrite?.();
            const target = await this.resolveExistingAssetId(fs, 'library/lorebooks', name);
            const resolved = target ?? id;
            let deletedName = null;
            let deletedSourceId = null;
            if (target) {
                const raw = await fs.readText(`library/lorebooks/${target}.json`);
                if (raw !== null) {
                    try {
                        const parsed = JSON.parse(raw);
                        deletedName = stringField(parsed, 'name');
                        deletedSourceId = stringField(parsed, 'sourceId');
                    }
                    catch { /* 损坏文件仅删除并作废 */ }
                }
            }
            try {
                if (target)
                    await fs.delete(`library/lorebooks/${target}.json`);
            }
            finally {
                this.bumpNamedAssetRev('lore', resolved, name, deletedName, deletedSourceId);
                const targetKeys = new Set([resolved, name, deletedName, deletedSourceId]
                    .filter((value) => Boolean(value))
                    .flatMap((value) => [this.assetFileKey(value), this.assetFileKey(this.assetFileId(value))]));
                for (const key of [...this.loreCache.keys()]) {
                    const cachedId = key.split('\0')[0];
                    if (targetKeys.has(this.assetFileKey(cachedId)))
                        this.loreCache.delete(key);
                }
            }
        });
    }
    // ── 预设库 ────────────────────────────────────────────────────────────────
    async listPresets() {
        const fs = await this.rootFs();
        return (await fs.list('library/presets')).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
    }
    async listPresetSummaries() {
        const ids = await this.listPresets();
        // 并行读取：首次进设置面板时全库都没缓存，串行 await 会线性放大 I/O 等待。
        const out = await Promise.all(ids.map(async (id) => {
            const preset = await this.loadPreset(id);
            return {
                id,
                name: preset?.name?.trim() || id,
                regexCount: preset?.regexScripts?.length ?? 0,
            };
        }));
        return out.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    }
    /** 库目录允许跳过坏内容；实际选中预设的读取须拒绝损坏，不能冒充内建默认条目。 */
    async loadPreset(id, strictRead = false) {
        if (this.assetFileId(id) !== id) {
            const resolved = await this.resolveExistingAssetId(await this.rootFs(), 'library/presets', id);
            if (!resolved)
                return null;
            id = resolved;
        }
        // 普通读取的坏内容按 null 缓存；严格读取不能用这条空结果替换用户选中的预设。
        const key = this.assetFileId(id);
        const cacheKey = this.assetFileKey(key);
        const rev = this.assetRevision(`preset:${key}`);
        const cached = this.presetCache.get(cacheKey);
        if (cached && cached.rev === rev && (!strictRead || cached.value !== null)) {
            setLru(this.presetCache, cacheKey, cached, PRESET_CACHE_MAX);
            return cached.value;
        }
        const fs = await this.rootFs();
        const raw = await fs.readText(`library/presets/${key}.json`);
        let value = null;
        if (raw !== null) {
            try {
                value = parseStoredPreset(JSON.parse(raw));
            }
            catch {
                if (strictRead)
                    throw new Error(`预设 ${id} 的数据损坏，无法读取；请修复或重新导入后重试`);
                value = null;
            }
        }
        if (this.assetRevision(`preset:${key}`) === rev) {
            setLru(this.presetCache, cacheKey, { rev, value }, PRESET_CACHE_MAX);
        }
        return value;
    }
    /** 落盘并 bump 修订号，返回磁盘上的 id（identifier 含非法字符时与 preset.identifier 不同）。 */
    async savePreset(preset, options = {}) {
        return (await this.savePresetSnapshot(preset, options)).id;
    }
    async savePresetSnapshot(preset, options = {}) {
        preset = parseStoredPreset(preset);
        const fs = await this.rootFs();
        return withWorkspaceLock(fs.root, async () => {
            // 预设身份是 identifier（编辑器内不可改，name 可改）：改名是编辑不是冲突。
            let id;
            if (options.id !== undefined) {
                // 编辑器选中的文件是定位信息，不能净化后改指另一个文件，或在删除后另找同身份副本。
                if (typeof options.id !== 'string' || !options.id || options.id === '.' || options.id === '..' || this.assetFileId(options.id) !== options.id)
                    throw new Error('非法的预设文件 ID');
                if (typeof options.expectedRevision !== 'string' || !options.expectedRevision) {
                    throw new Error('明确保存预设文件时必须携带修订版本；预设已被另一窗口修改或删除，请保留草稿并重新打开后再保存');
                }
                const requestedId = options.id;
                const actual = (await this.assetFileIds(fs, 'library/presets')).find(candidate => this.assetFileKey(candidate) === this.assetFileKey(requestedId));
                if (!actual)
                    throw new Error('预设已被另一窗口修改或删除，请保留草稿并重新打开后再保存');
                id = actual;
            }
            else {
                id = await this.resolveAssetWriteId(fs, 'library/presets', preset.identifier, (existing) => existing === preset.identifier);
            }
            // 编辑严格读取实际文件；显式导入仍按文件替换，允许修复同身份的损坏预设。
            const raw = options.id !== undefined || options.preserveHelperSettings || options.expectedRevision !== undefined
                ? await fs.readText(`library/presets/${id}.json`) : null;
            const parsedPrev = raw === null ? null : JSON.parse(raw);
            const previous = parsedPrev === null ? null : parseStoredPreset(parsedPrev);
            if (options.id !== undefined && previous?.identifier !== preset.identifier) {
                throw new Error('预设的 identifier 不可修改，请保留原身份或另行导入新预设');
            }
            if (options.expectedRevision !== undefined && (previous ? presetEditRevision(previous) : null) !== options.expectedRevision) {
                throw new Error('预设已被另一窗口修改或删除，请保留草稿并重新打开后再保存');
            }
            const value = previous && options.preserveHelperSettings ? { ...preset, helperSettings: previous.helperSettings } : preset;
            if (value.helperSettings !== undefined)
                value.helperSettings = helperScriptSettings(value.helperSettings);
            try {
                await fs.writeText(`library/presets/${id}.json`, JSON.stringify(value, null, 2) + '\n');
            }
            finally {
                this.bumpNamedAssetRev('preset', id, options.id, preset.identifier, previous?.identifier, stringField(parsedPrev, 'sourceId'));
            }
            return { id, revision: presetEditRevision(value) };
        });
    }
    async deletePreset(id) {
        const safe = this.assetFileId(id);
        const fs = await this.rootFs();
        await withWorkspaceLock(fs.root, async () => {
            const target = await this.resolveExistingAssetId(fs, 'library/presets', id);
            const resolved = target ?? safe;
            let deletedIdentifier = null;
            let deletedSourceId = null;
            if (target) {
                const raw = await fs.readText(`library/presets/${target}.json`);
                if (raw !== null) {
                    try {
                        const parsed = JSON.parse(raw);
                        deletedIdentifier = stringField(parsed, 'identifier');
                        deletedSourceId = stringField(parsed, 'sourceId');
                    }
                    catch { /* 损坏文件仅删除并作废 */ }
                }
            }
            try {
                if (target)
                    await fs.delete(`library/presets/${target}.json`);
            }
            finally {
                this.bumpNamedAssetRev('preset', resolved, id, deletedIdentifier, deletedSourceId);
                const targetKeys = new Set([resolved, id, deletedIdentifier, deletedSourceId]
                    .filter((value) => Boolean(value))
                    .flatMap((value) => [this.assetFileKey(value), this.assetFileKey(this.assetFileId(value))]));
                for (const key of [...this.presetCache.keys()]) {
                    if (targetKeys.has(this.assetFileKey(key)))
                        this.presetCache.delete(key);
                }
                for (const key of [...this.presetScriptCache.keys()]) {
                    if (targetKeys.has(this.assetFileKey(key)))
                        this.presetScriptCache.delete(key);
                }
            }
        });
    }
    // ── 人设 ─────────────────────────────────────────────────────────────────
    async listPersonas() {
        const fs = await this.rootFs();
        const ledger = openLedger(fs.root);
        const rev = this.personaListRev;
        const revision = ledger.counter;
        const epoch = ledger.epoch;
        const dirStat = await fs.stat('personas');
        const cachedList = this.personaListCache;
        if (cachedList
            && cachedList.rev === rev
            && cachedList.epoch === epoch
            && !dirWrittenSince(ledger, 'personas', cachedList.revision)
            && sameFileStat(cachedList.stat, dirStat)) {
            return [...cachedList.value];
        }
        const ids = dirStat === null
            ? []
            : (await this.assetFileIds(fs, 'personas')).filter(id => id && id !== '.' && id !== '..' && this.assetFileId(id) === id);
        // 并行读取并复用修订缓存：人设是设置面板、芯片与默认解析的高频列表，已缓存条目免去重复读盘解析。
        const parsed = await Promise.all(ids.map(async (id) => {
            const cacheKey = this.assetFileKey(id);
            const itemRev = this.assetRevision(`persona:${id}`);
            const cached = this.personaCache.get(cacheKey);
            if (cached && cached.rev === itemRev && cached.value !== null)
                return cached.value;
            let value = null;
            try {
                const raw = await fs.readText(`personas/${id}.json`);
                if (raw !== null)
                    value = parseStoredPersona(JSON.parse(raw), id);
            }
            catch {
                value = null; // 坏文件跳过
            }
            if (value !== null && this.assetRevision(`persona:${id}`) === itemRev) {
                setLru(this.personaCache, cacheKey, { rev: itemRev, value }, PERSONA_CACHE_MAX);
            }
            return value;
        }));
        const sorted = parsed.filter((p) => p !== null).sort((a, b) => a.name.localeCompare(b.name));
        const afterStat = await fs.stat('personas');
        if (this.personaListRev === rev
            && ledger.epoch === epoch
            && !dirWrittenSince(ledger, 'personas', revision)
            && sameFileStat(dirStat, afterStat)) {
            this.personaListCache = { rev, stat: dirStat, revision, epoch, value: sorted };
        }
        return [...sorted];
    }
    /** 列表等普通读取保留坏资产容错；绑定/默认项解析须区分损坏与缺失，不能凭空换成人设回写。 */
    async loadPersona(id, strictRead = false) {
        if (id && this.assetFileId(id) !== id) {
            const resolved = await this.resolveExistingAssetId(await this.rootFs(), 'personas', id);
            if (!resolved)
                return null;
            id = resolved;
        }
        if (!id)
            return null;
        // 面板读取与每轮首次组装共用修订缓存；写方法 bump persona:<id>。
        // 绕开本类手改已缓存的有效文件不捕获（重启即清）；损坏/缺失空缓存由严格读取重查。
        const key = this.assetFileId(id);
        const cacheKey = this.assetFileKey(key);
        const rev = this.assetRevision(`persona:${key}`);
        const cached = this.personaCache.get(cacheKey);
        // 容错路径缓存的 null 可能来自坏 JSON；严格读取须重查，修复文件后也能直接恢复。
        if (cached && cached.rev === rev && (!strictRead || cached.value !== null)) {
            setLru(this.personaCache, cacheKey, cached, PERSONA_CACHE_MAX);
            return cached.value;
        }
        const fs = await this.rootFs();
        // Windows 请求可以带大小写别名；冷读取实际拼写，热缓存仍不增加目录 I/O。
        const fileId = process.platform === 'win32'
            ? (await this.assetFileIds(fs, 'personas')).find(candidate => this.assetFileKey(candidate) === this.assetFileKey(key)) ?? key
            : key;
        const raw = await fs.readText(`personas/${fileId}.json`);
        let value = null;
        if (raw !== null) {
            try {
                value = parseStoredPersona(JSON.parse(raw), fileId);
            }
            catch {
                if (strictRead)
                    throw new Error(`用户人设 ${id} 的数据损坏，无法读取；请修复或从备份恢复后重试`);
                value = null;
            }
        }
        if (this.assetRevision(`persona:${key}`) === rev) {
            setLru(this.personaCache, cacheKey, { rev, value }, PERSONA_CACHE_MAX);
        }
        return value;
    }
    /**
     * 本会话实际用人设：绑定指定 > 默认页 > 库里只剩一条。
     * 只建了人设、没在芯片/默认页勾选时，{{user}} 仍应展开成人设名而不是 User。
     */
    async resolvePersona(personaId) {
        const bound = await this.loadPersona(personaId, true);
        if (bound)
            return bound;
        const fallback = await this.loadPersona(this.config.defaults.personaId || null, true);
        if (fallback)
            return fallback;
        return pickPersona(null, null, await this.listPersonas());
    }
    /** 落盘并返回磁盘上的 id；id 被净化过（含冲突后缀）时连同 JSON 里的 id 一起改写，避免文件名和内容各说各话。 */
    async savePersona(persona, expectedRevision) {
        persona = parsePersona(persona);
        const fs = await this.rootFs();
        return withWorkspaceLock(fs.root, async () => {
            // 导入按原始 id 区分净化冲突，编辑按实际文件 ID 定位；name 可改，文件身份固定。
            // 原始未净化 id 记在 sourceId，避免不同原始身份撞车，也保留旧资产规范化后的别名。
            let id;
            if (typeof expectedRevision === 'string') {
                // 列表返回的文件 ID 直接定位编辑目标；修订只作 CAS，不能猜选同身份的另一份文件。
                const requested = await this.resolveExistingAssetId(fs, 'personas', persona.id);
                const actual = requested && (await this.assetFileIds(fs, 'personas')).find(candidate => this.assetFileKey(candidate) === this.assetFileKey(requested));
                if (!actual)
                    throw new Error('人设已被另一窗口修改或删除，请保留草稿，重新打开最新人设后再保存');
                id = actual;
            }
            else {
                id = await this.resolveAssetWriteId(fs, 'personas', persona.id, (existing) => existing === persona.id, expectedRevision);
            }
            const existingRaw = await fs.readText(`personas/${id}.json`);
            let previousSourceId = null;
            if (existingRaw !== null) {
                try {
                    const json = JSON.parse(existingRaw);
                    previousSourceId = stringField(json, 'sourceId');
                    const legacyId = stringField(json, 'id');
                    if (previousSourceId === null && legacyId !== id)
                        previousSourceId = legacyId;
                }
                catch {
                    previousSourceId = null;
                }
            }
            if (expectedRevision !== undefined) {
                const existing = existingRaw === null ? null : parseStoredPersona(JSON.parse(existingRaw), id);
                if ((existing === null ? null : personaEditRevision(existing)) !== expectedRevision) {
                    throw new Error('人设已被另一窗口修改或删除，请保留草稿，重新打开最新人设后再保存');
                }
            }
            // 修订号属于编辑协议；即使内部调用传来列表对象也不污染持久化的人设数据。
            const { revision: _revision, ...value } = persona;
            const sourceId = persona.id !== id ? persona.id : previousSourceId;
            try {
                await fs.writeText(`personas/${id}.json`, JSON.stringify({ ...value, id, ...(sourceId ? { sourceId } : {}) }, null, 2) + '\n');
            }
            finally {
                this.personaListRev++;
                this.personaListCache = null;
                this.bumpNamedAssetRev('persona', id, persona.id, previousSourceId);
            }
            return id;
        });
    }
    async deletePersonaWithAliases(id) {
        let key = this.assetFileId(id);
        const fs = await this.rootFs();
        return withWorkspaceLock(fs.root, async () => {
            let deletedId = null;
            let deletedSourceId = null;
            try {
                const target = await this.resolveExistingAssetId(fs, 'personas', id);
                if (target) {
                    key = target;
                    const raw = await fs.readText(`personas/${target}.json`);
                    if (raw !== null) {
                        try {
                            const parsed = JSON.parse(raw);
                            deletedId = stringField(parsed, 'id');
                            deletedSourceId = stringField(parsed, 'sourceId');
                        }
                        catch { /* 损坏文件仅删除并作废 */ }
                    }
                    await fs.delete(`personas/${target}.json`);
                }
            }
            finally {
                this.personaListRev++;
                this.personaListCache = null;
                this.bumpNamedAssetRev('persona', key, id, deletedId, deletedSourceId);
                const targetKeys = new Set([key, id, deletedId, deletedSourceId]
                    .filter((value) => Boolean(value))
                    .flatMap((value) => [this.assetFileKey(value), this.assetFileKey(this.assetFileId(value))]));
                for (const cachedKey of [...this.personaCache.keys()]) {
                    if (targetKeys.has(this.assetFileKey(cachedKey)))
                        this.personaCache.delete(cachedKey);
                }
            }
            const aliases = [...new Set([key, id, deletedId, deletedSourceId].filter((value) => Boolean(value)))];
            return { id: key, aliases };
        });
    }
    async deletePersona(id) {
        return (await this.deletePersonaWithAliases(id)).id;
    }
    // ── 全局正则 ──────────────────────────────────────────────────────────────
    async listRegexRules() {
        // rev-keyed 解析缓存：rulesFor 每 step 调一次，全局规则文件不该每步重读重解析。
        const rev = this.assetRevs.get('regex:global') ?? 0;
        if (this.globalRegexCache && this.globalRegexCache.rev === rev)
            return this.globalRegexCache.value;
        const fs = await this.rootFs();
        const raw = await fs.readText('regex/rules.json');
        let value = [];
        if (raw !== null) {
            try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed))
                    value = parsed;
            }
            catch {
                value = [];
            }
        }
        this.globalRegexCache = { rev, value };
        return value;
    }
    /** 编辑读取不使用热缓存的损坏容错：不能把损坏文件伪装成空列表并授权覆盖。 */
    async getRegexRulesSnapshot() {
        const fs = await this.rootFs();
        const raw = await fs.readText('regex/rules.json');
        const rules = raw === null ? [] : JSON.parse(raw);
        assertValidRegexRules(rules);
        return { rules, revision: regexEditRevision(rules) };
    }
    async saveRegexRules(rules, expectedRevision) {
        // 逐条结构校验：合法 JSON 但字段缺失的规则落盘后会在渲染/组装时才抛错，必须在写盘边界挡下。
        rules = structuredClone(rules);
        assertValidRegexRules(rules);
        const fs = await this.rootFs();
        return withWorkspaceLock(fs.root, async () => {
            if (expectedRevision !== undefined && (await this.getRegexRulesSnapshot()).revision !== expectedRevision) {
                throw new Error('正则规则已被另一窗口修改，请保留草稿，刷新最新规则后再保存');
            }
            try {
                await fs.writeText('regex/rules.json', JSON.stringify(rules, null, 2) + '\n');
            }
            finally {
                this.bumpAssetRev('regex:global');
            }
            return regexEditRevision(rules);
        });
    }
    /** 某会话生效的全部正则（全局 + 当前角色卡内嵌 + 当前预设内嵌）。 */
    async rulesFor(binding) {
        const [global, cardRules, preset] = await Promise.all([
            this.listRegexRules(),
            this.workspace(binding.cardId).then((ws) => this.cardRegexRules(binding.cardId, ws)),
            binding.presetId ? this.loadPreset(binding.presetId) : Promise.resolve(null),
        ]);
        let presetRules = [];
        if (binding.presetId && preset?.regexScripts && preset.regexScripts.length > 0) {
            const cached = this.presetRegexCache.get(preset);
            if (cached && cached.sourceRef === binding.presetId) {
                presetRules = cached.value;
            }
            else {
                presetRules = compilePresetRegexScripts(preset.regexScripts, binding.presetId);
                this.presetRegexCache.set(preset, { sourceRef: binding.presetId, value: presetRules });
            }
        }
        return [...global, ...cardRules, ...presetRules];
    }
    /** 作废卡级正则缓存：绕过写路径的同尺寸同刻度直写（如外部工具改文件）后手动调用；WAL 回滚不触及共享卡根，无需调用。 */
    invalidateCardRegex(cardId) {
        const target = this.assetFileKey(cardId);
        for (const key of [...this.cardRegexCache.keys()]) {
            if (this.assetFileKey(key) === target)
                this.cardRegexCache.delete(key);
        }
    }
    /**
     * 卡级正则（assets/regex-scripts.json）带 stat 指纹缓存的读取。
     * rulesFor 每 step 调一次；缓存把每步的全文读 + 解析降成一次 stat。
     */
    async cardRegexRules(cardId, ws) {
        const cacheKey = this.assetFileKey(cardId);
        const rev = this.assetRevision(`card:${cardId}`);
        const path = 'assets/regex-scripts.json';
        const info = await ws.fs.stat(path);
        let fingerprint = info ? `${info.mtimeMs}:${info.size}` : 'missing';
        const cached = this.cardRegexCache.get(cacheKey);
        if (cached && cached.fingerprint === fingerprint) {
            setLru(this.cardRegexCache, cacheKey, cached, CARD_CACHE_MAX);
            return cached.value;
        }
        let cardRules = [];
        // 解析成功（含空数组）即为确定结论：导入时无条件落盘该文件，`[]` 表示该卡确认无正则，
        // 直接短路。只有文件缺失/损坏（旧导入）才走卡内重编译兜底——否则无正则的卡
        // （大多数）每次组装、每次渲染都要全量读卡重编译一遍，永不收敛。编译产物为 `[]` 时
        // 照旧不写回文件，但同样按 missing 指纹进缓存，兜底重编译每卡只跑一次。
        let resolved = false;
        if (info) {
            const raw = await ws.fs.readText(path);
            if (raw !== null) {
                try {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) {
                        cardRules = parsed;
                        resolved = true;
                    }
                }
                catch {
                    // 损坏走兜底
                }
            }
        }
        if (!resolved) {
            const loaded = await this.loadCharacter(cardId);
            if (loaded) {
                cardRules = compileCardRegexScripts(regexScriptsOf(loaded.card), cardId);
                if (cardRules.length > 0) {
                    // 兜底重编译是派生缓存的物化，不是楼层写入：共享句柄 floor 恒为 null，不记 WAL；
                    // 回滚不会动这个文件（旧版本楼层若记过它，回滚直写磁盘仍由 stat 指纹捕获）。
                    await ws.fs.writeText(path, JSON.stringify(cardRules, null, 2) + '\n');
                    // 回写改了文件，指纹按新状态重取（仅兜底路径走到，多一次 stat 无所谓）
                    const after = await ws.fs.stat(path);
                    fingerprint = after ? `${after.mtimeMs}:${after.size}` : 'missing';
                }
            }
        }
        if (this.assetRevision(`card:${cardId}`) === rev) {
            setLru(this.cardRegexCache, cacheKey, { fingerprint, value: cardRules }, CARD_CACHE_MAX);
        }
        return cardRules;
    }
    // ── 会话绑定 ──────────────────────────────────────────────────────────────
    /**
     * 读会话绑定；若 cardId 对应工作区已删，按名字或「库里只剩一张卡」改写到新 ID。
     * 人设未绑定时，接到默认页或库里唯一一条，避免 {{user}} 落成 User。
     * 回收失败则删除绑定文件并返回 null，避免 UI 把文件夹 ID 当成角色名。
     */
    async loadBinding(sessionId, strictRead = false, personaSelection = 'resolve') {
        await this.waitForBindingAdoption(sessionId);
        return this.loadBindingUnwaited(sessionId, strictRead, personaSelection);
    }
    /** 运行时只复核剧情归属并保留人设选择；首次组装自行解析，冻结后的请求、工具和收口不重读人设。 */
    async loadStoryBinding(sessionId, options = {}) {
        if (options.waitForAdoption === false)
            return this.loadBindingUnwaited(sessionId, options.strictRead ?? false, 'preserve');
        return this.loadBinding(sessionId, options.strictRead ?? false, 'preserve');
    }
    /** 绑定接管须在工作区锁外等待；调用方随后可在 sessions 锁内复核，避免子分支等待父分支时互锁。 */
    async waitForBindingAdoption(sessionId) {
        // 宿主原生分支刚创建时绑定仍在准备；客户端与首轮读取须等它，不能先把子会话当成未绑定。
        const adoption = this.bindingAdoptions.get(sessionId);
        if (adoption)
            await adoption;
        else {
            // 终态不可重试错误（如角色已收纳）直接拒绝，不再重复拷贝/删除剧情造成磁盘抖动。
            const terminal = this.terminalBindingAdoptions.get(sessionId);
            if (terminal)
                throw terminal.error;
            // 上次失败不是合法未绑定。下一次独立读取只重试一回，并发读共享同一任务；本次失败直接抛出。
            const retry = this.bindingAdoptionRetries.get(sessionId);
            if (retry)
                await this.trackBindingAdoption(sessionId, retry);
        }
    }
    /** 仅等待已在途的绑定接管并取消待重试任务，供解除绑定与会话销毁使用，避免清理前反向触发新接管。 */
    async drainBindingAdoption(sessionId) {
        this.clearedAdoptions.add(sessionId);
        while (this.clearedAdoptions.size > CLEARED_ADOPTIONS_MAX) {
            const oldest = this.clearedAdoptions.values().next().value;
            if (oldest === undefined)
                break;
            this.clearedAdoptions.delete(oldest);
        }
        this.bindingAdoptionRetries.delete(sessionId);
        this.terminalBindingAdoptions.delete(sessionId);
        const adoption = this.bindingAdoptions.get(sessionId);
        if (adoption)
            await adoption;
    }
    /** 不等待绑定接管的锁内复核，避免接管流程等待自己；写入比较用 strictRead 拒绝不确定的 I/O 结果。 */
    async loadBindingUnwaited(sessionId, strictRead = false, personaSelection = 'resolve') {
        return withWorkspaceLock(this.paths.sessions, () => this.loadBindingNow(sessionId, strictRead, personaSelection));
    }
    bindingAdoptions = new Map();
    bindingAdoptionRetries = new Map();
    terminalBindingAdoptions = new Map();
    clearedAdoptions = new Set();
    /** 登记宿主原生分支的绑定接管；同步登记，使随后任何 loadBinding 都先等它结束。 */
    trackBindingAdoption(sessionId, work) {
        const pending = this.bindingAdoptions.get(sessionId);
        if (pending)
            return pending;
        this.clearedAdoptions.delete(sessionId);
        this.bindingAdoptionRetries.delete(sessionId);
        this.terminalBindingAdoptions.delete(sessionId);
        const run = Promise.resolve().then(work);
        const tracked = run.then(value => {
            this.activeTaskPromises.delete(tracked);
            if (this.bindingAdoptions.get(sessionId) === tracked)
                this.bindingAdoptions.delete(sessionId);
            return value;
        }, error => {
            this.activeTaskPromises.delete(tracked);
            if (this.bindingAdoptions.get(sessionId) === tracked) {
                this.bindingAdoptions.delete(sessionId);
                if (!this.clearedAdoptions.has(sessionId)) {
                    if (error instanceof CharacterArchivedError) {
                        setLru(this.terminalBindingAdoptions, sessionId, { error, retryWork: work }, CLEARED_ADOPTIONS_MAX);
                    }
                    else {
                        this.bindingAdoptionRetries.set(sessionId, work);
                    }
                }
            }
            throw error;
        });
        this.activeTaskPromises.add(tracked);
        this.bindingAdoptions.set(sessionId, tracked);
        return tracked;
    }
    async loadBindingNow(sessionId, strictRead = false, personaSelection = 'resolve') {
        await assertSessionImportComplete(this.paths, sessionId);
        const parsed = await loadBinding(this.paths, sessionId, strictRead);
        if (!parsed)
            return null;
        // 快路径：cardId 对应工作区仍在时直接用（resolveStaleBinding 对在册卡只做 cardName 同步），
        // 不必每次读绑定都全库扫描角色目录。只有 cardId 失效（卡被删）才需要全量列表做接回。
        const live = await this.loadCharacter(parsed.cardId);
        // 「卡不可读」不等于「卡已删除」：目录仍在而 card.json 缺失/损坏时自愈会把会话改绑到
        // 别的角色或删掉绑定，修好文件后也找不回原剧情。只有目录确实不存在才允许接回。
        if (!live && await new WorkspaceFs(this.paths.characters, null).exists(parsed.cardId)) {
            throw new Error(`角色卡 ${parsed.cardName ?? parsed.cardId} 的 card.json 缺失或损坏，无法读取；请修复或从备份恢复后重试`);
        }
        const resolved = live
            ? parsed.cardName === live.card.name
                ? parsed
                : { ...parsed, cardName: live.card.name }
            : resolveStaleBinding(parsed, await this.listCharacters());
        if (!resolved) {
            this.clearStandingPins(sessionId);
            await deleteBinding(this.paths, sessionId);
            return null;
        }
        let personaId;
        if (personaSelection === 'preserve') {
            personaId = resolved.personaId;
        }
        else if (personaSelection === 'resolve-tolerant') {
            try {
                personaId = (await this.resolvePersona(resolved.personaId))?.id ?? null;
            }
            catch {
                personaId = resolved.personaId;
            }
        }
        else {
            personaId = (await this.resolvePersona(resolved.personaId))?.id ?? null;
        }
        let next = personaId !== resolved.personaId ? { ...resolved, personaId } : resolved;
        if (next.cardId !== parsed.cardId)
            next = { ...next, storyId: undefined, walLineage: undefined };
        if (!next.storyId) {
            const id = legacyStoryId(sessionId);
            const cardRoot = join(this.paths.characters, next.cardId);
            await snapshotStory({ cardRoot, sourceRoot: cardRoot, id, sessionId, migrated: true, includeWal: true });
            next = { ...next, storyId: id };
        }
        // 绑定与剧情元数据均来自磁盘，不能只信任保存时的校验。否则手改/损坏的 storyId
        // 会让运行中的两个会话共享可变状态；自愈落盘和任何开层之前必须复核实际归属。
        const story = await readStory(join(this.paths.characters, next.cardId), next.storyId);
        if (story.sessionId !== sessionId)
            throw new Error('剧情状态属于另一会话，必须通过分支快照继承');
        const personaStale = parsed.personaId !== null && next.personaId !== parsed.personaId;
        if (next.cardId !== parsed.cardId || next.cardName !== parsed.cardName || personaStale || next.storyId !== parsed.storyId) {
            // 自愈是读路径上的写：loadBinding 是热路径且不走 enqueueSessionTask，
            // 从 loadBinding 读到落盘之间用户可能已经换了卡。落盘前复读一次比对，
            // 只有磁盘仍是我们读到的那份才写回；否则丢弃本次自愈（下次读会重新算），
            // 免得在途自愈把用户刚选的角色悄悄覆盖回旧绑定。
            const current = await loadBinding(this.paths, sessionId, strictRead);
            if (current && current.cardId === parsed.cardId && current.personaId === parsed.personaId) {
                await saveBinding(this.paths, personaStale ? next : { ...next, personaId: parsed.personaId });
            }
        }
        return next;
    }
    /** Windows 下将请求中的 cardId 规范化为 characters/ 磁盘上的实际目录拼写，与 listCharacters 保持一致。 */
    async resolveCanonicalCardId(cardId) {
        let entries;
        try {
            entries = await readdir(this.paths.characters, { withFileTypes: true });
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return null;
            throw error;
        }
        const target = cardId.toLowerCase();
        return entries.find((entry) => entry.isDirectory() && entry.name.toLowerCase() === target)?.name ?? null;
    }
    async saveBinding(binding, beforePublish, afterPublish) {
        // schema 失败不能发生在剧情已经发布之后，否则一次非法表单也会遗留永久引用。
        binding = parseSessionBinding(binding);
        assertValidCardId(binding.cardId);
        return withWorkspaceLock(this.paths.sessions, async () => {
            await assertBindingFileIdentity(this.paths, binding.sessionId);
            const existing = await loadBinding(this.paths, binding.sessionId, true);
            const sameCard = existing !== null && (process.platform === 'win32'
                ? existing.cardId.toLowerCase() === binding.cardId.toLowerCase() : existing.cardId === binding.cardId);
            // 同一卡片的别名不改变持久化身份，后续计划、已开楼层与回执继续使用原绑定的 cardId。
            if (sameCard && existing)
                binding = { ...binding, cardId: existing.cardId };
            const cardRoot = join(this.paths.characters, binding.cardId);
            return withWorkspaceLock(cardRoot, async () => {
                if (process.platform === 'win32' && !sameCard) {
                    const canonical = await this.resolveCanonicalCardId(binding.cardId);
                    if (canonical)
                        binding = { ...binding, cardId: canonical };
                }
                const resolvedCardRoot = join(this.paths.characters, binding.cardId);
                const ws = await this.loadCharacter(binding.cardId);
                // service 在入队前的存在性检查不能代替这个锁内复核：永久删除可能在
                // 「service 检查通过 → saveBinding 拿到 sessions 锁」之间完成。若继续做快照，
                // 会在已删卡路径下反向创建没有 card.json 的孤儿 story 和新绑定。
                if (!ws)
                    throw new Error(`角色 ${binding.cardId} 不存在`);
                const existingStory = sameCard ? existing?.storyId : undefined;
                const requestedStory = binding.storyId ?? existingStory;
                if (await new WorkspaceFs(resolvedCardRoot, null).exists(CHARACTER_ARCHIVE_FILE)) {
                    // 已归档卡只允许原 session 在原 story 上改预设/人设/开场白下标等绑定字段。
                    // 新 session、换卡命中收纳卡、显式切到另一 story 均拒绝；不传 storyId 但能
                    // 从同一既有绑定确定唯一原 story 时，等价于更新原 story，不会新建。
                    if (!existing || !sameCard || !existingStory || requestedStory !== existingStory) {
                        throw new CharacterArchivedError();
                    }
                }
                let id = requestedStory;
                let createdStory = false;
                if (!id) {
                    id = newStoryId();
                    await snapshotStory({ cardRoot: resolvedCardRoot, sourceRoot: resolvedCardRoot, id, sessionId: binding.sessionId });
                    createdStory = true;
                }
                try {
                    const story = await readStory(resolvedCardRoot, id);
                    if (story.sessionId !== binding.sessionId)
                        throw new Error('剧情状态属于另一会话，必须通过分支快照继承');
                    const next = { ...binding, storyId: id, cardName: ws.card.name };
                    // 全部归属校验通过后才通知运行时；同步回调在实际发布之前取消旧请求，不能留下落盘后的异步发信窗口。
                    beforePublish?.(existing, next);
                    this.pendingRuntimeClear.delete(binding.sessionId);
                    await saveBinding(this.paths, next);
                    this.terminalBindingAdoptions.delete(next.sessionId);
                    this.bindingAdoptionRetries.delete(next.sessionId);
                    try {
                        afterPublish?.(existing, next);
                    }
                    catch { /* 绑定已落盘，忽略旧租约同步错误 */ }
                    revokeStaleBindingHelperFrames(this, next.sessionId, next);
                    this.notifyMvuChanged(next.sessionId);
                }
                catch (error) {
                    // 只清理本次创建、落盘后仍未绑定的剧情；原剧情与调用方预先准备的分支都保留。
                    if (createdStory)
                        await this.discardUnboundStory(binding.cardId, id, binding.sessionId);
                    throw error;
                }
            });
        });
    }
    /**
     * 绑定不变时复用第一次 standing，避免组装抖动打穿 KV。钉位按会话 × 生成场景（standingPinKey）。
     * 返回 `reused` 供调用方记观测日志（[standing:pin] hit/recompute）。
     */
    pinStanding(sessionId, generationType, fingerprint, computed) {
        // 钉位表防泄漏：会话关闭没有事件可清，超上限时淘汰最旧条目
        // （被淘汰只是重算一次 standing，无正确性影响）。
        const key = standingPinKey(sessionId, generationType);
        if (this.standingPins.size >= STANDING_PINS_MAX && !this.standingPins.has(key)) {
            const oldest = this.standingPins.keys().next().value;
            if (oldest !== undefined)
                this.standingPins.delete(oldest);
        }
        const reused = this.standingPins.get(key)?.fingerprint === fingerprint;
        return { text: pinStandingText(this.standingPins, key, fingerprint, computed), reused };
    }
    /**
     * 组装失败兜底用：只读地取本会话同场景已钉死的 standing，且仅当钉位属于同一张卡才返回。
     * 宁可穿旧同卡钉位也不回退 UNBOUND_STANDING——换段文案会把整个 system 前缀打穿成 0% 缓存。
     * 指纹第三段是 cardId（standingFingerprint 布局），\0 分隔不会出现在字段值里。
     */
    peekStanding(sessionId, generationType, cardId) {
        const pin = this.standingPins.get(standingPinKey(sessionId, generationType));
        if (!pin)
            return undefined;
        return pin.fingerprint.split('\0')[2] === cardId ? pin.text : undefined;
    }
    /** 清掉会话全部场景的 standing 钉位（换绑/回收绑定时）。 */
    clearStandingPins(sessionId) {
        this.appliedStanding.delete(sessionId);
        this.appliedTurnContext.delete(sessionId);
        const prefix = `${sessionId}\0`;
        for (const key of [...this.standingPins.keys()]) {
            if (key.startsWith(prefix))
                this.standingPins.delete(key);
        }
    }
    /** 共享库资产的 Windows 别名共享修订；缓存与展示继续保留各自请求/实际文件拼写。 */
    assetRevisionKey(key) {
        return process.platform === 'win32' && /^(?:preset|lore|persona|card|cardmeta|cardcss|charlore|chatlore):/.test(key) ? key.toLowerCase() : key;
    }
    assetRevision(key) {
        return this.assetRevs.get(this.assetRevisionKey(key)) ?? 0;
    }
    bumpAssetRev(key) {
        this.assetRevs.set(this.assetRevisionKey(key), this.assetRevision(key) + 1);
    }
    /** 按文件 ID 及其原始名称（净化前键）联动失效修订，确保 standing 指纹与冲突后缀副本保持一致。 */
    bumpNamedAssetRev(kind, ...names) {
        const seen = new Set();
        for (const name of names) {
            if (!name)
                continue;
            const safe = this.assetFileId(name);
            for (const candidate of [name, safe]) {
                const key = `${kind}:${candidate}`;
                const revKey = this.assetRevisionKey(key);
                if (seen.has(revKey))
                    continue;
                seen.add(revKey);
                this.bumpAssetRev(key);
            }
        }
    }
    /**
     * standing 指纹的资产修订标记（稳定顺序）：绑定预设 + 全局世界书 + 主世界书（库书或卡内嵌书）
     * + 卡 + 会话书 + 人设书，末尾再加一个 config 标记。
     * 编辑/删除经本类写方法 bump；运行期绕开 TavernState 手改文件不捕获（standingPins 进程内，重启即清）。
     * 资产键一律走 assetFileId：绑定里可能存着原始名，与写方法 bump 的键必须是同一个。
     */
    standingRevTags(binding, extra) {
        const presetKey = `preset:${binding.presetId ? this.assetFileId(binding.presetId) : ''}`;
        const tags = [`${presetKey}=${this.assetRevision(presetKey)}`];
        for (const id of binding.lorebookIds) {
            const key = `lore:${this.assetFileId(id)}`;
            tags.push(`${key}=${this.assetRevision(key)}`);
        }
        if (!binding.characterLorebookId && binding.useEmbeddedLorebook === false)
            tags.push('character:disabled');
        for (const id of new Set(binding.characterLorebookIds ?? [])) {
            if (id === binding.characterLorebookId)
                continue;
            const key = `lore:${this.assetFileId(id)}`;
            tags.push(`character-additional:${key}=${this.assetRevision(key)}`);
        }
        const charKey = binding.characterLorebookId
            ? `lore:${this.assetFileId(binding.characterLorebookId)}`
            : `charlore:${binding.cardId}`;
        tags.push(`${charKey}=${this.assetRevision(charKey)}`);
        tags.push(`card:${binding.cardId}=${this.assetRevision(`card:${binding.cardId}`)}`);
        const chatKey = `chatlore:${binding.cardId}${binding.storyId ? ':' + binding.storyId : ''}`;
        tags.push(`${chatKey}=${this.assetRevision(chatKey)}`);
        if (extra?.personaLorebookId) {
            const key = `lore:${this.assetFileId(extra.personaLorebookId)}`;
            tags.push(`${key}=${this.assetRevision(key)}`);
        }
        // 设置也进指纹，否则改了设置整个进程生命周期都到不了模型（没有任何写方法会 bump 修订号）。
        // 只取真正决定 standing 字节的键：
        // - characterStrategy 决定多来源条目（含 standing 侧常驻）的落位顺序；
        // - useGroupScoring 决定 inclusion group 里哪条常驻条目胜出；
        // - sampling.maxTokens 决定 trimNonHistory 的裁剪线。
        // - prompts 决定预设 main/jailbreak 是否接收角色卡覆盖。
        // 其余世界书键（scanDepth / tokenBudget / contextPercent / 递归 / 大小写等）只影响 turn 层
        // 触发与计费——常驻条目激活不靠键、且豁免预算后不再被截断，改这些键不许白白打穿前缀缓存。
        // 注意：新增会影响 standing 字节的设置键时必须加进这里，否则改动永远到不了模型。
        tags.push(`config=${stableFingerprintHash({
            wiStrategy: this.worldInfoFor(binding).characterStrategy,
            wiScoring: this.worldInfoFor(binding).useGroupScoring,
            out: this.config.sampling.maxTokens,
            // cacheFirstLayout 只影响适配器投影位置，不改 standing 字节，不能并入指纹。
            prompts: { preferCharacterPrompt: this.config.prompts.preferCharacterPrompt,
                preferCharacterInstructions: this.config.prompts.preferCharacterInstructions },
        })}`);
        return tags;
    }
    /**
     * 模型元数据解析缓存：同 provider+model 复用一次解析结果（含 reasoning 档与上下文窗口），
     * TTL 过期或时钟回拨后重解析（provider 配置热更后不再拿旧窗口）。失败不缓存（删掉条目让下次重试）；
     * signal 只作用于首次真实解析。
     */
    resolveModelInfoCached(llm, provider, model, signal) {
        const now = Date.now();
        const key = `${provider}\0${model}`;
        const cached = this.modelInfoCache.get(key);
        if (cached && now >= cached.at && now - cached.at < MODEL_INFO_TTL_MS) {
            this.modelInfoCache.delete(key);
            this.modelInfoCache.set(key, cached);
            return cached.promise;
        }
        if (this.modelInfoCache.size >= MODEL_INFO_CACHE_MAX) {
            for (const [k, v] of this.modelInfoCache) {
                if (now < v.at || now - v.at >= MODEL_INFO_TTL_MS)
                    this.modelInfoCache.delete(k);
            }
        }
        const promise = llm.resolveModelInfo(provider, model, signal);
        setLru(this.modelInfoCache, key, { at: now, promise }, MODEL_INFO_CACHE_MAX);
        promise.catch(() => {
            if (this.modelInfoCache.get(key)?.promise === promise)
                this.modelInfoCache.delete(key);
        });
        return promise;
    }
    /** 清理会话在内存中的全部运行期状态与缓存。 */
    clearSessionRuntime(sessionId) {
        revokeSessionHelperFrames(this, sessionId);
        this.clearStandingPins(sessionId);
        this.pendingRuntimeClear.delete(sessionId);
        this.deferredTurns.delete(sessionId);
        this.openFloors.delete(sessionId);
        this.currentTurns.delete(sessionId);
        this.currentSteps.delete(sessionId);
        this.stepNoticeMarks.delete(sessionId);
        this.turnPlans.delete(sessionId);
        this.pendingTurnPlans.delete(sessionId);
        this.pendingInputs.delete(sessionId);
        this.pendingTemplateInputs.delete(sessionId);
        this.triggerLogs.delete(sessionId);
        this.requestDiagnostics.delete(sessionId);
        const taskTail = this.sessionTaskTails.get(sessionId);
        if (taskTail && !this.activeTaskPromises.has(taskTail))
            this.sessionTaskTails.delete(sessionId);
        const commitTail = this.sessionCommitTails.get(sessionId);
        if (commitTail && !this.activeTaskPromises.has(commitTail))
            this.sessionCommitTails.delete(sessionId);
        this.helperTurnClosures.delete(sessionId);
        const floorPrefix = `${sessionId}#`;
        for (const key of [...this.helperTurnClosures.keys()]) {
            if (key.startsWith(floorPrefix))
                this.helperTurnClosures.delete(key);
        }
        this.clearedAdoptions.add(sessionId);
        while (this.clearedAdoptions.size > CLEARED_ADOPTIONS_MAX) {
            const oldest = this.clearedAdoptions.values().next().value;
            if (oldest === undefined)
                break;
            this.clearedAdoptions.delete(oldest);
        }
        const adoption = this.bindingAdoptions.get(sessionId);
        if (adoption && !this.activeTaskPromises.has(adoption))
            this.bindingAdoptions.delete(sessionId);
        this.bindingAdoptionRetries.delete(sessionId);
        this.terminalBindingAdoptions.delete(sessionId);
    }
    /** 解除绑定时，换卡前已开启的楼层仍须由 turn/end 按原剧情收口。 */
    clearOrDeferSessionRuntime(sessionId) {
        const open = this.openFloors.get(sessionId);
        if (open?.storyId && !open.endedWithError) {
            revokeSessionHelperFrames(this, sessionId);
            this.pendingRuntimeClear.add(sessionId);
            this.clearStandingPins(sessionId);
        }
        else {
            this.clearSessionRuntime(sessionId);
        }
    }
    /** 清掉会话绑定文件与运行期内存状态；空白新对话复用旧会话时用来去掉上次留下的角色卡与状态。 */
    async clearBinding(sessionId) {
        this.clearOrDeferSessionRuntime(sessionId);
        await deleteBinding(this.paths, sessionId);
        this.notifyMvuChanged(sessionId);
    }
    /** 唤醒正在等待该会话 MVU 任务收口的门控维护；缺省时唤醒全部会话。 */
    notifyMvuChanged(sessionId) {
        if (sessionId !== undefined) {
            const bucket = this.mvuWaiters.get(sessionId);
            if (!bucket)
                return;
            this.mvuWaiters.delete(sessionId);
            for (const wake of bucket)
                wake();
            return;
        }
        for (const bucket of this.mvuWaiters.values()) {
            for (const wake of bucket)
                wake();
        }
        this.mvuWaiters.clear();
    }
    /** 等待该会话的 MVU 状态变更信号或兜底超时（可随 AbortSignal 立即取消）。 */
    waitForMvuSignal(sessionId, signal, fallbackMs = 2500) {
        if (signal.aborted)
            return Promise.reject(signal.reason);
        return new Promise((resolve, reject) => {
            let settled = false;
            let bucket = this.mvuWaiters.get(sessionId);
            if (!bucket) {
                bucket = new Set();
                this.mvuWaiters.set(sessionId, bucket);
            }
            const cleanup = () => {
                clearTimeout(timer);
                signal.removeEventListener('abort', onAbort);
                const current = this.mvuWaiters.get(sessionId);
                if (current) {
                    current.delete(onWake);
                    if (current.size === 0)
                        this.mvuWaiters.delete(sessionId);
                }
            };
            const onWake = () => {
                if (settled)
                    return;
                settled = true;
                cleanup();
                resolve();
            };
            const onAbort = () => {
                if (settled)
                    return;
                settled = true;
                cleanup();
                reject(signal.reason);
            };
            const timer = setTimeout(onWake, fallbackMs);
            bucket.add(onWake);
            signal.addEventListener('abort', onAbort, { once: true });
        });
    }
    // ── 世界书定时状态（工作区内，随 WAL 回滚） ───────────────────────────────
    async loadTimers(cardId, sessionId, storyId) {
        const ws = await this.storyWorkspace(cardId, storyId);
        return loadTemplateTimers(ws.fs, sessionId);
    }
    async saveTimers(cardId, sessionId, state, floor, storyId) {
        const ws = await this.storyWorkspace(cardId, storyId);
        // turn 流程传入本轮楼层（openFloors entry）→ 定时器随楼层记 WAL、可回滚；
        // 缺省/null = 非会话写入（fork 复制定时器、楼层未开启的会话），共享句柄 floor 恒 null，不记 WAL。
        const fs = floor ? ws.fs.withFloor(floor) : ws.fs;
        await saveTemplateTimers(fs, sessionId, state);
    }
    // ── 触发日志（内存态，最近一次组装的明细） ────────────────────────────────
    recordTriggerLog(sessionId, lines) {
        // 会话数上限：与 standingPins 同理防无界增长，淘汰最旧会话的日志。
        if (this.triggerLogs.size >= TRIGGER_LOG_SESSIONS_MAX && !this.triggerLogs.has(sessionId)) {
            const oldest = this.triggerLogs.keys().next().value;
            if (oldest !== undefined)
                this.triggerLogs.delete(oldest);
        }
        const max = this.config.triggerLogMax;
        this.triggerLogs.set(sessionId, { at: new Date().toISOString(), lines: lines.slice(0, max) });
    }
    // ── 内部 ─────────────────────────────────────────────────────────────────
    /**
     * 库资产（世界书 / 预设 / 人设）显示名 → 磁盘文件 id。
     * 写盘路径、删除路径、读取路径和修订号键必须共用这一个 id：
     * 曾经出现过「按净化名写文件、按原始名 bump 修订号」，绑定里存的是净化名，
     * standing 指纹于是一直读一个没人 bump 的键，编辑世界书后钉死永不失效。
     */
    assetFileId(name) {
        return safeAssetFileId(name);
    }
    rootFsPromise = null;
    /** 数据目录根的 WorkspaceFs（library/personas/regex 等，非角色工作区，无 WAL）。 */
    rootFs() {
        this.rootFsPromise ??= Promise.resolve(new WorkspaceFs(this.paths.root, null));
        return this.rootFsPromise;
    }
    /**
     * 面板/服务层非会话写入专用的角色工作区文件面：floor 恒为 null，绝不记 WAL。
     * 共享句柄 workspace(cardId).fs 不再携带楼层（楼层由 withFloor 派生实例持有），
     * 生成进行中用户在面板的编辑若复用楼层实例，会被记进当前楼层 WAL，回退楼层时把编辑静默改回旧值。
     * turn 流程内的工具写路径仍走 withFloor 派生实例（快照必须进 WAL），这里只供非会话写路径使用。
     */
    plainFs(cardId) {
        assertValidCardId(cardId);
        return new WorkspaceFs(join(this.paths.characters, cardId), null);
    }
    /**
     * 面板/服务层写路径专用的工作区句柄：floor 恒为 null 的文件面（绝不记 WAL），
     * memory/deltas 建在这个无楼层文件面上并随工作区句柄缓存复用，避免面板编辑与后台维护每次丢失解析缓存；
     * turn 流程内的写路径仍走 workspace(cardId) + withFloor(openFloors 的 entry.floor)。
     */
    async plainWorkspace(cardId, storyId) {
        const handle = await this.storyWorkspace(cardId, storyId);
        return handle.plain;
    }
}
