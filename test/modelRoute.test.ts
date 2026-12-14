/**
 * 会话实际模型路由：与宿主 modelSelection 投影同口径——尚未被请求使用的最新选择优先（换模后第一轮），
 * 其次最近请求头，再次创建时默认值；成对取用，布局通道映射回官方 provider，缺少日志能力的替身也不抛错。
 */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { modelSelectionProjectionDefinition, type Agent } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { ensureAgentRequestSelectionSync, installTavernModelSelectionCompat, sessionModelRoute } from '../src/node/modelRoute.js'

const agentWith = (options: object, header?: object) => ({
  options,
  session: header === undefined ? {} : { requestHeader: () => header },
}) as unknown as Agent

const selection = (provider: string, model: string) => ({ type: 'model/selection', data: { provider, model } })
const request = (provider: string, model: string) => ({ type: 'request/header', data: { header: { config: { provider, model } } } })
const agentWithEvents = (options: object, events: object[]) => ({ options, session: { snapshotEvents: () => events } }) as unknown as Agent

const chosenEffort = { provider: 'deepseek-official', model: 'v4', reasoningEffort: ReasoningEffortId('high') }
const effortSelection = { type: 'model/selection', data: chosenEffort }
const effortRequest = (reasoningEffort: string, adapterDefault = false) => ({
  type: 'request/header',
  data: {
    header: {
      config: { provider: 'tavern-deepseek', model: 'v4', reasoningEffort },
      ...(adapterDefault ? { adapterDefaults: { reasoningEffort: true } } : {}),
    },
  },
})
const mismatchedRequests = [
  ['不同档位', effortRequest('low'), ReasoningEffortId('low')],
  ['恰好同档的适配器默认值', effortRequest('high', true), undefined],
] as const

describe('sessionModelRoute', () => {
  it('会话内换模后以最近请求头为准，不沿用创建时的默认 options', () => {
    expect(sessionModelRoute(agentWith({ provider: 'p-default', model: 'm-default' }, { config: { provider: 'p-now', model: 'm-now' } })))
      .toEqual({ provider: 'p-now', model: 'm-now' })
  })

  it('保留显式 reasoningEffort，且不把适配器默认档位当成会话选择', () => {
    const config = { provider: 'p', model: 'm', reasoningEffort: 'high' }
    expect(sessionModelRoute(agentWith({}, { config }))).toEqual(config)
    const header = { config, adapterDefaults: { reasoningEffort: true } }
    expect(sessionModelRoute(agentWith({}, header))).toEqual({ provider: 'p', model: 'm' })
    expect(sessionModelRoute(agentWithEvents({}, [{ type: 'request/header', data: { header } }]))).toEqual({ provider: 'p', model: 'm' })
  })

  it('换模后第一轮：新选择尚未发出请求，也以本次选择为准，而不是上一轮的请求头', () => {
    const options = { provider: 'p-default', model: 'm-default' }
    expect(sessionModelRoute(agentWithEvents(options, [request('p-a', 'big-window'), selection('p-b', 'small-window')])))
      .toEqual({ provider: 'p-b', model: 'small-window' })
    // 请求用过该选择后保持不变；之后的请求头继续跟随
    expect(sessionModelRoute(agentWithEvents(options, [selection('p-b', 'small'), request('p-b', 'small')])))
      .toEqual({ provider: 'p-b', model: 'small' })
    // 布局通道路由映射回官方 provider 后可正常消耗
    expect(sessionModelRoute(agentWithEvents(options, [selection('deepseek-official', 'v4'), request('tavern-deepseek', 'v4')])))
      .toEqual({ provider: 'deepseek-official', model: 'v4' })
    // 日志里还没有任何路由时回退 options
    expect(sessionModelRoute(agentWithEvents(options, []))).toEqual(options)
  })

  it.each(mismatchedRequests)('同一路由的请求使用%s时保留显式待用档位，完整匹配时消耗', (_label, header) => {
    expect(sessionModelRoute(agentWithEvents({}, [effortSelection, header]))).toEqual(chosenEffort)
    const later = request('p-later', 'm-later')
    expect(sessionModelRoute(agentWithEvents({}, [effortSelection, header, effortRequest('high'), later])))
      .toEqual({ provider: 'p-later', model: 'm-later' })
  })

  it('还没有请求头（首轮前）或替身不提供日志能力时回退 options', () => {
    expect(sessionModelRoute(agentWith({ provider: 'p', model: 'm' }, undefined))).toEqual({ provider: 'p', model: 'm' })
    expect(sessionModelRoute(agentWith({ provider: 'p', model: 'm' }))).toEqual({ provider: 'p', model: 'm' })
  })

  it('请求头缺一半时整对回退，不拼出不存在的 provider/model 组合', () => {
    expect(sessionModelRoute(agentWith({ provider: 'p', model: 'm' }, { config: { provider: 'other', model: ' ' } })))
      .toEqual({ provider: 'p', model: 'm' })
  })

  it('本插件的布局通道映射回官方 provider；两处都没有路由时返回空', () => {
    expect(sessionModelRoute(agentWith({}, { config: { provider: 'tavern-deepseek', model: 'deepseek-v4' } })))
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-v4' })
    expect(sessionModelRoute(agentWith({}, undefined))).toEqual({})
  })
})

describe('模型选择投影兼容', () => {
  it('宿主先注册投影，两个独立上下文依次挂载和卸载后才恢复公共定义', async () => {
    const roots = [new Context(), new Context()] as const
    const original = modelSelectionProjectionDefinition.apply
    try {
      for (const root of roots) {
        new MemorySessionDataService(root)
        await new SessionProjectionRegistry(root).register(modelSelectionProjectionDefinition)
        installTavernModelSelectionCompat(root)
      }
      await roots[0].fiber.dispose()
      expect(modelSelectionProjectionDefinition.apply({ lastUsed: null, pending: chosenEffort },
        effortRequest('high') as unknown as SessionEvent)).toEqual({ lastUsed: chosenEffort, pending: null })
    } finally {
      for (const root of roots) await root.fiber.dispose()
    }
    expect(modelSelectionProjectionDefinition.apply).toBe(original)
  })

  async function withPatchedProjection(run: () => void) {
    const ctx = new Context()
    try {
      new MemorySessionDataService(ctx)
      const projections = new SessionProjectionRegistry(ctx)
      installTavernModelSelectionCompat(ctx)
      await projections.register(modelSelectionProjectionDefinition)
      run()
    } finally {
      await ctx.fiber.dispose()
    }
  }

  it.each(mismatchedRequests)('通过布局通道使用%s时宿主投影保留显式待用档位', async (_label, header, usedEffort) => {
    await withPatchedProjection(() => {
      const { apply } = modelSelectionProjectionDefinition
      const state = apply({ lastUsed: null, pending: chosenEffort }, header as unknown as SessionEvent)
      expect(state).toEqual({
        lastUsed: { provider: 'deepseek-official', model: 'v4', ...(usedEffort ? { reasoningEffort: usedEffort } : {}) },
        pending: chosenEffort,
      })
      expect(apply(state, effortRequest('high') as unknown as SessionEvent)).toEqual({ lastUsed: chosenEffort, pending: null })
    })
  })

  it.each(['low', 'high'])('恢复旧快照时仅规范化布局通道，保留后来选择的档位（上次请求 %s）', async (effort) => {
    await withPatchedProjection(() => {
      const { stateSchema } = modelSelectionProjectionDefinition
      const raw = { lastUsed: { provider: 'tavern-deepseek', model: 'v4', reasoningEffort: effort }, pending: chosenEffort }
      const expected = { lastUsed: { ...raw.lastUsed, provider: 'deepseek-official' }, pending: chosenEffort }
      expect.soft(stateSchema.parse(raw)).toEqual(expected)
      expect(stateSchema.safeParse(raw)).toEqual({ success: true, data: expected })
    })
  })
})

it('旧版 controller 遇到适配器默认档位时不消耗显式待用档位', async () => {
  const ctx = new Context()
  try {
    const session = { id: 'session-default-effort' }
    const agent = { session }
    const consumeSelection = vi.fn(() => false)
    const consume = vi.fn()
    ctx.provide('agents', { get: () => agent })
    ctx.provide('sessionController' as never, { agents: { consumeSelection, selections: new Map([[agent, { current: chosenEffort, consume }]]) } })
    installTavernModelSelectionCompat(ctx)
    ctx.emit('session/event', session as never, effortRequest('high', true) as never)
    expect.soft(consumeSelection).toHaveBeenCalledWith(agent, 'deepseek-official', 'v4', undefined)
    expect(consume).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})

it('安装 Tavern 请求兼容时不改变其它会话的模型选择，也不覆盖首轮前已选择的模型', async () => {
  type Selection = { provider: string; model: string }
  class Model {
    state: { pending: Selection | null; lastUsed: Selection | null }
    readonly calls: Selection[] = []
    readonly session = { ownEvents: () => [] }
    constructor(readonly options: Selection, pending: Selection | null, lastUsed: Selection | null) {
      this.state = { pending, lastUsed }
    }
    readState() { return this.state }
    current() { return this.state.pending ?? this.state.lastUsed ?? this.options }
    select(selection: Selection) { this.calls.push(selection); this.state.pending = selection }
  }
  class Machine {
    readonly requestHeaderLogged = false
    readonly dispatch = { waterfall: async () => ({ provider: 'unused', model: 'unused' }) }
    readonly session = { snapshotEvents: () => [] }
    constructor(readonly options: Selection, readonly model: Model) {}
    async preStep() { return { kind: 'enter', selection: this.model.current() } }
  }
  const defaults = { provider: 'factory', model: 'default' }
  const chosen = { provider: 'factory', model: 'chosen' }
  const inherited = { provider: 'factory', model: 'inherited' }
  const tavern = new Machine(defaults, new Model(defaults, chosen, null))
  const other = new Machine(defaults, new Model(defaults, null, inherited))

  ensureAgentRequestSelectionSync(tavern)
  expect(other.model.current()).toEqual(inherited)
  expect((await other.preStep()).selection).toEqual(inherited)
  expect(other.model.calls).toEqual([])
  expect((await tavern.preStep()).selection).toEqual(chosen)
  expect(tavern.model.calls).toEqual([])
})
