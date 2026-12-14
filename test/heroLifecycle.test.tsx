/** 英雄区生命周期回归：模拟宿主 blank 延迟与 remote，验证重复进入、错误重试及会话切换隔离。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { memo, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { TavernHeroCharacter } from '../src/client/hero.js'
import { CharacterPicker } from '../src/client/characterPicker.js'
import { Btn } from '../src/client/util.js'
import type { TavernRemote } from '../src/client/types.js'

const mockPrimitives = vi.hoisted(() => ({
  MarkdownText: undefined as undefined | ((p: { text: string }) => ReactNode) | ReturnType<typeof memo<(p: { text: string }) => ReactNode>>,
}))
const defaultMockDetail = () => ({ name: '灯塔', firstMes: '欢迎', alternateGreetings: ['备用开场'], tags: [] as string[] })
const mockDetail = vi.hoisted(() => ({
  value: { name: '灯塔', firstMes: '欢迎', alternateGreetings: ['备用开场'], tags: [] as string[] },
}))

vi.mock('../src/client/styles.js', () => ({}))
vi.mock('../src/client/actions.js', () => ({ BINDING_CHANGED_EVENT: 'binding-changed' }))
vi.mock('../src/client/chip.js', () => ({ bindingFromDefaults: async (_remote: unknown, sessionId: string, cardId: string) => ({ sessionId, cardId }) }))
vi.mock('../src/client/characterPicker.js', () => ({ CharacterPicker: () => null, rememberCharacter: () => {} }))
vi.mock('../src/client/cache.js', () => ({ invalidateSessionBinding: () => {},
  CHARACTER_CHANGED_EVENT: 'character-changed',
  cachedAvatar: async () => ({ ok: true, value: { dataUrl: null } }),
  cachedCharacterDetail: async () => ({ ok: true, value: mockDetail.value }),
}))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: (p: { children?: ReactNode }) => <button>{p.children}</button>,
  Tooltip: (p: { children?: ReactNode }) => <>{p.children}</>,
  IconChevronLeftOutlineMedium: () => null, IconChevronRightOutlineMedium: () => null,
  IconChevronDownOutlineMedium: () => null, IconUserOutlineMedium: () => null,
  get MarkdownText() { return mockPrimitives.MarkdownText },
}))

let view: ReactTestRenderer | undefined
beforeEach(() => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
  vi.stubGlobal('document', { body: {} })
  vi.stubGlobal('HTMLElement', class {})
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
})
afterEach(async () => {
  if (view) await act(async () => view!.unmount())
  view = undefined
  mockPrimitives.MarkdownText = undefined
  mockDetail.value = defaultMockDetail()
  vi.unstubAllGlobals()
})
const ok = <T,>(value: T) => ({ ok: true as const, value })
function fixture(started = false) {
  let selected = started
  let greetingIndex = 0
  let personaId: string | null = 'persona-a'
  let lorebookIds: string[] = ['book-a']
  let worldInfo: Record<string, unknown> | null = null
  let helperMvu = false
  const clearSessionBinding = vi.fn(async () => ok({ cleared: true }))
  const ensureGreeting = vi.fn(async () => ok({ created: true, conversationStarted: true }))
  const setSessionBinding = vi.fn(async ({ binding }: { binding: { greetingIndex?: number } }) => {
    selected = true
    if (typeof binding.greetingIndex === 'number') greetingIndex = binding.greetingIndex
    return ok({ saved: true })
  })
  const renderOutputText=vi.fn(async({text}:{text:string})=>ok({text,htmls:[] as string[]}))
  const remote = {
    renderOutputText,
    getSessionBinding: async ({ sessionId }: { sessionId: string }) => ok({ binding: selected ? { cardId: 'card', sessionId, greetingIndex, personaId, lorebookIds, worldInfo, helperMvu } : null,
      userName: '旅人', canSwipeGreeting: true, conversationStarted: started }),
    listCharacters: async () => ok({ items: [] }),
    setSessionBinding,
    clearSessionBinding, ensureGreeting,
  } as unknown as TavernRemote
  const sessions = { open: vi.fn(), refresh: vi.fn(async () => {}) }
  const node = (sessionId: string) => <TavernHeroCharacter remote={remote} sessionId={sessionId} sessions={sessions}
    session={{ blank: true }} useSessions={() => 'tavern'} />
  const setGreetingIndex = async (index: number) => {
    greetingIndex = index
    await act(async () => window.dispatchEvent(new CustomEvent('binding-changed', { detail: 'invalid-index' })))
  }
  const updateBindingMeta = async (sessionId: string, next: { personaId?: string | null; lorebookIds?: string[]; worldInfo?: Record<string, unknown> | null; helperMvu?: boolean }) => {
    if ('personaId' in next) personaId = next.personaId ?? null
    if (next.lorebookIds) lorebookIds = next.lorebookIds
    if ('worldInfo' in next) worldInfo = next.worldInfo ?? null
    if (typeof next.helperMvu === 'boolean') helperMvu = next.helperMvu
    await act(async () => window.dispatchEvent(new CustomEvent('binding-changed', { detail: sessionId })))
  }
  return { clearSessionBinding, ensureGreeting, setSessionBinding, setGreetingIndex, updateBindingMeta, sessions, node, renderOutputText }
}
async function mount(node: ReactNode) { await act(async () => { view = create(node) }) }
async function pick() {
  const chip = view!.root.findByProps({ 'data-tavern-hero-seat': '' }).findByType('button')
  await act(async () => chip.props.onClick())
  await act(async () => view!.root.findByType(CharacterPicker).props.onPick('card'))
}
function start() { return view!.root.findByType(Btn).props.onClick() }

it('开场白预览采用只读展示正文，互动 HTML 显示独立块级提示且不在选择页面执行',async()=>{
  const f=fixture()
  f.renderOutputText.mockResolvedValue(ok({text:'处理后的可见开场白',htmls:['<script>throw Error("不能提前运行")</script>']}))
  await mount(f.node('preview'));await pick()
  const quote = view!.root.findByProps({ className: 'dsh-tavern-hero-quote' })
  const hint = view!.root.findByProps({ className: 'dsh-tavern-hero-interactiveHint' })
  expect(quote.children.join('')).toBe('处理后的可见开场白')
  expect(hint.children.join('')).toMatch(/互动卡面|interactive card/)
  expect(JSON.stringify(view!.toJSON())).not.toContain('不能提前运行')
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  expect(f.renderOutputText).toHaveBeenCalledWith({sessionId:'preview',text:'欢迎'})
  expect(f.ensureGreeting).not.toHaveBeenCalled()
})

it('开场白在服务端净化超限时显示本地提示，不显示原文或启动对话', async () => {
  const f = fixture()
  f.renderOutputText.mockRejectedValueOnce(new Error('展示机读标签重组次数过多'))
  await mount(f.node('preview-meta-limit')); await pick()
  const quote = view!.root.findByProps({ className: 'dsh-tavern-hero-quote' })
  expect(quote.findByProps({ role: 'alert' }).children.join('')).toMatch(/隐藏标签过于复杂|nested tags/)
  expect(JSON.stringify(view!.toJSON())).not.toMatch(/欢迎|展示机读标签重组次数过多/)
  expect(f.ensureGreeting).not.toHaveBeenCalled()
})

it('开场白预览展开纯 <details> 并归一化安全 HTML，不误报互动卡面提示', async () => {
  const f = fixture()
  f.renderOutputText.mockResolvedValue(ok({
    text: '<font color="gold">欢迎来到星港</font><br><ruby>星辰<rt>ほし</rt></ruby>',
    htmls: ['<details><summary>状态栏</summary>生命值：100</details>'],
    parts: [
      { kind: 'markdown', text: '<font color="gold">欢迎来到星港</font><br><ruby>星辰<rt>ほし</rt></ruby>' },
      { kind: 'html', text: '<details><summary>状态栏</summary>生命值：100</details>' },
    ],
  }))
  await mount(f.node('plain-preview')); await pick()
  const rendered = JSON.stringify(view!.toJSON())
  expect(rendered).toContain('欢迎来到星港')
  expect(rendered).toContain('星辰(ほし)')
  expect(rendered).toContain('状态栏')
  expect(rendered).toContain('生命值：100')
  expect(rendered).not.toContain('<font')
  expect(rendered).not.toContain('<br>')
  expect(rendered).not.toMatch(/互动卡面|interactive card/)
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
})

it('开场白预览在会话未显式覆写时尊重全局关闭交互卡', async () => {
  const f = fixture()
  f.renderOutputText.mockResolvedValueOnce(ok({
    text: '<font color="gold">原样保留</font>',
    htmls: [],
    interactiveCards: false,
    parts: [
      { kind: 'markdown', text: '<font color="gold">原样保留</font>' },
    ],
  }))
  await mount(f.node('global-off')); await pick()
  const globalOff = JSON.stringify(view!.toJSON())
  expect(globalOff).toContain('<font color=\\"gold\\">原样保留</font>')
  expect(globalOff).not.toMatch(/互动卡面|interactive card/)
})

it('开场白预览中带折叠标题的 HTML 片段仍提示互动卡面，不按纯 details 展开', async () => {
  const f = fixture()
  f.renderOutputText.mockResolvedValueOnce(ok({
    text: '正文',
    htmls: ['<details><summary>折叠块</summary>内容</details>'],
    interactiveCards: true,
    parts: [
      { kind: 'markdown', text: '正文' },
      { kind: 'html', text: '<details><summary>折叠块</summary>内容</details>', title: '卡片标题' },
    ],
  }))
  await mount(f.node('titled-html')); await pick()
  const titled = JSON.stringify(view!.toJSON())
  expect(titled).toContain('正文')
  expect(titled).not.toContain('折叠块')
  expect(titled).toMatch(/互动卡面|interactive card/)
})

it('宿主 blank 滞后但日志已开始时不显示预览、不清绑定，并刷新列表', async () => {
  const f = fixture(true)
  await mount(f.node('existing'))
  expect(view!.toJSON()).toBeNull()
  expect(f.clearSessionBinding).not.toHaveBeenCalled()
  expect(f.sessions.refresh).toHaveBeenCalledOnce()
})

it.each([true, false])('创建结果 %s，只要日志已开始就收起预览并同步宿主', async (created) => {
  const f = fixture()
  f.ensureGreeting.mockResolvedValue(ok({ created, conversationStarted: true }))
  await mount(f.node('first'))
  await pick()
  await act(async () => start())
  expect(view!.toJSON()).toBeNull()
  expect(f.sessions.refresh).toHaveBeenCalledOnce()
  expect(f.clearSessionBinding).not.toHaveBeenCalled()
})

it('写入失败保留预览并可重试', async () => {
  const f = fixture()
  f.ensureGreeting.mockRejectedValueOnce(new Error('模拟写入失败'))
  await mount(f.node('retry'))
  await pick()
  await act(async () => start())
  expect(view!.root.findByProps({ className: 'dsh-tavern-hero-error' }).children).toContain('模拟写入失败')
  expect(view!.root.findByType(Btn).props.disabled).toBe(false)
  await act(async () => start())
  expect(view!.toJSON()).toBeNull()
})

it('开始请求尚未返回时切换会话，旧请求完成不能隐藏新会话或锁住选择器', async () => {
  const f = fixture()
  let finish!: (value: { ok: true; value: { created: boolean; conversationStarted: boolean } }) => void
  f.ensureGreeting.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  await mount(f.node('old'))
  await pick()
  await act(async () => start())
  await act(async () => view!.update(f.node('new')))
  await act(async () => finish(ok({ created: true, conversationStarted: true })))
  expect(view!.root.findByProps({ 'data-tavern-hero-seat': '' }).findByType('button').props.disabled).toBeFalsy()
  expect(view!.toJSON()).not.toBeNull()
})

it('角色编辑删掉开场白后，旧越界下标按第一条显示并从正确位置翻页', async () => {
  const f = fixture()
  await mount(f.node('invalid-index'))
  await pick()
  await f.setGreetingIndex(7)
  expect(view!.root.findByProps({ className: 'dsh-tavern-hero-swipeIdx' }).children.join('')).toBe('1/2')
  const next = view!.root.findAllByProps({ className: 'dsh-tavern-hero-swipeBtn' })[1]!
  await act(async () => next.props.onClick())
  expect(f.setSessionBinding).toHaveBeenLastCalledWith({ binding: expect.objectContaining({ greetingIndex: 1 }) })
})

it.each([
  ['函数组件', (p: { text: string }) => <p data-hero-md={p.text}>{p.text}</p>],
  ['React.memo 包装组件', memo((p: { text: string }) => <p data-hero-md={p.text}>{p.text}</p>)],
])('提供 MarkdownText（%s）时，开场白预览渲染 is-rich 富文本与原生折叠且不挂载 iframe', async (_label, MarkdownMock) => {
  mockPrimitives.MarkdownText = MarkdownMock
  const f = fixture()
  f.renderOutputText.mockResolvedValue(ok({
    text: '```json\n{"hp":10}\n```',
    htmls: [],
    interactiveCards: true,
    parts: [
      { kind: 'markdown', text: '```json\n{"hp":10}\n```' },
      { kind: 'html', text: '<details><summary>____------妖精契约------____</summary>\n>契约者: 希尔薇\n</details>' },
      { kind: 'html', text: '<details>\n<summary>出生地选择\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>' },
    ],
  }))
  await mount(f.node(`rich-${_label}`)); await pick()
  expect(view!.root.findByProps({ className: 'dsh-tavern-hero-quote is-rich' })).toBeDefined()
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  const folds = view!.root.findAllByProps({ className: 'dsh-tavern-fold' })
  expect(folds).toHaveLength(2)
  expect(folds[0]!.findByType('summary').findByProps({ className: 'dsh-tavern-foldSummaryText' }).children).toEqual(['____------妖精契约------____'])
  expect(folds[0]!.findByProps({ 'data-hero-md': '>契约者: 希尔薇' })).toBeDefined()
  expect(folds[1]!.findByType('summary').findByProps({ className: 'dsh-tavern-foldSummaryText' }).children).toEqual(['出生地选择'])
  expect(folds[1]!.findByProps({ 'data-hero-md': '### 中央大陆\n1. 鲁迪乌斯' })).toBeDefined()
})

it('关闭交互卡时对 parts 中的 HTML 片段做围栏降级而非丢弃', async () => {
  const f = fixture()
  f.renderOutputText.mockResolvedValue(ok({
    text: '开场正文',
    htmls: [],
    interactiveCards: false,
    parts: [
      { kind: 'markdown', text: '开场正文' },
      { kind: 'html', text: '<details><summary>角色设定</summary>详细内容</details>' },
    ],
  }))
  await mount(f.node('disable-parts')); await pick()
  const quoteText = view!.root.findByProps({ className: 'dsh-tavern-hero-quote' }).children.join('')
  expect(quoteText).toContain('开场正文')
  expect(quoteText).toContain('```html\n<details><summary>角色设定</summary>详细内容</details>\n```')
  expect(view!.root.findAllByProps({ className: 'dsh-tavern-hero-interactiveHint' })).toHaveLength(0)
})

it('开场白预览在 pendingHtml 为 true 时展示未闭合卡面状态提示', async () => {
  const f = fixture()
  f.renderOutputText.mockResolvedValue(ok({
    text: '前文提示',
    htmls: [],
    pendingHtml: true,
    interactiveCards: true,
    parts: [{ kind: 'markdown', text: '前文提示' }],
  }))
  await mount(f.node('pending-html')); await pick()
  const statuses = view!.root.findAllByProps({ role: 'status' }).map((node) => node.children.join(''))
  expect(statuses.join('\n')).toMatch(/未闭合|incomplete|continued|续写/i)
})

it('切换人设或世界书绑定后，开场白预览重新请求 renderOutputText', async () => {
  const f = fixture()
  await mount(f.node('binding-deps')); await pick()
  expect(f.renderOutputText).toHaveBeenCalledTimes(1)
  await f.updateBindingMeta('binding-deps', { personaId: 'persona-b' })
  expect(f.renderOutputText).toHaveBeenCalledTimes(2)
  await f.updateBindingMeta('binding-deps', { lorebookIds: ['book-a', 'book-b'] })
  expect(f.renderOutputText).toHaveBeenCalledTimes(3)
  await f.updateBindingMeta('binding-deps', { worldInfo: { budget: 1024 } })
  expect(f.renderOutputText).toHaveBeenCalledTimes(4)
  await f.updateBindingMeta('binding-deps', { helperMvu: true })
  expect(f.renderOutputText).toHaveBeenCalledTimes(5)
})

it('开场白预览经 expandMacros 展开注释与随机/选择宏：纯注释识别为空，<details> 内注释不误报互动卡面', async () => {
  mockDetail.value = { name: '灯塔', firstMes: '{{// 占位注释}}', alternateGreetings: [], tags: [] }
  const emptyFixture = fixture()
  await mount(emptyFixture.node('comment-only')); await pick()
  expect(emptyFixture.renderOutputText).not.toHaveBeenCalled()
  expect(view!.root.findAllByProps({ className: 'dsh-tavern-hero-previewText' })).toHaveLength(1)

  await act(async () => view!.unmount()); view = undefined
  mockPrimitives.MarkdownText = (p: { text: string }) => <p data-hero-md={p.text}>{p.text}</p>
  mockDetail.value = {
    name: '灯塔',
    firstMes: '<details>\n{{// 作者说明}}\n<summary>{{char}}的邀请</summary>\n你好，{{user}}（{{pick::清晨::黄昏}}）{{trim}}\n</details>',
    alternateGreetings: [],
    tags: [],
  }
  const f = fixture()
  f.renderOutputText.mockImplementation(async ({ text }) => ok({
    text: '',
    htmls: [text],
    interactiveCards: true,
    parts: [{ kind: 'html', text }],
  }))
  await mount(f.node('macro-details')); await pick()
  const sentText = f.renderOutputText.mock.calls[0]?.[0]?.text as string
  expect(sentText).not.toContain('{{//')
  expect(sentText).not.toContain('{{pick')
  expect(sentText).not.toContain('{{trim')
  expect(sentText).toContain('灯塔的邀请')
  expect(sentText).toContain('你好，旅人（')
  expect(view!.root.findAllByProps({ className: 'dsh-tavern-fold' })).toHaveLength(1)
  expect(view!.root.findAllByProps({ className: 'dsh-tavern-hero-interactiveHint' })).toHaveLength(0)
})

it('关闭交互卡且服务端仅返回旧格式 htmls（无 parts）时仍围栏化展示而不静默丢弃', async () => {
  const f = fixture()
  f.renderOutputText.mockResolvedValue(ok({
    text: '开场正文',
    htmls: ['<details><summary>旧卡</summary>内容</details>'],
    interactiveCards: false,
  }))
  await mount(f.node('legacy-htmls-off')); await pick()
  const quoteText = view!.root.findByProps({ className: 'dsh-tavern-hero-quote' }).children.join('')
  expect(quoteText).toContain('开场正文')
  expect(quoteText).toContain('```html\n<details><summary>旧卡</summary>内容</details>\n```')
  expect(view!.root.findAllByProps({ className: 'dsh-tavern-hero-interactiveHint' })).toHaveLength(0)
})
