/**
 * Issue #35 需求 2：角色卡与世界书的内嵌/默认绑定功能测试。
 * 覆盖：
 * - resolveCharacterLorebookSelection / defaultBinding / draftWithCard 纯函数规则（单选、多选、与内嵌书共存、与全局默认共存、失效书过滤、换卡与切回恢复）；
 * - 真实文件系统集成：saveCharacter({ boundLorebookIds }) 落盘与列表摘要、乐观锁校验、不破坏 standingRevTags；
 * - 世界书侧双向批量绑定 setLorebookCharacters（多选同步、拒绝已收纳/缺失角色、拒绝不存在的世界书）；
 * - 导入带 ST extensions.world（按 ID 或唯一内部书名）与导出再导入 dsh_tavern.boundLorebookIds 的自动关联；
 * - 新会话 bindingFromDefaults 自动挂载角色卡绑定世界书，并经 loadBoundLoreEntries 实际注入世界书条目。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { resolveCharacterLorebookSelection } from '../src/core/binding.js'
import { bindingFromDefaults, defaultBinding, draftWithCard } from '../src/client/chip.js'
import type { Envelope, TavernRemote } from '../src/client/types.js'
import { TavernConfigSchema, resolveConfig, type TavernConfigRaw, type TavernSettingsScope } from '../src/node/config.js'
import type { TavernPaths } from '../src/node/paths.js'
import { loadBoundLoreEntries } from '../src/node/pipeline.js'
import { TavernService } from '../src/node/service.js'
import { CharacterArchivedError, TavernState } from '../src/node/state.js'
import { cardToStJson } from '../src/state/card.js'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({}))

const ok = <T,>(value: T): Envelope<T> => ({ ok: true, value })

describe('角色卡默认世界书选择与换卡纯函数', () => {
  it('无角色绑定时完整保留全局默认设置', () => {
    const sel = resolveCharacterLorebookSelection(
      { lorebookIds: ['global-a'], characterLorebookId: 'default-main' },
      { hasCharacterBook: false, boundLorebookIds: [] },
    )
    expect(sel).toEqual({
      characterLorebookId: 'default-main',
      useEmbeddedLorebook: undefined,
      characterLorebookIds: undefined,
    })
  })

  it('无内嵌书且全局主书为空时：单选进入主书、多选首本为主书其余为附加书', () => {
    const single = resolveCharacterLorebookSelection(
      { lorebookIds: [], characterLorebookId: '' },
      { hasCharacterBook: false, boundLorebookIds: ['world-a'] },
    )
    expect(single.characterLorebookId).toBe('world-a')
    expect(single.characterLorebookIds).toBeUndefined()

    const multi = resolveCharacterLorebookSelection(
      { lorebookIds: [], characterLorebookId: '' },
      { hasCharacterBook: false, boundLorebookIds: ['world-a', 'world-b', 'world-c', 'world-b'] },
    )
    expect(multi.characterLorebookId).toBe('world-a')
    expect(multi.characterLorebookIds).toEqual(['world-b', 'world-c'])
  })

  it('有内嵌书时保留内嵌主书，并将角色绑定的公共世界书全部挂入附加角色世界书', () => {
    const sel = resolveCharacterLorebookSelection(
      { lorebookIds: ['global-1'], characterLorebookId: '' },
      { hasCharacterBook: true, boundLorebookIds: ['world-a', 'world-b'] },
    )
    expect(sel).toEqual({
      characterLorebookId: null,
      useEmbeddedLorebook: true,
      characterLorebookIds: ['world-a', 'world-b'],
    })
  })

  it('全局默认主书非空且存在时保留全局主书，并将角色绑定书去重并入附加列表', () => {
    const sel = resolveCharacterLorebookSelection(
      { lorebookIds: [], characterLorebookId: 'global-main' },
      { hasCharacterBook: false, boundLorebookIds: ['global-main', 'world-b'] },
      new Set(['global-main', 'world-b']),
    )
    expect(sel.characterLorebookId).toBe('global-main')
    expect(sel.characterLorebookIds).toEqual(['world-b'])
  })

  it('自动过滤已从库中删除的失效世界书 ID', () => {
    const binding = defaultBinding(
      's-1',
      'card-1',
      { cardId: '', presetId: '', personaId: '', lorebookIds: ['g-ok', 'g-deleted'], characterLorebookId: '' },
      { hasCharacterBook: false, boundLorebookIds: ['deleted-book', 'valid-a', 'valid-b'] },
      new Set(['g-ok', 'valid-a', 'valid-b']),
    )
    expect(binding.lorebookIds).toEqual(['g-ok'])
    expect(binding.characterLorebookId).toBe('valid-a')
    expect(binding.characterLorebookIds).toEqual(['valid-b'])
  })

  it('draftWithCard 换到新角色时加载新角色绑定书，切回原已保存角色时恢复原配置', () => {
    const saved = {
      ...defaultBinding('s-1', 'card-a'),
      storyId: 'story-a',
      greetingIndex: 2,
      characterLorebookId: 'book-a',
      characterLorebookIds: ['book-a2'],
      lorebookIds: ['global-x'],
    }
    const available = new Set(['book-a', 'book-a2', 'book-b1', 'book-b2', 'global-x'])

    // A -> B：自动切换为 B 绑定的世界书，保留全局世界书
    const toB = draftWithCard(saved, saved, 'card-b', '角色B', { hasCharacterBook: false, boundLorebookIds: ['book-b1', 'book-b2'] }, undefined, available)
    expect(toB.cardId).toBe('card-b')
    expect(toB.storyId).toBeUndefined()
    expect(toB.greetingIndex).toBe(0)
    expect(toB.characterLorebookId).toBe('book-b1')
    expect(toB.characterLorebookIds).toEqual(['book-b2'])
    expect(toB.lorebookIds).toEqual(['global-x'])

    // B -> A：完整恢复 A 原有剧情、开场白与世界书
    const backToA = draftWithCard(toB, saved, 'card-a', '角色A', { hasCharacterBook: false, boundLorebookIds: [] }, undefined, available)
    expect(backToA.storyId).toBe('story-a')
    expect(backToA.greetingIndex).toBe(2)
    expect(backToA.characterLorebookId).toBe('book-a')
    expect(backToA.characterLorebookIds).toEqual(['book-a2'])
  })
})

describe('角色卡与世界书绑定服务端集成', () => {
  let root: string
  let paths: TavernPaths
  let state: TavernState
  let service: TavernService
  let settingsRaw: TavernConfigRaw

  const makeBookJson = (name: string, keyword: string, content: string) => ({
    name,
    entries: {
      '0': { uid: 0, key: [keyword], content, comment: name, constant: true, disable: false, order: 100, position: 0 },
    },
  })

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tavern-char-lore-'))
    paths = {
      root,
      characters: join(root, 'characters'),
      lorebooks: join(root, 'library', 'lorebooks'),
      presets: join(root, 'library', 'presets'),
      personas: join(root, 'personas'),
      regexDir: join(root, 'regex'),
      sessions: join(root, 'sessions'),
    }
    state = new TavernState(paths, () => resolveConfig(settingsRaw))
    await state.init()
    settingsRaw = (TavernConfigSchema as (input: unknown) => TavernConfigRaw)({})
    const settingsScope = {
      get: () => settingsRaw,
      revision: () => 0,
      update: async (patch: object) => {
        const values = patch as Partial<TavernConfigRaw>
        settingsRaw = { ...settingsRaw, ...values, defaults: { ...settingsRaw.defaults, ...values.defaults } }
      },
    } as unknown as TavernSettingsScope
    const ctx = {
      reflect: { provide: () => {} },
      get: () => undefined,
      sessions: { get: () => undefined },
      agents: { get: () => undefined },
      logger: { warn: () => {}, info: () => {}, error: () => {} },
    } as unknown as Context
    service = new TavernService(ctx, state, settingsScope)
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('角色卡保存多选绑定世界书、列表摘要同步展示且不破坏已有会话 standing 缓存', async () => {
    const b1 = await service.importLorebook({ name: 'magic-rules', json: makeBookJson('魔法法则', '魔法', '火球术消耗 10 MP') })
    const b2 = await service.importLorebook({ name: 'kingdom-map', json: makeBookJson('王国地理', '王国', '北境为永冻苔原') })
    const { cardId } = await service.createCharacter({ name: '艾琳' })

    await service.setSessionBinding({
      binding: defaultBinding('s-old', cardId),
    })
    const oldBinding = (await state.loadBinding('s-old'))!
    const standingBefore = state.standingRevTags(oldBinding)

    const detail = await service.getCharacterDetail({ cardId })
    const saved = await service.saveCharacter({
      cardId,
      expectedRevision: detail.revision,
      boundLorebookIds: [b1.name, b2.name],
    })
    expect(saved.revision).not.toBe(detail.revision)
    // 改角色默认绑定世界书不打穿旧会话 standing KV-cache
    expect(state.standingRevTags(oldBinding)).toEqual(standingBefore)

    const summary = (await service.listCharacters({})).items.find((c) => c.cardId === cardId)
    expect(summary?.boundLorebookIds).toEqual([b1.name, b2.name])

    // 模拟前端开启新会话：bindingFromDefaults 自动加载这两本世界书，且管线真实读取到条目
    const mockRemote = {
      getSettings: async () => ok(await service.getSettings({})),
      getCharacterDetail: async (req: { cardId: string }) => ok(await service.getCharacterDetail(req)),
      listLorebooks: async () => ok(await service.listLorebooks({})),
    } as unknown as TavernRemote
    const newBinding = await bindingFromDefaults(mockRemote, 's-new', cardId)
    expect(newBinding.characterLorebookId).toBe(b1.name)
    expect(newBinding.characterLorebookIds).toEqual([b2.name])

    await service.setSessionBinding({ binding: newBinding })
    const persisted = (await state.loadBinding('s-new'))!
    const loaded = await loadBoundLoreEntries(state, persisted)
    const contents = loaded.entries.map((e) => e.content)
    expect(contents).toContain('火球术消耗 10 MP')
    expect(contents).toContain('北境为永冻苔原')
  })

  it('新会话同时读取内嵌书和绑定的公共书，换卡后只读取新卡主书及附加书', async () => {
    const a = await service.createCharacter({ name: '向导' })
    const b = await service.createCharacter({ name: '领航员' })
    await service.saveCharacterLorebook({
      cardId: a.cardId, json: makeBookJson('向导手册', '雪山', '雪山路线'), expectedRevision: null,
    })
    const shared = await service.importLorebook({ name: 'weather', json: makeBookJson('气象', '天气', '季风') })
    const chart = await service.importLorebook({ name: 'chart', json: makeBookJson('海图', '海港', '港口位置') })
    await service.setLorebookCharacters({ name: shared.name, cardIds: [a.cardId, b.cardId] })
    await service.setLorebookCharacters({ name: chart.name, cardIds: [b.cardId] })
    const cards = (await service.listCharacters({})).items
    const remote = {
      getSettings: async () => ok(await service.getSettings({})),
      listLorebooks: async () => ok(await service.listLorebooks({})),
    } as unknown as TavernRemote
    const sessionId = 's-switch'
    const fresh = await bindingFromDefaults(remote, sessionId, a.cardId, cards.find(c => c.cardId === a.cardId))
    await service.setSessionBinding({ binding: fresh })
    const saved = (await state.loadBinding(sessionId))!
    expect(saved).toMatchObject({ characterLorebookId: null, useEmbeddedLorebook: true, characterLorebookIds: [shared.name] })
    expect((await loadBoundLoreEntries(state, saved)).entries.map(entry => entry.content)).toEqual(['雪山路线', '季风'])

    const next = draftWithCard(saved, saved, b.cardId, b.name, cards.find(c => c.cardId === b.cardId))
    await service.setSessionBinding({ binding: next })
    const switched = (await state.loadBinding(sessionId))!
    expect(switched.storyId).not.toBe(saved.storyId)
    expect(switched).toMatchObject({ characterLorebookId: shared.name, characterLorebookIds: [chart.name] })
    expect((await loadBoundLoreEntries(state, switched)).entries.map(entry => entry.content)).toEqual(['季风', '港口位置'])
  })

  it('世界书管理侧 setLorebookCharacters 支持多选双向绑定与解绑，并拒绝已收纳角色', async () => {
    const book = await service.importLorebook({ name: 'shared-lore', json: makeBookJson('共享设定', '设定', '共享世界观') })
    const c1 = await service.createCharacter({ name: '角色一' })
    const c2 = await service.createCharacter({ name: '角色二' })
    const cArchived = await service.createCharacter({ name: '收纳角色' })
    await service.archiveCharacter({ cardId: cArchived.cardId })

    // 同时绑定到 c1 和 c2
    const r1 = await service.setLorebookCharacters({ name: book.name, cardIds: [c1.cardId, c2.cardId] })
    expect(r1.updated).toBe(2)
    expect((await service.getCharacterDetail({ cardId: c1.cardId })).boundLorebookIds).toEqual([book.name])
    expect((await service.getCharacterDetail({ cardId: c2.cardId })).boundLorebookIds).toEqual([book.name])

    // 仅保留 c2：c1 自动解绑，c2 保持不变（只更新 1 张卡）
    const r2 = await service.setLorebookCharacters({ name: book.name, cardIds: [c2.cardId] })
    expect(r2.updated).toBe(1)
    expect(r2.affectedCardIds).toEqual([c1.cardId])
    expect((await service.getCharacterDetail({ cardId: c1.cardId })).boundLorebookIds).toEqual([])
    expect((await service.getCharacterDetail({ cardId: c2.cardId })).boundLorebookIds).toEqual([book.name])

    // 尝试绑定已收纳角色或不存在的世界书：明确拒绝
    await expect(service.setLorebookCharacters({ name: book.name, cardIds: [cArchived.cardId] })).rejects.toBeInstanceOf(CharacterArchivedError)
    await expect(service.setLorebookCharacters({ name: 'nonexistent-book', cardIds: [c1.cardId] })).rejects.toThrow(/不存在/)
  })

  it('导入携带 ST extensions.world 的角色卡自动关联库中匹配的世界书，并支持导出再导入往返', async () => {
    const importedBook = await service.importLorebook({
      name: 'elven-chronicles',
      json: makeBookJson('精灵编年史', '精灵', '古老的精灵森林'),
    })
    const stCard = {
      spec: 'chara_card_v2',
      spec_version: '2.0',
      data: {
        name: '林风',
        description: '精灵游侠',
        first_mes: '你好，旅人。',
        extensions: {
          world: '精灵编年史',
        },
      },
    }
    const imported = await service.importCharacter({
      name: 'linfeng.json',
      dataBase64: Buffer.from(JSON.stringify(stCard), 'utf8').toString('base64'),
    })
    expect((await service.getCharacterDetail({ cardId: imported.cardId })).boundLorebookIds).toEqual([importedBook.name])

    // 导出并重新导入：保持完整的多世界书绑定
    const extraBook = await service.importLorebook({ name: 'extra-lore', json: makeBookJson('补充书', '补充', '额外内容') })
    const d1 = await service.getCharacterDetail({ cardId: imported.cardId })
    await service.saveCharacter({ cardId: imported.cardId, expectedRevision: d1.revision, boundLorebookIds: [importedBook.name, extraBook.name] })
    const exported = await service.exportCharacter({ cardId: imported.cardId })
    const roundTripped = await service.importCharacter({
      name: 'roundtrip.json',
      dataBase64: Buffer.from(JSON.stringify(exported.json), 'utf8').toString('base64'),
    })
    expect((await service.getCharacterDetail({ cardId: roundTripped.cardId })).boundLorebookIds).toEqual([importedBook.name, extraBook.name])
  })

  it('换绑和清空后，JSON 与 PNG 往返都不会重新挂载原卡 extensions.world 指向的书', async () => {
    const oldBook = await service.importLorebook({ name: 'old-book', json: makeBookJson('原书', '旧', '旧设定') })
    const newBook = await service.importLorebook({ name: 'new-book', json: makeBookJson('新书', '新', '新设定') })
    const source = {
      spec: 'chara_card_v2', spec_version: '2.0',
      data: { name: '旅人', extensions: { world: oldBook.name, dsh_tavern: { extra: '保留' } } },
    }
    const { cardId } = await service.importCharacter({
      name: 'traveler.json', dataBase64: Buffer.from(JSON.stringify(source)).toString('base64'),
    })
    expect((await service.getCharacterDetail({ cardId })).boundLorebookIds).toEqual([oldBook.name])
    for (const boundLorebookIds of [[newBook.name], []]) {
      const detail = await service.getCharacterDetail({ cardId })
      await service.saveCharacter({ cardId, expectedRevision: detail.revision, boundLorebookIds })
      const stored = (await state.loadCharacter(cardId))!.card
      // 常规投影与 raw 不携带导出专用的本地绑定元数据。
      expect(cardToStJson(stored)).not.toHaveProperty('data.extensions.dsh_tavern.boundLorebookIds')
      expect(stored.raw).not.toHaveProperty('data.extensions.dsh_tavern.boundLorebookIds')
      const { json, pngBase64 } = await service.exportCharacter({ cardId })
      expect(json).toMatchObject({ data: { extensions: { world: oldBook.name, dsh_tavern: { extra: '保留' } } } })
      for (const request of [
        { name: 'copy.json', dataBase64: Buffer.from(JSON.stringify(json)).toString('base64') },
        { name: 'copy.png', dataBase64: pngBase64 },
      ]) {
        const copy = await service.importCharacter(request)
        expect((await service.getCharacterDetail({ cardId: copy.cardId })).boundLorebookIds).toEqual(boundLorebookIds)
      }
    }
  })
})
