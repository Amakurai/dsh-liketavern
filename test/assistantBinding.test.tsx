/**
 * assistant 楼层跟随绑定变更：绑定/解绑广播后已渲染的楼层切换排版，
 * 重拉与暂时失败沿用上次绑定，失败可就地重试且不能把旧会话身份带到新会话。
 */
import type { ComponentProps, ReactNode } from 'react'
import { useEffect } from 'react'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, create } from 'react-test-renderer'
import type { ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BINDING_CHANGED_EVENT } from '../src/client/actions.js'
import { TavernAssistantNode } from '../src/client/assistant.js'
import { CHARACTER_CHANGED_EVENT, invalidateCharacter, invalidateSessionBinding } from '../src/client/cache.js'
import { defaultBinding } from '../src/client/chip.js'
import { setGlobalInteractiveCards } from '../src/client/displayPrefs.js'
import { setTavernLocale } from '../src/client/i18n.js'
import type { CharacterDetail, SessionBinding, TavernRemote } from '../src/client/types.js'

const bubble = vi.hoisted(() => ({ mounts: 0, props: undefined as Record<string, unknown> | undefined }))
vi.mock('../src/client/speech.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/speech.js')>()
  return {
    ...actual,
    SpeechBubble: (props: { cardId: string; characterRevision?:string; bindingRevision?:string; interactiveCards?: boolean; fileMentions?: unknown; media?: ReactNode }) => {
      bubble.props = props
      useEffect(() => { bubble.mounts += 1 }, [])
      return <div data-bubble={props.cardId} data-cards={props.interactiveCards === true ? 'on' : 'off'}>{props.media}</div>
    },
  }
})
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: (props: ComponentProps<'button'>) => <button {...props} />,
  Modal: () => null, Tooltip: (props: { children?: ReactNode }) => <>{props.children}</>, Toast: () => null,
  Menu: (props: { anchor?: ReactNode }) => <>{props.anchor}</>,
  MarkdownText: (props: { text: string; textInteractionSource?: boolean }) => <p data-native data-tis={props.textInteractionSource ? 'true' : 'false'}>{props.text}</p>,
  JsonBlock: () => null,
  IconChevronDownOutlineMedium: () => null, IconSearchOutlineMedium: () => null, IconUserOutlineMedium: () => null,
  IconBranchOutlineMedium: () => null, IconChevronLeftOutlineMedium: () => null, IconChevronRightOutlineMedium: () => null,
  IconLoadingOutlineMedium: () => null, IconRefreshOutlineMedium: () => null,
}))

const ok = <T,>(value: T) => ({ ok: true as const, value })
const mounted: ReactTestRenderer[] = []
const detail: CharacterDetail = { cardId: 'card-a', name: '灯塔守望者', hasAvatar: false, hasCharacterBook: false, characterBookName: null, characterBookEntryCount: 0,
  description: '', personality: '', scenario: '', firstMes: '', alternateGreetings: [], mesExample: '', systemPrompt: '', postHistoryInstructions: '',
  creatorNotes: '', creator: '', characterVersion: '', tags: [], spec: 'chara_card_v2', depthPrompt: null, extensions: {} }
const node = { location: { kind: 'turn', turn: { status: 'closed', turn: 1 } }, data: { status: 'complete', blocks: [{ kind: 'text', text: '你好。' }], finalNode: { seq: 3 } } }

beforeEach(() => { setTavernLocale('zh'); bubble.mounts = 0; bubble.props = undefined; vi.stubGlobal('window', new EventTarget()) })
afterEach(async () => { for (const view of mounted.splice(0)) await act(async () => view.unmount()); vi.unstubAllGlobals(); vi.useRealTimers() })

function environment(sessionId: string) {
  let binding: SessionBinding | null = null
  const getSessionBinding = vi.fn(async () => ok({ binding }))
  const remote = { getSessionBinding, getCharacterDetail: async () => ok(detail) } as unknown as TavernRemote
  const change = async (next: SessionBinding | null) => {
    binding = next
    invalidateSessionBinding(sessionId)
    await act(async () => { window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId })) })
  }
  return { remote, getSessionBinding, change }
}

async function render(remote: TavernRemote, sessionId: string) {
  let view!: ReactTestRenderer
  const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
  await act(async () => { view = create(<TavernAssistantNode remote={remote} sessionId={sessionId} node={node} useSessions={useSessions as never} />) })
  mounted.push(view)
  return view
}

describe('assistant 楼层绑定刷新', () => {
  it('未绑定楼层的跨块机读清理超限后显示提示，下一次更新可正常渲染', async () => {
    const sessionId = 'assistant-meta-limit'
    const { remote } = environment(sessionId)
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
    const component = (texts: string[]) =>
      <TavernAssistantNode remote={remote} sessionId={sessionId} useSessions={useSessions as never}
        node={{ ...node, data: { ...node.data, blocks: texts.map(text => ({ kind: 'text', text })) } }} />
    let view!: ReactTestRenderer
    await act(async () => {
      view = create(component(['<think>跨段', '</think>' + '<thi'.repeat(20) + '<Analysis/>' + 'nk/>'.repeat(20) + '私密正文']))
    })
    mounted.push(view)
    expect(JSON.stringify(view.toJSON())).toContain('隐藏标签过于复杂')
    expect(JSON.stringify(view.toJSON())).not.toContain('私密正文')
    await act(async () => view.update(component(['更新后的正文'])))
    expect(view.root.findByProps({ 'data-native': true }).children).toEqual(['更新后的正文'])
  })

  it.each(['complete', 'running'])('首次读取绑定期间不把 %s 卡面源码先交给原生正文渲染', async status => {
    const sessionId = 'assistant-cold-binding-' + status
    const pending = Promise.withResolvers<ReturnType<typeof ok<{ binding: SessionBinding | null }>>>()
    const remote = { getSessionBinding: () => pending.promise, getCharacterDetail: async () => ok(detail) } as unknown as TavernRemote
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
    const htmlNode = { ...node, data: { ...node.data, status, blocks: [{ kind: 'text', text: '<html><body><button>读取变量</button></body></html>' }] } }
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={remote} sessionId={sessionId} node={htmlNode} useSessions={useSessions as never} />) })
    mounted.push(view)
    expect(view.root.findAllByProps({ 'data-native': true })).toHaveLength(0)
    expect(JSON.stringify(view.toJSON())).not.toContain('<html>')
    await act(async () => pending.resolve(ok({ binding: defaultBinding(sessionId, 'card-a') })))
    expect(view.root.findAllByProps({ 'data-bubble': 'card-a' })).toHaveLength(1)
  })

  it('角色详情重读或失败保留显示名称与修订，避免同一 HTML 卡被临时改名重建', async () => {
    const sessionId='assistant-detail-refresh',binding=defaultBinding(sessionId,'card-detail-refresh')
    const pending=Promise.withResolvers<ReturnType<typeof ok<CharacterDetail>>>()
    const getCharacterDetail=vi.fn().mockResolvedValueOnce(ok({...detail,cardId:binding.cardId,revision:'stable'})).mockImplementationOnce(()=>pending.promise)
    const remote={getSessionBinding:async()=>ok({binding}),getCharacterDetail} as unknown as TavernRemote
    await render(remote,sessionId)
    expect(bubble.props).toMatchObject({name:detail.name,characterRevision:'stable'})
    invalidateCharacter(binding.cardId)
    await act(async()=>window.dispatchEvent(new CustomEvent(CHARACTER_CHANGED_EVENT,{detail:binding.cardId})))
    expect(bubble.props).toMatchObject({name:detail.name,characterRevision:'stable'})
    await act(async()=>pending.reject(new Error('临时读取失败')))
    expect(bubble.props).toMatchObject({name:detail.name,characterRevision:'stable'})
  })
  it('首次读取失败显示正文与恢复入口，原地重试后恢复角色气泡', async () => {
    const sessionId = 'assistant-binding-first-failure'
    const binding = defaultBinding(sessionId, 'card-first-failure')
    const getSessionBinding = vi.fn().mockRejectedValueOnce(new Error('连接暂时断开')).mockResolvedValue(ok({ binding }))
    const remote = { getSessionBinding, getCharacterDetail: async () => ok(detail) } as unknown as TavernRemote
    const view = await render(remote, sessionId)
    expect(view.root.findAllByProps({ 'data-native': true })).toHaveLength(1)
    expect(JSON.stringify(view.toJSON())).toContain('角色卡信息暂时无法加载：连接暂时断开')
    expect(view.root.findByType('button').props.children).toBe('重新加载角色卡')
    await act(async () => view.root.findByType('button').props.onClick({ stopPropagation() {} }))
    expect(view.root.findByProps({ 'data-bubble': binding.cardId })).toBeDefined()
    expect(getSessionBinding).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(view.toJSON())).not.toContain('连接暂时断开')
  })

  it('已有角色卡在刷新失败与重试期间保持挂载，明确解绑后才退出角色气泡', async () => {
    const sessionId = 'assistant-binding-refresh-failure'
    const binding = defaultBinding(sessionId, 'card-refresh-failure')
    const retry = Promise.withResolvers<ReturnType<typeof ok<{ binding: SessionBinding | null }>>>()
    const getSessionBinding = vi.fn().mockResolvedValueOnce(ok({ binding }))
      .mockResolvedValueOnce({ ok: false, error: { message: '服务暂时不可用' } }).mockImplementationOnce(() => retry.promise)
      .mockResolvedValue(ok({ binding: null }))
    const remote = { getSessionBinding, getCharacterDetail: async () => ok(detail) } as unknown as TavernRemote
    const view = await render(remote, sessionId)
    invalidateSessionBinding(sessionId)
    await act(async () => window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId })))
    expect(view.root.findByProps({ 'data-bubble': binding.cardId })).toBeDefined()
    expect(JSON.stringify(view.toJSON())).toContain('服务暂时不可用')
    expect(bubble.mounts).toBe(1)
    await act(async () => view.root.findByType('button').props.onClick({ stopPropagation() {} }))
    expect(view.root.findByProps({ 'data-bubble': binding.cardId })).toBeDefined()
    await act(async () => retry.resolve(ok({ binding })))
    expect(bubble.mounts).toBe(1)
    expect(view.root.findAllByType('button')).toHaveLength(0)
    invalidateSessionBinding(sessionId)
    await act(async () => window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId })))
    expect(view.root.findAll((instance) => typeof instance.props['data-bubble'] === 'string')).toHaveLength(0)
    expect(view.root.findAllByProps({ 'data-native': true })).toHaveLength(1)
  })

  it('读取超时可以重试，旧请求晚到不能替换已恢复的角色卡', async () => {
    vi.useFakeTimers()
    const sessionId = 'assistant-binding-timeout'
    const binding = defaultBinding(sessionId, 'card-timeout')
    const pending = Promise.withResolvers<ReturnType<typeof ok<{ binding: SessionBinding | null }>>>()
    const getSessionBinding = vi.fn().mockImplementationOnce(() => pending.promise).mockResolvedValue(ok({ binding }))
    const remote = { getSessionBinding, getCharacterDetail: async () => ok(detail) } as unknown as TavernRemote
    const view = await render(remote, sessionId)
    await act(async () => vi.advanceTimersByTime(20_000))
    expect(view.root.findAllByProps({ 'data-native': true })).toHaveLength(1)
    expect(view.root.findByType('button').props.children).toBe('重新加载角色卡')
    await act(async () => view.root.findByType('button').props.onClick({ stopPropagation() {} }))
    expect(view.root.findByProps({ 'data-bubble': binding.cardId })).toBeDefined()
    await act(async () => pending.resolve(ok({ binding: defaultBinding(sessionId, 'obsolete-card') })))
    expect(view.root.findByProps({ 'data-bubble': binding.cardId })).toBeDefined()
    expect(getSessionBinding).toHaveBeenCalledTimes(2)
    expect(bubble.mounts).toBe(1)
  })

  it('切换会话后读取失败不借用旧角色，切到普通会话不显示恢复入口', async () => {
    const firstId = 'assistant-binding-switch-error-first', secondId = 'assistant-binding-switch-error-second'
    const binding = defaultBinding(firstId, 'card-switch-error')
    const getSessionBinding = vi.fn(async ({ sessionId }: { sessionId: string }) => sessionId === firstId
      ? ok({ binding }) : { ok: false as const, error: { message: '新会话读取失败' } })
    const remote = { getSessionBinding, getCharacterDetail: async () => ok(detail) } as unknown as TavernRemote
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: {
      [firstId]: { projectionValues: { agentPreset: 'tavern' } }, [secondId]: { projectionValues: { agentPreset: 'tavern' } },
    } })
    const component = (sessionId: string) => <TavernAssistantNode remote={remote} sessionId={sessionId} node={node} useSessions={useSessions as never} />
    let view!: ReactTestRenderer
    await act(async () => { view = create(component(firstId)) })
    mounted.push(view)
    expect(view.root.findByProps({ 'data-bubble': binding.cardId })).toBeDefined()
    await act(async () => view.update(component(secondId)))
    expect(view.root.findAll((instance) => typeof instance.props['data-bubble'] === 'string')).toHaveLength(0)
    expect(JSON.stringify(view.toJSON())).toContain('新会话读取失败')
    await act(async () => view.update(component('ordinary-session')))
    expect(view.root.findAllByType('button')).toHaveLength(0)
    expect(JSON.stringify(view.toJSON())).not.toContain('新会话读取失败')
    expect(getSessionBinding).toHaveBeenCalledTimes(2)
  })

  /** 真实绑定文件配延迟 remote：复用宿主楼层组件时，新会话不能暂借旧角色身份。 */
  it('切换会话后等待自己的绑定，旧会话刷新迟到也不能恢复旧角色气泡', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tavern-assistant-binding-'))
    const firstId = 'assistant-switch-first', secondId = 'assistant-switch-second'
    const firstBinding = defaultBinding(firstId, 'switch-card-first')
    const secondBinding = defaultBinding(secondId, 'switch-card-second')
    const firstReload = Promise.withResolvers<void>(), secondRead = Promise.withResolvers<void>()
    let view: ReactTestRenderer | undefined
    try {
      await writeFile(join(root, `${firstId}.json`), JSON.stringify(firstBinding))
      await writeFile(join(root, `${secondId}.json`), JSON.stringify(secondBinding))
      const getSessionBinding = vi.fn(async ({ sessionId }: { sessionId: string }) => {
        if (sessionId === secondId) await secondRead.promise
        const binding = JSON.parse(await readFile(join(root, `${sessionId}.json`), 'utf8')) as SessionBinding
        return ok({ binding })
      })
      const remote = { getSessionBinding, getCharacterDetail: async ({ cardId }: { cardId: string }) => ok({ ...detail, cardId }) } as unknown as TavernRemote
      const useSessions = (select: (state: unknown) => unknown) => select({ byId: Object.fromEntries(
        [firstId, secondId].map(id => [id, { projectionValues: { agentPreset: 'tavern' } }]),
      ) })
      const component = (sessionId: string) => <TavernAssistantNode remote={remote} sessionId={sessionId} node={node} useSessions={useSessions as never} />
      await act(async () => { view = create(component(firstId)); await vi.waitFor(() => expect(getSessionBinding.mock.settledResults.at(-1)?.type).toBe('fulfilled')) })
      expect(view!.root.findByProps({ 'data-bubble': firstBinding.cardId })).toBeDefined()
      await act(async () => view!.update(component(secondId)))
      // 第一帧也不能给 lastBinding 写入“新 sessionId + 旧绑定”，否则整个等待期都会串角色。
      expect(view!.root.findAll((instance) => typeof instance.props['data-bubble'] === 'string')).toHaveLength(0)
      await act(async () => { secondRead.resolve(); await vi.waitFor(() => expect(getSessionBinding.mock.settledResults.at(-1)?.type).toBe('fulfilled')) })
      expect(view!.root.findByProps({ 'data-bubble': secondBinding.cardId })).toBeDefined()

      await act(async () => view!.update(component(firstId)))
      getSessionBinding.mockImplementationOnce(async () => { await firstReload.promise; return ok({ binding: firstBinding }) })
      invalidateSessionBinding(firstId)
      await act(async () => window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: firstId })))
      await act(async () => view!.update(component(secondId)))
      expect(view!.root.findByProps({ 'data-bubble': secondBinding.cardId })).toBeDefined()
      await act(async () => firstReload.resolve())
      expect(view!.root.findByProps({ 'data-bubble': secondBinding.cardId })).toBeDefined()
    } finally {
      firstReload.resolve(); secondRead.resolve()
      if (view) await act(async () => view!.unmount())
      invalidateSessionBinding(firstId); invalidateSessionBinding(secondId)
      await rm(root, { recursive: true, force: true })
    }
  })

  it('无绑定时按原生排版，绑定广播后切换为角色气泡，解绑后回到原生排版', async () => {
    const sessionId = 'assistant-binding-1'
    const env = environment(sessionId)
    const view = await render(env.remote, sessionId)
    expect(view.root.findAllByProps({ 'data-native': true })).toHaveLength(1)
    expect(view.root.findAll((instance) => typeof instance.props['data-bubble'] === 'string')).toHaveLength(0)
    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: true })
    expect(view.root.findAll((instance) => typeof instance.props['data-bubble'] === 'string')).toHaveLength(1)
    expect(view.root.findByProps({ 'data-bubble': 'card-a' }).props['data-cards']).toBe('on')
    await env.change(null)
    expect(view.root.findAll((instance) => typeof instance.props['data-bubble'] === 'string')).toHaveLength(0)
    expect(view.root.findAllByProps({ 'data-native': true })).toHaveLength(1)
  })

  it('修改互动卡开关时气泡原地更新而不重新挂载，其它会话的广播被忽略', async () => {
    const sessionId = 'assistant-binding-2'
    const env = environment(sessionId)
    const view = await render(env.remote, sessionId)
    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: false })
    expect(view.root.findByProps({ 'data-bubble': 'card-a' }).props['data-cards']).toBe('off')
    expect(bubble.mounts).toBe(1)
    const pending = Promise.withResolvers<{ ok: true; value: { binding: SessionBinding | null } }>()
    env.getSessionBinding.mockImplementationOnce(() => pending.promise)
    invalidateSessionBinding(sessionId)
    await act(async () => { window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId })) })
    // 重拉尚未返回：仍显示上次绑定的气泡
    expect(view.root.findByProps({ 'data-bubble': 'card-a' }).props['data-cards']).toBe('off')
    await act(async () => { pending.resolve(ok({ binding: { ...defaultBinding(sessionId, 'card-a'), interactiveCards: true } })) })
    expect(view.root.findByProps({ 'data-bubble': 'card-a' }).props['data-cards']).toBe('on')
    expect(bubble.mounts).toBe(1)
    const calls = env.getSessionBinding.mock.calls.length
    await act(async () => { window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: 'other-session' })) })
    expect(env.getSessionBinding.mock.calls.length).toBe(calls)
  })

  it('同一卡切换剧情或人设时更新显示绑定修订且不重挂气泡', async () => {
    const sessionId = 'assistant-display-binding-revision'
    const env = environment(sessionId)
    const view = await render(env.remote, sessionId)
    await env.change({ ...defaultBinding(sessionId, 'card-a'), storyId: 'story-a', personaId: 'persona-a' })
    const first = bubble.props?.bindingRevision
    await env.change({ ...defaultBinding(sessionId, 'card-a'), storyId: 'story-b', personaId: 'persona-b' })
    expect(bubble.props?.bindingRevision).not.toBe(first)
    const second = bubble.props?.bindingRevision
    await env.change({ ...defaultBinding(sessionId, 'card-a'), storyId: 'story-b', personaId: 'persona-b', helperMvu: true })
    expect(bubble.props?.bindingRevision).not.toBe(second)
    expect(view.root.findByProps({ 'data-bubble': 'card-a' })).toBeDefined()
    expect(bubble.mounts).toBe(1)
  })

  it('绑定后的角色气泡沿用宿主核验的文件链接解析结果', async () => {
    const sessionId = 'assistant-file-mentions'
    const env = environment(sessionId)
    const mentions = { resolve: vi.fn() }
    const resolver = vi.fn(() => mentions as never)
    const openFile = vi.fn()
    const useTurnData = vi.fn(() => ({ closing: { finalNode: { seq: 3 } } }))
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: {
      [sessionId]: { projectionValues: { agentPreset: 'tavern' } },
    } })
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={node}
      useSessions={useSessions as never} useTurnData={useTurnData} openFile={openFile} fileMentions={resolver} />) })
    mounted.push(view)
    await env.change(defaultBinding(sessionId, 'card-a'))
    expect(resolver).toHaveBeenCalledWith(expect.objectContaining({ seq: 3, openFile }))
    expect(bubble.props?.fileMentions).toBe(mentions)
  })

  it('角色详情加载失败时保留正文与明确重试，恢复后更新角色名', async () => {
    const sessionId = 'assistant-detail-retry', cardId = 'assistant-detail-retry-card'
    const env = environment(sessionId)
    const getCharacterDetail = vi.fn()
      .mockResolvedValueOnce({ ok: false, error: { code: 'offline', message: '角色详情连接失败' } })
      .mockResolvedValue({ ok: true, value: { ...detail, cardId, name: '恢复后的角色' } })
    const remote = { ...env.remote, getCharacterDetail } as TavernRemote
    invalidateCharacter(cardId)
    const view = await render(remote, sessionId)
    await env.change(defaultBinding(sessionId, cardId))
    expect(view.root.findByProps({ 'data-bubble': cardId })).toBeDefined()
    expect(JSON.stringify(view.toJSON())).toContain('角色详情连接失败')
    const retry = view.root.findAllByType('button').find(button => button.props.children === '重新加载角色卡')
    expect(retry).toBeDefined()
    await act(async () => retry!.props.onClick({ stopPropagation() {} }))
    expect(getCharacterDetail).toHaveBeenCalledTimes(2)
    expect(bubble.props?.name).toBe('恢复后的角色')
    invalidateCharacter(cardId)
  })

  it('文本与图片混合的绑定消息仍走角色气泡，并通过宿主 conversation.images.content factory 传递 loadImage', async () => {
    const sessionId = 'assistant-card-with-images'
    const env = environment(sessionId)
    const mixedNode = { ...node, data: { ...node.data, blocks: [
      { kind: 'text', text: '<div>角色卡正文</div>' },
      { kind: 'image', attachment: { id: 'image-1' } },
    ] } }
    const loadImage = vi.fn(async () => ({}))
    const renderFactorySlot = vi.fn(() => <div data-owner-images="true" />)
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: {
      [sessionId]: { projectionValues: { agentPreset: 'tavern' } },
    } })
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={mixedNode}
      useSessions={useSessions as never} loadImage={loadImage} renderFactorySlot={renderFactorySlot} />) })
    mounted.push(view)
    await env.change(defaultBinding(sessionId, 'card-a'))
    expect(view.root.findByProps({ 'data-bubble': 'card-a' })).toBeDefined()
    expect(bubble.props?.rawText).toBe('<div>角色卡正文</div>')
    expect(view.root.findByProps({ 'data-owner-images': 'true' })).toBeDefined()
    expect(renderFactorySlot).toHaveBeenLastCalledWith('conversation.images.content', {
      images: [{ attachment: { id: 'image-1' } }],
      loadImage,
      align: 'start',
    })
  })

  it('图片夹在两段正文之间时回退宿主保序渲染，不把图片错误挪到末尾', async () => {
    const sessionId = 'assistant-interleaved-images'
    const env = environment(sessionId)
    const mixedNode = { ...node, data: { ...node.data, blocks: [
      { kind: 'text', text: '图片前' },
      { kind: 'image', attachment: { id: 'image-middle' } },
      { kind: 'text', text: '图片后' },
    ] } }
    const loadImage = vi.fn(async () => ({}))
    const renderFactorySlot = vi.fn((_name: 'conversation.images.content', { images }: { images: readonly { attachment: unknown }[] }) => (
      <div data-owner-images={(images[0]!.attachment as { id: string }).id} />
    ))
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: {
      [sessionId]: { projectionValues: { agentPreset: 'tavern' } },
    } })
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={mixedNode}
      useSessions={useSessions as never} loadImage={loadImage} renderFactorySlot={renderFactorySlot} />) })
    mounted.push(view)
    await env.change(defaultBinding(sessionId, 'card-a'))
    expect(view.root.findAllByProps({ 'data-bubble': 'card-a' })).toHaveLength(0)
    const ordered = view.root.findAll(node => node.type === 'p' || node.props['data-owner-images'])
    expect(ordered.map(item => item.type === 'p' ? item.props.children : item.props['data-owner-images'])).toEqual([
      '图片前', 'image-middle', '图片后',
    ])
  })

  it.each([
    ['图片后的思考块', [{ kind: 'text', text: '正文' }, { kind: 'image', attachment: { id: 'image-tail' } }, { kind: 'reasoning', text: '后置思考' }]],
    ['宿主未知块', [{ kind: 'text', text: '正文' }, { kind: 'future-block', block: { value: 1 } }, { kind: 'image', attachment: { id: 'image-tail' } }]],
  ])('%s 回退宿主块渲染，不被角色气泡重排或吞掉', async (_label, blocks) => {
    const sessionId = `assistant-native-blocks-${_label}`
    const env = environment(sessionId)
    const mixedNode = { ...node, data: { ...node.data, blocks } }
    const renderMessageImages = vi.fn(() => <div data-owner-images="tail" />)
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: {
      [sessionId]: { projectionValues: { agentPreset: 'tavern' } },
    } })
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={mixedNode}
      useSessions={useSessions as never} renderMessageImages={renderMessageImages} />) })
    mounted.push(view)
    await env.change(defaultBinding(sessionId, 'card-a'))
    expect(view.root.findAllByProps({ 'data-bubble': 'card-a' })).toHaveLength(0)
    expect(view.root.findByProps({ 'data-owner-images': 'tail' })).toBeDefined()
  })

  it('同页保存角色卡后，已挂载气泡主动刷新角色详情', async () => {
    const sessionId = 'assistant-character-changed', cardId = 'assistant-live-card'
    const env = environment(sessionId)
    let current = { ...detail, cardId, revision: 'revision-1', name: '保存前名称' }
    const getCharacterDetail = vi.fn(async () => ok(current))
    const remote = { ...env.remote, getCharacterDetail } as TavernRemote
    invalidateCharacter(cardId)
    const view = await render(remote, sessionId)
    await env.change(defaultBinding(sessionId, cardId))
    expect(bubble.props?.name).toBe('保存前名称')

    current = { ...current, revision: 'revision-2', name: '保存后名称' }
    invalidateCharacter(cardId)
    await act(async () => window.dispatchEvent(new CustomEvent(CHARACTER_CHANGED_EVENT, { detail: cardId })))
    expect(getCharacterDetail).toHaveBeenCalledTimes(2)
    expect(bubble.props?.name).toBe('保存后名称')
    expect(bubble.props?.characterRevision).toBe('revision-2')
    expect(view.root.findByProps({ 'data-bubble': cardId })).toBeDefined()
    invalidateCharacter(cardId)
  })
})

describe('0.1.7 思考/正文分段渲染', () => {
  const split = { ...node, data: { ...node.data, blocks: [{ kind: 'reasoning', text: '先想想灯塔。' }, { kind: 'text', text: '你好。' }] } }
  async function renderPart(groupPart: string | undefined, tavern = true) {
    const sessionId = `assistant-group-${groupPart ?? 'whole'}-${tavern}`
    const env = environment(sessionId)
    await env.change(defaultBinding(sessionId, 'card-a'))
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: tavern ? 'tavern' : 'coding' } } } })
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={split} groupPart={groupPart}
      useSessions={useSessions as never} />) })
    mounted.push(view)
    return JSON.stringify(view.toJSON())
  }

  it('reasoning 段只画思考，不在折叠区里再挂一份角色气泡与卡面', async () => {
    const html = await renderPart('reasoning')
    expect(html).toContain('先想想灯塔。')
    expect(html).not.toContain('data-bubble')
    expect(bubble.mounts).toBe(0)
    expect(html).not.toContain('"type":"details"')
    expect(html).not.toContain('"type":"summary"')
  })

  it('response 段画角色气泡且不重复思考', async () => {
    const html = await renderPart('response')
    expect(html).toContain('data-bubble')
    expect(html).not.toContain('先想想灯塔。')
    expect(bubble.mounts).toBe(1)
  })

  it('未分段时保持原有「思考 + 气泡」', async () => {
    const html = await renderPart(undefined)
    expect(html).toContain('先想想灯塔。')
    expect(html).toContain('data-bubble')
  })

  it('非 Tavern 会话的原生回退按宿主规则分段', async () => {
    const reasoning = await renderPart('reasoning', false)
    expect(reasoning).toContain('先想想灯塔。')
    expect(reasoning).not.toContain('你好。')
    const response = await renderPart('response', false)
    expect(response).toContain('你好。')
    expect(response).not.toContain('先想想灯塔。')
  })
})

describe('中断回复的宿主操作栏归属', () => {
  it.each([
    { label: '同一条持久消息已有宿主操作栏', closing: { finalNode: { seq: 3, messageId: 'assistant-message' } }, expected: 0 },
    { label: '没有收尾节点', closing: null, expected: 1 },
    { label: '收尾消息没有持久 ID', closing: { finalNode: { seq: 3 } }, expected: 1 },
    { label: '收尾栏属于同轮另一条消息', closing: { finalNode: { seq: 9, messageId: 'another-message' } }, expected: 1 },
  ])('$label', async ({ closing, expected }) => {
    const sessionId = `interrupted-actions-${JSON.stringify(closing)}`
    const env = environment(sessionId)
    await env.change(defaultBinding(sessionId, 'card-a'))
    const remote = { ...env.remote, getFloorSiblings: async () => ok({ swipe: null }) } as TavernRemote
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={remote} sessionId={sessionId}
      node={{ ...node, data: { ...node.data, status: 'interrupted' } }} sessions={{ open: vi.fn() }}
      useSessions={useSessions as never} useTurnData={() => ({ closing })} />) })
    mounted.push(view)
    expect(view.root.findAllByProps({ 'aria-label': '重新生成这一层' })).toHaveLength(expected)
    expect(view.root.findAllByProps({ 'aria-label': '回退到这一层（丢弃其后楼层）' })).toHaveLength(expected)
  })
})

describe('原生回退路径的 Markdown 归一化边界', () => {
  it('Tavern 会话走原生回退时归一化安全 HTML，关闭互动卡或非 Tavern 会话保持原样', async () => {
    const richNode = {
      ...node,
      data: {
        ...node.data,
        blocks: [
          { kind: 'text', text: '<font color="gold"><b>第一行<br>第二行</b></font>' },
          { kind: 'reasoning', text: '补充思考' },
        ],
      },
    }
    const sessionId = 'assistant-fallback-normalize'
    const env = environment(sessionId)
    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: true })
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={richNode} useSessions={useSessions as never} />) })
    mounted.push(view)
    expect(view.root.findByProps({ 'data-native': true }).props.children).toBe('**第一行**  \n**第二行**')

    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: false })
    expect(view.root.findByProps({ 'data-native': true }).props.children).toBe('<font color="gold"><b>第一行<br>第二行</b></font>')

    const nonTavernSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'coding' } } } })
    await act(async () => { view.update(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={richNode} useSessions={nonTavernSessions as never} />) })
    expect(view.root.findByProps({ 'data-native': true }).props.children).toBe('<font color="gold"><b>第一行<br>第二行</b></font>')
  })

  it('原生回退在交互模式下将自定义伪标签与纯 <details> 渲染为原生折叠，关闭交互卡时安全围栏化而不吞掉内容', async () => {
    const raw = [
      '<Adventurer Profile>',
      '```json',
      '{"hp":10}',
      '```',
      '<details><summary>____------妖精契约------____</summary>',
      '>契约者: 希尔薇',
      '</details>',
      '</Adventurer Profile>',
      '<details>',
      '<summary>你可以从列表中选择一个家庭和地区',
      '',
      '### 中央大陆',
      '1. 鲁迪乌斯',
      '</details>',
    ].join('\n')
    const fallbackNode = {
      ...node,
      data: {
        ...node.data,
        blocks: [
          { kind: 'text', text: raw },
          { kind: 'reasoning', text: '后置思考触发原生回退' },
        ],
      },
    }
    const sessionId = 'assistant-fallback-plain-details'
    const env = environment(sessionId)
    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: true })
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={fallbackNode} useSessions={useSessions as never} />) })
    mounted.push(view)

    const folds = view.root.findAllByProps({ className: 'dsh-tavern-fold' })
    expect(folds).toHaveLength(2)
    expect(folds[0]!.findByType('summary').findByProps({ className: 'dsh-tavern-foldSummaryText' }).children).toEqual(['____------妖精契约------____'])
    expect(folds[0]!.findByProps({ 'data-native': true }).props.children).toBe('>契约者: 希尔薇')
    expect(folds[1]!.findByType('summary').findByProps({ className: 'dsh-tavern-foldSummaryText' }).children).toEqual(['你可以从列表中选择一个家庭和地区'])
    expect(folds[1]!.findByProps({ 'data-native': true }).props.children).toBe('### 中央大陆\n1. 鲁迪乌斯')
    const allTexts = view.root.findAllByProps({ 'data-native': true }).map(item => String(item.props.children))
    expect(allTexts.join('\n')).toContain('```json\n{"hp":10}\n```')
    expect(allTexts.join('\n')).not.toContain('Adventurer Profile')

    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: false })
    expect(view.root.findAllByProps({ className: 'dsh-tavern-fold' })).toHaveLength(0)
    const nonInteractiveText = view.root.findAllByProps({ 'data-native': true }).map(item => String(item.props.children)).join('\n')
    expect(nonInteractiveText).toContain('```html')
    expect(nonInteractiveText).toContain('____------妖精契约------____')
    expect(nonInteractiveText).toContain('你可以从列表中选择一个家庭和地区')
  })

  it('原生回退在会话开启或未显式覆写交互卡时仍尊重全局关闭交互卡', async () => {
    const richNode = {
      ...node,
      data: {
        ...node.data,
        blocks: [
          { kind: 'text', text: '<font color="gold"><b>光</b></font>\n<details><summary>状态</summary>正常</details>' },
          { kind: 'reasoning', text: '后置思考' },
        ],
      },
    }
    const sessionId = 'assistant-fallback-global-off'
    const env = environment(sessionId)
    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: true })
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
    let view!: ReactTestRenderer
    try {
      await act(async () => { view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={richNode} useSessions={useSessions as never} />) })
      mounted.push(view)
      expect(view.root.findAllByProps({ className: 'dsh-tavern-fold' })).toHaveLength(1)
      expect(view.root.findAllByProps({ 'data-native': true })[0]!.props.children).toBe('**光**')

      await act(async () => { setGlobalInteractiveCards(false) })
      expect(view.root.findAllByProps({ className: 'dsh-tavern-fold' })).toHaveLength(0)
      const disabledText = view.root.findByProps({ 'data-native': true }).props.children as string
      expect(disabledText).toContain('<font color="gold"><b>光</b></font>')
      expect(disabledText).toContain('```html\n<details><summary>状态</summary>正常</details>\n```')
    } finally {
      setGlobalInteractiveCards(true)
    }
  })

  it('原生回退在未闭合 HTML 截断与流式阶段显示状态提示，非交互流式走流式回退', async () => {
    const sessionId = 'assistant-fallback-pending-html'
    const env = environment(sessionId)
    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: true })
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
    const incompleteNode = {
      ...node,
      data: {
        ...node.data,
        status: 'complete',
        blocks: [
          { kind: 'text', text: '<div class="card">HP: 100' },
          { kind: 'reasoning', text: '后置思考' },
        ],
      },
    }
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={incompleteNode} useSessions={useSessions as never} />) })
    mounted.push(view)
    expect(view.root.findByProps({ role: 'status' }).children.join('')).toMatch(/未闭合|incomplete|续写/i)
    expect(view.root.findAllByProps({ 'data-native': true })).toHaveLength(0)

    const streamingNode = {
      ...node,
      data: {
        ...node.data,
        status: 'running',
        blocks: [
          { kind: 'text', text: '前文\n<div class="card">流式卡' },
          { kind: 'reasoning', text: '后置思考' },
        ],
      },
    }
    await act(async () => { view.update(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={streamingNode} useSessions={useSessions as never} />) })
    expect(view.root.findByProps({ role: 'status' }).findByType('span').children.join('')).toMatch(/生成|等待|卡片|rendering|card/i)
    expect(view.root.findByProps({ 'data-native': true }).props.children).toBe('前文')

    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: false })
    expect(view.root.findAllByProps({ role: 'status' })).toHaveLength(0)
    expect(view.root.findByProps({ 'data-native': true }).props.children).toContain('<div class="card">流式卡')
  })

  it('原生回退跨插图预清理机读块与自定义伪标签，不泄露跨图 <think>/<UpdateVariable>/<Adventurer Profile>/<time status>', async () => {
    const sessionId = 'assistant-fallback-interleaved-privacy'
    const env = environment(sessionId)
    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: true })
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
    const renderFactorySlot = vi.fn((_name: 'conversation.images.content', { images }: { images: readonly { attachment: unknown }[] }) => (
      <div data-owner-images={(images[0]!.attachment as { id: string }).id} />
    ))
    const leakNode = {
      ...node,
      data: {
        ...node.data,
        blocks: [
          { kind: 'text', text: '前文\n<think>秘密前半' },
          { kind: 'image', attachment: { id: 'img-1' } },
          { kind: 'text', text: '秘密后半</think>\n<UpdateVariable>_.set("hp",' },
          { kind: 'image', attachment: { id: 'img-2' } },
          { kind: 'text', text: '10)</UpdateVariable>\n<time status>\n<Adventurer Profile>\n```json\n{"hp":10}\n```' },
          { kind: 'image', attachment: { id: 'img-3' } },
          { kind: 'text', text: '后续正文\n</Adventurer Profile>\n</time status>' },
        ],
      },
    }
    let view!: ReactTestRenderer
    await act(async () => {
      view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={leakNode} useSessions={useSessions as never} renderFactorySlot={renderFactorySlot} />)
    })
    mounted.push(view)
    const renderedText = view.root.findAllByProps({ 'data-native': true }).map(item => String(item.props.children)).join('\n')
    expect(renderedText).toContain('前文')
    expect(renderedText).toContain('```json\n{"hp":10}\n```')
    expect(renderedText).toContain('后续正文')
    expect(renderedText).not.toContain('秘密前半')
    expect(renderedText).not.toContain('秘密后半')
    expect(renderedText).not.toContain('UpdateVariable')
    expect(renderedText).not.toContain('Adventurer Profile')
    expect(renderedText).not.toContain('time status')
    expect(view.root.findAllByProps({ 'data-owner-images': 'img-1' })).toHaveLength(1)
    expect(view.root.findAllByProps({ 'data-owner-images': 'img-2' })).toHaveLength(1)
    expect(view.root.findAllByProps({ 'data-owner-images': 'img-3' })).toHaveLength(1)
    expect(view.root.findAllByProps({ className: 'dsh-tavern-displayProjection' })).toHaveLength(1)
  })

  it('原生回退在归一化清空文本片段时不渲染空白 MarkdownText，并对已收口楼层透传 textInteractionSource', async () => {
    const sessionId = 'assistant-fallback-empty-and-tis'
    const env = environment(sessionId)
    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: true })
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
    const fallbackNode = {
      ...node,
      data: {
        ...node.data,
        finalNode: { seq: 5 },
        blocks: [
          { kind: 'text', text: '<font color="gold"></font>\n<details><summary>状态</summary>正常</details>' },
          { kind: 'reasoning', text: '后置思考' },
        ],
      },
    }
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={fallbackNode} useSessions={useSessions as never} />) })
    mounted.push(view)
    const markdowns = view.root.findAllByProps({ 'data-native': true })
    expect(markdowns).toHaveLength(1)
    expect(markdowns[0]!.props.children).toBe('正常')
    expect(markdowns[0]!.props['data-tis']).toBe('true')
    expect(view.root.findAllByProps({ className: 'dsh-tavern-displayProjection' })).toHaveLength(1)
  })

  it('原生回退流式阶段通过 presentStreamingParts 渲染已完成纯 <details> 与实时正文，非纯卡仅原位占位不挂 iframe', async () => {
    const sessionId = 'assistant-fallback-streaming-parts'
    const env = environment(sessionId)
    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: true })
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
    const streamDetailsNode = {
      ...node,
      data: {
        ...node.data,
        status: 'running',
        blocks: [
          { kind: 'text', text: '<details><summary>状态栏</summary>生命：100</details>\n\n后续实时台词' },
          { kind: 'reasoning', text: '后置思考' },
        ],
      },
    }
    let view!: ReactTestRenderer
    await act(async () => { view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={streamDetailsNode} useSessions={useSessions as never} />) })
    mounted.push(view)
    expect(view.root.findAllByProps({ className: 'dsh-tavern-fold' })).toHaveLength(1)
    expect(view.root.findAllByType('iframe')).toHaveLength(0)
    const liveTexts = view.root.findAllByProps({ 'data-native': true }).map(item => String(item.props.children))
    expect(liveTexts).toContain('生命：100')
    expect(liveTexts).toContain('后续实时台词')
    expect(view.root.findAllByProps({ 'data-tis': 'true' })).toHaveLength(0)

    const streamCardNode = {
      ...node,
      data: {
        ...node.data,
        status: 'running',
        blocks: [
          { kind: 'text', text: '<div class="card">卡片</div>\n\n后续正文' },
          { kind: 'reasoning', text: '后置思考' },
        ],
      },
    }
    await act(async () => { view.update(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={streamCardNode} useSessions={useSessions as never} />) })
    expect(view.root.findAllByType('iframe')).toHaveLength(0)
    expect(view.root.findAllByProps({ role: 'status' })).toHaveLength(1)
    expect(view.root.findByProps({ 'data-native': true }).props.children).toBe('后续正文')
  })

  it('原生回退跨插图切分带属性连字符自定义元素时，流式、关闭交互卡与已收口路径均保留闭合标签', async () => {
    const sessionId = 'assistant-fallback-preserved-custom-element'
    const env = environment(sessionId)
    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: true })
    const useSessions = (select: (state: unknown) => unknown) => select({ byId: { [sessionId]: { projectionValues: { agentPreset: 'tavern' } } } })
    const renderFactorySlot = vi.fn((_name: 'conversation.images.content', { images }: { images: readonly { attachment: unknown }[] }) => (
      <div data-owner-images={(images[0]!.attachment as { id: string }).id} />
    ))
    const makeNode = (status: string) => ({
      ...node,
      data: {
        ...node.data,
        status,
        blocks: [
          { kind: 'text', text: '<my-widget data-x="1">\n前文' },
          { kind: 'image', attachment: { id: 'img-mid' } },
          { kind: 'text', text: '</my-widget>\n正文' },
        ],
      },
    })
    let view!: ReactTestRenderer
    await act(async () => {
      view = create(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={makeNode('running')} useSessions={useSessions as never} renderFactorySlot={renderFactorySlot} />)
    })
    mounted.push(view)
    const streamingText = view.root.findAllByProps({ 'data-native': true }).map(item => String(item.props.children)).join('\n')
    expect(streamingText).toContain('<my-widget data-x="1">')
    expect(streamingText).toContain('</my-widget>')

    await act(async () => {
      view.update(<TavernAssistantNode remote={env.remote} sessionId={sessionId} node={makeNode('complete')} useSessions={useSessions as never} renderFactorySlot={renderFactorySlot} />)
    })
    const settledText = view.root.findAllByProps({ 'data-native': true }).map(item => String(item.props.children)).join('\n')
    expect(settledText).toContain('<my-widget data-x="1">')
    expect(settledText).toContain('</my-widget>')

    await env.change({ ...defaultBinding(sessionId, 'card-a'), interactiveCards: false })
    const nonInteractiveText = view.root.findAllByProps({ 'data-native': true }).map(item => String(item.props.children)).join('\n')
    expect(nonInteractiveText).toContain('<my-widget data-x="1">')
    expect(nonInteractiveText).toContain('</my-widget>')
  })
})
