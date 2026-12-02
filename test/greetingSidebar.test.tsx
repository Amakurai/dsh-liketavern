/** 开场白右侧边栏卡面、优化徽标与设置交互前端回归测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { act, create } from 'react-test-renderer'
import type { ReactTestRenderer } from 'react-test-renderer'
import { setTavernLocale } from '../src/client/i18n.js'
import {
  getDisplaySettingsRevision,
  getGreetingDisplayMode,
  getGreetingHtmlMode,
  setGlobalInteractiveCards,
  setGreetingDisplayMode,
  setGreetingHtmlMode,
  setSpeakerHeader,
} from '../src/client/displayPrefs.js'
import { prepareHelperDisplay } from '../src/client/helperDisplay.js'
import { SpeechBubble } from '../src/client/speech.js'
import {
  TavernSidebarCardBody,
  TavernSidebarCardTitle,
  installTavernSidebarCard,
} from '../src/client/sidebarCard.js'
import {
  TAVERN_SIDEBAR_TAB_ID,
  TAVERN_SIDEBAR_TAB_KIND,
  closeGreetingInSidebar,
  getHasRightSidebar,
  getSessionGreetingCard,
  markPendingSidebarOpen,
  resetSidebarCardStoreForTest,
  setSidebarRightController,
} from '../src/client/sidebarCardStore.js'
import { TAVERN_GREETING_SOURCE } from '../src/core/greetingLog.js'
import type { TavernSessions } from '../src/client/navigation.js'
import { SettingsSection } from '../src/client/panel/settings.js'
import { TavernHeroCharacter } from '../src/client/hero.js'
import { Btn, IconBtn, Select, Tabs } from '../src/client/util.js'
import type { ClientContext, SidebarRightLike, SidebarRightTabRecordLike, SidebarRightTabsLike, TavernRemote, TavernSettings } from '../src/client/types.js'
import type { RenderedOutput } from '../src/remote.js'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: (p: { children?: ReactNode; onClick?: () => void; disabled?: boolean; 'aria-label'?: string }) => (
    <button type="button" disabled={p.disabled} aria-label={p['aria-label']} onClick={p.onClick}>{p.children}</button>
  ),
  Modal: (p: { open: boolean; title: string; children?: ReactNode; footer?: ReactNode }) =>
    p.open ? <div role="dialog" aria-label={p.title}>{p.children}{p.footer}</div> : null,
  Tooltip: (p: { children?: ReactNode }) => <>{p.children}</>,
  Toast: (p: { text: string }) => <span>{p.text}</span>,
  Menu: (p: { anchor?: ReactNode }) => <>{p.anchor}</>,
  MarkdownText: (p: { text: string }) => <div data-testid="markdown">{p.text}</div>,
  IconChevronDownOutlineMedium: () => null,
  IconChevronLeftOutlineMedium: () => null,
  IconChevronRightOutlineMedium: () => null,
  IconSearchOutlineMedium: () => null,
  IconUserOutlineMedium: () => null,
  IconArchiveOutlineMedium: () => null,
  IconDownloadOutlineMedium: () => null,
  IconRefreshOutlineMedium: () => null,
  IconTrashOutlineMedium: () => null,
  IconEditOutlineMedium: () => null,
  IconCopyOutlineMedium: () => null,
}))

const mounted: ReactTestRenderer[] = []
async function render(node: ReactNode): Promise<ReactTestRenderer> {
  let view!: ReactTestRenderer
  await act(async () => {
    view = create(node)
    await Promise.resolve()
    await Promise.resolve()
  })
  mounted.push(view)
  return view
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 25))
  })
}

const ok = <T,>(value: T) => ({ ok: true as const, value })

function makeSettings(overrides?: Partial<TavernSettings>): TavernSettings {
  return {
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
      greetingHtmlMode: 'off',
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
    ...overrides,
  }
}

function makeInteractiveGreetingOutput(overrides?: Partial<RenderedOutput>): RenderedOutput {
  return {
    html: '<!DOCTYPE html><html><head><style>body{color:white}</style></head><body><h1>灯塔序章</h1><p>海风吹过灯塔。</p></body></html>',
    htmls: ['<!DOCTYPE html><html><head><style>body{color:white}</style></head><body><h1>灯塔序章</h1><p>海风吹过灯塔。</p></body></html>'],
    parts: [{ kind: 'html', text: '<!DOCTYPE html><html><head><style>body{color:white}</style></head><body><h1>灯塔序章</h1><p>海风吹过灯塔。</p></body></html>' }],
    text: '',
    interactiveCards: true,
    whitelist: [],
    greetings: ['开场白一', '开场白二'],
    greetingIndex: 0,
    canSwipeGreeting: true,
    isGreeting: true,
    greetingOptimization: {
      mode: 'plain-text',
      rawChars: 194300,
      promptChars: 8800,
      rawTokensEst: 62000,
      promptTokensEst: 3100,
    },
    userName: '旅人',
    characterName: '灯塔守望者',
    ...overrides,
  }
}

function childrenText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(childrenText).join('')
  if (value && typeof value === 'object' && 'props' in value) {
    return childrenText((value as { props?: { children?: unknown } }).props?.children)
  }
  return ''
}

function textOf(view: ReactTestRenderer): string {
  const walk = (node: unknown): string => {
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (!node || typeof node !== 'object') return ''
    if (Array.isArray(node)) return node.map(walk).join('')
    const children = (node as { children?: unknown }).children
    return Array.isArray(children) ? children.map(walk).join('') : ''
  }
  return walk(view.toJSON())
}

beforeEach(() => {
  setTavernLocale('zh')
  setSpeakerHeader(false)
  setGlobalInteractiveCards(true)
  setGreetingDisplayMode('inline')
  setGreetingHtmlMode('off')
  resetSidebarCardStoreForTest()
})

afterEach(async () => {
  for (const view of mounted.splice(0)) {
    await act(async () => view.unmount())
  }
  resetSidebarCardStoreForTest()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('DSH 右侧边栏开场白单活托管与回退', () => {
  it('sidebar 模式默认渲染紧凑入口按钮（不挂内联 iframe），点击后在右侧边栏接管卡面，移回对话内无缝切换', async () => {
    setGreetingDisplayMode('sidebar')
    const openedTabs = new Map<string, SidebarRightTabRecordLike[]>()
    let closeHandler: ((sessionId: string, tab: SidebarRightTabRecordLike) => void) | undefined
    const sidebarController: SidebarRightLike = {
      openTabIn: vi.fn((sessionId: string, kind: string) => {
        openedTabs.set(sessionId, [{ id: 'tab-1', kind }])
      }),
      closeIn: vi.fn((sessionId: string, tabId: string) => {
        const list = openedTabs.get(sessionId) ?? []
        const removed = list.find((t) => t.id === tabId)
        openedTabs.set(sessionId, list.filter((t) => t.id !== tabId))
        if (removed) closeHandler?.(sessionId, removed)
      }),
      tabsIn: (sessionId: string) => openedTabs.get(sessionId) ?? [],
      registerCloseHandler: (_kind, handler) => {
        closeHandler = handler
        return () => { closeHandler = undefined }
      },
    }
    const registeredTabDefs: unknown[] = []
    const registeredSlots: Array<{ name: string; key?: string }> = []
    const sidebarTabs: SidebarRightTabsLike = {
      register: vi.fn((def) => {
        registeredTabDefs.push(def)
        return () => {}
      }),
    }
    const fakeCtx = {
      slots: {
        inject: (_name: string, factory: () => (() => void) | void) => factory() ?? (() => {}),
        register: (opts: { name: string; key?: string }) => {
          registeredSlots.push(opts)
          return () => {}
        },
      },
      get: (name: string) => name === 'sidebarRight' ? sidebarController : name === 'sidebarRightTabs' ? sidebarTabs : undefined,
    } as unknown as ClientContext

    const output = makeInteractiveGreetingOutput()
    const swipeSpy = vi.fn(async () => {})
    const remote = {
      renderOutputTexts: vi.fn(async () => ok({ items: [{ ok: true as const, value: output }] })),
      renderOutputText: vi.fn(async () => ok(output)),
      getAvatar: vi.fn(async () => ok({ dataUrl: null })),
    } as unknown as TavernRemote
    const sessions = { open: vi.fn() } as unknown as TavernSessions

    const disposeSidebar = installTavernSidebarCard(fakeCtx, remote, sessions, vi.fn())
    expect(getHasRightSidebar()).toBe(true)
    expect(registeredTabDefs).toHaveLength(1)
    expect(registeredSlots.map((s) => `${s.name}:${s.key}`)).toEqual([
      `sidebar.right.pane.tab:${TAVERN_SIDEBAR_TAB_ID}`,
      `sidebar.right.pane.tab.title:${TAVERN_SIDEBAR_TAB_ID}`,
    ])

    const bubble = await render(
      <SpeechBubble
        remote={remote}
        sessionId="sess-sb-1"
        cardId="card-1"
        name="灯塔守望者"
        rawText="海风吹过灯塔，守望者点亮了顶层的油灯。"
        messageId={2}
        interactiveCards={true}
        onSwipeGreeting={swipeSpy}
      />,
    )
    await flush()

    // 1) sidebar 模式：对话区不挂 iframe，只显示摘要、优化徽标与「在侧边栏打开开场白」按钮
    expect(bubble.root.findAllByType('iframe')).toHaveLength(0)
    const initialText = textOf(bubble)
    expect(initialText).toContain('海风吹过灯塔')
    expect(initialText).toContain('194.3k → 8.8k')
    expect(initialText).toContain('95%')
    expect(initialText).toContain('在侧边栏打开开场白')

    // 2) 点击「在侧边栏打开开场白」→ 触发宿主 openTabIn，挂载侧边栏正文与标题
    const openBtn = bubble.root.findAllByType(Btn).find((b) => childrenText(b.props.children).includes('在侧边栏打开开场白'))!
    await act(async () => openBtn.props.onClick())
    expect(sidebarController.openTabIn).toHaveBeenCalledWith('sess-sb-1', TAVERN_SIDEBAR_TAB_KIND)
    expect(bubble.root.findAllByType('iframe')).toHaveLength(0)
    expect(textOf(bubble)).toContain('互动开场白已在右侧边栏打开')

    const titleView = await render(<TavernSidebarCardTitle sessionId="sess-sb-1" />)
    expect(textOf(titleView)).toBe('灯塔守望者 · 开场白')

    const closeTabMock = vi.fn(() => {
      sidebarController.closeIn?.('sess-sb-1', 'tab-1')
    })
    const sidebarView = await render(
      <TavernSidebarCardBody
        sessionId="sess-sb-1"
        useTabInfo={() => ({ tab: { id: 'tab-1', kind: TAVERN_SIDEBAR_TAB_KIND, actions: { close: closeTabMock } } })}
      />,
    )
    // 侧边栏唯一持有活跃 iframe，并带有优化徽标和开场白 swipe 按钮
    expect(sidebarView.root.findAllByType('iframe')).toHaveLength(1)
    expect(textOf(sidebarView)).toContain('1/2')
    expect(textOf(sidebarView)).toContain('194.3k → 8.8k')

    // 侧边栏直接切下一条开场白
    const nextSwipeBtn = sidebarView.root.findByProps({ 'aria-label': '下一条开场白' })
    await act(async () => nextSwipeBtn.props.onClick())
    expect(swipeSpy).toHaveBeenCalledWith(1, undefined)

    // 3) 点击侧边栏「移回对话内」→ 关闭侧边栏标签并在对话内展开内联 iframe
    const moveInlineBtn = sidebarView.root.findAllByType(Btn).find((b) => b.props.children === '移回对话内')!
    await act(async () => moveInlineBtn.props.onClick())
    expect(closeTabMock).toHaveBeenCalledTimes(1)
    expect(bubble.root.findAllByType('iframe')).toHaveLength(1)
    expect(textOf(bubble)).toContain('收起为按钮')

    disposeSidebar()
    expect(getHasRightSidebar()).toBe(false)
  })

  it('无右侧边栏的旧宿主下安装静默跳过，侧边栏模式按钮平滑回退为对话内展开', async () => {
    const warn = vi.fn()
    const legacyCtx = {
      slots: { inject: (_name: string, factory: () => (() => void) | void) => factory() ?? (() => {}), register: vi.fn() },
      get: () => undefined,
    } as unknown as ClientContext
    const output = makeInteractiveGreetingOutput()
    const remote = {
      renderOutputTexts: vi.fn(async () => ok({ items: [{ ok: true as const, value: output }] })),
      renderOutputText: vi.fn(async () => ok(output)),
      getAvatar: vi.fn(async () => ok({ dataUrl: null })),
    } as unknown as TavernRemote
    const sessions = { open: vi.fn() } as unknown as TavernSessions
    const dispose = installTavernSidebarCard(legacyCtx, remote, sessions, warn)
    expect(warn).not.toHaveBeenCalled()
    expect(getHasRightSidebar()).toBe(false)

    setGreetingDisplayMode('sidebar')

    const bubble = await render(
      <SpeechBubble
        remote={remote}
        sessionId="sess-legacy-1"
        cardId="card-1"
        name="灯塔守望者"
        rawText="纯文本摘要"
        messageId={2}
        interactiveCards={true}
      />,
    )
    await flush()

    expect(bubble.root.findAllByType('iframe')).toHaveLength(0)
    const expandBtn = bubble.root.findAllByType(Btn).find((b) => childrenText(b.props.children).includes('在此处展开'))!
    await act(async () => expandBtn.props.onClick())
    expect(bubble.root.findAllByType('iframe')).toHaveLength(1)
    dispose()
  })

  it('inline 模式下气泡提供「在侧边栏打开」快捷按钮，宿主关闭标签页后自动恢复内联展示', async () => {
    let closeHandler: ((sessionId: string, tab: SidebarRightTabRecordLike) => void) | undefined
    const controller: SidebarRightLike = {
      openTabIn: vi.fn(),
      registerCloseHandler: (_kind, handler) => {
        closeHandler = handler
        return () => {}
      },
    }
    setSidebarRightController(controller)
    controller.registerCloseHandler?.(TAVERN_SIDEBAR_TAB_KIND, (sid) => {
      // 模拟宿主点击 × 触发清理回调
      closeHandler?.(sid, { id: 't1', kind: TAVERN_SIDEBAR_TAB_KIND })
    })
    // 通过真实 install 绑定关闭清理
    resetSidebarCardStoreForTest()
    const tabs: SidebarRightTabsLike = { register: () => () => {} }
    const ctx = {
      slots: { inject: (_n: string, f: () => (() => void) | void) => f() ?? (() => {}), register: () => () => {} },
      get: (n: string) => n === 'sidebarRight' ? controller : n === 'sidebarRightTabs' ? tabs : undefined,
    } as unknown as ClientContext
    const output = makeInteractiveGreetingOutput()
    const remote = {
      renderOutputTexts: vi.fn(async () => ok({ items: [{ ok: true as const, value: output }] })),
      renderOutputText: vi.fn(async () => ok(output)),
      getAvatar: vi.fn(async () => ok({ dataUrl: null })),
    } as unknown as TavernRemote
    const sessions = { open: vi.fn() } as unknown as TavernSessions
    const dispose = installTavernSidebarCard(ctx, remote, sessions, vi.fn())

    const bubble = await render(
      <SpeechBubble
        remote={remote}
        sessionId="sess-inline-1"
        cardId="card-1"
        name="灯塔守望者"
        rawText="海风吹过"
        messageId={2}
        interactiveCards={true}
      />,
    )
    await flush()

    expect(bubble.root.findAllByType('iframe')).toHaveLength(1)
    const moveBtn = bubble.root.findAllByType('button').find((b) => childrenText(b.props.children).includes('在侧边栏打开'))!
    await act(async () => moveBtn.props.onClick())
    expect(bubble.root.findAllByType('iframe')).toHaveLength(0)

    // 宿主侧边栏关闭标签页 → 气泡自动恢复内联 iframe
    await act(async () => closeHandler?.('sess-inline-1', { id: 'tab-x', kind: TAVERN_SIDEBAR_TAB_KIND }))
    expect(bubble.root.findAllByType('iframe')).toHaveLength(1)

    // 点击净化徽标弹出「开场白入模净化详情」弹窗并展示实际入模正文
    const optBtn = bubble.root.findByProps({ 'data-tavern-greeting-opt-badge': 'host-history' })
    await act(async () => optBtn.props.onClick())
    const dialog = bubble.root.findByProps({ role: 'dialog' })
    expect(dialog.props['aria-label']).toBe('开场白入模净化详情')
    expect(bubble.root.findByProps({ 'data-tavern-greeting-prompt-preview': true }).children.join('')).toBe('海风吹过')
    dispose()
  })

  it('整页 HTML 开场白开启角色头像气泡时点击复制按钮，可复制净化后的可读剧情正文而非空串', async () => {
    setSpeakerHeader(true)
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const output = makeInteractiveGreetingOutput({
      greetingOptimization: {
        mode: 'plain-text',
        scope: 'request-copy',
        rawChars: 24_000,
        promptChars: 12,
        rawTokensEst: 6_000,
        promptTokensEst: 6,
        placeholderFallback: false,
        promptPreview: '灯塔守望者点亮了琥珀油灯。',
      },
    })
    const remote = {
      renderOutputTexts: vi.fn(async () => ok({ items: [{ ok: true as const, value: output }] })),
      renderOutputText: vi.fn(async () => ok(output)),
      getAvatar: vi.fn(async () => ok({ dataUrl: null })),
    } as unknown as TavernRemote
    const bubble = await render(
      <SpeechBubble
        remote={remote}
        sessionId="sess-copy-1"
        cardId="card-1"
        name="灯塔守望者"
        rawText="<style>.x{color:red}</style><p>灯塔守望者点亮了琥珀油灯。</p>"
        messageId={2}
        interactiveCards={true}
      />,
    )
    await flush()
    const copyBtn = bubble.root.findByType(IconBtn)
    await act(async () => copyBtn.props.onClick())
    expect(writeText).toHaveBeenCalledWith('灯塔守望者点亮了琥珀油灯。')
  })

  it('页面刷新或气泡滚出视口时侧边栏标签自动通过 remote 与事件源自恢复，且切开场白可自动接续打开侧边栏', async () => {
    const output = makeInteractiveGreetingOutput()
    const remote = {
      getSessionBinding: vi.fn(async () => ok({
        binding: {
          sessionId: 'sess-rehydrate',
          cardId: 'card-1',
          cardName: '灯塔守望者',
          presetId: null,
          personaId: null,
          lorebookIds: [],
          characterLorebookId: null,
          greetingIndex: 0,
          interactiveCards: true,
          createdAt: new Date(0).toISOString(),
        },
        userName: '旅人',
        conversationStarted: true,
      })),
      renderOutputText: vi.fn(async () => ok(output)),
      renderOutputTexts: vi.fn(async () => ok({ items: [{ ok: true as const, value: output }] })),
      getAvatar: vi.fn(async () => ok({ dataUrl: null })),
    } as unknown as TavernRemote
    const sessions = {
      open: vi.fn(),
      binding: () => ({
        sessionId: 'sess-rehydrate',
        eventSource: {
          getSnapshot: () => ({
            entries: [{
              type: 'event',
              event: {
                type: 'assistant/message',
                seq: 2,
                data: {
                  turn: 1,
                  message: {
                    id: 'msg-g',
                    role: 'assistant',
                    source: { kind: 'model', provider: TAVERN_GREETING_SOURCE.provider, model: TAVERN_GREETING_SOURCE.model },
                    content: [{ type: 'text', text: '海风吹过灯塔的干净正文。' }],
                  },
                },
              },
            }],
          }),
        },
      }),
    } as unknown as TavernSessions

    // 1) 未挂载 SpeechBubble 时直接挂载侧边栏标签体：自动拉取绑定与渲染，不显示空态
    const sidebarView = await render(
      <TavernSidebarCardBody sessionId="sess-rehydrate" remote={remote} sessions={sessions} />,
    )
    await flush()
    expect(sidebarView.root.findAllByType('iframe')).toHaveLength(1)
    expect(remote.renderOutputText).toHaveBeenCalledWith({
      sessionId: 'sess-rehydrate',
      text: '海风吹过灯塔的干净正文。',
      messageId: 2,
    })
    const titleView = await render(<TavernSidebarCardTitle sessionId="sess-rehydrate" />)
    expect(textOf(titleView)).toBe('灯塔守望者 · 开场白')

    // 2) 切开场白接续标记：新子会话互动开场白挂载后自动在右侧边栏打开
    const openTabIn = vi.fn()
    setSidebarRightController({ openTabIn })
    markPendingSidebarOpen('sess-swiped-child')
    await render(
      <SpeechBubble
        remote={remote}
        sessionId="sess-swiped-child"
        cardId="card-1"
        name="灯塔守望者"
        rawText="新开场白干净正文"
        messageId={2}
        interactiveCards={true}
      />,
    )
    await flush()
    expect(openTabIn).toHaveBeenCalledWith('sess-swiped-child', TAVERN_SIDEBAR_TAB_KIND)
  })

  it('侧边栏自恢复实例承接完整 helperDisplayRefresh 守卫协议，并在全局关闭交互卡时立即清空侧边栏', async () => {
    const msgListeners: Array<(e: MessageEvent) => void> = []
    const postedToFrame: Array<Record<string, unknown>> = []
    const fakeFrameWindow = {
      postMessage: (data: Record<string, unknown>) => {
        postedToFrame.push(data)
        if (data?.action === 'helperDisplayGuard' && typeof data.requestId === 'string') {
          queueMicrotask(() => {
            for (const fn of [...msgListeners]) {
              fn({
                source: fakeFrameWindow,
                data: {
                  source: 'dsh-tavern-card',
                  action: 'helperDisplayGuardResult',
                  requestId: data.requestId,
                  runtimeId: data.runtimeId,
                  ok: true,
                },
              } as unknown as MessageEvent)
            }
          })
        }
      },
    }
    vi.stubGlobal('window', {
      addEventListener: (type: string, fn: (e: MessageEvent) => void) => {
        if (type === 'message') msgListeners.push(fn)
      },
      removeEventListener: (type: string, fn: (e: MessageEvent) => void) => {
        if (type === 'message') {
          const idx = msgListeners.indexOf(fn)
          if (idx >= 0) msgListeners.splice(idx, 1)
        }
      },
      setTimeout,
      clearTimeout,
      dispatchEvent: () => true,
    })

    const helperSnapshot = {
      storyId: 'story-1',
      historyRevision: 'rev-h1',
      currentMessageId: 0,
      writable: true,
      scopes: {},
      messages: [{ message_id: 0, name: '灯塔守望者', role: 'assistant' as const, is_hidden: false, message: '<div><p>版本一</p></div>', data: {}, extra: {} }],
    }
    const outputV1 = makeInteractiveGreetingOutput({
      html: '<div><p>版本一</p></div>',
      htmls: ['<div><p>版本一</p></div>'],
      parts: [{ kind: 'html', text: '<div><p>版本一</p></div>' }],
      helper: helperSnapshot,
    })
    const outputV2 = makeInteractiveGreetingOutput({
      html: '<div><p>版本二已刷新</p></div>',
      htmls: ['<div><p>版本二已刷新</p></div>'],
      parts: [{ kind: 'html', text: '<div><p>版本二已刷新</p></div>' }],
      helper: { ...helperSnapshot, messages: [{ ...helperSnapshot.messages[0]!, message: '<div><p>版本二已刷新</p></div>' }] },
    })
    let renderCount = 0
    const remote = {
      getSessionBinding: vi.fn(async () => ok({
        binding: {
          sessionId: 'sess-sb-refresh',
          cardId: 'card-1',
          cardName: '灯塔守望者',
          presetId: null,
          personaId: null,
          lorebookIds: [],
          characterLorebookId: null,
          greetingIndex: 0,
          interactiveCards: true,
          createdAt: new Date(0).toISOString(),
        },
        userName: '旅人',
        conversationStarted: true,
      })),
      openHelperFrame: vi.fn(async () => ok({ token: 'tok-1', runtimeId: 'rt-sb-1' })),
      closeHelperFrame: vi.fn(async () => ok(undefined)),
      getHelperSnapshot: vi.fn(async () => ok(helperSnapshot)),
      renderOutputText: vi.fn(async () => ok(++renderCount === 1 ? outputV1 : outputV2)),
      renderOutputTexts: vi.fn(async () => ok({ items: [{ ok: true as const, value: outputV1 }] })),
      getAvatar: vi.fn(async () => ok({ dataUrl: null })),
    } as unknown as TavernRemote
    const sessions = {
      open: vi.fn(),
      binding: () => ({
        sessionId: 'sess-sb-refresh',
        eventSource: {
          getSnapshot: () => ({
            entries: [{
              type: 'event',
              event: {
                type: 'assistant/message',
                seq: 2,
                data: {
                  turn: 1,
                  message: {
                    id: 'msg-g',
                    role: 'assistant',
                    source: { kind: 'model', provider: TAVERN_GREETING_SOURCE.provider, model: TAVERN_GREETING_SOURCE.model },
                    content: [{ type: 'text', text: '干净正文' }],
                  },
                },
              },
            }],
          }),
        },
      }),
    } as unknown as TavernSessions

    let sidebarView!: ReactTestRenderer
    await act(async () => {
      sidebarView = create(
        <TavernSidebarCardBody sessionId="sess-sb-refresh" remote={remote} sessions={sessions} />,
        { createNodeMock: (el) => (el.type === 'iframe' ? { contentWindow: fakeFrameWindow } : null) },
      )
    })
    mounted.push(sidebarView)
    await flush()
    expect(sidebarView.root.findByType('iframe').props.srcDoc).toContain('版本一')

    // 模拟沙箱 iframe 完成事件运行时握手（helperEventConnect）
    await act(async () => {
      for (const fn of [...msgListeners]) {
        fn({
          source: fakeFrameWindow,
          data: { source: 'dsh-tavern-card', action: 'helperEventConnect', runtimeId: 'rt-sb-1' },
        } as unknown as MessageEvent)
      }
    })
    await flush()

    // 未挂载 SpeechBubble 时，prepareHelperDisplay 经侧边栏守卫握手、重渲染并提交新版卡面
    const lease = await prepareHelperDisplay('sess-sb-refresh', { storyId: 'story-1', historyRevision: 'rev-h1', ids: [0] })
    expect(postedToFrame.some((m) => m.action === 'helperDisplayGuard')).toBe(true)
    await act(async () => { lease.commit() })
    await flush()
    expect(sidebarView.root.findByType('iframe').props.srcDoc).toContain('版本二已刷新')

    // 关闭全局交互卡开关后，侧边栏立即清空 iframe，不保留陈旧沙箱
    await act(async () => setGlobalInteractiveCards(false))
    expect(sidebarView.root.findAllByType('iframe')).toHaveLength(0)
  })

  it('流式非开场白气泡不误注销已登记开场白，且侧边栏自恢复卡面关闭后从 store 回收', async () => {
    const output = makeInteractiveGreetingOutput()
    const remote = {
      getSessionBinding: vi.fn(async () => ok({
        binding: {
          sessionId: 'sess-sb-owner',
          cardId: 'card-1',
          cardName: '灯塔守望者',
          presetId: null,
          personaId: null,
          lorebookIds: [],
          characterLorebookId: null,
          greetingIndex: 0,
          interactiveCards: true,
          createdAt: new Date(0).toISOString(),
        },
        userName: '旅人',
        conversationStarted: true,
      })),
      renderOutputText: vi.fn(async () => ok(output)),
      renderOutputTexts: vi.fn(async () => ok({ items: [{ ok: true as const, value: output }] })),
      getAvatar: vi.fn(async () => ok({ dataUrl: null })),
    } as unknown as TavernRemote
    const sessions = {
      open: vi.fn(),
      binding: () => ({
        sessionId: 'sess-sb-owner',
        eventSource: {
          getSnapshot: () => ({
            entries: [{
              type: 'event',
              event: {
                type: 'assistant/message',
                seq: 2,
                data: {
                  turn: 1,
                  message: {
                    id: 'msg-g',
                    role: 'assistant',
                    source: { kind: 'model', provider: TAVERN_GREETING_SOURCE.provider, model: TAVERN_GREETING_SOURCE.model },
                    content: [{ type: 'text', text: '干净开场正文' }],
                  },
                },
              },
            }],
          }),
        },
      }),
    } as unknown as TavernSessions

    setGreetingDisplayMode('sidebar')
    setSidebarRightController({ openTabIn: vi.fn(), closeIn: vi.fn() })

    // 1) 开场白气泡登记开场白卡面；同时挂一条尚无 messageId 的流式普通回复气泡并随后卸载。
    await render(
      <SpeechBubble
        remote={remote}
        sessionId="sess-sb-owner"
        cardId="card-1"
        name="灯塔守望者"
        rawText="干净开场正文"
        messageId={2}
        interactiveCards={true}
      />,
    )
    await flush()
    expect(getSessionGreetingCard('sess-sb-owner')?.messageId).toBe(2)

    const streamingBubble = await render(
      <SpeechBubble
        remote={remote}
        sessionId="sess-sb-owner"
        cardId="card-1"
        name="灯塔守望者"
        rawText="正在流式输出回复……"
        streaming={true}
        interactiveCards={true}
      />,
    )
    await flush()
    // 非开场白流式气泡挂载与卸载均不得注销已登记的开场白卡面。
    expect(getSessionGreetingCard('sess-sb-owner')?.messageId).toBe(2)
    await act(async () => streamingBubble.unmount())
    expect(getSessionGreetingCard('sess-sb-owner')?.messageId).toBe(2)

    // 2) 仅通过侧边栏自恢复写入的描述符，在关闭侧边栏后应立即回收（不滞留内存）。
    const sidebarOnlyView = await render(
      <TavernSidebarCardBody sessionId="sess-sb-evict" remote={{
        ...remote,
        getSessionBinding: vi.fn(async () => ok({
          binding: {
            sessionId: 'sess-sb-evict',
            cardId: 'card-1',
            cardName: '灯塔守望者',
            presetId: null,
            personaId: null,
            lorebookIds: [],
            characterLorebookId: null,
            greetingIndex: 0,
            interactiveCards: true,
            createdAt: new Date(0).toISOString(),
          },
          userName: '旅人',
          conversationStarted: true,
        })),
      } as unknown as TavernRemote} sessions={sessions} />,
    )
    await flush()
    expect(getSessionGreetingCard('sess-sb-evict')?.source).toBe('sidebar')
    await act(async () => closeGreetingInSidebar('sess-sb-evict'))
    expect(getSessionGreetingCard('sess-sb-evict')).toBeUndefined()
    await act(async () => sidebarOnlyView.unmount())
  })
})

describe('设置页与英雄区开场白净化交互', () => {
  it('设置页即时保存 greetingDisplayMode（失败回退），并在提示词页保存 greetingHtmlMode', async () => {
    let current = makeSettings()
    let failNextDisplayMode = false
    const updateSettings = vi.fn(async ({ patch }: { patch: Record<string, unknown> }) => {
      if (failNextDisplayMode && 'greetingDisplayMode' in patch) {
        failNextDisplayMode = false
        return { ok: false as const, error: { code: 'err', message: '写入失败' } }
      }
      current = {
        ...current,
        ...patch,
        prompts: patch.prompts ? { ...current.prompts, ...(patch.prompts as Record<string, unknown>) } as TavernSettings['prompts'] : current.prompts,
      }
      return ok({ settings: current })
    })
    const remote = {
      getSettings: vi.fn(async () => ok({ settings: current })),
      updateSettings,
    } as unknown as TavernRemote

    const view = await render(<SettingsSection remote={remote} />)
    await flush()

    // 1) 界面页：切换开场白展示方式为 sidebar → 立即持久化并同步 displayPrefs
    const selects = view.root.findAllByType(Select)
    const displaySelect = selects.find((s) => s.props.options.some((o: { value: string }) => o.value === 'sidebar'))!
    await act(async () => displaySelect.props.onChange('sidebar'))
    await flush()
    expect(getGreetingDisplayMode()).toBe('sidebar')
    expect(updateSettings).toHaveBeenCalledWith({ patch: { greetingDisplayMode: 'sidebar' } })

    // 失败时回退
    failNextDisplayMode = true
    await act(async () => displaySelect.props.onChange('inline'))
    await flush()
    expect(getGreetingDisplayMode()).toBe('sidebar')
    expect(textOf(view)).toContain('开场白展示方式保存失败')

    // 2) 切到提示词页：切换 greetingHtmlMode 为 plain-text 并点击保存，同时递增展示设置修订号驱动已开旧会话即时刷新
    const revBefore = getDisplaySettingsRevision()
    const tabs = view.root.findByType(Tabs)
    await act(async () => tabs.props.onChange('prompts'))
    await flush()
    const htmlModeSelect = view.root.findAllByType(Select).find((s) =>
      s.props.options.some((o: { value: string }) => o.value === 'plain-text'),
    )!
    await act(async () => htmlModeSelect.props.onChange('plain-text'))
    const saveBtn = view.root.findAllByType(Btn).find((b) => b.props.children === '保存提示词设置')!
    await act(async () => saveBtn.props.onClick())
    await flush()
    expect(getGreetingHtmlMode()).toBe('plain-text')
    expect(current.prompts.greetingHtmlMode).toBe('plain-text')
    expect(getDisplaySettingsRevision()).toBeGreaterThan(revBefore)
  })

  it('英雄区预览在开启净化时展示实时节省估算，未开启且检测到大型 HTML 时给出温和提示', async () => {
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('document', { body: {}, getElementById: () => ({}) })
    vi.stubGlobal('window', {
      setTimeout,
      clearTimeout,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    })
    const bigHtml = `<style>${'.x{background:red;padding:10px}'.repeat(150)}</style><div><p>你好旅人。</p></div>`
    const remote = {
      getSessionBinding: vi.fn(async () => ok({
        binding: {
          sessionId: 'sess-hero-1',
          cardId: 'card-1',
          cardName: '雾港向导',
          presetId: null,
          personaId: null,
          lorebookIds: [],
          characterLorebookId: null,
          greetingIndex: 0,
          interactiveCards: true,
          createdAt: new Date(0).toISOString(),
        },
        userName: '旅人',
        conversationStarted: false,
      })),
      getCharacterDetail: vi.fn(async () => ok({
        cardId: 'card-1',
        name: '雾港向导',
        revision: 'rev-1',
        description: '向导',
        personality: '',
        scenario: '',
        firstMes: bigHtml,
        alternateGreetings: [],
        mesExample: '',
        systemPrompt: '',
        postHistoryInstructions: '',
        creatorNotes: '',
        creator: '',
        characterVersion: '',
        tags: [],
        spec: 'chara_card_v2',
        hasAvatar: false,
        hasCharacterBook: false,
        characterBookName: null,
        characterBookEntryCount: 0,
        depthPrompt: null,
        extensions: {},
      })),
      getAvatar: vi.fn(async () => ok({ dataUrl: null })),
      renderOutputText: vi.fn(async () => ok({
        html: bigHtml,
        htmls: [bigHtml],
        parts: [{ kind: 'html' as const, text: bigHtml }],
        text: '',
        interactiveCards: true,
        whitelist: [],
        greetings: [bigHtml],
        greetingIndex: 0,
        canSwipeGreeting: true,
      })),
    } as unknown as TavernRemote

    const useSessions = ((selector: (s: { byId: Record<string, { projectionValues?: { agentPreset?: string | null } }> }) => unknown) =>
      selector({ byId: { 'sess-hero-1': { projectionValues: { agentPreset: 'tavern' } } } })) as never

    setGreetingHtmlMode('off')
    const viewOff = await render(
      <TavernHeroCharacter
        remote={remote}
        sessionId="sess-hero-1"
        sessions={{ open: vi.fn() }}
        session={{ blank: true, promptAttempted: false }}
        useSessions={useSessions}
      />,
    )
    await flush()
    expect(textOf(viewOff)).toContain('可在「设置 → 提示词」开启净化')

    await act(async () => setGreetingHtmlMode('plain-text'))
    expect(textOf(viewOff)).toContain('入模净化已开启（仅保留纯文本）')
    // 点击英雄区优化提示按钮可在开始对话前直接预览净化后的入模正文
    const heroInspectBtn = viewOff.root.findByProps({ 'data-tavern-hero-opt-inspect': 'true' })
    await act(async () => heroInspectBtn.props.onClick())
    expect(viewOff.root.findByProps({ 'data-tavern-greeting-prompt-preview': true }).children.join('')).toBe('你好旅人。')
  })
})
