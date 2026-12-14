/** 开场白持久兼容：真实文件、Session/AgentLoop 与发布版迁移器验证首节点、首次输入和分支重载。 */
import { SessionStore } from './hostSessionFixture.js'
import { installAgentLoop } from './hostLoopFixture.js'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { AgentRegistry, type Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { createUserMessage, LlmAdapter, LlmRuntime, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionFormatArtifact, SessionFormatEvent, SessionFormatMigrationContext } from '@deepseek-ai/dsh-session-format'
import { createSessionFormatV3ToV4, RELEASED_V3_EVENT_TYPES, restoreReleasedV4Artifact } from '@deepseek-ai/dsh-session-format-v3-to-v4'
import { TavernState } from '../src/node/state.js'
import { resolveConfig } from '../src/node/config.js'
import { ensureGreeting, enterGreetingConversation, getGreetingSwipe, sessionPrefixEvents, swipeGreeting, timerOwnerAtTurn } from '../src/node/floors.js'
import { greetingTurnEvents } from '../src/node/greetingSeed.js'
import { reserveHelperMvuMaintenance } from '../src/node/helperMvuLifecycle.js'
import { WorkspaceFs } from '../src/state/workspaceFs.js'

let root: string, ctx: Context, state: TavernState, agent: Agent
const errors: unknown[] = []
beforeEach(async () => {
  errors.length = 0
  root = await mkdtemp(join(tmpdir(), 'tavern-greeting-migration-'))
  state = new TavernState({ root, characters: join(root, 'characters'), lorebooks: join(root, 'lorebooks'), presets: join(root, 'presets'), personas: join(root, 'personas'), regexDir: join(root, 'regex'), sessions: join(root, 'sessions') }, () => resolveConfig({}))
  await state.init()
  const { cardId } = await state.createCharacter('迁移测试')
  await state.saveCharacter(cardId, { firstMes: '开场白' })
  ctx = new Context()
  new SessionStore(ctx); new AgentRegistry(ctx); new SessionProjectionRegistry(ctx); new SystemPrompt(ctx, SystemPrompt.Config({}))
  agent = await (await installAgentLoop(ctx)).create(SessionId('session-greeting-migration'), { provider: 'factory', model: 'factory' })
  agent.session.append('agent-preset/selected', { agentPreset: 'tavern' })
  await state.saveBinding({ sessionId: agent.id, cardId, presetId: null, personaId: null, lorebookIds: [], characterLorebookId: null, greetingIndex: 0, interactiveCards: false, helperMvu: false, createdAt: new Date(0).toISOString() })
  class FactoryAdapter extends LlmAdapter {
    async *stream(): AsyncIterable<StreamChunk> {
      yield { type: 'text-delta', index: 0, text: '回复' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  new LlmRuntime(ctx).registerAdapter(['factory'], new FactoryAdapter())
  ctx.systemPrompt.section({ name: 'factory', order: 1, text: '真实宿主提示词与工具说明' })
  ctx.on('agent/request', async (_payload, next) => ({ ...await next(), provider: 'factory', model: 'factory' }))
  ctx.on('agent/error', ({ error }) => { errors.push(error) })
})
afterEach(async () => {
  agent.cancel({ kind: 'disposed' }, { keepInbox: true })
  await agent.whenIdle(); await state.waitForSessionTasks(agent.id); await ctx.fiber.dispose()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

/** 经磁盘 JSON 往返和发布版 v3→v4 迁移，不能仅用较宽松的 Session.create 冒充重载验证。 */
async function migrate(events: readonly unknown[], inheritedEventCount = 0): Promise<SessionFormatArtifact> {
  const path = join(root, 'factory-session.json')
  await writeFile(path, JSON.stringify({ header: { version: 3, id: agent.id, createdAt: 1, isSeeded: inheritedEventCount > 0, delegationDepth: 0 }, inheritedEventCount, events }))
  const source = JSON.parse(await readFile(path, 'utf8')) as SessionFormatArtifact
  const result: SessionFormatEvent[] = []
  const migration = createSessionFormatV3ToV4([])
  const header = migration.migrateHeader(source.header)
  const output: SessionFormatMigrationContext = { emitEvent: event => { result.push(event) }, emitRun: run => { result.push(...run.expand()) } }
  const stage = migration.createStage({ sourceHeader: source.header, targetHeader: header, sourceInheritedEventCount: source.inheritedEventCount, sourceKind: 'decoded' })
  for (const event of source.events) stage.transformEvent(event, output)
  return restoreReleasedV4Artifact({ header, inheritedEventCount: stage.finish(output), events: result }, RELEASED_V3_EVENT_TYPES)
}

it.each(['点击进入', '首条输入补偿', '切换开场白'] as const)('%s：开场白、真实生成、回退前缀均可迁移重载', async mode => {
  if (mode === '点击进入') expect(await enterGreetingConversation({ ctx, state }, agent.id)).toBe(true)
  if (mode === '切换开场白') {
    const handle = await ctx.agents.create({ sessionId: SessionId('session-greeting-swipe'), seed: greetingTurnEvents('另一个开场白'),
      agentOptions: { provider: 'factory', model: 'factory' } })
    agent = handle.agent
  }
  if (mode === '首条输入补偿') ctx.on('agent/inbox/inserted', ({ agent: source }) => {
    void state.enqueueSessionTask(source.id, () => ensureGreeting({ ctx, state }, source.id)).catch(error => errors.push(error))
    reserveHelperMvuMaintenance(state, source, error => errors.push(error))
  })
  else await migrate(agent.session.snapshotEvents())
  agent.followup(createUserMessage({ content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }))
  await agent.whenIdle(); await state.waitForSessionTasks(agent.id)
  expect(errors).toEqual([])
  const events = agent.session.snapshotEvents()
  expect(events.filter(e => e.type === 'turn/start').map(e => e.data.turn)).toEqual([1, 2])
  expect(events.filter(e => e.type === 'assistant/message')).toHaveLength(2)
  const head = agent.session.eventAt(agent.session.surface.nodes[0]!)
  expect(head.type).toBe('system/message')
  expect(JSON.stringify(head.data)).toContain('真实宿主提示词与工具说明')
  await migrate(events)
  const end = events.find(e => e.type === 'turn/end')!
  const prefix = sessionPrefixEvents(events, end.seq)
  const child = await ctx.agents.create({ sessionId: SessionId('session-greeting-rollback'), seed: prefix,
    inheritedEventCount: prefix.length as typeof agent.session.inheritedEventCount, meta: { isSeeded: true },
    agentOptions: { provider: 'factory', model: 'factory' } })
  await migrate(child.agent.session.snapshotEvents(), prefix.length)
  await child.dispose()
  // 重现旧顺序：删去首部占位系统消息，后续系统消息仍然存在；校验器必须识别此缺陷。
  const broken = events.filter(e => e.type !== 'system/message' || e.data.turn !== 1)
    .map((e, seq) => ({ ...e, seq, ...(e.type === 'system/message' ? { surfaceOp: 'append', sourceEventSeqs: undefined } : {}) }))
  await expect(migrate(broken)).rejects.toThrow('protected first surface head')
})

it('已开真实轮次时首条输入补偿不写游离 turn 0，也不抢占宿主 step', async () => {
  agent.session.append('turn/start', { turn: 1 })
  const before = agent.session.snapshotEvents()
  expect(await ensureGreeting({ ctx, state }, agent.id)).toBe(false)
  expect(agent.session.snapshotEvents()).toEqual(before)
})

it('读取角色期间宿主开轮，迟到的开场白初始化不改变日志', async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const load = state.loadCharacter.bind(state)
  vi.spyOn(state, 'loadCharacter').mockImplementationOnce(async id => {
    entered.resolve(); await release.promise; return load(id)
  })
  const pending = enterGreetingConversation({ ctx, state }, agent.id)
  await entered.promise
  agent.session.append('turn/start', { turn: 1 })
  const before = agent.session.snapshotEvents()
  release.resolve()
  expect(await pending).toBe(false)
  expect(agent.session.snapshotEvents()).toEqual(before)
})

it.each(['已经生成', '读取角色', '准备分支'] as const)('切换开场白遇到%s期间的新输入，拒绝发布分支并保留来源剧情', async timing => {
  await enterGreetingConversation({ ctx, state }, agent.id)
  const binding = (await state.loadBinding(agent.id))!
  const ws = await state.storyWorkspace(binding.cardId, binding.storyId)
  await ws.fs.writeText('journal.md', '来源笔记')
  const create = vi.spyOn(ctx.agents, 'create')
  const start = () => { agent.session.append('turn/start', { turn: 2 }) }
  if (timing === '已经生成') start()
  if (timing === '读取角色') {
    const load = state.resolvePersona.bind(state)
    const loadBinding = state.loadBinding.bind(state)
    vi.spyOn(state, 'loadBinding').mockImplementationOnce(async id => {
      const value = await loadBinding(id)
      vi.spyOn(state, 'resolvePersona').mockImplementationOnce(async personaId => { start(); return load(personaId) })
      return value
    })
  }
  if (timing === '准备分支') {
    const fork = state.forkStory.bind(state)
    vi.spyOn(state, 'forkStory').mockImplementationOnce((source, id, prepare) => fork(source, id, async fs => {
      start(); await prepare(fs)
    }))
  }
  await expect(swipeGreeting({ ctx, state }, agent.id, 0)).rejects.toThrow(timing === '已经生成' ? '生成期间' : '对话已改变')
  expect(create).not.toHaveBeenCalled()
  expect(await state.loadBinding(agent.id)).toEqual(binding)
  expect(await ws.fs.readText('journal.md')).toBe('来源笔记')
  expect(agent.session.snapshotEvents().filter(e => e.type === 'assistant/message')).toHaveLength(1)
})

/** 初始异步读取期间的新轮次即使已经结束，也必须拒绝，不能把结束后的日志重新当作切换基线。 */
it('读取绑定期间新轮次已经结束，切换开场白仍拒绝进入分支准备', async () => {
  await enterGreetingConversation({ ctx, state }, agent.id)
  const binding = (await state.loadBinding(agent.id))!
  const ws = await state.storyWorkspace(binding.cardId, binding.storyId)
  await ws.fs.writeText('journal.md', '来源笔记')
  const fork = vi.spyOn(state, 'forkStory')
  const create = vi.spyOn(ctx.agents, 'create')
  const loadBinding = state.loadBinding.bind(state)
  vi.spyOn(state, 'loadBinding').mockImplementationOnce(async id => {
    const value = await loadBinding(id)
    agent.session.append('turn/start', { turn: 2 })
    agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    return value
  })
  await expect(swipeGreeting({ ctx, state }, agent.id, 0)).rejects.toThrow('对话已改变')
  expect(fork).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  expect(await state.loadBinding(agent.id)).toEqual(binding)
  expect(await ws.fs.readText('journal.md')).toBe('来源笔记')
  expect(agent.session.snapshotEvents().filter(e => e.type === 'assistant/message')).toHaveLength(1)
})

/** 草稿索引和元数据仍有异步读取，最后一次历史复核必须位于实际目录发布之前。 */
it('开场白草稿完成准备后新轮次已经结束，发布前拒绝且保留来源日志和剧情', async () => {
  await enterGreetingConversation({ ctx, state }, agent.id)
  const binding = (await state.loadBinding(agent.id))!
  const ws = await state.storyWorkspace(binding.cardId, binding.storyId)
  await ws.fs.writeText('journal.md', '来源笔记')
  const before = await state.listStories(binding.cardId)
  const create = vi.spyOn(ctx.agents, 'create')
  const discard = vi.spyOn(state, 'discardUnboundStory')
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const write = WorkspaceFs.prototype.writeText
  vi.spyOn(WorkspaceFs.prototype, 'writeText').mockImplementation(async function(path, text) {
    await write.call(this, path, text)
    if (path === 'story.json' && this.root.includes('.preparing-')) { entered.resolve(); await release.promise }
  })
  const pending = swipeGreeting({ ctx, state }, agent.id, 0).then(
    value => ({ value, error: '' }), error => ({ value: null, error: String(error) }),
  )
  await Promise.race([entered.promise, pending.then(outcome => { throw new Error('没有到达发布屏障：' + JSON.stringify(outcome)) })])
  agent.session.append('turn/start', { turn: 2 })
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  const history = agent.session.snapshotEvents()
  release.resolve()
  const result = await pending
  // 不能先发布再依赖宿主创建失败清理：历史变化应在尚未发布的草稿内拒绝。
  expect(discard).not.toHaveBeenCalled()
  expect(result).toMatchObject({ value: null, error: expect.stringContaining('对话已改变') })
  expect(create).not.toHaveBeenCalled()
  expect(await state.listStories(binding.cardId)).toEqual(before)
  expect(await state.loadBinding(agent.id)).toEqual(binding)
  expect(await ws.fs.readText('journal.md')).toBe('来源笔记')
  expect(agent.session.snapshotEvents()).toEqual(history)
})

it('开场白为空、只有备选开场白的卡：进入会话写入第一条备选，翻页计数不含空开场白', async () => {
  const binding = (await state.loadBinding(agent.id))!
  await state.saveCharacter(binding.cardId, { firstMes: '', alternateGreetings: ['备选一', '备选二'] })
  expect(await enterGreetingConversation({ ctx, state }, agent.id)).toBe(true)
  const greetings = agent.session.snapshotEvents().filter(e => e.type === 'assistant/message')
    .map(e => (e.data as { message: { id: string } }).message)
  expect(greetings).toHaveLength(1)
  expect(JSON.stringify(greetings[0])).toContain('备选一')
  const floor = await getGreetingSwipe({ ctx, state }, agent.id, greetings[0]!.id)
  expect(floor).toMatchObject({ isGreeting: true, swipe: { index: 0, total: 2 } })
  const loadCharSpy = vi.spyOn(state, 'loadCharacter')
  const nonGreeting = await getGreetingSwipe({ ctx, state }, agent.id, 'non-greeting-msg')
  expect(nonGreeting).toEqual({ isGreeting: false, started: false, swipe: null })
  // 仅 loadBinding 校验一次角色存在性，不额外走 greetingVariants 重读角色卡。
  expect(loadCharSpy).toHaveBeenCalledTimes(1)
  loadCharSpy.mockRestore()
  const get = ctx.get.bind(ctx)
  vi.spyOn(ctx, 'get').mockImplementation((key: string) =>
    key === 'agentPresets' ? { composedPreset: () => 'tavern', resolve: async () => ({ id: 'tavern' }), mount: vi.fn() } : get(key as never))
  const swiped = await swipeGreeting({ ctx, state }, agent.id, 1)
  const childBinding = (await state.loadBinding(swiped.childSessionId))!
  expect(childBinding.walLineage).toEqual([])
  expect(timerOwnerAtTurn(childBinding, swiped.childSessionId, 1)).toBe(swiped.childSessionId)
})
