/** 捕获宿主原生分支请求的确切来源，在宿主创建子会话之前持久化插件侧来源凭据。 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { symbols, type Context } from '@deepseek-ai/cordis'
import { isTavernPresetId } from '../core/tavernMode.js'
import { guardPhase } from './hostCompat.js'
import { deleteHostForkIdentity, writeHostForkIdentity } from './hostForkIdentity.js'
import type { TavernPaths } from './paths.js'
import { forkedSessionParents } from './sessionArchiveSnapshot.js'
import { isTavernRuntimeSession } from './tavernSession.js'
import { SessionId } from '@deepseek-ai/dsh-session'

interface HostMethods {
  fork(request: unknown): unknown
}

interface AgentMethods {
  create?(options: unknown): unknown
  createFromData?(data: unknown, options: unknown): unknown
}

interface ForkCapture {
  parentId: string
  atSeq: number | undefined
  active: boolean
  used: boolean
}

/** ctx.get() 返回 traceable Proxy；恢复宿主方法时必须落到其底层 Service 实例，plain object 原样返回。 */
function unwrapService<T extends object>(service: T): T {
  const original = (service as unknown as Record<PropertyKey, unknown>)[symbols.original]
  return (original && typeof original === 'object' ? original : service) as T
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/** createFromData 接管 data 句柄；未转交给宿主前若提前拒绝，须先释放写句柄避免泄漏。 */
function closeSessionData(data: unknown): Promise<void> {
  if (!data || typeof data !== 'object') return Promise.resolve()
  const close = (data as { close?: unknown }).close
  if (typeof close !== 'function') return Promise.resolve()
  return Promise.resolve().then(() => Reflect.apply(close, data, [])).then(() => undefined, () => undefined)
}

/** 只包装当前服务实例；并发分支各用独立异步上下文，来源仅记录在插件状态中。 */
export function captureHostForkRequests(controller: HostMethods, agents: AgentMethods, sourceIsTavern: (id: string) => boolean,
  saveIdentity: (childId: string, parentId: string, prefix: readonly unknown[]) => Promise<void>,
  deleteIdentity?: (childId: string) => Promise<void>): () => void {
  const context = new AsyncLocalStorage<ForkCapture>()
  // 包装和恢复都直接操作底层 Service 实例；traceable Proxy 每次读取都是新包装，引用比较恒不等。
  const serviceController = unwrapService(controller), serviceAgents = unwrapService(agents)
  const originalFork = serviceController.fork
  const originalCreate = typeof serviceAgents.create === 'function' ? serviceAgents.create : undefined
  const originalCreateFromData = typeof serviceAgents.createFromData === 'function' ? serviceAgents.createFromData : undefined

  const persistAndInvoke = (
    childId: string,
    parentId: string,
    prefix: readonly unknown[],
    invoke: () => unknown,
    onSaveError?: () => Promise<void>,
  ): Promise<unknown> => saveIdentity(childId, parentId, prefix).then(async () => {
    forkedSessionParents.set(childId, SessionId(parentId))
    try {
      return await invoke()
    } catch (error) {
      // 宿主创建事务失败时清理本次写入的来源记录；deleteIdentity 失败不能掩盖原始创建错误。
      forkedSessionParents.delete(childId)
      await deleteIdentity?.(childId).catch(() => {})
      throw error
    }
  }, async error => {
    if (onSaveError) await onSaveError()
    throw error
  })

  const create = originalCreate ? function (this: unknown, options: unknown): unknown {
    const capture = context.getStore()
    if (!capture?.active || capture.used || !isObjectRecord(options)) {
      return Reflect.apply(originalCreate, this, [options])
    }
    const meta = options.meta
    if (!isObjectRecord(meta)) return Reflect.apply(originalCreate, this, [options])
    const count = options.inheritedEventCount
    const preset = typeof meta.agentPreset === 'string' ? meta.agentPreset : undefined
    if (meta.isSeeded !== true || !Array.isArray(options.seed) || !Number.isSafeInteger(count) || (count as number) <= 0
      || (count as number) > options.seed.length || typeof options.sessionId !== 'string' || !options.sessionId
      || (capture.atSeq !== undefined && count !== capture.atSeq + 1)
      || !(preset === undefined ? sourceIsTavern(capture.parentId) : isTavernPresetId(preset))) {
      return Reflect.apply(originalCreate, this, [options])
    }
    if (meta.parentSession !== undefined && meta.parentSession !== capture.parentId) {
      throw new Error('宿主分支请求与子会话的来源身份不一致')
    }
    capture.used = true
    // 旧宿主已持久化正确父身份；保留它自己的创建时序，不增加额外写入。
    if (meta.parentSession === capture.parentId) return Reflect.apply(originalCreate, this, [options])
    const childId = options.sessionId, prefix = options.seed.slice(0, count as number)
    return persistAndInvoke(childId, capture.parentId, prefix, () => Reflect.apply(originalCreate, this, [options]))
  } : undefined

  const createFromData = originalCreateFromData ? function (this: unknown, data: unknown, options: unknown): unknown {
    const capture = context.getStore()
    if (!capture?.active || capture.used || !isObjectRecord(data) || !isObjectRecord(options) || options.mode !== 'create') {
      return Reflect.apply(originalCreateFromData, this, [data, options])
    }
    const header = data.header, snapshotEvents = data.snapshotEvents
    if (!isObjectRecord(header) || typeof snapshotEvents !== 'function') {
      return Reflect.apply(originalCreateFromData, this, [data, options])
    }
    const count = data.inheritedEventCount, childId = header.id
    const preset = typeof header.agentPreset === 'string' ? header.agentPreset : undefined
    if (header.isSeeded !== true || !Number.isSafeInteger(count) || (count as number) <= 0
      || typeof childId !== 'string' || !childId
      || (capture.atSeq !== undefined && count !== capture.atSeq + 1)
      || !(preset === undefined ? sourceIsTavern(capture.parentId) : isTavernPresetId(preset))) {
      return Reflect.apply(originalCreateFromData, this, [data, options])
    }
    const events = Reflect.apply(snapshotEvents, data, [])
    if (!Array.isArray(events) || (count as number) > events.length) {
      return Reflect.apply(originalCreateFromData, this, [data, options])
    }
    if (header.parentSession !== undefined && header.parentSession !== capture.parentId) {
      return closeSessionData(data).then(() => {
        throw new Error('宿主分支请求与子会话的来源身份不一致')
      })
    }
    capture.used = true
    // 宿主已持久化正确父身份（如旧宿主或 side 分支）；保留宿主原有创建时序，不增加额外写入。
    if (header.parentSession === capture.parentId) return Reflect.apply(originalCreateFromData, this, [data, options])
    const prefix = events.slice(0, count as number)
    return persistAndInvoke(
      childId,
      capture.parentId,
      prefix,
      () => Reflect.apply(originalCreateFromData, this, [data, options]),
      () => closeSessionData(data),
    )
  } : undefined

  const fork = function (this: unknown, request: unknown): unknown {
    if (!isObjectRecord(request)) return Reflect.apply(originalFork, this, [request])
    if (typeof request.sessionId !== 'string' || !request.sessionId) return Reflect.apply(originalFork, this, [request])
    const atSeq = typeof request.atSeq === 'number' && Number.isSafeInteger(request.atSeq) && request.atSeq >= 0 ? request.atSeq : undefined
    const capture: ForkCapture = { parentId: request.sessionId, atSeq, active: true, used: false }
    return context.run(capture, async () => {
      try { return await Reflect.apply(originalFork, this, [request]) }
      finally { capture.active = false }
    })
  }
  try {
    if (create) serviceAgents.create = create
    if (createFromData) serviceAgents.createFromData = createFromData
    serviceController.fork = fork
  } catch (error) {
    if (create && serviceAgents.create === create) serviceAgents.create = originalCreate
    if (createFromData && serviceAgents.createFromData === createFromData) serviceAgents.createFromData = originalCreateFromData
    if (serviceController.fork === fork) serviceController.fork = originalFork
    throw error
  }
  return () => {
    if (create && serviceAgents.create === create) serviceAgents.create = originalCreate
    if (createFromData && serviceAgents.createFromData === createFromData) serviceAgents.createFromData = originalCreateFromData
    if (serviceController.fork === fork) serviceController.fork = originalFork
    context.disable()
  }
}

/** sessionController 可晚于插件出现或替换；注入子作用域负责安装与卸载。 */
export function installHostForkCapture(ctx: Context, paths: TavernPaths): void {
  void ctx.inject(['sessionController', 'agents'], scope => {
    guardPhase(scope, '宿主分支身份追踪', () => {
      const controller = scope.get('sessionController') as HostMethods | undefined
      const agents = scope.get('agents') as AgentMethods | undefined
      if (typeof controller?.fork !== 'function'
        || (typeof agents?.create !== 'function' && typeof agents?.createFromData !== 'function')) {
        throw new Error('缺少宿主分支或会话创建接口，无法确认来源的分支将被拒绝')
      }
      scope.effect(() => captureHostForkRequests(controller, agents, id => {
        try {
          const sessions = scope.get('sessions') as Pick<Context['sessions'], 'get'> | undefined
          const session = sessions?.get(id as Parameters<Context['sessions']['get']>[0])
          return session ? isTavernRuntimeSession(scope, session) : false
        } catch { return false }
      }, (childId, parentId, prefix) => writeHostForkIdentity(paths, childId, parentId, prefix),
      childId => deleteHostForkIdentity(paths, childId)), 'dsh-tavern host fork capture')
    })
  })
}
