/** 设置分区恢复回归：模拟草稿快照与远端设置，验证首次读取不覆盖恢复内容、空快照可正常初始化。 */
import type { ReactNode } from 'react'
import { act, create } from 'react-test-renderer'
import type { ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsSection } from '../src/client/panel/settings.js'
import { getTavernLocale, setTavernLocale } from '../src/client/i18n.js'
import { getSpeakerHeader, setSpeakerHeader } from '../src/client/displayPrefs.js'
import { Btn, ConfirmDialog, NumInput, Select, SettingsRow, Tabs, Toggle } from '../src/client/util.js'
import { TavernConfigSchema, type TavernConfigRaw } from '../src/node/config.js'
import type { TavernRemote } from '../src/client/types.js'

const snapshot = vi.hoisted(() => ({ initial: {} as Record<string, unknown>, observed: {} as Record<string, unknown> }))

/** 此处只提供已恢复的快照；被测设置页仍运行真实 React 状态、加载与保存逻辑。 */
vi.mock('../src/client/draftPersistence.js', async (importOriginal) => {
  const React = await import('react')
  const actual = await importOriginal<typeof import('../src/client/draftPersistence.js')>()
  return {
    ...actual,
    useDraftState: <T,>(key: string, initial: T | (() => T)) => {
      const pair = React.useState<T>(() => Object.hasOwn(snapshot.initial, key)
        ? snapshot.initial[key] as T : typeof initial === 'function' ? (initial as () => T)() : initial)
      snapshot.observed[key] = pair[0]
      return pair
    },
    useDraftRestored: (key: string) => React.useRef(Object.hasOwn(snapshot.initial, key)).current,
  }
})

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: (props: { children?: ReactNode }) => <button>{props.children}</button>,
  Modal: (props: { open: boolean; children?: ReactNode }) => props.open ? <div>{props.children}</div> : null,
  Tooltip: (props: { children?: ReactNode }) => <>{props.children}</>,
  Toast: () => null,
  Menu: (props: { anchor?: ReactNode }) => <>{props.anchor}</>,
  IconChevronDownOutlineMedium: () => null, IconSearchOutlineMedium: () => null, IconUserOutlineMedium: () => null,
}))

const mounted: ReactTestRenderer[] = []
const ok = <T,>(value: T) => ({ ok: true as const, value })
function settings(temperature: number): TavernConfigRaw {
  const value = (TavernConfigSchema as (input: unknown) => TavernConfigRaw)({})
  return { ...value, sampling: { ...value.sampling, temperature } }
}
function remote(getSettings: () => Promise<ReturnType<typeof ok<{ settings: TavernConfigRaw }>>>) {
  return {
    getSettings,
    getDataInfo: async () => ok({ dataHome: 'test-data' }),
    listPresets: async () => ok({ items: [] }), listLorebooks: async () => ok({ items: [] }), listPersonas: async () => ok({ items: [] }),
    updateSettings: vi.fn(async () => ok({ settings: settings(0.9) })),
  } as unknown as TavernRemote
}
async function render(api: TavernRemote) {
  let view!: ReactTestRenderer
  await act(async () => { view = create(<SettingsSection remote={api} />) })
  mounted.push(view)
  return view
}
beforeEach(() => { snapshot.initial = {}; snapshot.observed = {}; setTavernLocale('zh'); setSpeakerHeader(false) })
afterEach(async () => { for (const view of mounted.splice(0)) await act(async () => view.unmount()); setSpeakerHeader(false) })

describe('设置草稿恢复', () => {
  it('设置读取恢复后同步头像开关与消息显示，旧草稿不覆盖已保存的即时设置，保存失败回退', async () => {
    const saved = { ...settings(0.4), speakerHeader: true }
    const staleDraft = { ...settings(0.9), speakerHeader: false }
    snapshot.initial = { 'settings:sub': 'interface', 'settings:draft': staleDraft, 'settings:baseline': settings(0.4) }
    const api = remote(async () => ok({ settings: saved }))
    const view = await render(api)
    expect(getSpeakerHeader()).toBe(true)
    expect(view.root.findByType(Toggle).props.checked).toBe(true)
    expect((snapshot.observed['settings:draft'] as TavernConfigRaw).sampling.temperature).toBe(0.9)
    expect((snapshot.observed['settings:baseline'] as TavernConfigRaw).speakerHeader).toBe(true)
    vi.mocked(api.updateSettings).mockResolvedValueOnce({ ok: false, error: { code: 'TEST', message: '连接中断' } })
    await act(async () => view.root.findByType(Toggle).props.onChange(false))
    expect(api.updateSettings).toHaveBeenCalledWith({ patch: { speakerHeader: false } })
    expect(getSpeakerHeader()).toBe(true)
    expect(view.root.findByType(Toggle).props.checked).toBe(true)
    expect(view.root.findByProps({ role: 'alert' }).children.join('')).toContain('连接中断')
    vi.mocked(api.updateSettings).mockResolvedValueOnce(ok({ settings: { ...saved, speakerHeader: false } }))
    await act(async () => view.root.findByType(Toggle).props.onChange(false))
    expect(getSpeakerHeader()).toBe(false)
    expect(view.root.findByType(Toggle).props.checked).toBe(false)
    expect((snapshot.observed['settings:baseline'] as TavernConfigRaw).speakerHeader).toBe(false)
    expect((snapshot.observed['settings:draft'] as TavernConfigRaw).sampling.temperature).toBe(0.9)
  })
  it('角色提示词偏好只保存 prompts 分区，失败保留草稿，成功同步真实回显', async () => {
    const initial = settings(0.4)
    snapshot.initial = { 'settings:sub': 'prompts' }
    const api = remote(async () => ok({ settings: initial }))
    const view = await render(api)
    expect(view.root.findAllByType(Toggle).map(toggle => toggle.props.checked)).toEqual([true, true, false, true, true])
    await act(async () => view.root.findAllByType(Toggle)[0]!.props.onChange(false))
    await act(async () => view.root.findAllByType(Toggle)[1]!.props.onChange(false))
    expect(api.updateSettings).not.toHaveBeenCalled()
    const expected = { preferCharacterPrompt: false, preferCharacterInstructions: false, cacheFirstLayout: false,
      hideHarnessIdentity: true, dropWorkspaceInstructions: true, greetingHtmlMode: 'off' as const }
    expect((snapshot.observed['settings:baseline'] as TavernConfigRaw).prompts).toEqual(initial.prompts)
    vi.mocked(api.updateSettings).mockResolvedValueOnce({ ok: false, error: { code: 'TEST', message: '保存失败' } })
    const save = () => view.root.findAllByType(Btn).find(button => button.props.primary)!.props.onClick()
    await act(async () => save())
    expect(view.root.findAllByType(Toggle).map(toggle => toggle.props.checked)).toEqual([false, false, false, true, true])
    expect((snapshot.observed['settings:baseline'] as TavernConfigRaw).prompts).toEqual(initial.prompts)
    expect(view.root.findByProps({ role: 'alert' }).children.join('')).toContain('保存失败')

    const saved = { ...initial, prompts: expected }
    vi.mocked(api.updateSettings).mockResolvedValueOnce(ok({ settings: saved }))
    await act(async () => save())
    expect(api.updateSettings).toHaveBeenLastCalledWith({ patch: { prompts: { preferCharacterPrompt: false, preferCharacterInstructions: false } } })
    expect(snapshot.observed['settings:draft']).toEqual(saved)
    expect(snapshot.observed['settings:baseline']).toEqual(saved)
  })

  it('旧版草稿缺少 prompts 时显示默认开启，编辑一项仍保留另一项默认值', async () => {
    const { prompts: _prompts, ...legacy } = settings(0.4)
    snapshot.initial = { 'settings:sub': 'prompts', 'settings:baseline': legacy, 'settings:draft': legacy }
    const api = remote(async () => ok({ settings: settings(0.4) }))
    const view = await render(api)
    expect(view.root.findAllByType(Toggle).map(toggle => toggle.props.checked)).toEqual([true, true, false, true, true])
    await act(async () => view.root.findAllByType(Toggle)[0]!.props.onChange(false))
    await act(async () => view.root.findAllByType(Btn).find(button => button.props.primary)!.props.onClick())
    expect(api.updateSettings).toHaveBeenCalledWith({ patch: { prompts: { preferCharacterPrompt: false } } })
  })

  it.each([false, true])('分区保存同步其它未编辑字段，并保留实际编辑的草稿：%s', async (hasOtherDraft) => {
    const old = settings(0.4), edited = settings(0.9), saved = settings(0.9)
    saved.triggerLogRetention = old.triggerLogRetention + 10
    saved.memory.maxEntries = old.memory.maxEntries + 20
    if (hasOtherDraft) edited.memory.maxEntries = old.memory.maxEntries + 5
    snapshot.initial = { 'settings:sub': 'sampling', 'settings:baseline': old, 'settings:draft': edited }
    const api = remote(async () => ok({ settings: old }))
    vi.mocked(api.updateSettings).mockResolvedValue(ok({ settings: saved }))
    const view = await render(api)
    await act(async () => view.root.findAllByType(Btn).find(button => button.props.primary)!.props.onClick())
    const draft = snapshot.observed['settings:draft'] as TavernConfigRaw
    expect(draft.triggerLogRetention).toBe(saved.triggerLogRetention)
    expect(draft.memory.maxEntries).toBe(hasOtherDraft ? edited.memory.maxEntries : saved.memory.maxEntries)
    expect(snapshot.observed['settings:baseline']).toEqual(saved)
    if (!hasOtherDraft) expect(draft).toEqual(saved)
  })

  it.each(['transport', 'envelope'])('语言保存失败恢复原来的语言、选择和基线：%s', async (failure) => {
    const initial = { ...settings(0.4), locale: 'zh' as const }
    snapshot.initial = { 'settings:sub': 'interface' }
    const api = remote(async () => ok({ settings: initial }))
    if (failure === 'transport') vi.mocked(api.updateSettings).mockRejectedValue(new Error('连接中断'))
    else vi.mocked(api.updateSettings).mockResolvedValue({ ok: false, error: { code: 'TEST', message: '连接中断' } })
    const view = await render(api)
    const localeSelect = view.root.findAllByType(Select)[0]!
    await act(async () => localeSelect.props.onChange('en'))
    expect(getTavernLocale()).toBe('zh')
    expect((snapshot.observed['settings:draft'] as TavernConfigRaw).locale).toBe('zh')
    expect(snapshot.observed['settings:baseline']).toEqual(initial)
    expect(view.root.findByProps({ role: 'alert' }).children.join('')).toContain('连接中断')
    expect(view.root.findByType('fieldset').props.disabled).toBe(false)
  })

  it('首次远端读取保留恢复的字段与基线，保存提交恢复内容而非服务器旧值', async () => {
    const old = settings(0.4)
    const edited = settings(0.9)
    snapshot.initial = { 'settings:sub': 'sampling', 'settings:draft': edited, 'settings:baseline': old }
    const pending = Promise.withResolvers<ReturnType<typeof ok<{ settings: TavernConfigRaw }>>>()
    const api = remote(() => pending.promise)
    const view = await render(api)
    await act(async () => pending.resolve(ok({ settings: settings(0.6) })))
    expect(view.root.findAllByType(NumInput)[0]!.props.value).toBe(0.9)
    expect(snapshot.observed['settings:baseline']).toEqual(old)
    expect(snapshot.observed['settings:draft']).toEqual(edited)
    const save = view.root.findAllByType(Btn).find((button) => button.props.primary)!
    await act(async () => save.props.onClick())
    expect(api.updateSettings).toHaveBeenCalledWith({ patch: { sampling: { temperature: edited.sampling.temperature } } })
    expect(snapshot.observed['settings:baseline']).toEqual(settings(0.9))
  })

  it('没有恢复正文时从远端初始化，恢复的子页位置继续有效', async () => {
    snapshot.initial = { 'settings:sub': 'sampling' }
    const view = await render(remote(async () => ok({ settings: settings(0.7) })))
    expect(view.root.findAllByType(NumInput)[0]!.props.value).toBe(0.7)
    expect(snapshot.observed['settings:draft']).toEqual(settings(0.7))
    expect(snapshot.observed['settings:baseline']).toEqual(settings(0.7))
  })

  it('设置草稿未保存时切换子组直接生效且不弹放弃确认，草稿保留；点当前子组不触发任何操作', async () => {
    const old = settings(0.4), edited = settings(0.9)
    snapshot.initial = { 'settings:sub': 'sampling', 'settings:baseline': old, 'settings:draft': edited }
    const view = await render(remote(async () => ok({ settings: old })))
    const openDialogs = () => view.root.findAllByType(ConfirmDialog).filter((dialog) => dialog.props.open)
    await act(async () => view.root.findByType(Tabs).props.onChange('sampling'))
    expect(openDialogs()).toHaveLength(0)
    expect(snapshot.observed['settings:sub']).toBe('sampling')
    await act(async () => view.root.findByType(Tabs).props.onChange('memory'))
    expect(openDialogs()).toHaveLength(0)
    expect(snapshot.observed['settings:sub']).toBe('memory')
    expect(snapshot.observed['settings:draft']).toEqual(edited)
    expect(view.root.findByProps({ role: 'tabpanel' }).props['aria-labelledby']).toMatch(/-memory$/)
  })

  it('加载中保存的 null 快照不会锁死页面，仍可接收首次远端数据', async () => {
    snapshot.initial = { 'settings:sub': 'sampling', 'settings:draft': null, 'settings:baseline': null }
    const view = await render(remote(async () => ok({ settings: settings(0.8) })))
    expect(view.root.findAllByType(NumInput)[0]!.props.value).toBe(0.8)
    expect(snapshot.observed['settings:draft']).toEqual(settings(0.8))
    expect(snapshot.observed['settings:baseline']).toEqual(settings(0.8))
  })
  it('停止序列逐键输入保留换行与空格，超过 16 个时提示并禁止保存', async () => {
    snapshot.initial = { 'settings:sub': 'sampling' }
    const api = remote(async () => ok({ settings: settings(0.7) }))
    const view = await render(api)
    const area = () => view.root.findByType('textarea')
    const stop = () => (snapshot.observed['settings:draft'] as TavernConfigRaw).sampling.stop
    // 逐键输入：回车与行尾空格必须留在编辑框里，否则第二个序列和带空格的序列无法输入。
    let typed = ''
    for (const char of 'User:\nNarrator: x') {
      typed += char
      await act(async () => area().props.onChange({ target: { value: typed } }))
      expect(area().props.value).toBe(typed)
    }
    expect(stop()).toEqual(['User:', 'Narrator: x'])
    const save = () => view.root.findAllByType(Btn).find(button => button.props.primary)!
    expect(save().props.disabled).toBe(false)
    const tooMany = Array.from({ length: 17 }, (_, index) => `S${index}`).join('\n')
    await act(async () => area().props.onChange({ target: { value: tooMany } }))
    expect(save().props.disabled).toBe(true)
    expect(view.root.findByProps({ role: 'alert' }).children.join('')).toContain('16')
  })

  it('设置子导航使用紧凑二级尺寸，采样数值项按双列网格分组而思考与停止序列保持独立行', async () => {
    snapshot.initial = { 'settings:sub': 'sampling' }
    const view = await render(remote(async () => ok({ settings: settings(0.7) })))
    expect(view.root.findByType(Tabs).props.size).toBe('sm')
    expect(view.root.findByProps({ role: 'tablist' }).props.className).toContain('is-sub')
    const grid = view.root.findByProps({ className: 'dsh-tavern-rowGrid' })
    expect(grid.findAllByType(SettingsRow).map((row) => row.props.title)).toEqual([
      'temperature', 'topP', 'maxTokens', 'presencePenalty', 'frequencyPenalty',
    ])
    expect(grid.findAllByType(NumInput)).toHaveLength(5)
    expect(grid.findAllByType(Select)).toHaveLength(0)
  })

  it.each(['zh', 'en'] as const)('配置受命令行 --patch / home overlay 写保护时给出本地化操作指引并保持回滚语义：%s', async (locale) => {
    setTavernLocale(locale)
    const initial = { ...settings(0.4), locale }
    snapshot.initial = { 'settings:sub': 'interface' }
    const api = remote(async () => ok({ settings: initial }))
    const rawOverlayError = 'Configuration for "dsh-tavern" is overridden by a home patch or command-line overlay'
    vi.mocked(api.updateSettings).mockResolvedValueOnce({ ok: false, error: { code: 'READ_ONLY', message: rawOverlayError } })
    const view = await render(api)
    const localeSelect = view.root.findAllByType(Select)[0]!
    await act(async () => localeSelect.props.onChange(locale === 'zh' ? 'en' : 'zh'))
    expect(getTavernLocale()).toBe(locale)
    const alertText = view.root.findByProps({ role: 'alert' }).children.join('')
    expect(alertText).toContain('--patch')
    expect(alertText).toContain(rawOverlayError)
    if (locale === 'zh') expect(alertText).toContain('只读保护')
    else expect(alertText).toContain('write-protected')
  })

  it('恢复的草稿已与服务器最新设置一致时自动对齐基线并清理陈旧草稿', async () => {
    const base = settings(0.4)
    const savedOnServer: TavernConfigRaw = {
      ...base,
      prompts: { ...base.prompts, greetingHtmlMode: 'plain-text' },
    }
    snapshot.initial = { 'settings:sub': 'prompts', 'settings:baseline': base, 'settings:draft': savedOnServer }
    const api = remote(async () => ok({ settings: savedOnServer }))
    await render(api)
    expect(snapshot.observed['settings:baseline']).toEqual(savedOnServer)
    expect(snapshot.observed['settings:draft']).toEqual(savedOnServer)
  })
})
