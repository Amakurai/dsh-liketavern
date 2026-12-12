import { type TavernPaths } from './paths.js';
import type { SessionBinding } from '../core/binding.js';
export type { SessionBinding, WalLineageEntry } from '../core/binding.js';
/**
 * 会话绑定的严格解析：必填字段缺失或类型错误即抛错，未知字段丢弃（对齐 RPC schema 的 strip 行为）。
 * service.setSessionBinding 与本文件的 load/save 共用这一个校验点；
 * interactiveCards（会话级交互卡开关，boolean | null）原样透传——客户端依它做渲染决策。
 */
export declare function parseSessionBinding(input: unknown): SessionBinding;
export declare function loadBinding(paths: TavernPaths, sessionId: string, strictRead?: boolean): Promise<SessionBinding | null>;
export declare function saveBinding(paths: TavernPaths, binding: SessionBinding): Promise<void>;
export declare function bindingDeletionGeneration(): number;
export declare function deleteBinding(paths: TavernPaths, sessionId: string): Promise<void>;
/**
 * 净化后的文件名与 Windows 大小写别名可能碰撞；不能把另一会话的绑定当未绑定后覆盖/删除。
 * 残缺绑定仍按原有面板重选语义允许修复，但已记录的原始 sessionId 必须严格一致。
 * 调用方准备剧情时持有 sessions 锁，本函数也可独立安全调用。
 */
export declare function assertBindingFileIdentity(paths: TavernPaths, sessionId: string): Promise<void>;
/**
 * 扫描持久化会话中对角色的引用。永久删除必须 fail-closed：任意 `.json` 无法解析、
 * 不符合绑定 schema 或文件身份与 sessionId 不一致，都记为无法安全归属的损坏绑定。
 * 若部分损坏对象仍明确携带目标 cardId，同时记入 sessionIds，供 host 诊断；
 * 对外 RemoteError details 只传计数，不传这些文件名或会话身份。
 */
export interface BindingReferenceScan {
    /** 保守的诊断引用，包含损坏副本声明或从文件名推测的 ID，不能据此清理会话。 */
    sessionIds: string[];
    /** 文件中明确声明且与文件名相符的会话，才允许联动清理运行态与分支记录。 */
    ownedSessionIds: string[];
    /** 合法绑定实际使用的剧情；旧绑定未记录 storyId 时按首次读取会迁移出的 legacy 剧情计。 */
    storyIds: string[];
    /** 确认指向目标 cardId 的普通绑定文件名（不含链接与无法确认归属的损坏文件），供强制删除定向清理。 */
    matchedFiles: string[];
    corruptFiles: string[];
}
export declare function listBindingReferencesForCard(paths: TavernPaths, cardId: string): Promise<BindingReferenceScan>;
/**
 * 强制删除角色卡时的定向绑定文件清理：
 * 仅删除 `listBindingReferencesForCard` 确认归属目标卡的单层普通 `.json` 文件，拒绝链接与越界路径；
 * 不触碰其它角色或无法确认归属的无关文件。
 */
export declare function deleteBindingFilesForCard(paths: TavernPaths, files: readonly string[]): Promise<number>;
