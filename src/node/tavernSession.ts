/**
 * 当前会话是否跑在 tavern agent 预设上。host 用会话投影 / 活 agent 判定，
 * 避免非 Tavern 会话被楼层 WAL、开场白写入等副作用碰到。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import type { Session } from '@deepseek-ai/dsh-session'
import { isTavernPresetId } from '../core/tavernMode.js'

/** 0.3 的只读视图会保留已注销或折叠失败的旧值，不能当作本轮状态。旧宿主读原投影。 */
export function readSessionState(ctx: Context, session: Session, key: 'agentPreset' | 'contextPressure' | 'contextBreakdown'): unknown {
  const view = session.readonlyView?.()
  if (typeof view?.getState === 'function') {
    const entry = view.getState(key)
    return entry?.meta.registered && !entry.meta.error ? entry.value : undefined
  }
  const projections = ctx.get('sessionProjections') as { stateOf?(s: Session, key: string): unknown } | undefined
  return projections?.stateOf?.(session, key)
}

/**
 * 会话当前预设：0.1.2 起官方路径是 agentPreset 会话投影（header.agentPreset 初始值 +
 * agent-preset/selected 事件推进，宿主注释明确要求读投影而不是只读 header）。
 * 投影服务缺席（或尚未注册该键）时手动折叠同一份日志兜底，语义与投影一致。
 */
export function sessionPresetId(ctx: Context, session: Session): string | null {
  const projected = readSessionState(ctx, session, 'agentPreset')
  if (projected === null || typeof projected === 'string') return projected
  let preset = session.header.agentPreset ?? null
  for (const event of session.snapshotEvents()) {
    if (event.type === 'agent-preset/selected') preset = (event.data as { agentPreset: string }).agentPreset
  }
  return preset
}

interface AgentsLookup {
  get(id: string): { ctx: Context } | undefined
}

function resolveAgentsLookup(ctx: Context): AgentsLookup | undefined {
  const fromService = typeof ctx.get === 'function' ? (ctx.get('agents') as Partial<AgentsLookup> | undefined) : undefined
  if (typeof fromService?.get === 'function') return fromService as AgentsLookup
  const fromProp = (ctx as { agents?: Partial<AgentsLookup> }).agents
  if (typeof fromProp?.get === 'function') return fromProp as AgentsLookup
  return undefined
}

/** 活 agent 的组成预设优先；否则读会话预设投影（header + 之后的 agent-preset/selected）。 */
export function isTavernRuntimeSession(ctx: Context, session: Session): boolean {
  const presets = ctx.get('agentPresets') as AgentPresetRegistry | undefined
  const agent = resolveAgentsLookup(ctx)?.get(session.id)
  const live = agent && presets ? presets.composedPreset(agent.ctx) : undefined
  return isTavernPresetId(live ?? sessionPresetId(ctx, session))
}
