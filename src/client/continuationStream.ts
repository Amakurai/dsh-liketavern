/** 流式续写展示：只订阅当前宿主公开事件源，隐藏前文机读块的尾段，不改原始消息或变量。 */
import { describeError } from '../core/guards.js'
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import type { SessionEventSource } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { continuationDisplaySources, continuationStreamText } from '../core/continuationDisplay.js'
import { isContinueInstruction } from '../core/dshPrompt.js'
import { isTavernNotice } from '../core/messageSources.js'

const EMPTY_EVENTS:readonly SessionEvent[]=[]
const EMPTY_TURNS:ReadonlySet<number>=new Set()

interface SnapshotContinuationIndex {
  entries: readonly unknown[]
  length: number
  hasMore: boolean
  currentTurn: number | undefined
  events: readonly SessionEvent[]
  continuationTurns: ReadonlySet<number>
  seenTurns: ReadonlySet<number>
  messageSeqs: ReadonlySet<number>
}

// 按事件快照缓存提取后的事件数组与续写回合集合：并发冷加载多条楼层时复用同一数组引用，
// 既命中 continuationDisplay.ts 的 WeakMap 索引，也避免 O(N*M) 重复扫描历史。
const snapshotContinuationCache = new WeakMap<object, SnapshotContinuationIndex>()

function indexSnapshot(snapshot: NonNullable<ReturnType<SessionEventSource['getSnapshot']>>): SnapshotContinuationIndex {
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
    currentTurn,
    events,
    continuationTurns,
    seenTurns,
    messageSeqs,
  }
  snapshotContinuationCache.set(snapshot, built)
  return built
}

function readSnapshotContinuationIndex(source: SessionEventSource): SnapshotContinuationIndex | null {
  const snapshot = source.getSnapshot()
  return snapshot ? indexSnapshot(snapshot) : null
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
  const cacheRef=useRef<{
    source:SessionEventSource|undefined
    revision:number
    hasMore:boolean
    currentTurn:number|undefined
    events:readonly SessionEvent[]
    continuationTurns:ReadonlySet<number>
  }>({source:undefined,revision:-1,hasMore:false,currentTurn:undefined,events:EMPTY_EVENTS,continuationTurns:EMPTY_TURNS})
  const streamState=useMemo(()=>{
    if(!snapshot)return {events:EMPTY_EVENTS,continuationTurns:EMPTY_TURNS}
    const prev=cacheRef.current
    const hasMore=Boolean(snapshot.hasMore)
    if(typeof snapshot.revision==='number'&&snapshot.change){
      if(prev.source===source&&prev.revision===snapshot.revision&&prev.hasMore===hasMore){
        return {events:prev.events,continuationTurns:prev.continuationTurns}
      }
      if(prev.source===source&&snapshot.change.kind==='append'&&prev.revision+1===snapshot.revision&&prev.hasMore===hasMore){
        let added:SessionEvent[]|undefined
        let currentTurn=prev.currentTurn
        let continuationTurns:Set<number>|undefined
        for(const entry of snapshot.change.entries){
          if(entry.type!=='event')continue
          const event=entry.event
          added??=[]
          added.push(event)
          if(event.type==='turn/start'){
            currentTurn=event.data.turn
          }else if(
            currentTurn!==undefined
            &&event.type==='user/message'
            &&(event.surfaceOp===undefined||event.surfaceOp==='append')
          ){
            const content=event.data.content.filter((block)=>block.type==='text').map((block)=>block.text).join('\n')
            if(isTavernNotice(event.data.source)&&isContinueInstruction(content)){
              continuationTurns??=new Set(prev.continuationTurns)
              continuationTurns.add(currentTurn)
            }
          }
        }
        const nextEvents=added?[...prev.events,...added]:prev.events
        const nextTurns=continuationTurns??prev.continuationTurns
        cacheRef.current={source,revision:snapshot.revision,hasMore,currentTurn,events:nextEvents,continuationTurns:nextTurns}
        return {events:nextEvents,continuationTurns:nextTurns}
      }
    }
    const indexed=indexSnapshot(snapshot)
    const sameEvents=prev.source===source
      &&indexed.events.length===prev.events.length
      &&indexed.events.every((event,i)=>event===prev.events[i])
    if(sameEvents){
      cacheRef.current={
        source,
        revision:typeof snapshot.revision==='number'&&snapshot.change?snapshot.revision:-1,
        hasMore,
        currentTurn:indexed.currentTurn,
        events:prev.events,
        continuationTurns:prev.continuationTurns,
      }
      return {events:prev.events,continuationTurns:prev.continuationTurns}
    }
    cacheRef.current={
      source,
      revision:typeof snapshot.revision==='number'&&snapshot.change?snapshot.revision:-1,
      hasMore,
      currentTurn:indexed.currentTurn,
      events:indexed.events,
      continuationTurns:indexed.continuationTurns,
    }
    return {events:indexed.events,continuationTurns:indexed.continuationTurns}
  },[source,snapshot])
  return useMemo(()=>{
    // 当前事件窗口中该回合不含续写通知时直接原样返回，避免非续写流式回复每帧重建索引与扫描文本。
    if(turn===undefined||!source||!streamState.continuationTurns.has(turn))return {text}
    try{return {text:continuationStreamText(streamState.events,turn,seq,text,undefined,{allowHtml})}}
    catch(error){return {text:'',error:describeError(error)}}
  },[streamState.events,streamState.continuationTurns,turn,seq,text,source,allowHtml])
}
