export type GreetingHtmlMode = 'off' | 'strip-code' | 'plain-text';
export declare const GREETING_HTML_MODES: readonly ["off", "strip-code", "plain-text"];
export interface GreetingSanitizeResult {
    mode: GreetingHtmlMode;
    rawText: string;
    promptText: string;
    /** 是否实际清理了 HTML/视觉代码（纯文本开场白返回 false，不写入冗余展示原稿）。 */
    stripped: boolean;
    rawChars: number;
    promptChars: number;
    rawTokensEst: number;
    promptTokensEst: number;
    /** 原文纯属动态脚本交互壳、清除视觉代码后无静态正文时，回退到极短安全占位。 */
    placeholderFallback: boolean;
}
export declare function isGreetingHtmlMode(value: unknown): value is GreetingHtmlMode;
/** 单趟解码常见命名与数字 HTML 实体；拒绝控制字符与孤立代理项。 */
export declare function decodeHtmlEntities(text: string): string;
/**
 * 净化开场白用于入模与宿主历史持久化。
 * 绝不执行第三方脚本，全程线性时间复杂度 O(n)。
 */
export declare function sanitizeGreetingForPrompt(text: string, mode: GreetingHtmlMode): GreetingSanitizeResult;
