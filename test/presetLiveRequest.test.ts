/** 预设真实请求回归：锁定宿主的 AgentLoop、Session、工厂适配器与真实剧情 WAL 验证后置落位、逐轮刷新、采样冻结、损坏拒绝及宿主消息保真。 */
import { SessionStore } from './hostSessionFixture.js'
import { installAgentLoop, installTools } from './hostLoopFixture.js'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { AgentRegistry, type Agent, type AgentHandle } from '@deepseek-ai/dsh-agent'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { createUserMessage, LlmAdapter, LlmRuntime, ToolCallId, type GenerateOptions, type LlmResolvedModelInfo, type Message, type StreamChunk, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { apply as applyAgent } from '../src/agent.js'
import { resolveConfig } from '../src/node/config.js'
import { forkAgentOptions } from '../src/node/floors.js'
import { onTurnEnd, onTurnStart } from '../src/node/sessionLifecycle.js'
import { TavernState } from '../src/node/state.js'
import { parseStPreset } from '../src/state/presetStore.js'
import { defaultPreset } from '../src/core/assemble.js'
import { CONTINUE_INSTRUCTION_PREFIX, TURN_STEP_NOTICE_PREFIX, TURN_WRITE_ACK_PREFIX, formatTurnStepNotice, isTurnScopedNotice } from '../src/core/dshPrompt.js'

vi.mock('../src/node/tools.js', () => ({ registerTavernTools: vi.fn() }))
vi.mock('../src/node/memoryMaintenance.js', () => ({ registerMemoryMaintenance: vi.fn() }))

let root: string, ctx: Context, state: TavernState, agent: Agent, cardId: string, presetId: string, storyId: string
let config = resolveConfig({ sampling: { temperature: 1.2, maxTokens: 1800, stop: ['GLOBAL-STOP'] } })
let firstStepTool = false
let firstToolName = 'factory_edit_preset'
const requests: GenerateOptions[] = []
const errors: unknown[] = []
const children: AgentHandle[] = []
const textOf = (message: Pick<Message, 'content'>) => message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
const snapshots = (request: GenerateOptions) => request.messages.filter(message =>
  message.role === 'user' && (message.source as { kind?: string } | undefined)?.kind === 'runtime-context')
const systemText = (request: GenerateOptions) => request.messages.filter(message => message.role === 'system').map(textOf).join('\n')

/** 工厂适配器只消费公开请求并返回手写流；图片引用留在模型消息中，不读取真实附件或调用网络。 */
class FactoryAdapter extends LlmAdapter {
  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model, inputModalities: ['text', 'image'], context: { contextWindow: 64_000 } }
  }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    requests.push(options)
    if (firstStepTool && requests.length === 1) {
      yield { type: 'tool-call-delta', index: 0, id: ToolCallId('factory-call'), name: firstToolName, argumentsDelta: '{}' }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'text-delta', index: 0, text: '工厂正常回复' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function userMessage(text: string, image = false): UserMessage {
  return createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'text', text },
    ...(image ? [{ type: 'image' as const, attachment: { attachmentId: AttachmentId('a'.repeat(64)), mediaType: 'image/png' as const, bytes: 32, width: 1, height: 1, name: 'factory.png' } }] : []),
  ] })
}

async function send(message: UserMessage, target = agent): Promise<void> {
  target.followup(message)
  await target.whenIdle()
  await state.waitForSessionTasks(target.id)
  expect(errors).toEqual([])
  const end = target.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)
  expect(end?.data.reason.kind).toBe('completed')
}

beforeEach(async () => {
  requests.length = 0; errors.length = 0; children.length = 0; firstStepTool = false; firstToolName = 'factory_edit_preset'
  config = resolveConfig({ sampling: { temperature: 1.2, maxTokens: 1800, stop: ['GLOBAL-STOP'] } })
  root = await mkdtemp(join(tmpdir(), 'tavern-preset-live-'))
  state = new TavernState({ root, characters: join(root, 'characters'), lorebooks: join(root, 'library', 'lorebooks'),
    presets: join(root, 'library', 'presets'), personas: join(root, 'personas'), regexDir: join(root, 'regex'), sessions: join(root, 'sessions') }, () => config)
  await state.init()
  cardId = (await state.createCharacter('预设工厂角色')).cardId
  await state.saveCharacter(cardId, { systemPrompt: 'CARD-MAIN', postHistoryInstructions: 'CARD-PHI' })
  const { preset } = parseStPreset({ name: '预设请求工厂', identifier: 'preset-live-factory', temperature: 0.37, openai_max_tokens: 777,
    stop: ['PRESET-STOP'], prompts: [
      { identifier: 'main', name: '主提示', role: 'system', content: 'PRESET-MAIN' },
      { identifier: 'chatHistory', name: '聊天历史', role: 'system', marker: true },
      { identifier: 'tail', name: '后置规则', role: 'assistant', content: 'PRESET-TAIL' },
      { identifier: 'jailbreak', name: '后置指令', role: 'system', content: 'PRESET-JAILBREAK' },
      { identifier: 'depth-zero', name: '零深度规则', role: 'system', injection_position: 1, injection_depth: 0, content: 'DEPTH-ZERO' },
    ], prompt_order: [{ character_id: 100001, order: ['main', 'chatHistory', 'tail', 'jailbreak', 'depth-zero'].map(identifier => ({ identifier, enabled: true })) }] })
  presetId = await state.savePreset(preset)
  await state.saveBinding({ sessionId: 'preset-live-factory', cardId, presetId, personaId: null, lorebookIds: [],
    characterLorebookId: null, interactiveCards: false, greetingIndex: 0, createdAt: new Date(0).toISOString() })
  storyId = (await state.loadBinding('preset-live-factory'))!.storyId!
  ctx = new Context()
  new SessionStore(ctx); new AgentRegistry(ctx); new SessionProjectionRegistry(ctx); new SystemPrompt(ctx, SystemPrompt.Config({})); installTools(ctx)
  const llm = new LlmRuntime(ctx)
  llm.registerAdapter(['factory'], new FactoryAdapter())
  const loop = await installAgentLoop(ctx)
  agent = await loop.create(SessionId('preset-live-factory'), { provider: 'factory', model: 'factory' })
  ctx.provide('tavern', { state })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') void state.enqueueSessionTask(session.id, () => onTurnStart(state, session.id, event.data.turn, session)).catch(error => errors.push(error))
    if (event.type === 'turn/end') {
      const events = session.snapshotEvents()
      void state.enqueueSessionTask(session.id, () => onTurnEnd(state, session.id, { id: session.id, snapshotEvents: () => events })).catch(error => errors.push(error))
    }
  })
  ctx.on('agent/inbox/inserted', ({ agent: target, message }) => {
    const text = textOf(message)
    state.pendingInputs.set(target.id, [...(state.pendingInputs.get(target.id) ?? []), text])
    state.pendingTemplateInputs.set(target.id, [...(state.pendingTemplateInputs.get(target.id) ?? []), { id: message.id, text }])
  })
  ctx.on('agent/error', ({ error }) => errors.push(error))
  applyAgent(agent.ctx)
})

afterEach(async () => {
  for (const handle of children) {
    await handle.dispose()
    await state.waitForSessionTasks(handle.agent.id)
  }
  agent?.cancel({ kind: 'disposed' }, { keepInbox: true })
  await agent?.whenIdle()
  if (state && agent) await state.waitForSessionTasks(agent.id)
  await ctx?.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

it('选中预设损坏时真实 AgentLoop 不进入模型适配器，修复后仍在原剧情正常发信', async () => {
  const file = join(state.paths.presets, `${presetId}.json`), original = await readFile(file, 'utf8')
  await state.deletePreset(presetId)
  await writeFile(file, '{"entries":')
  agent.followup(userMessage('坏预设不能作为默认配置发信'))
  await agent.whenIdle()
  await state.waitForSessionTasks(agent.id)
  expect(requests).toHaveLength(0)
  expect(errors).toHaveLength(1)
  expect(errors[0] instanceof Error && errors[0].message).toMatch(/预设.*损坏/)
  const end = agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)
  expect(end?.data.reason.kind).not.toBe('completed')
  expect(state.turnPlans.has(agent.id)).toBe(false)
  // 0.3 在 step/start 前失败会归还已取出的输入，修复后先处理队首，再处理新消息。
  expect(agent.inbox.nextTurn.map(textOf)).toEqual(['坏预设不能作为默认配置发信'])
  await writeFile(file, original)
  errors.length = 0
  await send(userMessage('修复后继续原剧情'))
  expect(requests).toHaveLength(2)
  expect(requests.map(request => request.messages.filter(message => message.source?.kind === 'user').map(textOf))).toEqual([
    ['坏预设不能作为默认配置发信'], ['坏预设不能作为默认配置发信', '修复后继续原剧情'],
  ])
  expect(agent.inbox.nextTurn).toEqual([])
  expect(requests[0]?.temperature).toBe(0.37)
  expect(textOf(requests[0]!.messages.at(-1)!)).toContain('PRESET-TAIL')
  expect((await state.loadBinding(agent.id))?.storyId).toBe(storyId)
})

it('人设在工具步骤损坏不影响本轮冻结请求和收口，下一轮明确拒绝，修复后继续原剧情', async () => {
  const persona = { id: 'live-frozen-persona', name: '冻结玩家', description: 'FROZEN-PERSONA-DETAIL', avatar: null }
  await state.savePersona(persona)
  await state.saveBinding({ ...(await state.loadBinding(agent.id))!, personaId: persona.id })
  const preset = (await state.loadPreset(presetId, true))!
  await state.savePreset({ ...preset, entries: [...preset.entries, defaultPreset().entries.find(entry => entry.identifier === 'personaDescription')!] })
  firstStepTool = true; firstToolName = 'factory_break_persona'
  ctx.tools.register(defineTool({ name: firstToolName, description: '只破坏工厂人设文件以验证同轮冻结', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() {
      await state.deletePersona(persona.id)
      await writeFile(join(state.paths.personas, `${persona.id}.json`), '{}')
      return '工厂人设暂时不可读'
    } }))
  await send(userMessage('先冻结本轮人设'))
  expect(requests).toHaveLength(2)
  expect(systemText(requests[1]!)).toBe(systemText(requests[0]!))
  expect(JSON.stringify(requests[1])).toContain(persona.description)
  const ws = await state.storyWorkspace(cardId, storyId)
  expect((await ws.wal.validateFloor(`${agent.id}#t1`)).committed).toBe(true)
  agent.followup(userMessage('下一轮必须检查当前人设'))
  await agent.whenIdle(); await state.waitForSessionTasks(agent.id)
  expect(requests).toHaveLength(2)
  expect(errors.some(error => error instanceof Error && /人设.*损坏/.test(error.message))).toBe(true)
  expect(agent.inbox.nextTurn.map(textOf)).toEqual(['下一轮必须检查当前人设'])
  await state.savePersona({ ...persona, description: 'REPAIRED-PERSONA-DETAIL' })
  errors.length = 0
  await send(userMessage('修复后使用当前人设'))
  expect(requests).toHaveLength(4)
  for (const request of requests.slice(2)) expect(JSON.stringify(request)).toContain('REPAIRED-PERSONA-DETAIL')
  expect(requests[3]!.messages.filter(message => message.source?.kind === 'user').map(textOf))
    .toEqual(['先冻结本轮人设', '下一轮必须检查当前人设', '修复后使用当前人设'])
  expect((await state.loadBinding(agent.id))?.storyId).toBe(storyId)
})

it('旧人设 JSON 的 id 不改变真实请求的所选身份，面板读取后下一轮仍沿原文件和剧情', async () => {
  const selected = { id: 'selected-persona-file', name: '所选玩家', description: 'SELECTED-PERSONA-FILE-DETAIL', avatar: null }
  const other = { id: 'other-persona-file', name: '另一玩家', description: 'OTHER-PERSONA-FILE-DETAIL', avatar: null }
  await state.savePersona(selected); await state.savePersona(other)
  await state.saveBinding({ ...(await state.loadBinding(agent.id))!, personaId: selected.id })
  await state.deletePersona(selected.id)
  await writeFile(join(state.paths.personas, `${selected.id}.json`), JSON.stringify({ ...selected, id: other.id }))
  const preset = (await state.loadPreset(presetId, true))!
  await state.savePreset({ ...preset, entries: [...preset.entries, defaultPreset().entries.find(entry => entry.identifier === 'personaDescription')!] })
  await send(userMessage('使用所选人设'))
  expect((await state.loadBinding(agent.id))?.personaId).toBe(selected.id)
  await send(userMessage('读取面板绑定后继续'))
  expect(requests).toHaveLength(2)
  for (const request of requests) {
    expect(JSON.stringify(request)).toContain(selected.description)
    expect(JSON.stringify(request)).not.toContain(other.description)
  }
  expect((await state.loadBinding(agent.id))?.storyId).toBe(storyId)
})

it('每轮把同字节后置规则追加到新用户之后，覆盖卡级槽位且保留宿主图片消息', async () => {
  const first = userMessage('第一轮输入', true)
  await send(first)
  const second = userMessage('第二轮输入')
  await send(second)
  expect(requests).toHaveLength(2)
  const [r1, r2] = requests as [GenerateOptions, GenerateOptions]
  for (const request of requests) {
    expect(request.temperature).toBe(0.37)
    expect(request.maxTokens).toBe(777)
    expect(request.stop).toEqual(['PRESET-STOP'])
    expect(systemText(request).match(/CARD-MAIN/g)).toHaveLength(1)
    expect(systemText(request)).not.toContain('PRESET-MAIN')
    for (const tail of ['PRESET-TAIL', 'DEPTH-ZERO', 'CARD-PHI', 'PRESET-JAILBREAK']) expect(systemText(request)).not.toContain(tail)
    const last = request.messages.at(-1)!
    expect(last.role).toBe('user')
    expect(textOf(last)).toContain('DEPTH-ZERO\n\nPRESET-TAIL\n\nCARD-PHI')
    expect(textOf(last)).not.toContain('PRESET-JAILBREAK')
    expect(request.messages.find(message => message.id === first.id)).toEqual(first)
  }
  expect(systemText(r2)).toBe(systemText(r1))
  expect(snapshots(r1)).toHaveLength(1)
  expect(snapshots(r2)).toHaveLength(2)
  expect(r1.messages.at(-2)?.id).toBe(first.id)
  expect(r2.messages.at(-2)?.id).toBe(second.id)
  expect(textOf(snapshots(r2)[0]!)).toBe(textOf(snapshots(r1)[0]!))
  expect(textOf(snapshots(r2)[1]!)).not.toBe(textOf(snapshots(r1)[0]!))
  const userEvents = agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'user')
  expect(userEvents.map(event => event.data)).toEqual([first, second])
  const ws = await state.storyWorkspace(cardId, storyId)
  expect((await ws.wal.validateFloor(`${agent.id}#t1`)).committed).toBe(true)
  expect((await ws.wal.validateFloor(`${agent.id}#t2`)).committed).toBe(true)
})

it('同轮工具后重放冻结预设且不重复快照，下一轮才更新采样并保留工具消息结构', async () => {
  firstStepTool = true
  ctx.tools.register(defineTool({ name: 'factory_edit_preset', description: '只修改工厂预设和角色资产', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() {
      const preset = await state.loadPreset(presetId)
      await state.savePreset({ ...preset!, sampling: { temperature: 0.92, maxTokens: 333, stop: [] } })
      await state.saveCharacter(cardId, { systemPrompt: 'UPDATED-CARD-MAIN', postHistoryInstructions: 'UPDATED-CARD-PHI' })
      config = resolveConfig({ sampling: { temperature: 1.8, maxTokens: 2100, stop: ['UPDATED-GLOBAL-STOP'] },
        prompts: { preferCharacterPrompt: false, preferCharacterInstructions: false } })
      return 'FACTORY-TOOL-RESULT'
    },
  }))
  const input = userMessage('先调用工厂工具再正常回复', true)
  await send(input)
  expect(requests).toHaveLength(2)
  const [first, second] = requests as [GenerateOptions, GenerateOptions]
  for (const request of [first, second]) {
    expect(request.temperature).toBe(0.37)
    expect(request.maxTokens).toBe(777)
    expect(request.stop).toEqual(['PRESET-STOP'])
    expect(systemText(request)).toContain('CARD-MAIN')
    expect(systemText(request)).not.toContain('UPDATED-CARD-MAIN')
    expect(snapshots(request)).toHaveLength(1)
    expect(textOf(snapshots(request)[0]!)).toContain('CARD-PHI')
    expect(textOf(snapshots(request)[0]!)).not.toContain('UPDATED-CARD-PHI')
    expect(request.messages.find(message => message.id === input.id)).toEqual(input)
  }
  expect(systemText(second)).toBe(systemText(first))
  expect(snapshots(second)).toEqual(snapshots(first))
  const toolCall = second.messages.find(message => message.role === 'assistant' && message.content.some(block => block.type === 'tool-call'))!
  const toolResult = second.messages.find(message => message.source.kind === 'tool')!
  expect(toolCall.content).toEqual([{ type: 'tool-call', id: ToolCallId('factory-call'), name: 'factory_edit_preset', arguments: '{}' }])
  expect(toolResult).toMatchObject({ role: 'tool', toolCallId: ToolCallId('factory-call'), content: [{ type: 'text', text: 'FACTORY-TOOL-RESULT' }], isError: false })
  await send(userMessage('新一轮使用更新预设'))
  expect(requests).toHaveLength(3)
  const third = requests[2]!
  expect(third.temperature).toBe(0.92)
  expect(third.maxTokens).toBe(333)
  expect(third.stop ?? []).toEqual([])
  expect(systemText(third)).toContain('PRESET-MAIN')
  expect(systemText(third)).not.toContain('UPDATED-CARD-MAIN')
  expect(textOf(snapshots(third).at(-1)!)).toContain('PRESET-JAILBREAK')
  expect(textOf(snapshots(third).at(-1)!)).not.toContain('UPDATED-CARD-PHI')
  expect(third.messages.find(message => message.id === toolCall.id)).toEqual(toolCall)
  expect(third.messages.find(message => message.id === toolResult.id)).toEqual(toolResult)
})

it('导入格式和卡字段宏进入真实请求，最近消息宏随新输入更新且保留图片', async () => {
  await state.saveCharacter(cardId, { personality: '冷静', scenario: '山中', systemPrompt: 'CARD-MAIN', postHistoryInstructions: 'CARD-PHI' })
  const { preset } = parseStPreset({ name: '格式请求', identifier: 'request-formats',
    personality_format: '<traits>{{personality}}</traits>', scenario_format: '<scene>{{scenario}}：{{lastmessage}}</scene>',
    prompts: [
      { identifier: 'main', content: 'RULES={{charPrompt}}', forbid_overrides: true },
      { identifier: 'charPersonality', marker: true }, { identifier: 'scenario', marker: true },
      { identifier: 'chatHistory', marker: true },
      { identifier: 'rules', content: 'LATEST={{lastmessage}};USER={{lastusermessage}};CARD={{charInstruction}}' },
      { identifier: 's', role: 'system', content: 'DEPTH-SYSTEM', injection_position: 1, injection_depth: 0, injection_order: 20 },
      { identifier: 'u', role: 'user', content: 'DEPTH-USER', injection_position: 1, injection_depth: 0, injection_order: 20 },
      { identifier: 'a', role: 'assistant', content: 'DEPTH-ASSISTANT', injection_position: 1, injection_depth: 0, injection_order: 20 },
    ],
  })
  const id = await state.savePreset(preset)
  await state.saveBinding({ ...(await state.loadBinding(agent.id))!, presetId: id })
  config = resolveConfig({})
  const first = userMessage('去山顶', true)
  await send(first)
  await send(userMessage('回山脚'))
  expect(requests).toHaveLength(2)
  for (const [index, request] of requests.entries()) {
    const latest = index === 0 ? '去山顶' : '回山脚'
    expect(systemText(request)).toContain('RULES=CARD-MAIN')
    expect(systemText(request)).toContain('<traits>冷静</traits>')
    const snapshot = textOf(snapshots(request).at(-1)!)
    expect(snapshot).toContain(`<scene>山中：${latest}</scene>`)
    expect(snapshot).toContain(`LATEST=${latest};USER=${latest};CARD=CARD-PHI`)
    expect(snapshot).toContain('DEPTH-ASSISTANT\n\nDEPTH-USER\n\nDEPTH-SYSTEM')
    expect(request.messages.find(message => message.id === first.id)).toEqual(first)
  }
})

it.each([undefined, 2500])('分支后清空预设上限，保留真正父级上限 %s 而非上一请求的预设值', async hostMaxTokens => {
  if (hostMaxTokens !== undefined) agent.options.maxTokens = hostMaxTokens
  await send(userMessage('源会话按预设上限生成'))
  expect(requests[0]!.maxTokens).toBe(777)
  expect(agent.session.requestHeader()?.config.maxTokens).toBe(777)

  const childId = SessionId('preset-live-child')
  const sourceBinding = (await state.loadBinding(agent.id))!
  await state.saveBinding({ ...sourceBinding, sessionId: childId, storyId: undefined })
  const seed = agent.session.snapshotEvents()
  const handle = await ctx.agents.create({ sessionId: childId, seed, inheritedEventCount: SessionLogOffset(seed.length),
    meta: { parentSession: agent.id, isSeeded: true }, agentOptions: forkAgentOptions(agent, agent.session),
    setup: childCtx => applyAgent(childCtx),
  })
  children.push(handle)
  expect(handle.agent.options.maxTokens).toBe(hostMaxTokens)
  expect(handle.agent.session.requestHeader()?.config.maxTokens).toBe(777)

  const preset = (await state.loadPreset(presetId))!
  await state.savePreset({ ...preset, sampling: { ...preset.sampling, maxTokens: null } })
  await send(userMessage('分支清空临时预设上限后继续'), handle.agent)
  expect(requests).toHaveLength(2)
  expect(requests[1]!.maxTokens).toBe(hostMaxTokens)
  expect(handle.agent.session.requestHeader()?.config.maxTokens).toBe(hostMaxTokens)
  expect(agent.session.requestHeader()?.config.maxTokens).toBe(777)
})

it('停止多步轮次后，遗留的步骤收口与同轮写入通知不进入下一轮请求；续写指令等唤醒输入保留', async () => {
  firstStepTool = true
  firstToolName = 'factory_blocking_write'
  let started!: () => void
  const running = new Promise<void>(resolve => { started = resolve })
  const notice = (text: string, summary: string) => createUserMessage({ content: [{ type: 'text', text }],
    source: { kind: 'dsh-tavern', form: 'notice', summary } } as unknown as Parameters<typeof createUserMessage>[0])
  // 与 Tavern 写工具相同：执行中注入 next-step 通知，然后在用户停止前一直未返回。
  ctx.tools.register(defineTool({ name: 'factory_blocking_write', description: '写入后等待停止', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(_args, exec) {
      exec.agent!.inject(notice(formatTurnStepNotice(2), '多步收口提示'))
      exec.agent!.inject(notice(`${TURN_WRITE_ACK_PREFIX}记忆 id=factory 已落盘。`, '同轮写入确认'))
      started()
      await new Promise((_resolve, reject) => exec.signal.addEventListener('abort', () => reject(exec.signal.reason), { once: true }))
      return 'unreachable'
    },
  }))
  agent.followup(userMessage('写入后被停止'))
  await running
  agent.cancel({ kind: 'user' }, { keepInbox: true })
  await agent.whenIdle()
  await state.waitForSessionTasks(agent.id)
  expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason.kind).toBe('aborted')
  // 宿主为排队输入保留未消费的 next-step；这正是旧通知可能串到下一轮的来源。
  expect(agent.inbox.nextStep.map(textOf)).toEqual([formatTurnStepNotice(2), `${TURN_WRITE_ACK_PREFIX}记忆 id=factory 已落盘。`])

  await send(userMessage('停止后的新一轮'))
  expect(requests).toHaveLength(2)
  const next = requests[1]!.messages.filter(message => message.role === 'user').map(textOf)
  expect(next.some(text => text.includes('停止后的新一轮'))).toBe(true)
  expect(next.some(text => text.startsWith(TURN_STEP_NOTICE_PREFIX) || text.startsWith(TURN_WRITE_ACK_PREFIX))).toBe(false)
  const logged = agent.session.snapshotEvents().filter(event => event.type === 'user/message').map(event => textOf(event.data))
  expect(logged.some(text => text.startsWith(TURN_STEP_NOTICE_PREFIX) || text.startsWith(TURN_WRITE_ACK_PREFIX))).toBe(false)
})

it('只把插件自身的轮内通知判为遗留；用户同名文本与续写、压缩指令不受影响', () => {
  const tavern = (text: string) => ({ source: { kind: 'dsh-tavern' }, content: [{ type: 'text', text }] })
  expect(isTurnScopedNotice(tavern(formatTurnStepNotice(3)))).toBe(true)
  expect(isTurnScopedNotice(tavern(`${TURN_WRITE_ACK_PREFIX}记忆已落盘`))).toBe(true)
  expect(isTurnScopedNotice(tavern(`${CONTINUE_INSTRUCTION_PREFIX}接着写`))).toBe(false)
  expect(isTurnScopedNotice(tavern('记忆压缩任务'))).toBe(false)
  expect(isTurnScopedNotice({ source: { kind: 'user' }, content: [{ type: 'text', text: formatTurnStepNotice(2) }] })).toBe(false)
})

it('挂载 presetAdapter 时，仅剩遗留轮内通知的空首步直接按 completed 收口，不伪造布局快照消息单独发信', async () => {
  state.presetAdapter = {} as never
  const notice = (text: string, summary: string) => createUserMessage({ content: [{ type: 'text', text }],
    source: { kind: 'dsh-tavern', form: 'notice', summary } } as unknown as Parameters<typeof createUserMessage>[0])
  // 模拟仅剩遗留轮内通知进入新一轮首步：dropStaleTurnNotices 清空批次后直接按空首步收口。
  agent.followup(notice(formatTurnStepNotice(2), '多步收口提示'))
  await agent.whenIdle()
  await state.waitForSessionTasks(agent.id)
  expect(requests).toHaveLength(0)
  expect(errors).toEqual([])
  const end = agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)
  expect(end?.data.reason.kind).toBe('completed')
  expect(agent.session.snapshotEvents().filter(event => event.type === 'user/message')).toHaveLength(0)
})
