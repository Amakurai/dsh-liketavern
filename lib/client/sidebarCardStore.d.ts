import type { RenderedOutput } from '../remote.js';
import type { HelperFrameLease } from '../core/helperFrame.js';
import type { HelperMessageEditResult } from '../core/helperChatEdits.js';
import type { HelperDisplayLease, HelperDisplayRequest } from './helperDisplay.js';
import type { SidebarRightLike, TavernRemote } from './types.js';
export declare const TAVERN_SIDEBAR_TAB_ID = "dsh-liketavern:card-viewer";
export declare const TAVERN_SIDEBAR_TAB_KIND = "tavern-card";
export interface SidebarCardDescriptor {
    sessionId: string;
    messageId?: number;
    /** 来源区分：'bubble' 表示对话流中活跃挂载的气泡注册；'sidebar' 表示侧边栏自恢复写入，仅同步标题不替代气泡驱动。 */
    source?: 'bubble' | 'sidebar';
    /** 注册方气泡的唯一所有者令牌，防止其它流式/非开场白气泡卸载时误删开场白登记。 */
    owner?: symbol;
    /** 气泡侧显示刷新代数（含同 HTML 强制重建），供右侧边栏单活 iframe 同步重建并回执完成事件。 */
    displayGeneration?: number;
    onSidebarDisplayComplete?: (generation: number) => void;
    onSidebarDisplayFailure?: (generation: number, error: unknown) => void;
    cardId: string;
    name: string;
    rawText: string;
    value: RenderedOutput;
    interactiveCards?: boolean | null;
    remote: TavernRemote;
    onSwipe?: (index: number, frameLease?: HelperFrameLease) => Promise<void>;
    onMessageBranch?: (branch: NonNullable<HelperMessageEditResult['branch']>) => Promise<void>;
    /** 将侧边栏活跃 iframe 的显示刷新守卫并入气泡侧 `displayGuards`，保证 `refreshDisplay()` 事务一致。 */
    registerDisplayGuard?: (guard: (request: HelperDisplayRequest) => Promise<HelperDisplayLease>) => () => void;
    /** 从侧边栏点击「移回对话内」时通知对话气泡展开内联卡面（侧边栏模式下也会立刻展开）。 */
    onReturnInline?: () => void;
}
/** 由 `installTavernSidebarCard` 在宿主右侧边栏就绪/卸载时绑定控制器。 */
export declare function setSidebarRightController(next: SidebarRightLike | null): void;
export declare function getHasRightSidebar(): boolean;
export declare function useHasRightSidebar(): boolean;
/** 记录右侧边栏标签体挂载状态；卸载且无托管时回收自恢复快照，防止多会话内存泄漏。 */
export declare function markSidebarBodyMounted(sessionId: string): () => void;
export declare function isSidebarBodyMounted(sessionId: string): boolean;
/** 气泡渲染出互动开场白后同步最新描述符，供侧边栏标签直接接管渲染；若宿主已恢复该会话标签，自动标为侧边栏托管。 */
export declare function registerSessionGreetingCard(sessionId: string, descriptor: SidebarCardDescriptor): void;
/** 气泡卸载时只注销自己登记的描述符，不误伤新挂载气泡、其它流式气泡或侧边栏自恢复标题。 */
export declare function unregisterSessionGreetingCard(sessionId: string, messageId?: number, owner?: symbol): void;
export declare function getSessionGreetingCard(sessionId: string): SidebarCardDescriptor | undefined;
export declare function useSessionGreetingCard(sessionId: string): SidebarCardDescriptor | undefined;
export declare function isCardHostedInSidebar(sessionId: string, messageId?: number): boolean;
export declare function useIsCardHostedInSidebar(sessionId: string, messageId?: number, enabled?: boolean): boolean;
/** 侧边栏标签体挂载时通知单活存储（覆盖刷新恢复后先挂载标签体、后挂载气泡的顺序）。 */
export declare function markSidebarCardOpened(sessionId: string, messageId?: number): void;
/** 侧边栏标签被宿主关闭（×、快捷键、菜单等）时解除单活接管，并清理不再需要的自恢复快照。 */
export declare function markSidebarCardClosed(sessionId: string): void;
/** 在 DSH 原生右侧边栏打开或聚焦当前会话的开场白卡面；不可用或失败时返回 false，由调用方回退内联展开。 */
export declare function openGreetingInSidebar(sessionId: string, messageId?: number): boolean;
/** 关闭指定会话的右侧边栏开场白标签并解除单活托管；可选触发移回对话内回调。 */
export declare function closeGreetingInSidebar(sessionId: string, returnInline?: boolean): void;
/** 从侧边栏内或侧边栏托管期间切换开场白时，登记新子会话自动接续打开右侧边栏（15 秒一次性有效）。 */
export declare function markPendingSidebarOpen(sessionId: string): void;
/** 新子会话的互动开场白就绪后消费一次性接续标记；纯文本开场白不消费也不会空开侧边栏。 */
export declare function consumePendingSidebarOpen(sessionId: string): boolean;
/** 仅测试隔离重置模块级状态，避免跨用例泄漏。 */
export declare function resetSidebarCardStoreForTest(): void;
