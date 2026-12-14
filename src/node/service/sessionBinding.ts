/** 处理会话绑定和首次开场白。归属变化在绑定锁内复核，空白会话的解除与开场白共用会话队列。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { DEFAULT_USER_NAME } from '../../core/persona.js'
import { assertBindingFileIdentity, parseSessionBinding, type SessionBinding } from '../bindings.js'
import { writeHostForkSkipped } from '../hostForkAdoption.js'
import { FloorError, discardHostForkAdoptionPlan, enterGreetingConversation } from '../floors.js'
import { hasNativeMvuEntry } from '../../core/cardScript.js'
import { displaySessionHasUserMessage, readDisplaySessionEvents } from '../sessionEvents.js'
import { sessionHelperLibraries } from '../helperRuntime.js'
import { runHelperMvuEnable } from '../helperMvuLifecycle.js'
import { type TavernState } from '../state.js'
import type { TavernMethodResults, TavernMethodRequests } from '../../remote.js'
import { withWorkspaceLock } from '../../state/workspaceLock.js'

/** 以已提交日志判定是否进入对话，避免客户端 blank 镜像滞后时误清绑定。 */
function eventsStartedConversation(events: readonly SessionEvent[]): boolean {
  for (const e of events) {
    if (e.type === 'turn/start' || e.type === 'assistant/message') return true
  }
  return displaySessionHasUserMessage(events)
}

async function conversationStarted(ctx: Context, sessionId: string): Promise<boolean> {
  return eventsStartedConversation(await readDisplaySessionEvents(ctx, sessionId))
}

export async function getSessionBinding(ctx: Context, state: TavernState, request: TavernMethodRequests['getSessionBinding']): Promise<TavernMethodResults['getSessionBinding']> {
  const binding = await state.loadBinding(request.sessionId)
  const persona = binding ? await state.resolvePersona(binding.personaId) : null
  // 异步读资产期间可能刚写入开场白，返回前再取日志状态，避免向 hero 回传旧 blank 判定。
  const session = ctx.sessions.get(request.sessionId as Session['id'])
  const liveEvents = session?.snapshotEvents()
  const canSwipeGreeting = Boolean(binding && liveEvents && !displaySessionHasUserMessage(liveEvents))
  const displayEvents = liveEvents ?? (await readDisplaySessionEvents(ctx, request.sessionId))
  const conversationStarted = eventsStartedConversation(displayEvents)
  return { binding, userName: persona?.name.trim() || DEFAULT_USER_NAME, canSwipeGreeting, conversationStarted }
}

/** 剧情归属变更先同步取消当前宿主请求与在途维护，覆盖 prepareCall 与空闲压缩/别名流；未来输入仍留在原生队列。 */
function cancelChangedBinding(ctx: Context, state: TavernState, sessionId: string, previous: SessionBinding | null, next: SessionBinding | null): void {
  const plan = state.turnPlans.get(sessionId)
  // 当前读失败可按未绑定容错，活动计划仍是准备中请求的确定归属；不能在实际解除后放行旧角色请求。
  if (previous?.cardId === next?.cardId && previous?.storyId === next?.storyId
    && (!plan || plan.cardId === next?.cardId && plan.storyId === next?.storyId)) return
  const agent = ctx.agents?.get(sessionId as Session['id'])
  const phaseKind = (agent as { phase?: { kind?: string } } | undefined)?.phase?.kind
  if (agent && (agent.status === 'running' || phaseKind === 'maintenance')) {
    agent.cancel({ kind: 'hook', reason: 'Tavern 剧情绑定已变化' }, { keepInbox: true })
  }
}

function sameCharacter(current: SessionBinding | null, next: SessionBinding): boolean {
  return current !== null && (process.platform === 'win32'
    ? current.cardId.toLowerCase() === next.cardId.toLowerCase()
    : current.cardId === next.cardId)
}

/** 预读和锁内复核使用同一判定，防止排队时切卡或重新开启交互卡绕过 MVU 激活流程。 */
function needsMvuActivation(current: SessionBinding | null, next: SessionBinding): boolean {
  return next.helperMvu === true && (
    current?.helperMvu !== true || !sameCharacter(current, next) ||
    (current.interactiveCards === false && next.interactiveCards !== false)
  )
}

export async function setSessionBinding(ctx: Context, state: TavernState, request: TavernMethodRequests['setSessionBinding']): Promise<TavernMethodResults['setSessionBinding']> {
  // 宽松传输、严格校验：绑定整体过 parseSessionBinding（缺字段/类型不符抛错，不落盘），
  // 不能只抽查 sessionId/cardId 就把客户端自报的其余字段原样写盘。
  let binding: SessionBinding
  try {
    binding = parseSessionBinding(request.binding)
  } catch (error) {
    throw new FloorError('invalid-binding', error instanceof Error ? error.message : String(error))
  }
  if ((await state.loadCharacter(binding.cardId)) === null) {
    throw new FloorError('card-not-found', `角色 ${binding.cardId} 不存在`)
  }
  const existing = await state.loadBinding(binding.sessionId, true, 'preserve')
  // Windows 同卡别名必须先还原持久身份，后面的剧情、祖先与 MVU 判断共用它。
  if (existing && sameCharacter(existing, binding)) {
    binding = { ...binding, cardId: existing.cardId }
  }
  // 会话启用的脚本含官方 MVU 入口时，首次绑定（或换卡）且客户端未表态就开启原生 MVU：
  // 否则变量永不初始化，用户只会看到「MVU 不能用」。显式关闭（false）始终尊重。
  // 同卡保存保持未表态，由页面经 enableHelperMvu 在空闲时跟随，避免生成中保存其它字段被 idle 认领拒绝。
  if (binding.helperMvu === undefined && existing?.cardId !== binding.cardId && state.config.interactiveCards
    && binding.interactiveCards !== false && hasNativeMvuEntry(await sessionHelperLibraries(state, binding))) {
    binding = { ...binding, helperMvu: true }
  }
  // fork WAL 祖先由 host 维护；同卡编辑绑定时保留，换卡则清空，不能信任客户端自报。
  // createdAt 由 parseSessionBinding 保证必填非空，无需再兜底。
  const save = (claimedEnable: boolean) => withWorkspaceLock(state.paths.sessions, async () => {
    // 远程请求的前置读取可能已过时；实际提交在同一绑定锁内继承当前剧情和祖先，不能换回并发请求的旧身份。
    const current = await state.loadBindingUnwaited(binding.sessionId, true, 'preserve')
    if (!claimedEnable && needsMvuActivation(current, binding)) return false
    const sameCard = current && sameCharacter(current, binding)
    await state.saveBinding({
      ...binding,
      cardId: sameCard ? current.cardId : binding.cardId,
      storyId: sameCard ? current.storyId : undefined,
      walLineage: sameCard ? current.walLineage : undefined,
    }, (previous, next) => cancelChangedBinding(ctx, state, binding.sessionId, previous, next))
    return true
  })
  if (needsMvuActivation(existing, binding) || !(await save(false))) {
    await runHelperMvuEnable(ctx, state, binding.sessionId, () => save(true))
  }
  return { saved: true }
}

export async function clearSessionBinding(ctx: Context, state: TavernState, request: TavernMethodRequests['clearSessionBinding']): Promise<TavernMethodResults['clearSessionBinding']> {
  if (!request.sessionId) throw new FloorError('invalid-binding', '绑定缺少 sessionId')
  const clear = async () => {
    // 原生分支 adoption 在准备剧情后才发布绑定；必须先在 sessions 锁外等它落定，
    // 否则准备期间的解除会清掉不存在的绑定，随后 adoption 又把绑定发布回来。
    // 接管失败不阻断合法解除，也不应反向触发一次新的接管重试；锁内仍用 loadBindingUnwaited 复核磁盘现状。
    await state.drainBindingAdoption(request.sessionId).catch(() => {})
    return withWorkspaceLock(state.paths.sessions, async () => {
      // 文件名别名不能借解除绑定取消另一会话；身份校验通过后、实际删除前取消准备中的旧剧情请求。
      await assertBindingFileIdentity(state.paths, request.sessionId)
      const current = await state.loadBindingUnwaited(request.sessionId, false, 'preserve')
      const live = ctx.sessions.get(request.sessionId as Session['id'])
      // 明确解除的合法绑定须留原种子凭据；写失败在取消/删除之前拒绝，未知接管失败不生成 skip。
      if (current && live) {
        await writeHostForkSkipped(state.paths, live)
        discardHostForkAdoptionPlan(state, request.sessionId)
      }
      cancelChangedBinding(ctx, state, request.sessionId, current, null)
      await state.clearBinding(request.sessionId)
    })
  }
  if (request.onlyIfBlank === true) {
    // 与 ensureGreeting、inbox 初始化共用队列，在真正删除前重新确认状态。
    return state.enqueueSessionTask(request.sessionId, async () => {
      if (await conversationStarted(ctx, request.sessionId)) return { cleared: false }
      await clear()
      return { cleared: true }
    })
  }
  await clear()
  return { cleared: true }
}

export async function ensureGreeting(ctx: Context, state: TavernState, request: TavernMethodRequests['ensureGreeting']): Promise<TavernMethodResults['ensureGreeting']> {
  return state.enqueueSessionTask(request.sessionId, async () => ({
    created: await enterGreetingConversation({ ctx, state }, request.sessionId),
    conversationStarted: await conversationStarted(ctx, request.sessionId),
  }))
}
