import { type TavernState } from '../state.js';
import type { TavernMethodResults, TavernMethodRequests } from '../../remote.js';
export declare function getChatLorebook(state: TavernState, request: TavernMethodRequests['getChatLorebook']): Promise<TavernMethodResults['getChatLorebook']>;
export declare function saveChatLorebook(state: TavernState, request: TavernMethodRequests['saveChatLorebook']): Promise<TavernMethodResults['saveChatLorebook']>;
export declare function getJournal(state: TavernState, request: TavernMethodRequests['getJournal']): Promise<TavernMethodResults['getJournal']>;
export declare function saveJournal(state: TavernState, request: TavernMethodRequests['saveJournal']): Promise<TavernMethodResults['saveJournal']>;
export declare function listStories(state: TavernState, request: TavernMethodRequests['listStories']): Promise<TavernMethodResults['listStories']>;
export declare function getMemories(state: TavernState, request: TavernMethodRequests['getMemories']): Promise<TavernMethodResults['getMemories']>;
export declare function saveMemory(state: TavernState, request: TavernMethodRequests['saveMemory']): Promise<TavernMethodResults['saveMemory']>;
export declare function deleteMemory(state: TavernState, request: TavernMethodRequests['deleteMemory']): Promise<TavernMethodResults['deleteMemory']>;
export declare function getStoryRecovery(state: TavernState, request: TavernMethodRequests['getStoryRecovery']): Promise<TavernMethodResults['getStoryRecovery']>;
/** 恢复反复失败时的受控出口：只删游标与标记，不跳过撤销；调用方仍须重新回退该楼层。 */
export declare function resetStoryRecovery(state: TavernState, request: TavernMethodRequests['resetStoryRecovery']): Promise<TavernMethodResults['resetStoryRecovery']>;
/** 无 LLM 的确定性归并：原文逐条保留，只减少条目数，不宣称减少 token。 */
export declare function compressMemories(state: TavernState, request: TavernMethodRequests['compressMemories']): Promise<TavernMethodResults['compressMemories']>;
export declare function getWorldDeltas(state: TavernState, request: TavernMethodRequests['getWorldDeltas']): Promise<TavernMethodResults['getWorldDeltas']>;
export declare function revokeWorldDelta(state: TavernState, request: TavernMethodRequests['revokeWorldDelta']): Promise<TavernMethodResults['revokeWorldDelta']>;
export declare function addWorldDelta(state: TavernState, request: TavernMethodRequests['addWorldDelta']): Promise<TavernMethodResults['addWorldDelta']>;
export declare function exportMergedLorebook(state: TavernState, request: TavernMethodRequests['exportMergedLorebook']): Promise<TavernMethodResults['exportMergedLorebook']>;
