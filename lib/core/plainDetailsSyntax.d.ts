/**
 * 纯文本/Markdown `<details>` 语法与标签词表共享内核：
 * 统一承载标准 HTML/SVG/MathML 元素表、机读标签表、HTML5 标签/注释/自闭合线性扫描、
 * `<summary>`（含未闭合退化）单趟扫描、纯折叠块正文与分片净化、引用块去壳、
 * CSS 目标判定与自定义伪标签/协议标签清理，确保 `htmlFragment`、`displaySanitize`、
 * `hostMarkdown`、`plainDetails` 共享同一零漂移口径且全程 O(n)。
 */
import { markdownCodeScanner } from './markdownCode.js';
export declare const DISPLAY_META_TAGS: readonly ["initvar", "UpdateVariable", "JSONPatch", "Analysis", "think", "thinking", "StatusPlaceHolderImpl"];
/** 是否为展示层应隐藏的机读块标签名（忽略大小写）。 */
export declare function isDisplayMetaTagName(name: string): boolean;
/** 是否为标准 HTML / SVG / MathML 元素名（忽略大小写）。 */
export declare function isKnownHtmlElementName(name: string): boolean;
export declare const MAX_PLAIN_DETAILS_CHARS: number;
export declare const MAX_PLAIN_DETAILS_DEPTH = 8;
export declare const MAX_PLAIN_DETAILS_BLOCKS = 64;
export declare const DETAILS_OPEN_RE: RegExp;
export declare const CUSTOM_ELEMENT_NAME_RE: RegExp;
/** HTML 注释的严格闭合扫描；遇到浏览器会提前 abrupt-close 的 `<!-->` / `<!--->` / `--!>` 或未闭合返回 `-1`。 */
export declare function findHtmlCommentEnd(text: string, open: number, limit?: number): number;
/**
 * 在 `[baseOffset, limit)` 上按 HTML5 属性状态机定位标签闭合 `>` 后一位下标（未闭合返回 `-1`）。
 * 预扫描 `lastGt` 短路无 `>` 尾部；可选在属性引号外遇 `<` 立即中止；
 * 当跨未闭合/振荡引号重复回扫时按 `(offset, 8-state)` 位图懒记忆失败状态，保证全程 O(n)。
 */
export declare function createHtmlTagEndScanner(text: string, limit?: number, abortOnUnquotedLt?: boolean, baseOffset?: number, precomputedLastGt?: number): (headEnd: number) => number;
/** 按 HTML5 属性状态机定位标签闭合 `>` 后一位下标；非标签头返回 `-2`，未闭合返回 `-1`。 */
export declare function findHtmlTagEnd(text: string, start: number, limit?: number): number;
/** 按 HTML5 属性状态判定标签是否真正自闭合，防止未引号属性值末尾的 `/` 被误判。 */
export declare function isHtml5SelfClosingTag(text: string, headEnd: number, tokenEnd: number): boolean;
/** 线性反向裁剪紧贴提取 HTML 片段之前的纯 `>` 引用前导行，消除 `/(?:(?:^|\r?\n)[ \t]*>+)+$/` 二次回溯。 */
export declare function stripLeadingHtmlQuote(before: string): string;
/** 从 PUA（0xE000–0xF8FF）挑选源文本中绝未出现的单字符占位哨兵，防止被剥离标签拼接伪造占位符。 */
export declare function pickUnusedSentinel(text: string, fallbackSeed?: string): string;
/**
 * 线性判定 CSS 文本（裸 CSS 或包含 `<style>`/`<link>`/`<!-- -->` 的样式片段）是否作用于
 * 纯 `<details>`/`<summary>`/全局根节点（`body`/`html`/`:root`/`*`/`@import`，以及可选 `<link>`）。
 * 准确忽略注释、字符串、声明体与 `.card-body`/`.summary-box`/`--body-text` 等类/变量名，避免误劫持纯折叠块。
 */
export declare function cssTargetsPlainDetails(cssText: string, includeLink?: boolean): boolean;
export declare function decodeSummaryEntities(text: string): string;
export declare function skipIgnorableHtml(text: string, start: number): number | null;
/** 剥离 HTML 缩进习惯产生的公共前导空白，避免被 CommonMark 误识别为四空格缩进代码块；支持裁剪行内续接首行前导空白与忽略 0–3 列注释/伪标签/单行机读块。 */
export declare function dedentCommonIndent(text: string, skipFirstLine?: boolean): string;
export declare function isAutolinkToken(token: string): boolean;
/**
 * 扫描 `<summary>` 内容：
 * - 正常闭合 `<summary>…</summary>` 放行闭合注释、自动链接、行内代码、安全泛型与严格无属性平衡内联格式标签，并剥离 `{{// ...}}`；
 * - 未闭合 `<summary>`（#31）在首个空行、独立/行尾 `<br>`、闭合拼写纠错或无歧义正文块起点切分摘要与正文；
 * - 全部行内代码预索引与围栏闭合探测均按段单趟推进，保证 O(n) 且绝不跨 `<details>`/围栏/HTML 块窃取 `</summary>`。
 */
export declare function scanPlainSummary(text: string, summaryStart: number): {
    summary: string;
    bodyStart: number;
    hasCodeSyntax: boolean;
} | null;
/**
 * 剥离包裹整块 `<details>` 的外层引用块前缀（如 `> <details>\n> <summary>...</summary>\n> 正文\n> </details>`）。
 * 支持尾随注释行与行末同层闭合 `> 正文</details>`；绝不误伤正文内部的引用行（如 `#28` 的 `<details>...>契约者: 希尔薇\n</details>`）。
 */
export declare function unwrapBlockquotedDetails(html: string): string;
/** 在单行内扫描自定义伪标签的结束 `>`，跳过 `="..."`/`='...'` 属性引号内的 `>` 与 `<`。 */
export declare function scanCustomTagTokenEnd(line: string, start: number): number;
/**
 * 单行 O(n) 伪标签结束 `>` 扫描器：在普通行上零额外分配，
 * 仅在步数超过 `2 * line.length`（如交替引号 `'<span a="x"b="'.repeat(N) + '"<>'`）时
 * 惰性分配 4 状态 `Uint8Array` 失败记忆表，确保最坏情况严格线性。
 */
export declare function createCustomTagTokenEndScanner(line: string): (start: number) => number;
/** 判定单个尖括号记号是否为 Ruling B Tier 1 多词自定义伪标签（不含 `=`，且严格排除 style/script/title/textarea/template/summary/image/img/iframe/noscript/xmp/plaintext）。 */
export declare function isMultiWordPseudoTagToken(token: string): boolean;
/** 判定单个尖括号记号是否为 Ruling B Tier 2 raw-text/RCDATA 多词伪标签（仅供顶层配对清理与闭卡恢复，绝不进入 plainDetails）。 */
export declare function isRawTextMultiWordPseudoTagToken(token: string): boolean;
/** 按 CommonMark 四列制表位剥离多层引用块前缀并判定剩余缩进是否达到 4 列缩进代码。 */
export declare function scanBlockquoteAndIndent(line: string): {
    quotePrefixEnd: number;
    contentStart: number;
    indentedCode: boolean;
};
/** 判定单个尖括号记号是否为非标准 HTML、非自动链接的自定义伪标签，返回归一化小写标签键（多词标签保留完整词组键）。 */
export declare function customTagName(token: string): string | null;
/** 扫描单行是否仅由行首自定义伪标签（含可选引用/列表前缀与伴随 `<br>`）组成，返回前缀终点与提取出的标签键列表。 */
export declare function extractStandaloneCustomTagLine(line: string): {
    quotePrefixEnd: number;
    names: string[];
    hasBr?: boolean;
} | null;
/** 收集文本非缩进代码行中带属性的连字符自定义元素名（如 `<my-widget data-x="1">`、`<my-widget active>`），防止剥离其配对闭合标签 `</my-widget>`。 */
export declare function collectAttributedCustomElementNames(text: string): Set<string> | null;
/** 跨分片收集在多个文本块间成对出现的全小写多词安全伪标签键（如 `<time status>` 与 `</time status>` 分布在折叠块或卡片两侧）。 */
export declare function collectLowercaseMultiWordPairs(texts: readonly string[]): Set<string> | null;
/** 跨分片收集在多个文本块间成对出现的 Tier 2 raw-text/RCDATA 多词伪标签键（如 `<Style Guide>` 与 `</Style Guide>` 分布在折叠块或卡片两侧）。 */
export declare function collectRawTextMultiWordPairs(texts: readonly string[]): Set<string> | null;
/**
 * 清理会触发 CommonMark Type 7 HTML 块并吞掉后续围栏的行首自定义伪标签，
 * 以及与这些已确认伪标签同行混写的配对残余；跳过缩进代码、自动链接、泛型、带属性自定义元素与标准 HTML 元素。
 */
export declare function stripCustomTags(text: string, extraNames?: ReadonlySet<string>, options?: {
    stripPairedRawTextPseudoTags?: boolean;
    extraLowerPaired?: ReadonlySet<string>;
    extraRawPaired?: ReadonlySet<string>;
}): string;
/** 逐行线性收起未转换成 HTML 的协议开闭标签，留下内部正文；跳过缩进代码、标准 HTML、自定义元素、泛型与合法自动链接。 */
export declare function stripProtocolTags(text: string): string;
/** 检测净化后的纯折叠块 Markdown 片段中是否仍残留未允许标签（HTML5 fail-closed，全程 O(n)）。 */
export declare function hasResidualTag(text: string): boolean;
/**
 * 统一纯 `<details>` 正文 Markdown 分片净化器（`validatePlainDetailsBody` 与 `parseDetailsBody` 共用）：
 * PUA 单字符代码保护 → HTML5 机读块/注释清理（含实体解码）→ `{{// ...}}` 注释宏 → 自定义/协议标签清理
 * → Ruling A 安全内联 HTML → 纯 Markdown 转换 → 代码还原 → `tidyPlainChunk` → HTML5 fail-closed `hasResidualTag` 校验。
 * 任何残留未允许标签或畸形注释均返回 `null`，从结构上杜绝 `isPlainDetailsStructure` 与 `parsePlainDetailsBlocks` 漂移。
 */
export declare function sanitizePlainDetailsChunk(raw: string, extraCustomTagNames?: ReadonlySet<string>, extraLowerPaired?: ReadonlySet<string>): string | null;
/** 解析单个 `<details>` 块的头部（`open`、可选 `<summary>` 及配对 `</details>`），供校验与构建共享。 */
export declare function locatePlainDetailsEnvelope(text: string, start: number, code: ReturnType<typeof markdownCodeScanner>, blockquotedSummaryProbe?: boolean): {
    open: boolean;
    summary: string | null;
    bodyStart: number;
    closeStart: number;
    closeEnd: number;
} | null;
/** 定位从 `start` 开始的单个纯 `<details>` 候选块的匹配 `</details>` 结束下标（O(n)，兼容引用前缀与代码隔离）。 */
export declare function findPlainDetailsCloseEnd(text: string, start: number, code: ReturnType<typeof markdownCodeScanner>): number | null;
/**
 * 收集单层 `<details>` 正文的原始子节点（Markdown 分片与嵌套折叠块），并对同层兄弟 Markdown 分片
 * 共享独占行自定义伪标签名（不跨嵌套层，严格保持 `plainDetails.test.ts:652` 隔离边界）。
 */
export declare function collectPlainDetailsBodyChildren<T>(body: string, parseNested: (nestedText: string, nestedStart: number, code: ReturnType<typeof markdownCodeScanner>) => {
    value: T;
    nextIndex: number;
} | null): Array<{
    kind: 'markdown';
    text: string;
} | {
    kind: 'nested';
    value: T;
}> | null;
/**
 * 校验并统计纯 `<details>` 片段内的折叠块总数（含嵌套，上限 `MAX_PLAIN_DETAILS_BLOCKS`）；
 * 与 `parsePlainDetailsBlocks` 共用同一套语法、缩进、伪标签共享与分片净化口径，非法返回 `null`。
 */
export declare function countPlainDetailsBlocks(html: string): number | null;
/**
 * 供 `htmlFragment` 拆分阶段复用：与 `parsePlainDetailsBlocks` 同口径判定单段 `<details>`
 * 是否可走原生折叠，避免无空行未闭合 `<summary>`、自定义元素或非常见 HTML 标签的邻块
 * 被错误并入纯折叠段而拖进 iframe。
 */
export declare function isPlainDetailsStructure(html: string): boolean;
