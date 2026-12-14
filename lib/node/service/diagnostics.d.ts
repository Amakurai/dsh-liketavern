/** 只读查询提示词预览和宿主上下文用量，保留实际请求诊断与模拟结果的边界。 */
import type { Context } from '@deepseek-ai/cordis';
import { type TavernState } from '../state.js';
import type { TavernMethodResults, TavernMethodRequests } from '../../remote.js';
export declare function previewPrompt(ctx: Context, state: TavernState, request: TavernMethodRequests['previewPrompt']): Promise<TavernMethodResults['previewPrompt']>;
/**
 * 上下文占用（宿主 rc.2 起 sessionProjections.stateOf 只读 token-meter 投影）。
 * 会话不在线、宿主未挂投影或尚无数据时 usage=null，调用方按未知处理。
 */
export declare function getContextUsage(ctx: Context, state: TavernState, request: TavernMethodRequests['getContextUsage']): TavernMethodResults['getContextUsage'];
