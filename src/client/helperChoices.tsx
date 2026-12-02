/** 脚本只能提交有界文本选项；可信按钮经宿主公开草稿接口填入，第三方代码不接触主页面。 */
import { describeError } from '../core/guards.js'
import {useCallback,useRef,useState,useSyncExternalStore} from 'react'
import type {SessionInput} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {HelperDisplayContext,HelperSnapshot} from '../core/helperRuntime.js'
import {Btn,Err} from './util.js'
import {useT} from './i18n.js'
export interface ScriptChoice {label:string;text:string}
interface Entry {owner:symbol;sessionId:string;storyId:string;historyRevision:string;messageId:number;choices:ScriptChoice[]}
const EMPTY_CHOICES:readonly ScriptChoice[]=Object.freeze([])
const entriesByKey=new Map<string,Entry[]>()
const choicesByKey=new Map<string,readonly ScriptChoice[]>()
const ownerToKey=new Map<symbol,string>()
const listenersByKey=new Map<string,Set<()=>void>>()
const choiceKey=(sessionId:string,storyId:string,historyRevision:string,messageId:number)=>JSON.stringify([sessionId,storyId,historyRevision,messageId])
const rebuildKey=(key:string)=>{
  const list=entriesByKey.get(key)
  if(!list||!list.length){entriesByKey.delete(key);choicesByKey.delete(key);return}
  choicesByKey.set(key,list.flatMap(entry=>entry.choices))
}
const notifyKey=(key:string)=>{const set=listenersByKey.get(key);if(!set)return;for(const listener of [...set])listener()}
let inputFor:((sessionId:string)=>SessionInput|undefined)|undefined
export function installChoiceInput(resolve:(sessionId:string)=>SessionInput|undefined):()=>void {inputFor=resolve;return()=>{if(inputFor===resolve)inputFor=undefined}}
export function resolveSessionInput(sessionId:string):SessionInput|undefined {return inputFor?.(sessionId)}
export function parseScriptChoices(value:unknown):ScriptChoice[] {
  if(!Array.isArray(value)||value.length>32)throw new Error('选项需为至多 32 项的数组')
  return value.map(item=>{if(!item||typeof item!=='object'||typeof item.label!=='string'||!item.label.trim()||item.label.length>128||typeof item.text!=='string'||!item.text.trim()||item.text.length>1024||Object.keys(item).some(key=>!['label','text'].includes(key)))throw new Error('选项文本无效或超出预算');return {label:item.label,text:item.text}})
}
export function publishScriptChoices(owner:symbol,sessionId:string,context:HelperSnapshot,messageId:number,choices:unknown):void {
  if(!Number.isSafeInteger(messageId)||!context.messages.some(message=>message.message_id===messageId&&message.role==='assistant'&&!message.is_hidden))throw new Error('选项目标消息无效')
  const parsed=parseScriptChoices(choices)
  const prevKey=ownerToKey.get(owner)
  const nextKey=choiceKey(sessionId,context.storyId,context.historyRevision,messageId)
  if(prevKey!==undefined&&prevKey!==nextKey){
    const prevList=entriesByKey.get(prevKey)
    if(prevList){
      const kept=prevList.filter(entry=>entry.owner!==owner)
      if(kept.length)entriesByKey.set(prevKey,kept);else entriesByKey.delete(prevKey)
      rebuildKey(prevKey)
    }
  }
  const nextList=(entriesByKey.get(nextKey)??[]).filter(entry=>entry.owner!==owner)
  nextList.push({owner,sessionId,storyId:context.storyId,historyRevision:context.historyRevision,messageId,choices:parsed})
  entriesByKey.set(nextKey,nextList)
  ownerToKey.set(owner,nextKey)
  rebuildKey(nextKey)
  if(prevKey!==undefined&&prevKey!==nextKey)notifyKey(prevKey)
  notifyKey(nextKey)
}
export function clearScriptChoices(owner:symbol):void {
  const key=ownerToKey.get(owner)
  if(key===undefined)return
  ownerToKey.delete(owner)
  const list=entriesByKey.get(key)
  if(list){
    const kept=list.filter(entry=>entry.owner!==owner)
    if(kept.length)entriesByKey.set(key,kept);else entriesByKey.delete(key)
    rebuildKey(key)
  }
  notifyKey(key)
}
export function choiceDraft(draft:string,text:string,previous:string):string {return previous&&draft.endsWith(previous)?draft.slice(0,-previous.length)+text:draft+(draft&&!draft.endsWith('\n')?'\n':'')+text}
type ScriptChoiceContext=Pick<HelperDisplayContext,'storyId'|'historyRevision'|'currentMessageId'>
interface ScriptChoicesProps {sessionId:string;context:ScriptChoiceContext}
export function ScriptChoices(props:ScriptChoicesProps) {
  const {sessionId,context}=props
  return <ScriptChoicesMessage key={choiceKey(sessionId,context.storyId,context.historyRevision,context.currentMessageId)} {...props}/>
}
function ScriptChoicesMessage({sessionId,context}:ScriptChoicesProps) {
  const t=useT()
  const messageKey=choiceKey(sessionId,context.storyId,context.historyRevision,context.currentMessageId)
  const subscribe=useCallback((listener:()=>void)=>{
    let set=listenersByKey.get(messageKey)
    if(!set){set=new Set();listenersByKey.set(messageKey,set)}
    set.add(listener)
    return()=>{set!.delete(listener);if(!set!.size)listenersByKey.delete(messageKey)}
  },[messageKey])
  const getSnapshot=useCallback(()=>choicesByKey.get(messageKey)??EMPTY_CHOICES,[messageKey])
  const choices=useSyncExternalStore(subscribe,getSnapshot,getSnapshot)
  const [error,setError]=useState<string|null>(null)
  const previous=useRef<{draft:string;revision:number;text:string}|null>(null)
  if(!choices.length)return null
  const pick=(choice:ScriptChoice)=>{
    try {
      const input=inputFor?.(sessionId)
      if(!input)throw new Error(t('speech.choiceUnavailable'))
      const state=input.state.getSnapshot()
      if(state.phase!=='plain'||state.occurrences.length)throw new Error(t('speech.choiceBusy'))
      // 宿主 draftRev 可区分手动改回同文；只替换本消息上次写入且从未被编辑的完整结果。
      const last=previous.current
      const replace=last&&last.draft===state.draft&&last.revision===state.draftRev
      input.setDraft(choiceDraft(state.draft,choice.text,replace?last.text:''))
      const written=input.state.getSnapshot()
      previous.current={draft:written.draft,revision:written.draftRev,text:choice.text}
      setError(null)
    } catch(value) {setError(describeError(value))}
  }
  return <div className="dsh-tavern-messageChoices" aria-label={t('speech.scriptChoices')}><div>{choices.map((choice,index)=><Btn key={index} title={choice.text} onClick={()=>pick(choice)}>{choice.label}</Btn>)}</div><Err message={error}/></div>
}
