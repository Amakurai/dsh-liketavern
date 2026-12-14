/** 角色卡导入预检、编辑、删除计划与头像读取。头像缓存由宿主服务持有，删除失败也清除旧条目。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence'
import { inspectCharacterCompatibility } from '../../core/characterCompatibility.js'
import { MAX_CARD_PNG_BASE64_CHARS, MAX_CARD_PNG_BYTES } from '../../core/cardLimits.js'
import { parseJsonCard, parsePngCard } from '../../state/card.js'
import { characterEditRevision } from '../../state/characterRevision.js'
import { FloorError } from '../floors.js'
import { characterPromptName } from '../../core/characterData.js'
import { CharacterArchivedError, type CharacterDeleteSessionStatus, type TavernState } from '../state.js'
import type { TavernMethodResults, TavernMethodRequests } from '../../remote.js'
import { optionalService, type GuardHost } from '../hostCompat.js'

export type AvatarCache = Map<string, { fingerprint: string; dataUrl: string | null }>

/** 头像缓存条数上限：卡删除/再导入会产生新 cardId，旧条目无人主动清，超上限淘汰最旧（只多一次重读，无正确性影响）。 */
const AVATAR_CACHE_MAX = 32

export async function listCharacters(state: TavernState): Promise<TavernMethodResults['listCharacters']> {
  return { items: await state.listCharacters() }
}

export async function listArchivedCharacters(state: TavernState): Promise<TavernMethodResults['listArchivedCharacters']> {
  return { items: await state.listArchivedCharacters() }
}

export async function archiveCharacter(state: TavernState, request: TavernMethodRequests['archiveCharacter']): Promise<TavernMethodResults['archiveCharacter']> {
  await state.archiveCharacter(request.cardId)
  return { archived: true }
}

export async function restoreCharacter(state: TavernState, request: TavernMethodRequests['restoreCharacter']): Promise<TavernMethodResults['restoreCharacter']> {
  await state.restoreCharacter(request.cardId)
  return { restored: true }
}

/** JSON 卡上传上限（与 state/card 的 8M UTF-16 码元紧凑 JSON 对应最多 24 MiB UTF-8），阻止解码/parse 前分配超大载荷。 */
const MAX_CARD_JSON_UPLOAD_BYTES = 24 * 1024 * 1024
const MAX_CARD_JSON_UPLOAD_BASE64_CHARS = Math.ceil(MAX_CARD_JSON_UPLOAD_BYTES / 3) * 4

/** 读取前端之外的调用也先守住 PNG/JSON 编码体积；不能等 Buffer 分配或 JSON.parse 完成后才拒绝。 */
function decodeCharacterUpload(request: { name: string; dataBase64: string }): Buffer {
  if (/\.png$/i.test(request.name)) {
    if (request.dataBase64.length > MAX_CARD_PNG_BASE64_CHARS) {
      throw new FloorError('invalid-card', `PNG 角色卡超过大小上限（${MAX_CARD_PNG_BYTES / 1024 / 1024}MiB）`)
    }
    return Buffer.from(request.dataBase64, 'base64')
  }
  if (request.dataBase64.length > MAX_CARD_JSON_UPLOAD_BASE64_CHARS) {
    throw new FloorError('invalid-card', `JSON 角色卡超过大小上限（${MAX_CARD_JSON_UPLOAD_BYTES / 1024 / 1024}MiB）`)
  }
  const bytes = Buffer.from(request.dataBase64, 'base64')
  if (bytes.byteLength > MAX_CARD_JSON_UPLOAD_BYTES) {
    throw new FloorError('invalid-card', `JSON 角色卡超过大小上限（${MAX_CARD_JSON_UPLOAD_BYTES / 1024 / 1024}MiB）`)
  }
  return bytes
}

export async function inspectCharacter(request: TavernMethodRequests['inspectCharacter']): Promise<TavernMethodResults['inspectCharacter']> {
  try {
    const bytes = decodeCharacterUpload(request)
    const card = /\.png$/i.test(request.name)
      ? parsePngCard(bytes)
      : parseJsonCard(JSON.parse(new TextDecoder().decode(bytes)) as unknown)
    const bookEntries = card.characterBook?.entries
    const entryCount = Array.isArray(bookEntries) ? bookEntries.length : 0
    return {
      name: card.name,
      hasAvatar: Boolean(card.pngBytes && card.pngBytes.length > 0),
      hasCharacterBook: entryCount > 0,
      characterBookName: card.characterBook?.name ?? null,
      entryCount,
      compatibility: inspectCharacterCompatibility(card),
    }
  } catch (error) {
    throw new FloorError('invalid-card', error instanceof Error ? error.message : String(error))
  }
}

export async function importCharacter(state: TavernState, request: TavernMethodRequests['importCharacter']): Promise<TavernMethodResults['importCharacter']> {
  const bytes = decodeCharacterUpload(request)
  const ws = await state.importCharacter(request.name, bytes, { importWorldBook: request.importWorldBook !== false })
  return { cardId: ws.cardId, name: ws.card.name }
}

export async function getCharacterDeletePlan(ctx: Context, state: TavernState, request: TavernMethodRequests['getCharacterDeletePlan']): Promise<TavernMethodResults['getCharacterDeletePlan']> {
  const host = ctx as unknown as GuardHost
  const sessions = optionalService<{ get?(id: Session['id']): Session | undefined }>(host, 'sessions')
    ?? (ctx as unknown as { sessions?: { get?(id: Session['id']): Session | undefined } }).sessions
  const persistence = optionalService<{ stat?(id: string): Promise<unknown> }>(host, 'sessionPersistence')
  const workspaceRegistry = optionalService<{ archivedSessionIds?: readonly string[] }>(host, 'workspaceRegistry')
  const archivedSet = new Set<string>(workspaceRegistry?.archivedSessionIds ?? [])
  const canProbe = Boolean(persistence && typeof persistence.stat === 'function')
  const classifySession = canProbe
    ? async (sessionId: string): Promise<CharacterDeleteSessionStatus> => {
        const live = sessions?.get?.(sessionId as Session['id'])
        let exists = Boolean(live)
        if (!exists && persistence?.stat) {
          try {
            exists = (await persistence.stat(sessionId)) !== undefined
          } catch (err) {
            const notFound = err instanceof SessionPersistenceNotFoundError
              || (err as { name?: unknown } | undefined)?.name === 'SessionPersistenceNotFoundError'
              || (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
            if (notFound) exists = false
            else return 'unknown'
          }
        }
        if (!exists) return 'orphan'
        return archivedSet.has(sessionId) ? 'archived' : 'active'
      }
    : undefined
  return state.characterDeletePlan(request.cardId, classifySession)
}

export async function deleteCharacter(state: TavernState, avatarCache: AvatarCache, request: TavernMethodRequests['deleteCharacter']): Promise<TavernMethodResults['deleteCharacter']> {
  try {
    const { salvagedLorebook, clearedBindingCount } = await state.deleteCharacter(request.cardId, {
      discardStoryIds: request.discardStoryIds,
      force: request.force,
    })
    return {
      deleted: true,
      salvagedLorebook,
      ...(clearedBindingCount !== undefined ? { clearedBindingCount } : {}),
    }
  } finally {
    const deletedKey = process.platform === 'win32' ? request.cardId.toLowerCase() : request.cardId
    for (const key of [...avatarCache.keys()]) {
      if ((process.platform === 'win32' ? key.toLowerCase() : key) === deletedKey) {
        avatarCache.delete(key)
      }
    }
  }
}

export async function getCharacterDetail(state: TavernState, request: TavernMethodRequests['getCharacterDetail']): Promise<TavernMethodResults['getCharacterDetail']> {
  const ws = await state.loadCharacter(request.cardId)
  if (!ws) throw new FloorError('card-not-found', `角色 ${request.cardId} 不存在`)
  const [handle, customCss] = await Promise.all([
    state.workspace(request.cardId),
    state.loadCharacterCustomCss(request.cardId),
  ])
  const { card } = ws
  return {
    cardId: ws.cardId,
    revision: characterEditRevision(card, customCss),
    name: card.name,
    description: card.description,
    personality: card.personality,
    scenario: card.scenario,
    firstMes: card.firstMes,
    alternateGreetings: card.alternateGreetings,
    mesExample: card.mesExample,
    systemPrompt: card.systemPrompt,
    postHistoryInstructions: card.postHistoryInstructions,
    creatorNotes: card.creatorNotes,
    creator: card.creator,
    characterVersion: card.characterVersion,
    tags: card.tags,
    spec: card.spec,
    hasCharacterBook: card.characterBook !== null,
    characterBookName: card.characterBook?.name ?? null,
    characterBookEntryCount: card.characterBook?.entries.length ?? 0,
    hasAvatar: await handle.fs.exists('card.png'),
    depthPrompt: card.depthPrompt,
    extensions: card.extensions,
    boundLorebookIds: card.boundLorebookIds ? [...card.boundLorebookIds] : [],
    customCss,
    characterName: characterPromptName(card),
  }
}

export async function saveCharacter(state: TavernState, request: TavernMethodRequests['saveCharacter']): Promise<TavernMethodResults['saveCharacter']> {
  try {
    return await state.saveCharacter(request.cardId, {
      name: request.name,
      description: request.description,
      personality: request.personality,
      scenario: request.scenario,
      firstMes: request.firstMes,
      alternateGreetings: request.alternateGreetings,
      mesExample: request.mesExample,
      systemPrompt: request.systemPrompt,
      postHistoryInstructions: request.postHistoryInstructions,
      creatorNotes: request.creatorNotes,
      creator: request.creator,
      characterVersion: request.characterVersion,
      tags: request.tags,
      boundLorebookIds: request.boundLorebookIds,
      customCss: request.customCss,
      depthPrompt: request.depthPrompt,
    }, request.expectedRevision)
  } catch (error) {
    if (error instanceof CharacterArchivedError) throw error
    throw new FloorError('invalid-card', error instanceof Error ? error.message : String(error))
  }
}

export async function createCharacter(state: TavernState, request: TavernMethodRequests['createCharacter']): Promise<TavernMethodResults['createCharacter']> {
  const name = request.name?.trim()
  if (!name) throw new FloorError('invalid-card', '角色名不能为空')
  const ws = await state.createCharacter(name)
  return { cardId: ws.cardId, name: ws.card.name }
}

export async function exportCharacter(state: TavernState, request: TavernMethodRequests['exportCharacter']): Promise<TavernMethodResults['exportCharacter']> {
  try {
    return await state.exportCharacter(request.cardId)
  } catch (error) {
    throw new FloorError('card-not-found', error instanceof Error ? error.message : String(error))
  }
}

export async function getAvatar(state: TavernState, avatarCache: AvatarCache, request: TavernMethodRequests['getAvatar']): Promise<TavernMethodResults['getAvatar']> {
  const charWs = await state.loadCharacter(request.cardId)
  if (!charWs) return { dataUrl: null }
  const ws = await state.workspace(request.cardId)
  // 指纹一致直接回缓存：一次 stat 代替全文读 + Base64 编码（指纹口径见 avatarCache 注释）。
  const info = await ws.fs.stat('card.png')
  const fingerprint = info ? `${info.mtimeMs}:${info.size}` : 'missing'
  const cacheKey = process.platform === 'win32' ? request.cardId.toLowerCase() : request.cardId
  const cached = avatarCache.get(cacheKey)
  if (cached && cached.fingerprint === fingerprint) {
    avatarCache.delete(cacheKey)
    avatarCache.set(cacheKey, cached)
    return { dataUrl: cached.dataUrl }
  }
  const bytes = info ? await ws.fs.readBytes('card.png') : null
  const dataUrl = bytes ? `data:image/png;base64,${Buffer.from(bytes).toString('base64')}` : null
  if (avatarCache.size >= AVATAR_CACHE_MAX && !avatarCache.has(cacheKey)) {
    const oldest = avatarCache.keys().next().value
    if (oldest !== undefined) avatarCache.delete(oldest)
  }
  avatarCache.delete(cacheKey)
  avatarCache.set(cacheKey, { fingerprint, dataUrl })
  return { dataUrl }
}
