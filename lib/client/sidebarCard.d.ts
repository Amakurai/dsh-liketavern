import type { TavernSessions } from './navigation.js';
import type { ClientContext, SidebarRightTabInfoLike, TavernRemote } from './types.js';
import './styles.js';
/** 标签页芯片与浮动面板标题：存在活跃角色开场白时附带角色名。 */
export declare function TavernSidebarCardTitle(props: {
    sessionId: string;
}): import("react").JSX.Element;
/** 右侧边栏卡面正文：顶部工具栏 + 完整沙箱卡面投影（支持页面刷新或气泡滚出视口后的自恢复）。 */
export declare function TavernSidebarCardBody(props: {
    sessionId: string;
    remote?: TavernRemote;
    sessions?: TavernSessions;
    useTabInfo?: () => SidebarRightTabInfoLike;
}): import("react").JSX.Element;
/**
 * 向宿主右侧边栏注册 Tavern 卡面标签类型、标签体、标题与关闭清理回调。
 * 宿主未安装右侧边栏插件时返回空清理函数，不影响其余功能。
 */
export declare function installTavernSidebarCard(ctx: ClientContext, remote: TavernRemote, sessions: TavernSessions, warn: (label: string, error: unknown) => void): () => void;
