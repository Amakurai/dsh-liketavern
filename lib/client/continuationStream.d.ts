import type { SessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client';
/** 检查当前会话事件快照中该楼层是否属于续写回合，避免冷加载阶段用 plainReadyFallback 闪现截断尾段。 */
export declare function isContinuationTurnInSource(source: SessionEventSource | undefined, turn: number | undefined, seq: number | undefined, text: string): boolean;
export declare function useContinuationStream(source: SessionEventSource | undefined, turn: number | undefined, seq: number | undefined, text: string, allowHtml?: boolean): {
    text: string;
    error?: undefined;
} | {
    text: string;
    error: string;
};
