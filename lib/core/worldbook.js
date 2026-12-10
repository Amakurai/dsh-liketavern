/**
 * 世界书触发引擎（纯函数），语义对齐 SillyTavern World Info：
 * - 触发键：明文键 + `/regex/flags` 键；大小写敏感、整词匹配全局/条目级覆盖。
 *   键与扫描文本中的 `{{user}}`/`{{char}}` 先展开再匹配（对齐 ST substituteParams）。
 * - 次级键：AND ANY / AND ALL / NOT ANY / NOT ALL（selectiveLogic 0/3/2/1）。
 * - 触发策略：🔵 constant、🟢 关键词；🔗 向量匹配不做（由记忆 BM25 层承担，见 README）。
 * - 条目级 scanDepth：null 跟随全局；0 = 该条关键词不扫消息（常驻/递归/sticky 仍可活）。
 * - inclusion group：同组只留一条。sticky 延续占用组；否则 groupOverride 优先，
 *   useGroupScoring 可逐条覆盖全局：计分低于组内最高分的启用条目先淘汰，再按 override/权重选择。每轮即时裁决：
 *   落选条目的正文不喂给后续递归轮次、不进最终输出；后续轮新激活的组员与现任胜者
 *   重新角逐，可以翻盘（如递归层才命中的 override 条目）。
 * - 递归扫描：excludeRecursion（不可被递归激活）/ preventRecursion（激活后不触发他人）/
 *   delayUntilRecursion（递归层级门槛，0=首轮即可）；maxRecursionSteps 0=不限（仅受预算限制）、
 *   1=关闭、n=总扫描轮数（含首轮）。
 * - 定时效果：sticky / cooldown / delay，按评估轮（每次引擎调用 = 一轮）推进；
 *   swipe/重新生成/回退的回滚由事务层负责（plan 3.11），引擎本身无副作用。
 * - 预算：固定 token 为本轮世界书层的绝对上限；Context % 按窗口折算（基数 clamp 到
 *   128K 量级，见 turnBudget.ts）并扣减 reservedTokens；截断优先级：constant 优先 → order 从大到小 → 直接命中优先于递归命中；
 *   ignoreBudget 条目豁免。落 standing 的常驻条目（isStandingBudgetSafe：无本轮宏、不读变量）
 *   豁免计费——它们走钉死的 system 段、命中前缀缓存，不占未缓存尾巴；被裁条目进
 *   truncated 清单，渲染侧在快照尾部附 uid 供模型按条补读。
 * - 多来源合并：Chat > Persona > Character/Global（strategy: 0 evenly / 1 character_first / 2 global_first），
 *   delta 变化层与 character 同级（紧随原书条目之后，由渲染侧标注「当前状态」）。
 * - 键安全：纯引擎同步执行；host 调用须放在有超时的 worker。超长键（> MAX_WI_KEY_CHARS）与含灾难性回溯构造的
 *   /regex/ 键（复用 regex.ts 的保守启发式）一律按「永不命中」处理，与非法正则键同口径。
 */
import { expandIdentityMacros, hasTurnLocalMacros } from './macros.js';
import { setOwnField } from './objectSafety.js';
import { findUnsafeRegexConstruct } from './regex.js';
import { MAX_WI_KEY_CHARS, WI_PERCENT_WINDOW_BASE } from './turnBudget.js';
export { MAX_WI_KEY_CHARS };
import { DEFAULT_WI_SETTINGS, WIPosition, WISelectiveLogic, } from './types.js';
const REGEX_KEY_RE = /^\/(.*)\/([a-z]*)$/s;
/**
 * 预算计费用的条目文本：EJS 的脚本段（`<% %>`、`<%_ %>`、`<%# %>`）不会出现在注入正文里，
 * 按源码计费会让「大段判断 + 少量输出」的条件条目挤掉真正要注入的常驻条目。
 * 只去掉脚本段，保留字面文本与输出标签（`<%= %>`/`<%- %>` 以源码长度近似输出）；
 * 各分支字面文本都计入，所以仍是保守上界。`<%%` 是字面转义，不当作脚本段。
 */
export function worldInfoBudgetText(content) {
    return content.includes('<%') ? content.replace(/<%(?![=\-%])[\s\S]*?%>/g, '') : content;
}
/**
 * 条目是否确定常驻：无本轮宏、概率、分组或定时条件。与 assemble 的渲染分流
 * 共用同一判定，两处不得漂移。standing 侧条目豁免 turn 层预算（走钉死的 system 段，
 * 命中前缀缓存；live 通道体积由 node/pipeline 单独检查）。
 */
export function isStandingSafeEntry(entry) {
    return entry.constant && !hasTurnLocalMacros(entry.content)
        && (!entry.useProbability || entry.probability >= 100) && !entry.group
        && !(entry.sticky && entry.sticky > 0) && !(entry.cooldown && entry.cooldown > 0)
        && !(entry.delay && entry.delay > 0) && entry.delayUntilRecursion === 0
        && entry.source !== 'delta'
        && entry.position !== WIPosition.AuthorNoteTop && entry.position !== WIPosition.AuthorNoteBottom && entry.position !== WIPosition.Outlet
        && !(entry.position === WIPosition.AtDepth && entry.depth === 0);
}
/** 变量读取宏（get/has 及 local/global 变体）：读到变量就可能随轮变化。 */
const VARIABLE_READ_MACRO_RE = /\{\{\s*(?:(?:get|has|add|inc|dec)(?:local|global)?var|(?:global)?varexists)\s*::/i;
/**
 * 引擎计费与组装分流共用的 standing 判定（两处必须调用同一函数，不得各自实现）。
 *
 * 组装侧（assemble.ts）传入自己的宏依赖判定 isDynamic，能精确识别「本轮才变」的条目；
 * 引擎侧在求值阶段拿不到组装期的变量依赖图，传 undefined 时按「正文不读取任何变量」的
 * 保守口径：宁可把静态 getvar 条目也计费，也不能把组装会改送 turn 的条目当 standing 豁免——
 * 否则 tokenBudget 对实际注入的正文失效（条目豁免了预算却每轮全价进 runtime context 快照）。
 * 残留差异只在「条目引用角色字段、而该字段自身含变量读取」这一种情况（引擎看不到字段值）。
 */
export function isStandingBudgetSafe(entry, isDynamic) {
    // 防御绕过归一化的调用方：非字符串正文无法判定，按「不豁免」处理（返回 false = 计费）
    if (typeof entry.content !== 'string')
        return false;
    if (!isStandingSafeEntry(entry))
        return false;
    return isDynamic ? !isDynamic(entry.content) : !VARIABLE_READ_MACRO_RE.test(entry.content);
}
function ident(text, ctx) {
    if (!ctx || (!text.includes('{{') && !text.includes('<')))
        return text;
    return expandIdentityMacros(text, ctx);
}
/**
 * 整词边界两侧不能出现的「词字符」：字母、数字、组合符与下划线，但排除不用空格分词的文字
 * （汉字、假名、谚文、泰文等）。这些文字没有词边界可言：ST 以 \W 为边界，它们天然算边界；
 * 若也当成词字符，「我是小明啊」里的「小明」开启整词匹配后就永远无法命中。
 * 模板沙箱的 keywordMatch（node/templateWorldInfo.ts）使用同一口径。
 */
const NO_SPACE_SCRIPTS = '\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}';
const WHOLE_WORD_CHAR = `(?:(?![${NO_SPACE_SCRIPTS}])[\\p{L}\\p{N}\\p{M}_])`;
class ScanText {
    raw;
    lowered;
    longS;
    // worker 测试经 Node 类型剥离加载 src，不支持参数属性，字段需显式声明
    constructor(raw) {
        this.raw = raw;
    }
    get lower() {
        return (this.lowered ??= this.raw.toLowerCase());
    }
    get hasLongS() {
        return (this.longS ??= this.raw.includes('\u017f'));
    }
}
/**
 * 单条消息（或递归文本）的扫描单元：
 * - 明文键（含整词匹配）只需扫描唯一规范视图 `\x01Name: content`（无名前缀时为 `content`），
 *   因为 `content ⊂ "Name: content" ⊂ "\x01Name: content"` 且 `\x01` / `:` / ` ` 均非词字符，
 *   等价于同时扫三份文本，默认 `includeNames: true` 下省去 2/3 复制、小写化与扫描开销。
 * - 只有 `/regex/` 键（可能使用 `^` 或后行断言）才惰性构造全部三份变体。
 */
class ScanUnit {
    plain;
    content;
    name;
    variants;
    constructor(content, name) {
        this.content = content;
        this.name = name;
        this.plain = new ScanText(name ? `\x01${name}: ${content}` : content);
    }
    regexVariants() {
        if (!this.variants) {
            this.variants = this.name
                ? [new ScanText(this.content), new ScanText(`${this.name}: ${this.content}`), this.plain]
                : [this.plain];
        }
        return this.variants;
    }
}
/** 绝不参与 Unicode /iu 跨字符大小写折叠的纯无大小写字符（中日韩假名谚文/数字/标点/空白）。 */
const CASELESS_PLAIN_RE = /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}0-9_\s\p{P}]+$/u;
/** 可安全用 lower.includes() 预筛的纯 ASCII 键（仅 U+017F ſ 在 /iu 下会折叠到 s 而不出现在 lower 中）。 */
const ASCII_PLAIN_RE = /^[\x20-\x7e]+$/;
/** 单条触发键编译：返回 (unit) => boolean。明文键支持整词/大小写选项；/.../ 为 JS 正则键。 */
function compileKey(key, options) {
    const trimmed = key.trim();
    if (!trimmed)
        return null;
    // 超长键永不命中（防 DoS；归一化侧 lorebook.ts 同值直接拒绝导入）
    if (trimmed.length > MAX_WI_KEY_CHARS)
        return null;
    const literal = REGEX_KEY_RE.exec(trimmed);
    if (literal) {
        // 必然指数回溯的构造（(a+)+$ 类）与非法正则同口径，永不命中；其余病态输入由 worker 期限终止
        if (findUnsafeRegexConstruct(literal[1]) !== null)
            return null;
        try {
            const re = new RegExp(literal[1], literal[2] ?? '');
            // `g`/`y` 正则的 test() 会保留 lastIndex。世界书会对同一条键
            // 连续扫描多个消息/名称变体，若不复位，命中结果会在奇偶次调用间
            // 交替漏掉。每次判断都从头开始，保持条目匹配的纯函数语义。
            return (unit) => {
                for (const text of unit.regexVariants()) {
                    re.lastIndex = 0;
                    if (re.test(text.raw))
                        return true;
                }
                return false;
            };
        }
        catch {
            return null; // 非法正则键视为永不命中
        }
    }
    let needle = trimmed;
    if (!options.caseSensitive)
        needle = needle.toLowerCase();
    if (options.matchWholeWords) {
        const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const flags = options.caseSensitive ? 'u' : 'iu';
        let re;
        const testWord = (raw) => {
            if (re === undefined) {
                try {
                    // JS 的 \b 只识别 ASCII 词字符，会漏掉带重音字母及西里尔字母的独立词。
                    re = new RegExp(`(?<!${WHOLE_WORD_CHAR})${escaped}(?!${WHOLE_WORD_CHAR})`, flags);
                }
                catch {
                    re = null;
                }
            }
            return re !== null && re.test(raw);
        };
        if (options.caseSensitive || CASELESS_PLAIN_RE.test(needle)) {
            return (unit) => unit.plain.raw.includes(needle) && testWord(unit.plain.raw);
        }
        if (ASCII_PLAIN_RE.test(needle)) {
            if (needle.includes('s')) {
                return (unit) => (unit.plain.lower.includes(needle) || unit.plain.hasLongS) && testWord(unit.plain.raw);
            }
            return (unit) => unit.plain.lower.includes(needle) && testWord(unit.plain.raw);
        }
        return (unit) => testWord(unit.plain.raw);
    }
    return options.caseSensitive
        ? (unit) => unit.plain.raw.includes(needle)
        : CASELESS_PLAIN_RE.test(needle)
            ? (unit) => unit.plain.raw.includes(needle)
            : (unit) => unit.plain.lower.includes(needle);
}
/** 扫描单元：把一条消息封装为单一规范视图 + 按需惰性展开的正则三变体。 */
function messageScanUnit(msg, includeNames, macroCtx) {
    const content = ident(msg.content, macroCtx);
    return new ScanUnit(content, includeNames && msg.name ? msg.name : undefined);
}
function getPrimaryKeys(c) {
    if (c.primary === undefined) {
        const out = [];
        for (const raw of c.rawPrimary) {
            const test = compileKey(ident(raw, c.macroCtx), c.opts);
            if (test !== null)
                out.push({ raw, test });
        }
        c.primary = out;
    }
    return c.primary;
}
function getSecondaryKeys(c) {
    if (c.secondary === undefined) {
        // 永不命中键保留在分母中：AndAll 下不可被消去而误中，NotAll 下视为未命中。
        c.secondary = c.nonEmptySecondary.map((k) => compileKey(k, c.opts) ?? (() => false));
    }
    return c.secondary;
}
function compileEntry(entry, settings, macroCtx) {
    const opts = {
        caseSensitive: entry.caseSensitive ?? settings.caseSensitive,
        matchWholeWords: entry.matchWholeWords ?? settings.matchWholeWords,
    };
    // 防御绕过归一化（parseLorebook）的调用方：keys 非数组/含非字符串时
    // 直接在 .map/.trim 处炸在主循环里，这里塌缩成可安全跳过的形态
    const rawPrimary = Array.isArray(entry.keys) ? entry.keys.filter((k) => typeof k === 'string') : [];
    const rawSecondary = Array.isArray(entry.secondaryKeys)
        ? entry.secondaryKeys.filter((k) => typeof k === 'string')
        : [];
    const nonEmptySecondary = rawSecondary.map((k) => ident(k, macroCtx)).filter((k) => k.trim().length > 0);
    return {
        entry,
        opts,
        macroCtx,
        rawPrimary,
        nonEmptySecondary,
        primary: undefined,
        secondary: undefined,
        keyCount: rawPrimary.length,
        secondaryCount: nonEmptySecondary.length,
        standingSafe: isStandingBudgetSafe(entry),
        groups: inclusionGroupsOf(entry),
    };
}
function matchCompiled(c, units) {
    if (units.length === 0)
        return { kind: 'no-primary' };
    const primary = getPrimaryKeys(c);
    const matched = [];
    const matchedTests = [];
    for (const k of primary) {
        if (units.some((u) => k.test(u))) {
            matched.push(k.raw);
            matchedTests.push(k.test);
        }
    }
    if (matched.length === 0)
        return { kind: 'no-primary' };
    const entry = c.entry;
    if (!entry.selective || c.secondaryCount === 0)
        return { kind: 'match', keys: matched, tests: matchedTests };
    const secondary = getSecondaryKeys(c);
    const matchesAnyUnit = (test) => units.some((u) => test(u));
    const ok = entry.selectiveLogic === WISelectiveLogic.AndAny
        ? secondary.some(matchesAnyUnit)
        : entry.selectiveLogic === WISelectiveLogic.AndAll
            ? secondary.every(matchesAnyUnit)
            : entry.selectiveLogic === WISelectiveLogic.NotAny
                ? !secondary.some(matchesAnyUnit)
                : secondary.some((test) => !matchesAnyUnit(test)); // NotAll
    return ok ? { kind: 'match', keys: matched, tests: matchedTests } : { kind: 'secondary-miss' };
}
/**
 * 最近 depth 条消息的扫描单元。每条消息只展开宏、建单元一次：minActivations 逐条扩深时
 * 各深度共享同一批单元（及其小写缓存），并提供增量深度切片以跳过已知无主关键词命中的旧区间。
 */
function createDepthTexts(messages, includeNames, macroCtx) {
    const perMessage = [];
    const byDepth = new Map();
    const startIndexOf = (depth) => {
        if (depth <= 0)
            return messages.length;
        const neg = Math.trunc(-depth);
        return Number.isNaN(neg) || neg >= 0 ? 0 : Math.max(0, messages.length + neg);
    };
    const unitAt = (index) => (perMessage[index] ??= messageScanUnit(messages[index], includeNames, macroCtx));
    return {
        atDepth: (depth) => {
            if (depth <= 0)
                return [];
            const cached = byDepth.get(depth);
            if (cached)
                return cached;
            const units = [];
            for (let i = startIndexOf(depth); i < messages.length; i++) {
                units.push(unitAt(i));
            }
            byDepth.set(depth, units);
            return units;
        },
        deltaBetween: (prevDepth, nextDepth) => {
            const from = startIndexOf(nextDepth);
            const to = startIndexOf(prevDepth);
            if (from >= to)
                return [];
            if (to - from === 1)
                return [unitAt(from)];
            const units = [];
            for (let i = from; i < to; i++)
                units.push(unitAt(i));
            return units;
        },
    };
}
/** 对齐 ST：group 字段可用逗号列出多个组，条目在任一组落选即不注入。 */
function inclusionGroupsOf(entry) {
    return typeof entry.group === 'string' ? [...new Set(entry.group.split(/,\s*/).map((name) => name.trim()).filter(Boolean))] : [];
}
/** 对齐 ST：多条「组内优先」时确定性地取 order 最大者，并列取先出现者，不再随机。 */
function pickGroupOverride(pool) {
    return pool.reduce((best, candidate) => candidate.entry.order > best.entry.order ? candidate : best);
}
/** 组内加权随机挑选（groupWeight 为权重；全零权重取第一条）。 */
function pickGroupWeighted(pool, random) {
    const weights = pool.map((c) => Math.max(0, c.entry.groupWeight));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total <= 0)
        return pool[0];
    let cursor = random() * total;
    for (let i = 0; i < pool.length; i++) {
        cursor -= weights[i];
        if (cursor < 0)
            return pool[i];
    }
    return pool[pool.length - 1];
}
/** 多来源合并排序权重：tier 小者先插入（越远离上下文末端）。 */
function sourceTier(entry, strategy) {
    switch (entry.source) {
        case 'chat':
            return 0;
        case 'persona':
            return 1;
        case 'character':
            return strategy === 0 ? 2 : strategy === 2 ? 3 : 2;
        case 'global':
            return strategy === 0 ? 2 : strategy === 2 ? 2 : 3;
        case 'delta':
            return strategy === 0 ? 2 : strategy === 2 ? 3 : 2; // delta 与 character 同级
    }
}
function normalizeTimerMap(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object')
        return out;
    for (const [key, value] of Object.entries(raw)) {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
            setOwnField(out, key, value);
        }
    }
    return out;
}
function readTimerCount(map, key) {
    if (!Object.hasOwn(map, key))
        return 0;
    const value = map[key];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}
/**
 * 求值一轮世界书触发。返回激活条目（按位置分桶）、触发日志与新的定时状态。
 * 纯函数：不修改入参；timerState 的持久化由调用方经事务层完成。
 */
export function evaluateWorldInfo(input) {
    const settings = { ...DEFAULT_WI_SETTINGS, ...input.settings };
    const random = input.random ?? Math.random;
    const log = [];
    const timer = {
        stickyLeft: normalizeTimerMap(input.timerState?.stickyLeft),
        cooldownLeft: normalizeTimerMap(input.timerState?.cooldownLeft),
    };
    // ── 定时效果按轮推进：本轮判定使用上轮剩余值，轮末才扣减（见递归扫描之后）。
    // sticky=N 语义 = 激活后再保持 N 轮（types.ts：「激活后保持 N 条消息」）；
    // 若轮初先扣，sticky=2 只会多维持 1 轮，与文档语义不符。仅活跃正计数才进入轮初集合，
    // 避免外部残留 <=0 脏键在同轮新激活时被立即误扣或在预算裁掉时漏回滚。
    const stickyKeysAtStart = new Set(Object.keys(timer.stickyLeft));
    const cooldownKeysAtStart = new Set(Object.keys(timer.cooldownLeft));
    const entries = input.entries.filter((e) => {
        if (!e.enabled) {
            log.push({ kind: 'disabled', entryKey: e.key, detail: e.comment || e.key });
            return false;
        }
        return true;
    });
    // 键预编译一次，全部递归轮复用（compileEntry 不消费 random，加权随机的消费顺序不受影响）。
    const compiled = entries.map((entry) => compileEntry(entry, settings, input.macroCtx));
    const standingSafe = new Map(compiled.map((c) => [c.entry, c.standingSafe]));
    // 扩深轮与预算截断会反复计费同一批已激活条目，按条目缓存估算结果。
    const costs = new Map();
    const costOf = (entry) => {
        let cost = costs.get(entry);
        if (cost === undefined)
            costs.set(entry, (cost = input.estimateTokens(worldInfoBudgetText(entry.content))));
        return cost;
    };
    // 扫描文本：全局/条目 scanDepth 0 = 该条关键词不扫消息（常驻与递归仍可活）
    const depthScan = createDepthTexts(input.messages, settings.includeNames, input.macroCtx);
    const textsAtDepth = depthScan.atDepth;
    const activated = [];
    const activatedKeys = new Set();
    const probabilityFailures = new Set();
    let expandedDepth = settings.scanDepth;
    let recursionQueue = [];
    // inclusion group 即时裁决状态：组名 → 当前胜者（sticky 占用时可多条）；落选者进 groupLosers
    const groupWinners = new Map();
    const groupLosers = new Set();
    /**
     * 每轮扫描结束后立刻裁决 inclusion group。落选者的正文不喂给后续递归轮次、
     * 不进最终输出——不再让「自己不会被注入的条目」决定别人是否被递归激活。
     * 裁决口径与历史「全量激活后一次性裁决」一致：sticky 延续占用组 > groupOverride >
     * useGroupScoring（命中键数）/ groupWeight 加权随机。后续轮新激活的组员与现任胜者
     * 重新角逐，可以翻盘（如递归层才命中的 override 条目）；跨轮激活的组会多次消费
     * random()——与旧单次裁决的消费顺序不同，是本次对齐语义的既定变化。
     */
    const adjudicateGroups = (fresh) => {
        const newcomers = new Map();
        for (const c of fresh) {
            if (groupLosers.has(c.entry.key))
                continue;
            for (const name of c.groups) {
                const list = newcomers.get(name) ?? [];
                list.push(c);
                newcomers.set(name, list);
            }
        }
        for (const [group, members] of newcomers) {
            const incumbents = groupWinners.get(group) ?? [];
            // 多组条目可能刚在前一个组落选，不能再参与本组角逐。
            const pool = [...incumbents, ...members].filter((m) => !groupLosers.has(m.entry.key));
            if (pool.length === 0)
                continue;
            const sticky = pool.filter((m) => m.via === 'sticky');
            let winners;
            if (sticky.length > 0) {
                winners = sticky;
            }
            else if (pool.length === 1) {
                winners = pool; // 单成员组不消耗 random（与旧行为逐字节一致）
            }
            else {
                // 只淘汰启用计分且低于组内最高分的条目；显式关闭计分的条目仍可参与权重选择。
                const maxScore = Math.max(...pool.map(candidate => candidate.matchedKeys.length));
                const scored = pool.filter(candidate => !(candidate.entry.useGroupScoring ?? settings.useGroupScoring) || candidate.matchedKeys.length === maxScore);
                const overrides = scored.filter((m) => m.entry.groupOverride);
                winners = [overrides.length > 0 ? pickGroupOverride(overrides) : scored.length === 1 ? scored[0] : pickGroupWeighted(scored, random)];
            }
            groupWinners.set(group, winners);
            const winnerKeys = new Set(winners.map((w) => w.entry.key));
            for (const member of pool) {
                if (winnerKeys.has(member.entry.key) || groupLosers.has(member.entry.key))
                    continue;
                groupLosers.add(member.entry.key);
                log.push({
                    kind: 'group-skip',
                    entryKey: member.entry.key,
                    detail: sticky.length > 0 ? `组「${group}」由 sticky 延续占用` : `组「${group}」已选 ${winners[0].entry.key}`,
                });
            }
        }
    };
    const tryActivate = (c, matchedKeys, via, level) => {
        const { entry } = c;
        if (activatedKeys.has(entry.key) || probabilityFailures.has(entry.key))
            return false;
        // 只有 sticky 延续豁免概率。确定常驻条目本来就没有概率过滤，概率型 constant 必须按轮评估。
        if (via !== 'sticky' && entry.useProbability && entry.probability < 100) {
            if (random() * 100 >= entry.probability) {
                probabilityFailures.add(entry.key);
                log.push({ kind: 'probability-skip', entryKey: entry.key, detail: `probability=${entry.probability}` });
                return false;
            }
        }
        activated.push({ entry, groups: c.groups, matchedKeys, via, recursionLevel: level });
        activatedKeys.add(entry.key);
        log.push({
            kind: 'activated',
            entryKey: entry.key,
            detail: `via=${via} level=${level} keys=[${matchedKeys.join(', ')}]`,
        });
        // 定时效果：仅新激活（非 sticky 延续）写入状态；效果期间重复命中不刷新
        if (via !== 'sticky') {
            const stickyTurns = typeof entry.sticky === 'number' && Number.isFinite(entry.sticky) && entry.sticky > 0 ? entry.sticky : 0;
            if (stickyTurns > 0)
                setOwnField(timer.stickyLeft, entry.key, stickyTurns);
            // cooldown 与 sticky 串联：sticky 期间 cooldown 一并倒数（负值/NaN sticky 视为未启用，不得抵消 cooldown）
            if (typeof entry.cooldown === 'number' && Number.isFinite(entry.cooldown) && entry.cooldown > 0) {
                setOwnField(timer.cooldownLeft, entry.key, entry.cooldown + stickyTurns);
            }
        }
        return true;
    };
    const loggedSkip = new Set();
    const fixedDepthMiss = new Set();
    // 跟随全局 scanDepth 的条目：记录已确认无任何主关键词命中的最大深度，扩深时仅测试新增历史区间。
    const noPrimaryDepth = new Map();
    const evaluate = (units, level) => {
        const fresh = [];
        for (const c of compiled) {
            const entry = c.entry;
            if (activatedKeys.has(entry.key))
                continue;
            // 递归门槛
            if (level > 0 && entry.excludeRecursion)
                continue;
            if (entry.delayUntilRecursion > level)
                continue;
            // 条目编辑为确定常驻后，旧配置留下的计时器不能改变稳定段是否存在。
            if (c.standingSafe) {
                if (Object.hasOwn(timer.stickyLeft, entry.key))
                    delete timer.stickyLeft[entry.key];
                if (Object.hasOwn(timer.cooldownLeft, entry.key))
                    delete timer.cooldownLeft[entry.key];
                if (tryActivate(c, [], 'constant', level))
                    fresh.push(activated[activated.length - 1]);
                continue;
            }
            // sticky 延续：无需命中、跳过概率（须先于 cooldown 判定：cooldown 与 sticky
            // 串联写入时 sticky 期间 cooldown 一并倒数，先判 cooldown 会拦死 sticky 延续）
            if (readTimerCount(timer.stickyLeft, entry.key) > 0) {
                if (tryActivate(c, [], 'sticky', level))
                    fresh.push(activated[activated.length - 1]);
                continue;
            }
            // 冷却
            const cooldownLeft = readTimerCount(timer.cooldownLeft, entry.key);
            if (cooldownLeft > 0) {
                if (!loggedSkip.has(entry.key)) {
                    loggedSkip.add(entry.key);
                    log.push({ kind: 'cooldown-skip', entryKey: entry.key, detail: `剩余 ${cooldownLeft} 轮` });
                }
                continue;
            }
            // delay：聊天记录不足 N 条不可激活
            if (entry.delay && entry.delay > 0 && input.messages.length < entry.delay) {
                if (!loggedSkip.has(entry.key)) {
                    loggedSkip.add(entry.key);
                    log.push({ kind: 'delay-skip', entryKey: entry.key, detail: `需要 ${entry.delay} 条消息，当前 ${input.messages.length}` });
                }
                continue;
            }
            if (entry.constant) {
                if (tryActivate(c, [], 'constant', level))
                    fresh.push(activated[activated.length - 1]);
                continue;
            }
            if (c.keyCount === 0 || probabilityFailures.has(entry.key))
                continue;
            const followsExpandedDepth = level === 0 && (entry.scanDepth === null || entry.scanDepth === undefined);
            // 显式指定 scanDepth 的条目在 level=0 的扫描切片不随 minActivations 扩深改变；首轮未命中即可缓存跳过。
            if (level === 0 && !followsExpandedDepth && fixedDepthMiss.has(c))
                continue;
            if (followsExpandedDepth) {
                const prevNoPrimary = noPrimaryDepth.get(c) ?? 0;
                if (prevNoPrimary > 0) {
                    if (expandedDepth <= prevNoPrimary)
                        continue;
                    const deltaUnits = depthScan.deltaBetween(prevNoPrimary, expandedDepth);
                    if (!getPrimaryKeys(c).some((k) => deltaUnits.some((u) => k.test(u)))) {
                        noPrimaryDepth.set(c, expandedDepth);
                        continue;
                    }
                }
            }
            const scanUnitsForEntry = level === 0
                ? textsAtDepth(entry.scanDepth ?? expandedDepth)
                : units;
            const matched = matchCompiled(c, scanUnitsForEntry);
            if (matched.kind !== 'match') {
                if (level === 0 && !followsExpandedDepth)
                    fixedDepthMiss.add(c);
                else if (followsExpandedDepth && settings.minActivations > 0 && expandedDepth > 0 && matched.kind === 'no-primary') {
                    noPrimaryDepth.set(c, expandedDepth);
                }
                continue;
            }
            if (tryActivate(c, matched.keys, level === 0 ? 'keyword' : 'recursion', level)) {
                const candidate = activated[activated.length - 1];
                if (level === 0) {
                    const newest = textsAtDepth(1);
                    candidate.mentionedNow = scanUnitsForEntry === newest || matched.tests.some((test) => newest.some((u) => test(u)));
                }
                fresh.push(candidate);
            }
        }
        return fresh;
    };
    // ── 第 0 层：直接扫描（每条用自己的 scanDepth） ─────────────────────────
    let level = 0;
    let scanSteps = 1;
    recursionQueue = evaluate([], 0);
    adjudicateGroups(recursionQueue);
    // ── 递归扫描：新激活条目的内容成为下一轮扫描输入（inclusion group 落选者除外） ──
    const maxSteps = settings.maxRecursionSteps; // 0=不限（受条目数与预算收敛）；1=关闭；n=总扫描轮数（含首轮）
    const scanRecursion = () => {
        while (settings.recursiveScan &&
            recursionQueue.length > 0 &&
            (maxSteps === 0 || scanSteps < maxSteps)) {
            const stopped = recursionQueue.filter((c) => c.entry.preventRecursion && !groupLosers.has(c.entry.key));
            for (const c of stopped) {
                log.push({ kind: 'recursion-stop', entryKey: c.entry.key, detail: 'preventRecursion：内容不进入递归扫描' });
            }
            const recursionTexts = recursionQueue
                .filter((c) => !c.entry.preventRecursion && !groupLosers.has(c.entry.key))
                .map((c) => (typeof c.entry.content === 'string' ? ident(c.entry.content, input.macroCtx) : ''))
                .filter((t) => t.trim().length > 0)
                .map((t) => new ScanUnit(t));
            // 没有可递归文本就不消耗递归步数：空内容轮提前 break 时 level 不 +1，
            // 后续 minActivations 扩展轮的「总扫描轮数」预算不被空轮挤占。
            if (recursionTexts.length === 0)
                break;
            level += 1;
            scanSteps += 1;
            recursionQueue = evaluate(recursionTexts, level);
            adjudicateGroups(recursionQueue);
        }
    };
    scanRecursion();
    // 扩展历史与递归在同一次求值内运行：定时器只推进一次，概率失败不会随扩深反复掷骰。
    const expansionLimit = Math.min(input.messages.length, 1000, settings.maxScanDepth > 0 ? settings.maxScanDepth : 1000);
    const scanBudget = settings.tokenBudget > 0 ? settings.tokenBudget : Math.max(0, Math.floor(Math.min(input.contextWindowTokens, WI_PERCENT_WINDOW_BASE) * settings.contextPercent / 100) - Math.max(0, input.reservedTokens));
    const surviving = () => activated.filter(c => !groupLosers.has(c.entry.key));
    while (settings.minActivations > 0 && expandedDepth < expansionLimit && (maxSteps === 0 || scanSteps < maxSteps)) {
        const activeSurvivors = surviving();
        if (activeSurvivors.length >= settings.minActivations)
            break;
        const counted = activeSurvivors.filter(c => !standingSafe.get(c.entry));
        if (counted.reduce((sum, c) => sum + costOf(c.entry), 0) > scanBudget)
            break;
        expandedDepth++;
        scanSteps++;
        // 扩展轮是新的直接扫描：递归 level 归零重起，delayUntilRecursion 门槛与首轮路径
        // 同口径；scanSteps 独立累计初始扫描、扩深和递归，不能借层级归零重置总预算。
        level = 0;
        recursionQueue = evaluate([], 0);
        adjudicateGroups(recursionQueue);
        scanRecursion();
    }
    // ── 轮末扣减定时计数：仅扣轮初已存在的键；本轮新激活写入的值从下一轮开始倒数 ──
    for (const key of stickyKeysAtStart) {
        const left = readTimerCount(timer.stickyLeft, key) - 1;
        if (left <= 0) {
            if (Object.hasOwn(timer.stickyLeft, key))
                delete timer.stickyLeft[key];
        }
        else {
            setOwnField(timer.stickyLeft, key, left);
        }
    }
    for (const key of cooldownKeysAtStart) {
        const left = readTimerCount(timer.cooldownLeft, key) - 1;
        if (left <= 0) {
            if (Object.hasOwn(timer.cooldownLeft, key))
                delete timer.cooldownLeft[key];
        }
        else {
            setOwnField(timer.cooldownLeft, key, left);
        }
    }
    // inclusion group 已在每轮扫描后即时裁决（见 adjudicateGroups）：最终候选 = 全部激活去掉落选者
    const grouped = activated.filter((c) => !groupLosers.has(c.entry.key));
    // ── 预算截断：constant 优先 → 本句提到优先 → order 从大到小 → 直接命中优先于递归 ──
    // 固定 tokenBudget 是本轮世界书层的绝对上限：命中内容走 runtime context 快照，
    // 快照对新请求永远是未缓存前缀，每轮全价重付——必须有不随窗口缩水的硬顶。
    // 百分比预算保留「与其他内容分摊窗口」的 ST 语义（扣减 reservedTokens），
    // 但折算基数 clamp 到 WI_PERCENT_WINDOW_BASE：1M 窗口模型下 25% = 25 万 token
    // 形同虚设，实测能让单轮快照膨胀到 ~37k 字符。
    // 预算只约束搭快照通道的条目：standing 侧常驻豁免（见循环内注释）；被裁条目进
    // truncated，由渲染侧在快照尾部附 uid 清单（assemble.ts），模型可按条补读。
    const percentLimit = Math.max(0, Math.floor((Math.min(input.contextWindowTokens, WI_PERCENT_WINDOW_BASE) * settings.contextPercent) / 100) -
        Math.max(0, input.reservedTokens));
    const limit = settings.tokenBudget > 0 ? settings.tokenBudget : percentLimit;
    // 被裁条目仍留 uid 清单可补读，所以预算决定的是「谁完整进本轮尾块」：
    // 玩家这一句正在提到的条目先于作者 order——它最可能被本轮正文用到，
    // 更早消息、递归或 sticky 带出的条目退到清单里由模型按需取。
    const sorted = [...grouped].sort((a, b) => {
        const ac = a.entry.constant ? 0 : 1;
        const bc = b.entry.constant ? 0 : 1;
        if (ac !== bc)
            return ac - bc;
        const am = a.mentionedNow ? 0 : 1;
        const bm = b.mentionedNow ? 0 : 1;
        if (am !== bm)
            return am - bm;
        if (a.entry.order !== b.entry.order)
            return b.entry.order - a.entry.order;
        const ad = a.recursionLevel === 0 ? 0 : 1;
        const bd = b.recursionLevel === 0 ? 0 : 1;
        if (ad !== bd)
            return ad - bd;
        return a.entry.key.localeCompare(b.entry.key);
    });
    const kept = [];
    const truncated = [];
    let used = 0;
    let overflowed = false;
    for (const c of sorted) {
        if (c.entry.position === WIPosition.Outlet && !c.entry.outletName?.trim())
            continue;
        // 落 standing 的常驻条目豁免计费：它们走钉死的 system 段、命中前缀缓存，
        // 不随快照每轮重付；体积由 assemble 的总窗口预算兜底（trimmedSections）。
        if (standingSafe.get(c.entry)) {
            kept.push(c);
            continue;
        }
        const cost = costOf(c.entry);
        if (!c.entry.ignoreBudget && used + cost > limit) {
            overflowed = true;
            truncated.push({
                uid: c.entry.uid,
                key: c.entry.key,
                label: c.entry.comment || (Array.isArray(c.entry.keys) ? c.entry.keys[0] ?? '' : '') || c.entry.uid,
            });
            log.push({ kind: 'budget-trim', entryKey: c.entry.key, detail: `需要 ${cost} tokens，剩余 ${limit - used}` });
            continue;
        }
        used += cost;
        kept.push(c);
    }
    if (overflowed && settings.overflowWarning) {
        log.push({ kind: 'budget-overflow', entryKey: '', detail: `世界书预算 ${limit} tokens 已耗尽，部分条目被截断` });
    }
    // ── 分桶落位：同位置按 order 升序（渲染时依此顺序，大 order 更靠近上下文末端） ──
    const byPosition = {};
    const outlets = {};
    const positioned = [...kept].sort((a, b) => {
        const ta = sourceTier(a.entry, settings.characterStrategy);
        const tb = sourceTier(b.entry, settings.characterStrategy);
        if (ta !== tb)
            return ta - tb;
        if (a.entry.order !== b.entry.order)
            return a.entry.order - b.entry.order;
        return a.entry.key.localeCompare(b.entry.key);
    });
    const injected = [];
    for (const c of positioned) {
        const activation = {
            entry: c.entry,
            matchedKeys: c.matchedKeys,
            via: c.via,
            recursionLevel: c.recursionLevel,
        };
        if (c.entry.position === WIPosition.Outlet) {
            const name = c.entry.outletName.trim();
            if (!name)
                continue; // 无名 outlet 条目不注入（也不进 activated，与「丢弃」语义一致）
            if (!Object.hasOwn(outlets, name)) {
                Object.defineProperty(outlets, name, { value: [], enumerable: true, writable: true, configurable: true });
            }
            outlets[name].push(activation);
        }
        else {
            ;
            (byPosition[c.entry.position] ??= []).push(activation);
        }
        injected.push(activation);
    }
    // ── 落选（含预算截断/无出口）条目本轮才写入的 sticky/cooldown 必须清掉：条目没被注入
    // 却留下定时状态，下一轮会经 via='sticky' 免概率回来并独占 inclusion group，饿死同组兄弟。
    const injectedKeys = new Set(injected.map((a) => a.entry.key));
    for (const candidate of activated) {
        if (injectedKeys.has(candidate.entry.key))
            continue;
        // sticky 延续条目（计时是更早轮写入的）本轮落选也要清 stickyLeft：保留会让它下轮
        // 经 via='sticky' 免概率回归并无条件占住 inclusion group，饿死同组兄弟后又可能被裁，
        // 导致 sticky 剩余轮数内整组零输出。cooldown 保留——落选不豁免冷却。
        if (candidate.via === 'sticky' || !stickyKeysAtStart.has(candidate.entry.key)) {
            if (Object.hasOwn(timer.stickyLeft, candidate.entry.key))
                delete timer.stickyLeft[candidate.entry.key];
        }
        if (!cooldownKeysAtStart.has(candidate.entry.key)) {
            if (Object.hasOwn(timer.cooldownLeft, candidate.entry.key))
                delete timer.cooldownLeft[candidate.entry.key];
        }
    }
    return {
        activated: injected,
        byPosition,
        outlets,
        log,
        budget: { limit, used, overflowed },
        truncated,
        timerState: timer,
    };
}
