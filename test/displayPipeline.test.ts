/**
 * 展示流水线集成回归。经真实文件系统、模拟宿主会话与单条 worker 核对批次归属、
 * 准备失败、批量计算中断与错误回包。故障只在 worker 调度入口注入。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { Session } from '@deepseek-ai/dsh-session'
import { expandRenderedOutputBatch } from '../src/client/renderBatch.js'
import { TavernService } from '../src/node/service.js'
import { TavernState } from '../src/node/state.js'
import { resolveConfig, TavernConfigSchema, type TavernConfigRaw } from '../src/node/config.js'
import { tavernPaths } from '../src/node/paths.js'
import * as worker from '../src/node/isolated.js'

let home: string
let state: TavernState
let service: TavernService
const sessionId = 'session-display'
const items = [{ text: '北塔：MARK' }, { text: '<%= 42 %>', messageId: 99 }, { text: '南港：MARK' }]

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'tavern-display-plans-'))
  state = new TavernState(tavernPaths(home), () => resolveConfig({}))
  await state.init()
  const session = Session.create(sessionId as Session['id'])
  const ctx = {
    reflect: { provide: () => {} },
    get: () => undefined,
    sessions: { get: (id: string) => id === sessionId ? session : undefined },
  } as unknown as Context
  const settings = (TavernConfigSchema as (input: unknown) => TavernConfigRaw)({})
  service = new TavernService(ctx, state, { get: () => settings, revision: () => 0, update: async () => {} })
  const { cardId } = await service.createCharacter({ name: '守夜人' })
  await service.setSessionBinding({ binding: {
    cardId, sessionId, presetId: null, personaId: null, lorebookIds: [], characterLorebookId: null,
    greetingIndex: 0, interactiveCards: false, helperMvu: false, createdAt: new Date(0).toISOString(),
  } })
  await service.saveRegexRules({ rules: [{
    id: 'sigil', name: '信号', find: '/MARK/g', replace: '灯亮了', enabled: true, scopes: ['output'],
    timing: ['render'], minDepth: null, maxDepth: null, substituteRegex: 0, source: 'user',
  }] })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(home, { recursive: true, force: true })
})

it('批量 worker 中断时只重算有效项，按原顺序还原单条结果，缺少快照的历史 EJS 不执行', async () => {
  const first = await service.renderOutputText({ sessionId, ...items[0]! })
  const last = await service.renderOutputText({ sessionId, ...items[2]! })
  const run = vi.spyOn(worker, 'isolated').mockRejectedValueOnce(new Error('模拟批量 worker 终止'))
  const batch = expandRenderedOutputBatch(await service.renderOutputTexts({ sessionId, items }))
  expect(run.mock.calls.map(([kind]) => kind)).toEqual(['renderBatch', 'render', 'render'])
  expect(batch[0]).toEqual({ ok: true, value: first })
  expect(batch[1]).toMatchObject({ ok: false, error: { message: expect.stringContaining('模板未成功提交') } })
  expect(batch[2]).toEqual({ ok: true, value: last })
  expect([first.text, last.text]).toEqual(['北塔：灯亮了', '南港：灯亮了'])
})

it('批内返回失败、类型不符和缺项都留在原位置，不重复执行已完成的计算', async () => {
  const run = vi.spyOn(worker, 'isolated').mockResolvedValueOnce([
    { ok: false, error: '单项处理失败' },
    { ok: true, kind: 'display', value: { parts: [] } },
    { ok: true, kind: 'render', value: { text: '第三条结果', errors: [], applied: [] } },
  ])
  const batch = await service.renderOutputTexts({ sessionId, items: ['甲', '乙', '丙', '丁'].map(text => ({ text })) })
  expect(run).toHaveBeenCalledOnce()
  expect(batch.items).toMatchObject([
    { ok: false, error: '单项处理失败' },
    { ok: false, error: '展示批次返回类型不匹配' },
    { ok: true, value: { text: '第三条结果' } },
    { ok: false, error: '展示批次返回缺失' },
  ])
})

it('展示净化失败只影响超限的气泡，前后消息照常应用正则且不返回隐藏内容', async () => {
  const run = vi.spyOn(worker, 'isolated')
  const excessive = '<thi'.repeat(20) + '<Analysis/>' + 'nk/>'.repeat(20) + '私密正文'
  const batch = await service.renderOutputTexts({ sessionId, items: [
    { text: '甲 MARK' },
    { text: excessive },
    { text: '乙 MARK<thi<Analysis/>nk>私密正文<div>隐藏卡面</div>' },
  ] })
  expect(run.mock.calls.map(([kind]) => kind)).toEqual(['renderBatch'])
  expect(batch.items).toMatchObject([
    { ok: true, value: { text: '甲 灯亮了' } },
    { ok: false, error: expect.stringContaining('展示机读标签重组次数过多') },
    { ok: true, value: { text: '乙 灯亮了', htmls: [] } },
  ])
  expect(JSON.stringify(batch)).not.toMatch(/私密正文|隐藏卡面/)
})

it('带初始变量的开场白经模板和展示正则处理，保留折叠顺序与隐藏区后的公开台词', async () => {
  const text = [
    '第 <%- z.number().parse(getvar("watch.day")) %> 班，MARK。',
    '<details><summary>交班记录</summary>北塔点灯</details>',
    '&lt;thi</Analysis>nk&gt;隐藏台词<section>隐藏卡面</section>&lt;/think&gt;天亮前再见。',
  ].join('\n')
  const { cardId } = await state.importCharacter('harbor.json', Buffer.from(JSON.stringify({
    spec: 'chara_card_v2', spec_version: '2.0', data: {
      name: '雾港', first_mes: text, extensions: {},
      character_book: { name: '港口记录', entries: [
        { id: 1, keys: ['值班'], comment: '[InitialVariables]', content: 'watch:\n  day: 7', enabled: true, constant: true, insertion_order: 1, extensions: {} },
      ] },
    },
  })), { importWorldBook: true })
  await service.setSessionBinding({ binding: {
    cardId, sessionId, presetId: null, personaId: null, lorebookIds: [], characterLorebookId: null,
    greetingIndex: 0, interactiveCards: true, helperMvu: false, createdAt: new Date(0).toISOString(),
  } })
  const shown = await service.renderOutputText({ sessionId, text })
  expect(shown.parts).toEqual([
    { kind: 'markdown', text: '第 7 班，灯亮了。' },
    { kind: 'html', text: '<details><summary>交班记录</summary>北塔点灯</details>' },
    { kind: 'markdown', text: '天亮前再见。' },
  ])
  expect(JSON.stringify([shown.text, shown.htmls, shown.parts])).not.toMatch(/隐藏台词|隐藏卡面/)
})

it('同批共享只读输入，下一次请求重新取规则，独立预览不提交模板变量', async () => {
  const load = vi.spyOn(state, 'rulesFor')
  const previews = [
    { text: '<% setvar("signal", "亮") %>MARK' },
    { text: '<%- getvar("signal") || "暗" %>' },
  ]
  const batch = await service.renderOutputTexts({ sessionId, items: previews })
  expect(load).toHaveBeenCalledOnce()
  expect(batch.items).toMatchObject([
    { ok: true, value: { text: '灯亮了' } },
    { ok: true, value: { text: '暗' } },
  ])
  const { revision } = await service.listRegexRules({})
  await service.saveRegexRules({ rules: [], expectedRevision: revision })
  const after = await service.renderOutputTexts({ sessionId, items: [{ text: 'MARK' }, previews[1]!] })
  expect(load).toHaveBeenCalledTimes(2)
  expect(after.items).toMatchObject([
    { ok: true, value: { text: 'MARK' } },
    { ok: true, value: { text: '暗' } },
  ])
})

it('运行中会话缺少剧情身份时拒绝渲染，不回落到角色初始工作区', async () => {
  const binding = await state.loadBinding(sessionId)
  if (!binding?.storyId) throw new Error('测试会话缺少剧情')
  vi.spyOn(state, 'loadBinding').mockResolvedValueOnce({ ...binding, storyId: undefined })
  const open = vi.spyOn(state, 'storyWorkspace')
  await expect(service.renderOutputText({ sessionId, text: 'MARK' })).rejects.toThrow('缺少剧情绑定')
  expect(open).not.toHaveBeenCalled()
  expect((await service.renderOutputText({ sessionId, text: 'MARK' })).text).toBe('灯亮了')
  expect(open).toHaveBeenCalledWith(binding.cardId, binding.storyId)
})
