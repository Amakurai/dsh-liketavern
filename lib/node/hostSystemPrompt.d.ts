/**
 * 还原适配器收到的宿主 system。旧版提供整条快照，新版按名称追加变更，
 * 只有 reset 清空全部段。仅折叠当前请求表面，不能从已被压缩的日志补回旧段。
 */
import type { Message, SystemMessage } from '@deepseek-ai/dsh-llm';
export declare function effectiveHostSystem(messages: readonly Message[], standing: string): {
    message: SystemMessage;
    text: string;
};
