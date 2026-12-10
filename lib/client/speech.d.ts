import type { ComponentProps, ReactNode } from 'react';
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import { type PlainDetailsBlock } from '../core/plainDetails.js';
import type { SessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client';
import { useT } from './i18n.js';
import { readHostColorScheme } from './displayPrefs.js';
import type { GreetingOptimizationInfo, RenderedOutput } from '../remote.js';
import type { TavernRemote } from './types.js';
import { type HelperSnapshot } from '../core/helperRuntime.js';
import type { HelperWorldbookContext, HelperWorldbookRequest, HelperWorldbookResult, HelperWorldbookRebindRequest } from '../core/helperWorldbook.js';
import { type HelperScriptCommit, type HelperScriptContext, type HelperScriptView } from '../core/helperScripts.js';
import { type HelperMessageEditRequest, type HelperMessageEditResult } from '../core/helperChatEdits.js';
import { type HelperDisplayLease, type HelperDisplayRequest } from './helperDisplay.js';
import type { HelperFrameLease } from '../core/helperFrame.js';
type FrameWrite<T> = T & {
    frameLease?: HelperFrameLease;
};
export { readHostColorScheme };
export declare function SpeechHtmlFrame(props: {
    onFrameReady?: () => void;
    onScriptError?: (message: string) => void;
    /** 仅在 iframe 文档重建或新 runtimeId 重连时触发，供宿主清除上一运行时的故障记录；同运行时故障不可由 onScriptReady(true) 绕过。 */
    onScriptReset?: () => void;
    onScriptReady?: (ready: boolean) => void;
    registerDisplayGuard?: (guard: (request: HelperDisplayRequest) => Promise<HelperDisplayLease>) => () => void;
    srcDoc: string;
    title: string;
    widget: boolean;
    compact?: boolean;
    sidebarMode?: boolean;
    /** 重绘候选已真实挂载但尚未发布；允许只读查询和事件订阅，禁止产生剧情副作用。 */
    readOnly?: boolean;
    /** 活跃可见卡面正处于重载或重载失败态；禁止新剧情写入，但不得冒充 helperEventEmit 成功或吞掉在途 *Applied 回执。 */
    refreshing?: boolean;
    /** 候选发布前尝试剧情写入时，立即废弃候选并保留旧卡。 */
    onReadOnlyViolation?: () => void;
    /** 分支导航失败或重试成功时同步通知宿主容器（后台隐藏脚本借此在可见 UI 展示错误与手动打开入口）。 */
    onBranchError?: (branch: NonNullable<HelperMessageEditResult['branch']> | null, error: string | null) => void;
    remote?: TavernRemote;
    helperMessageId?: number;
    onMessageEdit?: (request: FrameWrite<HelperMessageEditRequest>) => Promise<HelperMessageEditResult>;
    onMessageBranch?: (branch: NonNullable<HelperMessageEditResult['branch']>) => Promise<void>;
    onSwipeGreeting?: (index: number, frameLease?: HelperFrameLease) => void | Promise<void>;
    onHelperCommit?: (request: FrameWrite<{
        storyId: string;
        historyRevision: string;
        changes: unknown;
    }>) => Promise<HelperSnapshot>;
    onHelperRefresh?: () => Promise<HelperSnapshot>;
    onScriptCommit?: (request: FrameWrite<HelperScriptCommit>) => Promise<HelperScriptView>;
    onScriptRefresh?: () => Promise<HelperScriptContext>;
    onWorldbookRequest?: (request: FrameWrite<HelperWorldbookRequest>) => Promise<HelperWorldbookResult>;
    onWorldbookRefresh?: () => Promise<HelperWorldbookContext>;
    onWorldbookBind?: (request: FrameWrite<HelperWorldbookRebindRequest>) => Promise<HelperWorldbookContext>;
    helperBinding?: {
        sessionId: string;
        storyId: string;
    };
}): import("react").JSX.Element;
interface SpeechBubbleProps {
    remote: TavernRemote;
    sessionId: string;
    cardId: string;
    /** 角色资产保存后的修订信号；变更时重取头像与卡面宏/开场白，不作为沙箱身份。 */
    characterRevision?: string;
    /** 同一卡片的剧情、人设、预设或世界书绑定变化；需重新执行 output/render。 */
    bindingRevision?: string;
    name: string;
    rawText: string;
    /** 宿主按当前 turn-tail 核验出的文件链接解析器；不可由卡面或文本自行构造。 */
    fileMentions?: ComponentProps<typeof MarkdownText>['fileMentions'];
    /** 必须由宿主 owner 渲染的消息图片，放在正文列内以与卡片内容对齐。 */
    media?: ReactNode;
    messageId?: number;
    streaming?: boolean;
    /** 当前会话的公开只读事件源；用于尚未持久化的续写消息展示。 */
    streamSource?: SessionEventSource;
    turn?: number;
    /** 会话级交互卡开关（binding.interactiveCards）；null/缺省回落全局设置。 */
    interactiveCards?: boolean | null;
    onMessageBranch?: (branch: NonNullable<HelperMessageEditResult['branch']>) => Promise<void>;
    onSwipeGreeting?: (index: number, frameLease?: HelperFrameLease) => void | Promise<void>;
}
/** 按宿主、会话和角色卸载旧气泡状态，慢请求的报错不能留到新会话。 */
export declare function SpeechBubble(props: SpeechBubbleProps): import("react").JSX.Element;
export interface DisplayProjectionProps extends SpeechBubbleProps {
    value: RenderedOutput;
    staging: boolean;
    refreshing?: boolean;
    publishing?: boolean;
    sidebarMode?: boolean;
    registerDisplayGuard: (guard: (request: HelperDisplayRequest) => Promise<HelperDisplayLease>) => () => void;
    isCurrent: () => boolean;
    onComplete: () => void;
    onFailure: (error: unknown) => void;
    onPublished?: () => void;
    onSwipe: (index: number, frameLease?: HelperFrameLease) => void | Promise<void>;
    /** in-place 刷新失败回滚到已发布旧值时跳过重复触发 completeDisplay。 */
    skipCompleteValueRef?: {
        current: RenderedOutput | null;
    };
}
/** 格式化紧凑字符/Token 计数，如 `194300 → 194.3k`、`840 → 840`。 */
export declare function formatCompactCount(count: number): string;
/** 计算开场白入模净化节省百分比（优先按估算 Token，退回按字符数）。 */
export declare function greetingSavedPercent(rawChars: number, promptChars: number, rawTokensEst: number, promptTokensEst: number): number;
/** 构造开场白净化徽标文案与悬停详情。 */
export declare function formatGreetingOptimization(opt: GreetingOptimizationInfo, t: ReturnType<typeof useT>): {
    label: string;
    tooltip: string;
    pct: number;
    isRequestCopy: boolean;
};
/** 提取发给模型的净化后正文：分离存储直接用宿主 `rawText`，旧会话请求副本使用服务端附带预览或纯文本回退。 */
export declare function resolveGreetingPromptText(opt: GreetingOptimizationInfo, rawText: string): string;
/** 开场白入模净化详情弹窗：展示净化档位、作用口径、节省估算与实际入模正文。 */
export declare function GreetingOptimizationDialog(props: {
    open: boolean;
    onClose: () => void;
    opt: GreetingOptimizationInfo;
    promptText: string;
}): import("react").JSX.Element;
/** 可点击的开场白净化徽标：展示节省概览，点击打开详情弹窗核对实际发送给模型的文本。 */
export declare function GreetingOptimizationBadge(props: {
    opt: GreetingOptimizationInfo;
    rawText: string;
}): import("react").JSX.Element;
/** 判定已渲染结果是否会挂载真实沙箱 iframe（纯文本与不受自定义 CSS 影响的原生 `<details>` 折叠块不占 iframe）。 */
export declare function renderedHasIframeHtml(value: RenderedOutput, interactiveCards?: boolean | null): boolean;
export declare const PlainDetailsFoldView: import("react").NamedExoticComponent<{
    block: PlainDetailsBlock;
    defaultSummary: string;
    labels: ComponentProps<typeof MarkdownText>["labels"];
    fileMentions?: ComponentProps<typeof MarkdownText>["fileMentions"];
    textInteractionSource?: boolean;
}>;
/**
 * 一份可独立存活的卡面投影。重绘时新投影先以 hidden 真挂载，完成 iframe ready
 * 与宿主显示事件后只切换容器可见性；key 不变，已启动的沙箱不会为发布再执行一次。
 */
export declare const DisplayProjection: import("react").NamedExoticComponent<DisplayProjectionProps>;
