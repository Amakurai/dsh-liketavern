/** 兼容宿主拆分前后的脱离态会话、消息表层折叠和迁移日志校验。缺失能力只阻止依赖它的操作。 */
import * as sessionApi from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader, SessionId, SessionLogOffset, SessionMessageProjection, SessionSeq, SurfaceFoldResult } from '@deepseek-ai/dsh-session'
import type { SessionDataService } from '@deepseek-ai/dsh-session-data'

type CreateDetachedSession = (id: SessionId, seed?: readonly SessionEvent[], service?: SessionDataService) => Session
type ValidateHistorySeed = (id: SessionId, seed: readonly SessionEvent[]) => void
type FoldSurface = (events: readonly SessionEvent[]) => SurfaceFoldResult
type ValidateArchiveLog = (header: SessionHeader, events: readonly SessionEvent[], inherited: SessionLogOffset,
  projections: readonly SessionMessageProjection[]) => void

interface CheckedSessionLog {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  readonly events: SessionEvent[]
}

interface SessionApi {
  Session?: {
    create?(id: SessionId, seed?: readonly SessionEvent[]): Session
    fromRestore?(id: SessionId, events: readonly SessionEvent[], header: SessionHeader, inherited: SessionLogOffset,
      mode: 'shared-frozen', projections: readonly SessionMessageProjection[]): Session
  }
  SessionStore?: {
    prototype: { fork?(source: Session | SessionId, boundary?: SessionSeq, childSessionId?: SessionId): Session }
  }
  foldSurface?: FoldSurface
  buildSessionHeader?(id: SessionId): SessionHeader
  checkSessionLog?(id: SessionId, header: SessionHeader, seed: readonly SessionEvent[] | undefined,
    inherited: undefined, mode: 'snapshot'): CheckedSessionLog
}

type SessionData = Pick<Session, 'header' | 'inheritedEventCount' | 'snapshotEvents'>
interface StoreApi {
  Session?: { fromData(data: SessionData, options: { mode: 'create' }): Session }
  foldSurface?: FoldSurface
  validateSessionLog?(header: SessionHeader, events: readonly SessionEvent[], inherited?: SessionLogOffset,
    eventState?: 'shared-frozen' | 'snapshot', projections?: readonly SessionMessageProjection[]): void
}
interface DataApi { ArraySessionData?: new (log: CheckedSessionLog, service?: SessionDataService) => SessionData }

/** 旧宿主没有拆出的两个包。分别探测，避免仅缺数据构造器时连导入校验也不可用。 */
export async function loadSessionFactories(api: SessionApi, load: (name: string) => Promise<unknown> = name => import(name)): Promise<{
  createDetachedSession: CreateDetachedSession
  validateHistorySeed: ValidateHistorySeed
  foldSurface: FoldSurface
  validateArchiveLog: ValidateArchiveLog
}> {
  const { Session, buildSessionHeader, checkSessionLog } = api
  const needsData = typeof Session?.create !== 'function'
  const needsStore = needsData || typeof Session?.fromRestore !== 'function' || typeof api.foldSurface !== 'function'
  async function optional<T>(name: string): Promise<T | undefined> {
    try { return await load(name) as T } catch { return undefined }
  }
  const [store, data] = await Promise.all([
    needsStore ? optional<StoreApi>('@deepseek-ai/dsh-session-store') : undefined,
    needsData ? optional<DataApi>('@deepseek-ai/dsh-session-data') : undefined,
  ])
  const fold = typeof api.foldSurface === 'function' ? api.foldSurface : store?.foldSurface
  return {
    createDetachedSession(id, seed, service) {
      if (typeof Session?.create === 'function') return Session.create(id, seed)
      if (typeof buildSessionHeader !== 'function' || typeof checkSessionLog !== 'function'
        || typeof data?.ArraySessionData !== 'function' || typeof store?.Session?.fromData !== 'function') {
        throw new Error('当前宿主无法创建脱离态会话，不能准备开场白或编辑历史')
      }
      const log = checkSessionLog(id, buildSessionHeader(id), seed, undefined, 'snapshot')
      // 0.3 的数据对象通过绑定服务读取状态。独立 seed 只重放表层，不发布或持久化。
      return store.Session.fromData(new data.ArraySessionData(log, service), { mode: 'create' })
    },
    validateHistorySeed(id, seed) {
      if (typeof Session?.create === 'function') {
        Session.create(id, seed)
        return
      }
      // 编辑只需重放并校验日志。0.3 的 ArraySessionData 要求绑定服务，无须为校验虚构服务。
      if (typeof buildSessionHeader !== 'function' || typeof store?.validateSessionLog !== 'function') {
        throw new Error('当前宿主无法校验编辑后的会话，不能发布历史分支')
      }
      store.validateSessionLog(buildSessionHeader(id), seed, undefined, 'snapshot')
    },
    foldSurface(events) {
      if (typeof fold !== 'function') throw new Error('当前宿主无法重放消息表层，不能定位历史消息')
      return fold(events)
    },
    validateArchiveLog(header, events, inherited, projections) {
      // 迁移解析已经独占事件副本。两代接口均按恢复模式检查，校验失败不能换另一条路径重试。
      if (typeof Session?.fromRestore === 'function') {
        Session.fromRestore(header.id, events, header, inherited, 'shared-frozen', projections)
        return
      }
      if (typeof store?.validateSessionLog !== 'function') throw new Error('当前宿主无法校验会话日志，已停止导入')
      store.validateSessionLog(header, events, inherited, 'shared-frozen', projections)
    },
  }
}

export const legacySessionStore = (sessionApi as SessionApi).SessionStore
export const { createDetachedSession, validateHistorySeed, foldSurface, validateArchiveLog } = await loadSessionFactories(sessionApi)
