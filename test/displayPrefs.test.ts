/**
 * 客户端显示偏好与主题探测回归：
 * 验证全局 interactiveCards 状态读写、React 订阅更新、入口播种、设置页加载/保存同步，
 * 以及 readHostColorScheme() 的 getComputedStyle 回退边界。
 */
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getGlobalInteractiveCards,
  readHostColorScheme,
  setGlobalInteractiveCards,
  setSpeakerHeader,
  useGlobalInteractiveCards,
} from '../src/client/displayPrefs.js'
import { apply } from '../src/client/index.js'
import { SettingsSection } from '../src/client/panel/settings.js'
import {
  DEFAULT_PROMPT_PREFERENCES,
  EMPTY_SESSION_DEFAULTS,
  type ClientContext,
  type TavernRemote,
  type TavernSettings,
} from '../src/client/types.js'
import { Btn, Tabs, Toggle } from '../src/client/util.js'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: (props: { children?: ReactNode; onClick?: () => void; disabled?: boolean }) =>
    createElement('button', { type: 'button', onClick: props.onClick, disabled: props.disabled }, props.children),
  Menu: () => null,
  Modal: (props: { open?: boolean; children?: ReactNode; footer?: ReactNode }) =>
    props.open ? createElement('div', { role: 'dialog' }, props.children, props.footer) : null,
  Toast: () => null,
  Tooltip: (props: { children?: ReactNode }) => createElement('span', null, props.children),
  IconChevronDownOutlineMedium: () => null,
  IconSearchOutlineMedium: () => null,
  IconXOutlineMedium: () => null,
}))

vi.mock('../src/client/styles.js', () => ({ CARD_VARIABLE_STYLES: '' }))

const mounted: ReactTestRenderer[] = []
const cleanups: Array<() => void> = []

afterEach(async () => {
  for (const view of mounted.splice(0)) {
    await act(async () => view.unmount())
  }
  for (const dispose of cleanups.splice(0).reverse()) dispose()
  setGlobalInteractiveCards(true)
  setSpeakerHeader(false)
  vi.unstubAllGlobals()
})

function makeSettings(interactiveCards: boolean): TavernSettings {
  return {
    locale: 'zh',
    speakerHeader: false,
    cascadeDeleteEmbeddedBook: false,
    interactiveCards,
    triggerLogMax: 50,
    cardNetworkWhitelist: [],
    defaults: { ...EMPTY_SESSION_DEFAULTS },
    prompts: { ...DEFAULT_PROMPT_PREFERENCES },
    sampling: {
      temperature: 1,
      topP: 1,
      maxTokens: 2048,
      presencePenalty: 0,
      frequencyPenalty: 0,
      thinking: 'disabled',
      stop: [],
    },
    worldInfo: {
      scanDepth: 2,
      minActivations: 0,
      maxScanDepth: 0,
      contextPercent: 25,
      tokenBudget: 1024,
      recursiveScan: true,
      maxRecursionSteps: 3,
      caseSensitive: false,
      matchWholeWords: false,
      includeNames: true,
      overflowWarning: true,
      characterStrategy: 0,
      useGroupScoring: false,
    },
    memory: {
      maxEntries: 100,
      maxTokens: 1024,
      retrievalTopK: 5,
      retrievalTokenBudget: 512,
      halfLifeDays: 14,
      dedupSimilarity: 0.85,
      compressBatch: 10,
      queryMessages: 4,
      aliasExpansion: true,
    },
  }
}

describe('globalInteractiveCards store', () => {
  it('默认开启，读写与 useGlobalInteractiveCards 订阅同步，重复写入不触发多余重绘', async () => {
    expect(getGlobalInteractiveCards()).toBe(true)

    let renderCount = 0
    function Probe() {
      renderCount += 1
      const enabled = useGlobalInteractiveCards()
      return createElement('span', { 'data-interactive': String(enabled) }, String(enabled))
    }

    let view!: ReactTestRenderer
    await act(async () => {
      view = create(createElement(Probe))
    })
    mounted.push(view)

    expect(view.root.findByType('span').props['data-interactive']).toBe('true')
    const afterMount = renderCount

    // 幂等写入不触发重新渲染。
    await act(async () => {
      setGlobalInteractiveCards(true)
    })
    expect(renderCount).toBe(afterMount)

    await act(async () => {
      setGlobalInteractiveCards(false)
    })
    expect(getGlobalInteractiveCards()).toBe(false)
    expect(view.root.findByType('span').props['data-interactive']).toBe('false')
    expect(renderCount).toBe(afterMount + 1)

    await act(async () => {
      setGlobalInteractiveCards(true)
    })
    expect(getGlobalInteractiveCards()).toBe(true)
    expect(view.root.findByType('span').props['data-interactive']).toBe('true')
  })

  it('客户端入口 apply 时按远端 settings.interactiveCards 播种全局开关', async () => {
    const effects: Array<() => void> = []
    const makeCtx = (interactiveCards: boolean | undefined) => {
      const remote = {
        getSettings: async () => ({
          ok: true as const,
          value: { settings: { locale: 'zh', speakerHeader: false, interactiveCards } },
        }),
      }
      return {
        remote: { $mount: async () => undefined },
        get: (name: string) => (name === 'remote.tavern' ? remote : undefined),
        slots: { register: () => () => {} },
        locale: { register: () => () => {}, subscribe: () => () => {}, getSnapshot: () => ({ active: 'zh' }) },
        sessions: { list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} } },
        workspaces: {},
        effect: (fn: () => void | (() => void)) => {
          const dispose = fn()
          if (dispose) effects.push(dispose)
        },
      } as unknown as ClientContext
    }
    cleanups.push(() => {
      for (const dispose of effects.splice(0).reverse()) dispose()
    })

    await apply(makeCtx(false))
    expect(getGlobalInteractiveCards()).toBe(false)

    // 缺省字段仍按 true 播种，兼容旧配置结构。
    await apply(makeCtx(undefined))
    expect(getGlobalInteractiveCards()).toBe(true)
  })

  it('设置页加载与保存 interactiveCards 时同步更新全局偏好 store', async () => {
    vi.stubGlobal('window', new EventTarget())
    let current = makeSettings(false)
    const updateSettings = vi.fn(async ({ patch }: { patch: Record<string, unknown> }) => {
      current = { ...current, ...patch } as TavernSettings
      return { ok: true as const, value: { settings: structuredClone(current) } }
    })
    const remote = {
      getSettings: vi.fn(async () => ({ ok: true as const, value: { settings: structuredClone(current) } })),
      updateSettings,
      getDataInfo: vi.fn(async () => ({ ok: true as const, value: { dataHome: '/tmp/tavern' } })),
      listCharacters: vi.fn(async () => ({ ok: true as const, value: { items: [] } })),
      listArchivedCharacters: vi.fn(async () => ({ ok: true as const, value: { items: [] } })),
      listStories: vi.fn(async () => ({ ok: true as const, value: { items: [] } })),
      listSessionImportWorkspaces: vi.fn(async () => ({ ok: true as const, value: { items: [] } })),
      listPresets: vi.fn(async () => ({ ok: true as const, value: { items: [] } })),
      listLorebooks: vi.fn(async () => ({ ok: true as const, value: { items: [] } })),
      listPersonas: vi.fn(async () => ({ ok: true as const, value: { items: [] } })),
    } as unknown as TavernRemote

    let view!: ReactTestRenderer
    await act(async () => {
      view = create(createElement(SettingsSection, { remote }))
    })
    mounted.push(view)
    expect(getGlobalInteractiveCards()).toBe(false)

    // 切到「卡片与数据」子组，打开 interactiveCards 并保存。
    await act(async () => {
      view.root.findByType(Tabs).props.onChange('cards')
    })
    const toggles = view.root.findAllByType(Toggle)
    expect(toggles.length).toBeGreaterThanOrEqual(2)
    await act(async () => {
      toggles[1]!.props.onChange(true)
    })
    const saveBtn = view.root.findAllByType(Btn).find((b) => b.props.primary && b.props.size === 'md')!
    await act(async () => {
      await saveBtn.props.onClick()
    })
    expect(updateSettings).toHaveBeenCalledOnce()
    expect(getGlobalInteractiveCards()).toBe(true)
  })
})

describe('readHostColorScheme', () => {
  it('行内样式与 data-ds-theme-source 均缺失时回退读取 getComputedStyle(documentElement).colorScheme', () => {
    let computedScheme = 'dark'
    const doc = {
      documentElement: {
        style: { colorScheme: '' },
        getAttribute: () => null,
      },
      body: {
        hasAttribute: () => false,
      },
    }
    vi.stubGlobal('document', doc)
    vi.stubGlobal('getComputedStyle', vi.fn(() => ({ colorScheme: computedScheme })))

    expect(readHostColorScheme()).toBe('dark')

    computedScheme = ' light '
    expect(readHostColorScheme()).toBe('light')

    // 未收敛的多值或 normal 仍返回 undefined。
    computedScheme = 'light dark'
    expect(readHostColorScheme()).toBeUndefined()

    computedScheme = 'normal'
    expect(readHostColorScheme()).toBeUndefined()
  })

  it('行内样式或 data-ds-theme-source 存在时优先使用，getComputedStyle 异常时安全返回 undefined', () => {
    const getComputedStyleSpy = vi.fn(() => {
      throw new TypeError('not a real Element')
    })
    vi.stubGlobal('document', {
      documentElement: {
        style: { colorScheme: '' },
        getAttribute: () => null,
      },
      body: {
        hasAttribute: () => false,
      },
    })
    vi.stubGlobal('getComputedStyle', getComputedStyleSpy)

    expect(readHostColorScheme()).toBeUndefined()
    expect(getComputedStyleSpy).toHaveBeenCalledOnce()

    vi.stubGlobal('document', {
      documentElement: {
        style: { colorScheme: 'light' },
        getAttribute: () => 'dark',
      },
      body: {
        hasAttribute: () => false,
      },
    })
    expect(readHostColorScheme()).toBe('light')
  })
})
