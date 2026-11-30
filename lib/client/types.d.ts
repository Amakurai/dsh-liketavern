/**
 * client 侧共享类型：remote 方法签名（结果类型一律索引 src/remote.ts 的 TavernMethodResults，
 * 与 src/node/service.ts 的实现共用单一来源）、以及插件入口所需的最小 cordis Context 形状
 * （宿主经 declaration merging 注入的 slots/remote/locale 服务在此以结构化类型描述，避免依赖宿主包的类型）。
 */
import type { TavernMethodResults, TavernMethodRequests } from '../remote.js';
import type { SessionBinding as HostSessionBinding } from '@deepseek-ai/dsh-api-session-controller/client';
export type { ArchivedCharacterSummary, CharacterSummary } from '../state/workspace.js';
export type { Persona } from '../core/persona.js';
export type { SessionBinding } from '../core/binding.js';
export type { CharacterDetail, CharacterInspect, PresetSummary } from '../remote.js';
export type Envelope<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    error: {
        code: string;
        message: string;
    };
};
/** 拆开 remote 信封：失败时抛出携带原 error.message 的 Error，成功返回业务值。 */
export declare function unwrap<T>(result: Envelope<T>): T;
/** 设置命名空间 dsh-tavern 的原始（schemastery 解析后）形状；单一来源是 host 侧 TavernConfigRaw；maxTokens 为数字，0 = 不限。 */
export type TavernSettings = TavernMethodResults['getSettings']['settings'];
export type CharacterDeletePlan = TavernMethodResults['getCharacterDeletePlan'];
/** 兼容旧版保存的设置草稿；字段与宿主 schema 同名，默认遵循 ST 的卡级提示词偏好。 */
export declare const DEFAULT_PROMPT_PREFERENCES: TavernSettings['prompts'];
export declare const EMPTY_SESSION_DEFAULTS: TavernSettings['defaults'];
/**
 * remote 调用镜像：请求形状按方法声明（与 remote.ts 的 req schema 对应），
 * 结果一律索引 TavernMethodResults——service 改返回形状时这里自动跟随，消费点编译报错。
 */
export type TavernRemote = {
    [K in keyof TavernMethodResults]: (req: TavernMethodRequests[K]) => Promise<Envelope<TavernMethodResults[K]>>;
};
export interface SlotsLike {
    register(options: Record<string, unknown>, component: unknown): () => void;
    /** 等待 slot 声明可用后再注册（参照 ui-message-feedback）；声明崩塌时自动重挂。 */
    inject?(name: string, factory: () => (() => void) | void): () => void;
}
export interface LocaleLike {
    register(ns: string, dicts: {
        zh: Record<string, string>;
        en: Record<string, string>;
    }): () => void;
    /** 宿主界面语言快照（0.1.2 的 LocaleRuntime）；auto 档据此跟随。 */
    getSnapshot?(): {
        active: string;
    };
    subscribe?(fn: () => void): () => void;
}
/** 宿主可选右侧边栏标签页记录最小结构（避免新增运行时包依赖）。 */
export interface SidebarRightTabRecordLike {
    readonly id: string;
    readonly kind: string;
    readonly contentId?: string;
    readonly title?: string;
}
/** 宿主可选右侧边栏控制器最小结构（`@deepseek-ai/dsh-client-ui-sidebar-right`）。 */
export interface SidebarRightLike {
    openTab?(kind: string, options?: Record<string, unknown>): void;
    openTabIn?(sessionId: string, kind: string, options?: Record<string, unknown>): void;
    close?(tabId: string): void;
    closeIn?(sessionId: string, tabId: string): void;
    tabsIn?(sessionId: string): readonly SidebarRightTabRecordLike[];
    registerCloseHandler?(kind: string, handler: (sessionId: string, tab: SidebarRightTabRecordLike) => void): () => void;
}
/** 宿主可选右侧边栏标签类型注册表最小结构。 */
export interface SidebarRightTabsLike {
    register(definition: {
        readonly id: string;
        readonly kind: string;
        readonly multiple?: boolean;
        readonly keepMounted?: boolean;
        readonly priority?: 'extension' | 'builtin' | 'fallback';
        readonly title: (address: string) => string;
    }): () => void;
}
/** 宿主右侧边栏标签体/标题插槽注入的 `useTabInfo` 返回最小结构。 */
export interface SidebarRightTabInfoLike {
    readonly tab: SidebarRightTabRecordLike & {
        readonly visible?: boolean;
        readonly actions?: {
            close(): void;
        };
    };
}
/** 插件入口所见的最小 Context。 */
export interface ClientContext {
    remote: {
        $mount(remote: unknown): Promise<unknown>;
    } & Record<string, unknown>;
    slots: SlotsLike;
    locale: LocaleLike;
    /** 宿主 ISessions：refresh 把 fork 子会话拉进列表；0.1.7 起无 open，导航改走 uiWorkspace（navigation.ts）。 */
    sessions: {
        open?(id: string): void;
        refresh?: () => Promise<void>;
        /** 当前已保留会话的公开同步事件源；不借此打开会话或读取后台历史。 */
        binding?(id: string): (Pick<HostSessionBinding, 'sessionId' | 'eventSource'> & {
            session?: Pick<HostSessionBinding['session'], 'cancel'>;
        }) | undefined;
        /** 会话列表快照 store（预设 id 在 projectionValues.agentPreset）；0.1.7 起不含当前选择，见 sessionViews.ts。 */
        list: {
            getSnapshot(): {
                byId: Record<string, {
                    projectionValues?: {
                        agentPreset?: string | null;
                    };
                } | undefined>;
            };
            subscribe(fn: () => void): () => void;
        };
        /** 宿主 ISessions 的命名路径（scope → sessionOf → rename）；旧宿主缺省时跳过改名。 */
        scope?(id: string): unknown;
        sessionOf?(ctx: unknown): {
            rename(title: string): Promise<unknown>;
        } | undefined;
    };
    /** 工作区运行时；「新对话」动作 0.1.2 起迁到 uiWorkspace 服务（seatWatch 经 ctx.get 读取）。 */
    workspaces: {
        startSession?(workspaceId?: string): void;
    };
    effect(fn: () => void | (() => void), label?: string): void;
    /** cordis reflect.get：不做 inject 检查，用于读取自行 $mount 的 remote.<ns> 子服务。 */
    get(name: string): unknown;
    on?(event: string, listener: (...args: unknown[]) => void): void;
}
