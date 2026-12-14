/**
 * 测试用宿主会话工厂。独立日志在内存中重放，进入宿主的会话交给真实 Store
 * 发布。AgentLoop 走宿主的持久化服务，以便有 JSONL 后端的测试覆盖实际读写。
 */
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService, replaySessionFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'
import { Session as HostSession, SessionStore as HostStore } from '@deepseek-ai/dsh-session-store'
import { buildSessionHeader, checkSessionLog, type Session as SessionType, type SessionEvent, type SessionHeader,
  type SessionHeaderMeta, type SessionId, type SessionLogOffset, type SessionMessageProjection, type SessionSeedEventState } from '@deepseek-ai/dsh-session'
import { afterAll } from 'vitest'

let memory: Context | undefined
function inMemory(): Context {
  if (!memory) {
    memory = new Context()
    new MemorySessionDataService(memory)
    new HostStore(memory)
  }
  return memory
}
afterAll(async () => {
  await memory?.fiber.dispose()
  memory = undefined
})

export type Session = SessionType
export const Session = {
  forContext(ctx: Context, id: SessionId, seed?: readonly SessionEvent[]): Session {
    return this.create(id, seed, undefined, undefined, undefined, ctx)
  },
  create(id: SessionId, seed?: readonly SessionEvent[], header?: SessionHeader, inherited?: SessionLogOffset,
    projections?: readonly SessionMessageProjection[], ctx = inMemory()): Session {
    const log = checkSessionLog(id, header, seed, inherited, 'snapshot')
    return HostSession.fromData(new ArraySessionData(log, ctx.sessionData), { mode: 'create', projections })
  },
  fromRestore(id: SessionId, events: readonly SessionEvent[], header: SessionHeader, inheritedEventCount: SessionLogOffset,
    eventState: SessionSeedEventState, projections?: readonly SessionMessageProjection[]): Session {
    return replaySessionFixture(inMemory(), { id, events, header, inheritedEventCount, eventState, projections })
  },
}

export class SessionStore extends HostStore {
  constructor(ctx: Context) {
    if (!ctx.get('sessionData')) new PersistedSessionDataService(ctx)
    super(ctx)
  }
}

interface FixtureOptions {
  meta?: SessionHeaderMeta
  seed?: readonly SessionEvent[]
  inheritedEventCount?: SessionLogOffset
}
export function prepareSession(ctx: Context, id: SessionId, options: FixtureOptions = {}): Session {
  const log = checkSessionLog(id, buildSessionHeader(id, options.meta), options.seed, options.inheritedEventCount, 'snapshot')
  return ctx.sessions.prepare(new ArraySessionData(log, ctx.sessionData), { mode: 'create' })
}
export function createSession(ctx: Context, id: SessionId, options?: FixtureOptions): Session {
  const session = prepareSession(ctx, id, options)
  ctx.effect(function* () {
    yield ctx.sessions.enter(session)
    ctx.sessions.announce(session)
  }, 'test.createSession()')
  return session
}
