/** 剧情面板的聊天世界书、笔记、记忆、变化层与恢复游标。故事目标始终取自同一请求。 */
import { estimateTokens } from '../../core/tokenize.js'
import type { MemoryEntry } from '../../core/types.js'
import { exportLorebook, mergeDeltasForExport } from '../../state/lorebook.js'
import { rebuildIndex } from '../../state/workspace.js'
import { jsonEditRevision } from '../../state/characterRevision.js'
import { FloorError } from '../floors.js'
import { type TavernState } from '../state.js'
import type { TavernMethodResults, TavernMethodRequests } from '../../remote.js'
import { withWorkspaceLock } from '../../state/workspaceLock.js'

type PanelWorkspace = Awaited<ReturnType<TavernState['plainWorkspace']>>
type StoryTarget = TavernMethodRequests['getMemories']

function missingCard(cardId: string): FloorError {
  return new FloorError('card-not-found', `角色 ${cardId} 不存在`)
}

/** 仅用于面板手动修改记忆与变化层。双锁内复核归属，使用无楼层句柄，禁止复活已删除的目录。 */
function editStory<T>(state: TavernState, { cardId, storyId }: StoryTarget, edit: (ws: PanelWorkspace) => Promise<T>) {
  return state.withPanelWorkspaceLock(cardId, storyId, edit, () => missingCard(cardId))
}

/** 删除或归并后只有该剧情的两项预算都恢复正常，才清掉后续 idle 的压缩任务。 */
async function clearSatisfiedCompression(state: TavernState, target: StoryTarget, ws: PanelWorkspace) {
  const key = target.storyId ?? target.cardId
  if (!state.pendingMemoryCompress.has(key)) return
  const stats = await ws.memory.stats()
  const { maxEntries, maxTokens } = state.config.memory
  if (stats.count <= maxEntries && stats.tokens <= maxTokens) state.pendingMemoryCompress.delete(key)
}

export async function getChatLorebook(state: TavernState, request: TavernMethodRequests['getChatLorebook']): Promise<TavernMethodResults['getChatLorebook']> {
  if ((await state.loadCharacter(request.cardId)) === null) {
    throw missingCard(request.cardId)
  }
  const json = await state.getChatLorebook(request.cardId, request.storyId)
  return { json, revision: jsonEditRevision(json) }
}

export async function saveChatLorebook(state: TavernState, request: TavernMethodRequests['saveChatLorebook']): Promise<TavernMethodResults['saveChatLorebook']> {
  if ((await state.loadCharacter(request.cardId)) === null) {
    throw missingCard(request.cardId)
  }
  const revision = await state.saveChatLorebook(
    request.cardId,
    request.json,
    request.storyId,
    request.expectedRevision ?? jsonEditRevision({ entries: {} }),
    () => missingCard(request.cardId),
  )
  return { saved: true, revision }
}

export async function getJournal(state: TavernState, request: TavernMethodRequests['getJournal']): Promise<TavernMethodResults['getJournal']> {
  if ((await state.loadCharacter(request.cardId)) === null) {
    throw missingCard(request.cardId)
  }
  const text = await state.getJournal(request.cardId, request.storyId)
  return { text, revision: jsonEditRevision(text) }
}

export async function saveJournal(state: TavernState, request: TavernMethodRequests['saveJournal']): Promise<TavernMethodResults['saveJournal']> {
  const revision = await state.saveJournal(
    request.cardId,
    request.text,
    request.storyId,
    request.expectedRevision ?? null,
    () => missingCard(request.cardId),
  )
  return { saved: true, revision }
}

// ── 记忆 ─────────────────────────────────────────────────────────────────

export async function listStories(state: TavernState, request: TavernMethodRequests['listStories']): Promise<TavernMethodResults['listStories']> {
  return { items: await state.listStories(request.cardId) }
}

export async function getMemories(state: TavernState, request: TavernMethodRequests['getMemories']): Promise<TavernMethodResults['getMemories']> {
  const ws = await state.storyWorkspace(request.cardId, request.storyId)
  return { items: await ws.memory.list() }
}

export async function saveMemory(state: TavernState, request: TavernMethodRequests['saveMemory']): Promise<TavernMethodResults['saveMemory']> {
  return editStory(state, request, async (ws) => {
    let entry: MemoryEntry | null
    if (request.id) {
      entry = await ws.memory.update(
        request.id,
        { body: request.body, tags: request.tags, keys: request.keys },
        { listMode: 'replace' },
      )
      if (!entry) throw new FloorError('memory-not-found', `记忆 ${request.id} 不存在`)
    } else {
      entry = await ws.memory.write({ body: request.body, tags: request.tags, keys: request.keys })
    }
    await rebuildIndex(ws.fs, estimateTokens)
    return { id: entry.id }
  })
}

export async function deleteMemory(state: TavernState, request: TavernMethodRequests['deleteMemory']): Promise<TavernMethodResults['deleteMemory']> {
  return editStory(state, request, async (ws) => {
    const deleted = await ws.memory.delete(request.id)
    if (deleted) {
      await rebuildIndex(ws.fs, estimateTokens)
      await clearSatisfiedCompression(state, request, ws)
    }
    return { deleted }
  })
}

export async function getStoryRecovery(state: TavernState, request: TavernMethodRequests['getStoryRecovery']): Promise<TavernMethodResults['getStoryRecovery']> {
  const ws = await state.storyWorkspace(request.cardId, request.storyId)
  return { floors: await ws.wal.recoveringFloors() }
}

/** 恢复反复失败时的受控出口：只删游标与标记，不跳过撤销；调用方仍须重新回退该楼层。 */
export async function resetStoryRecovery(state: TavernState, request: TavernMethodRequests['resetStoryRecovery']): Promise<TavernMethodResults['resetStoryRecovery']> {
  const ws = await state.storyWorkspace(request.cardId, request.storyId)
  return withWorkspaceLock(ws.fs.root, async () => {
    const floors = await ws.wal.recoveringFloors()
    for (const floor of floors) await ws.wal.resetRollbackCursor(floor)
    return { reset: floors }
  })
}

/** 无 LLM 的确定性归并：原文逐条保留，只减少条目数，不宣称减少 token。 */
export async function compressMemories(state: TavernState, request: TavernMethodRequests['compressMemories']): Promise<TavernMethodResults['compressMemories']> {
  return editStory(state, request, async (ws) => {
    const batch = await ws.memory.oldest(state.config.memory.compressBatch)
    if (batch.length < 2) return { merged: 0 }
    const merged = batch.map((b, i) => `${i + 1}. ${b.body}`).join('\n')
    // 顺序与 memoryMaintenance.compressOldestMemories 一致：先落合并条目成功后再归档原条目——
    // 先归档的话，合并写失败会让整批从活跃库消失（丢事实）；反过来写失败批次原样保留可重试，
    // 归档中途失败的最坏结果只是新旧并存，下次压缩把残余再合并一次，有冗余但不丢事实。
    const count = await ws.memory.mergeBatch(batch, merged, 'merge')
    await rebuildIndex(ws.fs, estimateTokens)
    if (count > 0) await clearSatisfiedCompression(state, request, ws)
    return { merged: count }
  })
}

// ── 世界状态 ──────────────────────────────────────────────────────────────

export async function getWorldDeltas(state: TavernState, request: TavernMethodRequests['getWorldDeltas']): Promise<TavernMethodResults['getWorldDeltas']> {
  const ws = await state.storyWorkspace(request.cardId, request.storyId)
  return { items: await ws.deltas.list({ includeRevoked: true }) }
}

export async function revokeWorldDelta(state: TavernState, request: TavernMethodRequests['revokeWorldDelta']): Promise<TavernMethodResults['revokeWorldDelta']> {
  return editStory(state, request, async (ws) => {
    const revoked = await ws.deltas.revoke(request.id)
    if (revoked) await rebuildIndex(ws.fs, estimateTokens)
    return { revoked }
  })
}

export async function addWorldDelta(state: TavernState, request: TavernMethodRequests['addWorldDelta']): Promise<TavernMethodResults['addWorldDelta']> {
  if (!request.content?.trim()) throw new FloorError('invalid-delta', '世界状态内容不能为空')
  return editStory(state, request, async (ws) => {
    const delta = await ws.deltas.append({
      type: request.type,
      ref: request.ref ?? null,
      content: request.content.trim(),
      keys: request.keys ?? [],
      order: request.order ?? 100,
      sourceRange: 'manual',
      expires: null,
    })
    await rebuildIndex(ws.fs, estimateTokens)
    return { id: delta.id }
  })
}

export async function exportMergedLorebook(state: TavernState, request: TavernMethodRequests['exportMergedLorebook']): Promise<TavernMethodResults['exportMergedLorebook']> {
  const charWs = await state.loadCharacter(request.cardId)
  if (!charWs) throw missingCard(request.cardId)
  const [ws, originals] = await Promise.all([
    state.storyWorkspace(request.cardId, request.storyId),
    state.loadCharacterLorebookEntries(request.cardId),
  ])
  const deltas = await ws.deltas.list()
  const merged = mergeDeltasForExport(originals, deltas)
  return { json: exportLorebook(merged, charWs.card.name) }
}
