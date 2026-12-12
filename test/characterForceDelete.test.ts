/**
 * Issue #35 需求 3 与前端交互综合测试：
 * - getCharacterDeletePlan 准确区分孤儿会话、宿主已归档会话、活跃会话与进行中生成楼层；
 * - deleteCharacter({ force: true }) 强制清理目标卡的残留绑定（含可归属损坏绑定）与剧情，
 *   保留先收纳再删除门控、拒绝进行中生成、不误删其它卡或无法归属的无关损坏文件，并遵守内嵌书抢救设置；
 * - 客户端 UI（CharactersSection 与 LorebooksSection）：收纳箱强制删除二次确认流、详情弹窗编辑 CSS 与绑定世界书、
 *   世界书管理页双向绑定角色卡弹窗。
 */
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement, Fragment, type ComponentProps, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { defaultBinding } from '../src/client/chip.js'
import { invalidateCharacter } from '../src/client/cache.js'
import { setTavernLocale, t } from '../src/client/i18n.js'
import { CharactersSection } from '../src/client/panel/characters.js'
import { LorebooksSection } from '../src/client/panel/lorebooks.js'
import type { ArchivedCharacterSummary, CharacterDetail, CharacterSummary, Envelope, TavernRemote } from '../src/client/types.js'
import { ConfirmDialog, Tabs } from '../src/client/util.js'
import { TavernConfigSchema, resolveConfig, type TavernConfigRaw, type TavernSettingsScope } from '../src/node/config.js'
import { readHostForkIdentity, writeHostForkIdentity, type HostForkIdentitySource } from '../src/node/hostForkIdentity.js'
import type { TavernPaths } from '../src/node/paths.js'
import { TavernService } from '../src/node/service.js'
import { CharacterInUseError, TavernState } from '../src/node/state.js'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: (props: ComponentProps<'button'>) => createElement('button', props),
  Modal: (props: { open: boolean; title?: string; description?: string; children?: ReactNode; footer?: ReactNode }) =>
    props.open
      ? createElement('div', { role: 'dialog', 'data-title': props.title }, props.title, props.description, props.children, props.footer)
      : null,
  Tooltip: (props: { children?: ReactNode }) => createElement(Fragment, null, props.children),
  Toast: (props: { text: string }) => createElement('div', { role: 'status' }, props.text),
  Menu: (props: { anchor?: ReactNode }) => createElement(Fragment, null, props.anchor),
  IconArchiveOutlineMedium: () => null,
  IconChevronDownOutlineMedium: () => null,
  IconChevronLeftOutlineMedium: () => null,
  IconChevronRightOutlineMedium: () => null,
  IconCopyOutlineMedium: () => null,
  IconDownloadOutlineMedium: () => null,
  IconEditOutlineMedium: () => null,
  IconFolderOpenOutlineMedium: () => null,
  IconRefreshOutlineMedium: () => null,
  IconSearchOutlineMedium: () => null,
  IconTrashOutlineMedium: () => null,
  IconUserOutlineMedium: () => null,
}))
vi.mock('../src/client/styles.js', () => ({ CARD_VARIABLE_STYLES: '' }))

const ok = <T,>(value: T): Envelope<T> => ({ ok: true, value })
const exists = (p: string) => access(p).then(() => true, () => false)

function textOf(node: ReactTestInstance | string | number | null | undefined): string {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return node.children.map((child) => textOf(child)).join('')
}

describe('孤儿会话检测与角色卡强制删除（服务端真实文件系统）', () => {
  let root: string
  let paths: TavernPaths
  let state: TavernState
  let service: TavernService
  let settingsRaw: TavernConfigRaw
  const liveSessions = new Set<string>()
  const persistedSessions = new Map<string, 'exists' | 'not-found-error'>()
  let archivedHostSessions: string[] = []

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tavern-force-delete-'))
    paths = {
      root,
      characters: join(root, 'characters'),
      lorebooks: join(root, 'library', 'lorebooks'),
      presets: join(root, 'library', 'presets'),
      personas: join(root, 'personas'),
      regexDir: join(root, 'regex'),
      sessions: join(root, 'sessions'),
    }
    liveSessions.clear()
    persistedSessions.clear()
    archivedHostSessions = []
    settingsRaw = (TavernConfigSchema as (input: unknown) => TavernConfigRaw)({})
    state = new TavernState(paths, () => resolveConfig(settingsRaw))
    await state.init()
    const settingsScope = {
      get: () => settingsRaw,
      revision: () => 0,
      update: async () => {},
    } as unknown as TavernSettingsScope
    const ctx = {
      reflect: { provide: () => {} },
      get: (name: string) => {
        if (name === 'sessions') return { get: (id: string) => (liveSessions.has(id) ? { id } : undefined) }
        if (name === 'sessionPersistence') {
          return {
            stat: async (id: string) => {
              const entry = persistedSessions.get(id)
              if (entry === 'exists') return { header: { id } }
              if (entry === 'not-found-error') throw new SessionPersistenceNotFoundError(id as never)
              return undefined
            },
          }
        }
        if (name === 'workspaceRegistry') {
          return { get archivedSessionIds() { return archivedHostSessions } }
        }
        return undefined
      },
      sessions: { get: (id: string) => (liveSessions.has(id) ? { id } : undefined) },
      agents: { get: () => undefined },
      logger: { warn: () => {}, info: () => {}, error: () => {} },
    } as unknown as Context
    service = new TavernService(ctx, state, settingsScope)
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('预检准确区分孤儿会话、宿主已归档会话与活跃会话，强制删除定向清理目标卡绑定并保留无关文件', async () => {
    const target = await service.createCharacter({ name: '死锁角色' })
    const other = await service.createCharacter({ name: '其他角色' })

    // 目标卡绑定 4 个会话：2 个孤儿（1 个 stat=undefined，1 个抛 NotFoundError）、1 个宿主已归档、1 个活跃
    await state.saveBinding(defaultBinding('s-orphan-1', target.cardId))
    const orphan = (await state.loadBinding('s-orphan-1'))!
    const story = await state.storyWorkspace(orphan.cardId, orphan.storyId)
    const memory = await story.plain.memory.write({ body: '孤儿剧情的独立记忆' })
    expect((await story.plain.memory.get(memory.id))?.body).toBe('孤儿剧情的独立记忆')
    await state.saveBinding(defaultBinding('s-orphan-2', target.cardId))
    persistedSessions.set('s-orphan-2', 'not-found-error')
    await state.saveBinding(defaultBinding('s-archived', target.cardId))
    persistedSessions.set('s-archived', 'exists')
    archivedHostSessions.push('s-archived')
    await state.saveBinding(defaultBinding('s-active', target.cardId))
    liveSessions.add('s-active')
    persistedSessions.set('s-active', 'exists')

    // 其他角色绑定 + 1 个无法归属的损坏文件 + 1 个明确指向目标卡的损坏文件
    await state.saveBinding(defaultBinding('s-other', other.cardId))
    const unrelatedCorrupt = join(paths.sessions, 'corrupt-unknown.json')
    await writeFile(unrelatedCorrupt, '{broken json', 'utf8')
    const targetCorrupt = join(paths.sessions, 'corrupt-target.json')
    await writeFile(targetCorrupt, JSON.stringify({ sessionId: 's-corrupt-target', cardId: target.cardId, broken: true }), 'utf8')

    // 未收纳时强制删除也必须拒绝
    await expect(service.deleteCharacter({ cardId: target.cardId, force: true })).rejects.toThrow(/不在收纳箱/)

    await service.archiveCharacter({ cardId: target.cardId })

    // 预检准确分类
    const plan = await service.getCharacterDeletePlan({ cardId: target.cardId })
    expect(plan.boundSessionCount).toBe(5)
    expect(plan.orphanSessionCount).toBe(3) // s-orphan-1, s-orphan-2, s-corrupt-target
    expect(plan.archivedSessionCount).toBe(1)
    expect(plan.activeSessionCount).toBe(1)
    expect(plan.corruptBindingCount).toBe(2) // corrupt-unknown.json + corrupt-target.json

    // 普通删除继续拒绝（保持保守安全行为）
    await expect(service.deleteCharacter({
      cardId: target.cardId,
      discardStoryIds: plan.stories.map((s) => s.id),
    })).rejects.toBeInstanceOf(CharacterInUseError)

    // 有进行中楼层时强制删除拒绝，避免删掉正在写入的目录
    state.openFloors.set('s-active', { cardId: target.cardId, storyId: 'story-1', floor: 's-active#t1' })
    const busyPlan = await service.getCharacterDeletePlan({ cardId: target.cardId })
    expect(busyPlan.openFloorSessionCount).toBe(1)
    await expect(service.deleteCharacter({ cardId: target.cardId, force: true })).rejects.toThrow(/正在进行中的生成轮次/)
    state.openFloors.delete('s-active')

    // 执行强制删除
    const deleted = await service.deleteCharacter({ cardId: target.cardId, force: true })
    expect(deleted.deleted).toBe(true)
    expect(deleted.clearedBindingCount).toBe(5)

    // 目标角色目录及全部目标绑定均已清理
    expect(await exists(join(paths.characters, target.cardId))).toBe(false)
    expect(await story.plain.memory.get(memory.id)).toBeNull()
    expect(await state.loadBinding('s-orphan-1')).toBeNull()
    expect(await state.loadBinding('s-orphan-2')).toBeNull()
    expect(await state.loadBinding('s-archived')).toBeNull()
    expect(await state.loadBinding('s-active')).toBeNull()
    expect(await exists(targetCorrupt)).toBe(false)

    // 无关角色的绑定与无法归属的损坏文件完好无损
    expect((await state.loadBinding('s-other'))?.cardId).toBe(other.cardId)
    expect(await exists(unrelatedCorrupt)).toBe(true)
  })

  it('强制删除清掉目标卡的错名副本，不撤销副本所指其它角色的楼层与分支凭据', async () => {
    const target = await service.createCharacter({ name: '待删除' })
    const other = await service.createCharacter({ name: '仍在生成' })
    await state.saveBinding(defaultBinding('session-target', target.cardId))
    await state.saveBinding(defaultBinding('session-other', other.cardId))
    const otherBinding = (await state.loadBinding('session-other'))!
    const otherFloor = { cardId: other.cardId, storyId: otherBinding.storyId, floor: 'session-other#t1' }
    state.openFloors.set('session-other', otherFloor)
    const identity = (id: string) => readHostForkIdentity(paths, {
      id, header: { isSeeded: true }, inheritedEventCount: 0, snapshotEvents: () => [],
    } as unknown as HostForkIdentitySource)
    for (const id of ['session-target', 'session-partial', 'session-other']) {
      await writeHostForkIdentity(paths, id, 'session-parent', [])
      state.currentTurns.set(id, 1)
    }

    // 两个错名文件都明确属于目标卡，其中一个能通过完整 schema 校验。真正的残缺绑定也应清理。
    await writeFile(join(paths.sessions, 'copy.json'), JSON.stringify(defaultBinding('session-other', target.cardId)))
    await writeFile(join(paths.sessions, 'broken-copy.json'), JSON.stringify({ sessionId: 'session-other', cardId: target.cardId }))
    await writeFile(join(paths.sessions, 'session-partial.json'), JSON.stringify({ sessionId: 'session-partial', cardId: target.cardId }))
    await service.archiveCharacter({ cardId: target.cardId })
    const result = await service.deleteCharacter({ cardId: target.cardId, force: true })
    expect(result.clearedBindingCount).toBe(4)
    for (const id of ['session-target', 'session-partial']) {
      expect(state.currentTurns.has(id)).toBe(false)
      expect(await identity(id)).toBeNull()
    }
    expect(await state.loadBinding('session-other')).toEqual(otherBinding)
    expect(state.openFloors.get('session-other')).toEqual(otherFloor)
    expect(state.pendingRuntimeClear.has('session-other')).toBe(false)
    expect(state.currentTurns.get('session-other')).toBe(1)
    expect((await identity('session-other'))?.parentId).toBe('session-parent')
  })

  it('强制删除遵守 cascadeDeleteEmbeddedBook=false，先抢救内嵌世界书再删卡与绑定', async () => {
    settingsRaw = { ...settingsRaw, cascadeDeleteEmbeddedBook: false }
    const target = await service.createCharacter({ name: '含书死锁角色' })
    await service.saveCharacterLorebook({
      cardId: target.cardId,
      json: { name: '珍贵内嵌书', entries: { '0': { uid: 0, key: ['密钥'], content: '绝密设定', constant: false, disable: false, order: 100, position: 0 } } },
      expectedRevision: null,
    })
    await state.saveBinding(defaultBinding('s-orphan-book', target.cardId))
    await service.archiveCharacter({ cardId: target.cardId })

    const res = await service.deleteCharacter({ cardId: target.cardId, force: true })
    expect(res.deleted).toBe(true)
    expect(res.clearedBindingCount).toBe(1)
    expect(res.salvagedLorebook).toBeTruthy()
    expect(await state.loadLorebookJson(res.salvagedLorebook!)).toBeTruthy()
    expect(await state.loadBinding('s-orphan-book')).toBeNull()
  })
})

describe('面板 UI 交互（强制删除二次确认、CSS/世界书编辑、世界书双向绑定）', () => {
  const mounted: ReactTestRenderer[] = []
  let winEvents: EventTarget

  beforeEach(() => {
    setTavernLocale('zh')
    winEvents = new EventTarget()
    vi.stubGlobal('window', {
      addEventListener: winEvents.addEventListener.bind(winEvents),
      removeEventListener: winEvents.removeEventListener.bind(winEvents),
      dispatchEvent: winEvents.dispatchEvent.bind(winEvents),
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    })
  })

  afterEach(async () => {
    while (mounted.length > 0) {
      const renderer = mounted.pop()!
      await act(async () => { renderer.unmount() })
    }
    vi.unstubAllGlobals()
  })

  const flush = async (times = 6) => {
    for (let i = 0; i < times; i++) {
      await act(async () => { await Promise.resolve() })
    }
  }

  it('收纳箱存在孤儿会话阻塞时展示明细并提供二次确认强制删除', async () => {
    const archivedItem: ArchivedCharacterSummary = {
      cardId: 'orphan-card-1',
      name: '卡死角色',
      creator: '',
      tags: [],
      hasAvatar: false,
      hasCharacterBook: false,
      characterBookName: null,
      characterBookEntryCount: 0,
      archivedAt: '2026-01-01T00:00:00.000Z',
    }
    const deletion = Promise.withResolvers<void>()
    const deleteCharacter = vi.fn(async () => {
      await deletion.promise
      return ok({ deleted: true, salvagedLorebook: null, clearedBindingCount: 2 })
    })
    const remote = {
      listCharacters: vi.fn(async () => ok({ items: [] })),
      listArchivedCharacters: vi.fn(async () => ok({ items: [archivedItem] })),
      getCharacterDeletePlan: vi.fn(async () => ok({
        stories: [],
        boundSessionCount: 2,
        corruptBindingCount: 0,
        orphanSessionCount: 2,
        archivedSessionCount: 0,
        activeSessionCount: 0,
      })),
      deleteCharacter,
      getEditorDraft: vi.fn(async () => ok({ draft: null })),
      saveEditorDraft: vi.fn(async () => ok({ saved: true as const })),
      deleteEditorDraft: vi.fn(async () => ok({ deleted: true as const })),
    } as unknown as TavernRemote

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(CharactersSection, { remote }))
    })
    mounted.push(renderer)
    await flush()

    // 切换到收纳箱页签
    const tabs = renderer.root.findByType(Tabs)
    await act(async () => { tabs.props.onChange('archived') })
    await flush()

    // 点击卡片上的永久删除图标按钮
    const delBtn = renderer.root.find((node) => node.type === 'button' && node.props['aria-label'] === t('characters.card.deletePermanently'))
    await act(async () => { delBtn.props.onClick({ stopPropagation: () => {} }) })
    await flush()

    // 首个确认框应展示孤儿绑定说明，普通永久删除按钮禁用，但提供「强制删除…」按钮
    const findDialogByTitle = (title: string) =>
      renderer.root.findAllByType(ConfirmDialog).find((d) => d.props.title === title)!
    const primaryDialog = findDialogByTitle(t('characters.deletePermanently.title'))
    expect(primaryDialog.props.open).toBe(true)
    expect(primaryDialog.props.confirmDisabled).toBe(true)
    expect(textOf(primaryDialog)).toContain('孤儿会话')

    const openForceDialog = async () => {
      const button = primaryDialog.find((node) => node.type === 'button' && textOf(node) === t('characters.deletePermanently.forceAction'))
      await act(async () => { button.props.onClick({ stopPropagation: () => {} }) })
      const dialog = findDialogByTitle(t('characters.forceDelete.title'))
      expect(dialog.props.open).toBe(true)
      return dialog
    }

    // 取消二次确认不发删除请求，回到第一步。再次确认时即使连点也只提交一次。
    const cancelled = await openForceDialog()
    await act(async () => { cancelled.props.onCancel() })
    expect(primaryDialog.props.open).toBe(true)
    const secondaryDialog = await openForceDialog()
    expect(deleteCharacter).not.toHaveBeenCalled()
    await act(async () => {
      secondaryDialog.props.onConfirm()
      secondaryDialog.props.onConfirm()
      secondaryDialog.props.onCancel()
    })
    expect(secondaryDialog.props.open).toBe(true)
    expect(secondaryDialog.props.busy).toBe(true)
    await act(async () => deletion.resolve())

    expect(deleteCharacter).toHaveBeenCalledTimes(1)
    expect(deleteCharacter).toHaveBeenCalledWith({
      cardId: 'orphan-card-1',
      discardStoryIds: [],
      force: true,
    })
  })

  it('角色详情弹窗支持编辑自定义 CSS 与多选绑定世界书并一同保存', async () => {
    const cardId = 'card-ui-css-lore'
    invalidateCharacter(cardId)
    const summary: CharacterSummary = {
      cardId,
      name: '星语者',
      creator: '',
      tags: [],
      hasAvatar: false,
      hasCharacterBook: false,
      characterBookName: null,
      characterBookEntryCount: 0,
      boundLorebookIds: [],
    }
    const detail: CharacterDetail = {
      cardId,
      revision: 'a'.repeat(64),
      name: '星语者',
      description: '观星者',
      personality: '',
      scenario: '',
      firstMes: '晚上好。',
      alternateGreetings: [],
      mesExample: '',
      systemPrompt: '',
      postHistoryInstructions: '',
      creatorNotes: '',
      creator: '',
      characterVersion: '',
      tags: [],
      spec: 'chara_card_v2',
      hasCharacterBook: false,
      characterBookName: null,
      characterBookEntryCount: 0,
      hasAvatar: false,
      depthPrompt: null,
      extensions: {},
      boundLorebookIds: [],
      customCss: '',
    }
    const saveCharacter = vi.fn(async () => ok({ cardId, name: detail.name, revision: 'b'.repeat(64) }))
    const remote = {
      listCharacters: vi.fn(async () => ok({ items: [summary] })),
      listArchivedCharacters: vi.fn(async () => ok({ items: [] })),
      listLorebooks: vi.fn(async () => ok({ items: ['star-atlas', 'magic-codex'] })),
      getCharacterDetail: vi.fn(async () => ok(structuredClone(detail))),
      saveCharacter,
      getEditorDraft: vi.fn(async () => ok({ draft: null })),
      saveEditorDraft: vi.fn(async () => ok({ saved: true as const })),
      deleteEditorDraft: vi.fn(async () => ok({ deleted: true as const })),
    } as unknown as TavernRemote

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(CharactersSection, { remote }))
    })
    mounted.push(renderer)
    await flush()

    // 打开角色详情弹窗
    const openCardBtn = renderer.root.find((node) => node.type === 'button' && node.props.className === 'dsh-tavern-charCardBody')
    await act(async () => { openCardBtn.props.onClick() })
    await flush()

    // 勾选一本世界书
    const loreChip = renderer.root.find((node) => node.type === 'button' && textOf(node) === 'star-atlas')
    await act(async () => { loreChip.props.onClick() })
    await flush()

    // 填写自定义 CSS
    const cssInput = renderer.root.find((node) => node.type === 'textarea' && node.props.spellCheck === false)
    await act(async () => { cssInput.props.onChange({ target: { value: '.star-bg { height: 200px; }' } }) })
    await flush()

    // 保存
    const saveBtn = renderer.root.find((node) => node.type === 'button' && textOf(node) === t('action.save'))
    await act(async () => { saveBtn.props.onClick({ stopPropagation: () => {} }) })
    await flush()

    expect(saveCharacter).toHaveBeenCalledWith(expect.objectContaining({
      cardId,
      boundLorebookIds: ['star-atlas'],
      customCss: '.star-bg { height: 200px; }',
    }))
  })

  it('世界书管理页等待角色列表加载，弹窗多选保存时保留已有绑定', async () => {
    const gate = Promise.withResolvers<void>()
    const setLorebookCharacters = vi.fn(async () => ok({ updated: 1, affectedCardIds: ['c-2'] }))
    const chars: CharacterSummary[] = [
      { cardId: 'c-1', name: '艾琳', creator: '', tags: [], hasAvatar: false, hasCharacterBook: false, characterBookName: null, characterBookEntryCount: 0, boundLorebookIds: ['world-1'] },
      { cardId: 'c-2', name: '莱恩', creator: '', tags: [], hasAvatar: false, hasCharacterBook: false, characterBookName: null, characterBookEntryCount: 0, boundLorebookIds: [] },
    ]
    const remote = {
      listLorebooks: vi.fn(async () => ok({ items: ['world-1'] })),
      listCharacters: vi.fn(async () => { await gate.promise; return ok({ items: chars }) }),
      setLorebookCharacters,
      getEditorDraft: vi.fn(async () => ok({ draft: null })),
      saveEditorDraft: vi.fn(async () => ok({ saved: true as const })),
      deleteEditorDraft: vi.fn(async () => ok({ deleted: true as const })),
    } as unknown as TavernRemote

    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(createElement(LorebooksSection, { remote }))
    })
    mounted.push(renderer)
    await flush()

    // 世界书先到，角色后到。即使加载期间触发回调，也不能用空选择初始化弹窗。
    const bindButton = () => renderer.root.find((node) => node.type === 'button' && node.props['aria-label'] === t('lorebooks.bindCharacters'))
    expect(bindButton().props.disabled).toBe(true)
    await act(async () => { bindButton().props.onClick({ stopPropagation: () => {} }) })
    expect(renderer.root.findAllByProps({ role: 'dialog' })).toHaveLength(0)
    await act(async () => { gate.resolve() })
    await flush()
    expect(bindButton().props.disabled).toBe(false)
    expect(textOf(renderer.root)).toContain('艾琳')

    // 点击「绑定角色卡」图标按钮
    await act(async () => { bindButton().props.onClick({ stopPropagation: () => {} }) })
    await flush()

    // 勾选「莱恩」并保存
    const charChip = renderer.root.find((node) => node.type === 'button' && textOf(node) === '莱恩')
    await act(async () => { charChip.props.onClick() })
    await flush()

    const saveBtn = renderer.root.find((node) => node.type === 'button' && textOf(node) === t('action.save'))
    await act(async () => { saveBtn.props.onClick({ stopPropagation: () => {} }) })
    await flush()

    expect(setLorebookCharacters).toHaveBeenCalledWith({
      name: 'world-1',
      cardIds: ['c-1', 'c-2'],
    })
  })
})
