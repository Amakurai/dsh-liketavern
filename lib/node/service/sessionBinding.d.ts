/** 处理会话绑定和首次开场白。归属变化在绑定锁内复核，空白会话的解除与开场白共用会话队列。 */
import type { Context } from '@deepseek-ai/cordis';
import { type TavernState } from '../state.js';
import type { TavernMethodResults, TavernMethodRequests } from '../../remote.js';
export declare function getSessionBinding(ctx: Context, state: TavernState, request: TavernMethodRequests['getSessionBinding']): Promise<TavernMethodResults['getSessionBinding']>;
export declare function setSessionBinding(ctx: Context, state: TavernState, request: TavernMethodRequests['setSessionBinding']): Promise<TavernMethodResults['setSessionBinding']>;
export declare function clearSessionBinding(ctx: Context, state: TavernState, request: TavernMethodRequests['clearSessionBinding']): Promise<TavernMethodResults['clearSessionBinding']>;
export declare function ensureGreeting(ctx: Context, state: TavernState, request: TavernMethodRequests['ensureGreeting']): Promise<TavernMethodResults['ensureGreeting']>;
