/**
 * 展示层收起模型输出的机读标签与未闭合的 HTML 小部件。不改会话存储，不进入 prompt。
 *
 * 社区预设常让模型在正文末尾写 UpdateVariable，或贴一段日志小部件 HTML。
 * 预设若没带展示正则，Markdown 会把这些当正文渲染。封面整页 HTML 原样留给 iframe；
 * 小部件 HTML 后面若还有正文，拆开后只对正文做收起。
 */
import { type RenderedHtmlBlock } from './regex.js';
import { isDisplayMetaTagName, isKnownHtmlElementName } from './plainDetailsSyntax.js';
export { isDisplayMetaTagName, isKnownHtmlElementName };
export declare class DisplayMetaLimitError extends Error {
    static readonly detail = "\u5C55\u793A\u673A\u8BFB\u6807\u7B7E\u91CD\u7EC4\u6B21\u6570\u8FC7\u591A";
    constructor();
}
/** 只删除机读块及其内容；不 trim，也不处理 details/style/widget/透明协议壳。 */
export declare function stripOpaqueDisplayMeta(text: string, removeComments?: boolean): string;
/** 同一卡面跨宿主续写消息仍是连续 HTML；脚本和属性语境不能在消息边界重置，同时保护 Markdown 代码示例并预先剥离外层 ST 注释宏。 */
export declare function stripContinuedDisplayMetaParts<T extends {
    text: string;
}>(parts: readonly T[]): T[];
type CrossPartCustomTags = {
    extraCustomTags?: ReadonlySet<string>;
    extraLowerPaired?: ReadonlySet<string>;
    extraRawPaired?: ReadonlySet<string>;
    preservedCustomElements?: ReadonlySet<string>;
};
/** 收集单段 Markdown 文本中所有独占行的自定义伪标签键，排除带属性连字符自定义元素，供跨 HTML 卡片拆分的兄弟片段共享清理。 */
export declare function collectStandaloneCustomTagNames(text: string): Set<string>;
/**
 * 跨多个 Markdown 兄弟片段收集共享的独占行自定义伪标签名、跨段成对全小写多词安全伪标签、
 * 以及跨段成对 Tier 2 raw-text 多词伪标签，同时收集任意片段中带属性的连字符自定义元素名供全局保护。
 */
export declare function collectCrossPartCustomTags(markdownTexts: readonly string[]): CrossPartCustomTags;
/**
 * 两阶段批量清理兄弟 Markdown 片段：每段只执行一次 8 阶段预清理（代码保护/机读块/小部件），
 * 直接复用预清理骨架收集跨片段自定义伪标签并完成收口，消除重复扫描。
 */
export declare function sanitizeMarkdownParts(markdownTexts: readonly string[]): {
    cleaned: string[];
    cross: CrossPartCustomTags;
};
/** 独立样式片段（含配套前导 <link>/<meta> 样式表）不应占一个空 iframe；优先向前/向后并入真实卡面，无目标卡面且无独立视觉效果的全局宿主 CSS 则移除。 */
export declare function mergeDetachedCardStyles<T extends {
    kind: 'markdown' | 'html';
    text: string;
    title?: string;
}>(parts: readonly T[]): T[];
/** 展示层机读清理：先移除外层 ST 注释宏并预拆同行成对围栏伪标签，再保护 Markdown 代码示例（含纯 `<details>` 原生折叠内代码）并清理机读块。 */
export declare function stripDisplayOpaqueMeta(text: string, removeComments?: boolean): string;
/** 跨有序片段展示层机读清理：保护 Markdown 片段与原生纯 `<details>` 的代码示例，真 HTML 片段内反引号按原样 HTML 处理。 */
export declare function stripDisplayOpaqueMetaParts<T extends {
    kind?: 'markdown' | 'html';
    text: string;
    title?: string;
}>(parts: readonly T[], removeComments?: boolean, separator?: string): T[];
export interface StripDisplayMetaOptions {
    keepHtmlWidgets?: boolean;
    extraLowerPaired?: ReadonlySet<string>;
    extraRawPaired?: ReadonlySet<string>;
    preservedCustomElements?: ReadonlySet<string>;
}
/** 去掉展示不该看见的机读块与小部件；角色正文与 Markdown 代码示例保留。 */
export declare function stripDisplayMeta(text: string, extraCustomTagNames?: ReadonlySet<string>, options?: StripDisplayMetaOptions): string;
/** 流式正文只显示卡面前的台词；关闭交互卡时维持显式源码展示，不删已完成的小部件/折叠块。 */
export declare function presentStreamingOutput(text: string, allowHtml: boolean): {
    text: string;
    pendingHtml: boolean;
};
export type StreamingDisplayPart = {
    kind: 'markdown';
    text: string;
} | {
    kind: 'plain-details';
    html: string;
} | {
    kind: 'pending-card';
};
export interface StreamingDisplayResult {
    parts: StreamingDisplayPart[];
    text: string;
    pendingHtml: boolean;
}
/**
 * 流式分段展示（Ruling C）：在不挂载 iframe、不执行 JS/EJS 的前提下，
 * 当首部已完成纯 `<details>` 或交互卡之后已到达非配套正文时，放行已完成纯折叠块（`plain-details`）
 * 与实时正文（`markdown`），并在已完成非纯卡片原位保留 `pending-card` 占位；尾部未完成卡面设置 `pendingHtml: true`。
 */
export declare function presentStreamingParts(text: string, allowHtml: boolean): StreamingDisplayResult;
/** 找到未闭合卡面的起点；已完成的卡面、普通台词与代码示例不因后面的半张卡而被收起。 */
export declare function findIncompleteHtmlStart(text: string): number | null;
/** 未闭合卡片只保留之前的内容，供显示提示；不补造 HTML、不运行脚本，也不修改存储原文。 */
export declare function hideIncompleteHtml(text: string): {
    text: string;
    pendingHtml?: true;
};
/** 交互卡关闭后的源码回退：围栏长于内容中的反引号，不能逃逸成可执行 HTML。 */
export declare function htmlSourceFallback(html: string): string;
/**
 * 正则渲染后的展示拆分：交互卡 HTML 进 iframe（可能连续多段），剩余正文再收起机读标签。
 * `allowHtml` 为 false 时整段当文本（交互卡开关关闭）。
 */
export declare function presentRenderedOutput(rendered: string, allowHtml: boolean): {
    html: string | null;
    htmls: string[];
    text: string;
    pendingHtml?: true;
};
/** 供有序展示复用同一条消息的卡面位置。仅 output 可直接展示，原始切片仍须经过跨片段净化。 */
export declare function scanInteractiveOutput(rendered: string): {
    output: {
        pendingHtml?: true | undefined;
        html: string | null;
        htmls: string[];
        text: string;
    };
    visibleSource: string;
    blocks: RenderedHtmlBlock[];
};
