import * as sessionApi from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionId, SessionLogOffset, SessionMessageProjection, SurfaceFoldResult } from '@deepseek-ai/dsh-session'

type CreateDetachedSession = (id: SessionId, seed?: readonly SessionEvent[]) => Session
type FoldSurface = (events: readonly SessionEvent[]) => SurfaceFoldResult
type ValidateArchiveLog = (header: SessionHeader, events: readonly SessionEvent[], inherited: SessionLogOffset,
  projections: readonly SessionMessageProjection[]) => void

interface CheckedSessionLog {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  readonly events: SessionEvent[]
}

const legacy = sessionApi as {
  Session?: {
    create: CreateDetachedSession
    fromRestore(id: SessionId, events: readonly SessionEvent[], header: SessionHeader, inherited: SessionLogOffset,
      eventState: 'shared-frozen', projections: readonly SessionMessageProjection[]): Session
  }
  SessionStore?: { prototype: object }
  foldSurface?: FoldSurface
}

async function loadSessionFactories(): Promise<{
  createDetachedSession: CreateDetachedSession
  foldSurface: FoldSurface
  validateArchiveLog: ValidateArchiveLog
}> {
  if (typeof legacy.Session?.create === 'function' && legacy.foldSurface) {
    const Session = legacy.Session
    return {
      createDetachedSession: Session.create.bind(Session),
      foldSurface: legacy.foldSurface,
      validateArchiveLog: (header, events, inherited, projections) => {
        Session.fromRestore(header.id, events, header, inherited, 'shared-frozen', projections)
      },
    }
  }

  const { buildSessionHeader, checkSessionLog } = sessionApi as typeof sessionApi & {
    buildSessionHeader(id: SessionId): SessionHeader
    checkSessionLog(id: SessionId, header: SessionHeader, seed: readonly SessionEvent[] | undefined, inherited: undefined, mode: 'snapshot'): CheckedSessionLog
  }
  // 旧宿主没有这两个包；只在拆分 Session 实现的宿主中解析。
  const storePackage = '@deepseek-ai/dsh-session-store'
  const dataPackage = '@deepseek-ai/dsh-session-data'
  type SessionData = Pick<Session, 'header' | 'inheritedEventCount' | 'snapshotEvents'>
  const [storeApi, { ArraySessionData }] = await Promise.all([
    import(storePackage) as Promise<{
      Session: { fromData(data: SessionData, options: { mode: 'create' }): Session }
      foldSurface: FoldSurface
      validateSessionLog(header: SessionHeader, events: readonly SessionEvent[], inherited: SessionLogOffset,
        eventState: undefined, projections: readonly SessionMessageProjection[]): void
    }>,
    import(dataPackage) as Promise<{ ArraySessionData: new (log: CheckedSessionLog) => SessionData }>,
  ])

  return {
    createDetachedSession(id, seed) {
      const log = checkSessionLog(id, buildSessionHeader(id), seed, undefined, 'snapshot')
      return storeApi.Session.fromData(new ArraySessionData(log), { mode: 'create' })
    },
    foldSurface: storeApi.foldSurface,
    validateArchiveLog: (header, events, inherited, projections) => {
      storeApi.validateSessionLog(header, events, inherited, undefined, projections)
    },
  }
}

export const legacySessionStore = legacy.SessionStore
export const { createDetachedSession, foldSurface, validateArchiveLog } = await loadSessionFactories()
