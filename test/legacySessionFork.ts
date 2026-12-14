/** 复现旧 SessionStore.fork 不带 parentSession 的行为，让实际的来源追踪器记录成功分支。 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { buildForkSeed, SessionId, SessionLogOffset, type Session, type SessionSeq } from '@deepseek-ai/dsh-session'
import { installSessionForkTracking } from '../src/node/sessionArchiveSnapshot.js'
import { createSession } from './hostSessionFixture.js'

class LegacySessionStore {
  constructor(private readonly ctx: Context) {}
  fork(source: Session | SessionId, boundary?: SessionSeq, id = SessionId('session-' + randomUUID())): Session {
    const session = typeof source === 'string' ? this.ctx.sessions.get(source) : source
    if (!session) throw new Error('测试来源会话不存在')
    const events = session.snapshotEvents()
    const end = boundary ?? events.at(-1)?.seq
    return createSession(this.ctx, id, {
      seed: end === undefined ? [] : buildForkSeed(events, end),
      inheritedEventCount: SessionLogOffset(end === undefined ? 0 : end + 1),
      meta: { cwd: session.header.cwd, isSeeded: true },
    })
  }
}
installSessionForkTracking(LegacySessionStore)

export function legacyFork(ctx: Context, ...args: Parameters<LegacySessionStore['fork']>): Session {
  return new LegacySessionStore(ctx).fork(...args)
}
