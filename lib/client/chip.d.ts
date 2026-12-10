import { type UseSessions } from './mode.js';
import { type CharacterLorebookDefaults, type GlobalLorebookDefaults } from '../core/binding.js';
import type { SessionBinding, TavernRemote, TavernSettings } from './types.js';
export declare function defaultBinding(sessionId: string, cardId: string, defaults?: TavernSettings['defaults'], cardLore?: CharacterLorebookDefaults | null, availableLorebooks?: ReadonlySet<string>): SessionBinding;
export declare function bindingFromDefaults(remote: TavernRemote, sessionId: string, cardId: string, cardLoreHint?: CharacterLorebookDefaults | null, availableLorebooksHint?: ReadonlySet<string>): Promise<SessionBinding>;
/**
 * 草稿换卡：
 * - 切回已保存绑定的卡时恢复其原有的剧情、开场白、MVU 与世界书配置，避免 A→B→A 丢失原选择；
 * - 换到别的卡时清空剧情/开场白/MVU，并自动加载目标角色卡绑定的默认世界书（保留全局世界书）。
 */
export declare function draftWithCard(draft: SessionBinding, saved: SessionBinding | null, cardId: string, cardName?: string, cardLore?: CharacterLorebookDefaults | null, loreDefaults?: GlobalLorebookDefaults, availableLorebooks?: ReadonlySet<string>): SessionBinding;
/** 独立于脚本运行器和全局交互开关的恢复入口；只在确认后放弃任务，不触碰宿主输入队列。 */
export declare function HelperMvuAbandonAction(props: {
    remote: TavernRemote;
    sessionId: string;
    storyId: string;
    disabled?: boolean;
    onBusyChange?: (busy: boolean) => void;
    onChanged: () => void;
}): import("react").JSX.Element;
interface HeaderChipProps {
    remote: TavernRemote;
    sessionId: string;
    sessions: {
        open(id: string): void;
        refresh?: () => Promise<void>;
    };
    onCancel?: () => Promise<void>;
    useSessions?: UseSessions;
}
/** 判断会话绑定草稿是否有尚未保存的用户修改；忽略空对象/布尔缺省的等价表示。 */
export declare function isBindingDirty(draft: SessionBinding | null, saved: SessionBinding | null): boolean;
/** 宿主切换会话或重连 remote 可能复用 slot；表单、子弹窗与在途请求的状态都必须随宿主和会话重新挂载。 */
export declare function TavernHeaderChip(props: HeaderChipProps): import("react").JSX.Element;
export {};
