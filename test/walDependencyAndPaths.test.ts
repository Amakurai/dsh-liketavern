/**
 * WAL 后继依赖判定的方向性与记录路径的可读回性回归：
 * 只有「在被撤销楼层开始前已完成」的写入才能排除，更早完成楼层的同值 before（每轮重写相同定时器、
 * 标志位来回切换）不能阻止撤销最新楼层；旧路径定时器同内容不重复记 WAL；
 * 楼层写入的路径先规范化再记录，模型给出的记忆 id 不能是路径；世界状态坏行不让预检抛原始解析错误。
 * 全部使用临时目录与手写内容，不调用真实模型。
 */
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Wal } from '../src/state/wal.js'
import { WorkspaceFs } from '../src/state/workspaceFs.js'
import { saveTemplateTimers } from '../src/state/template.js'
import { MemoryStore } from '../src/state/memory.js'
import { appendLegacyRecord, patchLegacyAfter } from './legacyWalFactory.js'

let root: string
let wal: Wal
let shared: WorkspaceFs
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tavern-wal-order-'))
  wal = new Wal(join(root, 'state', 'wal'))
  shared = new WorkspaceFs(root, wal)
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** 开一层、写完给定文件、提交；startedAt 单调递增靠真实时钟，间隔一毫秒以上即可。 */
async function turn(floor: string, writes: Record<string, string | null>): Promise<void> {
  await wal.beginFloor(floor)
  const fs = shared.withFloor(floor)
  for (const [path, content] of Object.entries(writes)) {
    if (content === null) await fs.delete(path)
    else await fs.writeText(path, content)
  }
  await wal.commitFloor(floor)
  await new Promise((resolve) => setTimeout(resolve, 2))
}

const TIMERS = 'state/wi-timers/s.json'

it('批量回滚只重建一次索引，合并重复楼层并反映最后撤销的笔记正文', async () => {
  await shared.writeText('journal.md', '初始笔记')
  await turn('s#t1', { 'journal.md': '剧情中的笔记' })
  await turn('s#t2', { 'memory/m1.md': '楼层产生的记忆' })
  await turn('s#t3', { 'state/world-delta.jsonl': '{"id":"d1","content":"楼层变化"}\n' })
  const writes = vi.spyOn(WorkspaceFs.prototype, 'writeText')
  try {
    await wal.rollbackAfter(['missing', 's#t1', 's#t2', 's#t2', 's#t3'], root)
    expect(writes.mock.calls.filter(([path]) => path === 'index.json')).toHaveLength(1)
    expect(JSON.parse((await shared.readText('index.json'))!).files).toEqual([
      expect.objectContaining({ path: 'journal.md', summary: '初始笔记' }),
    ])
  } finally {
    writes.mockRestore()
  }
})

it('批量索引写失败时保留末层恢复屏障，重启后同批重试仅重建索引并完成归档', async () => {
  const memory = new MemoryStore(shared)
  const fact = await memory.write({ body: '原始线索' })
  const active = `memory/${fact.id}.md`
  const archived = `memory/archive/${fact.id}.md`
  const original = await shared.readText(active)
  await memory.mergeBatch([fact], '保留的摘要', 'compress')
  const summary = `memory/${(await memory.list())[0]!.id}.md`
  // 首层操作把原文从归档移回活跃区。撤销后要保留原有摘要，重试时不可重新展开它。
  await turn('s#t1', { [summary]: null, [archived]: null, [active]: original })
  await turn('s#t2', { 'memory/m2.md': '较新的记忆' })
  await shared.writeText('index.json', '{"files":["尚未回滚"]}')
  const floors = ['missing', 's#t1', 's#t2']
  const write = WorkspaceFs.prototype.writeText
  const writes = vi.spyOn(WorkspaceFs.prototype, 'writeText').mockImplementation(async function (this: WorkspaceFs, path, text) {
    if (path === 'index.json') throw new Error('模拟索引写失败')
    await write.call(this, path, text)
  })
  try {
    await expect(wal.rollbackAfter(floors, root)).rejects.toThrow('模拟索引写失败')
    expect(writes.mock.calls.filter(([path]) => path === 'index.json')).toHaveLength(1)
  } finally {
    writes.mockRestore()
  }
  const restarted = new Wal(join(root, 'state/wal'))
  expect(await restarted.recoveringFloors()).toEqual(['s#t1'])
  expect(await shared.readText(summary)).toContain('保留的摘要')
  expect(await shared.readText('memory/m2.md')).toBeNull()
  await expect(shared.writeText('journal.md', '不应允许写入')).rejects.toThrow(/恢复/)
  const result = await restarted.rollbackAfter(floors, root)
  expect(result.skipped).toEqual(['s#t2', 'missing'])
  expect(JSON.parse((await shared.readText('index.json'))!).files).toEqual([
    expect.objectContaining({ path: summary, summary: '保留的摘要' }),
  ])
  expect(await shared.readText(active)).toBeNull()
  expect(await shared.readText(archived)).toBe(original)
  expect(await restarted.recoveringFloors()).toEqual([])
  await restarted.validateRolledBackFloors()
  await shared.writeText('journal.md', '完成后可正常保存')
})

it('批量回滚在正文替换中断时索引反映已完成楼层，同批重试继续处理未完成的正文', async () => {
  await turn('s#t1', { 'memory/m1.md': '较早的记忆' })
  await turn('s#t2', { 'memory/m2.md': '较新的记忆' })
  const floors = ['s#t1', 's#t2']
  const remove = WorkspaceFs.prototype.delete
  const deletes = vi.spyOn(WorkspaceFs.prototype, 'delete').mockImplementation(async function (this: WorkspaceFs, path) {
    if (path === 'memory/m1.md') throw new Error('模拟正文删除失败')
    await remove.call(this, path)
  })
  try {
    await expect(wal.rollbackAfter(floors, root)).rejects.toThrow('模拟正文删除失败')
  } finally {
    deletes.mockRestore()
  }
  expect(JSON.parse((await shared.readText('index.json'))!).files).toEqual([
    expect.objectContaining({ path: 'memory/m1.md', summary: '较早的记忆' }),
  ])
  const restarted = new Wal(join(root, 'state/wal'))
  expect(await restarted.recoveringFloors()).toEqual(['s#t1'])
  await restarted.rollbackAfter(floors, root)
  expect(JSON.parse((await shared.readText('index.json'))!).files).toEqual([])
  expect(await shared.readText('memory/m1.md')).toBeNull()
  expect(await restarted.recoveringFloors()).toEqual([])
})

it('每轮重写相同定时器内容后，仍可只撤销最新楼层', async () => {
  const same = '{"stickyLeft":{},"cooldownLeft":{}}\n'
  await turn('s#t1', { [TIMERS]: same })
  await turn('s#t2', { [TIMERS]: same })
  await turn('s#t3', { [TIMERS]: same, 'journal.md': '第三层笔记' })
  const result = await wal.rollbackAfter(['s#t3'], root)
  expect(result.skipped).toEqual([])
  expect(await shared.readText('journal.md')).toBeNull()
  expect(await shared.readText(TIMERS)).toBe(same)
})

it('文件内容来回切换时，更早楼层的同值 before 不算后继依赖', async () => {
  await turn('s#t1', { 'state/helper.json': 'A' })
  await turn('s#t2', { 'state/helper.json': 'B' })
  await turn('s#t3', { 'state/helper.json': 'A' })
  await wal.rollbackAfter(['s#t3'], root)
  expect(await shared.readText('state/helper.json')).toBe('B')
  await wal.rollbackAfter(['s#t2'], root)
  expect(await shared.readText('state/helper.json')).toBe('A')
  await wal.rollbackAfter(['s#t1'], root)
  expect(await shared.readText('state/helper.json')).toBeNull()
})

it('更晚开始的楼层叠写同一文件时仍拒绝越过它撤销', async () => {
  await turn('s#t1', { 'memory/m1.md': '原文' })
  await turn('s#t2', { 'memory/m1.md': 'A' })
  await turn('other#t1', { 'memory/m1.md': 'B' })
  await expect(wal.rollbackAfter(['s#t2'], root)).rejects.toThrow('后继依赖')
  expect(await shared.readText('memory/m1.md')).toBe('B')
  await wal.rollbackAfter(['s#t2', 'other#t1'], root)
  expect(await shared.readText('memory/m1.md')).toBe('原文')
})

it.skipIf(process.platform !== 'win32')('Windows 同文件的大小写别名不能绕过后继依赖保护', async () => {
  await shared.writeText('journal.md', '原文')
  await turn('s#t1', { 'journal.md': '本层事实' })
  await turn('s#t2', { 'JOURNAL.md': '后继修订' })

  await expect(wal.rollbackFloor('s#t1', root)).rejects.toThrow('后继依赖')
  expect(await shared.readText('journal.md')).toBe('后继修订')
  await wal.rollbackAfter(['s#t1', 's#t2'], root)
  expect(await shared.readText('journal.md')).toBe('原文')
})

it('删除后被后继楼层重建的文件也存在依赖，按逆序撤销后恢复删除前原文', async () => {
  await shared.writeText('journal.md', '删除前原文')
  await turn('s#t1', { 'journal.md': null })
  await turn('s#t2', { 'journal.md': '后继楼层重建' })

  await expect(wal.rollbackFloor('s#t1', root)).rejects.toThrow('后继依赖')
  expect(await shared.readText('journal.md')).toBe('后继楼层重建')
  expect((await wal.listFloors()).every((floor) => !floor.rolledBack)).toBe(true)
  await wal.rollbackAfter(['s#t1', 's#t2'], root)
  expect(await shared.readText('journal.md')).toBe('删除前原文')
})

it.each(['legacy', 'text-to-bytes', 'bytes-to-text'] as const)('不同快照编码仍识别相同文件字节的后继依赖：%s', async (mode) => {
  await shared.writeText('journal.md', '原文')
  await wal.beginFloor('s#t1')
  if (mode === 'legacy') {
    await appendLegacyRecord(join(root, 'state', 'wal'), 's#t1', 'journal.md', '原文')
    await shared.writeText('journal.md', '待撤销事实')
    await patchLegacyAfter(join(root, 'state', 'wal'), 's#t1', 'journal.md', '待撤销事实')
  } else if (mode === 'bytes-to-text') {
    await shared.withFloor('s#t1').writeBytes('journal.md', Buffer.from('待撤销事实'))
  } else await shared.withFloor('s#t1').writeText('journal.md', '待撤销事实')
  await wal.commitFloor('s#t1')
  await wal.beginFloor('other#t1')
  if (mode === 'text-to-bytes') await shared.withFloor('other#t1').writeBytes('journal.md', Buffer.from('后续修订'))
  else await shared.withFloor('other#t1').writeText('journal.md', '后续修订')
  await wal.commitFloor('other#t1')

  await expect(wal.rollbackFloor('s#t1', root)).rejects.toThrow('后继依赖')
  expect(await shared.readText('journal.md')).toBe('后续修订')
  await wal.rollbackAfter(['s#t1', 'other#t1'], root)
  expect(await shared.readText('journal.md')).toBe('原文')
})

it.each([false, true])('更早开始但更晚写入的交错楼层仍是后继依赖（已提交：%s）', async (committed) => {
  await wal.beginFloor('other#t1')
  await new Promise((resolve) => setTimeout(resolve, 2))
  await turn('s#t1', { 'journal.md': '待撤销事实' })
  await shared.withFloor('other#t1').writeText('journal.md', '后续修订')
  if (committed) await wal.commitFloor('other#t1')
  await expect(wal.rollbackAfter(['s#t1'], root)).rejects.toThrow('后继依赖')
  expect(await shared.readText('journal.md')).toBe('后续修订')
  await wal.rollbackAfter(['s#t1', 'other#t1'], root)
  expect(await shared.readText('journal.md')).toBeNull()
})

it('更早完成的楼层重新打开并追加写入后仍须检查后继依赖', async () => {
  await turn('other#t1', { 'journal.md': '初始事实' })
  await turn('s#t1', { 'journal.md': '待撤销事实' })
  await wal.reopenFloor('other#t1')
  await shared.withFloor('other#t1').writeText('journal.md', '后续修订')
  await expect(wal.rollbackAfter(['s#t1'], root)).rejects.toThrow('后继依赖')
  expect(await shared.readText('journal.md')).toBe('后续修订')
  await wal.commitFloor('other#t1')
  await expect(wal.rollbackAfter(['s#t1'], root)).rejects.toThrow('后继依赖')
  expect(await shared.readText('journal.md')).toBe('后续修订')
})

it('未迁移会话的定时器内容未变时不写文件、不记 WAL', async () => {
  const timers = { stickyLeft: { 'a:b:1': 2 }, cooldownLeft: {} }
  await wal.beginFloor('s#t1')
  await saveTemplateTimers(shared.withFloor('s#t1'), 's', timers)
  await wal.commitFloor('s#t1')
  await wal.beginFloor('s#t2')
  await saveTemplateTimers(shared.withFloor('s#t2'), 's', structuredClone(timers))
  await wal.commitFloor('s#t2')
  expect(await shared.list('state/wal/s_t2')).toEqual(['meta.json'])
  await wal.beginFloor('s#t3')
  await saveTemplateTimers(shared.withFloor('s#t3'), 's', { stickyLeft: {}, cooldownLeft: {} })
  await wal.commitFloor('s#t3')
  expect(await shared.list('state/wal/s_t3')).toEqual(['meta.json', 'records.jsonl'])
  expect(JSON.parse((await shared.readText(TIMERS))!)).toEqual({ stickyLeft: {}, cooldownLeft: {} })
  await wal.rollbackAfter(['s#t3'], root)
  expect(JSON.parse((await shared.readText(TIMERS))!)).toEqual(timers)
})

it('楼层写入的路径先规范化再记 WAL，带 ./ 或重复斜杠的写入不会让日志无法读回', async () => {
  await wal.beginFloor('s#t1')
  const fs = shared.withFloor('s#t1')
  await fs.writeText('memory/./m-a.md', '甲')
  await fs.writeText('memory//m-b.md', '乙')
  await fs.delete('./memory/m-a.md')
  await wal.commitFloor('s#t1')
  await expect(wal.validateFloor('s#t1')).resolves.toMatchObject({ committed: true })
  await expect(fs.writeText('state/wal/s_t1/records.jsonl', 'x')).rejects.toThrow('无法记录快照')
  await wal.rollbackAfter(['s#t1'], root)
  expect(await shared.readText('memory/m-b.md')).toBeNull()
})

it('模型给出的记忆 id 只能是单个文件名段：路径式 id 视为不存在，归档来源不能借 id 改写', async () => {
  await wal.beginFloor('s#t1')
  const memory = new MemoryStore(shared.withFloor('s#t1'))
  const entry = await memory.write({ body: '原始事实' })
  await memory.archive([entry.id])
  expect(await shared.readText(`memory/archive/${entry.id}.md`)).not.toBeNull()
  expect(await memory.get(`./${entry.id}`)).toBeNull()
  expect(await memory.update(`archive/${entry.id}`, { body: '篡改' })).toBeNull()
  expect(await memory.delete(`archive/${entry.id}`)).toBe(false)
  expect(await memory.update(`..\\${entry.id}`, { body: '篡改' })).toBeNull()
  expect((await shared.readText(`memory/archive/${entry.id}.md`))!).toContain('原始事实')
  await wal.commitFloor('s#t1')
  await expect(wal.validateFloor('s#t1')).resolves.toMatchObject({ committed: true })
})

it('世界状态文件夹带无法解析的行时，预检仍按 id 判断重叠而不抛原始解析错误', async () => {
  const delta = 'state/world-delta.jsonl'
  await turn('s#t1', { [delta]: '{"id":"d1","content":"甲"}\n' })
  await turn('s#t2', { [delta]: '{"id":"d1","content":"甲"}\n损坏的一行\n{"id":"d2","content":"乙"}\n' })
  await turn('s#t3', { [delta]: '{"id":"d1","content":"甲"}\n损坏的一行\n{"id":"d2","content":"乙改"}\n' })
  await wal.rollbackAfter(['s#t3'], root)
  expect(await shared.readText(delta)).toBe('{"id":"d1","content":"甲"}\n损坏的一行\n{"id":"d2","content":"乙"}\n')
})

it.each(['text', 'bytes'] as const)('世界状态中插入其它条目不掩盖同一 id 的后继依赖（%s）', async encoding => {
  const path = 'state/world-delta.jsonl'
  const fact = '{"id":"d1","content":"本层事实"}\n'
  const manual = '{"id":"d2","content":"人工事实"}\n'
  const revoked = '{"id":"d1","content":"本层事实","revoked":true}\n'
  await turn('s#t1', { [path]: fact })
  await shared.writeText(path, fact + manual)
  await wal.beginFloor('s#t2')
  if (encoding === 'bytes') await shared.withFloor('s#t2').writeBytes(path, Buffer.from(revoked + manual))
  else await shared.withFloor('s#t2').writeText(path, revoked + manual)
  await wal.commitFloor('s#t2')

  await expect(wal.rollbackFloor('s#t1', root)).rejects.toThrow('后继依赖')
  expect(await shared.readText(path)).toBe(revoked + manual)
  expect((await wal.listFloors()).every(floor => !floor.rolledBack)).toBe(true)
  await wal.rollbackAfter(['s#t1', 's#t2'], root)
  expect(await shared.readText(path)).toBe(manual)
})

it('批量回滚传入反序楼层时在预检阶段拒绝，不先撤销较旧楼层破坏恢复链', async () => {
  await turn('s#t1', { 'journal.md': '第一层' })
  await turn('s#t2', { 'journal.md': '第二层' })
  await expect(wal.rollbackAfter(['s#t2', 's#t1'], root)).rejects.toThrow('后继依赖')
  expect(await shared.readText('journal.md')).toBe('第二层')
  expect((await wal.listFloors()).every(floor => !floor.rolledBack)).toBe(true)
  await wal.rollbackAfter(['s#t1', 's#t2'], root)
  expect(await shared.readText('journal.md')).toBeNull()
})

it('同毫秒连续提交与开层来回切换文件值时，单调时钟不误判旧层为后继依赖且支持同毫秒重复回滚', async () => {
  await shared.writeText('flag.txt', 'A')
  await wal.beginFloor('s#t1')
  await shared.withFloor('s#t1').writeText('flag.txt', 'B')
  await wal.commitFloor('s#t1')
  await wal.beginFloor('s#t2')
  await shared.withFloor('s#t2').writeText('flag.txt', 'A')
  await wal.commitFloor('s#t2')
  await wal.rollbackFloor('s#t2', root)
  expect(await shared.readText('flag.txt')).toBe('B')
  await wal.beginFloor('s#t2')
  await shared.withFloor('s#t2').writeText('flag.txt', 'A')
  await wal.commitFloor('s#t2')
  await wal.rollbackFloor('s#t2', root)
  expect(await shared.readText('flag.txt')).toBe('B')
})

it('系统时钟回拨时回滚未开始的空楼层，补写的开层与回滚时间仍晚于已提交楼层', async () => {
  await turn('s#t1', { 'journal.md': '第一层' })
  const committed = JSON.parse(await readFile(join(root, 'state', 'wal', 's_t1', 'meta.json'), 'utf8')) as { committedAt: string }
  // 开层在写元数据前中断只留下空目录；回滚它时没有元数据可读，只能补写时间。
  await mkdir(join(root, 'state', 'wal', 's_t2'))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse(committed.committedAt) - 3_600_000)
  try { await wal.rollbackFloor('s#t2', root) } finally { vi.useRealTimers() }
  const archived = (await readdir(join(root, 'state', 'wal'))).find(name => name.startsWith('s_t2.rolled-back-'))
  expect(archived).toBeDefined()
  const meta = JSON.parse(await readFile(join(root, 'state', 'wal', archived!, 'meta.json'), 'utf8')) as { startedAt: string; rolledBackAt: string }
  expect(Date.parse(meta.startedAt)).toBeGreaterThan(Date.parse(committed.committedAt))
  expect(Date.parse(meta.rolledBackAt)).toBeGreaterThan(Date.parse(meta.startedAt))
  expect(await shared.readText('journal.md')).toBe('第一层')
})

it('世界状态同一 id 经人工修订后不再依赖原楼层，回滚保留人工内容', async () => {
  const path = 'state/world-delta.jsonl'
  const original = '{"id":"d1","content":"模型事实"}\n'
  const manual = '{"id":"d1","content":"人工修订"}\n'
  const next = '{"id":"d1","content":"后继修订"}\n'
  await turn('s#t1', { [path]: original })
  await shared.writeText(path, manual)
  await turn('s#t2', { [path]: next })
  await wal.rollbackFloor('s#t1', root)
  expect(await shared.readText(path)).toBe(next)
  await wal.rollbackFloor('s#t2', root)
  expect(await shared.readText(path)).toBe(manual)
})

