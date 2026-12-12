/** 宿主分支请求的身份捕获：普通会话、服务生命周期和冲突来源均不得串改。 */
import { Context, Service } from '@deepseek-ai/cordis'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { captureHostForkRequests, installHostForkCapture } from '../src/node/hostForkCapture.js'

const contexts: Context[] = []
const roots: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

it('只记录匹配当前请求的 Tavern 子会话来源，保持普通创建和原始参数不变', async () => {
  const seen: Array<Record<string, unknown>> = []
  const agents = { async create(options: unknown) { seen.push(options as Record<string, unknown>); return options } }
  const input = { sessionId: 'session-child', seed: [1, 2, 3, 4], inheritedEventCount: 4, meta: { isSeeded: true, agentPreset: 'tavern' } }
  const controller = { async fork(_request: unknown) {
    await agents.create({ seed: [1], inheritedEventCount: 1, meta: { isSeeded: true, agentPreset: 'default' } })
    return agents.create(input)
  } }
  const originalCreate = agents.create, originalFork = controller.fork
  const saved: unknown[] = []
  const dispose = captureHostForkRequests(controller, agents, () => false, async (...args) => { saved.push(args) })
  try {
    await controller.fork({ sessionId: 'session-source', atSeq: 3 })
    expect(seen[0]?.meta).toEqual({ isSeeded: true, agentPreset: 'default' })
    expect(seen[1]?.meta).toEqual({ isSeeded: true, agentPreset: 'tavern' })
    expect(saved).toEqual([['session-child', 'session-source', [1, 2, 3, 4]]])
    expect(input.meta).toEqual({ isSeeded: true, agentPreset: 'tavern' })
  } finally { dispose() }
  expect(agents.create).toBe(originalCreate)
  expect(controller.fork).toBe(originalFork)
})

it('请求来源和现有子会话来源冲突时拒绝创建', async () => {
  const agents = { create: vi.fn(async (_options: unknown) => undefined) }
  const create = agents.create
  const controller = { async fork(_request: unknown) {
    return agents.create({ sessionId: 'session-child-conflict', seed: [1], inheritedEventCount: 1,
      meta: { isSeeded: true, agentPreset: 'tavern', parentSession: 'session-other' } })
  } }
  const dispose = captureHostForkRequests(controller, agents, () => false, async () => {})
  try {
    await expect(controller.fork({ sessionId: 'session-source' })).rejects.toThrow('来源身份不一致')
    expect(create).not.toHaveBeenCalled()
  } finally { dispose() }
})

it('旧宿主已提供正确父身份时保留原参数与创建时序', async () => {
  const input = { sessionId: 'session-legacy-child', seed: [1], inheritedEventCount: 1,
    meta: { isSeeded: true, agentPreset: 'tavern', parentSession: 'session-source' } }
  const create = vi.fn(async (options: unknown) => options), agents = { create }
  const controller = { async fork(_request: unknown) { return agents.create(input) } }
  const save = vi.fn(async () => {})
  const dispose = captureHostForkRequests(controller, agents, () => false, save)
  try {
    expect(await controller.fork({ sessionId: 'session-source' })).toBe(input)
    expect(create).toHaveBeenCalledWith(input)
    expect(save).not.toHaveBeenCalled()
  } finally { dispose() }
})

it('宿主分支服务晚于插件出现时仍安装追踪，卸载时恢复原方法', async () => {
  const ctx = new Context(); contexts.push(ctx)
  const root = await mkdtemp(join(tmpdir(), 'tavern-fork-capture-')); roots.push(root)
  const agents = { async create(options: unknown) { return options } }
  const controller = { async fork(_request: unknown) {
    return agents.create({ sessionId: 'session-late-child', seed: [1], inheritedEventCount: 1, meta: { isSeeded: true, agentPreset: 'tavern' } })
  } }
  const originalFork = controller.fork, originalCreate = agents.create
  Reflect.apply(ctx.provide, ctx, ['agents', agents])
  installHostForkCapture(ctx, { root } as Parameters<typeof installHostForkCapture>[1])
  Reflect.apply(ctx.provide, ctx, ['sessionController', controller])
  await vi.waitFor(() => expect(controller.fork).not.toBe(originalFork))
  const result = await controller.fork({ sessionId: 'session-late' }) as { meta: { parentSession?: string } }
  expect(result.meta.parentSession).toBeUndefined()
  const files = await readdir(join(root, 'state', 'host-fork-identities'))
  expect(files).toHaveLength(1)
  expect(JSON.parse(await readFile(join(root, 'state', 'host-fork-identities', files[0]!), 'utf8'))).toMatchObject({
    sessionId: 'session-late-child', parentId: 'session-late', inheritedCount: 1,
  })
  await ctx.fiber.dispose(); contexts.pop()
  expect(controller.fork).toBe(originalFork)
  expect(agents.create).toBe(originalCreate)
})

it('来源记录写入失败时不创建宿主子会话', async () => {
  const create = vi.fn(async (_options: unknown) => undefined), agents = { create }
  const controller = { async fork(_request: unknown) {
    return agents.create({ sessionId: 'session-unwritten', seed: [1], inheritedEventCount: 1,
      meta: { isSeeded: true, agentPreset: 'tavern' } })
  } }
  const dispose = captureHostForkRequests(controller, agents, () => false, async () => { throw new Error('identity write failed') })
  try {
    await expect(controller.fork({ sessionId: 'session-source' })).rejects.toThrow('identity write failed')
    expect(create).not.toHaveBeenCalled()
  } finally { dispose() }
})

it('宿主创建失败时清理本次来源记录，不留下孤儿身份', async () => {
  const agents = { create: vi.fn(async (_options: unknown): Promise<unknown> => { throw new Error('host create failed') }) }
  const controller = { async fork(_request: unknown) {
    return agents.create({ sessionId: 'session-orphan', seed: [1], inheritedEventCount: 1,
      meta: { isSeeded: true, agentPreset: 'tavern' } })
  } }
  const deleteIdentity = vi.fn(async (_childId: string) => {})
  const dispose = captureHostForkRequests(controller, agents, () => false, async () => {}, deleteIdentity)
  try {
    await expect(controller.fork({ sessionId: 'session-source' })).rejects.toThrow('host create failed')
    expect(deleteIdentity).toHaveBeenCalledWith('session-orphan')
  } finally { dispose() }
})

it('真实 Cordis Service 上卸载时恢复被包装的宿主方法', async () => {
  const ctx = new Context(); contexts.push(ctx)
  const root = await mkdtemp(join(tmpdir(), 'tavern-fork-capture-service-')); roots.push(root)
  class TestAgents extends Service {
    constructor(ctx: Context) { super(ctx, 'agents') }
    async create(options: unknown) { return options }
  }
  class TestController extends Service {
    constructor(ctx: Context) { super(ctx, 'sessionController') }
    async fork(request: unknown) { return request }
  }
  const agents = new TestAgents(ctx), controller = new TestController(ctx)
  const originalCreate = agents.create, originalFork = controller.fork
  installHostForkCapture(ctx, { root } as Parameters<typeof installHostForkCapture>[1])
  await vi.waitFor(() => {
    expect(agents.create).not.toBe(originalCreate)
    expect(controller.fork).not.toBe(originalFork)
  })
  await ctx.fiber.dispose(); contexts.pop()
  expect(agents.create).toBe(originalCreate)
  expect(controller.fork).toBe(originalFork)
})

function makeSessionData(
  header: Record<string, unknown>,
  events: readonly unknown[],
  inheritedEventCount: number,
  close = vi.fn(async () => {}),
) {
  return {
    header,
    inheritedEventCount,
    snapshotEvents: () => Object.freeze([...events]),
    close,
  }
}

it('新宿主 createFromData 路径只记录匹配请求的 Tavern 子会话来源，忽略 restore 和普通预设', async () => {
  const seen: Array<{ data: unknown; options: unknown }> = []
  const agents = {
    async createFromData(data: unknown, options: unknown) {
      seen.push({ data, options })
      return { data, options }
    },
  }
  const restoreData = makeSessionData({ id: 'session-restored', isSeeded: true, agentPreset: 'tavern' }, [1, 2, 3, 4], 4)
  const defaultData = makeSessionData({ id: 'session-default', isSeeded: true, agentPreset: 'default' }, [1, 2, 3, 4], 4)
  const childData = makeSessionData({ id: 'session-child-data', isSeeded: true, agentPreset: 'tavern' }, [1, 2, 3, 4, { type: 'session/end-seed' }], 4)
  const controller = {
    async fork(_request: unknown) {
      await agents.createFromData(restoreData, { mode: 'restore' })
      await agents.createFromData(defaultData, { mode: 'create' })
      return agents.createFromData(childData, { mode: 'create', agentOptions: { provider: 'deepseek', model: 'deepseek-chat' } })
    },
  }
  const originalCreateFromData = agents.createFromData, originalFork = controller.fork
  const saved: unknown[] = []
  const dispose = captureHostForkRequests(controller, agents, () => false, async (...args) => { saved.push(args) })
  try {
    await controller.fork({ sessionId: 'session-source', atSeq: 3 })
    expect(seen).toHaveLength(3)
    expect(saved).toEqual([['session-child-data', 'session-source', [1, 2, 3, 4]]])
    expect(childData.header).toEqual({ id: 'session-child-data', isSeeded: true, agentPreset: 'tavern' })
  } finally { dispose() }
  expect(agents.createFromData).toBe(originalCreateFromData)
  expect(controller.fork).toBe(originalFork)
})

it('createFromData 来源冲突时关闭 data 写句柄并拒绝创建', async () => {
  const createFromData = vi.fn(async (_data: unknown, _options: unknown) => undefined)
  const agents = { createFromData }
  const close = vi.fn(async () => {})
  const childData = makeSessionData({ id: 'session-conflict', isSeeded: true, agentPreset: 'tavern', parentSession: 'session-other' }, [1], 1, close)
  const controller = { async fork(_request: unknown) { return agents.createFromData(childData, { mode: 'create' }) } }
  const dispose = captureHostForkRequests(controller, agents, () => false, async () => {})
  try {
    await expect(controller.fork({ sessionId: 'session-source' })).rejects.toThrow('来源身份不一致')
    expect(close).toHaveBeenCalledTimes(1)
    expect(createFromData).not.toHaveBeenCalled()
  } finally { dispose() }
})

it('createFromData 已带正确 parentSession（如 side 分支）时直接透传不重复写入', async () => {
  const createFromData = vi.fn(async (data: unknown, options: unknown) => ({ data, options }))
  const agents = { createFromData }
  const childData = makeSessionData({ id: 'session-side', isSeeded: true, agentPreset: 'tavern', parentSession: 'session-source' }, [1], 1)
  const controller = { async fork(_request: unknown) { return agents.createFromData(childData, { mode: 'create' }) } }
  const save = vi.fn(async () => {})
  const dispose = captureHostForkRequests(controller, agents, () => false, save)
  try {
    await controller.fork({ sessionId: 'session-source' })
    expect(createFromData).toHaveBeenCalledWith(childData, { mode: 'create' })
    expect(save).not.toHaveBeenCalled()
  } finally { dispose() }
})

it.each(['读取异常', '前缀缺失'])('createFromData 读取继承历史失败时关闭写句柄且不发布无来源的分支（%s）', async mode => {
  const createFromData = vi.fn(async (_data: unknown, _options: unknown) => undefined)
  const agents = { createFromData }
  const childData = makeSessionData({ id: 'session-snapshot-fail', isSeeded: true, agentPreset: 'tavern' }, [], 1)
  if (mode === '读取异常') childData.snapshotEvents = () => { throw new Error('读取事件失败') }
  const controller = { async fork(_request: unknown) { return agents.createFromData(childData, { mode: 'create' }) } }
  const save = vi.fn(async () => {})
  const dispose = captureHostForkRequests(controller, agents, () => false, save)
  try {
    await expect(controller.fork({ sessionId: 'session-source' })).rejects.toThrow(mode === '读取异常' ? '读取事件失败' : '继承事件不完整')
    expect(childData.close).toHaveBeenCalledOnce()
    expect(save).not.toHaveBeenCalled()
    expect(createFromData).not.toHaveBeenCalled()
  } finally { dispose() }
})

it('createFromData 来源写入失败时关闭 data 写句柄且不调用宿主创建', async () => {
  const createFromData = vi.fn(async (_data: unknown, _options: unknown) => undefined)
  const agents = { createFromData }
  const close = vi.fn(async () => {})
  const childData = makeSessionData({ id: 'session-save-fail', isSeeded: true, agentPreset: 'tavern' }, [1], 1, close)
  const controller = { async fork(_request: unknown) { return agents.createFromData(childData, { mode: 'create' }) } }
  const dispose = captureHostForkRequests(controller, agents, () => false, async () => { throw new Error('identity write failed') })
  try {
    await expect(controller.fork({ sessionId: 'session-source' })).rejects.toThrow('identity write failed')
    expect(close).toHaveBeenCalledTimes(1)
    expect(createFromData).not.toHaveBeenCalled()
  } finally { dispose() }
})

it('createFromData 宿主创建失败时清理本次来源记录，不重复关闭已转交的 data', async () => {
  const agents = { createFromData: vi.fn(async (_data: unknown, _options: unknown): Promise<unknown> => { throw new Error('host createFromData failed') }) }
  const close = vi.fn(async () => {})
  const childData = makeSessionData({ id: 'session-orphan-data', isSeeded: true, agentPreset: 'tavern' }, [1], 1, close)
  const controller = { async fork(_request: unknown) { return agents.createFromData(childData, { mode: 'create' }) } }
  const deleteIdentity = vi.fn(async (_childId: string) => {})
  const dispose = captureHostForkRequests(controller, agents, () => false, async () => {}, deleteIdentity)
  try {
    await expect(controller.fork({ sessionId: 'session-source' })).rejects.toThrow('host createFromData failed')
    expect(deleteIdentity).toHaveBeenCalledWith('session-orphan-data')
    expect(close).not.toHaveBeenCalled()
  } finally { dispose() }
})

it('真实 Cordis Service 仅提供 createFromData 时仍安装追踪、写入凭据并干净卸载', async () => {
  const ctx = new Context(); contexts.push(ctx)
  const root = await mkdtemp(join(tmpdir(), 'tavern-fork-capture-data-service-')); roots.push(root)
  class TestAgents extends Service {
    constructor(ctx: Context) { super(ctx, 'agents') }
    async createFromData(data: unknown, options: unknown) { return { data, options } }
  }
  class TestController extends Service {
    constructor(ctx: Context) { super(ctx, 'sessionController') }
    async fork(_request: unknown) {
      const childData = makeSessionData({ id: 'session-service-child', isSeeded: true, agentPreset: 'tavern' }, [{ seq: 0 }, { seq: 1 }], 2)
      return (this.ctx.get('agents') as TestAgents).createFromData(childData, { mode: 'create' })
    }
  }
  const agents = new TestAgents(ctx), controller = new TestController(ctx)
  const originalCreateFromData = agents.createFromData, originalFork = controller.fork
  installHostForkCapture(ctx, { root } as Parameters<typeof installHostForkCapture>[1])
  await vi.waitFor(() => {
    expect(agents.createFromData).not.toBe(originalCreateFromData)
    expect(controller.fork).not.toBe(originalFork)
  })
  await controller.fork({ sessionId: 'session-service-parent', atSeq: 1 })
  const files = await readdir(join(root, 'state', 'host-fork-identities'))
  expect(files).toHaveLength(1)
  expect(JSON.parse(await readFile(join(root, 'state', 'host-fork-identities', files[0]!), 'utf8'))).toMatchObject({
    sessionId: 'session-service-child', parentId: 'session-service-parent', inheritedCount: 2,
  })
  await ctx.fiber.dispose(); contexts.pop()
  expect(agents.createFromData).toBe(originalCreateFromData)
  expect(controller.fork).toBe(originalFork)
})
