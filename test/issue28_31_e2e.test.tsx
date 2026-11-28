/**
 * Issue #28 / #31 端到端集成测试（真实 `TavernService` -> React `SpeechBubble`）：
 * 使用临时工作区、真实 `TavernState`/`TavernService`（含隔离 worker EJS 与展示正则）
 * 与真实 React `SpeechBubble` 组件，验证：
 * 1. Issue #28 原样复现（`<Adventurer Profile>` + JSON 围栏 + 纯 `<details>`）在开启/关闭交互卡下的端到端渲染。
 * 2. Issue #31 未闭合 `<summary>` + Ruling A 行内富文本标题/正文与 `open="true"` 的端到端原生折叠渲染。
 * 3. Ruling B（`<Style Guide>` / `<Details Panel>` 包裹 JSON 与 `<details>`）零截断、零误升格 iframe。
 * 4. Ruling C 流式提前渲染纯 `<details>` + 实时正文 -> `streaming: true -> false` 无重挂交接 -> 服务端正式投影收口。
 * 5. 原生 MVU `<StatusPlaceHolderImpl/>` 与 `output/render` 自定义伪标签正则在 EJS 开场白上的端到端卡面渲染与隐私边界。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useEffect, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage } from '@deepseek-ai/dsh-llm'
import { Session } from '@deepseek-ai/dsh-session'
import { SpeechBubble } from '../src/client/speech.js'
import { setGlobalInteractiveCards } from '../src/client/displayPrefs.js'
import { setTavernLocale } from '../src/client/i18n.js'
import type { TavernRemote } from '../src/client/types.js'
import { TAVERN_GREETING_SOURCE } from '../src/core/greetingLog.js'
import { MVU_STATUS_PLACEHOLDER } from '../src/core/mvuStatusDisplay.js'
import { saveBinding } from '../src/node/bindings.js'
import { resolveConfig, TavernConfigSchema, type TavernConfigRaw, type TavernSettingsScope } from '../src/node/config.js'
import { TavernService } from '../src/node/service.js'
import { TavernState } from '../src/node/state.js'
import { parseJsonCard } from '../src/state/card.js'
import { importCard } from '../src/state/workspace.js'

vi.mock('../src/client/styles.js', () => ({ CARD_VARIABLE_STYLES: '' }))
vi.mock('../src/client/cache.js', () => ({
  CHARACTER_CHANGED_EVENT: 'dsh-tavern:character-changed',
  cachedAvatar: vi.fn(async () => ({ ok: true as const, value: { dataUrl: null } })),
  invalidateSessionBinding: vi.fn(),
}))

const markdownLifecycle = vi.hoisted(() => ({ mounts: 0 }))

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  IconCopyOutlineMedium: () => null,
  IconUserOutlineMedium: () => null,
  IconSearchOutlineMedium: () => null,
  IconChevronDownOutlineMedium: () => null,
  Menu: () => null,
  Tooltip: (props: { children?: ReactNode }) => <>{props.children}</>,
  Button: (props: { children?: ReactNode }) => <button type="button">{props.children}</button>,
  Modal: (props: { open: boolean; children?: ReactNode; footer?: ReactNode }) =>
    props.open ? <div>{props.children}{props.footer}</div> : null,
  MarkdownText: (props: { text: string; streaming?: boolean; textInteractionSource?: boolean }) => {
    useEffect(() => {
      markdownLifecycle.mounts += 1
    }, [])
    return (
      <p
        data-markdown={props.text}
        data-streaming={props.streaming ? 'true' : 'false'}
        data-tis={props.textInteractionSource ? 'true' : 'false'}
      >
        {props.text}
      </p>
    )
  },
  Toast: () => null,
}))

const ISSUE_28_REPRO = [
  '<Adventurer Profile>',
  '```json',
  '•姓名: 格伦·铁砧',
  '•性别: 男',
  '•种族: 矮人',
  '```',
  '<details><summary>____------妖精契约------____</summary>',
  '>契约者: 希尔薇',
  '</details>',
  '</Adventurer Profile>',
].join('\n')

const ISSUE_31_REPRO = [
  '<details>',
  '<summary>你可以从列表中选择一个家庭和地区，或者你可能希望出生在一个与列表中的任何角色都无关的随机家庭中。',
  '',
  '### 中央大陆，菲托亚领地，布耶纳村：',
  '1. 鲁迪乌斯·格雷拉特。……',
  '2. 希露菲叶特。……',
  '</details>',
].join('\n')

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function markdownNodes(root: ReactTestInstance): ReactTestInstance[] {
  return root.findAll((node) => node.type === 'p' && typeof node.props['data-markdown'] === 'string')
}

function markdownTexts(root: ReactTestInstance): string[] {
  return markdownNodes(root).map((node) => String(node.props['data-markdown']))
}

function extractFrameBody(srcDoc: string): string {
  const marker = '</head><body>'
  const idx = srcDoc.lastIndexOf(marker)
  return idx >= 0 ? srcDoc.slice(idx + '</head>'.length) : srcDoc.slice(srcDoc.lastIndexOf('<body>'))
}

const roots: string[] = []
let mountedView: ReactTestRenderer | undefined
let windowEvents: EventTarget
let frameSerial = 0

function connectFrame(frameWindow: { postMessage: ReturnType<typeof vi.fn> }): void {
  const event = new Event('message')
  const runtimeId = `e2e-runtime-${++frameSerial}`
  Object.defineProperties(event, {
    source: { value: frameWindow },
    data: { value: { source: 'dsh-tavern-card', action: 'helperEventConnect', runtimeId } },
  })
  windowEvents.dispatchEvent(event)
}

async function mountBubble(element: Parameters<typeof create>[0]): Promise<ReactTestRenderer> {
  let renderer!: ReactTestRenderer
  await act(async () => {
    renderer = create(element, {
      createNodeMock: (node) => {
        if (node.type !== 'iframe') return null
        const frameWindow = { postMessage: vi.fn() }
        queueMicrotask(() => connectFrame(frameWindow))
        return { contentWindow: frameWindow }
      },
    })
  })
  mountedView = renderer
  return renderer
}

async function createE2eHarness(
  cardInput: Record<string, unknown>,
  options: {
    sessionId: string
    configPatch?: Partial<TavernConfigRaw>
    helperMvu?: boolean
    renderGate?: () => Promise<void>
  },
) {
  const root = await mkdtemp(join(tmpdir(), 'tavern-e2e-28-31-'))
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
  const session = Session.create(options.sessionId as Session['id'])
  sessions.set(session.id, session)
  await saveBinding(paths, {
    sessionId: session.id,
    cardId,
    cardName: typeof cardInput.name === 'string' ? cardInput.name : 'Character',
    presetId: null,
    personaId: null,
    lorebookIds: [],
    characterLorebookId: null,
    interactiveCards: null,
    greetingIndex: 0,
    createdAt: new Date(0).toISOString(),
    ...(options.helperMvu ? { helperMvu: true } : {}),
  })
  const config: TavernConfigRaw = {
    ...(TavernConfigSchema as (input: unknown) => TavernConfigRaw)({}),
    ...options.configPatch,
  }
  const ctx = {
    logger: { warn: () => {}, info: () => {}, error: () => {} },
    reflect: { provide: () => {} },
    get: () => undefined,
    sessions: { get: (id: string) => sessions.get(id) },
  } as unknown as Context
  const service = new TavernService(ctx, state, { get: () => config } as unknown as TavernSettingsScope)

  const pendingRenders: Array<Promise<unknown>> = []
  const openHelperFrameSpy = vi.fn(async (req: Parameters<TavernService['openHelperFrame']>[0]) => ({
    ok: true as const,
    value: await service.openHelperFrame(req),
  }))
  const closeHelperFrameSpy = vi.fn(async (req: Parameters<TavernService['closeHelperFrame']>[0]) => {
    await service.closeHelperFrame(req)
    return { ok: true as const, value: undefined }
  })
  const renderOutputTextSpy = vi.fn(async (req: Parameters<TavernService['renderOutputText']>[0]) => {
    const task = (async () => {
      if (options.renderGate) await options.renderGate()
      const value = await service.renderOutputText(req)
      return { ok: true as const, value }
    })()
    pendingRenders.push(task)
    return task
  })

  const remote = {
    renderOutputText: renderOutputTextSpy,
    openHelperFrame: openHelperFrameSpy,
    closeHelperFrame: closeHelperFrameSpy,
  } as unknown as TavernRemote

  const flushRenders = async (): Promise<void> => {
    while (pendingRenders.length > 0) {
      const batch = pendingRenders.splice(0)
      await act(async () => {
        await Promise.all(batch)
      })
    }
  }

  return {
    paths,
    state,
    cardId,
    session,
    config,
    service,
    remote,
    renderOutputTextSpy,
    openHelperFrameSpy,
    closeHelperFrameSpy,
    flushRenders,
  }
}

beforeEach(() => {
  markdownLifecycle.mounts = 0
  frameSerial = 0
  windowEvents = new EventTarget()
  vi.stubGlobal('window', windowEvents)
  setTavernLocale('zh')
  setGlobalInteractiveCards(true)
})

afterEach(async () => {
  if (mountedView) {
    await act(async () => mountedView!.unmount())
    mountedView = undefined
  }
  setGlobalInteractiveCards(true)
  vi.unstubAllGlobals()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

describe('Issue #28 / #31 端到端集成（真实 TavernService -> SpeechBubble）', () => {
  it('1. Issue #28 原样复现经真实 TavernService -> SpeechBubble 渲染 JSON 围栏与原生折叠且零 iframe，关闭交互卡安全降级', async () => {
    const harness = await createE2eHarness(
      { name: '格伦', description: '矮人冒险者', first_mes: ISSUE_28_REPRO },
      { sessionId: 'session-e2e-issue28' },
    )
    const ev = harness.session.append(
      'assistant/message',
      {
        turn: 0,
        step: 0,
        stream: [],
        message: createAssistantMessage({ content: [{ type: 'text', text: ISSUE_28_REPRO }], source: TAVERN_GREETING_SOURCE }),
      },
      { surfaceOp: 'append' },
    )

    const view = await mountBubble(
      <SpeechBubble
        remote={harness.remote}
        sessionId={harness.session.id}
        cardId={harness.cardId}
        name="格伦"
        rawText={ISSUE_28_REPRO}
        messageId={ev.seq}
        bindingRevision="rev-1"
      />,
    )
    await harness.flushRenders()

    expect(harness.renderOutputTextSpy).toHaveBeenCalledTimes(1)
    expect(view.root.findAllByType('iframe')).toHaveLength(0)
    expect(harness.openHelperFrameSpy).not.toHaveBeenCalled()

    const folds = view.root.findAllByProps({ className: 'dsh-tavern-fold' })
    expect(folds).toHaveLength(1)
    expect(folds[0]!.findByProps({ className: 'dsh-tavern-foldSummaryText' }).children).toEqual([
      '____------妖精契约------____',
    ])
    expect(markdownTexts(folds[0]!)).toEqual(['>契约者: 希尔薇'])

    const allMarkdowns = markdownTexts(view.root)
    expect(allMarkdowns[0]).toBe('```json\n•姓名: 格伦·铁砧\n•性别: 男\n•种族: 矮人\n```')
    expect(allMarkdowns.join('\n')).not.toContain('Adventurer Profile')

    // 关闭全局配置 interactiveCards，重新触发真实 TavernService.renderOutputText 验证 allowHtml=false 契约。
    harness.config.interactiveCards = false
    await act(async () => {
      view.update(
        <SpeechBubble
          remote={harness.remote}
          sessionId={harness.session.id}
          cardId={harness.cardId}
          name="格伦"
          rawText={ISSUE_28_REPRO}
          messageId={ev.seq}
          bindingRevision="rev-2"
        />,
      )
    })
    await harness.flushRenders()

    expect(harness.renderOutputTextSpy).toHaveBeenCalledTimes(2)
    expect(view.root.findAllByType('iframe')).toHaveLength(0)
    expect(view.root.findAllByProps({ className: 'dsh-tavern-fold' })).toHaveLength(0)
    const disabledText = markdownTexts(view.root).join('\n')
    expect(disabledText).toContain('```json\n•姓名: 格伦·铁砧\n•性别: 男\n•种族: 矮人\n```')
    expect(disabledText).toContain('```html\n<details><summary>____------妖精契约------____</summary>')
    expect(disabledText).toContain('>契约者: 希尔薇')
    expect(disabledText).not.toContain('Adventurer Profile')
  })

  it('2. Issue #31 未闭合 summary 与 Ruling A 富文本标题/正文及 open="true" 端到端走原生折叠且零 iframe', async () => {
    const rulingABlock = [
      '<details open="true">',
      '<summary><b>角色属性</b> <i>状态</i></summary>',
      '<b>姓名</b>：格伦<br/>',
      '<b>职业</b>：铁匠',
      '</details>',
    ].join('\n')
    const combined = `${ISSUE_31_REPRO}\n\n${rulingABlock}`

    const harness = await createE2eHarness(
      { name: '露西', description: '异世界引导者', first_mes: combined },
      { sessionId: 'session-e2e-issue31-ruling-a' },
    )
    const ev = harness.session.append(
      'assistant/message',
      {
        turn: 0,
        step: 0,
        stream: [],
        message: createAssistantMessage({ content: [{ type: 'text', text: combined }], source: TAVERN_GREETING_SOURCE }),
      },
      { surfaceOp: 'append' },
    )

    const view = await mountBubble(
      <SpeechBubble
        remote={harness.remote}
        sessionId={harness.session.id}
        cardId={harness.cardId}
        name="露西"
        rawText={combined}
        messageId={ev.seq}
      />,
    )
    await harness.flushRenders()

    expect(view.root.findAllByType('iframe')).toHaveLength(0)
    expect(harness.openHelperFrameSpy).not.toHaveBeenCalled()

    const folds = view.root.findAllByProps({ className: 'dsh-tavern-fold' })
    expect(folds).toHaveLength(2)

    // 第一块：Issue #31 未闭合 <summary> + Markdown 标题与有序列表。
    expect(folds[0]!.props.open).toBeUndefined()
    expect(folds[0]!.findByProps({ className: 'dsh-tavern-foldSummaryText' }).children).toEqual([
      '你可以从列表中选择一个家庭和地区，或者你可能希望出生在一个与列表中的任何角色都无关的随机家庭中。',
    ])
    expect(markdownTexts(folds[0]!)).toEqual([
      '### 中央大陆，菲托亚领地，布耶纳村：\n1. 鲁迪乌斯·格雷拉特。……\n2. 希露菲叶特。……',
    ])

    // 第二块：Ruling A open="true" + <summary><b>...</b> <i>...</i></summary> + 正文 <b> 归一化。
    expect(folds[1]!.props.open).toBe(true)
    const summaryText = folds[1]!.findByProps({ className: 'dsh-tavern-foldSummaryText' })
    expect(summaryText.findByType('strong').children).toEqual(['角色属性'])
    expect(summaryText.findByType('em').children).toEqual(['状态'])
    expect(markdownTexts(folds[1]!)).toEqual(['**姓名**：格伦  \n**职业**：铁匠'])
  })

  it('3. Ruling B（<Style Guide> 与 <Details Panel> 包裹 JSON 与 <details>）端到端零截断且零误升格 iframe', async () => {
    const rulingBSample = [
      '前置剧情说明。',
      '<Style Guide>',
      '```json',
      '{"theme": "parchment", "accent": "gold"}',
      '```',
      '<details><summary>配色备注</summary>',
      '暗色主题自动适配',
      '</details>',
      '</Style Guide>',
      '',
      '<Details Panel>',
      '```json',
      '{"hp": 100, "mp": 50}',
      '```',
      '<details><summary>装备清单</summary>',
      '1. 秘银短剑',
      '</details>',
      '</Details Panel>',
      '',
      '后续冒险剧情完整保留！',
    ].join('\n')

    const harness = await createE2eHarness(
      { name: '向导', description: '世界向导', first_mes: rulingBSample },
      { sessionId: 'session-e2e-ruling-b' },
    )
    const ev = harness.session.append(
      'assistant/message',
      {
        turn: 0,
        step: 0,
        stream: [],
        message: createAssistantMessage({ content: [{ type: 'text', text: rulingBSample }], source: TAVERN_GREETING_SOURCE }),
      },
      { surfaceOp: 'append' },
    )

    const view = await mountBubble(
      <SpeechBubble
        remote={harness.remote}
        sessionId={harness.session.id}
        cardId={harness.cardId}
        name="向导"
        rawText={rulingBSample}
        messageId={ev.seq}
      />,
    )
    await harness.flushRenders()

    expect(view.root.findAllByType('iframe')).toHaveLength(0)
    expect(view.root.findAllByProps({ role: 'status' })).toHaveLength(0)
    expect(harness.openHelperFrameSpy).not.toHaveBeenCalled()

    const folds = view.root.findAllByProps({ className: 'dsh-tavern-fold' })
    expect(folds).toHaveLength(2)
    expect(folds[0]!.findByProps({ className: 'dsh-tavern-foldSummaryText' }).children).toEqual(['配色备注'])
    expect(markdownTexts(folds[0]!)).toEqual(['暗色主题自动适配'])
    expect(folds[1]!.findByProps({ className: 'dsh-tavern-foldSummaryText' }).children).toEqual(['装备清单'])
    expect(markdownTexts(folds[1]!)).toEqual(['1. 秘银短剑'])

    const combinedMarkdown = markdownTexts(view.root).join('\n')
    expect(combinedMarkdown).toContain('前置剧情说明。')
    expect(combinedMarkdown).toContain('```json\n{"theme": "parchment", "accent": "gold"}\n```')
    expect(combinedMarkdown).toContain('```json\n{"hp": 100, "mp": 50}\n```')
    expect(combinedMarkdown).toContain('后续冒险剧情完整保留！')
    expect(combinedMarkdown).not.toContain('Style Guide')
    expect(combinedMarkdown).not.toContain('Details Panel')
  })

  it('4. Ruling C 流式阶段提前渲染纯 <details> 与实时正文，streaming: true -> false 无重挂交接至真实服务端正式投影', async () => {
    const raw = [
      '<details><summary>状态速览</summary>',
      'HP: 100',
      '</details>',
      '',
      '前方迷雾正在散去。',
    ].join('\n')
    const renderGate = createDeferred<void>()
    const harness = await createE2eHarness(
      { name: '斥候', description: '斥候', first_mes: '你好' },
      { sessionId: 'session-e2e-ruling-c', renderGate: () => renderGate.promise },
    )
    const ev = harness.session.append(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        stream: [{ type: 'chunk', time: 0, chunk: { type: 'finish', reason: { kind: 'stop' } } }],
        message: createAssistantMessage({
          content: [{ type: 'text', text: raw }],
          source: { provider: 'factory', model: 'factory' },
        }),
      },
      { surfaceOp: 'append' },
    )

    // 阶段一：流式输出中 — 已闭合纯 <details> 立即原生折叠，尾随正文实时渲染，零 iframe 且尚未请求服务端。
    const view = await mountBubble(
      <SpeechBubble
        remote={harness.remote}
        sessionId={harness.session.id}
        cardId={harness.cardId}
        name="斥候"
        rawText={raw}
        messageId={ev.seq}
        streaming
      />,
    )
    expect(harness.renderOutputTextSpy).not.toHaveBeenCalled()
    expect(view.root.findAllByType('iframe')).toHaveLength(0)
    expect(view.root.findAllByProps({ className: 'dsh-tavern-fold' })).toHaveLength(1)
    expect(view.root.findAllByProps({ className: 'dsh-tavern-foldSummaryText' })[0]!.children).toEqual(['状态速览'])
    expect(markdownNodes(view.root).map((node) => ({
      text: node.props['data-markdown'],
      streaming: node.props['data-streaming'],
    }))).toEqual([
      { text: 'HP: 100', streaming: 'false' },
      { text: '前方迷雾正在散去。', streaming: 'true' },
    ])
    const mountsDuringStreaming = markdownLifecycle.mounts
    expect(mountsDuringStreaming).toBe(2)

    // 阶段二：streaming: true -> false 进入 handoff — 已发起真实服务端请求，但等待回包期间复用同一 key 不重挂。
    await act(async () => {
      view.update(
        <SpeechBubble
          remote={harness.remote}
          sessionId={harness.session.id}
          cardId={harness.cardId}
          name="斥候"
          rawText={raw}
          messageId={ev.seq}
          streaming={false}
        />,
      )
    })
    expect(harness.renderOutputTextSpy).toHaveBeenCalledTimes(1)
    expect(markdownLifecycle.mounts).toBe(mountsDuringStreaming)
    expect(view.root.findAllByType('iframe')).toHaveLength(0)
    expect(view.root.findAllByProps({ className: 'dsh-tavern-fold' })).toHaveLength(1)
    expect(markdownTexts(view.root)).toEqual([
      'HP: 100',
      '前方迷雾正在散去。',
    ])

    // 阶段三：放行真实 TavernService.renderOutputText 回包 — 收口到正式原生折叠投影，零 iframe。
    renderGate.resolve()
    await harness.flushRenders()

    expect(view.root.findAllByType('iframe')).toHaveLength(0)
    expect(harness.openHelperFrameSpy).not.toHaveBeenCalled()
    const settledFolds = view.root.findAllByProps({ className: 'dsh-tavern-fold' })
    expect(settledFolds).toHaveLength(1)
    expect(settledFolds[0]!.findByProps({ className: 'dsh-tavern-foldSummaryText' }).children).toEqual(['状态速览'])
    expect(markdownNodes(view.root).map((node) => ({
      text: node.props['data-markdown'],
      streaming: node.props['data-streaming'],
    }))).toEqual([
      { text: 'HP: 100', streaming: 'false' },
      { text: '前方迷雾正在散去。', streaming: 'false' },
    ])
  })

  it('5. 原生 MVU <StatusPlaceHolderImpl/> 与 output/render 自定义伪标签正则在 EJS 开场白上端到端渲染且严守 <think> 隐私', async () => {
    const ejsGreeting = [
      '<% setvar("hero", "格伦") %>',
      '<think>INTERNAL_SECRET_DO_NOT_LEAK</think>',
      '<Adventurer Profile>勇者：<%- getvar("hero") %></Adventurer Profile>',
      '',
      '欢迎踏入酒馆！',
    ].join('\n')

    const harness = await createE2eHarness(
      {
        name: '酒馆老板',
        description: '酒馆角色',
        first_mes: ejsGreeting,
        extensions: {
          regex_scripts: [
            {
              id: 'profile-regex',
              scriptName: 'Profile Card',
              findRegex: '/<Adventurer Profile>([\\s\\S]*?)<\\/Adventurer Profile>/g',
              replaceString: '<div class="profile-card">$1</div>',
              placement: [2],
              markdownOnly: true,
              promptOnly: false,
              disabled: false,
            },
            {
              id: 'mvu-status-regex',
              scriptName: 'MVU Status Bar',
              findRegex: MVU_STATUS_PLACEHOLDER,
              replaceString: '<div class="mvu-status-bar">MVU_HP_100</div>',
              placement: [2],
              markdownOnly: true,
              promptOnly: false,
              disabled: false,
            },
          ],
        },
      },
      { sessionId: 'session-e2e-mvu-ejs', helperMvu: true },
    )
    const ev = harness.session.append(
      'assistant/message',
      {
        turn: 0,
        step: 0,
        stream: [],
        message: createAssistantMessage({ content: [{ type: 'text', text: ejsGreeting }], source: TAVERN_GREETING_SOURCE }),
      },
      { surfaceOp: 'append' },
    )

    const view = await mountBubble(
      <SpeechBubble
        remote={harness.remote}
        sessionId={harness.session.id}
        cardId={harness.cardId}
        name="酒馆老板"
        rawText={ejsGreeting}
        messageId={ev.seq}
      />,
    )
    await harness.flushRenders()

    const markdowns = markdownTexts(view.root)
    expect(markdowns).toEqual(['欢迎踏入酒馆！'])

    const iframes = view.root.findAllByType('iframe')
    expect(iframes).toHaveLength(2)
    const srcDocs = iframes.map((frame) => String(frame.props.srcDoc))
    const frameBodies = srcDocs.map(extractFrameBody)
    expect(frameBodies[0]).toBe('<body><div class="profile-card">勇者：格伦</div></body></html>')
    expect(srcDocs[0]).toContain('"frameIndex":0')
    expect(frameBodies[1]).toBe('<body><div class="mvu-status-bar">MVU_HP_100</div></body></html>')
    expect(srcDocs[1]).toContain('"frameIndex":1')

    const renderedBody = `${markdowns.join('\n')}\n${frameBodies.join('\n')}`
    expect(renderedBody).not.toContain('INTERNAL_SECRET_DO_NOT_LEAK')
    expect(renderedBody).not.toContain('StatusPlaceHolderImpl')
    expect(renderedBody).not.toContain('Adventurer Profile')
    expect(renderedBody).not.toContain('<%')

    const serviceResult = await harness.renderOutputTextSpy.mock.results[0]!.value
    const serviceDisplay = JSON.stringify({
      parts: serviceResult.value.parts,
      text: serviceResult.value.text,
      htmls: serviceResult.value.htmls,
    })
    expect(serviceDisplay).not.toContain('INTERNAL_SECRET_DO_NOT_LEAK')
    expect(serviceDisplay).not.toContain('StatusPlaceHolderImpl')
    expect(serviceDisplay).not.toContain('Adventurer Profile')
    expect(serviceDisplay).not.toContain('<%')

    // 开场白展示只读，不得污染模板状态文件。
    const binding = (await harness.state.loadBinding(harness.session.id))!
    const storyWs = await harness.state.storyWorkspace(harness.cardId, binding.storyId)
    expect(await storyWs.fs.readText('state/template.json')).toBeNull()
  })
})
