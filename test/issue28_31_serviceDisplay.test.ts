/**
 * Issue #28 / #31 与服务展示/模板展示回归测试：
 * 覆盖 `renderTemplateDisplay`（伪标签预清理与引用缩进代码守卫）、
 * `presentTemplateDisplayResult`（展示正则可见伪标签、跨片段闭标签与合样、机读隐私）、
 * `TavernService.renderOutputText` / `renderOutputTexts`（#28/#31 开场白与普通回复、
 * 模板续写隔离 `[RENDER:BEFORE]`/`[RENDER:AFTER]`/带标题 iframe/格式化片段、
 * `allowHtml=false` 续写、纯 HTML 模板不回退围栏文本、坏聊天书降级标记进 `parts`、
 * `hideIncompleteHtml` 跳过空 markdown 片段）。
 */
import { Session } from './hostSessionFixture.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { type SessionEvent } from '@deepseek-ai/dsh-session'
import type { TavernSettingsScope } from '../src/node/config.js'
import { resolveConfig, TavernConfigSchema, type TavernConfigRaw } from '../src/node/config.js'
import { TavernState } from '../src/node/state.js'
import { TavernService } from '../src/node/service.js'
import { parseJsonCard } from '../src/state/card.js'
import { importCard } from '../src/state/workspace.js'
import { saveBinding } from '../src/node/bindings.js'
import { onTurnEnd, onTurnStart } from '../src/node/sessionLifecycle.js'
import { CHAT_BOOK_CORRUPT_MESSAGE, runTavernPipeline } from '../src/node/pipeline.js'
import { isolated } from '../src/node/isolated.js'
import { presentTemplateDisplayResult } from '../src/node/templateDisplay.js'
import { enterGreetingConversation } from '../src/node/floors.js'
import { chatPickSeed } from '../src/core/binding.js'
import { expandMacros } from '../src/core/macros.js'
import { MVU_STATUS_PLACEHOLDER } from '../src/core/mvuStatusDisplay.js'
import { loadTemplateOutputs, loadTemplateState, saveTemplateState } from '../src/state/template.js'
import { emptyTemplateScopes, type TemplateContext } from '../src/core/template.js'
import { parseLorebook } from '../src/state/lorebook.js'
import { isPlainDetailsHtml } from '../src/core/plainDetails.js'
import { TAVERN_GREETING_SOURCE } from '../src/core/greetingLog.js'
import { CONTINUE_INSTRUCTION_PREFIX } from '../src/core/dshPrompt.js'
import { expandRenderedOutputBatch } from '../src/client/renderBatch.js'
import type { RegexRule } from '../src/core/types.js'

const ISSUE_28_REPRO = [
  '<Adventurer Profile>',
  '```json',
  '{"name": "Silvia", "hp": 100}',
  '```',
  '<details><summary>契约列表</summary>',
  '>契约者: 希尔薇',
  '</details>',
  '</Adventurer Profile>',
].join('\n')

const ISSUE_31_REPRO = [
  '<details>',
  '<summary>你可以从列表中选择一个家庭和地区开始冒险',
  '',
  '### 中央大陆',
  '1. 鲁迪乌斯·格雷拉特',
  '2. 希露菲叶特',
  '</details>',
].join('\n')

const makeTemplateContext = (patch: Partial<TemplateContext> = {}): TemplateContext => ({
  variables: emptyTemplateScopes(),
  char: 'Alice',
  user: 'Bob',
  card: {},
  entries: [],
  presets: [],
  history: [],
  now: 1000,
  seed: 1,
  phase: 'render',
  ...patch,
})

const renderTemplate = (text: string, entries: unknown[] = []) =>
  isolated('template', {
    texts: [text],
    context: makeTemplateContext({ entries: parseLorebook({ entries }, { source: 'character', sourceRef: 'card' }) }),
    decorateOutput: true,
  })

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

async function createServiceHarness(cardInput: Record<string, unknown>, configPatch: Partial<TavernConfigRaw> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'tavern-issue28-31-'))
  roots.push(root)
  const paths = {
    root,
    characters: join(root, 'characters'),
    lorebooks: join(root, 'lorebooks'),
    presets: join(root, 'presets'),
    personas: join(root, 'personas'),
    regexDir: join(root, 'regex'),
    sessions: join(root, 'sessions'),
  }
  const state = new TavernState(paths, () => resolveConfig({}))
  await state.init()
  const { cardId } = await importCard(paths.characters, parseJsonCard(cardInput))
  const sessions = new Map<string, Session>()
  const config: TavernConfigRaw = { ...(TavernConfigSchema as (input: unknown) => TavernConfigRaw)({}), ...configPatch }
  const ctx = {
    logger: { warn: () => {}, info: () => {}, error: () => {} },
    reflect: { provide: () => {} },
    get: () => undefined,
    sessions: { get: (id: string) => sessions.get(id) },
  } as unknown as Context
  const service = new TavernService(ctx, state, { get: () => config } as unknown as TavernSettingsScope)
  return { root, paths, state, cardId, sessions, config, service }
}

function appendContinueNotice(session: Session): void {
  session.append(
    'user/message',
    createUserMessage({
      content: [{ type: 'text', text: `${CONTINUE_INSTRUCTION_PREFIX}继续上文未完成的内容` }],
      source: { kind: 'dsh-tavern', form: 'notice' } as unknown as Parameters<typeof createUserMessage>[0]['source'],
    }),
    { surfaceOp: 'append' },
  )
}

function appendAssistantTurn(
  session: Session,
  turn: number,
  text: string,
  finishKind: 'stop' | 'max-tokens',
): SessionEvent<'assistant/message'> {
  const event = session.append(
    'assistant/message',
    {
      turn,
      step: 1,
      message: createAssistantMessage({
        source: { provider: 'factory', model: 'factory' },
        content: [{ type: 'text', text }],
      }),
      stream: [{ type: 'chunk', time: 0, chunk: { type: 'finish', reason: { kind: finishKind } } }],
    },
    { surfaceOp: 'append' },
  )
  session.append('turn/end', { turn, reason: { kind: finishKind === 'stop' ? 'completed' : 'max-tokens' } })
  return event
}

describe('renderTemplateDisplay：伪标签预清理与引用块缩进代码守卫', () => {
  it('含内联 HTML 片段的 #28 文本在 formatMessage 前剥离自定义伪标签，不触发 Type 7 HTML 块吞掉 JSON 围栏', async () => {
    const source = [
      '<Adventurer Profile>',
      '<b>状态总览</b>',
      '```json',
      '{"hp": 100, "mp": 50}',
      '```',
      '<details><summary>契约列表</summary>',
      '>契约者: 希尔薇',
      '</details>',
      '</Adventurer Profile> 补充说明',
    ].join('\n')
    const result = await renderTemplate(source)
    const parts = result.parts[0]!
    expect(parts).toHaveLength(3)
    expect(parts[0]!.kind).toBe('html')
    expect(parts[0]!.text).toContain('<b>状态总览</b>')
    expect(parts[0]!.text).toContain('<pre><code class="language-json">')
    expect(parts[0]!.text).not.toContain('Adventurer Profile')
    expect(parts[1]).toEqual({
      kind: 'html',
      text: '<details><summary>契约列表</summary>\n>契约者: 希尔薇\n</details>',
    })
    expect(isPlainDetailsHtml(parts[1]!.text)).toBe(true)
    expect(parts[2]).toEqual({ kind: 'markdown', text: '补充说明' })
  })

  it('纯 Markdown 的 #28 与未闭合 summary 的 #31 在模板展示中均保持原生折叠块与干净代码围栏', async () => {
    const r28 = await renderTemplate(ISSUE_28_REPRO)
    expect(r28.parts[0]).toEqual([
      { kind: 'markdown', text: '```json\n{"name": "Silvia", "hp": 100}\n```' },
      { kind: 'html', text: '<details><summary>契约列表</summary>\n>契约者: 希尔薇\n</details>' },
    ])
    expect(isPlainDetailsHtml(r28.parts[0]![1]!.text)).toBe(true)

    const r31 = await renderTemplate(ISSUE_31_REPRO)
    expect(r31.parts[0]).toEqual([{ kind: 'html', text: ISSUE_31_REPRO }])
    expect(isPlainDetailsHtml(r31.parts[0]![0]!.text)).toBe(true)
  })

  it('hasFragmentHtml 按 CommonMark 引用前缀与四列制表位跳过缩进代码，不误升格为沙箱 HTML', async () => {
    for (const indented of [
      '>     <b>引用内四空格缩进代码</b>',
      '前文\n\n   \t<b>三空格加制表符缩进代码</b>',
      '>\t  <b>引用后制表符加两空格共四列</b>',
    ]) {
      const result = await renderTemplate(indented)
      expect(result.parts[0]).toEqual([{ kind: 'markdown', text: indented }])
    }

    const normalQuoteHtml = '>   <b>引用内正常内联 HTML</b>'
    const formatted = await renderTemplate(normalQuoteHtml)
    expect(formatted.parts[0]).toHaveLength(1)
    expect(formatted.parts[0]![0]!.kind).toBe('html')
    expect(formatted.parts[0]![0]!.text).toContain('<b>引用内正常内联 HTML</b>')
  })
})

describe('presentTemplateDisplayResult：展示正则保留伪标签、跨片段合样与隐私边界', () => {
  const macroCtx = { char: 'Alice', user: 'Bob', outlets: {} }

  it('展示正则在净化前可见自定义伪标签并可转换为 HTML 卡面', async () => {
    const rule: RegexRule = {
      id: 'profile-card',
      name: 'Profile Card',
      find: '/<Adventurer Profile>([\\s\\S]*?)<\\/Adventurer Profile>/g',
      replace: '<div class="profile">$1</div>',
      enabled: true,
      scopes: ['output'],
      timing: ['render'],
      minDepth: null,
      maxDepth: null,
      substituteRegex: 0,
      source: 'card',
    }
    const input = [{ kind: 'markdown' as const, text: '<Adventurer Profile>\nHP: 100\n</Adventurer Profile>' }]
    const direct = presentTemplateDisplayResult(input, [rule], macroCtx)
    expect(direct.parts).toEqual([{ kind: 'html', text: '<div class="profile">\nHP: 100\n</div>' }])

    const viaWorker = await isolated('display', { parts: input, rules: [rule], macroCtx })
    expect(viaWorker.parts).toEqual(direct.parts)
  })

  it('无匹配正则时跨片段共享自定义伪标签名，彻底清理 `</Adventurer Profile> suffix` 与 `</status1> suffix`', () => {
    const multiWord = presentTemplateDisplayResult(
      [
        { kind: 'markdown', text: '<Adventurer Profile>\n前文' },
        { kind: 'html', text: '<details><summary>契约</summary>希尔薇</details>' },
        { kind: 'markdown', text: '</Adventurer Profile> 尾注' },
      ],
      [],
      macroCtx,
    )
    expect(multiWord.parts).toEqual([
      { kind: 'markdown', text: '前文' },
      { kind: 'html', text: '<details><summary>契约</summary>希尔薇</details>' },
      { kind: 'markdown', text: '尾注' },
    ])

    const singleWord = presentTemplateDisplayResult(
      [
        { kind: 'markdown', text: '<status1>\n前文' },
        { kind: 'html', text: '<details><summary>属性</summary>力量 10</details>' },
        { kind: 'markdown', text: '</status1> 尾注' },
      ],
      [],
      macroCtx,
    )
    expect(singleWord.parts).toEqual([
      { kind: 'markdown', text: '前文' },
      { kind: 'html', text: '<details><summary>属性</summary>力量 10</details>' },
      { kind: 'markdown', text: '尾注' },
    ])
  })

  it('跨片段分离 `<style>` 在展示正则之后统一合并至目标 HTML 卡面，不提前丢失', () => {
    const result = presentTemplateDisplayResult(
      [
        { kind: 'markdown', text: '<style>.hero-card{color:red}</style>' },
        { kind: 'markdown', text: '旁白' },
        { kind: 'markdown', text: '<div class="hero-card">角色卡</div>' },
      ],
      [],
      macroCtx,
    )
    expect(result.parts).toEqual([
      { kind: 'markdown', text: '旁白' },
      { kind: 'html', text: '<style>.hero-card{color:red}</style>\n<div class="hero-card">角色卡</div>' },
    ])
  })

  it('跨片段 `<think>` 覆盖带标题 HTML 时，在展示正则前即丢弃隐藏片段与标题，即使存在 `^$` 规则也不泄漏', () => {
    const matchEmptyRule: RegexRule = {
      id: 'empty-inject',
      name: 'Empty Inject',
      find: '/^$/g',
      replace: '<div>INJECTED</div>',
      enabled: true,
      scopes: ['output'],
      timing: ['render'],
      minDepth: null,
      maxDepth: null,
      substituteRegex: 0,
      source: 'user',
    }
    const result = presentTemplateDisplayResult(
      [
        { kind: 'markdown', text: '前文<think>' },
        { kind: 'html', text: '<div>跨段秘密</div>', title: '隐藏标题' },
        { kind: 'markdown', text: '秘密尾</think>公开正文' },
      ],
      [matchEmptyRule],
      macroCtx,
    )
    expect(result.parts).toEqual([
      { kind: 'markdown', text: '前文' },
      { kind: 'markdown', text: '公开正文' },
    ])
    expect(JSON.stringify(result.parts)).not.toMatch(/跨段秘密|隐藏标题|INJECTED/)
  })
})

describe('TavernService：#28/#31 展示、模板续写隔离、allowHtml 与降级边界', () => {
  it('普通与 EJS 开场白及批量渲染对 #28/#31 保持一致；纯 HTML 模板回复 `text` 为空而非围栏源码', async () => {
    const { paths, state, cardId, sessions, config, service } = await createServiceHarness({
      name: 'Silvia',
      description: '冒险者',
      first_mes: ISSUE_28_REPRO,
    })
    const session = Session.create('session-greetings' as Session['id'])
    sessions.set(session.id, session)
    await saveBinding(paths, {
      sessionId: session.id,
      cardId,
      cardName: 'Silvia',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    const ejsIssue31 = '<% setvar("region", "中央大陆") %><details>\n<summary>你可以从列表中选择一个家庭和地区\n\n### <%- getvar("region") %>\n1. 鲁迪乌斯\n</details>'
    const ev28 = session.append('assistant/message', {
      turn: 0,
      step: 0,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: ISSUE_28_REPRO }], source: TAVERN_GREETING_SOURCE }),
    }, { surfaceOp: 'append' })
    const ev31 = session.append('assistant/message', {
      turn: 0,
      step: 0,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: ISSUE_31_REPRO }], source: TAVERN_GREETING_SOURCE }),
    }, { surfaceOp: 'append' })
    const evEjs31 = session.append('assistant/message', {
      turn: 0,
      step: 0,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: ejsIssue31 }], source: TAVERN_GREETING_SOURCE }),
    }, { surfaceOp: 'append' })

    const out28 = await service.renderOutputText({ sessionId: session.id, messageId: ev28.seq, text: ISSUE_28_REPRO })
    expect(out28.parts).toEqual([
      { kind: 'markdown', text: '```json\n{"name": "Silvia", "hp": 100}\n```' },
      { kind: 'html', text: '<details><summary>契约列表</summary>\n>契约者: 希尔薇\n</details>' },
    ])
    expect(out28.text).toBe('```json\n{"name": "Silvia", "hp": 100}\n```')
    expect(out28.helper?.messages).toBeUndefined()

    const out31 = await service.renderOutputText({ sessionId: session.id, messageId: ev31.seq, text: ISSUE_31_REPRO })
    expect(out31.parts).toEqual([{ kind: 'html', text: ISSUE_31_REPRO }])
    expect(out31.htmls).toEqual([ISSUE_31_REPRO])
    expect(out31.text).toBe('')
    expect(out31.helper?.messages).toBeUndefined()

    // #31 P1-5：纯 HTML 模板开场白开启交互卡时返回 `text: ''`，绝不回退 `presentRenderedOutput(named, false).text` 的围栏源码。
    const outEjs31 = await service.renderOutputText({ sessionId: session.id, messageId: evEjs31.seq, text: ejsIssue31 })
    const expectedEjs31Html = '<details>\n<summary>你可以从列表中选择一个家庭和地区\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>'
    expect(outEjs31.parts).toEqual([{ kind: 'html', text: expectedEjs31Html }])
    expect(outEjs31.htmls).toEqual([expectedEjs31Html])
    expect(outEjs31.text).toBe('')
    expect(outEjs31.helper?.messages).toBeUndefined()

    // 批量渲染结果与逐条渲染完全一致。
    const batch = await service.renderOutputTexts({
      sessionId: session.id,
      items: [
        { messageId: ev28.seq, text: ISSUE_28_REPRO },
        { messageId: ev31.seq, text: ISSUE_31_REPRO },
        { messageId: evEjs31.seq, text: ejsIssue31 },
      ],
    })
    const expanded = expandRenderedOutputBatch(batch)
    expect(expanded[0]).toEqual({ ok: true, value: out28 })
    expect(expanded[1]).toEqual({ ok: true, value: out31 })
    expect(expanded[2]).toEqual({ ok: true, value: outEjs31 })

    // 关闭交互卡后，EJS #31 开场白正确降级为围栏 Markdown 且不泄漏原始 EJS。
    config.interactiveCards = false
    const disabledEjs31 = await service.renderOutputText({ sessionId: session.id, messageId: evEjs31.seq, text: ejsIssue31 })
    expect(disabledEjs31.htmls).toEqual([])
    expect(disabledEjs31.text).toContain('### 中央大陆')
    expect(disabledEjs31.text).not.toContain('<%')
    expect(disabledEjs31.parts?.every(part => part.kind === 'markdown')).toBe(true)

    // 确认只读展示未污染模板状态文件。
    const binding = (await state.loadBinding(session.id))!
    const ws = await state.storyWorkspace(cardId, binding.storyId)
    expect(await ws.fs.readText('state/template.json')).toBeNull()
  })

  it('模板续写 Repro A：`[RENDER:BEFORE]` 横幅不被前轮未闭合 `<details>` 吞入，折叠块保持原生渲染', async () => {
    const { paths, state, cardId, sessions, service } = await createServiceHarness({
      name: 'Mushoku',
      description: '角色',
      character_book: {
        entries: [
          { uid: 1, comment: 'header', content: '@@render_before\n<div class="banner">HEADER</div>' },
        ],
      },
    })
    const session = Session.create('session-repro-a' as Session['id'])
    sessions.set(session.id, session)
    await saveBinding(paths, {
      sessionId: session.id,
      cardId,
      cardName: 'Mushoku',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    // Turn 1：在 `<details>` 内部因 max-tokens 截断（未写入 template outputs）。
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '开始' }] }), { surfaceOp: 'append' })
    const turn1Text = '<details>\n<summary>你可以从列表中选择一个家庭和地区\n\n### 中央大陆\n'
    await onTurnStart(state, session.id, 1)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '开始' }] })
    appendAssistantTurn(session, 1, turn1Text, 'max-tokens')
    await onTurnEnd(state, session.id, session)

    // Turn 2：续写补齐 `</details>` 并正常 stop（写入 `stored.outputs[seq2]`，带 `[RENDER:BEFORE]`）。
    session.append('turn/start', { turn: 2 })
    appendContinueNotice(session)
    const turn2Text = '1. 鲁迪乌斯\n</details>'
    await onTurnStart(state, session.id, 2)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '开始' }, { role: 'assistant', content: turn1Text }] })
    const ev2 = appendAssistantTurn(session, 2, turn2Text, 'stop')
    await onTurnEnd(state, session.id, session)

    const out = await service.renderOutputText({ sessionId: session.id, messageId: ev2.seq, text: turn2Text })
    const expectedDetails = '<details>\n<summary>你可以从列表中选择一个家庭和地区\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>'
    expect(out.parts).toEqual([
      { kind: 'html', text: '<div class="banner">HEADER</div>' },
      { kind: 'html', text: expectedDetails },
    ])
    expect(isPlainDetailsHtml(out.parts![1]!.text)).toBe(true)
    expect(out.text).toBe('')
  })

  it('模板续写 Repro B：`[RENDER:BEFORE]` 横幅不被前轮未闭合 JSON 围栏吞入，且孤立 `</Adventurer Profile>` 被清理', async () => {
    const { paths, state, cardId, sessions, service } = await createServiceHarness({
      name: 'Adventurer',
      description: '角色',
      character_book: {
        entries: [
          { uid: 1, comment: 'header', content: '@@render_before\n<div class="banner">HEADER</div>' },
        ],
      },
    })
    const session = Session.create('session-repro-b' as Session['id'])
    sessions.set(session.id, session)
    await saveBinding(paths, {
      sessionId: session.id,
      cardId,
      cardName: 'Adventurer',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '查看面板' }] }), { surfaceOp: 'append' })
    const turn1Text = '<Adventurer Profile>\n```json\n{"a": 1,\n'
    await onTurnStart(state, session.id, 1)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '查看面板' }] })
    appendAssistantTurn(session, 1, turn1Text, 'max-tokens')
    await onTurnEnd(state, session.id, session)

    session.append('turn/start', { turn: 2 })
    appendContinueNotice(session)
    const turn2Text = '"b": 2}\n```\n</Adventurer Profile>'
    await onTurnStart(state, session.id, 2)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '查看面板' }, { role: 'assistant', content: turn1Text }] })
    const ev2 = appendAssistantTurn(session, 2, turn2Text, 'stop')
    await onTurnEnd(state, session.id, session)

    const out = await service.renderOutputText({ sessionId: session.id, messageId: ev2.seq, text: turn2Text })
    expect(out.parts).toEqual([
      { kind: 'html', text: '<div class="banner">HEADER</div>' },
      { kind: 'markdown', text: '```json\n"b": 2}\n```' },
    ])
    expect(out.text).toBe('```json\n"b": 2}\n```')
    expect(JSON.stringify(out.parts)).not.toContain('Adventurer Profile')
  })

  it('模板续写 Repro C：`[RENDER:AFTER]` 的 `@@iframe` 标题与 `@@message_formatting` 产物在续写后完整保留', async () => {
    const { paths, state, cardId, sessions, service } = await createServiceHarness({
      name: 'StatusCard',
      description: '角色',
      character_book: {
        entries: [
          { uid: 1, comment: 'status-frame', order: 1, content: '@@render_after\n@@iframe 状态栏\n<div>HP: 100</div>' },
          { uid: 2, comment: 'status-note', order: 2, content: '@@render_after\n@@message_formatting\n**状态良好**' },
        ],
      },
    })
    const session = Session.create('session-repro-c' as Session['id'])
    sessions.set(session.id, session)
    await saveBinding(paths, {
      sessionId: session.id,
      cardId,
      cardName: 'StatusCard',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '出发' }] }), { surfaceOp: 'append' })
    const turn1Text = '<details><summary>旅途记录</summary>\n第一行\n'
    await onTurnStart(state, session.id, 1)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '出发' }] })
    appendAssistantTurn(session, 1, turn1Text, 'max-tokens')
    await onTurnEnd(state, session.id, session)

    session.append('turn/start', { turn: 2 })
    appendContinueNotice(session)
    const turn2Text = '第二行\n</details>'
    await onTurnStart(state, session.id, 2)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '出发' }, { role: 'assistant', content: turn1Text }] })
    const ev2 = appendAssistantTurn(session, 2, turn2Text, 'stop')
    await onTurnEnd(state, session.id, session)

    const out = await service.renderOutputText({ sessionId: session.id, messageId: ev2.seq, text: turn2Text })
    expect(out.parts).toHaveLength(3)
    expect(out.parts![0]).toEqual({ kind: 'html', text: '<details><summary>旅途记录</summary>\n第一行\n第二行\n</details>' })
    expect(out.parts![1]).toEqual({ kind: 'html', text: '<div>HP: 100</div>', title: '状态栏' })
    expect(out.parts![2]!.kind).toBe('html')
    expect(out.parts![2]!.text).toContain('<strong>状态良好</strong>')
  })

  it('前轮已落盘 `[RENDER:AFTER]` 时，后续续写只沿前轮正文拼接，不把前轮后置卡拉进本轮折叠块', async () => {
    const { paths, state, cardId, sessions, service } = await createServiceHarness({
      name: 'ChainCard',
      description: '角色',
      character_book: {
        entries: [
          { uid: 1, comment: 'after-card', content: '@@render_after\n<div class="turn-after">AFTER_CARD</div>' },
        ],
      },
    })
    const session = Session.create('session-prev-after' as Session['id'])
    sessions.set(session.id, session)
    await saveBinding(paths, {
      sessionId: session.id,
      cardId,
      cardName: 'ChainCard',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    // Turn 1 正常 stop 但末尾残留未闭合 `<details>`，触发落盘 `stored.outputs[seq1]`（包含 `[RENDER:AFTER]`）。
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '开始' }] }), { surfaceOp: 'append' })
    const turn1Text = '<details><summary>线索</summary>\n第一段\n'
    await onTurnStart(state, session.id, 1)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '开始' }] })
    appendAssistantTurn(session, 1, turn1Text, 'stop')
    await onTurnEnd(state, session.id, session)

    // Turn 2 用户手动续写收尾 `</details>`。
    session.append('turn/start', { turn: 2 })
    appendContinueNotice(session)
    const turn2Text = '第二段\n</details>'
    await onTurnStart(state, session.id, 2)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '开始' }, { role: 'assistant', content: turn1Text }] })
    const ev2 = appendAssistantTurn(session, 2, turn2Text, 'stop')
    await onTurnEnd(state, session.id, session)

    const out = await service.renderOutputText({ sessionId: session.id, messageId: ev2.seq, text: turn2Text })
    expect(out.parts).toEqual([
      { kind: 'html', text: '<details><summary>线索</summary>\n第一段\n第二段\n</details>' },
      { kind: 'html', text: '<div class="turn-after">AFTER_CARD</div>' },
    ])
    expect(out.parts![0]!.text).not.toContain('AFTER_CARD')
  })

  it('`allowHtml=false` 续写跳过 HTML 续接避免重复前轮折叠块，但仍修补代码围栏与孤立闭标签（#34 P1-4）', async () => {
    const { paths, cardId, sessions, config, service } = await createServiceHarness({
      name: 'NoHtml',
      description: '角色',
    })
    const session = Session.create('session-no-html-cont' as Session['id'])
    sessions.set(session.id, session)
    await saveBinding(paths, {
      sessionId: session.id,
      cardId,
      cardName: 'NoHtml',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    // 续写组 1：未闭合 `<details>`。
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '一' }] }), { surfaceOp: 'append' })
    appendAssistantTurn(session, 1, '<details><summary>地区</summary>\nTURN1_UNIQUE_LINE\n', 'max-tokens')
    session.append('turn/start', { turn: 2 })
    appendContinueNotice(session)
    const evDetails2 = appendAssistantTurn(session, 2, 'TURN2_LINE\n</details>', 'stop')

    // 续写组 2：未闭合 JSON 围栏 + 自定义伪标签。
    session.append('turn/start', { turn: 3 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '二' }] }), { surfaceOp: 'append' })
    appendAssistantTurn(session, 3, '<Adventurer Profile>\n```json\n{"a": 1,\n', 'max-tokens')
    session.append('turn/start', { turn: 4 })
    appendContinueNotice(session)
    const evFence2 = appendAssistantTurn(session, 4, '"b": 2}\n```\n</Adventurer Profile>', 'stop')

    config.interactiveCards = false
    const detailsOut = await service.renderOutputText({ sessionId: session.id, messageId: evDetails2.seq, text: 'TURN2_LINE\n</details>' })
    expect(detailsOut.htmls).toEqual([])
    expect(detailsOut.text).toContain('TURN2_LINE')
    expect(detailsOut.text).not.toContain('TURN1_UNIQUE_LINE')

    const fenceOut = await service.renderOutputText({ sessionId: session.id, messageId: evFence2.seq, text: '"b": 2}\n```\n</Adventurer Profile>' })
    expect(fenceOut.htmls).toEqual([])
    expect(fenceOut.text).toBe('```json\n"b": 2}\n```')
    expect(fenceOut.text).not.toContain('Adventurer Profile')
  })

  it('坏聊天书降级渲染 EJS 开场白时，`text` 与 `parts` 同时附加可读降级提示（#29 P2-3）', async () => {
    const { paths, state, cardId, sessions, service } = await createServiceHarness({
      name: 'CorruptBook',
      description: '角色',
    })
    const session = Session.create('session-corrupt-book' as Session['id'])
    sessions.set(session.id, session)
    await saveBinding(paths, {
      sessionId: session.id,
      cardId,
      cardName: 'CorruptBook',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    const binding = (await state.loadBinding(session.id))!
    const ws = await state.storyWorkspace(cardId, binding.storyId)
    await ws.fs.writeText('assets/chat-lorebook.json', '{broken json')

    const greeting = '<%- "开场正文" %>'
    const ev = session.append('assistant/message', {
      turn: 0,
      step: 0,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: greeting }], source: TAVERN_GREETING_SOURCE }),
    }, { surfaceOp: 'append' })

    const out = await service.renderOutputText({ sessionId: session.id, messageId: ev.seq, text: greeting })
    const expectedNotice = `[Tavern] ${CHAT_BOOK_CORRUPT_MESSAGE}`
    expect(out.text).toContain('开场正文')
    expect(out.text).toContain(expectedNotice)
    expect(out.parts).toEqual([
      { kind: 'markdown', text: '开场正文' },
      { kind: 'markdown', text: expectedNotice },
    ])

    // `<%= ... %>` 格式化出的纯段落 HTML 片段在 `allowHtml=true` 下仍为文本调用方保留正文与降级提示。
    const formattedOut = await service.renderOutputText({ sessionId: session.id, text: '<%= 1 + 1 %>' })
    expect(formattedOut.text).toContain('2')
    expect(formattedOut.text).toContain(expectedNotice)
    expect(formattedOut.parts).toEqual([
      { kind: 'html', text: '<p>2</p>' },
      { kind: 'markdown', text: expectedNotice },
    ])
  })

  it('`hideIncompleteHtml` 清空未闭合尾部时不向 `parts` 推入空 markdown 占位项（#31 P2-3）', async () => {
    const { paths, cardId, sessions, service } = await createServiceHarness({
      name: 'PendingCard',
      description: '角色',
    })
    const session = Session.create('session-pending-empty' as Session['id'])
    sessions.set(session.id, session)
    await saveBinding(paths, {
      sessionId: session.id,
      cardId,
      cardName: 'PendingCard',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    const onlyIncomplete = await service.renderOutputText({
      sessionId: session.id,
      text: '<%- "<div class=\\"card\\">未闭合内容" %>',
    })
    expect(onlyIncomplete.pendingHtml).toBe(true)
    expect(onlyIncomplete.parts).toEqual([])
    expect(onlyIncomplete.htmls).toEqual([])
    expect(onlyIncomplete.text).toBe('')

    const poppedIncomplete = await service.renderOutputText({
      sessionId: session.id,
      text: '<%- "<div>完整容器</div>\\n<script>const x=1" %>',
    })
    expect(poppedIncomplete.pendingHtml).toBe(true)
    expect(poppedIncomplete.parts).toEqual([])
    expect(poppedIncomplete.htmls).toEqual([])
    expect(poppedIncomplete.text).toBe('')

    const whitespacePrefixIncomplete = await service.renderOutputText({
      sessionId: session.id,
      text: '<%- "   \\n<div class=\\"unclosed\\">未闭合内容" %>',
    })
    expect(whitespacePrefixIncomplete.pendingHtml).toBe(true)
    expect(whitespacePrefixIncomplete.parts).toEqual([])
    expect(whitespacePrefixIncomplete.htmls).toEqual([])
    expect(whitespacePrefixIncomplete.text).toBe('')
  })

  it('续写正文隔离对重复行、大量 `>` 与未闭合 `<` 保持线性耗时，且不破坏格式化带标题续写的跨轮 `</think>` 边界', async () => {
    const { paths, state, cardId, sessions, service } = await createServiceHarness({
      name: 'LinearCont',
      description: '角色',
      character_book: {
        entries: [
          { uid: 1, comment: 'before-repeat', content: `@@render_before\n<div class="banner">HEADER</div>\n${'x\n'.repeat(800)}` },
        ],
      },
    })
    const session = Session.create('session-linear-cont' as Session['id'])
    sessions.set(session.id, session)
    await saveBinding(paths, {
      sessionId: session.id,
      cardId,
      cardName: 'LinearCont',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    // 1. 800 个重复 `'x'` 行 + 病理 `>`/`<` 文本：不得触发回溯或 O(K*N) 停顿。
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '测试线性性能' }] }), { surfaceOp: 'append' })
    const turn1Text = '<details><summary>线性测试</summary>\n'
    await onTurnStart(state, session.id, 1)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '测试线性性能' }] })
    appendAssistantTurn(session, 1, turn1Text, 'max-tokens')
    await onTurnEnd(state, session.id, session)

    session.append('turn/start', { turn: 2 })
    appendContinueNotice(session)
    const turn2Text = 'x'
    await onTurnStart(state, session.id, 2)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '测试线性性能' }, { role: 'assistant', content: turn1Text }] })
    const evRepeat = appendAssistantTurn(session, 2, turn2Text, 'stop')
    await onTurnEnd(state, session.id, session)

    const t0 = performance.now()
    const repeatOut = await service.renderOutputText({ sessionId: session.id, messageId: evRepeat.seq, text: turn2Text })
    const elapsedRepeat = performance.now() - t0
    expect(elapsedRepeat).toBeLessThan(1500)
    expect(repeatOut.parts?.[0]).toEqual({ kind: 'html', text: '<div class="banner">HEADER</div>' })

    // 2. 病理 `>` 与 `<` 输入经过 `normalizeFormattedComparison` 必须在毫秒级完成。
    session.append('turn/start', { turn: 3 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '测试 ReDoS' }] }), { surfaceOp: 'append' })
    await onTurnStart(state, session.id, 3)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '测试 ReDoS' }] })
    appendAssistantTurn(session, 3, '<details><summary>S</summary>\n', 'max-tokens')
    await onTurnEnd(state, session.id, session)

    session.append('turn/start', { turn: 4 })
    appendContinueNotice(session)
    const hostileTurn4 = `${'>'.repeat(60)}a\n${'<'.repeat(4000)}\n</details>`
    await onTurnStart(state, session.id, 4)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '测试 ReDoS' }, { role: 'assistant', content: '<details><summary>S</summary>\n' }] })
    const evHostile = appendAssistantTurn(session, 4, hostileTurn4, 'stop')
    await onTurnEnd(state, session.id, session)

    const t1 = performance.now()
    const hostileOut = await service.renderOutputText({ sessionId: session.id, messageId: evHostile.seq, text: hostileTurn4 })
    const elapsedHostile = performance.now() - t1
    expect(elapsedHostile).toBeLessThan(1500)
    expect(hostileOut.parts?.[0]).toEqual({ kind: 'html', text: '<div class="banner">HEADER</div>' })

    // 3. Step 2 `!exactTextMatch` + 跨轮 `<think>` 闭合：不得因 `middleParts` 丢失孤立 `</think>` 而泄漏隐藏内容。
    const harness2 = await createServiceHarness({
      name: 'EjsThinkCont',
      description: '角色',
      character_book: {
        entries: [
          { uid: 1, comment: 'after-fmt', content: '@@render_after\n@@iframe 状态\n@@message_formatting\n**状态良好**' },
        ],
      },
    })
    const session2 = Session.create('session-ejs-think-cont' as Session['id'])
    harness2.sessions.set(session2.id, session2)
    await saveBinding(harness2.paths, {
      sessionId: session2.id,
      cardId: harness2.cardId,
      cardName: 'EjsThinkCont',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    session2.append('turn/start', { turn: 1 })
    session2.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '思考' }] }), { surfaceOp: 'append' })
    await onTurnStart(harness2.state, session2.id, 1)
    await runTavernPipeline({ state: harness2.state, sessionId: session2.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '思考' }] })
    appendAssistantTurn(session2, 1, '<think>隐藏推理首段', 'max-tokens')
    await onTurnEnd(harness2.state, session2.id, session2)

    session2.append('turn/start', { turn: 2 })
    appendContinueNotice(session2)
    const ejsTurn2 = '<%- "隐藏推理尾段</think>公开可见正文" %>'
    await onTurnStart(harness2.state, session2.id, 2)
    await runTavernPipeline({ state: harness2.state, sessionId: session2.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '思考' }, { role: 'assistant', content: '<think>隐藏推理首段' }] })
    const evEjsThink = appendAssistantTurn(session2, 2, ejsTurn2, 'stop')
    await onTurnEnd(harness2.state, session2.id, session2)

    const thinkOut = await harness2.service.renderOutputText({ sessionId: session2.id, messageId: evEjsThink.seq, text: ejsTurn2 })
    const serialized = JSON.stringify({ parts: thinkOut.parts, text: thinkOut.text, htmls: thinkOut.htmls })
    expect(serialized).not.toContain('隐藏推理首段')
    expect(serialized).not.toContain('隐藏推理尾段')
    expect(serialized).toContain('公开可见正文')
  })

  it('P0-5：原生 MVU `<StatusPlaceHolderImpl/>` 在 EJS 开场白与已提交模板回复上均到达展示正则，且保持 `<think>` 隐私与未命中清理', async () => {
    const mvuRegex = {
      id: 'mvu-status-bar',
      scriptName: 'MVU 状态栏',
      findRegex: MVU_STATUS_PLACEHOLDER,
      replaceString: '<div class="mvu-status-bar">MVU_BAR_OK</div>',
      placement: [2],
      markdownOnly: true,
      promptOnly: false,
      disabled: false,
    }
    const { paths, state, cardId, sessions, service } = await createServiceHarness({
      name: 'MvuHero',
      description: '角色',
      character_book: {
        entries: [
          { uid: 1, comment: 'hdr', content: '@@render_before\n<div class="mvu-hdr">HDR</div>' },
        ],
      },
      extensions: {
        regex_scripts: [mvuRegex],
      },
    })
    const session = Session.create('session-p0-5-mvu' as Session['id'])
    sessions.set(session.id, session)
    const baseBinding = {
      sessionId: session.id,
      cardId,
      cardName: 'MvuHero',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    }
    await saveBinding(paths, baseBinding)

    // 先落盘普通回合与含显式占位符回合的模板快照，再开启原生 MVU 验证展示补位路径
    const ejsGreeting = '<%- "<think>TOP_SECRET_GREETING</think>欢迎来到酒馆" %>'
    const evGreeting = session.append('assistant/message', {
      turn: 0,
      step: 0,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: ejsGreeting }], source: TAVERN_GREETING_SOURCE }),
    }, { surfaceOp: 'append' })

    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '查看状态' }] }), { surfaceOp: 'append' })
    const turn1Text = '<think>TOP_SECRET_TURN1</think>普通回合正文'
    await onTurnStart(state, session.id, 1)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '查看状态' }] })
    const ev1 = appendAssistantTurn(session, 1, turn1Text, 'stop')
    await onTurnEnd(state, session.id, session)

    session.append('turn/start', { turn: 2 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '再看一次' }] }), { surfaceOp: 'append' })
    const turn2Text = `第二轮正文\n${MVU_STATUS_PLACEHOLDER}`
    await onTurnStart(state, session.id, 2)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '再看一次' }] })
    const ev2 = appendAssistantTurn(session, 2, turn2Text, 'stop')
    await onTurnEnd(state, session.id, session)

    const committedBinding = (await state.loadBinding(session.id))!
    await saveBinding(paths, { ...committedBinding, helperMvu: true })

    // 1. EJS 开场白（本身未写占位符，且含 `<think>` 隐私块）
    const greetingOut = await service.renderOutputText({ sessionId: session.id, messageId: evGreeting.seq, text: ejsGreeting })
    expect(greetingOut.htmls).toContain('<div class="mvu-status-bar">MVU_BAR_OK</div>')
    expect(greetingOut.text).toContain('欢迎来到酒馆')
    expect(JSON.stringify({ parts: greetingOut.parts, text: greetingOut.text, htmls: greetingOut.htmls })).not.toContain('TOP_SECRET_GREETING')

    // 2. 已提交模板回复（未写占位符，带 `[RENDER:BEFORE]` 与 `<think>` 隐私块）
    const turn1Out = await service.renderOutputText({ sessionId: session.id, messageId: ev1.seq, text: turn1Text })
    expect(turn1Out.parts).toEqual([
      { kind: 'html', text: '<div class="mvu-hdr">HDR</div>' },
      { kind: 'markdown', text: '普通回合正文' },
      { kind: 'html', text: '<div class="mvu-status-bar">MVU_BAR_OK</div>' },
    ])
    expect(JSON.stringify({ parts: turn1Out.parts, text: turn1Out.text, htmls: turn1Out.htmls })).not.toContain('TOP_SECRET_TURN1')

    // 3. 已提交模板回复（助手自身显式输出 `<StatusPlaceHolderImpl/>`，提交时被机读清理剥离，展示层仍正确补位）
    const turn2Out = await service.renderOutputText({ sessionId: session.id, messageId: ev2.seq, text: turn2Text })
    expect(turn2Out.parts).toEqual([
      { kind: 'html', text: '<div class="mvu-hdr">HDR</div>' },
      { kind: 'markdown', text: '第二轮正文' },
      { kind: 'html', text: '<div class="mvu-status-bar">MVU_BAR_OK</div>' },
    ])

    // 4. 批量渲染路径（`renderBatch`）与单条一致
    const batch = expandRenderedOutputBatch(await service.renderOutputTexts({
      sessionId: session.id,
      items: [
        { messageId: evGreeting.seq, text: ejsGreeting },
        { messageId: ev1.seq, text: turn1Text },
        { messageId: ev2.seq, text: turn2Text },
      ],
    }))
    expect(batch[0]).toEqual({ ok: true, value: greetingOut })
    expect(batch[1]).toEqual({ ok: true, value: turn1Out })
    expect(batch[2]).toEqual({ ok: true, value: turn2Out })

    // 5. 未命中任何规则的 `appendMvuPlaceholder` 仍在后置机读清理中被安全移除，不泄漏原始占位标签
    const unmatched = presentTemplateDisplayResult(
      [{ kind: 'markdown', text: '纯文本' }],
      [],
      { char: 'MvuHero', user: 'Bob', outlets: {} },
      undefined,
      { appendMvuPlaceholder: true },
    )
    expect(unmatched.parts).toEqual([{ kind: 'markdown', text: '纯文本' }])
  })

  it('P1-16：`output/render` 展示正则在 EJS 开场白与已提交模板回复上可见自定义伪标签，且 `renderTemplateDisplay` 同步使用 `collectCrossPartCustomTags`', async () => {
    const { paths, state, cardId, sessions, service } = await createServiceHarness({
      name: 'RegexCard',
      description: '角色',
      character_book: {
        entries: [
          { uid: 1, comment: 'hdr', order: 1, content: '@@render_before\n@@iframe 顶栏\n<div>HDR</div>' },
          { uid: 2, comment: 'ftr', order: 2, content: '@@render_after\n@@message_formatting\n**尾注**' },
        ],
      },
      extensions: {
        regex_scripts: [
          {
            id: 'profile-rule',
            scriptName: 'Profile',
            findRegex: '/<Adventurer Profile>([\\s\\S]*?)<\\/Adventurer Profile>/g',
            replaceString: '<div class="profile-rendered">$1</div>',
            placement: [2],
            markdownOnly: true,
            promptOnly: false,
            disabled: false,
          },
          {
            id: 'status-rule',
            scriptName: 'Status',
            findRegex: '/<status>([\\s\\S]*?)<\\/status>/g',
            replaceString: '<div class="status-rendered">$1</div>',
            placement: [2],
            markdownOnly: true,
            promptOnly: false,
            disabled: false,
          },
        ],
      },
    })
    const session = Session.create('session-p1-16' as Session['id'])
    sessions.set(session.id, session)
    await saveBinding(paths, {
      sessionId: session.id,
      cardId,
      cardName: 'RegexCard',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    // 1. EJS 开场白：`<Adventurer Profile>` 包裹 `<details>` 与 `<status>` 均可被展示正则完整匹配
    const ejsProfileGreeting = `<% setvar("hp", 100) %><Adventurer Profile>\nHP: <%- getvar("hp") %>\n<details><summary>契约</summary>希尔薇</details>\n</Adventurer Profile>`
    const ejsStatusGreeting = `<%- "<status>MP: 88</status>" %>`
    const evG1 = session.append('assistant/message', {
      turn: 0,
      step: 0,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: ejsProfileGreeting }], source: TAVERN_GREETING_SOURCE }),
    }, { surfaceOp: 'append' })
    const evG2 = session.append('assistant/message', {
      turn: 0,
      step: 0,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: ejsStatusGreeting }], source: TAVERN_GREETING_SOURCE }),
    }, { surfaceOp: 'append' })

    const outG1 = await service.renderOutputText({ sessionId: session.id, messageId: evG1.seq, text: ejsProfileGreeting })
    expect(outG1.parts).toHaveLength(1)
    expect(outG1.parts![0]!.kind).toBe('html')
    expect(outG1.parts![0]!.text).toContain('<div class="profile-rendered">')
    expect(outG1.parts![0]!.text).toContain('HP: 100')
    expect(outG1.parts![0]!.text).toContain('<details><summary>契约</summary>希尔薇</details>')

    const outG2 = await service.renderOutputText({ sessionId: session.id, messageId: evG2.seq, text: ejsStatusGreeting })
    expect(outG2.parts).toEqual([{ kind: 'html', text: '<div class="status-rendered">MP: 88</div>' }])

    // 2. 已提交模板回复（普通正文 + `[RENDER:BEFORE]`/`[RENDER:AFTER]`）：展示正则命中正文伪标签且前后置标题与格式不丢失
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '档案' }] }), { surfaceOp: 'append' })
    await onTurnStart(state, session.id, 1)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '档案' }] })
    const ev1 = appendAssistantTurn(session, 1, ISSUE_28_REPRO, 'stop')
    await onTurnEnd(state, session.id, session)

    const outT1 = await service.renderOutputText({ sessionId: session.id, messageId: ev1.seq, text: ISSUE_28_REPRO })
    expect(outT1.parts).toHaveLength(3)
    expect(outT1.parts![0]).toEqual({ kind: 'html', text: '<div>HDR</div>', title: '顶栏' })
    expect(outT1.parts![1]!.kind).toBe('html')
    expect(outT1.parts![1]!.text).toContain('<div class="profile-rendered">')
    expect(outT1.parts![1]!.text).toContain('希尔薇')
    expect(outT1.parts![2]!.kind).toBe('html')
    expect(outT1.parts![2]!.text).toContain('<strong>尾注</strong>')

    // 3. 已提交 EJS 模板回复：`<status>` 同样可被展示正则匹配
    session.append('turn/start', { turn: 2 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '魔力' }] }), { surfaceOp: 'append' })
    const turn2Ejs = '<%- "<status>MP: 50</status>" %>'
    await onTurnStart(state, session.id, 2)
    await runTavernPipeline({ state, sessionId: session.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '魔力' }] })
    const ev2 = appendAssistantTurn(session, 2, turn2Ejs, 'stop')
    await onTurnEnd(state, session.id, session)

    const outT2 = await service.renderOutputText({ sessionId: session.id, messageId: ev2.seq, text: turn2Ejs })
    expect(outT2.parts).toHaveLength(3)
    expect(outT2.parts![0]).toEqual({ kind: 'html', text: '<div>HDR</div>', title: '顶栏' })
    expect(outT2.parts![1]).toEqual({ kind: 'html', text: '<div class="status-rendered">MP: 50</div>' })
    expect(outT2.parts![2]!.kind).toBe('html')
    expect(outT2.parts![2]!.text).toContain('<strong>尾注</strong>')

    // 4. 存在未命中当前伪标签的展示正则时，EJS 开场白与已提交回复仍彻底清理未匹配伪标签并保持原生 `<details>`
    const unmatchedGreeting = '<%- "<CharStatus>\\n状态行\\n<details><summary>明细</summary>A</details>\\n</CharStatus>" %>'
    const evG3 = session.append('assistant/message', {
      turn: 0,
      step: 0,
      stream: [],
      message: createAssistantMessage({ content: [{ type: 'text', text: unmatchedGreeting }], source: TAVERN_GREETING_SOURCE }),
    }, { surfaceOp: 'append' })
    const outG3 = await service.renderOutputText({ sessionId: session.id, messageId: evG3.seq, text: unmatchedGreeting })
    expect(outG3.parts).toEqual([
      { kind: 'markdown', text: '状态行' },
      { kind: 'html', text: '<details><summary>明细</summary>A</details>' },
    ])
    expect(JSON.stringify(outG3.parts)).not.toContain('CharStatus')

    // 5. `renderTemplateDisplay` 跨片段自定义伪标签与受保护自定义元素（`P1-4` `collectCrossPartCustomTags`）
    const crossResult = await renderTemplate([
      '<status card>',
      '前文',
      '<details><summary>折</summary>中段</details>',
      '</status card>',
      '<Style Guide>',
      '附注',
      '<details><summary>折2</summary>中2</details>',
      '</Style Guide>',
      '<my-widget data-x="1">保留自定义元素</my-widget>',
    ].join('\n'))
    const serializedCross = JSON.stringify(crossResult.parts[0])
    expect(serializedCross).not.toContain('status card')
    expect(serializedCross).not.toContain('Style Guide')
    expect(serializedCross).toContain('前文')
    expect(serializedCross).toContain('附注')
    expect(serializedCross).toContain('<my-widget data-x=\\"1\\">保留自定义元素</my-widget>')
  })

  it('P1-17（#186）混合装饰续写保留正文位置，兼容旧快照并拒绝损坏的 bodySlice', async () => {
    // 1. Repro 1a + 1b：混合带标题 `@@iframe` 与无标题 HTML 前后置装饰 + Turn 2 Markdown 链接/分隔线 + `</details>`
    const h1 = await createServiceHarness({
      name: 'MixedDeco',
      description: '角色',
      character_book: {
        entries: [
          { uid: 1, comment: 'b1', order: 1, content: '@@render_before\n@@iframe 顶栏\n<div>TOP_FRAME</div>' },
          { uid: 2, comment: 'b2', order: 2, content: '@@render_before\n<div class="hdr">HDR_UNTITLED</div>' },
          { uid: 3, comment: 'a1', order: 3, content: '@@render_after\n<div class="ftr">FTR_UNTITLED</div>' },
          { uid: 4, comment: 'a2', order: 4, content: '@@render_after\n@@iframe 尾栏\n<div>BOT_FRAME</div>' },
        ],
      },
    })
    const s1 = Session.create('session-p1-17-mixed' as Session['id'])
    h1.sessions.set(s1.id, s1)
    await saveBinding(h1.paths, {
      sessionId: s1.id,
      cardId: h1.cardId,
      cardName: 'MixedDeco',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    s1.append('turn/start', { turn: 1 })
    s1.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '选单' }] }), { surfaceOp: 'append' })
    const t1 = '<details><summary>出生地</summary>\n### 中央大陆\n'
    await onTurnStart(h1.state, s1.id, 1)
    await runTavernPipeline({ state: h1.state, sessionId: s1.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '选单' }] })
    appendAssistantTurn(s1, 1, t1, 'max-tokens')
    await onTurnEnd(h1.state, s1.id, s1)

    s1.append('turn/start', { turn: 2 })
    appendContinueNotice(s1)
    const t2 = '[鲁迪乌斯](https://example.com)\n\n---\n</details>'
    await onTurnStart(h1.state, s1.id, 2)
    await runTavernPipeline({ state: h1.state, sessionId: s1.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '选单' }, { role: 'assistant', content: t1 }] })
    const evMixed2 = appendAssistantTurn(s1, 2, t2, 'stop')
    await onTurnEnd(h1.state, s1.id, s1)

    const b1 = (await h1.state.loadBinding(s1.id))!
    const story1 = await h1.state.storyWorkspace(h1.cardId, b1.storyId)
    const outputs1 = await loadTemplateOutputs(story1.fs, [evMixed2.seq])
    expect(outputs1[String(evMixed2.seq)]?.bodySlice).toBeDefined()

    const expectedMixedParts = [
      { kind: 'html', text: '<div>TOP_FRAME</div>', title: '顶栏' },
      { kind: 'html', text: '<div class="hdr">HDR_UNTITLED</div>' },
      { kind: 'html', text: `${t1}${t2}` },
      { kind: 'html', text: '<div class="ftr">FTR_UNTITLED</div>' },
      { kind: 'html', text: '<div>BOT_FRAME</div>', title: '尾栏' },
    ]
    const outWithSlice = await h1.service.renderOutputText({ sessionId: s1.id, messageId: evMixed2.seq, text: t2 })
    expect(outWithSlice.parts).toEqual(expectedMixedParts)

    // 剥离持久化 `bodySlice` 模拟旧版历史快照，验证升级后的 Step 1 回退路径结果完全一致
    const stored1 = await loadTemplateState(story1.fs)
    const legacyEntry = stored1.outputs[String(evMixed2.seq)]!
    delete legacyEntry.bodySlice
    await saveTemplateState(story1.fs.withFloor(`${s1.id}#t2`), stored1)
    const outLegacyFallback = await h1.service.renderOutputText({ sessionId: s1.id, messageId: evMixed2.seq, text: t2 })
    expect(outLegacyFallback.parts).toEqual(expectedMixedParts)

    // 1b（#240 #1 Repro 1e）：旧版无 `bodySlice` 快照下 Turn 2 含引用式链接跳过正文直匹时，
    // 两侧相邻 HTML 装饰（合并进单张预期 HTML）仍能跨多实际片段完整匹配，不把 `HDR_UNTITLED` 吞进 `<details>`。
    s1.append('turn/start', { turn: 3 })
    s1.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '引用链接续写' }] }), { surfaceOp: 'append' })
    const refT1 = '<details>\n<summary>标题\n\n### 中央大陆\n'
    await onTurnStart(h1.state, s1.id, 3)
    await runTavernPipeline({ state: h1.state, sessionId: s1.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '引用链接续写' }] })
    appendAssistantTurn(s1, 3, refT1, 'max-tokens')
    await onTurnEnd(h1.state, s1.id, s1)

    s1.append('turn/start', { turn: 4 })
    appendContinueNotice(s1)
    const refT2 = '[鲁迪][1]\n\n[1]: https://example.com\n</details>'
    await onTurnStart(h1.state, s1.id, 4)
    await runTavernPipeline({ state: h1.state, sessionId: s1.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '引用链接续写' }, { role: 'assistant', content: refT1 }] })
    const evRef2 = appendAssistantTurn(s1, 4, refT2, 'stop')
    await onTurnEnd(h1.state, s1.id, s1)

    const storedRef = await loadTemplateState(story1.fs)
    delete storedRef.outputs[String(evRef2.seq)]!.bodySlice
    await saveTemplateState(story1.fs.withFloor(`${s1.id}#t4`), storedRef)
    const outRefLegacy = await h1.service.renderOutputText({ sessionId: s1.id, messageId: evRef2.seq, text: refT2 })
    expect(outRefLegacy.parts).toEqual([
      { kind: 'html', text: '<div>TOP_FRAME</div>', title: '顶栏' },
      { kind: 'html', text: '<div class="hdr">HDR_UNTITLED</div>' },
      { kind: 'html', text: `${refT1}${refT2}` },
      { kind: 'html', text: '<div class="ftr">FTR_UNTITLED</div>' },
      { kind: 'html', text: '<div>BOT_FRAME</div>', title: '尾栏' },
    ])
    expect(isPlainDetailsHtml(outRefLegacy.parts![2]!.text)).toBe(true)

    // bodySlice 越界、缺少 parts 或含有多余字段时均拒绝保存。
    const validState = await loadTemplateState(story1.fs)
    const sampleKey = String(evMixed2.seq)
    const sample = validState.outputs[sampleKey]!
    const fsFloor = story1.fs.withFloor(`${s1.id}#t99`)
    await expect(saveTemplateState(fsFloor, {
      ...validState,
      outputs: { [sampleKey]: { ...sample, bodySlice: { beforeParts: 99, afterParts: 0, bodyStart: 0, bodyEnd: sample.text.length } } },
    })).rejects.toThrow('模板展示正文边界无效')
    await expect(saveTemplateState(fsFloor, {
      ...validState,
      outputs: { [sampleKey]: { ...sample, bodySlice: { beforeParts: 0, afterParts: 0, bodyStart: 5, bodyEnd: 2 } } },
    })).rejects.toThrow('模板展示正文边界无效')
    await expect(saveTemplateState(fsFloor, {
      ...validState,
      outputs: { [sampleKey]: { hash: sample.hash, text: sample.text, bodySlice: { beforeParts: 0, afterParts: 0, bodyStart: 0, bodyEnd: sample.text.length } } },
    })).rejects.toThrow('模板展示正文边界损坏')
    await expect(saveTemplateState(fsFloor, {
      ...validState,
      outputs: { [sampleKey]: { ...sample, bodySlice: { beforeParts: 0, afterParts: 0, bodyStart: 0, bodyEnd: sample.text.length, extra: 1 } as unknown as NonNullable<typeof sample.bodySlice> } },
    })).rejects.toThrow('模板展示正文边界损坏')
  })

  it('P1-17（#186）格式化装饰与 EJS 续写保留顺序，关闭卡面时多轮列表仍为 Markdown', async () => {
    // 2. Repro 1c + 2a + 2b：`@@message_formatting` + EJS 续写（含 Turn 1 stop 落盘无标题 `[RENDER:AFTER]` 与 `{{char}}` 宏偏移差）
    const h2 = await createServiceHarness({
      name: 'EjsLongCharacterName',
      description: '角色',
      character_book: {
        entries: [
          { uid: 1, comment: 'before-fmt', order: 1, content: '@@render_before\n@@message_formatting\n**{{char}}顶栏**' },
          { uid: 2, comment: 'before-div', order: 2, content: '@@render_before\n<div class="u-hdr">{{char}}</div>' },
          { uid: 3, comment: 'after-div', order: 3, content: '@@render_after\n<div class="u-ftr">UNTITLED_AFTER</div>' },
          { uid: 4, comment: 'after-fmt', order: 4, content: '@@render_after\n@@message_formatting\n[说明](https://example.com)\n\n---' },
        ],
      },
    })
    const s2 = Session.create('session-p1-17-ejs' as Session['id'])
    h2.sessions.set(s2.id, s2)
    await saveBinding(h2.paths, {
      sessionId: s2.id,
      cardId: h2.cardId,
      cardName: 'EjsLongCharacterName',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    // Turn 1（EJS 且 stop 落盘，末尾带未闭合 `<details>` 与无标题 `[RENDER:AFTER]`）
    s2.append('turn/start', { turn: 1 })
    s2.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '开场' }] }), { surfaceOp: 'append' })
    const ejsT1 = '<%- "<details><summary>选单</summary>\\n第一行\\n" %>'
    await onTurnStart(h2.state, s2.id, 1)
    await runTavernPipeline({ state: h2.state, sessionId: s2.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '开场' }] })
    appendAssistantTurn(s2, 1, ejsT1, 'stop')
    await onTurnEnd(h2.state, s2.id, s2)

    // Turn 2（EJS 续写补齐 `</details>`）
    s2.append('turn/start', { turn: 2 })
    appendContinueNotice(s2)
    const ejsT2 = '<%- "1. 鲁迪乌斯" %>\n</details>'
    await onTurnStart(h2.state, s2.id, 2)
    await runTavernPipeline({ state: h2.state, sessionId: s2.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '开场' }, { role: 'assistant', content: ejsT1 }] })
    const evEjs2 = appendAssistantTurn(s2, 2, ejsT2, 'stop')
    await onTurnEnd(h2.state, s2.id, s2)

    const outEjs2 = await h2.service.renderOutputText({ sessionId: s2.id, messageId: evEjs2.seq, text: ejsT2 })
    expect(outEjs2.parts).toHaveLength(5)
    expect(outEjs2.parts![0]!.kind).toBe('html')
    expect(outEjs2.parts![0]!.text).toContain('<strong>EjsLongCharacterName顶栏</strong>')
    expect(outEjs2.parts![1]).toEqual({ kind: 'html', text: '<div class="u-hdr">EjsLongCharacterName</div>' })
    expect(outEjs2.parts![2]).toEqual({ kind: 'html', text: '<details><summary>选单</summary>\n第一行\n1. 鲁迪乌斯\n</details>' })
    expect(outEjs2.parts![2]!.text).not.toContain('UNTITLED_AFTER')
    expect(outEjs2.parts![3]).toEqual({ kind: 'html', text: '<div class="u-ftr">UNTITLED_AFTER</div>' })
    expect(outEjs2.parts![4]!.kind).toBe('html')
    expect(outEjs2.parts![4]!.text).toContain('<hr')

    // 3. Repro 3：`allowHtml=false` 时 2 轮与 3 轮模板续写正文不再因孤立 `</details>` 经 `formatMessage` 泄漏 ````html\n<ol>` 源码围栏
    h2.config.interactiveCards = false
    const disabled2Turn = await h2.service.renderOutputText({ sessionId: s2.id, messageId: evEjs2.seq, text: ejsT2 })
    expect(disabled2Turn.htmls).toEqual([])
    expect(disabled2Turn.text).toContain('1. 鲁迪乌斯')
    expect(disabled2Turn.text).not.toContain('<ol>')
    expect(disabled2Turn.text).not.toContain('<li>鲁迪乌斯</li>')

    // 追加 3 轮续写链验证（Turn 3 -> Turn 4 -> Turn 5）
    s2.append('turn/start', { turn: 3 })
    s2.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '三轮' }] }), { surfaceOp: 'append' })
    await onTurnStart(h2.state, s2.id, 3)
    await runTavernPipeline({ state: h2.state, sessionId: s2.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '三轮' }] })
    appendAssistantTurn(s2, 3, '<details><summary>长列表</summary>\n首行\n', 'max-tokens')
    await onTurnEnd(h2.state, s2.id, s2)

    s2.append('turn/start', { turn: 4 })
    appendContinueNotice(s2)
    await onTurnStart(h2.state, s2.id, 4)
    await runTavernPipeline({ state: h2.state, sessionId: s2.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '三轮' }] })
    appendAssistantTurn(s2, 4, '1. 第一项\n', 'max-tokens')
    await onTurnEnd(h2.state, s2.id, s2)

    s2.append('turn/start', { turn: 5 })
    appendContinueNotice(s2)
    const turn5Text = '2. 希露菲\n</details>'
    await onTurnStart(h2.state, s2.id, 5)
    await runTavernPipeline({ state: h2.state, sessionId: s2.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: '三轮' }] })
    const ev5 = appendAssistantTurn(s2, 5, turn5Text, 'stop')
    await onTurnEnd(h2.state, s2.id, s2)

    const disabled3Turn = await h2.service.renderOutputText({ sessionId: s2.id, messageId: ev5.seq, text: turn5Text })
    expect(disabled3Turn.htmls).toEqual([])
    expect(disabled3Turn.text).toContain('2. 希露菲')
    expect(disabled3Turn.text).not.toContain('<ol')
    expect(disabled3Turn.text).not.toContain('<li>希露菲</li>')
  })

  it('P1-17（#240）关闭卡面时续写只围住新卡面和状态栏，保留前段列表正文', async () => {
    // 3b（#240 #2 Repro 3c/3d）：`allowHtml=false` 下续写既闭合前轮 `</details>` 又包含第二块完整 `<details>` / `<div>` 卡片时，
    // 前段纯 Markdown 不再泄漏 ````html\n<ol>`，第二块卡片与 `[RENDER:AFTER]` 仍保持源码围栏。
    const h3 = await createServiceHarness({
      name: 'NoHtmlMixedBody',
      description: '角色',
      character_book: {
        entries: [
          { uid: 1, comment: 'after-bar', content: '@@render_after\n@@iframe 状态栏\n<div>HP:100</div>' },
        ],
      },
    })
    const s3 = Session.create('session-p1-17-nohtml-mixed' as Session['id'])
    h3.sessions.set(s3.id, s3)
    await saveBinding(h3.paths, {
      sessionId: s3.id,
      cardId: h3.cardId,
      cardName: 'NoHtmlMixedBody',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: new Date(0).toISOString(),
    })

    for (const [baseTurn, secondBlock] of [
      [1, '<details><summary>第二折叠</summary>\n内容\n</details>'],
      [3, '<div class="x">card</div>'],
    ] as const) {
      s3.append('turn/start', { turn: baseTurn })
      s3.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: `测试${baseTurn}` }] }), { surfaceOp: 'append' })
      const openText = '<details>\n<summary>标题\n\n### 中央大陆\n'
      await onTurnStart(h3.state, s3.id, baseTurn)
      await runTavernPipeline({ state: h3.state, sessionId: s3.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: `测试${baseTurn}` }] })
      appendAssistantTurn(s3, baseTurn, openText, 'max-tokens')
      await onTurnEnd(h3.state, s3.id, s3)

      const contTurn = baseTurn + 1
      s3.append('turn/start', { turn: contTurn })
      appendContinueNotice(s3)
      const contText = `1. 鲁迪乌斯\n</details>\n${secondBlock}`
      await onTurnStart(h3.state, s3.id, contTurn)
      await runTavernPipeline({ state: h3.state, sessionId: s3.id, agent: null, mode: 'live', historyOverride: [{ role: 'user', content: `测试${baseTurn}` }, { role: 'assistant', content: openText }] })
      const evCont = appendAssistantTurn(s3, contTurn, contText, 'stop')
      await onTurnEnd(h3.state, s3.id, s3)

      h3.config.interactiveCards = false
      const outDisabled = await h3.service.renderOutputText({ sessionId: s3.id, messageId: evCont.seq, text: contText })
      expect(outDisabled.htmls).toEqual([])
      expect(outDisabled.parts?.[0]).toEqual({ kind: 'markdown', text: '1. 鲁迪乌斯\n</details>' })
      expect(outDisabled.parts?.[1]?.text).toContain('```html')
      expect(outDisabled.parts?.[1]?.text).toContain(secondBlock)
      expect(outDisabled.parts?.[2]?.text).toContain('<div>HP:100</div>')
      expect(outDisabled.text).not.toContain('<ol>')
      h3.config.interactiveCards = true
    }
  })

  it('P1-19：`enterGreetingConversation` 使用 `chatPickSeed(binding)` 确定性展开开场白 `{{pick::...}}`', async () => {
    const greetingTemplate = '欢迎 {{user}}，今日签文：{{pick::甲::乙::丙::丁::戊::己::庚::辛}}，我是 {{char}}。'
    const { paths, state, cardId } = await createServiceHarness({
      name: 'Oracle',
      description: '占卜师',
      first_mes: greetingTemplate,
    })
    const makeSessionCtx = (session: Session): Context => ({
      logger: { warn: () => {}, info: () => {}, error: () => {} },
      reflect: { provide: () => {} },
      get: () => undefined,
      sessions: { get: (id: string) => (id === session.id ? session : undefined) },
      agents: { get: () => undefined },
    }) as unknown as Context

    const sessionA = Session.create('session-pick-a' as Session['id'])
    sessionA.append('agent-preset/selected', { agentPreset: 'tavern' })
    const bindingBase = {
      sessionId: sessionA.id,
      cardId,
      cardName: 'Oracle',
      presetId: null,
      personaId: null,
      lorebookIds: [],
      characterLorebookId: null,
      interactiveCards: null,
      greetingIndex: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    }
    await saveBinding(paths, bindingBase)
    const binding = (await state.loadBinding(sessionA.id))!

    const inserted = await enterGreetingConversation({ ctx: makeSessionCtx(sessionA), state }, sessionA.id)
    expect(inserted).toBe(true)
    const assistantEvent = sessionA.snapshotEvents().find(e => e.type === 'assistant/message')
    expect(assistantEvent).toBeDefined()
    const renderedText = assistantEvent!.data.message.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map(b => b.text)
      .join('\n')
    const expectedText = expandMacros(greetingTemplate, {
      char: 'Oracle',
      user: 'User',
      pickSeed: chatPickSeed(binding),
    })
    expect(renderedText).toBe(expectedText)
  })
})
