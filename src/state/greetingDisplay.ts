/**
 * 剧情级开场白展示原稿存储（`stories/<storyId>/state/greeting-display.json`）。
 *
 * 当开启开场白入模净化时，宿主持久 `assistant/message` 写入压缩后的纯文本，以根治首轮
 * Token 爆炸与宿主上下文误压缩；完整展示原稿按 `messageId + promptHash` 强绑定保存在剧情工作区，
 * 供前端展示、酒馆助手历史与 MVU `<initvar>` 无损读取。
 *
 * - 强绑定：宿主消息一旦被编辑/替换，`messageId` 或 `promptHash` 不再匹配，自动失效不覆盖新正文；
 * - 剧情隔离：位于 `stories/<storyId>/state/`，自动随分支快照继承与单会话迁移打包；
 * - 缓存失效：复用 `writeLedger` 变更代数，热路径零重复磁盘 I/O。
 */
import { createHash } from 'node:crypto'
import { sep } from 'node:path'
import { isRecord } from '../core/guards.js'
import { rootIdentity, sameFileStat, type FileStatStamp } from './pathIdentity.js'
import { WorkspaceSizeError, type WorkspaceFs } from './workspaceFs.js'
import { withWorkspaceLock } from './workspaceLock.js'
import { openLedger, writtenSince } from './writeLedger.js'

export const GREETING_DISPLAY_FILE = 'state/greeting-display.json'
/** 与 helper.json 同级保护：单份展示原稿 JSON 不超过 4 MiB。 */
export const MAX_GREETING_DISPLAY_BYTES = 4 * 1024 * 1024

export interface GreetingDisplayRecord {
  version: 1
  /** 宿主日志中对应开场白 `assistant/message` 的稳定 `message.id`。 */
  messageId: string
  /** 写入宿主日志的净化后正文 sha256 摘要。 */
  promptHash: string
  /** 净化前、已完成宏展开的完整展示原稿。 */
  displayText: string
  /** 写入时使用的净化档位。 */
  mode: 'strip-code' | 'plain-text'
  rawChars: number
  promptChars: number
  rawTokensEst: number
  promptTokensEst: number
  placeholderFallback?: boolean
}

export function greetingPromptHash(promptText: string): string {
  return createHash('sha256').update(promptText).digest('hex')
}

export function matchesGreetingDisplay(
  record: GreetingDisplayRecord | null | undefined,
  messageId: string | undefined,
  promptText: string,
): record is GreetingDisplayRecord {
  return Boolean(
    record
    && messageId
    && record.messageId === messageId
    && record.promptHash === greetingPromptHash(promptText),
  )
}

export function parseGreetingDisplayRecord(input: unknown): GreetingDisplayRecord {
  if (!isRecord(input)) throw new Error('开场白展示原稿格式无效：期望对象')
  if (input.version !== 1) throw new Error('开场白展示原稿版本不受支持')
  if (typeof input.messageId !== 'string' || !input.messageId || input.messageId.length > 512) {
    throw new Error('开场白展示原稿 messageId 无效')
  }
  if (typeof input.promptHash !== 'string' || !/^[a-f0-9]{64}$/.test(input.promptHash)) {
    throw new Error('开场白展示原稿 promptHash 无效')
  }
  if (typeof input.displayText !== 'string' || !input.displayText) {
    throw new Error('开场白展示原稿 displayText 无效')
  }
  if (input.mode !== 'strip-code' && input.mode !== 'plain-text') {
    throw new Error('开场白展示原稿 mode 无效')
  }
  const intField = (key: 'rawChars' | 'promptChars' | 'rawTokensEst' | 'promptTokensEst'): number => {
    const val = input[key]
    if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) {
      throw new Error(`开场白展示原稿字段 ${key} 无效`)
    }
    return val
  }
  if (input.placeholderFallback !== undefined && typeof input.placeholderFallback !== 'boolean') {
    throw new Error('开场白展示原稿 placeholderFallback 无效')
  }
  return {
    version: 1,
    messageId: input.messageId,
    promptHash: input.promptHash,
    displayText: input.displayText,
    mode: input.mode,
    rawChars: intField('rawChars'),
    promptChars: intField('promptChars'),
    rawTokensEst: intField('rawTokensEst'),
    promptTokensEst: intField('promptTokensEst'),
    ...(input.placeholderFallback ? { placeholderFallback: true } : {}),
  }
}

const CACHE_MAX = 256
interface CachedGreetingDisplay {
  stat: FileStatStamp | null
  revision: number
  epoch: number
  record: GreetingDisplayRecord | null
}
const cache = new Map<string, CachedGreetingDisplay>()

export function evictGreetingDisplayCache(root: string, options?: { prefix?: boolean }): void {
  const target = rootIdentity(root)
  cache.delete(target)
  if (!options?.prefix) return
  const boundary = target.endsWith(sep) ? target : `${target}${sep}`
  for (const key of cache.keys()) {
    if (key.startsWith(boundary)) cache.delete(key)
  }
}

function setCached(key: string, entry: CachedGreetingDisplay): void {
  cache.delete(key)
  cache.set(key, entry)
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

/** 读取剧情级开场白展示原稿；缺失返回 null，损坏或超限时抛错。 */
export async function loadGreetingDisplay(fs: WorkspaceFs): Promise<GreetingDisplayRecord | null> {
  return withWorkspaceLock(fs.root, async () => {
    const key = rootIdentity(fs.root)
    const ledger = openLedger(fs.root)
    const revision = ledger.counter
    const epoch = ledger.epoch
    const info = await fs.stat(GREETING_DISPLAY_FILE)
    if (info && info.size > MAX_GREETING_DISPLAY_BYTES) {
      throw new Error('开场白展示原稿文件超过 4 MiB 上限')
    }
    const hit = cache.get(key)
    if (
      hit
      && hit.epoch === epoch
      && !writtenSince(ledger, GREETING_DISPLAY_FILE, hit.revision)
      && sameFileStat(hit.stat, info)
    ) {
      setCached(key, hit)
      return hit.record
    }
    if (info === null) {
      if (ledger.epoch === epoch && !writtenSince(ledger, GREETING_DISPLAY_FILE, revision)) {
        setCached(key, { stat: null, revision, epoch, record: null })
      }
      return null
    }
    let read: { text: string; stat: FileStatStamp } | null
    try {
      read = await fs.readTextWithStat(GREETING_DISPLAY_FILE, { maxBytes: MAX_GREETING_DISPLAY_BYTES })
    } catch (error) {
      if (error instanceof WorkspaceSizeError) throw new Error('开场白展示原稿文件超过 4 MiB 上限')
      throw error
    }
    if (read === null) {
      return null
    }
    if (Buffer.byteLength(read.text) > MAX_GREETING_DISPLAY_BYTES) {
      throw new Error('开场白展示原稿文件超过 4 MiB 上限')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(read.text)
    } catch {
      throw new Error('开场白展示原稿 JSON 损坏')
    }
    const record = parseGreetingDisplayRecord(parsed)
    if (sameFileStat(info, read.stat) && ledger.epoch === epoch && !writtenSince(ledger, GREETING_DISPLAY_FILE, revision)) {
      setCached(key, { stat: read.stat, revision: ledger.counter, epoch: ledger.epoch, record })
    }
    return record
  })
}

/** 只读展示/辅助路径的容错读取：损坏时上报告警并回退 null，不阻断整条消息渲染。 */
export async function loadGreetingDisplaySafe(
  fs: WorkspaceFs,
  onCorrupt?: (error: unknown) => void,
): Promise<GreetingDisplayRecord | null> {
  try {
    return await loadGreetingDisplay(fs)
  } catch (error) {
    onCorrupt?.(error)
    return null
  }
}

/** 原子保存剧情级开场白展示原稿。超限时抛错，调用方应回退原文写入或明确报错。 */
export async function saveGreetingDisplay(fs: WorkspaceFs, record: GreetingDisplayRecord): Promise<void> {
  const checked = parseGreetingDisplayRecord(record)
  const serialized = JSON.stringify(checked) + '\n'
  if (Buffer.byteLength(serialized) > MAX_GREETING_DISPLAY_BYTES) {
    throw new Error('开场白展示原稿超过 4 MiB 上限，无法分离存储')
  }
  await withWorkspaceLock(fs.root, async () => {
    const key = rootIdentity(fs.root)
    const ledger = openLedger(fs.root)
    await fs.writeText(GREETING_DISPLAY_FILE, serialized)
    const info = await fs.stat(GREETING_DISPLAY_FILE)
    setCached(key, { stat: info, revision: ledger.counter, epoch: ledger.epoch, record: checked })
  })
}

/** 删除剧情级开场白展示原稿（不存在时静默无操作）。 */
export async function deleteGreetingDisplay(fs: WorkspaceFs): Promise<void> {
  await withWorkspaceLock(fs.root, async () => {
    const key = rootIdentity(fs.root)
    const ledger = openLedger(fs.root)
    await fs.delete(GREETING_DISPLAY_FILE)
    setCached(key, { stat: null, revision: ledger.counter, epoch: ledger.epoch, record: null })
  })
}
