/**
 * 角色工作区管理（plan 3.12.1）。
 *
 * 目录结构：<dataRoot>/<cardId>/{card.json, card.png?, assets/, memory/archive/,
 * state/wal/, journal.md, index.json}。本模块各函数的 dataRoot 形参即角色库目录
 * （<插件数据根>/characters，见 node/paths.ts 与 node/state.ts 的调用方式）。
 * 一切文件写入经 WorkspaceFs（本模块内均为导入期写入，wal 传 null）；
 * 例外：deleteCharacter 的整目录 rm -rf（WorkspaceFs 无递归删除语义）与
 * 角色列举的本层 readdir（WorkspaceFs.list 只列文件、给不出目录名）。
 * 收纳箱只在角色根写 `.archive.json` 原子标记，不搬动工作区：已绑定会话
 * 仍可以按原 cardId/storyId 读取剧情，而新会话的普通列表不再暴露已收纳角色。
 */
import { Buffer } from 'node:buffer'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { CARD_CUSTOM_CSS_FILE } from '../core/cardCss.js'
import { compileCardRegexScripts } from '../core/regex.js'
import { estimateTokens } from '../core/tokenize.js'
import type { CharacterCard } from '../core/types.js'
import { cardToStJson, embedCardInPng, hydrateStoredCard, MAX_STORED_CARD_JSON_BYTES, normalizeBook, serializeStoredCard, stripCardDshTransientFields, withoutEmbeddedCharacterBook } from './card.js'
import { evictHelperStateCache } from './helper.js'
import { evictGreetingDisplayCache } from './greetingDisplay.js'
import { rootIdentity } from './pathIdentity.js'
import { evictTemplateCaches } from './template.js'
import { evictWorldDeltaCache } from './worlddelta.js'
import { WorkspaceFs } from './workspaceFs.js'
import { withWorkspaceLock } from './workspaceLock.js'
import { renameWithRetry } from './rename.js'
import { closeLedger, openLedger, writtenSince } from './writeLedger.js'

export interface CharacterWorkspace {
  cardId: string
  /** 工作区绝对路径：<dataRoot>/<cardId>。 */
  root: string
  card: CharacterCard
}

export interface CharacterSummary {
  cardId: string
  name: string
  /** 共享资产的检索字段；可选以兼容旧宿主列表响应。 */
  creator?: string
  tags?: string[]
  hasAvatar: boolean
  createdAt?: string
  /** 卡内嵌世界书（assets/character-book.json 或 card.characterBook）。 */
  hasCharacterBook: boolean
  characterBookName: string | null
  characterBookEntryCount: number
  /** 角色卡默认绑定的公共库世界书 ID 列表（可选以兼容旧宿主响应）。 */
  boundLorebookIds?: string[]
}

/** 收纳箱中的角色摘要；其它字段与活动角色列表保持一致。 */
export interface ArchivedCharacterSummary extends CharacterSummary {
  archivedAt: string
}

/** 工作区根的收纳标记；不属于剧情状态，不进入 story 快照或 WAL。 */
export interface CharacterArchiveMetadata {
  version: 1
  archivedAt: string
}

export const CHARACTER_ARCHIVE_FILE = '.archive.json'

export interface WorkspaceIndexFile {
  /** 相对工作区根的路径（正斜杠）。 */
  path: string
  /** 一句话摘要：md 取首个非 frontmatter 非空行前 60 字；jsonl 取「N 条变化」；空文件为空串。 */
  summary: string
  tokens: number
}

export interface WorkspaceIndex {
  files: WorkspaceIndexFile[]
  updatedAt: string
}

// ---------------------------------------------------------------------------
// cardId
// ---------------------------------------------------------------------------

/**
 * cardId 必须是 characters/ 下的单层目录名。
 *
 * 不能只拦截 `..`：在 Windows 上 `join(dataRoot, '.')` 会直接指向角色库根目录，
 * 若随后执行递归删除，会把全部角色一并删掉。这里同时拒绝路径分隔符、首尾点与
 * 连续点，保留旧版可能使用的字母、数字、下划线、连字符、中文和中间单点。
 * 另外拒绝 Windows 保留设备名（CON/NUL/COM1…，含带任意扩展段的形态如 CON.card）：
 * RPC 直传这类 id 时 join 会解析为设备路径，后续 mkdir/rm 行为异常。
 */
const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CLOCK\$)$/i
export function isValidCardId(cardId: string): boolean {
  if (WINDOWS_RESERVED_NAME.test(cardId.split('.')[0] ?? '')) return false
  return /^[A-Za-z0-9_一-龥-]+(?:\.[A-Za-z0-9_一-龥-]+)*$/.test(cardId)
}

/** 非法 cardId 统一抛错，供所有会创建/删除工作区句柄的入口复用。 */
export function assertValidCardId(cardId: string): void {
  if (!isValidCardId(cardId)) throw new Error(`非法的角色 ID: ${cardId}`)
}

/** 名称净化：小写，非 [a-z0-9 一-龥] 归并为 '-'，去首尾连字符，限长 24。 */
function sanitizeCardName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/g, '')
}

/** 角色 ID：净化名 + '-' + sha1(name + 随机字节) 前 8 位（同名片互不覆盖）。 */
export function newCardId(name: string): string {
  const base = sanitizeCardName(name) || 'card'
  const suffix = createHash('sha1').update(name).update(randomBytes(8)).digest('hex').slice(0, 8)
  return `${base}-${suffix}`
}

// ---------------------------------------------------------------------------
// 导入 / 列举 / 读取 / 删除
// ---------------------------------------------------------------------------

export interface ImportCardOptions {
  /** 是否落盘卡内嵌世界书；默认 true。跳过时 card.json 里 characterBook 也置空。 */
  importWorldBook?: boolean
}

/**
 * 导入角色卡为独立工作区：建目录结构，落盘 card.json（剔除 pngBytes、保留 raw）、
 * card.png（若有字节）、assets/character-book.json（若有内嵌书且未跳过）、
 * assets/regex-scripts.json（compileCardRegexScripts 编译产物，默认不启用）、
 * journal.md（不存在则建空文件）与初始 index.json。
 */
export async function importCard(dataRoot: string, card: CharacterCard, opts?: ImportCardOptions): Promise<CharacterWorkspace> {
  const importWorldBook = opts?.importWorldBook !== false
  const cleanedBook = importWorldBook ? card : withoutEmbeddedCharacterBook(card)
  const { card: cleanedCard, customCss } = stripCardDshTransientFields(cleanedBook)
  // PNG 本身仍是角色卡数据载体；若原样存 card.png，跳过的世界书会继续留在 chara/ccv3 chunk。
  // 用来源感知清洗后的 raw 重嵌，既保留厂商 envelope/spec_version，又只替换卡数据 chunk；
  // 无 raw 对象时才退回标准导出。无 IEND 的坏图明确拒绝而不泄漏原书。
  const cleanedPngMetadata = typeof cleanedCard.raw === 'object' && cleanedCard.raw !== null && !Array.isArray(cleanedCard.raw)
    ? cleanedCard.raw
    : cardToStJson(cleanedCard)
  const importedCard = !importWorldBook && cleanedCard.pngBytes
    ? { ...cleanedCard, pngBytes: embedCardInPng(cleanedCard.pngBytes, cleanedPngMetadata, cleanedCard.spec) }
    : cleanedCard
  // 先按存储上限序列化：超限的卡在建立任何临时目录前拒绝。
  const { pngBytes, ...cardJson } = importedCard
  const cardText = serializeStoredCard(cardJson)
  const cardId = newCardId(card.name)
  const root = join(dataRoot, cardId)
  // 点号前缀不是合法 cardId，列表和 RPC 均看不到准备中的工作区。
  const staging = join(dataRoot, `.importing-${randomUUID()}`)
  const fs = new WorkspaceFs(staging, null)
  try {
    await fs.ensureDir('assets')
    await fs.ensureDir('memory/archive')
    await fs.ensureDir('state/wal')

    await fs.writeText('card.json', cardText)
    if (pngBytes) await fs.writeBytes('card.png', pngBytes)
    if (customCss) await fs.writeText(CARD_CUSTOM_CSS_FILE, customCss)

    if (importWorldBook && importedCard.characterBook && importedCard.characterBook.entries.length > 0) {
      const book = { name: importedCard.characterBook.name ?? importedCard.name, entries: importedCard.characterBook.entries }
      const bookText = JSON.stringify(book, null, 2) + '\n'
      if (Buffer.byteLength(bookText, 'utf8') > MAX_STORED_CARD_JSON_BYTES) {
        throw new Error(`角色内嵌世界书超过存储上限（${MAX_STORED_CARD_JSON_BYTES / 1024 / 1024}MB），未写入`)
      }
      await fs.writeText('assets/character-book.json', bookText)
    }

    const rules = compileCardRegexScripts(importedCard.regexScripts, cardId)
    await fs.writeText('assets/regex-scripts.json', JSON.stringify(rules, null, 2) + '\n')

    if ((await fs.readText('journal.md')) === null) await fs.writeText('journal.md', '')

    await rebuildIndex(fs, estimateTokens)
    await renameWithRetry(staging, root)

    return {
      cardId,
      root,
      card: importedCard,
    }
  } finally {
    // 只移除本次临时目录；发布成功后它已不存在，永不清理正式角色目录。
    evictIndexCache(staging)
    closeLedger(staging)
    await rm(staging, { recursive: true, force: true })
  }
}

/**
 * 列出全部角色（读各 card.json 的 name 与 card.png 存在性）；损坏目录容错跳过。
 * 只 readdir characters/ 本层、逐目录读 card.json 探测：卡目录约定为单层
 * characters/<cardId>/card.json，递归遍历会把每个角色的 memory/archive/、
 * state/wal/ 整棵走完（数据积累后设置面板打开随之变慢），这里不做任何递归。
 */
async function characterDirectoryIds(dataRoot: string): Promise<string[]> {
  let entries: Dirent[]
  try {
    entries = await readdir(dataRoot, { withFileTypes: true })
  } catch (error) {
    // 角色库目录尚未创建（从未导入过卡）按空列表处理，与旧递归 list 的 ENOENT 口径一致
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  // 排序保持旧实现按 cardId 字典序的观测口径，不依赖 readdir 返回顺序
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter(isValidCardId)
    .sort()
}

/** 读收纳标记；文件损坏时明确报错，不把本应隐藏的角色误当活动角色。 */
export async function readCharacterArchiveMetadata(dataRoot: string, cardId: string): Promise<CharacterArchiveMetadata | null> {
  assertValidCardId(cardId)
  const raw = await new WorkspaceFs(join(dataRoot, cardId), null).readText(CHARACTER_ARCHIVE_FILE)
  if (raw === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`角色 ${cardId} 的收纳标记损坏`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`角色 ${cardId} 的收纳标记损坏`)
  const record = parsed as Record<string, unknown>
  if (record.version !== 1 || typeof record.archivedAt !== 'string' || !record.archivedAt.trim()
    || !Number.isFinite(Date.parse(record.archivedAt))) {
    throw new Error(`角色 ${cardId} 的收纳标记损坏`)
  }
  return { version: 1, archivedAt: record.archivedAt }
}

type FileStat = { mtimeMs: number; size: number }
function sameStat(a: FileStat | null, b: FileStat | null): boolean {
  return a === null || b === null ? a === b : a.mtimeMs === b.mtimeMs && a.size === b.size
}
const cacheRootKey = rootIdentity
const SUMMARY_CONCURRENCY = 16
const MAX_SUMMARY_CACHE = 512
interface CachedCharacterInspect {
  epoch: number
  revision: number
  archiveStat: FileStat | null
  cardStat: FileStat | null
  avatarStat: FileStat | null
  bookStat: FileStat | null
  archiveState: 'none' | 'archived' | 'corrupt'
  archivedAt?: string
  summaryLoaded: boolean
  summary: CharacterSummary | null
}
const characterSummaryCache = new Map<string, CachedCharacterInspect>()

async function mapDirectoryIds<R>(cardIds: readonly string[], worker: (cardId: string) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(cardIds.length)
  let next = 0
  const run = async (): Promise<void> => {
    while (next < cardIds.length) {
      const idx = next++
      results[idx] = await worker(cardIds[idx]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(SUMMARY_CONCURRENCY, cardIds.length) }, run))
  return results
}

function cloneSummary(summary: CharacterSummary | null): CharacterSummary | null {
  return summary
    ? {
        ...summary,
        ...(summary.tags ? { tags: [...summary.tags] } : {}),
        ...(summary.boundLorebookIds ? { boundLorebookIds: [...summary.boundLorebookIds] } : {}),
      }
    : null
}

/** 单次读取列表摘要，供活动列表与收纳箱共用；按磁盘 stat + WriteLedger 缓存避免重复解析大卡。 */
async function inspectCharacterSummary(
  dataRoot: string,
  cardId: string,
  mode: 'active' | 'archived',
): Promise<{ summary: CharacterSummary | null; archivedAt?: string }> {
  const root = join(dataRoot, cardId)
  const key = cacheRootKey(root)
  const fs = new WorkspaceFs(root, null)
  const ledger = openLedger(root)
  const epoch = ledger.epoch
  const revision = ledger.counter
  const watchedPaths = [CHARACTER_ARCHIVE_FILE, 'card.json', 'card.png', 'assets/character-book.json'] as const
  const [archiveStat, cardStat, avatarStat, bookStat] = await fs.statMany(watchedPaths) as [
    FileStat | null,
    FileStat | null,
    FileStat | null,
    FileStat | null,
  ]
  let entry = characterSummaryCache.get(key)
  const valid = Boolean(
    entry &&
    entry.epoch === epoch &&
    !watchedPaths.some((p) => writtenSince(ledger, p, entry!.revision)) &&
    sameStat(entry.archiveStat, archiveStat) &&
    sameStat(entry.cardStat, cardStat) &&
    sameStat(entry.avatarStat, avatarStat) &&
    sameStat(entry.bookStat, bookStat),
  )
  if (!valid) {
    let archiveState: 'none' | 'archived' | 'corrupt' = 'none'
    let archivedAt: string | undefined
    if (archiveStat !== null) {
      try {
        const parsed = await readCharacterArchiveMetadata(dataRoot, cardId)
        if (parsed) {
          archiveState = 'archived'
          archivedAt = parsed.archivedAt
        }
      } catch {
        archiveState = 'corrupt'
      }
    }
    entry = {
      epoch,
      revision,
      archiveStat,
      cardStat,
      avatarStat,
      bookStat,
      archiveState,
      archivedAt,
      summaryLoaded: cardStat === null,
      summary: null,
    }
  }
  const needSummary = mode === 'active' ? entry!.archiveState === 'none' : entry!.archiveState !== 'none'
  if (needSummary && !entry!.summaryLoaded) {
    const ws = cardStat === null ? null : await loadCharacterInternal(dataRoot, cardId, { skipMissingBookFallback: bookStat === null })
    let summary: CharacterSummary | null = null
    if (ws) {
      const bookName = ws.card.characterBook?.name ?? null
      const entryCount = Array.isArray(ws.card.characterBook?.entries) ? ws.card.characterBook!.entries.length : 0
      const boundLorebookIds = ws.card.boundLorebookIds?.length ? [...ws.card.boundLorebookIds] : []
      summary = {
        cardId,
        name: ws.card.name,
        // 旧版/手工维护的 card.json 不保证新摘要字段的形状；元数据异常不能让整张卡从列表消失。
        creator: typeof ws.card.creator === 'string' ? ws.card.creator : '',
        tags: Array.isArray(ws.card.tags) ? ws.card.tags.filter((tag): tag is string => typeof tag === 'string') : [],
        hasAvatar: avatarStat !== null,
        hasCharacterBook: entryCount > 0 || bookStat !== null,
        characterBookName: bookName,
        characterBookEntryCount: entryCount,
        ...(boundLorebookIds.length > 0 ? { boundLorebookIds } : {}),
      }
    }
    entry = { ...entry!, summary, summaryLoaded: true }
  }
  if (ledger.epoch === epoch && !watchedPaths.some((p) => writtenSince(ledger, p, revision))) {
    characterSummaryCache.delete(key)
    characterSummaryCache.set(key, entry!)
    while (characterSummaryCache.size > MAX_SUMMARY_CACHE) {
      const oldest = characterSummaryCache.keys().next().value
      if (oldest === undefined) break
      characterSummaryCache.delete(oldest)
    }
  }
  if (mode === 'active') {
    return { summary: entry!.archiveState === 'none' ? cloneSummary(entry!.summary) : null }
  }
  if (entry!.archiveState === 'none') return { summary: null }
  const resolvedArchivedAt = entry!.archiveState === 'archived'
    ? entry!.archivedAt!
    : new Date(archiveStat!.mtimeMs).toISOString()
  return { summary: cloneSummary(entry!.summary), archivedAt: resolvedArchivedAt }
}

export async function listCharacters(dataRoot: string): Promise<CharacterSummary[]> {
  const cardIds = await characterDirectoryIds(dataRoot)
  // 有界并发读取各角色目录（保持已排序 cardIds 的输出顺序，坏目录独立跳过）。
  const items = await mapDirectoryIds(cardIds, async (cardId): Promise<CharacterSummary | null> => {
    try {
      return (await inspectCharacterSummary(dataRoot, cardId, 'active')).summary
    } catch {
      return null // 坏目录跳过
    }
  })
  return items.filter((item): item is CharacterSummary => item !== null)
}

/**
 * 列出收纳箱角色。标记 JSON 损坏时仍依「文件存在」收纳，并用 mtime 兜底时间：
 * 这样角色不会误回活动库，也不会从两个列表同时消失，用户仍能点击恢复清掉坏标记。
 */
export async function listArchivedCharacters(dataRoot: string): Promise<ArchivedCharacterSummary[]> {
  const cardIds = await characterDirectoryIds(dataRoot)
  const items = await mapDirectoryIds(cardIds, async (cardId): Promise<ArchivedCharacterSummary | null> => {
    try {
      const inspected = await inspectCharacterSummary(dataRoot, cardId, 'archived')
      return inspected.summary && inspected.archivedAt ? { ...inspected.summary, archivedAt: inspected.archivedAt } : null
    } catch {
      return null
    }
  })
  return items.filter((item): item is ArchivedCharacterSummary => item !== null)
}

/** 读取角色工作区；card.json 缺失或损坏返回 null。 */
export async function loadCharacter(dataRoot: string, cardId: string): Promise<CharacterWorkspace | null> {
  return loadCharacterInternal(dataRoot, cardId)
}

async function loadCharacterInternal(
  dataRoot: string,
  cardId: string,
  options?: { skipMissingBookFallback?: boolean },
): Promise<CharacterWorkspace | null> {
  if (!isValidCardId(cardId)) return null
  const root = join(dataRoot, cardId)
  const fs = new WorkspaceFs(root, null)
  const text = await fs.readText('card.json')
  if (text === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  if (typeof record.name !== 'string' || record.name.length === 0) return null
  // pngBytes 不持久化于 card.json（头像字节在 card.png），读回恒为 null
  const card = hydrateStoredCard(record)
  // 旧导入或 card.json 缺 characterBook 时，从落盘的内嵌书补回
  if (!options?.skipMissingBookFallback && (!Array.isArray(card.characterBook?.entries) || card.characterBook.entries.length === 0)) {
    const bookText = await fs.readText('assets/character-book.json')
    if (bookText !== null) {
      try {
        const book = normalizeBook(JSON.parse(bookText) as unknown)
        if (book) card.characterBook = book
      } catch {
        // 坏文件忽略
      }
    }
  }
  return { cardId, root, card }
}

/**
 * 将角色收纳：只原子写入根级标记，不搬动工作区，因此剧情、WAL 和历史绑定仍按
 * 原路径可用。重复收纳保留首次 archivedAt，避免列表顺序因重试抖动。
 */
export async function archiveCharacter(dataRoot: string, cardId: string): Promise<CharacterArchiveMetadata> {
  assertValidCardId(cardId)
  const root = join(dataRoot, cardId)
  return withWorkspaceLock(root, async () => {
    if (!(await loadCharacter(dataRoot, cardId))) throw new Error(`角色 ${cardId} 不存在`)
    const current = await readCharacterArchiveMetadata(dataRoot, cardId)
    if (current) return current
    const metadata: CharacterArchiveMetadata = { version: 1, archivedAt: new Date().toISOString() }
    await new WorkspaceFs(root, null).writeText(CHARACTER_ARCHIVE_FILE, JSON.stringify(metadata, null, 2) + '\n')
    return metadata
  })
}

/** 恢复收纳角色；对已在活动库的角色幂等，不修改任何剧情文件。 */
export async function restoreCharacter(dataRoot: string, cardId: string): Promise<void> {
  assertValidCardId(cardId)
  const root = join(dataRoot, cardId)
  await withWorkspaceLock(root, async () => {
    if (!(await loadCharacter(dataRoot, cardId))) throw new Error(`角色 ${cardId} 不存在`)
    await new WorkspaceFs(root, null).delete(CHARACTER_ARCHIVE_FILE)
  })
}

/** 删除角色工作区整目录（rm -rf；本模块唯一直接使用 node:fs 的位置）。 */
export async function deleteCharacter(dataRoot: string, cardId: string): Promise<void> {
  assertValidCardId(cardId)
  const root = join(dataRoot, cardId)
  await withWorkspaceLock(root, async () => {
    const evict = (): void => {
      closeLedger(root, { prefix: true })
      evictTemplateCaches(root, { prefix: true })
      evictHelperStateCache(root, { prefix: true })
      evictGreetingDisplayCache(root, { prefix: true })
      evictWorldDeltaCache(root, { prefix: true })
      evictIndexCache(root, { prefix: true })
      characterSummaryCache.delete(cacheRootKey(root))
    }
    evict()
    try {
      await rm(root, { recursive: true, force: true })
    } finally {
      evict()
    }
  })
}

// ---------------------------------------------------------------------------
// index.json 维护
// ---------------------------------------------------------------------------

/** md 摘要：跳过 YAML frontmatter 后首个非空行的前 60 字；空文件返回空串。 */
function summarizeMarkdown(content: string): string {
  const lines = content.split('\n')
  let i = 0
  if (lines[0]?.trim() === '---') {
    i = 1
    while (i < lines.length && lines[i]!.trim() !== '---') i++
    i++ // 跳过结束分隔线（无结束线则 i 越界，循环自然为空）
  }
  for (; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (line !== '') return line.slice(0, 60)
  }
  return ''
}

interface CachedIndexEntry {
  mtimeMs: number
  size: number
  revision: number
  summary: string
  tokens: number
}
interface CachedIndexWorkspace {
  epoch: number
  files: Map<string, CachedIndexEntry>
}
const MAX_INDEX_WORKSPACES = 64
const indexCachesByRoot = new Map<string, WeakMap<(text: string) => number, CachedIndexWorkspace>>()

/** 驱逐指定工作区（或角色根下全部子剧情）的 index.json 构建缓存，防止临时草稿挤占活跃剧情槽位。 */
export function evictIndexCache(root: string, options?: { prefix?: boolean }): void {
  const target = cacheRootKey(root)
  indexCachesByRoot.delete(target)
  if (!options?.prefix) return
  const boundary = target.endsWith(sep) ? target : `${target}${sep}`
  for (const key of indexCachesByRoot.keys()) {
    if (key.startsWith(boundary)) indexCachesByRoot.delete(key)
  }
}

function getIndexWorkspaceCache(
  estimator: (text: string) => number,
  root: string,
  epoch: number,
): CachedIndexWorkspace {
  const key = cacheRootKey(root)
  let byEstimator = indexCachesByRoot.get(key)
  if (!byEstimator) {
    byEstimator = new WeakMap()
  } else {
    indexCachesByRoot.delete(key)
  }
  indexCachesByRoot.set(key, byEstimator)
  while (indexCachesByRoot.size > MAX_INDEX_WORKSPACES) {
    const oldest = indexCachesByRoot.keys().next().value
    if (oldest === undefined) break
    indexCachesByRoot.delete(oldest)
  }
  let wsCache = byEstimator.get(estimator)
  if (!wsCache || wsCache.epoch !== epoch) {
    wsCache = { epoch, files: new Map() }
    byEstimator.set(estimator, wsCache)
  }
  return wsCache
}

/**
 * 重建 index.json：扫描 memory/*.md（不含 archive 子目录）、state/world-delta.jsonl 与
 * journal.md，每个文件记录 {path, summary, tokens}（tokens 由注入的估算函数计算）。
 */
export async function rebuildIndex(
  fs: WorkspaceFs,
  estimateTokens: (text: string) => number,
): Promise<void> {
  // 索引是多文件派生视图；扫描到写回必须同占工作区锁，不能让并发编辑插在两者之间。
  await withWorkspaceLock(fs.root, async () => {
    const ledger = openLedger(fs.root)
    const epoch = ledger.epoch
    const revision = ledger.counter
    const wsCache = getIndexWorkspaceCache(estimateTokens, fs.root, epoch)

    // 非递归列举 stat：未改动的记忆文件直接复用摘要与 token，避免每次写一条记忆重读全库。
    const mdStats = (await fs.listStats('memory')).filter((entry) => entry.name.endsWith('.md'))
    const [deltaStat, journalStat] = await Promise.all([
      fs.stat('state/world-delta.jsonl'),
      fs.stat('journal.md'),
    ])

    const activePaths = new Set<string>()
    const missingPaths: string[] = []
    const memSlots = mdStats.map((stat) => {
      const path = `memory/${stat.name}`
      activePaths.add(path)
      const cached = wsCache.files.get(path)
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size && !writtenSince(ledger, path, cached.revision)) {
        return { path, stat, cached, missingIndex: -1 }
      }
      const missingIndex = missingPaths.length
      missingPaths.push(path)
      return { path, stat, cached: undefined, missingIndex }
    })

    const deltaPath = 'state/world-delta.jsonl'
    const cachedDelta = deltaStat ? wsCache.files.get(deltaPath) : undefined
    const deltaHit = Boolean(
      deltaStat && cachedDelta &&
      cachedDelta.mtimeMs === deltaStat.mtimeMs &&
      cachedDelta.size === deltaStat.size &&
      !writtenSince(ledger, deltaPath, cachedDelta.revision),
    )
    if (deltaStat) activePaths.add(deltaPath)

    const journalPath = 'journal.md'
    const cachedJournal = journalStat ? wsCache.files.get(journalPath) : undefined
    const journalHit = Boolean(
      journalStat && cachedJournal &&
      cachedJournal.mtimeMs === journalStat.mtimeMs &&
      cachedJournal.size === journalStat.size &&
      !writtenSince(ledger, journalPath, cachedJournal.revision),
    )
    if (journalStat) activePaths.add(journalPath)

    const [missingContents, delta, journal] = await Promise.all([
      missingPaths.length > 0 ? fs.readTextMany(missingPaths) : Promise.resolve([]),
      deltaStat && !deltaHit ? fs.readText(deltaPath) : Promise.resolve(null),
      journalStat && !journalHit ? fs.readText(journalPath) : Promise.resolve(null),
    ])

    for (const key of [...wsCache.files.keys()]) {
      if (!activePaths.has(key)) wsCache.files.delete(key)
    }

    const files: WorkspaceIndexFile[] = []
    for (const slot of memSlots) {
      if (slot.cached) {
        files.push({ path: slot.path, summary: slot.cached.summary, tokens: slot.cached.tokens })
        continue
      }
      const content = missingContents[slot.missingIndex] ?? null
      if (content === null) continue
      const summary = summarizeMarkdown(content)
      const tokens = estimateTokens(content)
      if (ledger.epoch === epoch && !writtenSince(ledger, slot.path, revision)) {
        wsCache.files.set(slot.path, { mtimeMs: slot.stat.mtimeMs, size: slot.stat.size, revision, summary, tokens })
      }
      files.push({ path: slot.path, summary, tokens })
    }

    if (deltaHit && cachedDelta) {
      files.push({ path: deltaPath, summary: cachedDelta.summary, tokens: cachedDelta.tokens })
    } else if (delta !== null && deltaStat) {
      const count = delta.split('\n').filter((line) => line.trim() !== '').length
      const summary = delta.trim() === '' ? '' : `${count} 条变化`
      const tokens = estimateTokens(delta)
      if (ledger.epoch === epoch && !writtenSince(ledger, deltaPath, revision)) {
        wsCache.files.set(deltaPath, { mtimeMs: deltaStat.mtimeMs, size: deltaStat.size, revision, summary, tokens })
      }
      files.push({ path: deltaPath, summary, tokens })
    }

    if (journalHit && cachedJournal) {
      files.push({ path: journalPath, summary: cachedJournal.summary, tokens: cachedJournal.tokens })
    } else if (journal !== null && journalStat) {
      const summary = summarizeMarkdown(journal)
      const tokens = estimateTokens(journal)
      if (ledger.epoch === epoch && !writtenSince(ledger, journalPath, revision)) {
        wsCache.files.set(journalPath, { mtimeMs: journalStat.mtimeMs, size: journalStat.size, revision, summary, tokens })
      }
      files.push({ path: journalPath, summary, tokens })
    }

    const index: WorkspaceIndex = { files, updatedAt: new Date().toISOString() }
    await fs.writeText('index.json', JSON.stringify(index, null, 2) + '\n')
  })
}
