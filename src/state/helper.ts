/** 剧情级酒馆助手状态：完整验证后 CAS 更新，每次写入经过当前楼层 WAL，支持分支和重启。 */
import { sep } from 'node:path'
import { helperChanges, helperRecord, helperScopeKey, helperTable, type HelperScopes, type HelperVariableChange } from '../core/helperRuntime.js'
import {parseHelperSwipes,type HelperSwipeSet} from '../core/helperSwipes.js'
import {parseHelperMvuState,type HelperMvuState} from '../core/helperMvu.js'
import { rootIdentity, sameFileStat, type FileStatStamp } from './pathIdentity.js'
import { WorkspaceSizeError, type WorkspaceFs } from './workspaceFs.js'
import { withWorkspaceLock } from './workspaceLock.js'
import { openLedger, writtenSince } from './writeLedger.js'

export const HELPER_STATE_PATH = 'state/helper.json'
export interface HelperState {scopes:HelperScopes;extras:Record<string,Record<string,unknown>>;swipes?:Record<string,HelperSwipeSet>;mvu?:HelperMvuState}

const MAX_HELPER_CACHE_ROOTS = 64
interface CachedHelperState {
  stat: FileStatStamp | null
  revision: number
  epoch: number
  state: HelperState
}
const helperStateCache = new Map<string, CachedHelperState>()
const helperCacheKey = rootIdentity
function rememberHelperState(key: string, entry: CachedHelperState): void {
  helperStateCache.delete(key)
  helperStateCache.set(key, entry)
  if (helperStateCache.size > MAX_HELPER_CACHE_ROOTS) {
    helperStateCache.delete(helperStateCache.keys().next().value!)
  }
}

export function evictHelperStateCache(root: string, options?: { prefix?: boolean }): void {
  const target = helperCacheKey(root)
  helperStateCache.delete(target)
  if (!options?.prefix) return
  const boundary = target.endsWith(sep) ? target : `${target}${sep}`
  for (const key of helperStateCache.keys()) {
    if (key.startsWith(boundary)) helperStateCache.delete(key)
  }
}

export async function loadHelperState(fs: WorkspaceFs): Promise<HelperState> {
  return withWorkspaceLock(fs.root, async () => {
    const key = helperCacheKey(fs.root)
    const ledger = openLedger(fs.root)
    const revision = ledger.counter
    const epoch = ledger.epoch
    const info = await fs.stat(HELPER_STATE_PATH)
    if (info && info.size > 4 * 1024 * 1024) throw new Error('酒馆助手状态文件超限')
    const cached = helperStateCache.get(key)
    if (
      cached &&
      cached.epoch === epoch &&
      !writtenSince(ledger, HELPER_STATE_PATH, cached.revision) &&
      sameFileStat(cached.stat, info)
    ) {
      rememberHelperState(key, cached)
      return cached.stat === null ? { scopes: {}, extras: {} } : structuredClone(cached.state)
    }
    if (info === null) {
      if (!writtenSince(ledger, HELPER_STATE_PATH, revision) && ledger.epoch === epoch) {
        rememberHelperState(key, { stat: null, revision, epoch, state: { scopes: {}, extras: {} } })
      }
      return { scopes: {}, extras: {} }
    }
    let read: { text: string; stat: FileStatStamp } | null
    try {
      read = await fs.readTextWithStat(HELPER_STATE_PATH, { maxBytes: 4 * 1024 * 1024 })
    } catch (error) {
      if (error instanceof WorkspaceSizeError) throw new Error('酒馆助手状态文件超限')
      throw error
    }
    if (read === null) {
      return { scopes: {}, extras: {} }
    }
    const parsed: unknown = JSON.parse(read.text)
    if (!helperRecord(parsed) || parsed.version !== 1 || !helperRecord(parsed.scopes)) throw new Error('酒馆助手状态文件损坏')
    const scopes = helperTable(parsed.scopes) as HelperScopes
    for (const [key, table] of Object.entries(scopes)) { helperScopeKey(key); helperTable(table) }
    const extras = helperTable(parsed.extras === undefined ? {} : parsed.extras) as HelperState['extras']
    for (const [id, table] of Object.entries(extras)) { if (!id || id.length > 256) throw new Error('消息身份无效'); helperTable(table) }
    const rawSwipes = helperTable(parsed.swipes === undefined ? {} : parsed.swipes), swipes: Record<string, HelperSwipeSet> = {}
    for (const [id, value] of Object.entries(rawSwipes)) { if (!id || id.length > 256) throw new Error('消息身份无效'); swipes[id] = parseHelperSwipes(value) }
    const state: HelperState = { scopes, extras, swipes, ...(parsed.mvu === undefined ? {} : { mvu: parseHelperMvuState(parsed.mvu) }) }
    if (sameFileStat(info, read.stat) && !writtenSince(ledger, HELPER_STATE_PATH, revision) && ledger.epoch === epoch) {
      rememberHelperState(key, { stat: read.stat, revision, epoch, state })
    }
    return structuredClone(state)
  })
}
export async function loadHelperScopes(fs:WorkspaceFs):Promise<HelperScopes>{return (await loadHelperState(fs)).scopes}
export interface SerializedHelperState {
  raw: string
  byteLength: number
  normalized: HelperState
}

/** 验证并序列化酒馆助手状态（含 4 MiB 上限）；调用方可在开启或重开 WAL 楼层前预检，避免超限留下未提交楼层。 */
export function serializeHelperState(state: HelperState): SerializedHelperState {
  const scopes=helperTable(state.scopes),extras=helperTable(state.extras)
  for(const [key,table] of Object.entries(scopes)){helperScopeKey(key);helperTable(table)}
  for(const [id,table] of Object.entries(extras)){if(!id||id.length>256)throw new Error('消息身份无效');helperTable(table)}
  const swipes=helperTable(state.swipes??{}),normalizedSwipes:Record<string,HelperSwipeSet>={}
  for(const [id,value] of Object.entries(swipes)){if(!id||id.length>256)throw new Error('消息身份无效');normalizedSwipes[id]=parseHelperSwipes(value)}
  const serializedSwipes=Object.keys(normalizedSwipes).length?{swipes:normalizedSwipes}:{}
  const normalizedMvu=state.mvu===undefined?undefined:parseHelperMvuState(state.mvu)
  const raw=JSON.stringify({version:1,scopes,...(Object.keys(extras).length?{extras}:{}),...serializedSwipes,...(normalizedMvu===undefined?{}:{mvu:normalizedMvu})})
  const byteLength=Buffer.byteLength(raw)
  if(byteLength>4*1024*1024)throw new Error('酒馆助手状态文件超限')
  const normalized: HelperState = {
    scopes: scopes as HelperScopes,
    extras: extras as HelperState['extras'],
    swipes: normalizedSwipes,
    ...(normalizedMvu === undefined ? {} : { mvu: normalizedMvu }),
  }
  return { raw, byteLength, normalized }
}

/** 同文件保存变量与 extra，整批在一次原子正文替换中生效。 */
export async function saveHelperState(fs:WorkspaceFs,state:HelperState):Promise<void>{
  if(!fs.currentFloor)throw new Error('酒馆助手剧情写入必须绑定楼层')
  const { raw, byteLength, normalized } = serializeHelperState(state)
  await withWorkspaceLock(fs.root, async () => {
    const existingStat=await fs.stat(HELPER_STATE_PATH)
    if(existingStat===null || existingStat.size!==byteLength || await fs.readText(HELPER_STATE_PATH)!==raw){
      try{await fs.writeText(HELPER_STATE_PATH,raw)}
      catch(error){if(await fs.readText(HELPER_STATE_PATH)!==raw)throw error}
    }
    const ledger = openLedger(fs.root)
    const revision = ledger.counter
    const epoch = ledger.epoch
    const afterStat = await fs.stat(HELPER_STATE_PATH)
    if (afterStat !== null && ledger.epoch === epoch && !writtenSince(ledger, HELPER_STATE_PATH, revision)) {
      rememberHelperState(helperCacheKey(fs.root), { stat: afterStat, revision, epoch, state: structuredClone(normalized) })
    }
  })
}
export function applyHelperChanges(scopes: HelperScopes, changes: HelperVariableChange[]): HelperScopes {
  const next = {...scopes}
  for (const change of changes) {
    const previous = JSON.stringify(scopes[change.key] ?? {}), value = JSON.stringify(change.value)
    if (previous !== JSON.stringify(change.before) && previous !== value) throw new Error('酒馆助手变量已被另一卡面修改，请刷新后重试')
    next[change.key] = change.value
  }
  return helperTable(next) as HelperScopes
}
export async function commitHelperChanges(fs: WorkspaceFs, changes: HelperVariableChange[]): Promise<HelperScopes> {
  if (!fs.currentFloor) throw new Error('酒馆助手剧情写入必须绑定楼层')
  return withWorkspaceLock(fs.root, async () => {
    const state=await loadHelperState(fs),next=applyHelperChanges(state.scopes,helperChanges(changes))
    await saveHelperState(fs,{...state,scopes:next})
    return next
  })
}
