/** 开场白入模优化端到端集成测试：真实文件系统、Session、TavernService、Helper/MVU、分支、归档与旧会话投影兜底。 */
import { SessionStore } from './hostSessionFixture.js'
import { installAgentLoop } from './hostLoopFixture.js'
import { legacyFork } from './legacySessionFork.js'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { AgentRegistry, type Agent } from '@deepseek-ai/dsh-agent'
import { AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import { createSystemMessage, createUserMessage, LlmAdapter, LlmRuntime, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as persistenceJsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { resolveConfig, type TavernConfigRaw } from '../src/node/config.js'
import { TavernState } from '../src/node/state.js'
import { TavernService } from '../src/node/service.js'
import { adoptHostFork, editAssistantMessage, ensureGreeting, enterGreetingConversation, getFloorAssistantMessage, rollbackToFloor, swipeGreeting } from '../src/node/floors.js'
import { resolveReadableAssetPath } from '../src/core/assetRead.js'
import { installCardMvuRunner } from '../src/core/cardMvuRunner.js'
import { createHelperMvuInitialData } from '../src/core/helperMvuInitial.js'
import { helperJson } from '../src/core/helperRuntime.js'
import { getHelperSnapshot } from '../src/node/helperRuntime.js'
import { getHelperEventState } from '../src/node/helperEventState.js'
import { editHelperMessages } from '../src/node/helperChatEdits.js'
import { commitHelperMvuJob, prepareHelperMvuJob } from '../src/node/helperMvu.js'
import { runTavernPipeline } from '../src/node/pipeline.js'
import { attachPresetPlanMessage, projectPresetRequest, type PresetProjectionDiagnostic, type PresetRequestPlan } from '../src/node/presetRequestProjection.js'
import { snapshotSessionArchive } from '../src/node/sessionArchiveSnapshot.js'
import { importSessionArchive } from '../src/node/sessionArchiveImport.js'
import { GREETING_DISPLAY_FILE, greetingPromptHash, loadGreetingDisplay, saveGreetingDisplay } from '../src/state/greetingDisplay.js'
import { WorkspaceFs } from '../src/state/workspaceFs.js'
import { runDoctor } from '../src/doctor.js'
import { BOUND_DISCIPLINE, TURN_PLAYBOOK } from '../src/core/dshPrompt.js'
import { estimateTokens } from '../src/core/tokenize.js'

const BIG_CSS = Array.from({ length: 180 }, (_, i) =>
  `.ember-secret-trigger-${i}{background:linear-gradient(90deg,#111,#222);padding:${i}px;box-shadow:0 4px 16px rgba(0,0,0,.5)}`,
).join('\n')

const HEAVY_HTML_GREETING = [
  '```html',
  '<!DOCTYPE html>',
  '<html><head><title>暮色旅店</title>',
  `<style>${BIG_CSS}</style>`,
  '</head><body>',
  '<div class="card" style="color:gold" onclick="noop()">',
  '<h1>暮色旅店 · 第一夜</h1>',
  '<p>你好，{{user}}。壁炉里的炭火噼啪作响，旅店老板娘向你推来一杯热苹果酒。</p>',
  '</div>',
  '<initvar>{"gold":88,"mood":"calm"}</initvar>',
  '<script>window.__cardLoaded = true;</script>',
  '</body></html>',
  '```',
].join('\n')

const PLAIN_ALT_GREETING = '你好，{{user}}。这是第二条纯文本备选开场白。'

let root: string
let ctx: Context
let state: TavernState
let service: TavernService
let rawConfig: TavernConfigRaw
let cardId: string
let agent: Agent
let attachedSessions: string[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tavern-greeting-opt-'))
  rawConfig = {
    locale: 'zh',
    speakerHeader: false,
    greetingDisplayMode: 'inline',
    defaults: { cardId: '', presetId: '', personaId: '', lorebookIds: [], characterLorebookId: '' },
    prompts: {
      preferCharacterPrompt: true,
      preferCharacterInstructions: true,
      cacheFirstLayout: false,
      hideHarnessIdentity: true,
      dropWorkspaceInstructions: true,
      greetingHtmlMode: 'plain-text',
    },
    sampling: { temperature: 1, topP: 1, maxTokens: 0, presencePenalty: 0, frequencyPenalty: 0, thinking: 'enabled', stop: [] },
    worldInfo: {
      scanDepth: 6,
      minActivations: 0,
      maxScanDepth: 0,
      contextPercent: 25,
      tokenBudget: 8192,
      recursiveScan: true,
      maxRecursionSteps: 2,
      strategy: 'evenly',
      caseSensitive: false,
      matchWholeWords: false,
      includeNames: true,
      overflowWarning: true,
      useGroupScoring: false,
    },
    memory: {
      maxEntries: 500,
      maxTokens: 20000,
      retrievalTopK: 8,
      retrievalTokenBudget: 2000,
      halfLifeDays: 30,
      dedupSimilarity: 0.72,
      compressBatch: 5,
      queryMessages: 4,
      aliasExpansion: false,
    },
    cascadeDeleteCharacterLorebook: true,
    interactiveCards: true,
    triggerLogMax: 50,
    cardNetworkWhitelist: [],
  }
  state = new TavernState(
    {
      root,
      characters: join(root, 'characters'),
      lorebooks: join(root, 'lorebooks'),
      presets: join(root, 'presets'),
      personas: join(root, 'personas'),
      regexDir: join(root, 'regex'),
      sessions: join(root, 'sessions'),
    },
    () => resolveConfig(rawConfig),
  )
  await state.init()
  const created = await state.createCharacter('暮色老板娘')
  cardId = created.cardId
  await state.saveCharacter(cardId, {
    firstMes: HEAVY_HTML_GREETING,
    alternateGreetings: [PLAIN_ALT_GREETING],
    description: '经营港口旅店的老板娘。',
  })

  ctx = new Context()
  await persistenceJsonl.apply(ctx, { root: join(root, 'host-sessions'), compression: 'none' })
  new SessionStore(ctx)
  new AgentRegistry(ctx)
  new SessionProjectionRegistry(ctx)
  new SystemPrompt(ctx, SystemPrompt.Config({}))
  const presets = new AgentPresetRegistry(ctx)
  presets.register({ id: 'tavern', title: 'Tavern', plugins: [] })
  attachedSessions = []
  ctx.provide('workspaceRegistry', {
    list: () => [{
      id: 'ws-default',
      title: '默认工作区',
      sessionIds: attachedSessions,
      attachSession: async (id: string) => { if (!attachedSessions.includes(id)) attachedSessions.push(id) },
      detachSession: async (id: string) => { attachedSessions = attachedSessions.filter((s) => s !== id) },
    }],
  } as never)

  class FactoryAdapter extends LlmAdapter {
    async *stream(): AsyncIterable<StreamChunk> {
      yield { type: 'text-delta', index: 0, text: '欢迎光临暮色旅店。' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  new LlmRuntime(ctx).registerAdapter(['factory'], new FactoryAdapter())
  ctx.systemPrompt.section({ name: 'factory', order: 1, text: '真实宿主提示词与工具说明' })
  ctx.on('agent/request', async (_payload, next) => ({ ...await next(), provider: 'factory', model: 'factory' }))

  const loop = await installAgentLoop(ctx)
  agent = await loop.create(SessionId('session-greeting-opt'), { provider: 'factory', model: 'factory' })
  attachedSessions.push(agent.id)
  agent.session.append('agent-preset/selected', { agentPreset: 'tavern' })
  await state.saveBinding({
    sessionId: agent.id,
    cardId,
    presetId: null,
    personaId: null,
    lorebookIds: [],
    characterLorebookId: null,
    greetingIndex: 0,
    interactiveCards: true,
    helperMvu: true,
    createdAt: new Date(0).toISOString(),
  })

  service = new TavernService(ctx, state, {
    get: () => rawConfig,
    update: async (patch) => {
      Object.assign(rawConfig, patch)
    },
  })
})

afterEach(async () => {
  try {
    agent.cancel({ kind: 'disposed' }, { keepInbox: true })
    await agent.whenIdle()
  } catch { /* ignore */ }
  await state.waitForSessionTasks(agent.id)
  await ctx.fiber.dispose()
  await rm(root, { recursive: true, force: true })
})

describe('开场白分离存储、全链路兼容与旧会话兜底', () => {
  it('开启 plain-text 时宿主日志只存干净正文并显著降低 Token，前端渲染与 Helper/MVU 完整还原原稿', async () => {
    expect(await enterGreetingConversation({ ctx, state }, agent.id)).toBe(true)

    const events = agent.session.snapshotEvents()
    const greetingEvent = events.find((e) => e.type === 'assistant/message')
    expect(greetingEvent).toBeDefined()
    const hostText = greetingEvent!.data.message.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n')

    // 宿主持久消息已经净化，不含 CSS/script/HTML 噪音，Token 降幅 > 90%
    expect(hostText).toContain('暮色旅店 · 第一夜')
    expect(hostText).toContain('热苹果酒')
    expect(hostText).not.toContain('<style')
    expect(hostText).not.toContain('ember-secret-trigger')
    expect(hostText).not.toContain('<script')
    expect(hostText).not.toContain('initvar')
    expect(estimateTokens(hostText)).toBeLessThan(estimateTokens(HEAVY_HTML_GREETING) * 0.1)

    // 剧情工作区保存了强绑定的展示原稿
    const binding = (await state.loadStoryBinding(agent.id))!
    const storyWs = await state.storyWorkspace(binding.cardId, binding.storyId!)
    const stored = await loadGreetingDisplay(storyWs.fs)
    expect(stored).not.toBeNull()
    expect(stored!.messageId).toBe(String(greetingEvent!.data.message.id))
    expect(stored!.displayText).toContain('ember-secret-trigger-0')
    expect(stored!.displayText).toContain('<initvar>{"gold":88,"mood":"calm"}</initvar>')

    // 前端单条与批量渲染均完整还原原始 HTML 卡面，并返回 isGreeting + 优化统计
    const rendered = await service.renderOutputText({
      sessionId: agent.id,
      text: hostText,
      messageId: greetingEvent!.seq,
    })
    expect(rendered.isGreeting).toBe(true)
    expect(rendered.greetingOptimization).toBeDefined()
    expect(rendered.greetingOptimization!.mode).toBe('plain-text')
    expect(rendered.greetingOptimization!.scope).toBe('host-history')
    expect(rendered.greetingOptimization!.rawChars).toBeGreaterThan(15_000)
    expect(rendered.greetingOptimization!.promptChars).toBe(hostText.length)
    expect(rendered.html).toContain('ember-secret-trigger-0')
    expect(rendered.html).toContain('暮色旅店 · 第一夜')

    const batch = await service.renderOutputTexts({
      sessionId: agent.id,
      items: [{ text: hostText, messageId: greetingEvent!.seq }],
    })
    expect(batch.items[0]?.ok).toBe(true)
    if (batch.items[0]?.ok) {
      expect(batch.items[0].value.isGreeting).toBe(true)
      expect(batch.items[0].value.greetingOptimization?.mode).toBe('plain-text')
      expect(batch.items[0].value.html).toContain('ember-secret-trigger-0')
    }

    // Tavern Helper 与事件状态视图读取到完整展示原稿，且 historyRevision 严格一致
    const helperSnapshot = await getHelperSnapshot(ctx, state, agent.id, greetingEvent!.seq)
    expect(helperSnapshot.messages[0]?.message).toContain('<initvar>{"gold":88,"mood":"calm"}</initvar>')
    expect(helperSnapshot.messages[0]?.message).toContain('ember-secret-trigger-0')

    const eventState = await getHelperEventState(ctx, state, { sessionId: agent.id, storyId: binding.storyId! })
    expect(eventState.historyRevision).toBe(helperSnapshot.historyRevision)

    // 原生 MVU 初始化拿到含 <initvar> 的完整原稿，且提交校验 historyRevision 通过
    const mvuWork = await prepareHelperMvuJob(ctx, state, {
      sessionId: agent.id,
      storyId: binding.storyId!,
      runtimeId: 'rt-mvu-1',
    })
    expect(mvuWork.status).toBe('pending')
    expect(mvuWork.greeting).toContain('<initvar>{"gold":88,"mood":"calm"}</initvar>')
    expect(mvuWork.job).toBeDefined()
    const committed = await commitHelperMvuJob(ctx, state, {
      sessionId: agent.id,
      storyId: binding.storyId!,
      runtimeId: 'rt-mvu-1',
      jobId: mvuWork.job!.id,
      token: mvuWork.token!,
      data: { stat_data: { gold: 88, mood: 'calm' } },
    })
    expect(committed.status).toBe('idle')
  })

  it('swipeGreeting、编辑开场白与回退分支保持剧情隔离，不污染原会话原稿', async () => {
    expect(await enterGreetingConversation({ ctx, state }, agent.id)).toBe(true)
    const srcBinding = (await state.loadStoryBinding(agent.id))!
    const srcStory = await state.storyWorkspace(srcBinding.cardId, srcBinding.storyId!)
    expect(await loadGreetingDisplay(srcStory.fs)).not.toBeNull()

    // 1) swipe 到纯文本备选开场白：子剧情清理 greeting-display.json，原剧情保持不动
    const swiped = await swipeGreeting({ ctx, state }, agent.id, 1)
    const swipedBinding = (await state.loadStoryBinding(swiped.childSessionId))!
    const swipedStory = await state.storyWorkspace(swipedBinding.cardId, swipedBinding.storyId!)
    expect(await loadGreetingDisplay(swipedStory.fs)).toBeNull()
    expect(await loadGreetingDisplay(srcStory.fs)).not.toBeNull()

    // 2) 编辑开场白：getFloorAssistantMessage 预填完整原稿；保存后子分支删除旧原稿，展示使用用户新正文
    const greetingEvent = agent.session.snapshotEvents().find((e) => e.type === 'assistant/message')!
    const greetingId = String(greetingEvent.data.message.id)
    const prefill = await getFloorAssistantMessage({ ctx, state }, agent.id, greetingId)
    expect(prefill.text).toContain('ember-secret-trigger-0')

    const edited = await editAssistantMessage({ ctx, state }, agent.id, greetingId, '这是用户手动改写后的简洁开场白。')
    const editedBinding = (await state.loadStoryBinding(edited.childSessionId))!
    const editedStory = await state.storyWorkspace(editedBinding.cardId, editedBinding.storyId!)
    expect(await loadGreetingDisplay(editedStory.fs)).toBeNull()
    expect(await loadGreetingDisplay(srcStory.fs)).not.toBeNull()

    const editedSession = ctx.sessions.get(edited.childSessionId as SessionId)!
    const editedGreeting = editedSession.snapshotEvents().find((e) => e.type === 'assistant/message')!
    const editedRendered = await service.renderOutputText({
      sessionId: edited.childSessionId,
      text: '这是用户手动改写后的简洁开场白。',
      messageId: editedGreeting.seq,
    })
    expect(editedRendered.text).toContain('这是用户手动改写后的简洁开场白。')
    expect(editedRendered.html).toBeNull()
    expect(editedRendered.greetingOptimization).toBeUndefined()

    // 3) Helper editHelperMessages 修改第 0 条开场白同样清理子分支原稿
    const snap = await getHelperSnapshot(ctx, state, agent.id, greetingEvent.seq)
    const helperEdited = await editHelperMessages(ctx, state, agent.id, greetingEvent.seq, {
      storyId: srcBinding.storyId!,
      historyRevision: snap.historyRevision,
      edits: [{ message_id: 0, message: '脚本改写后的开场白' }],
    })
    expect(helperEdited.branch).not.toBeNull()
    const helperBranchBinding = (await state.loadStoryBinding(helperEdited.branch!.childSessionId))!
    const helperBranchStory = await state.storyWorkspace(helperBranchBinding.cardId, helperBranchBinding.storyId!)
    expect(await loadGreetingDisplay(helperBranchStory.fs)).toBeNull()

    // 4) 普通回退分支（保留开场白）会经 snapshotStory 继承 greeting-display.json
    const rolled = await rollbackToFloor({ ctx, state }, agent.id, greetingId)
    const rolledBinding = (await state.loadStoryBinding(rolled.childSessionId))!
    const rolledStory = await state.storyWorkspace(rolledBinding.cardId, rolledBinding.storyId!)
    const rolledDisplay = await loadGreetingDisplay(rolledStory.fs)
    expect(rolledDisplay).not.toBeNull()
    expect(rolledDisplay!.displayText).toContain('ember-secret-trigger-0')
  })

  it('会话迁移导出/导入自动携带 greeting-display.json，且损坏文件能容错降级', async () => {
    expect(await enterGreetingConversation({ ctx, state }, agent.id)).toBe(true)
    const archive = await snapshotSessionArchive(ctx, state, agent.id)
    expect(archive.files.some((f) => f.area === 'story' && f.path === GREETING_DISPLAY_FILE)).toBe(true)

    const destRoot = await mkdtemp(join(tmpdir(), 'tavern-greeting-import-'))
    const destCtx = new Context()
    try {
      await persistenceJsonl.apply(destCtx, { root: join(destRoot, 'host-sessions'), compression: 'none' })
      new SessionStore(destCtx)
      destCtx.provide('workspaceRegistry', {
        list: () => [{ id: 'ws-dest', path: destRoot, title: '目标工作区', sessionIds: [], attachSession: async () => {} }],
      } as never)
      const destState = new TavernState(
        {
          root: destRoot,
          characters: join(destRoot, 'characters'),
          lorebooks: join(destRoot, 'lorebooks'),
          presets: join(destRoot, 'presets'),
          personas: join(destRoot, 'personas'),
          regexDir: join(destRoot, 'regex'),
          sessions: join(destRoot, 'sessions'),
        },
        () => resolveConfig(rawConfig),
      )
      await destState.init()
      const destService = new TavernService(destCtx, destState, { get: () => rawConfig, update: async () => {} })

      const imported = await importSessionArchive(destCtx, destState, archive, 'ws-dest')
      const impBinding = (await destState.loadStoryBinding(imported.sessionId))!
      const impStory = await destState.storyWorkspace(impBinding.cardId, impBinding.storyId!)
      const impDisplay = await loadGreetingDisplay(impStory.fs)
      expect(impDisplay).not.toBeNull()
      expect(impDisplay!.displayText).toContain('ember-secret-trigger-0')

      // 破坏导入剧情的 greeting-display.json：展示与 helper 降级为宿主正文且不崩溃
      await writeFile(join(impStory.fs.root, 'state', 'greeting-display.json'), '{broken json', 'utf8')
      const impGreeting = archive.session.events.find((e) => e.type === 'assistant/message')!
      const hostText = (impGreeting.data as { message: { content: Array<{ type: string; text?: string }> } }).message.content
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
      const degraded = await destService.renderOutputText({
        sessionId: imported.sessionId,
        text: hostText,
        messageId: impGreeting.seq,
      })
      expect(degraded.html).toBeNull()
      expect(degraded.text).toContain('暮色旅店 · 第一夜')
      expect(degraded.greetingOptimization).toBeUndefined()

      const degradedHelper = await getHelperSnapshot(destCtx, destState, imported.sessionId, impGreeting.seq)
      const degradedEventState = await getHelperEventState(destCtx, destState, { sessionId: imported.sessionId, storyId: impBinding.storyId! })
      expect(degradedEventState.historyRevision).toBe(degradedHelper.historyRevision)
    } finally {
      await destCtx.fiber.dispose()
      await rm(destRoot, { recursive: true, force: true })
    }
  })

  it('旧会话（未分离日志）开启净化后，世界书扫描与 DeepSeek 投影副本均自动剥离 CSS/HTML 噪音且不篡改宿主日志', async () => {
    // 模拟旧会话：写入开场白时开关为 off
    rawConfig.prompts.greetingHtmlMode = 'off'
    await state.saveCharacterLorebook(cardId, {
      name: '测试内嵌书',
      entries: [
        { keys: ['ember-secret-trigger-0'], content: '不应被 CSS 类名误触发的世界书条目' },
        { keys: ['热苹果酒'], content: '正常叙事关键词命中的世界书条目' },
      ],
    })
    expect(await enterGreetingConversation({ ctx, state }, agent.id)).toBe(true)

    const beforeEvents = agent.session.snapshotEvents()
    const legacyGreeting = beforeEvents.find((e) => e.type === 'assistant/message')!
    const legacyRawText = legacyGreeting.data.message.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
    expect(legacyRawText).toContain('ember-secret-trigger-0')

    // 用户随后在设置里开启 plain-text 净化
    rawConfig.prompts.greetingHtmlMode = 'plain-text'

    // 0) 旧会话展示渲染如实返回 scope='request-copy' 与净化预览文本，仍完整渲染原始 HTML 卡面
    const legacyRendered = await service.renderOutputText({
      sessionId: agent.id,
      text: legacyRawText,
      messageId: legacyGreeting.seq,
    })
    expect(legacyRendered.isGreeting).toBe(true)
    expect(legacyRendered.html).toContain('ember-secret-trigger-0')
    expect(legacyRendered.greetingOptimization?.scope).toBe('request-copy')
    expect(legacyRendered.greetingOptimization?.promptPreview).toContain('热苹果酒')
    expect(legacyRendered.greetingOptimization?.promptPreview).not.toContain('ember-secret-trigger-0')

    // 1) pipeline 世界书扫描不再被 <style> 中的 CSS 类名误触发，同时正常命中叙事正文关键词
    const pipeline = await runTavernPipeline({ state, sessionId: agent.id, agent, mode: 'preview' })
    expect(pipeline).not.toBeNull()
    expect(pipeline!.turnContext).toContain('正常叙事关键词命中的世界书条目')
    expect(pipeline!.turnContext).not.toContain('不应被 CSS 类名误触发的世界书条目')
    expect(pipeline!.requestCleanup?.greetingHtmlMode).toBe('plain-text')

    // 2) DeepSeek 预设投影在请求副本中净化旧开场白，不修改 Session 原日志，并上报节省诊断
    agent.session.append('turn/start', { turn: 2 })
    const userMsg = createUserMessage({ content: [{ type: 'text', text: '来一杯苹果酒。' }], source: { kind: 'user' } })
    const plan: PresetRequestPlan = {
      version: 1,
      sessionId: agent.id,
      turn: 2,
      standingText: BOUND_DISCIPLINE,
      contextText: TURN_PLAYBOOK,
      cleanup: { hideHarnessIdentity: false, dropWorkspaceInstructions: false, greetingHtmlMode: 'plain-text' },
      layout: {
        version: 1,
        history: [
          { inputIndex: 0, messageId: String(legacyGreeting.data.message.id), role: 'assistant', chat: true },
          { inputIndex: 1, messageId: String(userMsg.id), role: 'user', chat: true },
        ],
        entries: [],
      },
    }
    const carrier = attachPresetPlanMessage(userMsg, plan)
    agent.session.append('user/message', carrier, { surfaceOp: 'append' })
    const sysMsg = createSystemMessage(`宿主系统前缀\n${BOUND_DISCIPLINE}`)

    const diagnostics: PresetProjectionDiagnostic[] = []
    const projected = projectPresetRequest(
      {
        provider: 'deepseek-official',
        model: 'deepseek-chat',
        sessionId: agent.id,
        messages: [sysMsg, legacyGreeting.data.message, carrier],
      },
      agent.session,
      { onDiagnostic: (d) => diagnostics.push(d) },
    )

    const projectedGreeting = projected.messages.find((m) => m.id === legacyGreeting.data.message.id)
    expect(projectedGreeting).toBeDefined()
    const sentGreetingText = projectedGreeting!.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
    expect(sentGreetingText).toContain('热苹果酒')
    expect(sentGreetingText).not.toContain('ember-secret-trigger-0')
    expect(sentGreetingText).not.toContain('<style')

    // 宿主不可变 Session 原消息毫发无损
    const afterGreeting = agent.session.snapshotEvents().find((e) => e.seq === legacyGreeting.seq)!
    expect(afterGreeting.data.message.content[0]).toEqual(legacyGreeting.data.message.content[0])

    // 诊断精确报告节省字符与 Token
    const cleanupDiag = diagnostics.find((d) => d.kind === 'request-cleanup')
    expect(cleanupDiag).toBeDefined()
    if (cleanupDiag?.kind === 'request-cleanup') {
      expect(cleanupDiag.greetingHtmlMode).toBe('plain-text')
      expect(cleanupDiag.greetingCharsSaved).toBeGreaterThan(15_000)
      expect(cleanupDiag.greetingTokensSavedEst).toBeGreaterThan(3_000)
    }
  })

  it('只读 doctor 放行 >1 MiB（不超过 4 MiB）的 state/greeting-display.json 且不泄露卡面正文', async () => {
    const doctorHome = await mkdtemp(join(tmpdir(), 'tavern-greeting-doctor-'))
    try {
      const root = join(doctorHome, 'dsh-tavern')
      await Promise.all([
        'characters', 'library/lorebooks', 'library/presets', 'personas', 'regex', 'sessions',
      ].map((p) => mkdir(join(root, p), { recursive: true })))
      const cardRoot = join(root, 'characters', 'heavy-card-12345678')
      const storyId = 'story-00000000-0000-4000-8000-000000000001'
      const storyRoot = join(cardRoot, 'stories', storyId)
      await mkdir(storyRoot, { recursive: true })
      await writeFile(join(cardRoot, 'card.json'), JSON.stringify({ name: '重型前端卡', description: 'desc' }))
      await writeFile(join(storyRoot, 'story.json'), JSON.stringify({
        version: 1, id: storyId, sessionId: 'sess-doc-1', createdAt: new Date(0).toISOString(), migrated: false,
      }))
      // 超过通用 1 MiB JSON 上限，但小于 4 MiB 的 MAX_GREETING_DISPLAY_BYTES
      const hugeHtml = `<style>${'.heavy-rule{background:#123456;padding:12px}'.repeat(32_000)}</style><p>绝密卡面正文SECRET_BODY</p>`
      expect(Buffer.byteLength(hugeHtml, 'utf8')).toBeGreaterThan(1_100_000)
      const promptText = '绝密卡面正文SECRET_BODY'
      await saveGreetingDisplay(new WorkspaceFs(storyRoot), {
        version: 1,
        messageId: 'msg-doc-1',
        promptHash: greetingPromptHash(promptText),
        mode: 'plain-text',
        displayText: hugeHtml,
        rawChars: hugeHtml.length,
        promptChars: promptText.length,
        rawTokensEst: 300_000,
        promptTokensEst: 10,
        placeholderFallback: false,
      })

      const report = await runDoctor({ home: doctorHome, nodeVersion: '24.1.0', pluginVersion: '0.6.0' })
      expect(report.ok).toBe(true)
      expect(report.issues.filter((i) => i.severity === 'error')).toEqual([])
      expect(JSON.stringify(report)).not.toContain('SECRET_BODY')
    } finally {
      await rm(doctorHome, { recursive: true, force: true })
    }
  })

  it('资产工具路径白名单拒绝读取 state/greeting-display.json，编辑 HTML 开场白与脚本改写均保持分离优化，且原生 MVU 沙箱与宿主原生分支完整兼容', async () => {
    // 1) 模型资产工具不得读取或枚举 state/greeting-display.json
    const denied = resolveReadableAssetPath('state/greeting-display.json')
    expect(denied.ok).toBe(false)
    expect(resolveReadableAssetPath('state/./greeting-display.json').ok).toBe(false)

    // 2) 首轮输入补偿入口 ensureGreeting 同样走分离落盘
    expect(await ensureGreeting({ ctx, state }, agent.id)).toBe(true)
    const srcBinding = (await state.loadStoryBinding(agent.id))!
    const greetingEvent = agent.session.snapshotEvents().find((e) => e.type === 'assistant/message')!
    const greetingId = String(greetingEvent.data.message.id)

    // 3) 真实 cardMvuRunner 沙箱校验：分离后的 work.job.text（精简正文）与 work.snapshot.messages[0].message / work.greeting（完整 HTML + <initvar>）可通过校验并完成初始化
    const mvuWork = await prepareHelperMvuJob(ctx, state, {
      sessionId: agent.id,
      storyId: srcBinding.storyId!,
      runtimeId: 'rt-card-runner',
    })
    expect(mvuWork.status).toBe('pending')
    expect(mvuWork.job!.text).not.toContain('<style')
    expect(mvuWork.greeting).toContain('<initvar>{"gold":88,"mood":"calm"}</initvar>')
    expect(mvuWork.snapshot!.messages[0]!.message).toContain('<initvar>{"gold":88,"mood":"calm"}</initvar>')

    const messageListeners: Array<(event: MessageEvent) => void> = []
    const posted: Array<Record<string, unknown>> = []
    const fakeParent = { postMessage: (msg: Record<string, unknown>) => { posted.push(msg) } }
    const fakeWindow = {
      __dshTavernEventRuntimeId: 'rt-sandbox-1',
      refreshHelperSnapshot: async () => mvuWork.snapshot,
      YAML: { parse: (s: string) => JSON.parse(s) },
      __dshTavernMvuInitialize: async (value: Record<string, unknown>) => value,
      addEventListener: (_type: string, fn: (event: MessageEvent) => void) => { messageListeners.push(fn) },
      removeEventListener: (_type: string, fn: (event: MessageEvent) => void) => {
        const idx = messageListeners.indexOf(fn)
        if (idx >= 0) messageListeners.splice(idx, 1)
      },
    }
    const prevWindow = globalThis.window
    const prevParent = (globalThis as { parent?: unknown }).parent
    Object.assign(globalThis, { window: fakeWindow, parent: fakeParent })
    let disposeRunner: (() => void) | undefined
    try {
      disposeRunner = installCardMvuRunner(createHelperMvuInitialData, helperJson)
      for (const fn of [...messageListeners]) {
        fn({
          source: fakeParent,
          data: {
            source: 'dsh-tavern-card',
            action: 'helperMvuRun',
            runtimeId: 'rt-sandbox-1',
            requestId: 'req-mvu-1',
            work: mvuWork,
          },
        } as unknown as MessageEvent)
      }
      await new Promise((r) => setTimeout(r, 30))
    } finally {
      disposeRunner?.()
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else Object.assign(globalThis, { window: prevWindow })
      if (prevParent === undefined) delete (globalThis as { parent?: unknown }).parent
      else Object.assign(globalThis, { parent: prevParent })
    }
    const mvuResult = posted.find((m) => m.action === 'helperMvuResult')
    expect(mvuResult?.ok).toBe(true)
    expect((mvuResult?.data as { stat_data?: { gold?: number; mood?: string } })?.stat_data).toMatchObject({ gold: 88, mood: 'calm' })
    const mvuCommitted = await commitHelperMvuJob(ctx, state, {
      sessionId: agent.id,
      storyId: srcBinding.storyId!,
      runtimeId: 'rt-card-runner',
      jobId: mvuWork.job!.id,
      token: mvuWork.token!,
      data: mvuResult!.data,
    })
    expect(mvuCommitted.status).toBe('idle')

    // 4) 编辑带 HTML 的开场白（仅修改正文里的一个词）：子分支宿主日志仍保持精简，且 greeting-display.json 绑定到新 messageId
    const editedHtml = HEAVY_HTML_GREETING.replace('热苹果酒', '温蜂蜜酒')
    const edited = await editAssistantMessage({ ctx, state }, agent.id, greetingId, editedHtml)
    const editedSession = ctx.sessions.get(edited.childSessionId as SessionId)!
    const editedEvent = editedSession.snapshotEvents().find((e) => e.type === 'assistant/message')!
    const editedHostText = editedEvent.data.message.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
    expect(editedHostText).toContain('温蜂蜜酒')
    expect(editedHostText).not.toContain('<style')
    expect(editedHostText.length).toBeLessThan(300)

    const editedBinding = (await state.loadStoryBinding(edited.childSessionId))!
    const editedStory = await state.storyWorkspace(editedBinding.cardId, editedBinding.storyId!)
    const editedDisplay = await loadGreetingDisplay(editedStory.fs)
    expect(editedDisplay).not.toBeNull()
    expect(editedDisplay!.messageId).toBe(String(editedEvent.data.message.id))
    expect(editedDisplay!.displayText).toContain('温蜂蜜酒')
    const editedRendered = await service.renderOutputText({
      sessionId: edited.childSessionId,
      text: editedHostText,
      messageId: editedEvent.seq,
    })
    expect(editedRendered.html).toContain('ember-secret-trigger-0')
    expect(editedRendered.html).toContain('温蜂蜜酒')
    expect(editedRendered.greetingOptimization?.scope).toBe('host-history')

    // 5) Helper editHelperMessages 改写第 0 条开场白为新 HTML 同样保持分离落盘
    const snap = await getHelperSnapshot(ctx, state, agent.id, greetingEvent.seq)
    const scriptHtml = HEAVY_HTML_GREETING.replace('热苹果酒', '热红酒')
    const helperEdited = await editHelperMessages(ctx, state, agent.id, greetingEvent.seq, {
      storyId: srcBinding.storyId!,
      historyRevision: snap.historyRevision,
      edits: [{ message_id: 0, message: scriptHtml }],
    })
    expect(helperEdited.branch).not.toBeNull()
    const hChild = ctx.sessions.get(helperEdited.branch!.childSessionId as SessionId)!
    const hEvent = hChild.snapshotEvents().find((e) => e.type === 'assistant/message')!
    const hHostText = hEvent.data.message.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
    expect(hHostText).toContain('热红酒')
    expect(hHostText).not.toContain('<style')
    const hSnap = await getHelperSnapshot(ctx, state, helperEdited.branch!.childSessionId, hEvent.seq)
    expect(hSnap.messages[0]?.message).toContain('热红酒')
    expect(hSnap.messages[0]?.message).toContain('ember-secret-trigger-0')

    // 6) 宿主原生分支（adoptHostFork）继承 greeting-display.json 且保留原 messageId，无损渲染原稿
    const nativeFork = legacyFork(ctx, agent.session)
    const adopted = await adoptHostFork({ ctx, state }, nativeFork)
    expect(adopted).toBe(true)
    const forkGreeting = nativeFork.snapshotEvents().find((e) => e.type === 'assistant/message')!
    const forkHostText = forkGreeting.data.message.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
    expect(forkHostText).not.toContain('<style')
    const forkRendered = await service.renderOutputText({
      sessionId: nativeFork.id,
      text: forkHostText,
      messageId: forkGreeting.seq,
    })
    expect(forkRendered.html).toContain('ember-secret-trigger-0')
    expect(forkRendered.greetingOptimization?.scope).toBe('host-history')
  })
})
