import { type TemplateDisplayBodySlice, type TemplateDisplayPart } from '../../core/templateDisplay.js';
interface ContinuationBodySlice {
    beforeParts: TemplateDisplayPart[];
    bodyText: string;
    afterParts: TemplateDisplayPart[];
    beforeText: string;
    afterText: string;
}
/**
 * 在续写展示中把 `[RENDER:BEFORE]` / `[RENDER:AFTER]`（含带标题 iframe 与格式化片段）与本轮正文剥离，
 * 避免前轮未闭合 `<details>` / 代码围栏吞并前置装饰，或回退 `splitTemplateDisplay` 抹掉后置标题与格式。
 */
export declare function isolateContinuationBody(rawExpanded: string, cachedText: string, expandedParts: readonly TemplateDisplayPart[], rawCachedText?: string, persistedBodySlice?: TemplateDisplayBodySlice, names?: {
    char: string;
    user: string;
}): ContinuationBodySlice;
/** 仅当原文与提交片段可逐一核对，才为展示正则还原被剥离的伪标签，装饰片段不参与匹配。 */
export declare function restoreBodyTags(slice: ContinuationBodySlice, parts: TemplateDisplayPart[]): TemplateDisplayPart[];
export {};
