/** 宿主会话模块拆分兼容：旧版不解析新包，拆分版用独立数据构造脱离态会话，校验器缺失或拒绝时不得放行。 */
import { Session } from './hostSessionFixture.js'
import { foldSurface } from '@deepseek-ai/dsh-session-store'
import { SessionId, SessionLogOffset, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import { expect, it, vi } from 'vitest'
import { loadSessionFactories } from '../src/node/detachedSession.js'
import { appendGreetingTurn } from '../src/node/greetingSeed.js'

const baseline = { Session, foldSurface }

it('旧版直接创建开场白并验证历史，不解析任何拆分包', async () => {
  const load = vi.fn(async () => { throw new Error('旧宿主无拆分包') })
  const host = await loadSessionFactories(baseline, load)
  const session = host.createDetachedSession(SessionId('session-baseline'))
  appendGreetingTurn(session, '旧版开场白')
  const events = session.snapshotEvents()
  expect(host.foldSurface(events).nodes).toEqual(session.surface.nodes)
  host.validateArchiveLog(session.header, events, SessionLogOffset(0), [])
  host.validateHistorySeed(session.id, events)
  expect(() => host.validateHistorySeed(session.id, events.slice(1))).toThrow()
  expect(() => host.validateArchiveLog(session.header, events.slice(1), SessionLogOffset(0), [])).toThrow()
  expect(load).not.toHaveBeenCalled()
})

it('分离的编辑校验重放完整表层，无需为日志构造未绑定服务的数据对象，拒绝时原样失败', async () => {
  const session = Session.create(SessionId('session-standalone-validate'))
  appendGreetingTurn(session, '独立校验')
  const validate = vi.fn((..._args: unknown[]) => { throw new Error('拒绝不连续的编辑种子') })
  const host = await loadSessionFactories({ buildSessionHeader: () => session.header },
    async name => name.endsWith('-store') ? { validateSessionLog: validate } : {})
  const seed = session.snapshotEvents().slice(1)
  expect(() => host.validateHistorySeed(session.id, seed)).toThrow('拒绝不连续的编辑种子')
  expect(validate).toHaveBeenCalledExactlyOnceWith(session.header, seed, undefined, 'snapshot')
})

it('拆分版验证开场白与编辑种子后再移交数据，源消息不被追加或替换', async () => {
  class ArraySessionData {
    constructor(readonly log: { header: SessionHeader; events: SessionEvent[] }) {}
  }
  const fromData = vi.fn(({ log }: ArraySessionData, options: { mode: string }) => {
    expect(options.mode).toBe('create')
    return Session.create(log.header.id, log.events, log.header)
  })
  const host = await loadSessionFactories({
    buildSessionHeader: id => Session.create(id).header,
    checkSessionLog(id, header, seed, inherited, mode) {
      expect(mode).toBe('snapshot')
      Session.create(id, seed, header, inherited)
      return { header, events: structuredClone([...(seed ?? [])]), inheritedEventCount: SessionLogOffset(0) }
    },
  }, async name => {
    if (name === '@deepseek-ai/dsh-session-store') return { Session: { fromData }, foldSurface: baseline.foldSurface }
    if (name === '@deepseek-ai/dsh-session-data') return { ArraySessionData }
    throw new Error('未知宿主包')
  })
  const session = host.createDetachedSession(SessionId('session-split'))
  appendGreetingTurn(session, '拆分版开场白')
  const seed = session.snapshotEvents()
  const clone = host.createDetachedSession(SessionId('session-clone'), seed)
  expect(clone.deriveMessages()).toEqual(session.deriveMessages())
  expect(host.foldSurface(seed).nodes).toEqual(session.surface.nodes)
  expect(seed.at(-1)?.type).toBe('turn/end')
  expect(() => host.createDetachedSession(SessionId('session-gap'), seed.slice(1))).toThrow()
  expect(fromData).toHaveBeenCalledTimes(2)
})

it('只移除 fromRestore 时仍可导入，缺少校验器则拒绝，其他能力彼此独立', async () => {
  const session = Session.create(SessionId('session-partial'))
  const validateSessionLog = vi.fn()
  const api = { Session: { create: Session.create }, foldSurface: baseline.foldSurface }
  const load = vi.fn(async () => ({ validateSessionLog }))
  const host = await loadSessionFactories(api, load)
  host.validateArchiveLog(session.header, [], SessionLogOffset(0), [])
  expect(validateSessionLog).toHaveBeenCalledOnce()
  expect(load.mock.calls).toEqual([['@deepseek-ai/dsh-session-store']])
  const partial = await loadSessionFactories(api, async () => { throw new Error('缺少会话模块') })
  expect(() => partial.validateArchiveLog(session.header, [], SessionLogOffset(0), [])).toThrow('已停止导入')
  expect(partial.createDetachedSession(session.id).id).toBe(session.id)
  const missing = await loadSessionFactories({}, async () => { throw new Error('缺少会话模块') })
  expect(() => missing.validateHistorySeed(session.id, [])).toThrow('不能发布历史分支')
  expect(() => missing.createDetachedSession(session.id)).toThrow('无法创建脱离态会话')
  expect(() => missing.foldSurface([])).toThrow('无法重放')
})
