/** 流式续写展示：只订阅当前宿主公开事件源，隐藏前文机读块的尾段，不改原始消息或变量。 */
import { describeError } from '../core/guards.js'
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import type { SessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { continuationDisplaySources, continuationStreamText } from '../core/continuationDisplay.js'
import { isContinueInstruction } from '../core/dshPrompt.js'
import { isTavernNotice } from '../core/messageSources.js'

const EMPTY_EVENTS:readonly SessionEvent[]=[]

interface SnapshotContinuationIndex {
  entries: readonly unknown[]
  length: number
  hasMore: boolean
  events: readonly SessionEvent[]
  continuationTurns: ReadonlySet<number>
  seenTurns: ReadonlySet<number>
  messageSeqs: ReadonlySet<number>
}

// 按事件快照缓存提取后的事件数组与续写回合集合：并发冷加载多条楼层时复用同一数组引用，
// 既命中 continuationDisplay.ts 的 WeakMap 索引，也避免 O(N*M) 重复扫描历史。
const snapshotContinuationCache = new WeakMap<object, SnapshotContinuationIndex>()

function readSnapshotContinuationIndex(source: SessionEventSource): SnapshotContinuationIndex | null {
  const snapshot = source.getSnapshot()
  if (!snapshot) return null
  const entries = snapshot.entries
  const hasMore = Boolean(snapshot.hasMore)
  const cached = snapshotContinuationCache.get(snapshot)
  if (cached && cached.entries === entries && cached.length === entries.length && cached.hasMore === hasMore) return cached
  const events: SessionEvent[] = []
  const continuationTurns = new Set<number>()
  const seenTurns = new Set<number>()
  const messageSeqs = new Set<number>()
  let currentTurn: number | undefined
  for (const entry of entries) {
    if (entry.type !== 'event') continue
    const event = entry.event
    events.push(event)
    if (event.type === 'turn/start') {
      currentTurn = event.data.turn
      seenTurns.add(currentTurn)
    } else if (
      currentTurn !== undefined
      && event.type === 'user/message'
      && (event.surfaceOp === undefined || event.surfaceOp === 'append')
    ) {
      const content = event.data.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n')
      if (isTavernNotice(event.data.source) && isContinueInstruction(content)) {
        continuationTurns.add(currentTurn)
      }
    } else if (
      event.type === 'assistant/message'
      && (event.surfaceOp === undefined || event.surfaceOp === 'append')
      && event.data.message.content.some((block) => block.type === 'text' && block.text.trim().length > 0)
    ) {
      messageSeqs.add(event.seq)
    }
  }
  const built: SnapshotContinuationIndex = {
    entries,
    length: entries.length,
    hasMore,
    events,
    continuationTurns,
    seenTurns,
    messageSeqs,
  }
  snapshotContinuationCache.set(snapshot, built)
  return built
}

/** 检查当前会话事件快照中该楼层是否属于续写回合，避免冷加载阶段用 plainReadyFallback 闪现截断尾段。 */
export function isContinuationTurnInSource(
  source: SessionEventSource | undefined,
  turn: number | undefined,
  seq: number | undefined,
  text: string,
): boolean {
  if (!source || turn === undefined) return false
  const index = readSnapshotContinuationIndex(source)
  if (!index || (index.events.length === 0 && !index.hasMore)) return false
  if (index.hasMore && !index.seenTurns.has(turn)) return true
  if (!index.continuationTurns.has(turn)) return false
  if (seq === undefined || index.hasMore || !index.messageSeqs.has(seq)) return true
  try {
    return continuationDisplaySources(index.events, seq, text).length > 0
  } catch {
    return true
  }
}

export function useContinuationStream(
  source:SessionEventSource|undefined,
  turn:number|undefined,
  seq:number|undefined,
  text:string,
  allowHtml=true,
){
  const subscribe=useCallback((listener:()=>void)=>source?.subscribe(listener)??(()=>{}),[source])
  const read=useCallback(()=>source?.getSnapshot(),[source])
  const snapshot=useSyncExternalStore(subscribe,read,read)
  const cacheRef=useRef<{source:SessionEventSource|undefined;revision:number;events:readonly SessionEvent[]}>({source:undefined,revision:-1,events:EMPTY_EVENTS})
  const events=useMemo(()=>{
    if(!snapshot)return EMPTY_EVENTS
    const prev=cacheRef.current
    if(typeof snapshot.revision==='number'&&snapshot.change){
      if(prev.source===source&&prev.revision===snapshot.revision)return prev.events
      if(prev.source===source&&snapshot.change.kind==='append'&&prev.revision+1===snapshot.revision){
        let added:SessionEvent[]|undefined
        for(const entry of snapshot.change.entries){
          if(entry.type==='event'){
            added??=[]
            added.push(entry.event)
          }
        }
        const next=added?[...prev.events,...added]:prev.events
        cacheRef.current={source,revision:snapshot.revision,events:next}
        return next
      }
    }
    let count=0,matchesPrev=true
    for(const entry of snapshot.entries){
      if(entry.type!=='event')continue
      if(matchesPrev&&(count>=prev.events.length||prev.events[count]!==entry.event))matchesPrev=false
      count++
    }
    if(matchesPrev&&count===prev.events.length){
      if(typeof snapshot.revision==='number'&&snapshot.change)cacheRef.current={source,revision:snapshot.revision,events:prev.events}
      return prev.events
    }
    const next:SessionEvent[]=[]
    for(const entry of snapshot.entries)if(entry.type==='event')next.push(entry.event)
    cacheRef.current={source,revision:typeof snapshot.revision==='number'&&snapshot.change?snapshot.revision:-1,events:next}
    return next
  },[source,snapshot])
  return useMemo(()=>{
    if(turn===undefined||!source)return {text}
    try{return {text:continuationStreamText(events,turn,seq,text,undefined,{allowHtml})}}
    catch(error){return {text:'',error:describeError(error)}}
  },[events,turn,seq,text,source,allowHtml])
}
