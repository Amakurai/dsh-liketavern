import type { TavernMethodRequests } from '../remote.js';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent';
import { type AssistantMessage } from '@deepseek-ai/dsh-llm';
import { type Session, type SessionEvent } from '@deepseek-ai/dsh-session';
import { type GreetingFloorState } from '../core/greetingLog.js';
import { type GreetingDisplayRecord } from '../state/greetingDisplay.js';
import { type SiblingSwipe } from '../core/siblings.js';
import { type SessionBinding, type WalLineageEntry } from './bindings.js';
import { inheritedThroughTurn } from './sessionArchiveSnapshot.js';
import { type TavernState } from './state.js';
export interface FloorDeps {
    ctx: Context;
    state: TavernState;
}
export declare class FloorError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
/**
 * 子会话的模型路由：官方 session.fork 会传入 agentOptions + 安装 model selection。
 * 本插件在 create 后立刻 followup，来不及等 UI 再装 selection，必须在 create 时写上
 * provider/model，否则 system-prompt 插值 `{{model}}` 会抛「has no value」。
 *
 * 复用会话最新路由口径（modelRoute.sessionModelRoute）：尚未被请求消费的 model/selection
 * 优先，其次最近 request/header，再回退创建时 options / 最近一条非开场白 assistant 的 source。
 * 只看 request/header 会让换模后第一轮的分支仍用旧模型（且与窗口/模板 model 变量的口径分叉）。
 * 推理档位跟随同一路由，缺省时由当前 adapter 决定。
 * 输出上限只继承父 agent.options 的明确配置；header 已混入 Tavern 预设采样，
 * 不能把临时覆盖升级成子会话默认值，否则随后清空预设上限仍会恢复旧值。
 */
export declare function forkAgentOptions(parent: Pick<Agent, 'options'> | undefined, source: Session): AgentOptions;
/** 切到 boundaryInclusive（含）为止的前缀；-1 / 空日志得到空数组（重跑第一层时 turn/start 在 seq 0）。 */
export declare function sessionPrefixEvents(events: readonly SessionEvent[], boundaryInclusive?: number): SessionEvent[];
/**
 * 楼层定位：messageId（assistant 消息 id）优先，其次直接按 turn 号。
 * 被中断的 assistant 消息不进宿主的 assistant-actions slot（非 finalized），
 * 中断楼层的操作条由 chat.node 渲染侧按 turn 号定位补挂。
 */
export declare function resolveFloorTurn(events: readonly SessionEvent[], messageId?: string, turn?: number): number | null;
/**
 * 取指定会话 turn >= fromTurn 的 WAL 楼层。
 *
 * Wal.rollbackAfter 会在内部按数组逆序回放，因此这里必须按 turn 数字升序传入；
 * 不能先 reverse，也不能使用字符串排序（t10 会排在 t2 前面）。
 */
export declare function floorNamesForRollback(floors: readonly string[], sessionId: string, fromTurn: number, throughTurn?: number): string[];
/**
 * 当前会话与 fork 祖先中属于本分支的 WAL 楼层，按 turn 升序交给 rollbackAfter。
 * 同 turn 时祖先在前、当前会话在后，逆放时仍是较新的分支写入先撤销。
 */
export declare function floorNamesForLineageRollback(floors: readonly string[], binding: Pick<SessionBinding, 'walLineage'>, sessionId: string, fromTurn: number): string[];
/** 回退边界属于哪个会话；walLineage 按根祖先 → 直接父会话排列。 */
export declare function timerOwnerAtTurn(binding: Pick<SessionBinding, 'walLineage'>, currentSessionId: string, boundaryTurn: number): string;
/**
 * 子会话的 WAL 世系：在祖先条目后追加源会话边界。
 * 保留的祖先条目必须 clamp 到新 seed 实际继承的边界——回退 fork 只继承 throughTurn
 * 之前的楼层，不 clamp 会让 timerOwnerAtTurn 用陈旧边界命中未继承的祖先定时器。
 * throughTurn === null（空 seed，未继承任何楼层）时祖先内容同样未继承，整条世系丢弃。
 */
export declare function childWalLineage(binding: Pick<SessionBinding, 'walLineage'>, sourceId: string, throughTurn: number | null): WalLineageEntry[];
/** 复用归档与分支共享的继承边界计算（含 Turn 0 开场白）。 */
export { inheritedThroughTurn };
/** 分支操作结果：子会话 id + 建议标题（客户端经 sessions.rename 落到会话列表）。 */
export interface ForkResult {
    childSessionId: string;
    /** 分支会话的可读标题，如「角色名 · 从第 3 层重生成」。 */
    title: string;
}
export declare function isPluginForkSession(sessionId: string): boolean;
/** 合法解除已先持久化 skipped；只失效内存来源计划，保留旧失败屏障下一次读取确认磁盘意图。 */
export declare function discardHostForkAdoptionPlan(state: TavernState, sessionId: string): void;
/**
 * 宿主原生「在新对话中分支」经 agents.create 或 createFromData 复制前缀，但不知道 Tavern 剧情：子会话没有绑定，
 * 渲染退回原生、之后的记忆也无处写。来源已绑定而子会话未绑定时，按插件分支同一套草稿流程准备
 * 子剧情后再绑定。前缀停在某轮中途且该轮之后仍有模型或工具事件时，该轮写入可能不属于子会话，
 * 保守地一并撤销。插件自身分支、子代理与已绑定会话跳过；准备失败时不发布子剧情。
 */
export declare function adoptHostFork({ ctx, state }: FloorDeps, child: Session): Promise<boolean>;
/** 重新生成：回滚目标楼层并重跑。messageId（assistant 消息 id）或 floorTurn 指定楼层，都缺省取最后一个已关闭 turn。进行中的 turn 拒绝。 */
export declare function regenerate(deps: FloorDeps, sessionId: string, messageId?: string, floorTurn?: number): Promise<ForkResult>;
/** 失败轮可能只有 assistant/attempt。用真实结束帧定位，拒绝把正常回复或过期按钮当作失败轮。 */
export declare function recoverFailedTurn(deps: FloorDeps, request: TavernMethodRequests['recoverFailedTurn']): Promise<ForkResult>;
/** 回退到指定楼层：保留该楼层（含）之前的全部内容，丢弃其后的楼层；不自动续跑。messageId 与 floorTurn 至少给其一。 */
export declare function rollbackToFloor({ ctx, state }: FloorDeps, sessionId: string, messageId?: string, floorTurn?: number): Promise<ForkResult>;
/** 读取指定楼层的首条用户消息（编辑对话框预填用）。 */
export declare function getFloorUserMessage({ ctx }: FloorDeps, sessionId: string, messageId: string): Promise<{
    turn: number;
    text: string;
}>;
/** 编辑指定楼层的用户消息：回退到该楼层前并以新文本重跑。 */
export declare function editUserMessage(deps: FloorDeps, sessionId: string, messageId: string, newText: string): Promise<ForkResult>;
/**
 * 把 seed 里指定 assistant 消息的正文替换为编辑后文本（新消息 id，保留原模型 source）。
 * 保留非正文块与工具配对，共用批量编辑的旧压缩/流清理与真实宿主 seed 校验；找不到返回 null。
 */
export declare function withEditedAssistantMessage(events: readonly SessionEvent[], messageId: string, newText: string): SessionEvent[] | null;
/**
 * 依据 `prompts.greetingHtmlMode` 生成写入宿主日志的开场白消息，以及可选的展示原稿快照。
 * 仅在确实剥离了 HTML/样式/脚本且原稿在 4 MiB 上限内时分离落盘；未开启或无需剥离时保持单份原文。
 */
export declare function prepareGreetingPayload(state: TavernState, displayText: string, warn: (message: string) => void): {
    message: AssistantMessage;
    hostText: string;
    displayRecord: GreetingDisplayRecord | null;
};
/** 读取指定楼层 assistant 消息的正文（编辑对话框预填用）。 */
export declare function getFloorAssistantMessage({ ctx, state }: FloorDeps, sessionId: string, messageId: string): Promise<{
    turn: number;
    text: string;
}>;
/**
 * 编辑指定楼层的 assistant 正文：fork 到该楼层结束（seed 内替换该条消息），
 * 撤销该层及之后的派生事实，不自动续跑——编辑 AI 台词后通常由用户自己接话。
 */
export declare function editAssistantMessage(deps: FloorDeps, sessionId: string, messageId: string, newText: string): Promise<ForkResult>;
/**
 * 楼层继续：最后一条 assistant 回复被截断（或用户认为不完整）时，不产生新的用户台词，
 * 直接以一条合成指令（CONTINUE_INSTRUCTION_PREFIX，isSyntheticUserText 过滤）驱动画前会话续写。
 * 续写不改历史，因此不 fork、不回滚 WAL；续写轮自身是正常 turn（楼层 WAL 照常 beginFloor）。
 * 只允许续最后一个已关闭 turn 的楼层，避免在历史中间续出分叉语义。
 */
export declare function continueFloor({ ctx, state }: FloorDeps, sessionId: string, messageId: string): Promise<{
    continued: boolean;
}>;
/** 角色的全部开场白变体（0 = first_mes）。 */
export declare function greetingVariants(state: TavernState, cardId: string): Promise<string[]>;
/**
 * agent-loop 的 lastTurn 只在构造时从 turnBoundary 投影读取；补 turn 后把空闲相位对齐，避免下一句抢号。
 * maintenance 相位同样要对齐：runMaintenance 结束时恢复的是相位对象上捕获的 lastTurn
 * （dsh-agent-loop 0.1.2 的 maintenance.lastTurn 与 phase.lastTurn 同源），在窗口内改写即随恢复生效。
 * 否则首条输入触发的维护（如 reserveHelperMvuMaintenance）会把开场白 turn 1 的对齐吞掉，
 * 锁存唤醒再开 turn 1 撞号，进而清空已提交开场白楼层的 WAL 记录。
 */
export declare function syncIdleAgentLastTurn(ctx: Context | undefined, sessionId: string): void;
/**
 * 把「只有开场白、从未 turn/start」的会话标成已开聊，这样「新对话」不会再复用它。
 * dsh 的 blank 只看 turn/start；assistant/message 不够。inbox 补偿必须在维护门控内
 * 等待会话队列后调用，不能与已经启动的 agent loop 抢 turn 号。
 */
export declare function retireGreetingOnlyBlankSession(session: Session, ctx?: Context): boolean;
/** 开场白楼层的 swipe / 是否问候楼层；其它 assistant 消息 isGreeting = false。 */
export declare function getGreetingSwipe({ ctx, state }: FloorDeps, sessionId: string, messageId: string): Promise<{
    swipe: {
        index: number;
        total: number;
    } | null;
    isGreeting: boolean;
    started: boolean;
}>;
/**
 * 同一楼层分支会话的兄弟导航（ST 式 ‹ n/m ›）：读取 siblings.json 索引，
 * 按存在性过滤已删除/悬空的分支（live 会话直接算数；离线的以绑定文件是否还在为准——
 * dsh 不向插件暴露历史会话目录，绑定文件是插件侧最可靠的存在性信号；删卡/解绑会清绑定）。
 * 剪枝有变化就顺手落盘。非 Tavern / 未绑定 / 无兄弟记录一律软返回 swipe=null。
 */
export declare function getFloorSiblings({ ctx, state }: FloorDeps, sessionId: string, messageId?: string, floorTurn?: number): Promise<{
    swipe: (SiblingSwipe & {
        turn: number;
    }) | null;
}>;
export interface BatchFloorActionState {
    greeting: GreetingFloorState;
    siblings: {
        swipe: (SiblingSwipe & {
            turn: number;
        }) | null;
    };
    canContinue: boolean;
    failedTurn?: {
        turn: number;
        endSeq: number;
    };
}
/**
 * 批量读取同一会话多条 assistant 消息的操作栏状态（开场白 swipe、同层分支兄弟导航与是否可续写）：
 * 整批共享一次绑定读取、一次事件快照线性扫描与至多一次 siblings.json 锁，消除长对话首屏 2N 次 RPC 风暴。
 */
export declare function getFloorActionStates({ ctx, state }: FloorDeps, sessionId: string, messageIds: readonly string[]): Promise<{
    items: BatchFloorActionState[];
}>;
/**
 * 选卡进入对话：把开场白写进一轮完整 turn（start/step/message/end），
 * 聊天区才能露出封面，工具栏才会挂在这条开场白下面。「新对话」也不会再复用。
 * inbox 热路径在维护门控内等待同一个会话队列，使用相同的完整开场白轮次。
 */
export declare function enterGreetingConversation({ ctx, state }: FloorDeps, sessionId: string): Promise<boolean>;
/**
 * 首条输入的补偿入口：由 inbox 的维护门控等待队列，在真实生成前补完整开场白轮次。
 * 不再写 turn 0 游离消息；生成已开始时不补写，以免破坏宿主日志关系。
 */
export declare function ensureGreeting({ ctx, state }: FloorDeps, sessionId: string): Promise<boolean>;
/**
 * 调用方已按 storyRoot → sessions 顺序持锁时的开场白切换实现；
 * 供 `swipeGreeting` 与已持锁的 `editHelperMessages` 共用，避免放锁重入制造 TOCTOU 竞态窗口。
 */
export declare function swipeGreetingLocked({ ctx, state }: FloorDeps, source: Session, binding: SessionBinding, index: number, options: {
    verifySource: () => Promise<void>;
    beforePublish?: (binding: SessionBinding) => void;
    expectedVariantCount?: number;
    expectedGreetingText?: string;
}): Promise<{
    childSessionId: string;
    index: number;
    title: string;
}>;
/**
 * 开场白 swipe：用指定变体编成 seed 后 fork。不要 create 空会话再 enterGreetingConversation——
 * 那会和刚启动的 agent loop 抢 append，打开子会话历史会 Failed to fetch。
 * 会话已有后续楼层时拒绝（swipe 只适用于开场白还是最后一条消息的场景）。
 */
export declare function swipeGreeting({ ctx, state }: FloorDeps, sessionId: string, index: number, beforePublish?: (binding: SessionBinding) => void): Promise<{
    childSessionId: string;
    index: number;
    title: string;
}>;
/** 助手批量正文修改保持完整后续聊天，在草稿回滚派生状态；原会话不变且不自动重生成。 */
export declare function forkEditedHistory(deps: FloorDeps, sessionId: string, storyId: string, seed: readonly SessionEvent[], fromTurn: number, verify: () => Promise<void>, prepareEdits?: (fs: import('../state/workspaceFs.js').WorkspaceFs, childId: string) => Promise<void>, action?: '编辑聊天消息' | '删除聊天消息', beforePublish?: () => void): Promise<ForkResult>;
