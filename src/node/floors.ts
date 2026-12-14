import type {} from './messageSources.js'
/**
 * 楼层操作：重新生成 / 回退 / 编辑用户消息 / 编辑 assistant 正文 / 续写 / 开场白 swipe。
 *
 * dsh 会话日志不可删除，修改历史通过「fork 前缀 + WAL 回滚 + 子会话续跑」实现：
 * 原会话保持不变，结果落在一个新的子会话上（README 限制项有说明）。
 * 子会话必须走 agents.create + workspace.attachSession（与官方 session.fork 相同），
 * 并带上父会话的 provider/model（agentOptions），否则子会话立刻 followup 时
 * `deployment:persona` 的 `{{model}}` 没有值，本轮会直接失败。
 * 开场白要预先编进 seed。禁止 ctx.sessions.fork / tavern- 前缀，禁止 create 后再 append 开场白。
 * WAL 楼层命名：`${sessionId}#t${turn}`（由 host 入口在 turn/start 时 beginFloor）；
 * 子绑定额外记录继承的祖先 session/turn 边界，跨 fork 回滚时合并这些楼层。
 * 例外：编辑 assistant 正文只换 seed 里的该条消息、不续跑；续写（continueFloor）不改历史，
 * 不 fork，直接 followup 一条合成指令（不当用户台词）。
 * 每个产生分支的操作都返回建议标题，客户端用 dsh 会话 rename 写进会话列表。
 */
import { randomUUID } from 'node:crypto'
import type { TavernMethodRequests } from '../remote.js'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions, CreateAgentOptions } from '@deepseek-ai/dsh-agent'
import type { AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import { createUserMessage, ReasoningEffortId, type AssistantMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionLogOffset, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import { basename, join } from 'node:path'
import { lstat } from 'node:fs/promises'
import { Wal } from '../state/wal.js'
import { copyTemplateTimers, loadTemplateGenerationIdentity } from '../state/template.js'
import { estimateTokens } from '../core/tokenize.js'
import { rebuildIndex } from '../state/workspace.js'
import { chatPickSeed } from '../core/binding.js'
import { activeGreetingIndex, cardGreetingVariants, greetingFloorState, isGreetingOnlyBlank, isTavernGreetingEvent, pickGreetingText, sessionHasUserMessage, TAVERN_GREETING_SOURCE, type GreetingFloorState } from '../core/greetingLog.js'
import { expandIdentityMacros, expandMacros } from '../core/macros.js'
import { CONTINUE_INSTRUCTION_PREFIX, isContinueInstruction, isSyntheticUserText } from '../core/dshPrompt.js'
import { isTavernNotice } from '../core/messageSources.js'
import { DEFAULT_USER_NAME } from '../core/persona.js'
import { characterPromptName } from '../core/characterData.js'
import { appendGreetingTurn, greetingMessage, greetingTurnEvents } from './greetingSeed.js'
import { sanitizeGreetingForPrompt } from '../core/greetingSanitize.js'
import { deleteGreetingDisplay, greetingPromptHash, loadGreetingDisplaySafe, matchesGreetingDisplay, MAX_GREETING_DISPLAY_BYTES, saveGreetingDisplay, type GreetingDisplayRecord } from '../state/greetingDisplay.js'
import { editedHistorySeed } from './helperChatSeed.js'
import { isTavernRuntimeSession, sessionPresetId } from './tavernSession.js'
import { pruneSiblingForks, siblingSwipe, type SiblingSwipe } from '../core/siblings.js'
import { appendSiblingFork, loadSiblingForks, mutateSiblingForks, siblingsFile } from '../state/siblings.js'
import { withWorkspaceLock } from '../state/workspaceLock.js'
import { WorkspaceFs } from '../state/workspaceFs.js'
import { sessionFile } from './paths.js'
import { assertHostForkSource, deleteHostForkAdoption, hostForkSeedHash, readHostForkAdoption, writeHostForkAdoption, type HostForkAdoptionPlan } from './hostForkAdoption.js'
import { bindingDeletionGeneration, loadBinding, type SessionBinding, type WalLineageEntry } from './bindings.js'
import { PRESET_ADAPTER_PROVIDER, PRESET_ADAPTER_SOURCE_PROVIDER } from './presetAdapter.js'
import { sessionModelRoute } from './modelRoute.js'
import { forkedSessionParents, inheritedThroughTurn, installSessionForkTracking, resolveLegacyForkParent } from './sessionArchiveSnapshot.js'
import { readHostForkIdentity, writeHostForkIdentity } from './hostForkIdentity.js'
import { assertHelperMvuContinuable } from './helperMvu.js'
import { assertWalLineageComplete } from './sessionArchiveWal.js'
import { CharacterArchivedError, type TavernState } from './state.js'

installSessionForkTracking()

export interface FloorDeps {
  ctx: Context
  state: TavernState
}

export class FloorError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/** 与平台 session.create / session.fork 相同的 id 形态，客户端按此前缀认会话。 */
function newChildId(): string {
  return `session-${randomUUID()}`
}

/** 工作区注册表（避免把 dsh-workspace 加进运行时依赖，按结构调用）。 */
interface WorkspaceAttachable {
  readonly sessionIds: readonly string[]
  attachSession(sessionId: string): Promise<void>
  detachSession?(sessionId: string): Promise<void>
}

interface WorkspaceRegistryLike {
  list(): WorkspaceAttachable[]
}

function agentPresetsOf(ctx: Context): AgentPresetRegistry {
  const presets = ctx.get('agentPresets') as AgentPresetRegistry | undefined
  if (!presets) throw new FloorError('no-presets', '当前运行时没有 agent 预设服务，无法创建分支会话')
  return presets
}

function presentRoute(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() !== ''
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
export function forkAgentOptions(parent: Pick<Agent, 'options'> | undefined, source: Session): AgentOptions {
  const out: AgentOptions = { ...(parent?.options ?? {}) }
  delete out.provider
  delete out.model
  delete out.reasoningEffort
  const route = sessionModelRoute({ options: parent?.options ?? {}, session: source })
  if (presentRoute(route.provider) && presentRoute(route.model)) {
    out.provider = route.provider
    out.model = route.model
    if (presentRoute(route.reasoningEffort)) out.reasoningEffort = ReasoningEffortId(route.reasoningEffort)
    return out
  }
  const events = source.snapshotEvents()
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.type !== 'assistant/message') continue
    const src = (event.data as { message?: { source?: { provider?: string; model?: string } } }).message?.source
    if (!presentRoute(src?.provider) || !presentRoute(src.model)) continue
    if (src.provider === TAVERN_GREETING_SOURCE.provider && src.model === TAVERN_GREETING_SOURCE.model) continue
    out.provider = src.provider === PRESET_ADAPTER_PROVIDER ? PRESET_ADAPTER_SOURCE_PROVIDER : src.provider
    out.model = src.model
    break
  }
  return out
}

function agentOptionsForCreate(options: AgentOptions): AgentOptions | undefined {
  if (!presentRoute(options.provider) && !presentRoute(options.model) && !presentRoute(options.reasoningEffort) && options.maxTokens === undefined) return undefined
  return options
}

function liveSession(ctx: Context, sessionId: string): Session | undefined {
  return ctx.sessions.get(sessionId as Session['id'])
}

/** 楼层写入只允许 Tavern 会话，避免陈旧绑定文件改到普通 dsh 助手上。 */
function requireTavernSession(ctx: Context, session: Session): void {
  if (!isTavernRuntimeSession(ctx, session)) {
    throw new FloorError('not-tavern', '当前会话不是 Tavern 模式')
  }
}

/** 切到 boundaryInclusive（含）为止的前缀；-1 / 空日志得到空数组（重跑第一层时 turn/start 在 seq 0）。 */
export function sessionPrefixEvents(events: readonly SessionEvent[], boundaryInclusive?: number): SessionEvent[] {
  const cut = boundaryInclusive === undefined ? events.length : Math.max(0, boundaryInclusive + 1)
  return events.slice(0, cut) as SessionEvent[]
}

/**
 * 按官方 session.fork 的路径建子会话：agents.create（seed 里带完整前缀 / cwd / agentPreset）后
 * workspace.attachSession。不要用 ctx.sessions.fork——那样没有 agent、也不挂工作区。
 * setup 走 mount（与官方 fork 相同），不要 composeFrom（那是 subagent 路径）。
 * 截断可能留下已入队但未消费的旧输入；发布前持久化清空子 inbox，不能让下次 followup 重放。
 * 开场白必须预先编进 seed，禁止 create 之后再 append。
 */
async function forkChildSession(ctx: Context, source: Session, seed: readonly SessionEvent[], childId = newChildId()): Promise<{ childId: string; handle: { dispose(): Promise<void> } }> {
  const presets = agentPresetsOf(ctx)
  const parent = ctx.agents.get(source.id)
  const named = (parent ? presets.composedPreset(parent.ctx) : undefined) ?? sessionPresetId(ctx, source) ?? 'tavern'
  let resolvedId = named
  try {
    resolvedId = (await presets.resolve(named)).id
  } catch {
    resolvedId = named
  }
  // 与官方 SessionStore.fork 相同的元数据形态：meta.isSeeded + 顶层 inheritedEventCount
  // （0.1.2 起 header 不再带 seedLength，继承前缀长度是 Session 状态而不是普通 header 元数据）。
  const meta = {
    ...(source.header.cwd === undefined ? {} : { cwd: source.header.cwd }),
    parentSession: source.id,
    isSeeded: true,
    agentPreset: resolvedId,
  }
  const copied = agentOptionsForCreate(forkAgentOptions(parent, source))
  const options: CreateAgentOptions = {
    sessionId: childId as Session['id'],
    seed: [...seed],
    inheritedEventCount: SessionLogOffset(seed.length),
    meta,
    ...(copied ? { agentOptions: copied } : {}),
    setup: async (agentCtx: Context, child: Agent) => {
      // rc.2 会从 seed 的 inbox/spliced 重建队列；消费事件可能恰在被截掉的后缀。
      // clear 只向未发布的子日志追加取消记录，宿主在发布前落盘；来源会话及历史序号不变。
      // 必须早于预设挂载，以免取消预设为新分支合法添加的输入；显式重跑在 create 完成后提交。
      child.inbox.clear()
      const controller = ctx.get('sessionController') as { agents?: { selectionFor?(agent: Agent): unknown } } | undefined
      try { controller?.agents?.selectionFor?.(child) } catch { /* 单测未挂 modelSelection 投影时忽略 */ }
      if (copied?.provider && copied?.model) {
        try {
          child.model?.select?.({
            provider: copied.provider,
            model: copied.model,
            ...(presentRoute(copied.reasoningEffort) ? { reasoningEffort: copied.reasoningEffort } : {}),
          })
        } catch { /* 单测未挂 modelSelection 投影或旧宿主无 child.model 时忽略 */ }
      }
      await presets.mount(agentCtx, resolvedId)
    },
  }
  let handle: { dispose(): Promise<void> }
  try {
    handle = await ctx.agents.withoutInitiator(() => ctx.agents.create(options))
  } catch (error) {
    throw new FloorError('fork-failed', `创建分支会话失败：${error instanceof Error ? error.message : String(error)}`)
  }
  const registry = ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
  const workspace = registry?.list().find((item) => item.sessionIds.includes(source.id))
  if (workspace) {
    try {
      await workspace.attachSession(childId)
    } catch (error) {
      await handle.dispose().catch(() => {})
      throw new FloorError(
        'workspace-attach-failed',
        `分支会话已创建，但未能挂到工作区：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  // 调用方只在「分支尚未绑定完成」的清理路径上使用 handle；正常路径不 dispose，子会话保持注册运行。
  // ctx.agents.get(id) 只返回裸 Agent，没有 dispose 能力，所以失败清理必须拿到这份 handle。
  return { childId, handle }
}

/** 会话事件里 turn N 的 turn/start 的 seq；不存在返回 null。 */
function turnStartSeq(events: readonly SessionEvent[], turn: number): number | null {
  const hit = events.find((e) => e.type === 'turn/start' && (e.data as { turn: number }).turn === turn)
  return hit ? hit.seq : null
}

/** 会话事件里 turn N 的 turn/end 的 seq；不存在返回 null。 */
function turnEndSeq(events: readonly SessionEvent[], turn: number): number | null {
  const hit = events.find((e) => e.type === 'turn/end' && (e.data as { turn: number }).turn === turn)
  return hit ? hit.seq : null
}

/** assistant 消息 id → 所属 turn；不存在返回 null。 */
function turnOfAssistantMessage(events: readonly SessionEvent[], messageId: string): number | null {
  for (const e of events) {
    if (e.type !== 'assistant/message') continue
    const data = e.data as { turn: number; message?: { id?: string } }
    if (data.message?.id === messageId) return data.turn
  }
  return null
}

/**
 * 楼层定位：messageId（assistant 消息 id）优先，其次直接按 turn 号。
 * 被中断的 assistant 消息不进宿主的 assistant-actions slot（非 finalized），
 * 中断楼层的操作条由 chat.node 渲染侧按 turn 号定位补挂。
 */
export function resolveFloorTurn(events: readonly SessionEvent[], messageId?: string, turn?: number): number | null {
  if (messageId !== undefined) return turnOfAssistantMessage(events, messageId)
  if (turn === undefined || !Number.isSafeInteger(turn) || turn < 1) return null
  return events.some((e) => e.type === 'turn/start' && (e.data as { turn: number }).turn === turn) ? turn : null
}

/** 用户消息的纯文本（多段 text 拼接）。 */
function userMessageText(message: UserMessage): string {
  return message.content
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
}

/** 最大已关闭 turn 号；最后一个 turn 未关闭（进行中）返回 null 并给出 openTurn。 */
function closedTurns(events: readonly SessionEvent[]): { turns: number[]; openTurn: number | null } {
  const started = new Set<number>()
  const closed = new Set<number>()
  for (const e of events) {
    if (e.type === 'turn/start') started.add((e.data as { turn: number }).turn)
    if (e.type === 'turn/end') closed.add((e.data as { turn: number }).turn)
  }
  const open = [...started].filter((t) => !closed.has(t))
  return { turns: [...closed].sort((a, b) => a - b), openTurn: open.length > 0 ? Math.max(...open) : null }
}

/**
 * user/message 也承载工具提醒、其它插件注入和宿主空重试。消息来源可扩展，按来源正向识别
 * 玩家输入与 Tavern 续写，避免新引入的生产者或恰好带续写前缀的通知被拼成玩家台词。
 */
function isReplayableInput(message: UserMessage): boolean {
  if (isTavernNotice(message.source)) return isContinueInstruction(userMessageText(message))
  if (message.source.kind !== 'user' || !message.content.length) return false
  return !isSyntheticUserText(userMessageText(message))
}

/**
 * turn N 内的全部驱动输入（按日志顺序，已排除合成消息）。
 * 一个 turn 可能在后续步骤认领用户中途追加的输入；重生成/编辑必须全量保留，只取第一条会静默丢输入。
 */
function userMessagesOf(events: readonly SessionEvent[], turn: number): UserMessage[] {
  const out: UserMessage[] = []
  let inTurn = false
  for (const e of events) {
    if (e.type === 'turn/start') inTurn = (e.data as { turn: number }).turn === turn
    else if (e.type === 'turn/end' && (e.data as { turn: number }).turn === turn) inTurn = false
    else if (inTurn && e.type === 'user/message' && (!('surfaceOp' in e) || e.surfaceOp === undefined || e.surfaceOp === 'append') && isReplayableInput(e.data as UserMessage)) out.push(e.data as UserMessage)
  }
  return out
}

/**
 * 宿主先从 inbox 取走输入，准备请求成功后才写 user/message。准备阶段报错可能只留下认领记录。
 * 从日志起点折叠队列（入队可早于 turn/start），仅在最后一步尚未接纳消息时补用认领记录。
 * agent/pre-step 能更换消息 ID、顺序或移除输入，已接纳的步骤以实际追加的消息为准。
 */
function failedTurnInputs(events: readonly SessionEvent[], turn: number): UserMessage[] {
  const inbox: Record<'next-step' | 'next-turn', UserMessage[]> = { 'next-step': [], 'next-turn': [] }
  const inputs = new Map<string, UserMessage>()
  const pending: UserMessage[] = []
  let inTurn = false
  for (const event of events) {
    if (event.type === 'turn/start') inTurn = event.data.turn === turn
    else if (event.type === 'turn/end' && event.data.turn === turn) break
    else if (event.type === 'agent/inbox/spliced') {
      const { target, start, removedCount = 0, inserted, outcome } = event.data
      const queue = inbox[target]
      if (start < 0 || removedCount < 0 || start + removedCount > queue.length) {
        throw new FloorError('invalid-inbox', '输入队列历史不完整，请回到本轮之前手动重发')
      }
      const removed = queue.splice(start, removedCount, ...inserted)
      if (inTurn && !outcome && !inserted.length) pending.push(...removed)
    } else if (inTurn && event.type === 'user/message' && (event.surfaceOp === undefined || event.surfaceOp === 'append')) {
      pending.length = 0
      inputs.set(event.data.id, event.data)
    } else if (inTurn && (event.type === 'request/header' || event.type === 'assistant/attempt' || event.type === 'assistant/message')) {
      // 后续工具步骤可以不追加任何消息就发起请求，此时该步认领但未被接纳的输入也已失效。
      pending.length = 0
    }
  }
  for (const message of pending) inputs.set(message.id, message)
  const messages = [...inputs.values()].filter(isReplayableInput)
  if (!messages.length) throw new FloorError('no-user-message', '本轮没有可恢复的输入，请回到本轮之前手动重发')
  // followup 只能重放一条消息，不能把用户中途追加的台词拼到续写通知里。
  if (messages.length > 1 && messages.some(message => isContinueInstruction(userMessageText(message)))) {
    throw new FloorError('mixed-input', '本轮同时包含续写指令和追加输入，请回到本轮之前手动重发')
  }
  return messages
}

/**
 * 合并为单条重放消息：宿主每个 turn 只认领一条 next-turn 输入，逐条 followup 会把一轮拆成多轮。
 * 内容按原顺序拼接（保留图片等非文本块），来源沿用首条，续写轮仍被识别为插件 notice。
 */
function replayMessage(messages: readonly UserMessage[]): UserMessage {
  const [first, ...rest] = messages
  if (!first) throw new FloorError('no-user-message', '没有可重放的用户输入')
  const { tavernPromptPlan: _plan, ...cleanSource } = first.source as UserMessage['source'] & { tavernPromptPlan?: unknown }
  return createUserMessage({ content: [...first.content, ...rest.flatMap((message) => message.content)], source: cleanSource as UserMessage['source'] })
}

/** turn N 内的第一条用户消息（编辑对话框预填用）。 */
function firstUserMessageOf(events: readonly SessionEvent[], turn: number): UserMessage | null {
  const first = userMessagesOf(events, turn)[0]
  return first && !isSyntheticUserText(userMessageText(first)) ? first : null
}

/**
 * 取指定会话 turn >= fromTurn 的 WAL 楼层。
 *
 * Wal.rollbackAfter 会在内部按数组逆序回放，因此这里必须按 turn 数字升序传入；
 * 不能先 reverse，也不能使用字符串排序（t10 会排在 t2 前面）。
 */
export function floorNamesForRollback(
  floors: readonly string[],
  sessionId: string,
  fromTurn: number,
  throughTurn = Number.POSITIVE_INFINITY,
): string[] {
  const prefix = `${sessionId}#t`
  return floors
    .map((floor) => ({ floor, suffix: floor.startsWith(prefix) ? floor.slice(prefix.length) : '' }))
    .filter((item) => /^\d+$/.test(item.suffix))
    .map((item) => ({ floor: item.floor, turn: Number.parseInt(item.suffix, 10) }))
    .filter((item) => Number.isSafeInteger(item.turn) && item.turn >= fromTurn && item.turn <= throughTurn)
    .sort((a, b) => a.turn - b.turn)
    .map((item) => item.floor)
}

/**
 * 当前会话与 fork 祖先中属于本分支的 WAL 楼层，按 turn 升序交给 rollbackAfter。
 * 同 turn 时祖先在前、当前会话在后，逆放时仍是较新的分支写入先撤销。
 */
export function floorNamesForLineageRollback(
  floors: readonly string[],
  binding: Pick<SessionBinding, 'walLineage'>,
  sessionId: string,
  fromTurn: number,
): string[] {
  const lineage = (binding.walLineage ?? []).filter(
    (entry): entry is WalLineageEntry =>
      typeof entry.sessionId === 'string' && Number.isSafeInteger(entry.throughTurn) && entry.throughTurn >= 0,
  )
  const owners = [...lineage, { sessionId, throughTurn: Number.POSITIVE_INFINITY }]
  const selected = owners.flatMap((owner, ownerIndex) =>
    floorNamesForRollback(floors, owner.sessionId, fromTurn, owner.throughTurn).map((floor) => {
      const turn = Number.parseInt(floor.slice(`${owner.sessionId}#t`.length), 10)
      return { floor, turn, ownerIndex }
    }),
  )
  return [...new Map(selected.map((item) => [item.floor, item])).values()]
    .sort((a, b) => a.turn - b.turn || a.ownerIndex - b.ownerIndex)
    .map((item) => item.floor)
}

/** 回退边界属于哪个会话；walLineage 按根祖先 → 直接父会话排列。 */
export function timerOwnerAtTurn(
  binding: Pick<SessionBinding, 'walLineage'>,
  currentSessionId: string,
  boundaryTurn: number,
): string {
  for (const entry of binding.walLineage ?? []) {
    if (Number.isSafeInteger(entry.throughTurn) && boundaryTurn <= entry.throughTurn) return entry.sessionId
  }
  return currentSessionId
}

/**
 * 子会话的 WAL 世系：在祖先条目后追加源会话边界。
 * 保留的祖先条目必须 clamp 到新 seed 实际继承的边界——回退 fork 只继承 throughTurn
 * 之前的楼层，不 clamp 会让 timerOwnerAtTurn 用陈旧边界命中未继承的祖先定时器。
 * throughTurn === null（空 seed，未继承任何楼层）时祖先内容同样未继承，整条世系丢弃。
 */
export function childWalLineage(
  binding: Pick<SessionBinding, 'walLineage'>,
  sourceId: string,
  throughTurn: number | null,
): WalLineageEntry[] {
  if (throughTurn === null) return []
  return [
    ...(binding.walLineage ?? [])
      .filter((entry) => entry.sessionId !== sourceId)
      .map((entry) => ({ ...entry, throughTurn: Math.min(entry.throughTurn, throughTurn) })),
    { sessionId: sourceId, throughTurn },
  ]
}

/** 复用归档与分支共享的继承边界计算（含 Turn 0 开场白）。 */
export { inheritedThroughTurn }

/**
 * 兼容上一版本已经存在的分支绑定：从当前 live session 的继承前缀长度（inheritedEventCount）
 * 补回祖先边界。新 fork 会直接持久化 walLineage；旧绑定缺字段时可用插件来源记录，
 * 更早祖先仍需在线逐级读取，无法确认的活动 WAL 在发布前拒绝。
 */
async function inferLiveWalLineage(ctx: Context, state: TavernState, source: Session, binding: SessionBinding): Promise<SessionBinding> {
  if (binding.walLineage !== undefined) return binding
  const reverse: WalLineageEntry[] = []
  const seen = new Set<string>()
  let child = source
  let maxTurn = Number.POSITIVE_INFINITY
  while (true) {
    const parentId = await resolveLegacyForkParent(state.paths, child)
    if (!parentId) break
    if (seen.has(parentId) || parentId === source.id) throw new Error('会话祖先关系循环，无法恢复 WAL 继承关系')
    seen.add(parentId)
    const seedLength = Number.isSafeInteger(child.inheritedEventCount) ? child.inheritedEventCount : 0
    const throughTurn = inheritedThroughTurn(child.snapshotEvents().slice(0, seedLength))
    if (throughTurn === null) break
    maxTurn = Math.min(maxTurn, throughTurn)
    reverse.push({ sessionId: parentId, throughTurn: maxTurn })
    const parent = ctx.sessions.get(parentId)
    if (!parent) break
    child = parent
  }
  if (reverse.length === 0) return binding
  return { ...binding, walLineage: reverse.reverse() }
}

/** 分支操作结果：子会话 id + 建议标题（客户端经 sessions.rename 落到会话列表）。 */
export interface ForkResult {
  childSessionId: string
  /** 分支会话的可读标题，如「角色名 · 从第 3 层重生成」。 */
  title: string
}

/** 分支标题的角色名部分：优先工作区卡名（展示名永远用 card.name），退回绑定快照。 */
async function branchTitle(state: TavernState, binding: SessionBinding, action: string): Promise<string> {
  const ws = await state.loadCharacter(binding.cardId)
  const name = ws?.card.name ?? binding.cardName ?? '角色'
  return `${name} · ${action}`
}

/**
 * 在子剧情草稿内撤销未继承楼层并接上定时器与索引。插件自己的分支与宿主原生分支共用，
 * 保证两条路径对「哪些派生事实属于子会话」的判断一致。
 */
async function prepareBranchStory(
  fs: import('../state/workspaceFs.js').WorkspaceFs,
  binding: SessionBinding,
  sourceId: string,
  childId: string,
  seed: readonly SessionEvent[],
  rollbackFromTurn: number | undefined,
): Promise<number | null> {
  const wal = new Wal(join(fs.root, 'state', 'wal'))
  const floors = (await wal.listFloors()).filter((item) => !item.rolledBack).map((item) => item.floor)
  assertWalLineageComplete(floors, binding, sourceId)
  if (rollbackFromTurn !== undefined) {
    if(!floors.length) {
      // 旧版本尚无独立楼层清单；完成回执仍能证明被截断的楼层写过剧情状态。
      const generation=await loadTemplateGenerationIdentity(fs)
      const owners=new Set([sourceId,...(binding.walLineage??[]).map(owner=>owner.sessionId)])
      if(generation && owners.has(generation.sessionId) && generation.turn>=rollbackFromTurn) throw new Error('WAL 楼层缺失，无法撤销被截断楼层的剧情状态；请恢复完整日志')
    }
    await wal.rollbackAfter(floorNamesForLineageRollback(floors, binding, sourceId, rollbackFromTurn), fs.root)
  }
  // 回滚截断楼层后，所有保留的活动 WAL 楼层必须已经提交，且不能残留未收口的 prepared 模板生成计划；
  // 否则子会话发布后会继承属于父会话的损坏状态，且无法经子会话自身 onTurnStart 恢复。
  const remainingInfo = (await wal.listFloors()).filter((item) => !item.rolledBack)
  const uncommittedFloor = remainingInfo.find((item) => !item.committed)
  if (uncommittedFloor) {
    throw new FloorError('turn-open', `来源剧情保留楼层 ${uncommittedFloor.floor} 尚未提交，请等待结束或先恢复/回退后再分支`)
  }
  const remainingGeneration = await loadTemplateGenerationIdentity(fs)
  if (remainingGeneration?.status === 'prepared') {
    throw new FloorError('turn-open', '来源剧情存在未收口的模板生成楼层，请先恢复或回退后再分支')
  }
  await wal.prune({ keepRolledBackDays: 7 })
  const boundaryTurn = rollbackFromTurn !== undefined ? rollbackFromTurn - 1 : inheritedThroughTurn(seed) ?? 0
  const owner = timerOwnerAtTurn(binding, sourceId, boundaryTurn)
  await copyTemplateTimers(fs, owner, childId)
  if (rollbackFromTurn !== undefined) {
    // 截断回滚但保留更高层 seed（如改写历史消息）时，同步祖先的旧路径定时器快照，避免孙分支按 throughTurn 复活已撤销的计时状态。
    const truncatedOwners = new Set<string>([sourceId])
    for (const entry of binding.walLineage ?? []) {
      if (entry.throughTurn === null || entry.throughTurn >= rollbackFromTurn) truncatedOwners.add(entry.sessionId)
    }
    for (const ancestorId of truncatedOwners) {
      if (ancestorId !== owner && ancestorId !== childId) await copyTemplateTimers(fs, owner, ancestorId)
    }
  }
  await rebuildIndex(fs, estimateTokens)
  const remainingFloors = remainingInfo.map((item) => item.floor)
  let retainedMaxTurn: number | null = null
  for (const floor of remainingFloors) {
    const match = /^(.+)#t([0-9]+)$/.exec(floor)
    const turn = match ? Number(match[2]) : NaN
    if (Number.isSafeInteger(turn) && turn >= 0) retainedMaxTurn = Math.max(retainedMaxTurn ?? turn, turn)
  }
  return retainedMaxTurn
}

/** 插件分支在 create 之后才落绑定；宿主 session/created 期间据此把它们与原生分支区分开。 */
const pluginForkIds = new Set<string>()

export function isPluginForkSession(sessionId: string): boolean {
  return pluginForkIds.has(sessionId)
}

async function forkAt(
  ctx: Context,
  state: TavernState,
  source: Session,
  binding: SessionBinding,
  boundary: number,
  options?: { prepareEdits?:(fs:import('../state/workspaceFs.js').WorkspaceFs,childId:string)=>Promise<void>; greetingIndex?: number; seedOverride?: readonly SessionEvent[]; forkTurn?: number; rollbackFromTurn?: number; verifySource?:()=>Promise<void>; beforePublish?:()=>void },
): Promise<string> {
  if (await state.isCharacterArchived(binding.cardId)) {
    throw new CharacterArchivedError()
  }
  const seed = options?.seedOverride ?? sessionPrefixEvents(source.snapshotEvents(), boundary)
  const childId = newChildId()
  // 先在独立草稿恢复剧情；失败不会创建会话，也不会改动来源分支。
  let retainedMaxTurn: number | null = null
  const storyId = await state.forkStory(binding, childId, async (fs) => {
    retainedMaxTurn = await prepareBranchStory(fs, binding, source.id, childId, seed, options?.rollbackFromTurn)
    await options?.prepareEdits?.(fs,childId)
    await options?.verifySource?.()
  },options?.beforePublish)
  const seedTurn = options?.rollbackFromTurn === 0 ? null : inheritedThroughTurn(seed)
  const throughTurn = retainedMaxTurn !== null
    ? Math.max(seedTurn ?? retainedMaxTurn, retainedMaxTurn)
    : seedTurn
  const walLineage = childWalLineage(binding, source.id, throughTurn)
  let created: { dispose(): Promise<void> } | undefined
  pluginForkIds.add(childId)
  try {
    created = (await forkChildSession(ctx, source, seed, childId)).handle
    await options?.verifySource?.()
    if (typeof state.loadBindingUnwaited === 'function') {
      const currentSourceBinding = await state.loadBindingUnwaited(source.id, true, 'preserve')
      if (!currentSourceBinding || currentSourceBinding.cardId !== binding.cardId
        || (binding.storyId !== undefined && currentSourceBinding.storyId !== binding.storyId)) {
        throw new FloorError('binding-changed', '准备分支期间原会话剧情绑定已改变，请刷新后重试')
      }
    }
    await state.saveBinding({
      ...binding,
      sessionId: childId,
      storyId,
      walLineage,
      ...(options?.greetingIndex !== undefined ? { greetingIndex: options.greetingIndex } : {}),
    })
  } catch (error) {
    const workspace = (ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined)
      ?.list()
      .find((item) => item.sessionIds.includes(childId))
    await workspace?.detachSession?.(childId).catch(() => {})
    // 子会话已创建但绑定未落盘：用 create 返回的 handle 停止并移除它，否则会留下一个没有 Tavern 绑定、
    // 插件无法操作的孤儿会话。
    await created?.dispose().catch(() => {})
    await state.discardUnboundStory(binding.cardId, storyId, childId)
    if (error instanceof CharacterArchivedError || error instanceof FloorError) throw error
    throw new FloorError('fork-failed', `准备分支失败：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    pluginForkIds.delete(childId)
  }
  // 兄弟索引（‹ n/m › 导航元数据，state/siblings.ts，不记 WAL）：登记失败不拖垮分支本身。
  if (options?.forkTurn !== undefined) {
    try {
      await appendSiblingFork(state.paths.root, {
        parentSessionId: source.id,
        turn: options.forkTurn,
        childSessionId: childId,
        createdAt: new Date().toISOString(),
      })
    } catch (error) {
      ctx.logger.warn(`dsh-tavern: 记录分支兄弟索引失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return childId
}

/** 前缀停在某轮中途时，来源在边界后是否还有该轮的模型或工具事件（未收口按有处理）。 */
function turnContinuesAfter(later: readonly SessionEvent[] | undefined, turn: number): boolean {
  if (later === undefined) return true
  for (const event of later) {
    if (event.type === 'turn/end' && (event.data as { turn: number }).turn === turn) return false
    if (event.type === 'assistant/message' || event.type.startsWith('tool/')) return true
  }
  return true
}

/** 接管失败的重试沿首次来源与继承边界，不从子会话后来追加的失败轮或父会话新绑定重新推断。 */
interface LiveHostForkAdoptionPlan extends HostForkAdoptionPlan {
  prefix: readonly SessionEvent[]
  unverifiedResume?: boolean
}
const MAX_HOST_FORK_ADOPTION_PLANS = 128
const hostForkAdoptionPlans = new WeakMap<TavernState, Map<string, LiveHostForkAdoptionPlan>>()

function rememberHostForkAdoptionPlan(
  plans: Map<string, LiveHostForkAdoptionPlan>,
  sessionId: string,
  plan: LiveHostForkAdoptionPlan,
): void {
  plans.delete(sessionId)
  plans.set(sessionId, plan)
  while (plans.size > MAX_HOST_FORK_ADOPTION_PLANS) {
    const oldest = plans.keys().next().value
    if (oldest === undefined) break
    plans.delete(oldest)
  }
}

/** 合法解除已先持久化 skipped；只失效内存来源计划，保留旧失败屏障下一次读取确认磁盘意图。 */
export function discardHostForkAdoptionPlan(state: TavernState, sessionId: string): void {
  hostForkAdoptionPlans.get(state)?.delete(sessionId)
}

/**
 * 宿主原生「在新对话中分支」经 agents.create 或 createFromData 复制前缀，但不知道 Tavern 剧情：子会话没有绑定，
 * 渲染退回原生、之后的记忆也无处写。来源已绑定而子会话未绑定时，按插件分支同一套草稿流程准备
 * 子剧情后再绑定。前缀停在某轮中途且该轮之后仍有模型或工具事件时，该轮写入可能不属于子会话，
 * 保守地一并撤销。插件自身分支、子代理与已绑定会话跳过；准备失败时不发布子剧情。
 */
export async function adoptHostFork({ ctx, state }: FloorDeps, child: Session): Promise<boolean> {
  const rawParentId = child.header.parentSession ?? forkedSessionParents.get(child.id)
  const depth = (child.header as { delegationDepth?: number }).delegationDepth ?? 0
  if (child.header.isSeeded !== true || depth > 0 || pluginForkIds.has(child.id)) return false
  // 已发布的独立子剧情不依赖旧来源；残留接管记录的清理不能要求原剧情仍可读。
  const childRead = await withWorkspaceLock(state.paths.sessions, async () => {
    const read = await state.loadBindingUnwaited(child.id, true, 'preserve').then(binding => ({ binding }), (error: unknown) => ({ error }))
    if ('binding' in read && read.binding) {
      await deleteHostForkAdoption(state.paths, child.id).catch(error => ctx.logger.warn(`dsh-tavern: 已绑定分支接管记录待清理：${String(error)}`))
      discardHostForkAdoptionPlan(state, child.id)
    }
    return read
  })
  if ('binding' in childRead && childRead.binding) return false
  const events = child.snapshotEvents(), inherited = child.inheritedEventCount
  if (!Number.isSafeInteger(inherited) || inherited < 0 || inherited > events.length) {
    throw new FloorError('fork-source-unavailable', '无法确认原生分支的继承历史，请从来源会话重新创建分支')
  }
  const prefix = structuredClone(events.slice(0, inherited))
  const forkIdentity = await readHostForkIdentity(state.paths, child)
  if (forkIdentity?.skipped) {
    if ('error' in childRead) throw childRead.error
    return false
  }
  const identityParent = forkIdentity?.parentId
  if (identityParent && rawParentId && identityParent !== rawParentId) {
    throw new FloorError('fork-source-changed', '原生分支来源身份不一致，请从来源会话重新创建分支')
  }
  const parentId = rawParentId ? SessionId(rawParentId) : identityParent ?? undefined
  if (!parentId) {
    // 相同的历史前缀可能同时属于多个兄弟剧情，甚至真正的来源已不在内存；不能据此猜测绑定。
    if ('error' in childRead) throw childRead.error
    if (child.inheritedEventCount !== 0) throw new FloorError('fork-source-unavailable', '无法确认原生分支的来源会话，请从来源会话重新创建分支')
    return false
  }
  if (!identityParent) await writeHostForkIdentity(state.paths, child.id, parentId, prefix)
  let plans = hostForkAdoptionPlans.get(state)
  if (!plans) { plans = new Map(); hostForkAdoptionPlans.set(state, plans) }
  let plan = plans.get(child.id)
  if (!plan) {
    const stored = await readHostForkAdoption(state.paths, child, prefix, parentId)
    plan = { ...(stored ?? { version: 1, status: 'unverified', sessionId: child.id, parentId, inheritedCount: inherited, seedHash: hostForkSeedHash(prefix) }),
      prefix, ...(!stored && child.firstLifecycleSeq > inherited ? { unverifiedResume: true } : {}) }
    rememberHostForkAdoptionPlan(plans, child.id, plan)
  } else if (plan.parentId !== parentId || plan.inheritedCount !== child.inheritedEventCount
    || plan.seedHash !== hostForkSeedHash(child.snapshotEvents().slice(0, plan.inheritedCount))) {
    throw new FloorError('fork-source-changed', '原生分支身份或继承历史已变化，请重新创建分支')
  } else {
    rememberHostForkAdoptionPlan(plans, child.id, plan)
  }
  if (!plan) return false
  if ('error' in childRead) {
    if (plan.sourceCheckpoint === undefined && !plan.binding) {
      plan.sourceUncertain = true
      await writeHostForkAdoption(state.paths, plan)
    }
    throw childRead.error
  }
  const pending: LiveHostForkAdoptionPlan = plan
  // skip 是经首次严格读取确认的合法未绑定，不再沿后来改变的父绑定推断来源。
  if (pending.status === 'skipped') {
    await writeHostForkAdoption(state.paths, pending)
    plans.delete(child.id)
    return false
  }
  if (pending.unverifiedResume) {
    pending.sourceUncertain = true
    await writeHostForkAdoption(state.paths, pending)
    throw new FloorError('fork-source-unavailable', '无法确认恢复分支的原来源，没有原接管记录；请重新创建分支')
  }
  try { await writeHostForkAdoption(state.paths, pending) }
  catch (error) {
    if (pending.sourceCheckpoint === undefined && !pending.binding) pending.sourceUncertain = true
    throw error
  }
  if (!pending.binding) await state.waitForBindingAdoption(pending.parentId)
  if (!pending.binding) await withWorkspaceLock(state.paths.sessions, async () => {
    if (pending.sourceUncertain) throw new FloorError('fork-source-unavailable', '未能确认原分支的来源绑定，请从来源会话重新创建分支')
    // 文件 ID 与纳秒时间在同一绑定锁内检查；宿主 Session.seq 不包含换卡，不能据它推断绑定未变。
    const file = sessionFile(state.paths, pending.parentId)
    const fs = new WorkspaceFs(state.paths.sessions, null)
    const readCheckpoint = async (): Promise<string | null> => {
      await fs.assertSafePath(basename(file))
      const info = await lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (info && !info.isFile()) throw new FloorError('fork-source-unavailable', '来源绑定文件类型不确定，请从来源会话重新创建分支')
      return info ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : null
    }
    let checkpoint: string | null
    try { checkpoint = await readCheckpoint()
    } catch (error) {
      if (pending.sourceCheckpoint === undefined) pending.sourceUncertain = true
      throw error
    }
    if (pending.sourceCheckpoint !== undefined && pending.sourceCheckpoint !== checkpoint) {
      throw new FloorError('fork-source-changed', '来源会话绑定已变化，不能把原角色历史移到新剧情；请重新创建分支')
    }
    pending.sourceCheckpoint = checkpoint
    await writeHostForkAdoption(state.paths, pending)
    const loaded = await state.loadStoryBinding(pending.parentId, { strictRead: true, waitForAdoption: false })
    const afterCheckpoint = await readCheckpoint()
    if (afterCheckpoint !== checkpoint) {
      pending.sourceCheckpoint = afterCheckpoint
      await writeHostForkAdoption(state.paths, pending)
    }
    if (!loaded) {
      if (await fs.exists(basename(file))) throw new FloorError('fork-source-unavailable', '来源会话绑定损坏，请修复后重新读取分支')
      return
    }
    const parent = ctx.sessions.get(pending.parentId)
    const binding = parent ? await inferLiveWalLineage(ctx, state, parent, loaded) : loaded
    const inherited = Number.isSafeInteger(child.inheritedEventCount) ? child.inheritedEventCount : 0
    const throughTurn = inheritedThroughTurn(pending.prefix)
    let rollbackFromTurn = (throughTurn ?? 0) + 1
    if (throughTurn !== null && throughTurn >= 1
      && !pending.prefix.some(event => event.type === 'turn/end' && event.data.turn === throughTurn)
      && turnContinuesAfter(parent?.snapshotEvents().slice(inherited), throughTurn)) rollbackFromTurn = throughTurn
    pending.binding = structuredClone(binding)
    pending.rollbackFromTurn = rollbackFromTurn
  })
  if (!pending.binding) {
    pending.status = 'skipped'
    await writeHostForkAdoption(state.paths, pending)
    plans.delete(child.id)
    return false
  }
  await writeHostForkAdoption(state.paths, pending)
  const binding = pending.binding, rollbackFromTurn = pending.rollbackFromTurn!
  // 父会话可能刚写入 turn/end 而异步 onTurnEnd 尚未提交 WAL 或关闭模板 generation；
  // 快照父剧情前先等待非后台楼层提交落定，避免把未收口楼层复制给子会话。
  await state.waitForSessionCommits(pending.parentId)
  await assertHostForkSource(state.paths, binding)
  if (await state.isCharacterArchived(binding.cardId)) {
    throw new CharacterArchivedError()
  }
  let retainedMaxTurn: number | null = null
  const storyId = await state.forkStory(binding, child.id, async (fs) => {
    retainedMaxTurn = await prepareBranchStory(fs, binding, pending.parentId, child.id, pending.prefix, rollbackFromTurn)
  })
  // 快照已释放来源剧情锁；只把子绑定发布和记录清理收在 sessions 锁内，避免迟到清理删除解除凭据。
  return withWorkspaceLock(state.paths.sessions, async () => {
  try {
    // 准备期间若已有其它路径为子会话落了绑定，以它为准，丢弃本次草稿。
    if (await state.loadBindingUnwaited(child.id, true, 'preserve')) {
      await state.discardUnboundStory(binding.cardId, storyId, child.id)
      await deleteHostForkAdoption(state.paths, child.id)
      plans.delete(child.id)
      return false
    }
    const prefixTurn = inheritedThroughTurn(pending.prefix)
    const baseThroughTurn = rollbackFromTurn > 1
      ? rollbackFromTurn - 1
      : (rollbackFromTurn === 1 && prefixTurn === 0 ? 0 : null)
    const childThroughTurn = retainedMaxTurn !== null
      ? Math.max(baseThroughTurn ?? retainedMaxTurn, retainedMaxTurn)
      : baseThroughTurn
    await state.saveBinding({
      ...binding,
      sessionId: child.id,
      storyId,
      walLineage: childWalLineage(binding, pending.parentId, childThroughTurn),
    })
  } catch (error) {
    await state.discardUnboundStory(binding.cardId, storyId, child.id)
    throw error
  }
  await deleteHostForkAdoption(state.paths, child.id)
  plans.delete(child.id)
  return true
  })
}

/** 子会话若已由 forkChildSession 创建则直接 followup；否则 resume。不要 dispose 刚 create 的 agent。 */
async function resumeAndDrive(ctx: Context, childId: string, message: UserMessage): Promise<Agent> {
  const live = ctx.agents.get(childId as Session['id'])
  if (live) {
    live.followup(message)
    return live
  }
  const handle = await ctx.agents.resume({ resumeSessionId: childId as Session['id'] })
  handle.agent.followup(message)
  void handle.agent
    .whenIdle()
    .catch(() => {})
    .finally(() => void handle.dispose().catch(() => {}))
  return handle.agent
}

/** 重新生成：回滚目标楼层并重跑。messageId（assistant 消息 id）或 floorTurn 指定楼层，都缺省取最后一个已关闭 turn。进行中的 turn 拒绝。 */
export async function regenerate(deps: FloorDeps, sessionId: string, messageId?: string, floorTurn?: number): Promise<ForkResult> {
  return branchBeforeTurn(deps, sessionId, messageId, floorTurn)
}

/** 失败轮可能只有 assistant/attempt。用真实结束帧定位，拒绝把正常回复或过期按钮当作失败轮。 */
export async function recoverFailedTurn(deps: FloorDeps, request: TavernMethodRequests['recoverFailedTurn']): Promise<ForkResult> {
  return branchBeforeTurn(deps, request.sessionId, undefined, request.turn, request)
}

async function branchBeforeTurn({ ctx, state }: FloorDeps, sessionId: string, messageId?: string, floorTurn?: number,
  recovery?: TavernMethodRequests['recoverFailedTurn']): Promise<ForkResult> {
  const source = liveSession(ctx, sessionId)
  if (!source) throw new FloorError('session-not-live', `会话 ${sessionId} 不在线（仅支持当前打开的会话）`)
  requireTavernSession(ctx, source)
  const events = source.snapshotEvents()
  const { turns, openTurn } = closedTurns(events)
  if (openTurn !== null) throw new FloorError('turn-open', `turn ${openTurn} 仍在进行中，请等待完成后再重新生成`)
  let target: number
  if (messageId !== undefined || floorTurn !== undefined) {
    const turn = resolveFloorTurn(events, messageId, floorTurn)
    if (turn === null) throw new FloorError('no-message', '这条消息不在当前会话中（可能已过期）')
    if (!turns.includes(turn)) throw new FloorError('turn-open', `turn ${turn} 尚未完结，不能重新生成`)
    target = turn
  } else {
    const last = turns.at(-1)
    if (last === undefined) throw new FloorError('no-turns', '会话还没有可重新生成的楼层')
    target = last
  }
  if (recovery) {
    const end = events.find(e => e.seq === recovery.endSeq)
    if (end?.type !== 'turn/end' || end.data.turn !== target || end.data.reason.kind !== 'error') {
      throw new FloorError('history-changed', '该楼层的失败记录已变化，请刷新后重试')
    }
  }
  const seq = turnStartSeq(events, target)
  // seq 0 合法：turn/start 是日志第一条时，前缀为空（sessionPrefixEvents(..., -1) → []），即重跑第一层。
  if (seq === null) throw new FloorError('bad-boundary', `turn ${target} 的边界不可回退`)
  // 宿主一步可认领一批输入；该 turn 的每条用户消息都要按原顺序重放，只取第一条会静默丢输入。
  const userMessages = !recovery ? userMessagesOf(events, target)
    : recovery.action === 'retry' ? failedTurnInputs(events, target) : null
  if (userMessages?.length === 0) throw new FloorError('no-user-message', `turn ${target} 内找不到用户消息`)

  const revision = source.seq
  const assertSource = (): void => {
    if (liveSession(ctx, sessionId) !== source || source.seq !== revision) throw new FloorError('history-changed', '对话已改变，请刷新后再重新生成')
    if (closedTurns(source.snapshotEvents()).openTurn !== null || state.openFloors?.has(sessionId)) throw new FloorError('turn-open', '生成仍在进行中，请等待完成后再重新生成')
  }
  const loadedBinding = await state.loadStoryBinding(sessionId)
  const binding = loadedBinding ? await inferLiveWalLineage(ctx, state, source, loadedBinding) : null
  if (!binding) throw new FloorError('no-binding', '当前会话未绑定 Tavern 角色卡')
  assertSource()
  // 草稿先回滚失败轮及后续楼层，再发布子剧情。原会话的日志和 WAL 始终不变。
  const childId = await forkAt(ctx, state, source, binding, seq - 1, { forkTurn: target, rollbackFromTurn: target, verifySource: async () => assertSource(), beforePublish: assertSource })
  if (!userMessages) return { childSessionId: childId, title: await branchTitle(state, binding, `回到第 ${target} 层之前`) }
  // 保留原消息来源：重生成一个续写轮时驱动消息仍是插件 notice，宿主不会把续写指令当用户台词渲染，
  // 自动 MVU 的续写核对（按 source 识别）也仍能把新片段接回被截断的上一条回复。
  await resumeAndDrive(ctx, childId, replayMessage(userMessages))
  return { childSessionId: childId, title: await branchTitle(state, binding, `从第 ${target} 层重生成`) }
}

/** 回退到指定楼层：保留该楼层（含）之前的全部内容，丢弃其后的楼层；不自动续跑。messageId 与 floorTurn 至少给其一。 */
export async function rollbackToFloor({ ctx, state }: FloorDeps, sessionId: string, messageId?: string, floorTurn?: number): Promise<ForkResult> {
  const source = liveSession(ctx, sessionId)
  if (!source) throw new FloorError('session-not-live', `会话 ${sessionId} 不在线`)
  requireTavernSession(ctx, source)
  const events = source.snapshotEvents()
  const { openTurn } = closedTurns(events)
  if (openTurn !== null) throw new FloorError('turn-open', `turn ${openTurn} 仍在进行中`)
  const turn = resolveFloorTurn(events, messageId, floorTurn)
  if (turn === null) throw new FloorError('no-message', '这条消息不在当前会话中（可能已过期）')
  const endSeq = turnEndSeq(events, turn)
    ?? (turn === 0 && messageId !== undefined
      ? events.find((e) => e.type === 'assistant/message' && (e.data as { message?: { id?: string } }).message?.id === messageId)?.seq ?? null
      : null)
  if (endSeq === null) throw new FloorError('turn-open', `turn ${turn} 尚未完结，不能作为回退边界`)

  const revision = source.seq
  const assertSource = (): void => {
    if (liveSession(ctx, sessionId) !== source || source.seq !== revision) throw new FloorError('history-changed', '对话已改变，请刷新后再回退')
    if (closedTurns(source.snapshotEvents()).openTurn !== null || state.openFloors?.has(sessionId)) throw new FloorError('turn-open', '生成仍在进行中')
  }
  const loadedBinding = await state.loadStoryBinding(sessionId)
  const binding = loadedBinding ? await inferLiveWalLineage(ctx, state, source, loadedBinding) : null
  if (!binding) throw new FloorError('no-binding', '当前会话未绑定 Tavern 角色卡')
  assertSource()
  const childId = await forkAt(ctx, state, source, binding, endSeq, { forkTurn: turn, rollbackFromTurn: turn + 1, verifySource: async () => assertSource(), beforePublish: assertSource })
  return { childSessionId: childId, title: await branchTitle(state, binding, `回退到第 ${turn} 层`) }
}

/** 读取指定楼层的首条用户消息（编辑对话框预填用）。 */
export async function getFloorUserMessage({ ctx }: FloorDeps, sessionId: string, messageId: string): Promise<{ turn: number; text: string }> {
  const source = liveSession(ctx, sessionId)
  if (!source) throw new FloorError('session-not-live', `会话 ${sessionId} 不在线`)
  requireTavernSession(ctx, source)
  const events = source.snapshotEvents()
  const turn = turnOfAssistantMessage(events, messageId)
  if (turn === null) throw new FloorError('no-message', '这条消息不在当前会话中（可能已过期）')
  const userMessage = firstUserMessageOf(events, turn)
  if (!userMessage) throw new FloorError('no-user-message', `turn ${turn} 内没有用户消息`)
  return { turn, text: userMessageText(userMessage) }
}

/** 编辑指定楼层的用户消息：回退到该楼层前并以新文本重跑。 */
export async function editUserMessage(
  deps: FloorDeps,
  sessionId: string,
  messageId: string,
  newText: string,
): Promise<ForkResult> {
  const { ctx, state } = deps
  const source = liveSession(ctx, sessionId)
  if (!source) throw new FloorError('session-not-live', `会话 ${sessionId} 不在线`)
  requireTavernSession(ctx, source)
  const events = source.snapshotEvents()
  const { openTurn } = closedTurns(events)
  if (openTurn !== null) throw new FloorError('turn-open', `turn ${openTurn} 仍在进行中`)
  const turn = turnOfAssistantMessage(events, messageId)
  if (turn === null) throw new FloorError('no-message', '这条消息不在当前会话中（可能已过期）')
  const seq = turnStartSeq(events, turn)
  if (seq === null) throw new FloorError('no-turn', `会话中没有 turn ${turn}`)
  const userMessages = userMessagesOf(events, turn)
  if (userMessages.length === 0 || isSyntheticUserText(userMessageText(userMessages[0]!))) {
    throw new FloorError('no-user-message', `turn ${turn} 内没有用户消息可编辑`)
  }

  if (!newText.trim()) throw new FloorError('empty-text', '编辑后的正文不能为空')
  if (isSyntheticUserText(newText)) throw new FloorError('invalid-text', '用户正文不能改为宿主保留的合成指令')


  const revision = source.seq
  const assertSource = (): void => {
    if (liveSession(ctx, sessionId) !== source || source.seq !== revision) throw new FloorError('history-changed', '对话已改变，请刷新后再编辑')
    if (closedTurns(source.snapshotEvents()).openTurn !== null || state.openFloors?.has(sessionId)) throw new FloorError('turn-open', '生成仍在进行中')
  }
  const loadedBinding = await state.loadStoryBinding(sessionId)
  const binding = loadedBinding ? await inferLiveWalLineage(ctx, state, source, loadedBinding) : null
  if (!binding) throw new FloorError('no-binding', '当前会话未绑定 Tavern 角色卡')
  assertSource()
  const childId = await forkAt(ctx, state, source, binding, seq - 1, { forkTurn: turn, rollbackFromTurn: turn, verifySource: async () => assertSource(), beforePublish: assertSource })
  // 编辑框预填的是首条驱动输入：它换成新文本，同 turn 后续追加的用户输入按原顺序并入同一条消息。
  const edited = replayMessage([
    createUserMessage({ content: [{ type: 'text', text: newText }, ...userMessages[0]!.content.filter((part) => part.type !== 'text')], source: { kind: 'user' } }),
    ...userMessages.slice(1),
  ])
  await resumeAndDrive(ctx, childId, edited)
  return { childSessionId: childId, title: await branchTitle(state, binding, `编辑第 ${turn} 层`) }
}

/**
 * 把 seed 里指定 assistant 消息的正文替换为编辑后文本（新消息 id，保留原模型 source）。
 * 保留非正文块与工具配对，共用批量编辑的旧压缩/流清理与真实宿主 seed 校验；找不到返回 null。
 */
export function withEditedAssistantMessage(
  events: readonly SessionEvent[],
  messageId: string,
  newText: string,
): SessionEvent[] | null {
  const index = events.findIndex(
    (e) => e.type === 'assistant/message' && (e.data as { message?: { id?: string } }).message?.id === messageId,
  )
  if (index === -1) return null
  const event = events[index]!
  return editedHistorySeed(events, new Map([[event.seq, newText]]))
}

/**
 * 依据 `prompts.greetingHtmlMode` 生成写入宿主日志的开场白消息，以及可选的展示原稿快照。
 * 仅在确实剥离了 HTML/样式/脚本且原稿在 4 MiB 上限内时分离落盘；未开启或无需剥离时保持单份原文。
 */
export function prepareGreetingPayload(
  state: TavernState,
  displayText: string,
  warn: (message: string) => void,
): { message: AssistantMessage; hostText: string; displayRecord: GreetingDisplayRecord | null } {
  const mode = state.config.prompts.greetingHtmlMode
  const sanitized = sanitizeGreetingForPrompt(displayText, mode)
  if (!sanitized.stripped || sanitized.mode === 'off') {
    return { message: greetingMessage(displayText), hostText: displayText, displayRecord: null }
  }
  const message = greetingMessage(sanitized.promptText)
  const record: GreetingDisplayRecord = {
    version: 1,
    messageId: String(message.id),
    promptHash: greetingPromptHash(sanitized.promptText),
    displayText,
    mode: sanitized.mode,
    rawChars: sanitized.rawChars,
    promptChars: sanitized.promptChars,
    rawTokensEst: sanitized.rawTokensEst,
    promptTokensEst: sanitized.promptTokensEst,
    placeholderFallback: sanitized.placeholderFallback,
  }
  if (Buffer.byteLength(JSON.stringify(record)) > MAX_GREETING_DISPLAY_BYTES) {
    warn('dsh-tavern: 开场白原文超过展示原稿上限（4 MiB），退回完整正文写入宿主历史')
    return { message: greetingMessage(displayText), hostText: displayText, displayRecord: null }
  }
  return { message, hostText: sanitized.promptText, displayRecord: record }
}

/** 读取指定楼层 assistant 消息的正文（编辑对话框预填用）。 */
export async function getFloorAssistantMessage(
  { ctx, state }: FloorDeps,
  sessionId: string,
  messageId: string,
): Promise<{ turn: number; text: string }> {
  const source = liveSession(ctx, sessionId)
  if (!source) throw new FloorError('session-not-live', `会话 ${sessionId} 不在线`)
  requireTavernSession(ctx, source)
  const events = source.snapshotEvents()
  const turn = turnOfAssistantMessage(events, messageId)
  if (turn === null) throw new FloorError('no-message', '这条消息不在当前会话中（可能已过期）')
  const hit = events.find(
    (e) => e.type === 'assistant/message' && (e.data as { message?: { id?: string } }).message?.id === messageId,
  )
  const message = (hit?.data as { message?: AssistantMessage } | undefined)?.message
  if (!message) throw new FloorError('no-message', '这条消息不在当前会话中（可能已过期）')
  const rawText = message.content
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
  if (hit && isTavernGreetingEvent(hit)) {
    const binding = await state.loadStoryBinding(sessionId)
    if (binding?.storyId) {
      const ws = await state.storyWorkspace(binding.cardId, binding.storyId)
      const display = await loadGreetingDisplaySafe(ws.fs)
      if (display && matchesGreetingDisplay(display, messageId, rawText)) {
        return { turn, text: display.displayText }
      }
    }
  }
  return { turn, text: rawText }
}

/**
 * 编辑指定楼层的 assistant 正文：fork 到该楼层结束（seed 内替换该条消息），
 * 撤销该层及之后的派生事实，不自动续跑——编辑 AI 台词后通常由用户自己接话。
 */
export async function editAssistantMessage(
  deps: FloorDeps,
  sessionId: string,
  messageId: string,
  newText: string,
): Promise<ForkResult> {
  const { ctx, state } = deps
  const source = liveSession(ctx, sessionId)
  if (!source) throw new FloorError('session-not-live', `会话 ${sessionId} 不在线`)
  requireTavernSession(ctx, source)
  const events = source.snapshotEvents()
  const { openTurn } = closedTurns(events)
  if (openTurn !== null) throw new FloorError('turn-open', `turn ${openTurn} 仍在进行中`)
  const turn = turnOfAssistantMessage(events, messageId)
  if (turn === null) throw new FloorError('no-message', '这条消息不在当前会话中（可能已过期）')
  const endSeq = turnEndSeq(events, turn)
  if (endSeq === null) throw new FloorError('turn-open', `turn ${turn} 尚未完结，不能编辑`)
  if (!newText.trim()) throw new FloorError('empty-text', '编辑后的正文不能为空')

  const editedHit = events.find(
    (e) => e.type === 'assistant/message' && (e.data as { message?: { id?: string } }).message?.id === messageId,
  )
  const editedGreeting = Boolean(editedHit && isTavernGreetingEvent(editedHit))
  // 编辑带 HTML 的开场白时同样沿用当前净化档位：宿主日志保持精简正文，编辑后的完整 HTML 仍按新 messageId 绑定落盘。
  const preparedGreeting = editedGreeting
    ? prepareGreetingPayload(state, newText, (msg) => {
        try { ctx.logger.warn(msg) } catch { /* 日志不可用不阻断编辑 */ }
      })
    : null
  const seedText = preparedGreeting ? preparedGreeting.hostText : newText
  const seed = withEditedAssistantMessage(sessionPrefixEvents(events, endSeq), messageId, seedText)
  if (!seed) throw new FloorError('no-message', '这条消息不在当前会话中（可能已过期）')
  let editedGreetingRecord: GreetingDisplayRecord | null = null
  if (preparedGreeting?.displayRecord && editedHit) {
    const editedSeedEvent = seed.find((e) => e.seq === editedHit.seq && e.type === 'assistant/message')
    const newMsgId = editedSeedEvent?.type === 'assistant/message' ? String(editedSeedEvent.data.message.id) : ''
    if (newMsgId) {
      editedGreetingRecord = { ...preparedGreeting.displayRecord, messageId: newMsgId }
    }
  }

  const revision = source.seq
  const assertSource = (): void => {
    if (liveSession(ctx, sessionId) !== source || source.seq !== revision) throw new FloorError('history-changed', '对话已改变，请刷新后再编辑')
    if (closedTurns(source.snapshotEvents()).openTurn !== null || state.openFloors?.has(sessionId)) throw new FloorError('turn-open', '生成仍在进行中')
  }
  const loadedBinding = await state.loadStoryBinding(sessionId)
  const binding = loadedBinding ? await inferLiveWalLineage(ctx, state, source, loadedBinding) : null
  if (!binding) throw new FloorError('no-binding', '当前会话未绑定 Tavern 角色卡')
  assertSource()
  const childId = await forkAt(ctx, state, source, binding, endSeq, {
    seedOverride: seed,
    forkTurn: turn,
    rollbackFromTurn: turn,
    verifySource: async () => assertSource(),
    beforePublish: assertSource,
    ...(editedGreeting
      ? {
          prepareEdits: async (fs) => {
            if (editedGreetingRecord) await saveGreetingDisplay(fs, editedGreetingRecord)
            else await deleteGreetingDisplay(fs)
          },
        }
      : {}),
  })
  return { childSessionId: childId, title: await branchTitle(state, binding, `编辑第 ${turn} 层回复`) }
}

/**
 * 楼层继续：最后一条 assistant 回复被截断（或用户认为不完整）时，不产生新的用户台词，
 * 直接以一条合成指令（CONTINUE_INSTRUCTION_PREFIX，isSyntheticUserText 过滤）驱动画前会话续写。
 * 续写不改历史，因此不 fork、不回滚 WAL；续写轮自身是正常 turn（楼层 WAL 照常 beginFloor）。
 * 只允许续最后一个已关闭 turn 的楼层，避免在历史中间续出分叉语义。
 */
export async function continueFloor(
  { ctx, state }: FloorDeps,
  sessionId: string,
  messageId: string,
): Promise<{ continued: boolean }> {
  const source = liveSession(ctx, sessionId)
  if (!source) throw new FloorError('session-not-live', `会话 ${sessionId} 不在线（仅支持当前打开的会话）`)
  requireTavernSession(ctx, source)
  const revision = source.seq
  const events = source.snapshotEvents()
  const { turns, openTurn } = closedTurns(events)
  if (openTurn !== null || state.openFloors?.has(sessionId)) {
    throw new FloorError('turn-open', `turn ${openTurn ?? '上一层'} 仍在进行中，请等待完成后再续写`)
  }
  const liveAgent = ctx.agents?.get(source.id) as { inbox?: { nextTurn?: readonly unknown[] } } | undefined
  if ((liveAgent?.inbox?.nextTurn?.length ?? 0) > 0) {
    throw new FloorError('turn-open', '已有排队中的用户输入，请等待当前轮次完成后再续写')
  }
  const turn = turnOfAssistantMessage(events, messageId)
  if (turn === null) throw new FloorError('no-message', '这条消息不在当前会话中（可能已过期）')
  const hit = events.find((e) => e.type === 'assistant/message' && (e.data as { message?: { id?: string } }).message?.id === messageId)
  if (hit && isTavernGreetingEvent(hit)) throw new FloorError('greeting-floor', '开场白楼层不支持续写')
  const last = turns.at(-1)
  if (last === undefined || turn !== last) throw new FloorError('not-last-floor', '只能续写最后一层回复')
  if (events.some(e => e.type === 'turn/end' && e.data.turn === turn && e.data.reason?.kind === 'error')) {
    throw new FloorError('failed-turn', '本轮生成失败，请重试本轮或回到本轮之前')
  }
  const binding = await state.loadStoryBinding(sessionId)
  if (!binding) throw new FloorError('no-binding', '当前会话未绑定 Tavern 角色卡')
  // 读取绑定期间可能已接入新用户轮或重建会话；旧回复的续写不能排队去续另一条回复。
  if (liveSession(ctx, sessionId) !== source || source.seq !== revision) {
    throw new FloorError('history-changed', '对话已改变，请刷新后再续写')
  }
  if (state.openFloors?.has(sessionId) || ((ctx.agents?.get(source.id) as { inbox?: { nextTurn?: readonly unknown[] } } | undefined)?.inbox?.nextTurn?.length ?? 0) > 0) {
    throw new FloorError('turn-open', '已有新轮次进入队列，请等待完成后再续写')
  }
  try {
    await assertHelperMvuContinuable(state, sessionId, events, binding)
  } catch (error) {
    throw new FloorError('invalid-continuation', error instanceof Error ? error.message : String(error))
  }
  const latestBinding = await state.loadStoryBinding(sessionId)
  if (!latestBinding || latestBinding.cardId !== binding.cardId || latestBinding.storyId !== binding.storyId) {
    throw new FloorError('binding-changed', '续写准备期间剧情绑定已改变，请刷新后再续写')
  }
  if (liveSession(ctx, sessionId) !== source || source.seq !== revision) {
    throw new FloorError('history-changed', '对话已改变，请刷新后再续写')
  }
  if (state.openFloors?.has(sessionId) || ((ctx.agents?.get(source.id) as { inbox?: { nextTurn?: readonly unknown[] } } | undefined)?.inbox?.nextTurn?.length ?? 0) > 0) {
    throw new FloorError('turn-open', '已有新轮次进入队列，请等待完成后再续写')
  }

  const instruction = createUserMessage({
    content: [
      {
        type: 'text',
        text: `${CONTINUE_INSTRUCTION_PREFIX}上一条角色回复可能因长度上限被截断。请紧接断点继续写扮演正文，不要重复已输出的内容，不要解释，中间不要调用工具。`,
      },
    ],
    source: { kind: 'dsh-tavern', form: 'notice', summary: '续写指令' },
  })
  await resumeAndDrive(ctx, sessionId, instruction)
  return { continued: true }
}

/** 角色的全部开场白变体（0 = first_mes）。 */
export async function greetingVariants(state: TavernState, cardId: string): Promise<string[]> {
  const ws = await state.loadCharacter(cardId)
  if (!ws) return []
  return cardGreetingVariants(ws.card.firstMes, ws.card.alternateGreetings)
}

async function expandGreeting(state: TavernState, binding: SessionBinding, text: string): Promise<string> {
  const ws = await state.loadCharacter(binding.cardId)
  const persona = await state.resolvePersona(binding.personaId)
  return expandMacros(text, {
    char: ws ? characterPromptName(ws.card) : 'Assistant',
    user: persona?.name.trim() || DEFAULT_USER_NAME,
    pickSeed: chatPickSeed(binding),
  })
}

/**
 * agent-loop 的 lastTurn 只在构造时从 turnBoundary 投影读取；补 turn 后把空闲相位对齐，避免下一句抢号。
 * maintenance 相位同样要对齐：runMaintenance 结束时恢复的是相位对象上捕获的 lastTurn
 * （dsh-agent-loop 0.1.2 的 maintenance.lastTurn 与 phase.lastTurn 同源），在窗口内改写即随恢复生效。
 * 否则首条输入触发的维护（如 reserveHelperMvuMaintenance）会把开场白 turn 1 的对齐吞掉，
 * 锁存唤醒再开 turn 1 撞号，进而清空已提交开场白楼层的 WAL 记录。
 */
export function syncIdleAgentLastTurn(ctx: Context | undefined, sessionId: string): void {
  const agent = (ctx as { agents?: { get(id: string): unknown } } | undefined)?.agents?.get(sessionId)
  const phase = (agent as { phase?: { kind?: string; lastTurn?: number } } | undefined)?.phase
  if (!phase || (phase.kind !== 'idle' && phase.kind !== 'maintenance') || typeof phase.lastTurn !== 'number') return
  if (phase.lastTurn < 1) phase.lastTurn = 1
}

/**
 * 把「只有开场白、从未 turn/start」的会话标成已开聊，这样「新对话」不会再复用它。
 * dsh 的 blank 只看 turn/start；assistant/message 不够。inbox 补偿必须在维护门控内
 * 等待会话队列后调用，不能与已经启动的 agent loop 抢 turn 号。
 */
export function retireGreetingOnlyBlankSession(session: Session, ctx?: Context): boolean {
  if (!isGreetingOnlyBlank(session.snapshotEvents())) return false
  session.append('turn/start', { turn: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  syncIdleAgentLastTurn(ctx, session.id)
  return true
}

/** 开场白楼层的 swipe / 是否问候楼层；其它 assistant 消息 isGreeting = false。 */
export async function getGreetingSwipe(
  { ctx, state }: FloorDeps,
  sessionId: string,
  messageId: string,
): Promise<{ swipe: { index: number; total: number } | null; isGreeting: boolean; started: boolean }> {
  const none = { swipe: null, isGreeting: false, started: false }
  const binding = await state.loadStoryBinding(sessionId)
  if (!binding || !messageId) return none
  const session = liveSession(ctx, sessionId)
  if (!session || !isTavernRuntimeSession(ctx, session)) return none
  // 非开场白楼层或已进入正式对话时，swipe 恒为 null，无需为每个楼层重读角色卡变体列表。
  const probe = greetingFloorState(session.snapshotEvents(), messageId, binding.greetingIndex, 0)
  if (!probe.isGreeting || probe.started) return probe
  const variants = await greetingVariants(state, binding.cardId)
  return greetingFloorState(session.snapshotEvents(), messageId, binding.greetingIndex, variants.length)
}

/**
 * 同一楼层分支会话的兄弟导航（ST 式 ‹ n/m ›）：读取 siblings.json 索引，
 * 按存在性过滤已删除/悬空的分支（live 会话直接算数；离线的以绑定文件是否还在为准——
 * dsh 不向插件暴露历史会话目录，绑定文件是插件侧最可靠的存在性信号；删卡/解绑会清绑定）。
 * 剪枝有变化就顺手落盘。非 Tavern / 未绑定 / 无兄弟记录一律软返回 swipe=null。
 */
export async function getFloorSiblings(
  { ctx, state }: FloorDeps,
  sessionId: string,
  messageId?: string,
  floorTurn?: number,
): Promise<{ swipe: (SiblingSwipe & { turn: number }) | null }> {
  const none: { swipe: null } = { swipe: null }
  const binding = await state.loadStoryBinding(sessionId)
  if (!binding || (messageId === undefined && floorTurn === undefined)) return none
  const session = liveSession(ctx, sessionId)
  if (!session || !isTavernRuntimeSession(ctx, session)) return none
  const turn = resolveFloorTurn(session.snapshotEvents(), messageId, floorTurn)
  if (turn === null) return none
  const resolved = await resolvePrunedSiblings(ctx, state, sessionId)
  if (!resolved) return none
  const swipe = siblingSwipe(resolved.forks, sessionId, turn, resolved.exists)
  if (!swipe) return none
  return { swipe: { turn, ...swipe } }
}

export interface BatchFloorActionState {
  greeting: GreetingFloorState
  siblings: { swipe: (SiblingSwipe & { turn: number }) | null }
  canContinue: boolean
  failedTurn?: { turn: number; endSeq: number }
}

/**
 * 批量读取同一会话多条 assistant 消息的操作栏状态（开场白 swipe、同层分支兄弟导航与是否可续写）：
 * 整批共享一次绑定读取、一次事件快照线性扫描与至多一次 siblings.json 锁，消除长对话首屏 2N 次 RPC 风暴。
 */
export async function getFloorActionStates(
  { ctx, state }: FloorDeps,
  sessionId: string,
  messageIds: readonly string[],
): Promise<{ items: BatchFloorActionState[] }> {
  const emptyItem = (): BatchFloorActionState => ({
    greeting: { swipe: null, isGreeting: false, started: false },
    siblings: { swipe: null },
    canContinue: false,
  })
  if (messageIds.length === 0) return { items: [] }
  const binding = await state.loadStoryBinding(sessionId)
  if (!binding) return { items: messageIds.map(emptyItem) }
  const session = liveSession(ctx, sessionId)
  if (!session || !isTavernRuntimeSession(ctx, session)) return { items: messageIds.map(emptyItem) }

  const events = session.snapshotEvents()
  const started = sessionHasUserMessage(events)
  const { turns, openTurn } = closedTurns(events)
  const lastClosedTurn = openTurn === null ? turns.at(-1) : undefined

  let firstAssistantMessageId: string | undefined
  let firstIsGreeting = false
  const turnByMessageId = new Map<string, number>()
  const failedEnds = new Map<number, number>()
  for (const e of events) {
    if (e.type === 'turn/end' && e.data.reason?.kind === 'error') failedEnds.set(e.data.turn, e.seq)
    if (e.type !== 'assistant/message') continue
    const data = e.data as { turn: number; message?: { id?: string } }
    const id = data.message?.id
    if (firstAssistantMessageId === undefined) {
      firstAssistantMessageId = id ?? ''
      firstIsGreeting = Boolean(id) && isTavernGreetingEvent(e)
    }
    if (id && !turnByMessageId.has(id)) {
      turnByMessageId.set(id, data.turn)
    }
  }

  const needsGreetingVariants =
    !started && firstIsGreeting && Boolean(firstAssistantMessageId) && messageIds.includes(firstAssistantMessageId!)
  const variantCount = needsGreetingVariants ? (await greetingVariants(state, binding.cardId)).length : 0

  const resolvedTurns = messageIds.map((id) => (id ? (turnByMessageId.get(id) ?? null) : null))
  const siblingsByTurn = new Map<number, (SiblingSwipe & { turn: number }) | null>()
  const uniqueTurns = [...new Set(resolvedTurns.filter((t): t is number => t !== null))]

  if (uniqueTurns.length > 0) {
    const resolved = await resolvePrunedSiblings(ctx, state, sessionId)
    if (resolved) {
      for (const turn of uniqueTurns) {
        const swipe = siblingSwipe(resolved.forks, sessionId, turn, resolved.exists)
        siblingsByTurn.set(turn, swipe ? { turn, ...swipe } : null)
      }
    }
  }

  const items: BatchFloorActionState[] = messageIds.map((messageId, index) => {
    const isGreeting = Boolean(messageId) && firstIsGreeting && firstAssistantMessageId === messageId
    const greeting: GreetingFloorState = isGreeting
      ? {
          isGreeting: true,
          started,
          swipe: !started && variantCount >= 2 ? { index: activeGreetingIndex(binding.greetingIndex, variantCount), total: variantCount } : null,
        }
      : { isGreeting: false, started, swipe: null }
    const turn = resolvedTurns[index] ?? null
    const endSeq = turn !== null ? failedEnds.get(turn) : undefined
    const canContinue = endSeq === undefined && !isGreeting && openTurn === null && turn !== null && lastClosedTurn !== undefined && turn === lastClosedTurn
    return {
      greeting,
      siblings: { swipe: turn !== null ? (siblingsByTurn.get(turn) ?? null) : null },
      canContinue,
      ...(turn !== null && endSeq !== undefined ? { failedTurn: { turn, endSeq } } : {}),
    }
  })

  return { items }
}

async function resolvePrunedSiblings(ctx: Context, state: TavernState, sessionId: string) {
  // 绝大部分未分支会话不在 siblings.json 中：先用 stat 缓存无锁快筛，命中 0 分支直接返回，避免长历史首屏排队抢锁。
  const quickForks = await loadSiblingForks(state.paths.root)
  if (!quickForks.some((f) => f.parentSessionId === sessionId || f.childSessionId === sessionId)) return null

  // 存在性探测也是读改写的一部分：只锁最终写入会把期间新增、尚未探测的分支误删。
  return withWorkspaceLock(siblingsFile(state.paths.root), async () => {
    const forks = await loadSiblingForks(state.paths.root)
    if (forks.length === 0) return null
    const ids = new Set<string>()
    for (const f of forks) {
      ids.add(f.parentSessionId)
      ids.add(f.childSessionId)
    }
    const existing = new Set<string>([sessionId])
    const confirmed = confirmedBindingIds(state)
    // 并行探测存在性：兄弟索引会随分支数增长，串行 await loadBinding 让每次导航查询线性变慢。
    await Promise.all(
      [...ids].map(async (id) => {
        if (ctx.sessions.get(id as Session['id']) !== undefined || confirmed.has(id)) {
          existing.add(id)
        } else {
          try {
            if ((await loadBinding(state.paths, id, true)) !== null) {
              existing.add(id)
              rememberConfirmedBinding(confirmed, id)
            }
          } catch {
            // 临时 I/O 故障不能当成已解绑而把有效离线分支从 siblings.json 永久剪掉。
            existing.add(id)
          }
        }
      }),
    )
    const exists = (id: string) => existing.has(id)
    const pruned = pruneSiblingForks(forks, exists)
    if (pruned.changed) {
      try {
        await mutateSiblingForks(state.paths.root, (current) => {
          const next = pruneSiblingForks(current, exists)
          return next.changed ? next.forks : current
        })
      } catch {
        // 落盘失败不影响本次查询；下次读取再剪。
      }
    }
    return { forks: pruned.forks, exists }
  })
}

/**
 * 已确认仍有绑定的离线分支。长历史首屏每个楼层操作栏都查询一次，每次重读全部分支绑定会
 * 占满 I/O 线程池，后来的查询连自身绑定都读不到。只缓存“存在”，任何绑定删除后整体失效；
 * “不存在”每次当场复核后才剪枝，缓存永远不会导致误删分支记录。
 */
const CONFIRMED_BINDINGS_MAX = 2048
const confirmedBindings = new WeakMap<TavernState, { generation: number; ids: Set<string> }>()
function confirmedBindingIds(state: TavernState): Set<string> {
  const generation = bindingDeletionGeneration()
  let entry = confirmedBindings.get(state)
  if (!entry || entry.generation !== generation) {
    entry = { generation, ids: new Set() }
    confirmedBindings.set(state, entry)
  }
  return entry.ids
}
function rememberConfirmedBinding(confirmed: Set<string>, id: string): void {
  if (confirmed.has(id)) return
  if (confirmed.size >= CONFIRMED_BINDINGS_MAX) {
    const oldest = confirmed.values().next().value
    if (oldest !== undefined) confirmed.delete(oldest)
  }
  confirmed.add(id)
}

/**
 * 选卡进入对话：把开场白写进一轮完整 turn（start/step/message/end），
 * 聊天区才能露出封面，工具栏才会挂在这条开场白下面。「新对话」也不会再复用。
 * inbox 热路径在维护门控内等待同一个会话队列，使用相同的完整开场白轮次。
 */
export async function enterGreetingConversation({ ctx, state }: FloorDeps, sessionId: string): Promise<boolean> {
  const session = liveSession(ctx, sessionId)
  if (!session || !isTavernRuntimeSession(ctx, session)) return false
  const initialEvents = session.snapshotEvents()
  if (sessionHasUserMessage(initialEvents)) return false
  if (initialEvents.some((e) => e.type === 'turn/start')) return false
  const binding = await state.loadBinding(sessionId)
  if (!binding) return false
  if (initialEvents.some((e) => e.type === 'assistant/message')) {
    retireGreetingOnlyBlankSession(session, ctx)
    return false
  }
  const variants = await greetingVariants(state, binding.cardId)
  const raw = pickGreetingText(variants, binding.greetingIndex)
  if (!raw) return false
  const text = await expandGreeting(state, binding, raw)
  await state.waitForBindingAdoption(sessionId)
  const preCheck = await state.loadBindingUnwaited(sessionId)
  if (
    !preCheck
    || preCheck.cardId !== binding.cardId
    || preCheck.storyId !== binding.storyId
    || preCheck.greetingIndex !== binding.greetingIndex
    || preCheck.personaId !== binding.personaId
  ) return false
  const ws = await state.storyWorkspace(binding.cardId, binding.storyId)
  // 严格遵守 storyRoot → sessions 加锁顺序，与分支/助手编辑保持一致，避免交叉死锁。
  return withWorkspaceLock(ws.fs.root, () => withWorkspaceLock(state.paths.sessions, async () => {
    // 异步读取角色与人设期间会话可能被换绑、解绑或修改开场白下标；写入前在锁内复核同一绑定。
    const latest = await state.loadBindingUnwaited(sessionId)
    if (
      !latest
      || latest.cardId !== binding.cardId
      || latest.storyId !== binding.storyId
      || latest.greetingIndex !== binding.greetingIndex
      || latest.personaId !== binding.personaId
    ) return false
    // 资产读取期间宿主可能已经开轮、写入消息或替换会话；迟到的初始化不能插入 turn 0 或抢占真实轮次。
    if (liveSession(ctx, sessionId) !== session) return false
    const currentEvents = session.snapshotEvents()
    if (
      currentEvents.some((e) => e.type === 'turn/start' || e.type === 'assistant/message')
      || sessionHasUserMessage(currentEvents)
      || session.surface.nodes.length > 0
    ) return false
    const { message, displayRecord } = prepareGreetingPayload(state, text, (msg) => {
      try { ctx.logger.warn(msg) } catch { /* 日志不可用不阻断写开场白 */ }
    })
    // 先落盘剧情展示原稿，再写入精简后的宿主消息；若宿主写入失败则回收原稿，避免留下悬挂记录。
    if (displayRecord) {
      await saveGreetingDisplay(ws.fs, displayRecord)
    } else {
      await deleteGreetingDisplay(ws.fs)
    }
    try {
      appendGreetingTurn(session, message)
    } catch (error) {
      if (displayRecord) await deleteGreetingDisplay(ws.fs).catch(() => {})
      throw error
    }
    syncIdleAgentLastTurn(ctx, session.id)
    return true
  }))
}

/**
 * 首条输入的补偿入口：由 inbox 的维护门控等待队列，在真实生成前补完整开场白轮次。
 * 不再写 turn 0 游离消息；生成已开始时不补写，以免破坏宿主日志关系。
 */
export async function ensureGreeting({ ctx, state }: FloorDeps, sessionId: string): Promise<boolean> {
  return enterGreetingConversation({ ctx, state }, sessionId)
}

/**
 * 调用方已按 storyRoot → sessions 顺序持锁时的开场白切换实现；
 * 供 `swipeGreeting` 与已持锁的 `editHelperMessages` 共用，避免放锁重入制造 TOCTOU 竞态窗口。
 */
export async function swipeGreetingLocked(
  { ctx, state }: FloorDeps,
  source: Session,
  binding: SessionBinding,
  index: number,
  options: {
    verifySource: () => Promise<void>
    beforePublish?: (binding: SessionBinding) => void
    expectedVariantCount?: number
    expectedGreetingText?: string
  },
): Promise<{ childSessionId: string; index: number; title: string }> {
  requireTavernSession(ctx, source)
  if (closedTurns(source.snapshotEvents()).openTurn !== null || state.openFloors?.has(source.id)) {
    throw new FloorError('turn-open', '生成期间不能切换开场白')
  }
  await options.verifySource()
  const resolveCheckedGreeting = async (): Promise<{ variants: string[]; next: number; raw: string }> => {
    const variants = await greetingVariants(state, binding.cardId)
    if (variants.length === 0) throw new FloorError('no-greetings', '该角色没有开场白')
    if (options.expectedVariantCount !== undefined && variants.length !== options.expectedVariantCount) {
      throw new FloorError('history-changed', '角色开场白已改变，请刷新后再切换')
    }
    if (options.expectedVariantCount !== undefined && (!Number.isSafeInteger(index) || index < 0 || index >= variants.length)) {
      throw new FloorError('history-changed', '开场白序号已越界，请刷新后再切换')
    }
    const next = ((index % variants.length) + variants.length) % variants.length
    if (sessionHasUserMessage(source.snapshotEvents())) {
      throw new FloorError('has-turns', '对话已开始，不能再 swipe 开场白（请用回退/重新生成）')
    }
    const raw = pickGreetingText(variants, next)
    if (!raw) throw new FloorError('empty-greeting', '当前这条开场白为空')
    if (options.expectedGreetingText !== undefined) {
      const [charWs, persona] = await Promise.all([
        state.loadCharacter(binding.cardId),
        state.resolvePersona(binding.personaId),
      ])
      const charName = charWs ? characterPromptName(charWs.card) : 'Assistant'
      const userName = persona?.name.trim() || DEFAULT_USER_NAME
      if (expandIdentityMacros(raw, { char: charName, user: userName }) !== options.expectedGreetingText) {
        throw new FloorError('history-changed', '角色开场白正文已改变，请刷新后再切换')
      }
    }
    return { variants, next, raw }
  }
  const { variants, next, raw } = await resolveCheckedGreeting()
  const text = await expandGreeting(state, binding, raw)
  const { message, displayRecord } = prepareGreetingPayload(state, text, (msg) => {
    try { ctx.logger.warn(msg) } catch { /* 日志不可用不阻断切开场白 */ }
  })
  const verifyWithGreeting = async (): Promise<void> => {
    await options.verifySource()
    if (options.expectedVariantCount !== undefined || options.expectedGreetingText !== undefined) {
      await resolveCheckedGreeting()
    }
  }
  await verifyWithGreeting()
  const childId = await forkAt(ctx, state, source, binding, -1, {
    seedOverride: greetingTurnEvents(message, ctx.get('sessionData')),
    greetingIndex: next,
    rollbackFromTurn: 0,
    verifySource: verifyWithGreeting,
    beforePublish: () => { options.beforePublish?.(binding) },
    prepareEdits: async (fs) => {
      if (displayRecord) await saveGreetingDisplay(fs, displayRecord)
      else await deleteGreetingDisplay(fs)
    },
  })
  return { childSessionId: childId, index: next, title: await branchTitle(state, binding, `开场白 ${next + 1}/${variants.length}`) }
}

/**
 * 开场白 swipe：用指定变体编成 seed 后 fork。不要 create 空会话再 enterGreetingConversation——
 * 那会和刚启动的 agent loop 抢 append，打开子会话历史会 Failed to fetch。
 * 会话已有后续楼层时拒绝（swipe 只适用于开场白还是最后一条消息的场景）。
 */
export async function swipeGreeting({ ctx, state }: FloorDeps, sessionId: string, index: number, beforePublish?:(binding:SessionBinding)=>void): Promise<{ childSessionId: string; index: number; title: string }> {
  const source = liveSession(ctx, sessionId)
  if (!source) throw new FloorError('session-not-live', `会话 ${sessionId} 不在线`)
  requireTavernSession(ctx, source)
  const revision = source.seq
  // 入口即冻结历史；工作区锁不阻止宿主 append，发布前也必须同步复核同一基线。
  const assertSource = (): void => {
    if (liveSession(ctx, sessionId) !== source || source.seq !== revision) {
      throw new FloorError('history-changed', '对话已改变，请刷新后再切换开场白')
    }
    if (closedTurns(source.snapshotEvents()).openTurn !== null || state.openFloors?.has(sessionId)) {
      throw new FloorError('turn-open', '生成期间不能切换开场白')
    }
  }
  const verifySource = async (): Promise<void> => { assertSource() }
  assertSource()
  const initial = await state.loadBinding(sessionId, false, 'preserve')
  if (!initial) throw new FloorError('no-binding', '当前会话未绑定 Tavern 角色卡')
  const ws=await state.storyWorkspace(initial.cardId,initial.storyId)
  return withWorkspaceLock(ws.fs.root,()=>withWorkspaceLock(state.paths.sessions,async()=>{
    assertSource()
    const binding=await state.loadBindingUnwaited(sessionId,true,'preserve')
    if(!binding||binding.cardId!==initial.cardId||binding.storyId!==initial.storyId)throw new FloorError('binding-changed','开场白剧情绑定已改变')
    return swipeGreetingLocked({ ctx, state }, source, binding, index, {
      verifySource,
      beforePublish: (current) => { assertSource(); beforePublish?.(current) },
    })
  }))
}

/** 助手批量正文修改保持完整后续聊天，在草稿回滚派生状态；原会话不变且不自动重生成。 */
export async function forkEditedHistory(deps:FloorDeps,sessionId:string,storyId:string,seed:readonly SessionEvent[],fromTurn:number,verify:()=>Promise<void>,prepareEdits?:(fs:import('../state/workspaceFs.js').WorkspaceFs,childId:string)=>Promise<void>,action:'编辑聊天消息'|'删除聊天消息'='编辑聊天消息',beforePublish?:()=>void):Promise<ForkResult>{
  const {ctx,state}=deps,source=liveSession(ctx,sessionId)
  if(!source)throw new FloorError('session-not-live','消息编辑需要当前会话在线')
  requireTavernSession(ctx,source)
  if(closedTurns(source.snapshotEvents()).openTurn!==null||state.openFloors?.has(sessionId))throw new FloorError('turn-open','生成期间不能编辑聊天消息')
  const loaded=await state.loadStoryBinding(sessionId,{strictRead:true,waitForAdoption:false})
  if(!loaded||loaded.storyId!==storyId)throw new FloorError('binding-changed','剧情绑定已改变')
  const binding=await inferLiveWalLineage(ctx,state,source,loaded)
  const childSessionId=await forkAt(ctx,state,source,binding,source.snapshotEvents().length-1,{seedOverride:seed,forkTurn:fromTurn,rollbackFromTurn:fromTurn,verifySource:verify,prepareEdits,beforePublish})
  return {childSessionId,title:await branchTitle(state,binding,action)}
}
