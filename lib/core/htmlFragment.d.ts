/** 识别没有文档外壳的卡面片段：闭合容器与相邻样式/脚本共用沙箱，保留原字节并跳过代码示例。 */
import { markdownCodeScanner } from './markdownCode.js';
export declare const HTML_CARD_CONTAINERS: ReadonlySet<string>;
/**
 * code/pre 只是代码示例的启发式边界，浏览器里仍是普通元素：正文提到未闭合的 `<code>`
 * 时只忽略这个开标签，不能让后续真实卡面全部失去识别。
 */
export declare const LENIENT_OPAQUE: Set<string>;
/** 跳过空白与严格闭合的 HTML5 注释（`findHtmlCommentEnd` 拒绝 `<!-->` / `<!--->` / `--!>` 与未闭合注释）。 */
export declare function skipWsAndComments(text: string, start: number): number;
/**
 * 单调前移的行首缩进检测器（兼容 CommonMark 引用块、4 列制表位、嵌套列表缩进栈与围栏跳过），
 * 确保列表 4 空格续行（如 `- 列表项\n\n    <details>...</details>`）不被误判为缩进代码块，同时保持全程 O(n)。
 */
export declare function createLineIndentChecker(text: string, scanner?: ReturnType<typeof markdownCodeScanner>): (at: number) => boolean;
/**
 * 跳过不会在当前脚本环境中成为活动 DOM 的内容区。template 允许合理嵌套；其中的
 * script/style/noscript 字节也不能伪造 template 闭标签。其它既有 RAW_TEXT 仍沿用
 * 浏览器遇到首个同名闭标签即结束的边界。
 */
export declare function findHtmlOpaqueEnd(text: string, contentStart: number, tag: string, unclosedOpaque?: Map<string, number>): number | null;
/** 完整文档也按标签扫描；注释、代码示例与 script/style 字符串不参与文档边界判断。 */
export declare function findHtmlDocument(text: string, code?: ReturnType<typeof markdownCodeScanner>, maxStart?: number): {
    start: number;
    end: number;
} | null;
/** 是否包含真实完整文档边界；扫描会跳过注释、Markdown 代码及 script/style 字符串。 */
export declare function isFullHtmlDocument(text: string): boolean;
export declare function findHtmlFragment(text: string, code?: ReturnType<typeof markdownCodeScanner>, maxStart?: number): {
    start: number;
    end: number;
} | null;
export declare function findHtmlFragmentWithMeta(text: string, code?: ReturnType<typeof markdownCodeScanner>, maxStart?: number): {
    start: number;
    end: number;
    onlyPlainDetails?: true;
} | null;
