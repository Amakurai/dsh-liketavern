import { markdownCodeScanner } from './markdownCode.js';
/**
 * 判定无语言/`text` 围栏去首尾空白后的内容是否完整由 HTML 文档/片段（及可选严格闭合 HTML 注释）覆盖；
 * 若 HTML 块之后跟有非空白/非注释说明正文（如 `<details>...</details>\n上面是折叠块语法示例`），
 * 返回 `false` 以保持为代码块，避免把语法示例误提升为沙箱 iframe。
 */
export declare function isUntypedHtmlFenceContent(trimmed: string): boolean;
export declare function findHtmlFence(text: string, code?: ReturnType<typeof markdownCodeScanner>): {
    start: number;
    end: number;
    contentStart: number;
    contentEnd: number;
} | null;
