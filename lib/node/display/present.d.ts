import { type TemplateDisplayPart } from '../../core/templateDisplay.js';
import type { RenderedOutput } from '../../remote.js';
/** 单个气泡的展示结果；卡面快照与脚本库、世界书只标记需要，由调用方按单条或批次统一读取并组装。 */
export interface DisplayDraft {
    output: Omit<RenderedOutput, 'helper' | 'helperScripts' | 'helperWorldbooks'>;
    helperLookup?: {
        messageId: number;
        hasIframeHtml: boolean;
        storyId: string;
    };
}
export interface DisplayMetadata {
    allowHtml: boolean;
    effectiveCardCss: string;
    messageId?: number;
    storyId?: string;
    chatBookCorrupt: boolean;
    base: Pick<RenderedOutput, 'interactiveCards' | 'whitelist' | 'greetings' | 'greetingIndex' | 'canSwipeGreeting' | 'isGreeting' | 'greetingOptimization' | 'userName' | 'characterName'>;
}
export declare function presentDisplay(meta: DisplayMetadata, content: {
    text: string;
} | {
    parts: TemplateDisplayPart[];
}, regexDiagnostics?: RenderedOutput['regexDiagnostics']): DisplayDraft;
