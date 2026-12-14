/** 角色卡导入预检、编辑、删除计划与头像读取。头像缓存由宿主服务持有，删除失败也清除旧条目。 */
import type { Context } from '@deepseek-ai/cordis';
import { type TavernState } from '../state.js';
import type { TavernMethodResults, TavernMethodRequests } from '../../remote.js';
export type AvatarCache = Map<string, {
    fingerprint: string;
    dataUrl: string | null;
}>;
export declare function listCharacters(state: TavernState): Promise<TavernMethodResults['listCharacters']>;
export declare function listArchivedCharacters(state: TavernState): Promise<TavernMethodResults['listArchivedCharacters']>;
export declare function archiveCharacter(state: TavernState, request: TavernMethodRequests['archiveCharacter']): Promise<TavernMethodResults['archiveCharacter']>;
export declare function restoreCharacter(state: TavernState, request: TavernMethodRequests['restoreCharacter']): Promise<TavernMethodResults['restoreCharacter']>;
export declare function inspectCharacter(request: TavernMethodRequests['inspectCharacter']): Promise<TavernMethodResults['inspectCharacter']>;
export declare function importCharacter(state: TavernState, request: TavernMethodRequests['importCharacter']): Promise<TavernMethodResults['importCharacter']>;
export declare function getCharacterDeletePlan(ctx: Context, state: TavernState, request: TavernMethodRequests['getCharacterDeletePlan']): Promise<TavernMethodResults['getCharacterDeletePlan']>;
export declare function deleteCharacter(state: TavernState, avatarCache: AvatarCache, request: TavernMethodRequests['deleteCharacter']): Promise<TavernMethodResults['deleteCharacter']>;
export declare function getCharacterDetail(state: TavernState, request: TavernMethodRequests['getCharacterDetail']): Promise<TavernMethodResults['getCharacterDetail']>;
export declare function saveCharacter(state: TavernState, request: TavernMethodRequests['saveCharacter']): Promise<TavernMethodResults['saveCharacter']>;
export declare function createCharacter(state: TavernState, request: TavernMethodRequests['createCharacter']): Promise<TavernMethodResults['createCharacter']>;
export declare function exportCharacter(state: TavernState, request: TavernMethodRequests['exportCharacter']): Promise<TavernMethodResults['exportCharacter']>;
export declare function getAvatar(state: TavernState, avatarCache: AvatarCache, request: TavernMethodRequests['getAvatar']): Promise<TavernMethodResults['getAvatar']>;
