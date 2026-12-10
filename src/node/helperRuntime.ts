/** 将酒馆助手状态绑定真实宿主会话；只公开本剧情可见文本，提交不接受任意宿主方法或路径。 */
import {assertHelperMvuWritable,ensureHelperMvuScriptAnchor} from './helperMvu.js'
import {effectiveHelperSwipes,type HelperSwipeSet} from '../core/helperSwipes.js'
import {expandIdentityMacros} from '../core/macros.js'
import {activeGreetingIndex,cardGreetingVariants,isTavernGreetingEvent} from '../core/greetingLog.js'
import {loadGreetingDisplaySafe,matchesGreetingDisplay,type GreetingDisplayRecord} from '../state/greetingDisplay.js'
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { helperJson, helperChanges, helperScopeKey, type HelperDisplayContext, type HelperScopes, type HelperSnapshot, type HelperSnapshotBase } from '../core/helperRuntime.js'
import { isHostInjectedUserMessage, isSyntheticUserText } from '../core/dshPrompt.js'
import { DEFAULT_USER_NAME } from '../core/persona.js'
import { applyHelperChanges, loadHelperState, saveHelperState, serializeHelperState, type HelperState } from '../state/helper.js'
import { loadTemplateGenerationIdentity } from '../state/template.js'
import type { WorkspaceFs } from '../state/workspaceFs.js'
import { withWorkspaceLock } from '../state/workspaceLock.js'
import { findLastEvent, readDisplaySessionEvents } from './sessionEvents.js'
import type { TavernState } from './state.js'
import { enabledHelperLibraries,type HelperScriptAsset,type HelperScriptBundle } from '../core/helperScripts.js'
import { hasNativeMvuEntry } from '../core/cardScript.js'
import type { SessionBinding } from '../core/binding.js'
import type {HelperFrameWriteGuard} from '../core/helperFrame.js'
import { characterPromptName } from '../core/characterData.js'

/**
 * Helper 历史只由不可变宿主事件快照与显示名称派生；一个长会话打开时，前端会并发为
 * 每个历史气泡请求 renderOutputText。若每个请求都重扫完整日志并重算 sha256，会退化成
 * O(消息数²)。这里只缓存最近若干会话的一份派生视图：
 *
 * - live Session 的 snapshotEvents() 通常在 append 后更换引用；兼容桩若原地增长，长度与尾事件也会失效；
 * - 换卡/换剧情/换人设纳入 bindingKey，角色或人设改名再由显示名称失效；
 * - 绑定、工作区、open floor 与 writable 绝不进入缓存，仍在每次读取及剧情锁内复核；
 * - 最多保留 8 个会话，单条历史本身还有 helperHistoryOf 的 4 MiB / 4096 条上限。
 */
const HELPER_HISTORY_CACHE_SESSIONS = 8
type HelperHistory = ReturnType<typeof helperHistoryOf>
interface HelperHistoryCacheEntry {
  events: readonly SessionEvent[]
  eventCount: number
  lastEvent: SessionEvent|undefined
  lastEventSeq: number|undefined
  bindingKey: string
  greetingDisplayKey: string
  charName: string
  userName: string
  history: HelperHistory
  historyRevision: string
  assistantIndexBySeq: ReadonlyMap<number,number>
  indexByIdentity: ReadonlyMap<string,number>
  lastBoundary: {type:'turn/start'|'turn/end';turn:number}|undefined
}
const helperHistoryCaches = new WeakMap<TavernState,Map<string,HelperHistoryCacheEntry>>()

export function cachedHelperHistory(state:TavernState,sessionId:string,events:readonly SessionEvent[],bindingKey:string,names:{char:string;user:string},greetingDisplay?:GreetingDisplayRecord|null):HelperHistoryCacheEntry {
  let cache=helperHistoryCaches.get(state)
  if(!cache){cache=new Map();helperHistoryCaches.set(state,cache)}
  const previous=cache.get(sessionId)
  const lastEvent=events.at(-1)
  const greetingDisplayKey=greetingDisplay?`${greetingDisplay.messageId}\0${greetingDisplay.promptHash}\0${greetingDisplay.rawChars}`:''
  if(previous?.events===events&&previous.eventCount===events.length&&previous.lastEvent===lastEvent&&previous.lastEventSeq===lastEvent?.seq
    &&previous.bindingKey===bindingKey&&previous.greetingDisplayKey===greetingDisplayKey&&previous.charName===names.char&&previous.userName===names.user){
    // Map 的插入顺序兼作 LRU；命中移到末尾，避免活跃长会话被后台查询挤出。
    cache.delete(sessionId);cache.set(sessionId,previous)
    return previous
  }
  const history=helperHistoryOf(events,names,greetingDisplay),assistantIndexBySeq=new Map<number,number>(),indexByIdentity=new Map<string,number>()
  history.forEach((message,index)=>{if(!indexByIdentity.has(message.identity))indexByIdentity.set(message.identity,index);if(message.role==='assistant')assistantIndexBySeq.set(message.seq,index)})
  let lastBoundary:HelperHistoryCacheEntry['lastBoundary']
  for(let index=events.length-1;index>=0;index--){
    const event=events[index]!
    if(event.type==='turn/start'||event.type==='turn/end'){lastBoundary={type:event.type,turn:event.data.turn};break}
  }
  const entry={events,eventCount:events.length,lastEvent,lastEventSeq:lastEvent?.seq,bindingKey,greetingDisplayKey,charName:names.char,userName:names.user,history,
    historyRevision:helperHistoryRevision(history),assistantIndexBySeq,indexByIdentity,lastBoundary} satisfies HelperHistoryCacheEntry
  cache.delete(sessionId);cache.set(sessionId,entry)
  while(cache.size>HELPER_HISTORY_CACHE_SESSIONS)cache.delete(cache.keys().next().value!)
  return entry
}

export function helperHistoryOf(events: readonly SessionEvent[], names: {char:string;user:string}, greetingDisplay?: GreetingDisplayRecord | null) {
  const messages: {seq:number;identity:string;name:string;role:'user'|'assistant';message:string}[] = []
  let bytes = 0
  for (const event of events) {
    if (event.type !== 'user/message' && event.type !== 'assistant/message') continue
    // 摘要替换是模型视图，用户实际见过的 append 原文仍属于聊天历史。
    if ('surfaceOp' in event && event.surfaceOp !== undefined && event.surfaceOp !== 'append') continue
    if (event.type === 'user/message' && isHostInjectedUserMessage(event.data)) continue
    const message = event.type === 'user/message' ? event.data : event.data.message
    const rawText = message.content.filter(block=>block.type==='text').map(block=>block.text).join('\n')
    const text = event.type === 'assistant/message'
      && greetingDisplay
      && isTavernGreetingEvent(event)
      && matchesGreetingDisplay(greetingDisplay, String(message.id), rawText)
      ? greetingDisplay.displayText
      : rawText
    if (!text.trim() || event.type==='user/message' && isSyntheticUserText(text)) continue
    bytes += Buffer.byteLength(text)
    if (messages.length >= 4096 || bytes > 4 * 1024 * 1024) throw new Error('酒馆助手历史超出快照预算，需要分页加载')
    messages.push({seq:event.seq,identity:String(message.id),name:event.type==='user/message'?names.user:names.char,
      role:event.type==='user/message'?'user':'assistant',message:text})
  }
  return messages
}
export function helperHistoryRevision(history:ReturnType<typeof helperHistoryOf>):string{
  return createHash('sha256').update(JSON.stringify(history.map(({seq,identity,message})=>[seq,identity,message]))).digest('hex')
}
/** 仅用于助手显示姓名的容错人设读取：不为剧情归属复核强绑人设健康度，损坏时回退默认名称以免阻塞 MVU 收口与卡面桥。 */
async function resolveHelperPersona(state:TavernState,personaId:string|null) {
  try { return await state.resolvePersona(personaId) }
  catch { return null }
}
/** 不依赖具体消息的剧情历史上下文；绑定、工作区与 writable 每次重新读取，不进入缓存。 */
async function helperHistoryContext(ctx:Context,state:TavernState,sessionId:string,waitForAdoption=true) {
  const binding=await state.loadStoryBinding(sessionId,{waitForAdoption})
  if (!binding?.storyId) throw new Error('会话未绑定可用剧情')
  const [events,card,persona,ws]=await Promise.all([
    readDisplaySessionEvents(ctx,sessionId),
    state.loadCharacter(binding.cardId),
    resolveHelperPersona(state,binding.personaId),
    state.storyWorkspace(binding.cardId,binding.storyId),
  ])
  const greetingDisplay=await loadGreetingDisplaySafe(ws.fs)
  const charName=card?characterPromptName(card.card):'Assistant'
  const userName=persona?.name.trim()||DEFAULT_USER_NAME
  const names={char:card?.card.name??'Assistant',user:userName}
  const bindingKey=`${binding.cardId}\0${binding.storyId}\0${binding.personaId??''}`
  const cached=cachedHelperHistory(state,sessionId,events,bindingKey,names,greetingDisplay)
  const turn=cached.lastBoundary?.type==='turn/end'?cached.lastBoundary.turn:0
  const writable=!state.openFloors.has(sessionId) && cached.lastBoundary?.type!=='turn/start'
  const greetings=card?cardGreetingVariants(card.card.firstMes,card.card.alternateGreetings).map(text=>expandIdentityMacros(text,{char:charName,user:userName})):[]
  return {binding,history:cached.history,historyRevision:cached.historyRevision,indexByIdentity:cached.indexByIdentity,
    assistantIndexBySeq:cached.assistantIndexBySeq,ws,writable,turn,greetings}
}
async function resolveHelperStoryRoot(state:TavernState,sessionId:string,waitForAdoption=true):Promise<string> {
  const binding=await state.loadStoryBinding(sessionId,{waitForAdoption})
  if (!binding?.storyId) throw new Error('会话未绑定可用剧情')
  return (await state.storyWorkspace(binding.cardId,binding.storyId)).fs.root
}
async function helperContext(ctx:Context,state:TavernState,sessionId:string,messageId:number,waitForAdoption=true) {
  const context=await helperHistoryContext(ctx,state,sessionId,waitForAdoption)
  const currentMessageId=context.assistantIndexBySeq.get(messageId)??-1
  if (currentMessageId<0) throw new Error('卡面消息不在当前剧情中')
  return {...context,currentMessageId}
}
function publicScopes(scopes:HelperScopes,indexByIdentity:ReadonlyMap<string,number>):HelperScopes {
  const result:HelperScopes={}
  for(const [key,value] of Object.entries(scopes)) {
    const [type,id]=helperScopeKey(key)
    if(type!=='message') result[key]=value
    else {
      const index=typeof id==='string'?indexByIdentity.get(id):undefined
      if(index!==undefined) result[JSON.stringify(['message',index])]=value
    }
  }
  return result
}
function snapshotMessages(context:Awaited<ReturnType<typeof helperHistoryContext>>,exposed:HelperScopes,extras:HelperState['extras'],swipes:Record<string,HelperSwipeSet>):HelperSnapshot['messages'] {
  return context.history.map((message,index)=>{
    const data=exposed[JSON.stringify(['message',index])]??{},extra=extras[message.identity]??{}
    const initial=index===0&&message.role==='assistant'&&context.greetings.length?{active:activeGreetingIndex(context.binding.greetingIndex,context.greetings.length),pages:context.greetings.map(text=>({message:text,data:{},extra:{}}))}:undefined
    return {message_id:index,name:message.name,role:message.role,is_hidden:false,message:message.message,data,extra,
      swipe:effectiveHelperSwipes({message:message.message,data,extra},swipes[message.identity]??initial)}
  })
}
function snapshot(context:Awaited<ReturnType<typeof helperContext>>,scopes:HelperScopes,extras:HelperState['extras']={},swipes:Record<string,HelperSwipeSet>={}):HelperSnapshot {
  const exposed=publicScopes(scopes,context.indexByIdentity)
  return {storyId:context.binding.storyId!,historyRevision:context.historyRevision,currentMessageId:context.currentMessageId,
    writable:context.writable,scopes:exposed,messages:snapshotMessages(context,exposed,extras,swipes)}
}
/**
 * 同一次展示批次共享的剧情读视图：剧情锁内只读取、校验一次历史与变量，再按消息 seq 派生
 * 各气泡的上下文或快照公共部分。逐条请求时每条都重读变量文件、重建整段消息列表，
 * 长历史首屏会退化为 O(消息数²)。
 */
export interface HelperDisplaySet {
  storyId: string
  context(seq: number): HelperDisplayContext
  /** 仅 withSnapshot=true 且变量读取成功时存在；各气泡只差 currentMessageId，messages/scopes 共用引用。 */
  base?: HelperSnapshotBase
  /** 变量文件损坏时仅令真实 iframe 卡面失败，纯文本与原生折叠仍可使用同一份历史上下文。 */
  snapshotError?: unknown
}
export async function loadHelperDisplaySet(ctx:Context,state:TavernState,sessionId:string,withSnapshot:boolean,expectedStoryId?:string):Promise<HelperDisplaySet> {
  const root=await resolveHelperStoryRoot(state,sessionId)
  return withWorkspaceLock(root,async()=>{
    const current=await helperHistoryContext(ctx,state,sessionId,false)
    if(current.ws.fs.root!==root||expectedStoryId!==undefined&&current.binding.storyId!==expectedStoryId)throw new Error('卡面剧情绑定已经改变')
    let base:HelperSnapshotBase|undefined
    let snapshotError:unknown
    if(withSnapshot){
      try{
        const saved=await loadHelperState(current.ws.fs),exposed=publicScopes(saved.scopes,current.indexByIdentity)
        base={storyId:current.binding.storyId!,historyRevision:current.historyRevision,writable:current.writable,scopes:exposed,
          messages:snapshotMessages(current,exposed,saved.extras,saved.swipes??{})}
      }catch(error){
        snapshotError=error
      }
    }
    return {storyId:current.binding.storyId!,...(base?{base}:{}),...(snapshotError!==undefined?{snapshotError}:{}),context:seq=>{
      const index=current.assistantIndexBySeq.get(seq)??-1,message=current.history[index]
      if(index<0||!message)throw new Error('卡面消息不在当前剧情中')
      return {storyId:current.binding.storyId!,historyRevision:current.historyRevision,currentMessageId:index,currentMessageRole:message.role}
    }}
  })
}
/**
 * 纯文本展示只返回剧情/历史身份与当前消息角色；仍在剧情锁内二次读取，
 * 与完整 HelperSnapshot 保持同一套绑定和历史修订校验，但不读取、复制变量表。
 */
export async function getHelperDisplayContext(ctx:Context,state:TavernState,sessionId:string,messageId:number):Promise<HelperDisplayContext> {
  const root=await resolveHelperStoryRoot(state,sessionId)
  return withWorkspaceLock(root,async()=>{
    const current=await helperContext(ctx,state,sessionId,messageId,false)
    if(current.ws.fs.root!==root)throw new Error('卡面剧情绑定已经改变')
    const message=current.history[current.currentMessageId]
    if(!message)throw new Error('卡面消息不在当前剧情中')
    return {storyId:current.binding.storyId!,historyRevision:current.historyRevision,currentMessageId:current.currentMessageId,currentMessageRole:message.role}
  })
}
export async function getHelperSnapshot(ctx:Context,state:TavernState,sessionId:string,messageId:number,options?:{waitForAdoption?:boolean}):Promise<HelperSnapshot> {
  const root=await resolveHelperStoryRoot(state,sessionId,options?.waitForAdoption??true)
  return withWorkspaceLock(root,async()=>{
    const current=await helperContext(ctx,state,sessionId,messageId,false)
    if(current.ws.fs.root!==root) throw new Error('卡面剧情绑定已经改变')
    const saved=await loadHelperState(current.ws.fs)
    return snapshot(current,saved.scopes,saved.extras,saved.swipes)
  })
}
/** 会话实际加载的三类脚本库。预设被删除或损坏时与 getSessionHelperScripts 同口径：按没有预设脚本处理，不让整个脚本包失败。 */
export async function sessionHelperLibraries(state:TavernState,binding:Pick<SessionBinding,'presetId'|'cardId'>):Promise<HelperScriptAsset[]> {
  const hasPreset=binding.presetId!==null&&await state.loadPreset(binding.presetId)!==null
  return Promise.all([
    state.getHelperScriptLibrary({type:'global'}),
    ...(hasPreset?[state.getHelperScriptLibrary({type:'preset',presetId:binding.presetId!})]:[]),
    state.getHelperScriptLibrary({type:'character',cardId:binding.cardId}),
  ])
}
export async function getHelperScriptBundle(ctx:Context,state:TavernState,sessionId:string):Promise<HelperScriptBundle> {
  const binding=await state.loadBinding(sessionId,false,'resolve-tolerant')
  if(!binding?.storyId)throw new Error('会话未绑定可用剧情')
  const ensureBinding=async()=>{
    const current=await state.loadBinding(sessionId,false,'resolve-tolerant')
    if(!current||current.storyId!==binding.storyId||current.cardId!==binding.cardId||current.presetId!==binding.presetId||current.personaId!==binding.personaId||current.interactiveCards!==binding.interactiveCards||current.helperMvu!==binding.helperMvu)throw new Error('脚本会话绑定已改变，请重新加载')
  }

  const libraries=await sessionHelperLibraries(state,binding)
  await ensureBinding()
  const enabled=state.config.interactiveCards&&binding.interactiveCards!==false
  const character=libraries.find(library=>library.target.type==='character')!
  const [card,persona]=await Promise.all([state.loadCharacter(binding.cardId),resolveHelperPersona(state,binding.personaId)])
  // 角色/人设元数据读取同样跨越异步边界；若此时会话换绑，不能把旧名称连同新一轮
  // 脚本运行时一起返回。尤其 disabled / 无脚本分支会在下面提前返回，必须先复核。
  await ensureBinding()
  const name=card?.card.name??binding.cardName
  // 未表态的绑定跟随卡片：由页面调用 enableHelperMvu 经空闲认领开启，读取路径本身不写绑定。
  const base={helperMvu:binding.helperMvu===true,helperMvuFollow:binding.helperMvu===undefined&&enabled&&hasNativeMvuEntry(libraries),cardId:binding.cardId,trees:character.trees,revision:character.revision,libraries,storyId:binding.storyId,enabled,whitelist:[...state.config.cardNetworkWhitelist],
    name,characterName:card?characterPromptName(card.card):name,userName:persona?.name.trim()||DEFAULT_USER_NAME}
  if(!enabled)return {...base,messageId:null}
  try{helperJson(libraries,4*1024*1024);if(!enabledHelperLibraries(libraries).length&&!base.helperMvu)return {...base,messageId:null}}
  catch(error){return {...base,messageId:null,runtimeError:error instanceof Error?error.message:String(error)}}
  let messageId:number|null
  if(base.helperMvu)messageId=await ensureHelperMvuScriptAnchor(ctx,state,sessionId,binding.storyId)
  else{
    const events=await readDisplaySessionEvents(ctx,sessionId)
    messageId=findLastEvent(events,event=>event.type==='assistant/message'&&(!('surfaceOp' in event)||event.surfaceOp===undefined||event.surfaceOp==='append')&&event.data.message.content.some(block=>block.type==='text'&&block.text.trim()))?.seq??null
  }
  if(messageId===null)return {...base,messageId:null}
  const snapshot=await getHelperSnapshot(ctx,state,sessionId,messageId)
  await ensureBinding()
  if(snapshot.storyId!==binding.storyId)throw new Error('脚本剧情绑定已改变')
  const scriptContext=await state.getSessionHelperScripts(sessionId,binding.storyId,{knownLibraries:libraries})
  await ensureBinding()
  if(scriptContext.libraries.some(library=>libraries.find(item=>item.target.type===library.type)?.revision!==library.revision))throw new Error('加载期间脚本库已改变，请重新加载')
  return {...base,messageId,snapshot,scriptContext}
}
export async function commitHelperVariables(ctx:Context,state:TavernState,request:{sessionId:string;messageId:number;storyId:string;historyRevision:string;changes:unknown},beforeWrite?:HelperFrameWriteGuard):Promise<HelperSnapshot> {
  const changes=helperChanges(request.changes)
  const root=await resolveHelperStoryRoot(state,request.sessionId)
  // 与消息修订共用剧情 → 绑定锁序；复核到提交期间不能让换绑使旧卡面继续写入。
  return withWorkspaceLock(root,()=>withWorkspaceLock(state.paths.sessions,async()=>{
    const current=await helperContext(ctx,state,request.sessionId,request.messageId,false)
    if(current.binding.storyId!==request.storyId || current.ws.fs.root!==root) throw new Error('卡面剧情绑定已经改变')
    if(current.historyRevision!==request.historyRevision) throw new Error('聊天历史已改变，请刷新卡面后重试')
    if(!state.config.interactiveCards||current.binding.interactiveCards===false)throw new Error('交互卡已关闭')
    await assertHelperMvuWritable(state,request.sessionId,{waitForAdoption:false})
    if(!current.writable) throw new Error('生成期间不能修改酒馆助手剧情变量')
    const mapped=changes.map(change=>{
      const [type,id]=helperScopeKey(change.key)
      if(type!=='message') return change
      if(typeof id!=='number'||!current.history[id]) throw new Error('目标消息不在当前剧情中')
      return {...change,key:JSON.stringify(['message',current.history[id]!.identity])}
    })
    const floor=`${request.sessionId}#t${current.turn}`
    const existing=await loadHelperState(current.ws.fs)
    const scopes=applyHelperChanges(existing.scopes,mapped)
    const nextState:HelperState={...existing,scopes}
    serializeHelperState(nextState)
    const generation=await loadTemplateGenerationIdentity(current.ws.fs)
    if(generation?.status==='prepared') throw new Error('模板楼层尚未收口，请先恢复宿主生成后再写入')
    const floors=await current.ws.wal.listFloors()
    const targetFloor=floors.find(item=>!item.rolledBack&&item.floor===floor)??floors.find(item=>item.floor===floor)
    if(targetFloor?.rolledBack) throw new Error('酒馆助手目标楼层已回滚')
    if(targetFloor) {
      const verified=await current.ws.wal.validateFloor(floor)
      if((!verified.committed && !verified.reopened) || state.helperTurnClosures.get(floor)?.error!==undefined) {
        throw new Error('当前楼层存在未收口的宿主事务，请先恢复后再写入')
      }
    }
    beforeWrite?.(current.binding)
    if(targetFloor) await current.ws.wal.reopenFloor(floor)
    else await current.ws.wal.beginFloor(floor)
    await saveHelperState(current.ws.fs.withFloor(floor),nextState)
    await current.ws.wal.commitFloor(floor)
    const saved=await loadHelperState(current.ws.fs)
    return snapshot(current,scopes,saved.extras,saved.swipes)
  }))
}

/** 聊天世界书等沙箱剧情写入复用楼层纪律；先验证业务内容，再调用 begin，最后 WAL 提交。 */
export async function withHelperStoryWrite<T>(ctx:Context,state:TavernState,sessionId:string,messageId:number,storyId:string,write:(fs:WorkspaceFs,begin:()=>Promise<void>)=>Promise<T>,beforeWrite?:HelperFrameWriteGuard,options?:{waitForAdoption?:boolean}):Promise<T> {
  const root=await resolveHelperStoryRoot(state,sessionId,options?.waitForAdoption??true)
  return withWorkspaceLock(root,()=>withWorkspaceLock(state.paths.sessions,async()=>{
    const current=await helperContext(ctx,state,sessionId,messageId,false)
    if(current.binding.storyId!==storyId||current.ws.fs.root!==root)throw new Error('世界书剧情绑定已改变')
    if(!state.config.interactiveCards||current.binding.interactiveCards===false)throw new Error('交互卡已关闭')
    await assertHelperMvuWritable(state,sessionId,{waitForAdoption:false})
    if(!current.writable)throw new Error('生成期间不能修改聊天世界书')
    const floor=sessionId+'#t'+current.turn
    let started=false
    const begin=async()=>{
      if(started)return
      const generation=await loadTemplateGenerationIdentity(current.ws.fs)
      if(generation?.status==='prepared')throw new Error('模板楼层尚未收口，请先恢复宿主生成后再写入')
      const floors=await current.ws.wal.listFloors()
      const targetFloor=floors.find(item=>!item.rolledBack&&item.floor===floor)??floors.find(item=>item.floor===floor)
      if(targetFloor?.rolledBack)throw new Error('世界书目标楼层已回滚')
      if(targetFloor){
        const verified=await current.ws.wal.validateFloor(floor)
        if((!verified.committed && !verified.reopened) || state.helperTurnClosures.get(floor)?.error!==undefined){
          throw new Error('当前楼层存在未收口的宿主事务，请先恢复后再写入')
        }
      }
      beforeWrite?.(current.binding)
      if(targetFloor)await current.ws.wal.reopenFloor(floor)
      else await current.ws.wal.beginFloor(floor)
      started=true
    }
    const result=await write(current.ws.fs.withFloor(floor),begin)
    if(started)await current.ws.wal.commitFloor(floor)
    return result
  }))
}
