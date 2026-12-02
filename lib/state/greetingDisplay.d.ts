import { type WorkspaceFs } from './workspaceFs.js';
export declare const GREETING_DISPLAY_FILE = "state/greeting-display.json";
/** 与 helper.json 同级保护：单份展示原稿 JSON 不超过 4 MiB。 */
export declare const MAX_GREETING_DISPLAY_BYTES: number;
export interface GreetingDisplayRecord {
    version: 1;
    /** 宿主日志中对应开场白 `assistant/message` 的稳定 `message.id`。 */
    messageId: string;
    /** 写入宿主日志的净化后正文 sha256 摘要。 */
    promptHash: string;
    /** 净化前、已完成宏展开的完整展示原稿。 */
    displayText: string;
    /** 写入时使用的净化档位。 */
    mode: 'strip-code' | 'plain-text';
    rawChars: number;
    promptChars: number;
    rawTokensEst: number;
    promptTokensEst: number;
    placeholderFallback?: boolean;
}
export declare function greetingPromptHash(promptText: string): string;
export declare function matchesGreetingDisplay(record: GreetingDisplayRecord | null | undefined, messageId: string | undefined, promptText: string): record is GreetingDisplayRecord;
export declare function parseGreetingDisplayRecord(input: unknown): GreetingDisplayRecord;
export declare function evictGreetingDisplayCache(root: string, options?: {
    prefix?: boolean;
}): void;
/** 读取剧情级开场白展示原稿；缺失返回 null，损坏或超限时抛错。 */
export declare function loadGreetingDisplay(fs: WorkspaceFs): Promise<GreetingDisplayRecord | null>;
/** 只读展示/辅助路径的容错读取：损坏时上报告警并回退 null，不阻断整条消息渲染。 */
export declare function loadGreetingDisplaySafe(fs: WorkspaceFs, onCorrupt?: (error: unknown) => void): Promise<GreetingDisplayRecord | null>;
/** 原子保存剧情级开场白展示原稿。超限时抛错，调用方应回退原文写入或明确报错。 */
export declare function saveGreetingDisplay(fs: WorkspaceFs, record: GreetingDisplayRecord): Promise<void>;
/** 删除剧情级开场白展示原稿（不存在时静默无操作）。 */
export declare function deleteGreetingDisplay(fs: WorkspaceFs): Promise<void>;
