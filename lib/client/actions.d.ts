import type { UseChat } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { TurnLocation } from '@deepseek-ai/dsh-client-ui-conversation/client';
import { type UseSessions } from './mode.js';
import { type SessionsPort } from './openChild.js';
import type { TavernRemote } from './types.js';
import './styles.js';
/** 绑定变更广播（chip 保存绑定后 dispatch，操作条据此显隐）。 */
export declare const BINDING_CHANGED_EVENT = "dsh-tavern:binding-changed";
/** 分支变更广播（fork 操作成功后以源会话 id dispatch，兄弟导航据此重拉）。 */
export declare const BRANCH_CHANGED_EVENT = "dsh-tavern:branch-changed";
export interface FloorActionsProps {
    remote: TavernRemote;
    sessionId: string;
    sessions: SessionsPort;
    /** slot owner 传入的 assistant 消息 id。 */
    messageId?: string;
    useSessions?: UseSessions;
    useChat?: UseChat;
}
export declare function TavernFloorActions(props: FloorActionsProps): import("react").JSX.Element;
/** 仅错误结束且没有持久消息操作条的轮次需要补挂。其它轮次不订阅会话，也不查绑定。 */
export declare function TavernFailedTurnActions(props: Omit<FloorActionsProps, 'messageId'> & {
    turn: Pick<TurnLocation, 'status' | 'turn' | 'end'> & {
        data?: {
            get(key: 'turn-tail'): {
                closing?: {
                    finalNode?: {
                        messageId?: string;
                    };
                } | null;
            } | undefined;
        };
    };
}): import("react").JSX.Element | null;
/**
 * 中断及失败楼层的最小操作组。
 * 宿主的 assistant-actions slot 依赖 turn-tail 的持久 messageId，部分中断楼层也具备它。
 * 只有对应消息确实拿不到该 slot 时，才由 chat.node 渲染侧按 turn 号补挂：
 * 重新生成 / 回退 + 同层分支兄弟导航。除此之外不放编辑/续写/代答，保持最小面。
 */
interface InterruptedFloorActionsProps {
    remote: TavernRemote;
    sessionId: string;
    sessions: SessionsPort;
    turn: number;
    failedEndSeq?: number;
}
export declare function TavernInterruptedFloorActions(props: InterruptedFloorActionsProps): import("react").JSX.Element;
export {};
