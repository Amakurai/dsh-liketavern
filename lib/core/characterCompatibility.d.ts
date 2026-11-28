import type { CharacterCard } from './types.js';
export declare const CHARACTER_COMPATIBILITY_CODES: readonly ["cardFields", "regex", "templates", "html", "scripts", "invalidScripts", "nativeMvu", "customMvu", "unsupportedApi", "parentAccess", "network", "externalScript", "externalMedia", "vectorLore", "scanLimit"];
export type CharacterCompatibilityCode = typeof CHARACTER_COMPATIBILITY_CODES[number];
export type CharacterCompatibilityStatus = 'supported' | 'unsupported' | 'review';
export interface CharacterCompatibilityFinding {
    code: CharacterCompatibilityCode;
    status: CharacterCompatibilityStatus;
    /** 同类信号所在字段/条目数；位置只列有限样本，不传输第三方代码。 */
    count: number;
    locations: string[];
}
export interface CharacterCompatibilityReport {
    version: 1;
    /** 仅表示静态遍历未碰预算上限，不表示兼容、已执行验证或已检查远端依赖。 */
    complete: boolean;
    scannedChars: number;
    findings: CharacterCompatibilityFinding[];
}
/**
 * 线性 O(n) 静态识别文本中是否包含真正会进入隔离卡面的 HTML 信号：
 * - 跳过 Markdown 行内代码与非 HTML/XML 围栏代码块（如提示词里的 `` `<div>` `` / `` `<script>` `` 说明）；
 * - 按 HTML5 分隔符 `(?=[\t\n\f\r />])` 匹配标签名，不误伤 `<body-status>`、`<style-guide>` 等连字符自定义标签；
 * - 跳过 Ruling B Tier 1/2 多词自定义伪标签（如 `<Style Guide>`、`<Body Status>`、`<Table Info>`、`<Details Panel>`）；
 * - 非 HTML/XML 围栏内的纯 `<details>`（通过 `isPlainDetailsStructure` 校验）走原生折叠，不误报为隔离卡面；
 * - 真实 HTML 卡片、伴随 `<style>`、带属性/内嵌非纯 HTML 或未闭合的 `<details>` 仍返回 true。
 */
export declare function hasInteractiveHtmlSignal(value: string): boolean;
export declare function inspectCharacterCompatibility(card: CharacterCard): CharacterCompatibilityReport;
