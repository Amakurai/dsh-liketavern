import { type TemplateDisplayPart } from './templateDisplay.js';
/** 角色卡自定义 CSS 文件相对路径（位于角色工作区 assets/ 下，自动随会话归档且被 assetRead 排除）。 */
export declare const CARD_CUSTOM_CSS_FILE = "assets/custom.css";
/** 单张角色卡自定义 CSS 的最大 UTF-8 字节数（512 KiB）。 */
export declare const MAX_CARD_CUSTOM_CSS_BYTES: number;
/** 校验并归一化角色卡自定义 CSS；纯空白折为空串，超限明确报错。 */
export declare function normalizeCardCustomCss(input: string): string;
/**
 * 防止 `<style>` 内出现 `</style`（HTML5 RAWTEXT 会在注释与字符串内部同样提前闭合标签）。
 * 将 `</style`（不区分大小写）改写为 `</\73 tyle`：
 * - HTML5 解析器看到 `</\` 不会触发闭合标签状态；
 * - CSS 字符串内的 `\73 ` 按 CSS 词法还原为 `s`，注释内同样无害。
 */
export declare function escapeStyleTagContent(css: string): string;
/** 构建可信注入的 `<style data-dsh-tavern-card-css>` 标签；空串返回空串。 */
export declare function buildCardCustomCssTag(css: string | undefined): string;
/** 检测角色卡自定义 CSS 是否会作用于普通 `<details>`（命中时应取消原生宿主折叠降级，交由 iframe 渲染）。 */
export declare function cardCssAffectsPlainDetails(css: string | undefined): boolean;
export interface CssTargetTokens {
    classes: ReadonlySet<string>;
    ids: ReadonlySet<string>;
}
/**
 * 提取 CSS 规则选择器区中声明的 `.class` 与 `#id` 名称：
 * 跳过注释、字符串及声明块 `{ ... }` 内部（保留 `@media` / `@supports` / `@layer` / `@container` / `@scope` 等嵌套规则外壳），
 * 防止把颜色值 `#fff`、小数 `.5rem` 或 URL `.png` 误判成目标选择器。
 */
export declare function extractCssTargetTokens(css: string): CssTargetTokens;
/**
 * 当角色卡存在非空自定义 CSS 且允许 HTML 渲染时，将 Markdown 片段中命中该 CSS 选择器的
 * 轻量标签（如 `<span class="bg-forest"></span>`、`<img class="cg">`、`<div class="bg-forest"/>`）
 * 提取为 `{ kind: 'html' }`，交由隔离沙箱 iframe 结合角色卡 CSS 渲染。
 * 超过 257 片段预算时安全回退为原片段，不抛错打断展示。
 */
export declare function enhancePartsForCardCss(parts: readonly TemplateDisplayPart[], css: string | undefined): TemplateDisplayPart[];
/** 校验并清洗任意来源的 `customCss` 扩展字段（导入卡片时使用；超限或非法类型返回空串以免阻断导入）。 */
export declare function extractEmbeddedCardCustomCss(extensions: Record<string, unknown> | undefined): string;
/** 从扩展对象副本中移除 `dsh_tavern.customCss`（若 `dsh_tavern` 变空则一并移除），确保 `card.json` 不存 CSS。 */
export declare function stripEmbeddedCardCustomCss(extensions: Record<string, unknown>): Record<string, unknown>;
