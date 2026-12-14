/** 交互卡消息行为：真实 React + 伪 iframe 窗口，验证来源校验、连续点击去重、错误反馈与会话隔离。 */
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useEffect, type ReactNode } from 'react'
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import {watchHelperScripts} from '../src/client/helperScriptNotifications.js'
import {ScriptChoices} from '../src/client/helperChoices.js'
import { DisplayProjection, SpeechHtmlFrame, SpeechBubble } from '../src/client/speech.js'
import type { TavernRemote } from '../src/client/types.js'
import { setTavernLocale } from '../src/client/i18n.js'
import { Btn,FileBtn,IconBtn,SearchInput,Select,Skeleton,Tabs,Toggle } from '../src/client/util.js'
import { HelperScriptEditorBody } from '../src/client/helperScriptEditor.js'
import type { HelperSnapshot } from '../src/core/helperRuntime.js'
import { HelperScripts } from '../src/client/helperScripts.js'
import { scriptStatusStore } from '../src/client/helperScriptStatus.js'
import { parseHelperScriptTrees } from '../src/core/helperScripts.js'
import { splitTemplateDisplay } from '../src/core/templateDisplay.js'
import { presentRenderedOutput } from '../src/core/displaySanitize.js'
import { setGlobalInteractiveCards, setSpeakerHeader } from '../src/client/displayPrefs.js'
import { CONTINUE_INSTRUCTION_PREFIX } from '../src/core/dshPrompt.js'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { MutableSessionEventSource } from '../node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/client/contract/events.js'

vi.mock('../src/client/styles.js', () => ({ CARD_VARIABLE_STYLES: '' }))
vi.mock('../src/client/cache.js', () => ({
  CHARACTER_CHANGED_EVENT:'dsh-tavern:character-changed',
  cachedAvatar: vi.fn(async () => ({ ok: true, value: { dataUrl: null } })),
  invalidateSessionBinding:vi.fn(),
}))
const markdownLifecycle = vi.hoisted(() => ({ mounts: 0 }))
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  IconCopyOutlineMedium: () => null, IconUserOutlineMedium: () => null, IconSearchOutlineMedium: () => null,
  IconChevronDownOutlineMedium: () => null, Menu: () => null,
  Tooltip: (p: { children?: ReactNode }) => <>{p.children}</>,
  Button: (p: { children?: ReactNode }) => <button>{p.children}</button>,
  Modal: (p: { open: boolean; children?: ReactNode; footer?: ReactNode }) => p.open ? <div>{p.children}{p.footer}</div> : null,
  MarkdownText: (p: {text:string;textInteractionSource?:boolean}) => {
    useEffect(() => { markdownLifecycle.mounts += 1 }, [])
    return <p data-markdown={p.text} data-tis={p.textInteractionSource ? 'true' : 'false'}>{p.text}</p>
  },
  Toast: () => null,
}))
let view: ReactTestRenderer | undefined
let events: EventTarget
const source = { postMessage: vi.fn() }
const frameRuntimes=new Map<unknown,string>()
let fixtureSerial=0
const frameRuntime=(from:unknown=source)=>frameRuntimes.get(from)??'fixture-runtime'
function dispatchBridge(event:Event){
  const message=event as MessageEvent
  if(message.data?.action==='helperEventConnect'&&typeof message.data.runtimeId==='string')frameRuntimes.set(message.source,message.data.runtimeId)
  events.dispatchEvent(event)
}
function connectFrame(from:unknown=source){
  const event=new Event('message'),runtimeId='fixture-runtime-'+(++fixtureSerial)
  Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',action:'helperEventConnect',runtimeId}}})
  dispatchBridge(event)
}
const frameLeaseRpc={
  openHelperFrame:async()=>({ok:true as const,value:{token:'example-private-frame-token'}}),
  closeHelperFrame:async()=>({ok:true as const,value:undefined}),
}
const remote = {...frameLeaseRpc, renderOutputText: async () => ({ ok: true, value: { text: '', htmls: ['<p>测试卡</p>'], interactiveCards: true,
  whitelist: [], greetings: ['初始', '备选'], greetingIndex: 0, canSwipeGreeting: true } }) } as unknown as TavernRemote
beforeEach(() => { source.postMessage.mockClear(); frameRuntimes.clear();fixtureSerial=0;events = new EventTarget(); vi.stubGlobal('window', events); setTavernLocale('zh') })
afterEach(async () => { if (view) await act(async () => view!.unmount()); view = undefined; vi.unstubAllGlobals() })
function node(onSwipeGreeting: (index: number) => Promise<void>, sessionId = 'source') {
  return <SpeechBubble remote={remote} sessionId={sessionId} cardId="card" name="灯塔" rawText="测试开场白" onSwipeGreeting={onSwipeGreeting} />
}
async function mount(component: ReactNode,frameSource:()=>typeof source=()=>source) {
  await act(async () => { view = create(component, { createNodeMock: element=>{
    if(element.type!=='iframe')return null
    const frame=frameSource();queueMicrotask(()=>connectFrame(frame));return {contentWindow:frame}
  } }) })
}

const excessiveMeta = '<thi'.repeat(20) + '<Analysis/>' + 'nk/>'.repeat(20) + '私密正文'

it('流式正文与渲染失败回退遇到过深重组时只显示提示，更新正常正文后恢复', async () => {
  const renderOutputText = vi.fn(async () => ({ ok: false, error: { message: '渲染失败' } }))
  const failed = { ...frameLeaseRpc, renderOutputText } as unknown as TavernRemote
  const bubble = (rawText: string, streaming: boolean) =>
    <SpeechBubble remote={failed} sessionId="meta-limit" cardId="card" name="角色" rawText={rawText} streaming={streaming} />
  const expectBlocked = () => {
    const shown = JSON.stringify(view!.toJSON())
    expect(shown).toContain('隐藏标签过于复杂')
    expect(shown).not.toContain('私密正文')
    expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  }
  await mount(bubble(excessiveMeta, true))
  expectBlocked()
  await act(async () => view!.update(bubble(excessiveMeta, false)))
  expect(renderOutputText).toHaveBeenCalledOnce()
  expectBlocked()
  await act(async () => view!.update(bubble('恢复正常', true)))
  expect(JSON.stringify(view!.toJSON())).toContain('恢复正常')
  expect(JSON.stringify(view!.toJSON())).not.toContain('隐藏标签过于复杂')
})

it('展示正则产生超限标签时，服务端失败与重试期间都不回显原文，成功后正常显示卡面', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<TavernRemote['renderOutputText']>>>()
  const renderOutputText = vi.fn<TavernRemote['renderOutputText']>()
    .mockResolvedValueOnce({ ok: false, error: { code: 'render-failed', message: '展示机读标签重组次数过多' } })
    .mockImplementationOnce(() => pending.promise)
  const rpc = { ...frameLeaseRpc, renderOutputText } as unknown as TavernRemote
  await mount(<SpeechBubble remote={rpc} sessionId="regex-limit" cardId="card" name="角色" rawText="替换前的内容" messageId={21} />)
  const expectHidden = () => {
    expect(view!.root.findByProps({ role: 'alert' }).children.join('')).toContain('隐藏标签过于复杂')
    expect(JSON.stringify(view!.toJSON())).not.toMatch(/替换前的内容|展示机读标签重组次数过多/)
    expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  }
  expectHidden()
  const retry = view!.root.findAllByType(Btn).find(button => button.props.children === '重新加载卡片显示')!
  await act(async () => retry.props.onClick())
  expectHidden()
  await act(async () => pending.resolve(await remote.renderOutputText({ sessionId: 'regex-limit', text: '恢复', messageId: 21 })))
  expect(view!.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
  expect(view!.root.findByType('iframe').props.sandbox).toBe('allow-scripts')
})

it('英文界面刷新超限时保留已发布的 iframe 和对应提示', async () => {
  setTavernLocale('en')
  const renderOutputText = vi.fn<TavernRemote['renderOutputText']>()
    .mockResolvedValueOnce({ ok: true, value: {
      text: '', htmls: ['<div>已发布</div>'], interactiveCards: true, whitelist: [],
      greetings: [], greetingIndex: 0, canSwipeGreeting: false,
    } })
    .mockResolvedValueOnce({ ok: false, error: { code: 'render-failed', message: '展示机读标签重组次数过多' } })
  const rpc = { ...frameLeaseRpc, renderOutputText } as unknown as TavernRemote
  const bubble = (revision: string) => <SpeechBubble remote={rpc} sessionId="limit-refresh" cardId="card" name="角色"
    rawText="替换前的内容" bindingRevision={revision} />
  await mount(bubble('first'))
  const frame = view!.root.findByType('iframe')
  // 已发布的卡面文档包含助手所需的消息上下文。刷新失败时该文档必须原样保留，
  // 气泡外层不应另外生成原文段落，也不应显示服务端的内部错误。
  const original = frame.props.srcDoc
  expect(original).toContain('<div>已发布</div>')
  await act(async () => view!.update(bubble('next')))
  expect(view!.root.findByType('iframe')).toBe(frame)
  expect(frame.props.srcDoc).toBe(original)
  expect(view!.root.findAllByType(MarkdownText)).toHaveLength(0)
  expect(view!.root.findAllByType('p')).toHaveLength(0)
  const alert = view!.root.findByProps({ role: 'alert' }).children.join('')
  expect(alert).toContain('previous version')
  expect(alert).not.toMatch(/替换前的内容|展示机读标签重组次数过多/)
})

const excessiveCard = {
  text: '', html: excessiveMeta, htmls: [excessiveMeta], parts: [{ kind: 'html' as const, text: excessiveMeta }],
  interactiveCards: true, whitelist: [], greetings: [], greetingIndex: 0, canSwipeGreeting: false,
}

it('关闭交互后无法安全转成源码的候选卡面要报告失败，不能通知完成或发布', async () => {
  const onFailure = vi.fn(), onComplete = vi.fn(), onPublished = vi.fn()
  await mount(<DisplayProjection remote={remote} sessionId="meta-limit-stage" cardId="card" name="角色" rawText=""
    value={excessiveCard} interactiveCards={false} staging registerDisplayGuard={() => () => {}} isCurrent={() => true}
    onComplete={onComplete} onFailure={onFailure} onPublished={onPublished} onSwipe={() => {}} />)
  expect(onFailure).toHaveBeenCalledOnce()
  expect(onFailure.mock.calls[0]?.[0]?.message).toContain('隐藏标签过于复杂')
  expect(onComplete).not.toHaveBeenCalled()
  expect(onPublished).not.toHaveBeenCalled()
  expect(JSON.stringify(view!.toJSON())).not.toContain('私密正文')
})

it('已加载的旧卡面转源码超限时提示留在当前气泡内', async () => {
  const loaded = { ...remote, renderOutputText: async () => ({ ok: true, value: excessiveCard }) }
  await mount(<SpeechBubble remote={loaded as unknown as TavernRemote} sessionId="meta-limit-loaded" cardId="card"
    name="角色" rawText="原始消息" interactiveCards={false} />)
  expect(JSON.stringify(view!.toJSON())).toContain('隐藏标签过于复杂')
  expect(JSON.stringify(view!.toJSON())).not.toContain('私密正文')
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
})

function swipe(from: unknown = source) {
  const event = new Event('message')
  Object.defineProperties(event, { source: { value: from }, data: { value: { source: 'dsh-tavern-card',runtimeId:frameRuntime(from), action: 'swipeGreeting', index: 1 } } })
  dispatchBridge(event)
}

/** 卡面可指定业务数据，但 sessionId/messageId 必须始终由已挂载气泡固定。 */
function helperRequest(requestId='request-1',from:unknown=source,changes:unknown=[{key:'["chat",""]',before:{},value:{n:1}}]) {
  const event=new Event('message')
  Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),action:'helperVariablesCommit',requestId,
    sessionId:'forged-session',messageId:999,storyId:'story',historyRevision:'revision',changes}}})
  dispatchBridge(event)
}
const helperSnapshot:HelperSnapshot={storyId:'story',historyRevision:'revision',currentMessageId:0,messages:[],scopes:{},writable:true}

it('脚本编辑器保存真实正文与持久开关，失败保留草稿和原修订以便合并',async()=>{
  const trees=parseHelperScriptTrees([{id:'script',name:'工厂脚本',content:'old'}])
  const saveCharacterHelperScripts=vi.fn(async()=>({ok:false as boolean,error:{code:'conflict',message:'脚本库已被修改'},value:{cardId:'card',revision:'new',trees}}))
  const saved=vi.fn(),closed=vi.fn()
  await mount(<HelperScriptEditorBody remote={{saveCharacterHelperScripts} as unknown as TavernRemote} library={{cardId:'card',revision:'original',trees}} onClose={closed} onSaved={saved}/>)
  const click=(label:string)=>view!.root.findAllByType(Btn).find(button=>button.props.children===label)!.props.onClick()
  await act(async()=>click('工厂脚本'))
  await act(async()=>view!.root.findByProps({'aria-label':'JavaScript 正文'}).props.onChange({target:{value:'await Promise.resolve();'}}))
  await act(async()=>view!.root.findAllByType(Toggle)[0]!.props.onChange(true))
  await act(async()=>click('保存并重新加载'))
  expect(saveCharacterHelperScripts.mock.calls[0]?.[0]).toMatchObject({cardId:'card',revision:'original',trees:[{id:'script',enabled:true,content:'await Promise.resolve();'}]})
  expect(view!.root.findByProps({role:'alert'}).children.join('')).toContain('脚本库已被修改')
  expect(view!.root.findByProps({'aria-label':'JavaScript 正文'}).props.value).toBe('await Promise.resolve();')
  expect(saved).not.toHaveBeenCalled();expect(closed).not.toHaveBeenCalled()
})

it('无效脚本初始变量在保存前报错，不调用资产写入',async()=>{
  const trees=parseHelperScriptTrees([{id:'script',name:'工厂脚本'}]),saveCharacterHelperScripts=vi.fn()
  await mount(<HelperScriptEditorBody remote={{saveCharacterHelperScripts} as unknown as TavernRemote} library={{cardId:'card',revision:'original',trees}} onClose={()=>{}} onSaved={()=>{}}/>)
  const click=(label:string)=>view!.root.findAllByType(Btn).find(button=>button.props.children===label)!.props.onClick()
  await act(async()=>click('工厂脚本'))
  await act(async()=>view!.root.findByProps({'aria-label':'初始变量（JSON 对象）'}).props.onChange({target:{value:'{"broken":'}}))
  await act(async()=>click('保存并重新加载'))
  expect(saveCharacterHelperScripts).not.toHaveBeenCalled()
  expect(view!.root.findByProps({'aria-label':'初始变量（JSON 对象）'}).props.value).toBe('{"broken":')
  await act(async()=>view!.root.findByProps({'aria-label':'初始变量（JSON 对象）'}).props.onChange({target:{value:'{}'}}))
  await act(async()=>click('格式化 JSON'))
  expect(view!.root.findByProps({role:'status'}).children.join('')).toBe('所有修改已保存')
})

it('脚本跨文件夹移动保留源码、变量草稿和邻居，移回顶层不产生重复项',async()=>{
  const trees=parseHelperScriptTrees([{type:'folder',id:'folder',name:'目录',scripts:[{id:'neighbor',name:'邻居'}]},{id:'script',name:'脚本',content:'await test();'}])
  const saveCharacterHelperScripts=vi.fn(async()=>({ok:false,error:{message:'保留草稿'}}))
  await mount(<HelperScriptEditorBody remote={{saveCharacterHelperScripts} as unknown as TavernRemote} library={{cardId:'card',revision:'original',trees}} onClose={()=>{}} onSaved={()=>{}}/>)
  const click=(label:string)=>view!.root.findAllByType(Btn).find(button=>button.props.children===label)!.props.onClick()
  await act(async()=>click('脚本'))
  await act(async()=>view!.root.findByProps({'aria-label':'初始变量（JSON 对象）'}).props.onChange({target:{value:'{"hp":7}'}}))
  await act(async()=>view!.root.findByType(Select).props.onChange('folder'))
  await act(async()=>click('保存并重新加载'))
  expect(saveCharacterHelperScripts.mock.calls[0]?.[0]).toMatchObject({trees:[{id:'folder',scripts:[{id:'neighbor'},{id:'script',content:'await test();',data:{hp:7}}]}]})
  await act(async()=>view!.root.findByType(Select).props.onChange(''))
  await act(async()=>click('保存并重新加载'))
  expect(saveCharacterHelperScripts.mock.calls[1]?.[0]).toMatchObject({trees:[{id:'folder',scripts:[{id:'neighbor'}]},{id:'script',data:{hp:7}}]})
})

it('会话隐藏后台脚本，设置保存只重新加载使用该资产的运行器',async()=>{
  const {notifyHelperScriptAssets}=await import('../src/client/helperScriptNotifications.js')
  const trees=parseHelperScriptTrees([{id:'script-a',name:'工厂脚本',enabled:true,content:'await Promise.resolve(); window.factory=1'}])
  let revision='v1'
  const getHelperScriptBundle=vi.fn(async()=>({ok:true,value:{cardId:'card',revision,storyId:'story',trees,messageId:17,snapshot:helperSnapshot,enabled:true,whitelist:[]}}))
  await mount(<HelperScripts remote={{...frameLeaseRpc,getHelperScriptBundle} as unknown as TavernRemote} sessionId="script-session" cardId="card"/>)
  const frame=view!.root.findByType('iframe')
  expect(frame.props.sandbox).toBe('allow-scripts')
  expect(view!.root.findByProps({className:'dsh-tavern-scriptHost'}).props.hidden).toBe(true)
  expect(view!.root.findAllByType(Btn).some(button=>['后台脚本','管理角色脚本','暂停'].includes(button.props.children))).toBe(false)
  await act(async()=>notifyHelperScriptAssets({type:'character',cardId:'other'}))
  expect(getHelperScriptBundle).toHaveBeenCalledOnce();expect(view!.root.findByType('iframe')).toBe(frame)
  revision='v2'
  await act(async()=>notifyHelperScriptAssets({type:'character',cardId:'card'}))
  expect(getHelperScriptBundle).toHaveBeenCalledTimes(2)
  expect(view!.root.findByType('iframe')).not.toBe(frame)
  expect(view!.root.findByType('iframe').props.srcDoc).toContain('window.factory=1')
  const assetFrame=view!.root.findByType('iframe')
  await act(async()=>window.dispatchEvent(new CustomEvent('dsh-tavern:character-changed',{detail:'other'})))
  expect(getHelperScriptBundle).toHaveBeenCalledTimes(2);expect(view!.root.findByType('iframe')).toBe(assetFrame)
  await act(async()=>window.dispatchEvent(new CustomEvent('dsh-tavern:character-changed',{detail:'card'})))
  expect(getHelperScriptBundle).toHaveBeenCalledTimes(3);expect(view!.root.findByType('iframe')).not.toBe(assetFrame)
})

it('角色连续保存时后台脚本在 bundle 重拉空窗仍不会漏掉第二次刷新',async()=>{
  const pending=Promise.withResolvers<{ok:true;value:{cardId:string;revision:string;storyId:string;trees:never[];messageId:null;snapshot:null;enabled:boolean;whitelist:never[]}}>()
  const bundle={cardId:'card',revision:'v1',storyId:'story',trees:[] as never[],messageId:null,snapshot:null,enabled:false,whitelist:[] as never[]}
  const getHelperScriptBundle=vi.fn()
    .mockResolvedValueOnce({ok:true,value:bundle})
    .mockImplementationOnce(()=>pending.promise)
    .mockResolvedValue({ok:true,value:{...bundle,revision:'v3'}})
  await mount(<HelperScripts remote={{...frameLeaseRpc,getHelperScriptBundle} as unknown as TavernRemote} sessionId="script-race" cardId="card"/>)
  await act(async()=>{window.dispatchEvent(new CustomEvent('dsh-tavern:character-changed',{detail:'card'}));await Promise.resolve()})
  expect(getHelperScriptBundle).toHaveBeenCalledTimes(2)
  await act(async()=>{window.dispatchEvent(new CustomEvent('dsh-tavern:character-changed',{detail:'card'}));await Promise.resolve()})
  expect(getHelperScriptBundle).toHaveBeenCalledTimes(3)
  await act(async()=>pending.resolve({ok:true,value:{...bundle,revision:'v2'}}))
})

it('刷新固定真实会话和消息；剧情换绑后的回包不能泄漏新剧情数据',async()=>{
  const getHelperSnapshot=vi.fn(async()=>({ok:true as const,value:helperSnapshot}))
  const helperRemote={...remote,getHelperSnapshot} as unknown as TavernRemote
  await mount(<SpeechBubble remote={helperRemote} sessionId="real" cardId="card" name="角色" rawText="卡面" messageId={17}/>)
  const refresh=(from:unknown=source)=>{
    const event=new Event('message')
    Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),action:'helperSnapshotGet',requestId:'refresh',storyId:'story',sessionId:'forged',messageId:999}}})
    dispatchBridge(event)
  }
  await act(async()=>refresh({}));expect(getHelperSnapshot).not.toHaveBeenCalled()
  await act(async()=>refresh())
  expect(getHelperSnapshot.mock.calls[0]).toEqual([{sessionId:'real',messageId:17}])
  expect(source.postMessage.mock.calls[0]?.[0]).toMatchObject({ok:true,action:'helperSnapshotResult',snapshot:helperSnapshot})
  source.postMessage.mockClear()
  getHelperSnapshot.mockResolvedValueOnce({ok:true,value:{...helperSnapshot,storyId:'other',scopes:{'["chat",""]':{private:'other story'}}}})
  await act(async()=>refresh())
  expect(source.postMessage.mock.calls[0]?.[0]).toMatchObject({ok:false,action:'helperSnapshotResult'})
  expect(JSON.stringify(source.postMessage.mock.calls)).not.toContain('other story')
})

it('仅在宿主保存成功后向当前剧情卡面发送刷新通知',async()=>{
  const commitHelperVariables=vi.fn(async()=>({ok:true as const,value:helperSnapshot}))
  const helperRemote={...remote,commitHelperVariables,renderOutputText:async()=>({ok:true,value:{text:'',htmls:['<p>卡面</p>'],
    helper:helperSnapshot,interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={helperRemote} sessionId="real" cardId="card" name="角色" rawText="卡面" messageId={17}/>)
  await act(async()=>helperRequest())
  expect(source.postMessage.mock.calls.map(call=>call[0].action)).toEqual(['helperSnapshotInvalidated','helperVariablesResult'])
})

it('变量写入校验来源并固定宿主上下文；普通重绘不丢失待处理回执',async()=>{
  let finish!:(value:{ok:true;value:HelperSnapshot})=>void
  const commitHelperVariables=vi.fn(()=>new Promise<{ok:true;value:HelperSnapshot}>(resolve=>{finish=resolve}))
  const helperRemote={...remote,commitHelperVariables} as unknown as TavernRemote
  const component=()=> <SpeechBubble remote={helperRemote} sessionId="real-session" cardId="card" name="角色" rawText="卡面" messageId={17}/>
  await mount(component())
  await act(async()=>helperRequest('foreign',{}))
  expect(commitHelperVariables).not.toHaveBeenCalled()
  await act(async()=>{helperRequest();helperRequest()})
  expect(commitHelperVariables).toHaveBeenCalledOnce()
  expect(commitHelperVariables.mock.calls[0]).toEqual([{sessionId:'real-session',messageId:17,storyId:'story',historyRevision:'revision',
    changes:[{key:'["chat",""]',before:{},value:{n:1}}]}])
  await act(async()=>view!.update(component()))
  await act(async()=>finish({ok:true,value:helperSnapshot}))
  expect(source.postMessage).toHaveBeenCalledWith({source:'dsh-tavern-card',runtimeId:frameRuntime(),action:'helperVariablesResult',requestId:'request-1',ok:true,scopes:{}},'*')
})

it('非法变量不进入 remote，旧会话的迟到保存回执不进入新卡面',async()=>{
  let finish!:(value:{ok:true;value:HelperSnapshot})=>void
  const commitHelperVariables=vi.fn(()=>new Promise<{ok:true;value:HelperSnapshot}>(resolve=>{finish=resolve}))
  const helperRemote={...remote,commitHelperVariables} as unknown as TavernRemote
  const component=(sessionId:string)=> <SpeechBubble remote={helperRemote} sessionId={sessionId} cardId="card" name="角色" rawText="卡面" messageId={17}/>
  await mount(component('old'))
  await act(async()=>helperRequest('invalid',source,[{key:'["message",-1]',before:{},value:{}}]))
  expect(commitHelperVariables).not.toHaveBeenCalled()
  expect(source.postMessage.mock.calls[0]?.[0]).toMatchObject({requestId:'invalid',ok:false})
  source.postMessage.mockClear()
  await act(async()=>helperRequest())
  await act(async()=>view!.update(component('new')))
  await act(async()=>finish({ok:true,value:helperSnapshot}))
  expect(source.postMessage).not.toHaveBeenCalled()
})

it('忽略别的窗口；当前卡面失败明确展示错误，重试期间重复点击只发一次请求', async () => {
  let fail!: (reason: Error) => void
  const onSwipe = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject }))
  await mount(node(onSwipe))
  expect(view!.root.findByType('iframe').props.sandbox).toBe('allow-scripts')
  await act(async () => swipe({}))
  expect(onSwipe).not.toHaveBeenCalled()
  await act(async () => { swipe(); swipe() })
  expect(onSwipe).toHaveBeenCalledOnce()
  await act(async () => fail(new Error('分支创建失败，请重试')))
  expect(view!.root.findByProps({ role: 'alert' }).children.join('')).toContain('分支创建失败')
  onSwipe.mockResolvedValueOnce()
  await act(async () => swipe())
  expect(onSwipe).toHaveBeenCalledTimes(2)
  expect(view!.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
})

it('切换会话后旧请求失败不能污染新气泡，也不能锁住新卡面的点击', async () => {
  let fail!: (reason: Error) => void
  const oldSwipe = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject }))
  const newSwipe = vi.fn(async () => {})
  await mount(node(oldSwipe))
  await act(async () => swipe())
  await act(async () => view!.update(node(newSwipe, 'new-session')))
  await act(async () => fail(new Error('旧请求失败')))
  await act(async () => swipe())
  expect(newSwipe).toHaveBeenCalledOnce()
  expect(view!.root.findAllByProps({ role: 'alert' })).toHaveLength(0)
})

it('消息卡面不再提供备份恢复入口，保留隔离渲染', async () => {
  await mount(node(vi.fn(async () => {})))
  expect(view!.root.findByType('iframe').props.sandbox).toBe('allow-scripts')
  expect(view!.root.findAllByType(Btn).some(button=>button.props.children==='恢复卡内备份')).toBe(false)
  expect(view!.root.findAllByType('textarea')).toHaveLength(0)
})

it('模板渲染传递宿主消息 seq，失败在气泡中明确展示', async () => {
  const renderOutputText = vi.fn(async () => ({ ok: false as const, error: { code: 'template-error', message: '模板未成功提交' } }))
  const templateRemote = {...frameLeaseRpc, renderOutputText } as unknown as TavernRemote
  await mount(<SpeechBubble remote={templateRemote} sessionId="template-session" cardId="card" name="角色"
    rawText="<% broken() %>" messageId={17} />)
  expect(renderOutputText).toHaveBeenCalledWith({ sessionId: 'template-session', text: '<% broken() %>', messageId: 17 })
  expect(view!.root.findByProps({ role: 'alert' }).children.join('')).toContain('模板未成功提交')
})

it('空展示片段不污染 remote 回包，Markdown 继续使用宿主核验的文件链接', async () => {
  const parts: [] = []
  const renderOutputText = vi.fn(async () => ({ ok: true as const, value: {
    text: '查看 `C:/story/card.txt`', html: null, htmls: [], parts, interactiveCards: true,
    whitelist: [], greetings: [], greetingIndex: 0, canSwipeGreeting: false,
  } }))
  const fileMentions = { resolve: vi.fn() } as never
  await mount(<SpeechBubble remote={{...frameLeaseRpc, renderOutputText } as unknown as TavernRemote} sessionId="mentions"
    cardId="card" name="灯塔" rawText="原始正文" fileMentions={fileMentions}
    media={<div data-owner-media="true" />} />)
  const markdown = view!.root.findByType(MarkdownText)
  expect(markdown.props.text).toBe('查看 `C:/story/card.txt`')
  expect(markdown.props.fileMentions).toBe(fileMentions)
  expect(parts).toEqual([])
  expect(view!.root.findByProps({ className: 'dsh-tavern-speechBody' }).findByProps({ 'data-owner-media': 'true' })).toBeDefined()
})

it('角色详情首个修订只建立基线，后续修订才重新读取卡面宏与开场白投影',async()=>{
  let revision='旧修订'
  const renderOutputText=vi.fn(async()=>({ok:true as const,value:{text:'',htmls:[`<p>${revision}</p>`],interactiveCards:true,
    whitelist:[],greetings:[revision],greetingIndex:0,canSwipeGreeting:false}}))
  const rpc={...frameLeaseRpc,renderOutputText} as unknown as TavernRemote
  await mount(<SpeechBubble remote={rpc} sessionId="revision" cardId="card" name="角色" rawText="正文"/> )
  expect(view!.root.findByType('iframe').props.srcDoc).toContain('旧修订')
  await act(async()=>view!.update(<SpeechBubble remote={rpc} sessionId="revision" cardId="card" characterRevision="r1" name="角色" rawText="正文"/>))
  expect(renderOutputText).toHaveBeenCalledTimes(1)
  revision='新修订'
  await act(async()=>view!.update(<SpeechBubble remote={rpc} sessionId="revision" cardId="card" characterRevision="r2" name="角色" rawText="正文"/>))
  expect(renderOutputText).toHaveBeenCalledTimes(2)
  expect(view!.root.findByType('iframe').props.srcDoc).toContain('新修订')
  revision='新绑定'
  await act(async()=>view!.update(<SpeechBubble remote={rpc} sessionId="revision" cardId="card" characterRevision="r2" bindingRevision="story-b" name="角色" rawText="正文"/>))
  expect(renderOutputText).toHaveBeenCalledTimes(3)
  expect(view!.root.findByType('iframe').props.srcDoc).toContain('新绑定')
})

/** 首次读取与流式正文尚未形成可运行卡面，不能把内部源码交给普通 Markdown。 */
it('流式卡面保留前文并等待结束后才运行；普通代码示例仍正常显示',async()=>{
  const renderOutputText=vi.fn(remote.renderOutputText)
  const rpc={...frameLeaseRpc,renderOutputText} as unknown as TavernRemote
  const bubble=(rawText:string,streaming=true,interactiveCards=true)=><SpeechBubble remote={rpc} sessionId="stream-card"
    cardId="card" name="角色" rawText={rawText} streaming={streaming} interactiveCards={interactiveCards}/>
  const visible=()=>view!.root.findAllByType(MarkdownText).map(item=>item.props.text).join('\n')
  await mount(bubble('普通台词正在生成'))
  expect(visible()).toBe('普通台词正在生成')
  const raw='卡片前的台词。\n<!doctype html><html><body><button>卡面按钮</button><script>window.cardInit=1;</script></body></html>'
  for(const partial of [raw.slice(0,raw.indexOf('<body>')),raw]) {
    await act(async()=>view!.update(bubble(partial)))
    expect(visible()).toBe('卡片前的台词。')
    expect(JSON.stringify(view!.toJSON())).toContain('生成完成后显示卡片')
    expect(view!.root.findAllByType('iframe')).toHaveLength(0)
    expect(renderOutputText).not.toHaveBeenCalled()
  }
  const example='示例：`<html>`\n```js\nconst tag="<div>";\n```'
  await act(async()=>view!.update(bubble(example)))
  expect(visible()).toBe(example)
  await act(async()=>view!.update(bubble(raw,true,false)))
  expect(visible()).toContain('<button>卡面按钮</button>')
  await act(async()=>view!.update(bubble(raw,false)))
  expect(renderOutputText).toHaveBeenCalledTimes(1)
  expect(view!.root.findByType('iframe').props.srcDoc).toContain('<p>测试卡</p>')
  expect(JSON.stringify(view!.toJSON())).not.toContain('生成完成后显示卡片')
})

/** 流式结束到 output/render 回包之间不收成骨架屏；历史消息首屏仍等处理结果，避免闪原文。 */
it('流式结束后的后处理期间保留已输出正文，回包后再换成处理结果',async()=>{
  let finish!:(value:Awaited<ReturnType<TavernRemote['renderOutputText']>>)=>void
  const renderOutputText=vi.fn<TavernRemote['renderOutputText']>(()=>new Promise(resolve=>{finish=resolve}))
  const rpc={...frameLeaseRpc,renderOutputText} as unknown as TavernRemote
  const raw='台词说完了。<UpdateVariable>_.set("hp",1)</UpdateVariable>\n<html><body><button>卡面</button></body></html>'
  const bubble=(streaming:boolean)=><SpeechBubble remote={rpc} sessionId="handoff" cardId="card" name="角色" rawText={raw} messageId={3} streaming={streaming}/>
  const visible=()=>view!.root.findAllByType(MarkdownText).map(item=>item.props.text).join('\n')
  await mount(bubble(true))
  expect(visible()).toBe('台词说完了。')
  await act(async()=>view!.update(bubble(false)))
  expect(renderOutputText).toHaveBeenCalledOnce()
  expect(visible()).toBe('台词说完了。')
  expect(JSON.stringify(view!.toJSON())).toContain('生成完成后显示卡片')
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  await act(async()=>finish({ok:true,value:{text:'处理后的台词',html:null,htmls:[],interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}}))
  expect(visible()).toBe('处理后的台词')
  expect(JSON.stringify(view!.toJSON())).not.toContain('生成完成后显示卡片')

  // 新挂载的历史消息没有流式前文：仍显示骨架，不把未处理原文交给 Markdown。
  await act(async()=>view!.unmount())
  await mount(<SpeechBubble remote={rpc} sessionId="history" cardId="card" name="角色" rawText={raw} messageId={4}/>)
  expect(view!.root.findAllByType(MarkdownText)).toHaveLength(0)
  await act(async()=>finish({ok:true,value:{text:'历史台词',html:null,htmls:[],interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}}))
  expect(visible()).toBe('历史台词')

  // 跨消息续写在流式结束后的后处理等待期仍沿用前文边界，不闪现半截闭合指令。
  const {MutableSessionEventSource}=await import('../node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/client/contract/events.js')
  const {createAssistantMessage,createUserMessage}=await import('@deepseek-ai/dsh-llm')
  const {CONTINUE_INSTRUCTION_PREFIX}=await import('../src/core/dshPrompt.js')
  const streamSource=new MutableSessionEventSource()
  let seq=0
  const append=(type:string,data:unknown)=>{
    const event={type,data,seq:seq++,time:0,...(type.endsWith('/message')?{surfaceOp:'append'}:{})}
    streamSource.append({type:'event',event:event as never})
    return event.seq
  }
  append('turn/start',{turn:1})
  append('assistant/message',{turn:1,step:1,message:createAssistantMessage({content:[{type:'text',text:"前文<UpdateVariable>_.add('hp',"}],source:{provider:'fixture',model:'fixture'}}),stream:[{type:'chunk',time:0,chunk:{type:'finish',reason:{kind:'max-tokens'}}}]})
  append('turn/end',{turn:1,reason:{kind:'completed'}})
  append('turn/start',{turn:2})
  append('user/message',createUserMessage({content:[{type:'text',text:CONTINUE_INSTRUCTION_PREFIX+'继续'}],source:{kind:'dsh-tavern',form:'notice',summary:'续写'}}))
  const contText='2);</UpdateVariable>续写正文'
  await act(async()=>view!.unmount())
  await mount(<SpeechBubble remote={rpc} sessionId="cont-handoff" cardId="card" name="角色" rawText={contText} turn={2} streamSource={streamSource} streaming={true}/>)
  expect(visible()).toBe('续写正文')
  const contSeq=append('assistant/message',{turn:2,step:1,message:createAssistantMessage({content:[{type:'text',text:contText}],source:{provider:'fixture',model:'fixture'}}),stream:[{type:'chunk',time:0,chunk:{type:'finish',reason:{kind:'stop'}}}]})
  await act(async()=>view!.update(<SpeechBubble remote={rpc} sessionId="cont-handoff" cardId="card" name="角色" rawText={contText} turn={2} messageId={contSeq} streamSource={streamSource} streaming={false}/>))
  expect(visible()).toBe('续写正文')
  await act(async()=>finish({ok:true,value:{text:'续写正文',html:null,htmls:[],interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}}))
  expect(visible()).toBe('续写正文')
})

it('头像与名字默认关闭只画正文，不拉取头像；打开即显示标题行',async()=>{
  const {setSpeakerHeader}=await import('../src/client/displayPrefs.js')
  const avatarCalls=vi.mocked((await import('../src/client/cache.js')).cachedAvatar)
  avatarCalls.mockClear()
  const rpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true,value:{text:'正文',html:null,htmls:[],interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  try{
    // 未保存过该项时默认关闭：配置解析与客户端初值都应是原生样式。
    const {resolveConfig}=await import('../src/node/config.js')
    expect(resolveConfig({}).speakerHeader).toBe(false)
    await mount(<SpeechBubble remote={rpc} sessionId="plain" cardId="card" name="灯塔" rawText="正文"/>)
    const json=()=>JSON.stringify(view!.toJSON())
    expect(view!.root.findAllByProps({className:'dsh-tavern-speechName'})).toHaveLength(0)
    expect(view!.root.findAllByProps({className:'dsh-tavern-speechCopy'})).toHaveLength(0)
    expect(json()).not.toContain('灯塔')
    expect(json()).toContain('正文')
    expect(avatarCalls).not.toHaveBeenCalled()
    await act(async()=>setSpeakerHeader(true))
    expect(view!.root.findByProps({className:'dsh-tavern-speechName'}).children).toEqual(['灯塔'])
    expect(avatarCalls).toHaveBeenCalledOnce()
  }finally{setSpeakerHeader(false)}
})

it('结束后仍未闭合的卡片显示续写提示；补全后只在当前消息运行完整卡面',async()=>{
  const html='<div><button>完整卡片</button></div><script>window.count=1;</script>'
  const renderOutputText=vi.fn<TavernRemote['renderOutputText']>()
    .mockResolvedValueOnce({ok:true,value:{text:'前文',html:null,htmls:[],pendingHtml:true,interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0}})
    .mockResolvedValueOnce({ok:true,value:{text:'后文',html,htmls:[html],interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0}})
  const rpc={...frameLeaseRpc,renderOutputText} as unknown as TavernRemote
  await mount(<SpeechBubble remote={rpc} sessionId="partial-html" cardId="card" name="角色" rawText="前文<html><script>window.count=" messageId={11}/>)
  expect(view!.root.findByProps({role:'status'}).children.join('')).toBe('卡片内容尚未完整，可续写补全')
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  expect(view!.root.findAllByType(MarkdownText).map(node=>node.props.text).join('')).toBe('前文')
  await act(async()=>view!.update(<SpeechBubble remote={rpc} sessionId="partial-html" cardId="card" name="角色" rawText="1;</script></html>后文" messageId={22}/>))
  expect(JSON.stringify(view!.toJSON())).not.toContain('卡片内容尚未完整')
  const frame=view!.root.findByType('iframe')
  expect(frame.props.sandbox).toBe('allow-scripts')
  expect(frame.props.srcDoc).toContain(html)
  expect(view!.root.findAllByType(MarkdownText).map(node=>node.props.text).join('')).toBe('后文')
})

it('首次展示等待服务端渲染期间不泄漏原始卡面和模板源码',async()=>{
  const pending=Promise.withResolvers<Awaited<ReturnType<TavernRemote['renderOutputText']>>>()
  const renderOutputText=vi.fn(()=>pending.promise)
  const rpc={...frameLeaseRpc,renderOutputText} as unknown as TavernRemote
  const raw='<html><body><button>角色按钮</button></body></html><% print("模板内部内容") %>'
  await mount(<SpeechBubble remote={rpc} sessionId="cold-render" cardId="card" name="角色" rawText={raw} messageId={12}/>)
  expect(view!.root.findAllByType(MarkdownText)).toHaveLength(0)
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  expect(JSON.stringify(view!.toJSON())).not.toContain('模板内部内容')
  await act(async()=>pending.resolve({ok:true,value:{text:'已处理的正文',htmls:['<button>角色按钮</button>'],interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}}))
  expect(view!.root.findByType('iframe').props.srcDoc).toContain('<button>角色按钮</button>')
  expect(view!.root.findAllByType(MarkdownText).map(item=>item.props.text)).toContain('已处理的正文')
})

it('绑定刷新期间保留旧 iframe，不闪出原始 HTML 源码',async()=>{
  const pending=Promise.withResolvers<Awaited<ReturnType<TavernRemote['renderOutputText']>>>()
  const old={text:'',htmls:['<div>旧状态</div>'],interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}
  const renderOutputText=vi.fn<TavernRemote['renderOutputText']>()
    .mockResolvedValueOnce({ok:true,value:old})
    .mockImplementationOnce(()=>pending.promise)
  const rpc={...frameLeaseRpc,renderOutputText} as unknown as TavernRemote
  const bubble=(revision:string)=><SpeechBubble remote={rpc} sessionId="refresh-hold" cardId="card" name="角色"
    rawText="<div>原始源码</div>" bindingRevision={revision}/>
  await mount(bubble('a'))
  const original=view!.root.findByType('iframe')
  await act(async()=>view!.update(bubble('b')))
  expect(renderOutputText).toHaveBeenCalledTimes(2)
  expect(view!.root.findByType('iframe')).toBe(original)
  expect(view!.root.findAllByProps({'data-markdown':'<div>原始源码</div>'})).toHaveLength(0)
  await act(async()=>pending.resolve({ok:true,value:{...old,htmls:['<div>新状态</div>']}}))
  const updated=view!.root.findByType('iframe')
  expect(updated).not.toBe(original)
  expect(updated.props.srcDoc).toContain('<div>新状态</div>')
})

/** 大剧情快照只能在卡面内容变化时序列化，宿主父级状态更新不能反复拼整页 srcDoc。 */
it('同一渲染结果的父级重绘不重新序列化卡面快照',async()=>{
  let serializations=0
  const snapshot={...helperSnapshot,toJSON(){serializations++;return {...helperSnapshot}}}
  const response={text:'',htmls:['<div>状态</div>'],interactiveCards:true,whitelist:[],greetings:[],
    greetingIndex:0,canSwipeGreeting:false,helper:snapshot}
  const rpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:response})} as unknown as TavernRemote
  const bubble=(name:string)=><SpeechBubble remote={rpc} sessionId="memo-frame" cardId="card" name={name} rawText="状态"/>
  await mount(bubble('角色'))
  const before=serializations
  expect(before).toBeGreaterThan(0)
  const original=view!.root.findByType('iframe')
  await act(async()=>view!.update(bubble('角色')))
  expect(view!.root.findByType('iframe')).toBe(original)
  expect(serializations).toBe(before)
})

it.each(['envelope','rejected'] as const)('卡片显示失败可在原消息重试，恢复前保留原文（%s）',async failure=>{
  const renderOutputText=vi.fn<TavernRemote['renderOutputText']>()
  if(failure==='rejected')renderOutputText.mockRejectedValueOnce(new Error('连接中断'))
  else renderOutputText.mockResolvedValueOnce({ok:false,error:{code:'render-failed',message:'连接中断'}})
  const pending=Promise.withResolvers<Awaited<ReturnType<TavernRemote['renderOutputText']>>>()
  renderOutputText.mockImplementationOnce(()=>pending.promise)
  const rpc={...frameLeaseRpc,renderOutputText} as unknown as TavernRemote
  await mount(<SpeechBubble remote={rpc} sessionId="render-retry" cardId="card" name="角色" rawText="保留剧情原文" messageId={23}/>)
  expect(view!.root.findByProps({role:'alert'}).children.join('')).toContain('连接中断')
  expect(view!.root.findByType('p').props['data-markdown']).toBe('保留剧情原文')
  const retry=view!.root.findAllByType(Btn).find(button=>button.props.children==='重新加载卡片显示')!
  await act(async()=>retry.props.onClick())
  expect(renderOutputText).toHaveBeenCalledTimes(2)
  expect(renderOutputText).toHaveBeenLastCalledWith({sessionId:'render-retry',text:'保留剧情原文',messageId:23})
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  expect(view!.root.findByType('p').props['data-markdown']).toBe('保留剧情原文')
  await act(async()=>pending.resolve(await remote.renderOutputText({sessionId:'render-retry',text:'保留剧情原文',messageId:23})))
  expect(view!.root.findAllByProps({role:'alert'})).toHaveLength(0)
  expect(view!.root.findByType('iframe').props.srcDoc).toContain('<p>测试卡</p>')
  expect(view!.root.findByType('iframe').props.sandbox).toBe('allow-scripts')
})

it('重新启用交互卡时重读展示，不能沿用关闭时的纯文本结果',async()=>{
  let enabled=false
  const renderOutputText=vi.fn(async()=>({ok:true as const,value:{text:enabled?'':'原文',html:enabled?'<div>已恢复状态栏</div>':null,
    htmls:enabled?['<div>已恢复状态栏</div>']:[],interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}}))
  const rpc={...frameLeaseRpc,renderOutputText} as unknown as TavernRemote
  const message=()=> <SpeechBubble remote={rpc} sessionId="render-toggle" cardId="card" name="角色" rawText="原文" interactiveCards={enabled}/>
  await mount(message())
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  enabled=true
  await act(async()=>view!.update(message()))
  expect(renderOutputText).toHaveBeenCalledTimes(2)
  expect(view!.root.findByType('iframe').props.srcDoc).toContain('<div>已恢复状态栏</div>')
})

it('展示正则失败可查到规则名和原因，保留已成功生成的卡片且不执行错误内容',async()=>{
  const success=await remote.renderOutputText({sessionId:'regex-diagnostics',text:'剧情原文'})
  if(!success.ok)throw new Error('factory failed')
  const rpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true,value:{...success.value,regexDiagnostics:{total:2,
    errors:[{ruleId:'rule',ruleName:'<img src=x onerror=alert(1)>',message:'正则表达式无效'}]}}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={rpc} sessionId="regex-diagnostics" cardId="card" name="角色" rawText="剧情原文"/>)
  const diagnostics=view!.root.findByType('details')
  expect(diagnostics.findByType('summary').children.join('')).toContain('2 条展示规则执行失败')
  expect(diagnostics.findByType('li').children.join('')).toContain('<img src=x onerror=alert(1)>: 正则表达式无效')
  expect(diagnostics.findAllByType('img')).toHaveLength(0)
  expect(diagnostics.findByType('div').children.join('')).toContain('另有 1 条失败规则')
  expect(view!.root.findByType('iframe').props.srcDoc).toContain('<p>测试卡</p>')
})

it('内联样式状态栏经真实拆分进入现有沙箱，前后台词继续作为 Markdown 显示',async()=>{
  const html='<div style="display:flex"><span>好感度</span><div style="width:5%">5</div></div>',text='前文\n'+html+'\n后文'
  const fragmentRemote={...frameLeaseRpc,renderOutputText:async()=>({ok:true,value:{...presentRenderedOutput(text,true),parts:splitTemplateDisplay(text),interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={fragmentRemote} sessionId="fragment" cardId="card" name="角色" rawText={text}/> )
  const nodes=view!.root.findAll(node=>node.type==='iframe'||node.type==='p'&&node.props['data-markdown']!==undefined)
  expect(nodes.map(node=>node.type)).toEqual(['p','iframe','p'])
  expect(nodes[0]!.props['data-markdown']).toBe('前文');expect(nodes[2]!.props['data-markdown']).toBe('后文')
  expect(nodes[1]!.props.srcDoc).toContain(html);expect(nodes[1]!.props.sandbox).toBe('allow-scripts')
  expect(nodes[1]!.props.srcDoc).toContain("connect-src 'none'")
})

it('完整页面即使混排前后台词也使用全卡高度，内联状态栏仍使用紧凑高度',async()=>{
  const page='<!DOCTYPE html><html><head><style>html,body{height:100%}</style></head><body>整页卡</body></html>'
  const response=(html:string)=>({ok:true as const,value:{...presentRenderedOutput(html,true),parts:splitTemplateDisplay(html),interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})
  await mount(<SpeechBubble remote={{...frameLeaseRpc,renderOutputText:async()=>response(page)} as unknown as TavernRemote}
    sessionId="page-height" cardId="card" name="角色" rawText={page}/> )
  let frame=view!.root.findByType('iframe')
  expect(frame.props.className).toBe('dsh-tavern-speechHtml')
  expect(frame.props.style.height).toBeUndefined()
  const mixed={...presentRenderedOutput(page,true),parts:[{kind:'markdown' as const,text:'前文'},{kind:'html' as const,text:page}],interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}
  await act(async()=>view!.update(<SpeechBubble remote={{...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:mixed})} as unknown as TavernRemote}
    sessionId="mixed-page-height" cardId="card" name="角色" rawText={'前文\n'+page}/>))
  frame=view!.root.findByType('iframe')
  expect(frame.props.className).toBe('dsh-tavern-speechHtml')
  expect(frame.props.style.height).toBeUndefined()
  const status='<div class="status">状态栏</div>'
  await act(async()=>view!.update(<SpeechBubble remote={{...frameLeaseRpc,renderOutputText:async()=>response(status)} as unknown as TavernRemote}
    sessionId="status-height" cardId="card" name="角色" rawText={status}/>))
  frame=view!.root.findByType('iframe')
  expect(frame.props.className).toContain('is-widget')
  expect(frame.props.style.height).toBe(48)
})

it('显式 HTML 围栏里的按钮和段落始终进入隔离卡面',async()=>{
  const sourceText='前文\n```html\n<button type="button">继续</button><p>状态</p>\n```\n后文'
  const rpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{...presentRenderedOutput(sourceText,true),parts:splitTemplateDisplay(sourceText),interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={rpc} sessionId="fenced-controls" cardId="card" name="角色" rawText={sourceText}/> )
  const nodes=view!.root.findAll(node=>node.type==='iframe'||node.type==='p'&&node.props['data-markdown']!==undefined)
  expect(nodes.map(node=>node.type)).toEqual(['p','iframe','p'])
  expect(nodes[1]!.props.srcDoc).toContain('<button type="button">继续</button><p>状态</p>')
  expect(nodes[1]!.props.sandbox).toBe('allow-scripts')
})

it('模板片段依次展示；折叠标题是纯文字，格式化 HTML 全部保持不透明来源 iframe',async()=>{
  const parts=[{kind:'markdown',text:'前置文字'},{kind:'html',text:'<script>window.test=1</script><b>前置卡</b>',title:'<img src=x onerror=alert(1)>'},
    {kind:'markdown',text:'正文'},{kind:'html',text:'<strong>后置格式化</strong>'}]
  const orderedRemote={...frameLeaseRpc,renderOutputText:async()=>({ok:true,value:{text:'前置文字\n正文',html:null,htmls:[],parts,interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={orderedRemote} sessionId="ordered" cardId="card" name="角色" rawText="<% script %>" />)
  const ordered=view!.root.findAll(node=>node.type==='iframe'||node.type==='p'&&node.props['data-markdown']!==undefined)
  expect(ordered.map(node=>node.type)).toEqual(['p','iframe','p','iframe'])
  expect(ordered[0]!.props['data-markdown']).toBe('前置文字')
  expect(ordered[2]!.props['data-markdown']).toBe('正文')
  expect(ordered[1]!.props.srcDoc).toContain('"frameIndex":0')
  expect(ordered[3]!.props.srcDoc).toContain('"frameIndex":1')
  expect(ordered[3]!.props.srcDoc).not.toContain('"frameIndex":3')
  const fold=view!.root.findByType('details')
  expect(fold.props.open).toBeUndefined()
  expect(fold.findByType('summary').children).toEqual(['<img src=x onerror=alert(1)>'])
  expect(view!.root.findAllByType('img')).toHaveLength(0)
  for(const frame of view!.root.findAllByType('iframe')) {
    expect(frame.props.sandbox).toBe('allow-scripts')
    expect(frame.props.srcDoc).toContain('Content-Security-Policy')
    expect(frame.props.srcDoc).toContain("connect-src 'none'")
  }
  expect(ordered[1]!.props.srcDoc.indexOf('Content-Security-Policy')).toBeLessThan(ordered[1]!.props.srcDoc.indexOf('window.test=1'))
  await act(async()=>view!.update(<SpeechBubble remote={orderedRemote} sessionId="ordered" cardId="card" name="角色" rawText="<% script %>" interactiveCards={false} />))
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  expect(view!.root.findAllByType('p').map(node=>node.props['data-markdown'])).toEqual(['前置文字',
    '```html\n<script>window.test=1</script><b>前置卡</b>\n```', '正文', '```html\n<strong>后置格式化</strong>\n```'])
})

it('前端局部关闭交互卡时跨模板片段收起机读块，只围栏化可见卡面',async()=>{
  const parts=[
    {kind:'markdown',text:'前文<think>'}, {kind:'html',text:'<div>隐藏卡面</div>'},
    {kind:'markdown',text:'尾部秘密</think>中间'}, {kind:'html',text:'<div>可见卡面</div>'},
    {kind:'markdown',text:'后文'},
  ]
  const remote={...frameLeaseRpc,renderOutputText:async()=>({ok:true,value:{text:'前文\n中间\n后文',html:null,htmls:[],parts,
    interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={remote} sessionId="hidden-parts" cardId="card" name="角色"
    rawText="<% evaluated %>" interactiveCards={false}/>)
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  const markdown=view!.root.findAllByType('p').map(node=>node.props['data-markdown'])
  expect(markdown).toEqual(['前文','中间','```html\n<div>可见卡面</div>\n```','后文'])
  expect(JSON.stringify(view!.toJSON())).not.toContain('隐藏卡面')
  expect(JSON.stringify(view!.toJSON())).not.toContain('尾部秘密')
})

it('全 HTML 或空模板关闭交互卡后使用求值结果，不重新展示原始 EJS',async()=>{
  const pureRemote={...frameLeaseRpc,renderOutputText:async()=>({ok:true,value:{text:'<p>已求值</p>',html:null,htmls:[],parts:[{kind:'html',text:'<p>已求值</p>'}],interactiveCards:false,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={pureRemote} sessionId="pure" cardId="card" name="角色" rawText="<%= '已求值' %>" />)
  expect(view!.root.findByType('p').props['data-markdown']).toBe('```html\n<p>已求值</p>\n```')
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  const emptyRemote={...frameLeaseRpc,renderOutputText:async()=>({ok:true,value:{text:'',html:null,htmls:[],parts:[],interactiveCards:false,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await act(async()=>view!.update(<SpeechBubble remote={emptyRemote} sessionId="empty" cardId="card" name="角色" rawText="<% incvar('x') %>" />))
  expect(view!.root.findByType('p').props['data-markdown']).toBe(' ')
})

it('全局与预设编辑器保存固定目标库，不调用角色资产接口',async()=>{
  for(const target of [{type:'global' as const},{type:'preset' as const,presetId:'factory'}]){
    const trees=parseHelperScriptTrees([{id:'script',name:'库脚本'}]),saved=vi.fn()
    const saveHelperScriptLibrary=vi.fn(async()=>({ok:true as const,value:{target,revision:'next',trees}}))
    const saveCharacterHelperScripts=vi.fn()
    if(view)await act(async()=>view!.unmount())
    await mount(<HelperScriptEditorBody remote={{saveHelperScriptLibrary,saveCharacterHelperScripts} as unknown as TavernRemote} library={{target,revision:'original',trees}} onClose={()=>{}} onSaved={saved}/>)
    const click=(label:string)=>view!.root.findAllByType(Btn).find(button=>button.props.children===label)!.props.onClick()
    await act(async()=>click('库脚本'))
    await act(async()=>view!.root.findByProps({'aria-label':'JavaScript 正文'}).props.onChange({target:{value:'await libraryTest();'}}))
    await act(async()=>click('保存并重新加载'))
    expect(saveHelperScriptLibrary.mock.calls[0]?.[0]).toMatchObject({target,revision:'original',trees:[{content:'await libraryTest();'}]})
    expect(saveCharacterHelperScripts).not.toHaveBeenCalled();expect(saved).toHaveBeenCalledOnce()
  }
})
it('脚本库冲突时不启动沙箱，会话不恢复旧管理面板',async()=>{
  const trees=parseHelperScriptTrees([{id:'same',enabled:true}])
  const libraries=[{target:{type:'global'},revision:'g',trees},{target:{type:'preset',presetId:'p'},revision:'p',trees},{target:{type:'character',cardId:'c'},revision:'c',trees:[]}]
  const helperRemote={...frameLeaseRpc,getHelperScriptBundle:async()=>({ok:true,value:{cardId:'c',revision:'c',storyId:'story',trees:[],libraries,messageId:null,enabled:true,whitelist:[],runtimeError:'启用的脚本 ID 重复：same'}})} as unknown as TavernRemote
  await mount(<HelperScripts remote={helperRemote} sessionId="script-session"/>)
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  const names=view!.root.findAllByType(Btn).map(button=>button.props.children)
  expect(names).not.toEqual(expect.arrayContaining(['管理全局脚本','管理当前预设脚本','管理角色脚本']))
  expect(view!.root.findByProps({className:'dsh-tavern-scriptHost'}).props.hidden).toBe(true)
})

it('脚本保存回执先送回来源沙箱，只有该请求的确认才能重载，普通重绘不丢回执',async()=>{
  let finish!:(value:{type:'global';revision:string;trees:never[]})=>void
  const commit=vi.fn(()=>new Promise<{type:'global';revision:string;trees:never[]}>(resolve=>finish=resolve)),notified=vi.fn()
  const stop=watchHelperScripts('real-session','story',notified)
  const component=()=> <SpeechHtmlFrame title="script" srcDoc="<p>script</p>" widget helperBinding={{sessionId:'real-session',storyId:'story'}} onScriptCommit={commit}/>
  const emit=(action:string,from:unknown=source,requestId='script-request')=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),action,requestId,storyId:'story',bindingRevision:'binding',type:'global',revision:'r0',trees:[],sessionId:'forged'}}});dispatchBridge(event)}
  try{
    await mount(component())
    await act(async()=>emit('helperScriptLibraryCommit',{}));expect(commit).not.toHaveBeenCalled()
    await act(async()=>{emit('helperScriptLibraryCommit');emit('helperScriptLibraryCommit')})
    expect(commit).toHaveBeenCalledOnce();expect(commit.mock.calls[0]?.[0]).not.toHaveProperty('sessionId')
    await act(async()=>view!.update(component()))
    await act(async()=>finish({type:'global',revision:'r1',trees:[]}))
    expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperScriptLibraryResult',ok:true,requestId:'script-request'}),'*')
    expect(notified).not.toHaveBeenCalled()
    await act(async()=>emit('helperScriptLibraryApplied',source,'forged'));expect(notified).not.toHaveBeenCalled()
    await act(async()=>{emit('helperScriptLibraryApplied');emit('helperScriptLibraryApplied')});expect(notified).toHaveBeenCalledOnce()
  }finally{stop()}
})
it('脚本保存中的旧文档回执不能通知新剧情重载',async()=>{
  let finish!:(value:{type:'global';revision:string;trees:never[]})=>void
  const commit=()=>new Promise<{type:'global';revision:string;trees:never[]}>(resolve=>finish=resolve)
  await mount(<SpeechHtmlFrame title="old" srcDoc="old" widget helperBinding={{sessionId:'session',storyId:'old'}} onScriptCommit={commit}/>)
  await act(async()=>{const event=new Event('message');Object.defineProperties(event,{source:{value:source},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(source),action:'helperScriptLibraryCommit',requestId:'old',storyId:'old',bindingRevision:'binding',type:'global',revision:'r0',trees:[]}}});dispatchBridge(event)})
  await act(async()=>view!.update(<SpeechHtmlFrame title="new" srcDoc="new" widget helperBinding={{sessionId:'session',storyId:'new'}}/>))
  await act(async()=>finish({type:'global',revision:'r1',trees:[]}))
  expect(source.postMessage).not.toHaveBeenCalled()
})

it('世界书桥固定剧情且仅传业务字段，外来窗口与旧文档回执不能越过桥',async()=>{
  let finish!:(value:{created:boolean})=>void
  const request=vi.fn(()=>new Promise<{created:boolean}>(resolve=>finish=resolve))
  await mount(<SpeechHtmlFrame title="worldbook" srcDoc="old" helperBinding={{sessionId:'real',storyId:'story'}} onWorldbookRequest={request}/>)
  const emit=(from:unknown,storyId='story')=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),action:'helperWorldbookOperation',requestId:'worldbook',storyId,bindingRevision:'binding',name:'book',operation:'create',entries:[],sessionId:'forged',messageId:99,path:'private'}}});dispatchBridge(event)}
  await act(async()=>emit({}));expect(request).not.toHaveBeenCalled()
  await act(async()=>emit(source,'other'));expect(request).not.toHaveBeenCalled()
  source.postMessage.mockClear()
  await act(async()=>{emit(source);emit(source)})
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0]?.[0]).toEqual({storyId:'story',bindingRevision:'binding',name:'book',operation:'create',entries:[]})
  await act(async()=>view!.update(<SpeechHtmlFrame title="new" srcDoc="new" helperBinding={{sessionId:'real',storyId:'new'}}/>))
  await act(async()=>finish({created:true}));expect(source.postMessage).not.toHaveBeenCalled()
})

it('世界书绑定桥校验窗口与剧情，只传枚举选择，普通重绘保留在途回执',async()=>{
  let finish!:(value:{storyId:string;bindingRevision:string;names:string[];global:string[];characterName:string;character:{primary:null;additional:string[]};chat:null})=>void
  const bind=vi.fn(()=>new Promise<Parameters<typeof finish>[0]>(resolve=>finish=resolve))
  const component=()=> <SpeechHtmlFrame title="bindings" srcDoc="same" widget helperBinding={{sessionId:'real',storyId:'story'}} onWorldbookBind={bind}/>
  const emit=(from:unknown,storyId='story')=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),action:'helperWorldbookBind',requestId:'bind',storyId,bindingRevision:'old',kind:'global',selection:['book'],sessionId:'forged',messageId:99,path:'private'}}});dispatchBridge(event)}
  await mount(component());await act(async()=>emit({}));expect(bind).not.toHaveBeenCalled()
  await act(async()=>emit(source,'other'));expect(bind).not.toHaveBeenCalled()
  source.postMessage.mockClear();await act(async()=>{emit(source);emit(source)});expect(bind).toHaveBeenCalledOnce()
  expect(bind.mock.calls[0]?.[0]).toEqual({storyId:'story',bindingRevision:'old',kind:'global',selection:['book']})
  await act(async()=>view!.update(component()))
  await act(async()=>finish({storyId:'story',bindingRevision:'new',names:['book'],global:['book'],characterName:'角色',character:{primary:null,additional:[]},chat:null}))
  expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperWorldbookBindResult',ok:true,context:expect.objectContaining({bindingRevision:'new'})}),'*')
})

it('消息正文桥固定上下文、一次只准备一个分支，沙箱确认回执后才跳转',async()=>{
  let finish!:(value:{branch:{childSessionId:string;title:string}})=>void
  const edit=vi.fn(()=>new Promise<Parameters<typeof finish>[0]>(resolve=>finish=resolve)),open=vi.fn(async()=>{})
  const component=(doc='same')=><SpeechHtmlFrame title="edit" srcDoc={doc} widget helperBinding={{sessionId:'real',storyId:'story'}} onMessageEdit={edit} onMessageBranch={open}/>
  const emit=(action:string,from:unknown=source,id='edit',storyId='story')=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),action,requestId:id,storyId,historyRevision:'revision',edits:[{message_id:0,message:'new'}],sessionId:'forged',messageId:999}}});dispatchBridge(event)}
  await mount(component());await act(async()=>emit('helperMessageEdit',{}));expect(edit).not.toHaveBeenCalled()
  await act(async()=>emit('helperMessageEdit',source,'wrong','other'));expect(edit).not.toHaveBeenCalled()
  await act(async()=>{emit('helperMessageEdit');emit('helperMessageEdit');emit('helperMessageEdit',source,'second')})
  expect(edit).toHaveBeenCalledOnce();expect(edit.mock.calls[0]?.[0]).toEqual({storyId:'story',historyRevision:'revision',edits:[{message_id:0,message:'new'}]})
  await act(async()=>view!.update(component()));await act(async()=>finish({branch:{childSessionId:'child',title:'branch'}}))
  expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperMessageEditResult',ok:true,requestId:'edit'}),'*');expect(open).not.toHaveBeenCalled()
  await act(async()=>emit('helperMessageEditApplied',source,'wrong'));expect(open).not.toHaveBeenCalled()
  await act(async()=>{emit('helperMessageEditApplied');emit('helperMessageEditApplied')});expect(open).toHaveBeenCalledOnce()
  await act(async()=>emit('helperMessageEdit',source,'third'));expect(edit).toHaveBeenCalledOnce()
})
it('编辑回执迟到不能让新文档跳转；打开分支失败有可重试入口',async()=>{
  let finish!:(value:{branch:{childSessionId:string;title:string}})=>void
  const edit=()=>new Promise<Parameters<typeof finish>[0]>(resolve=>finish=resolve),open=vi.fn(async()=>{throw Error('navigation failed')})
  const component=(doc:string)=><SpeechHtmlFrame title="edit" srcDoc={doc} widget helperBinding={{sessionId:'real',storyId:'story'}} onMessageEdit={edit} onMessageBranch={open}/>
  const emit=(action:string)=>{const event=new Event('message');Object.defineProperties(event,{source:{value:source},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(source),action,requestId:'edit',storyId:'story',historyRevision:'revision',edits:[{message_id:0,message:'new'}]}}});dispatchBridge(event)}
  await mount(component('old'));await act(async()=>emit('helperMessageEdit'));await act(async()=>view!.update(component('new')));await act(async()=>connectFrame());await act(async()=>finish({branch:{childSessionId:'child-old',title:'old'}}))
  expect(source.postMessage).not.toHaveBeenCalled();await act(async()=>emit('helperMessageEditApplied'));expect(open).not.toHaveBeenCalled()
  await act(async()=>emit('helperMessageEdit'));await act(async()=>finish({branch:{childSessionId:'child-new',title:'new'}}));await act(async()=>emit('helperMessageEditApplied'))
  expect(view!.root.findByProps({role:'alert'}).children.join('')).toContain('navigation failed')
  expect(view!.root.findAllByType(Btn).some(button=>button.props.children==='打开消息编辑分支')).toBe(true)
})

it('删除桥同样固定来源和剧情，拒绝混合字段，支持长删除批次且等回执确认后导航',async()=>{
  const edit=vi.fn(async()=>({branch:{childSessionId:'deleted',title:'删除聊天消息'}})),open=vi.fn(async()=>{})
  await mount(<SpeechHtmlFrame title="delete" srcDoc="delete" widget helperBinding={{sessionId:'real',storyId:'story'}} onMessageEdit={edit} onMessageBranch={open}/>)
  const emit=(action:string,edits:unknown,from:unknown=source,storyId='story')=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),action,requestId:'delete',storyId,historyRevision:'revision',edits,sessionId:'forged',messageId:999,path:'private'}}});dispatchBridge(event)}
  await act(async()=>emit('helperMessageEdit',[{message_id:0,delete:true}],{}));await act(async()=>emit('helperMessageEdit',[{message_id:0,delete:true}],source,'other'))
  await act(async()=>emit('helperMessageEdit',[{message_id:0,delete:true,data:{x:1}}]));expect(edit).not.toHaveBeenCalled()
  const rows=Array.from({length:100},(_,message_id)=>({message_id,delete:true}))
  await act(async()=>emit('helperMessageEdit',rows));expect(edit).toHaveBeenCalledOnce();expect(edit.mock.calls[0]?.[0]).toEqual({storyId:'story',historyRevision:'revision',edits:rows});expect(open).not.toHaveBeenCalled()
  await act(async()=>emit('helperMessageEditApplied',[],{}));expect(open).not.toHaveBeenCalled();await act(async()=>emit('helperMessageEditApplied',[]));expect(open).toHaveBeenCalledOnce()
})

/** 真实 React 气泡先隐藏挂载新投影，ready 与显示事件都成功后才替换；普通重绘不得毁掉旧卡。 */
it('刷新固定当前会话与消息，新投影就绪前保留原卡，发布后可再次刷新',async()=>{
  const snapshot:HelperSnapshot={...helperSnapshot,messages:[{message_id:0,name:'灯塔',role:'assistant',is_hidden:false,message:'卡面',data:{},extra:{}}]}
  let body='<p>旧显示</p>',fail=false
  const renderOutputText=vi.fn(async()=>fail?{ok:false as const,error:{message:'渲染失败'}}:{ok:true as const,value:{text:'',htmls:[body],interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,helper:snapshot}})
  const getHelperSnapshot=vi.fn(async()=>({ok:true as const,value:snapshot}))
  const commitHelperVariables=vi.fn(async()=>({ok:true as const,value:snapshot}))
  const rpc={...frameLeaseRpc,renderOutputText,getHelperSnapshot,commitHelperVariables} as unknown as TavernRemote
  const component=()=> <SpeechBubble remote={rpc} sessionId="display-session" cardId="card" name="灯塔" rawText="卡面" messageId={17}/>
  const frameSources:(typeof source)[]=[];let currentSource=source
  const send=(data:Record<string,unknown>,from:unknown=currentSource)=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),...data}}});dispatchBridge(event)}
  await mount(component(),()=>{const frame=frameSources.length?{postMessage:vi.fn()}:source;frameSources.push(frame);return frame});const initial=view!.root.findByType('iframe').props.srcDoc
  const request=(id:string)=>({action:'helperDisplayRefresh',requestId:id,storyId:'story',historyRevision:'revision',ids:[0],sessionId:'forged',messageId:999})
  await act(async()=>send(request('forged'),{}));expect(getHelperSnapshot).not.toHaveBeenCalled()
  await act(async()=>send({...request('wrong'),storyId:'other'}));expect(getHelperSnapshot).not.toHaveBeenCalled()
  await act(async()=>send(request('first')))
  const guard=source.postMessage.mock.calls.find(([value])=>value.action==='helperDisplayGuard')![0]
  body='<p>新显示</p>'
  await act(async()=>send({action:'helperDisplayGuardResult',requestId:guard.requestId,ok:true}))
  expect(view!.root.findByType('iframe').props.srcDoc).toBe(initial)
  expect(renderOutputText.mock.calls.at(-1)?.[0]).toEqual({sessionId:'display-session',text:'卡面',messageId:17})
  expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperDisplayResult',requestId:'first',ok:true}),'*')
  const reads=getHelperSnapshot.mock.calls.length
  await act(async()=>send({action:'helperSnapshotGet',requestId:'during-refresh',storyId:'story'}))
  expect(getHelperSnapshot).toHaveBeenCalledTimes(reads)
  expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperSnapshotResult',requestId:'during-refresh',ok:false}),'*')
  await act(async()=>view!.update(component()))
  await act(async()=>send({action:'helperDisplayApplied',requestId:'first'},{}));expect(view!.root.findByType('iframe').props.srcDoc).toBe(initial)
  await act(async()=>send({action:'helperDisplayApplied',requestId:'first'}))
  let staged=view!.root.findAllByType('iframe');expect(staged).toHaveLength(2)
  expect(staged[0]!.props.srcDoc).toBe(initial);expect(staged[1]!.props.srcDoc).toContain('新显示')
  const projections=view!.root.findAll(node=>typeof node.props.className==='string'&&node.props.className.includes('dsh-tavern-displayProjection'))
  expect(projections.map(node=>node.props.className.includes('is-staging'))).toEqual([false,true])
  expect(projections[1]!.props.hidden).toBeUndefined();expect(projections[1]!.props.style?.display).not.toBe('none')
  await act(async()=>{send({action:'helperEventConnect',runtimeId:'new-runtime'},frameSources[1]);send({action:'helperFrameReady',runtimeId:'new-runtime'},frameSources[1])})
  currentSource=frameSources[1]!
  const updated=view!.root.findByType('iframe').props.srcDoc;expect(updated).toContain('新显示')
  expect(updated).not.toBe(initial);expect(getHelperSnapshot.mock.calls[0]?.[0]).toEqual({sessionId:'display-session',messageId:17})
  await act(async()=>send({action:'helperVariablesCommit',requestId:'published-write',storyId:'story',historyRevision:'revision',
    changes:[{key:'["chat",""]',before:{},value:{published:true}}]}))
  expect(currentSource.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({action:'helperVariablesResult',requestId:'published-write',ok:true})
  expect(commitHelperVariables).toHaveBeenCalledOnce()
  currentSource.postMessage.mockClear();fail=true
  await act(async()=>send(request('second')))
  const nextGuard=currentSource.postMessage.mock.calls.find(([value])=>value.action==='helperDisplayGuard')![0]
  await act(async()=>send({action:'helperDisplayGuardResult',requestId:nextGuard.requestId,ok:true}))
  expect(currentSource.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperDisplayResult',requestId:'second',ok:false,error:'渲染失败'}),'*')
  expect(currentSource.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperDisplayUnlock'}),'*')
  expect(view!.root.findByType('iframe').props.srcDoc).toBe(updated)
})

it('相同 HTML 仍后台重建沙箱，60 秒未 ready 时移除 stage、解锁并保留旧卡',async()=>{
  vi.useFakeTimers()
  const frames:{postMessage:ReturnType<typeof vi.fn>}[]=[]
  const snapshot:HelperSnapshot={...helperSnapshot,messages:[{message_id:0,name:'灯塔',role:'assistant',is_hidden:false,message:'卡面',data:{},extra:{}}]}
  const renderOutputText=vi.fn(async()=>({ok:true as const,value:{text:'',htmls:['<p>相同卡面</p>'],interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,helper:snapshot}}))
  const commitHelperVariables=vi.fn(async()=>({ok:true as const,value:snapshot}))
  const rpc={...frameLeaseRpc,renderOutputText,commitHelperVariables,getHelperSnapshot:async()=>({ok:true as const,value:snapshot})} as unknown as TavernRemote
  const send=(from:unknown,value:Record<string,unknown>)=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),...value}}});dispatchBridge(event)}
  try{
    await act(async()=>{view=create(<SpeechBubble remote={rpc} sessionId="display-timeout" cardId="card" name="灯塔" rawText="卡面" messageId={17}/>,
      {createNodeMock:element=>{if(element.type!=='iframe')return null;const frame={postMessage:vi.fn()};frames.push(frame);queueMicrotask(()=>connectFrame(frame));return {contentWindow:frame}}})})
    const original=view!.root.findByType('iframe')
    await act(async()=>send(frames[0],{action:'helperDisplayRefresh',requestId:'same',storyId:'story',historyRevision:'revision',ids:[0]}))
    const guard=frames[0]!.postMessage.mock.calls.find(([value])=>value.action==='helperDisplayGuard')![0]
    await act(async()=>send(frames[0],{action:'helperDisplayGuardResult',requestId:guard.requestId,ok:true}))
    await act(async()=>send(frames[0],{action:'helperDisplayApplied',requestId:'same'}))
    expect(renderOutputText).toHaveBeenCalledTimes(2);expect(frames).toHaveLength(2)
    let staged=view!.root.findAllByType('iframe');expect(staged).toHaveLength(2);expect(staged[0]).toBe(original);expect(staged[1]).not.toBe(original)
    const projections=view!.root.findAll(node=>typeof node.props.className==='string'&&node.props.className.includes('dsh-tavern-displayProjection'))
    expect(projections.map(node=>node.props.className.includes('is-staging'))).toEqual([false,true])
    expect(projections[1]!.props.hidden).toBeUndefined();expect(projections[1]!.props.style?.display).not.toBe('none')
    await act(async()=>send(frames[1],{action:'helperEventConnect',runtimeId:'candidate-runtime'}))
    await act(async()=>send(frames[1],{action:'helperEventEmit',requestId:'candidate-lifecycle',runtimeId:'candidate-runtime',
      event:'message_iframe_render_started',args:['iframe-1']}))
    expect(frames[1]!.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperEventResult',requestId:'candidate-lifecycle',
      runtimeId:'candidate-runtime',args:['iframe-1'],ok:true}),'*')
    await act(async()=>{await vi.advanceTimersByTimeAsync(59_999)})
    expect(view!.root.findAllByType('iframe')).toHaveLength(2)
    await act(async()=>{await vi.advanceTimersByTimeAsync(1)})
    staged=view!.root.findAllByType('iframe');expect(staged).toHaveLength(1);expect(staged[0]).toBe(original)
    expect(frames[0]!.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperDisplayUnlock'}),'*')
    expect(view!.root.findAllByProps({role:'alert'}).map(node=>node.children.join('')).join('\n')).toContain('原显示已保留')
  }finally{vi.useRealTimers()}
})

it('候选卡初始化写剧情会立即废弃候选、解锁并保留旧卡',async()=>{
  const frames:{postMessage:ReturnType<typeof vi.fn>}[]=[]
  const snapshot:HelperSnapshot={...helperSnapshot,messages:[{message_id:0,name:'灯塔',role:'assistant',is_hidden:false,message:'卡面',data:{},extra:{}}]}
  const renderOutputText=vi.fn(async()=>({ok:true as const,value:{text:'',htmls:['<p>候选卡面</p>'],interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,helper:snapshot}}))
  const commitHelperVariables=vi.fn(async()=>({ok:true as const,value:snapshot}))
  const rpc={...frameLeaseRpc,renderOutputText,commitHelperVariables,getHelperSnapshot:async()=>({ok:true as const,value:snapshot})} as unknown as TavernRemote
  const send=(from:unknown,value:Record<string,unknown>)=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),...value}}});dispatchBridge(event)}
  await act(async()=>{view=create(<SpeechBubble remote={rpc} sessionId="display-write" cardId="card" name="灯塔" rawText="卡面" messageId={17}/>,
    {createNodeMock:element=>{if(element.type!=='iframe')return null;const frame={postMessage:vi.fn()};frames.push(frame);queueMicrotask(()=>connectFrame(frame));return {contentWindow:frame}}})})
  const original=view!.root.findByType('iframe')
  await act(async()=>send(frames[0],{action:'helperDisplayRefresh',requestId:'write',storyId:'story',historyRevision:'revision',ids:[0]}))
  const guard=frames[0]!.postMessage.mock.calls.find(([value])=>value.action==='helperDisplayGuard')![0]
  await act(async()=>send(frames[0],{action:'helperDisplayGuardResult',requestId:guard.requestId,ok:true}))
  await act(async()=>send(frames[0],{action:'helperDisplayApplied',requestId:'write'}))
  expect(view!.root.findAllByType('iframe')).toHaveLength(2)
  await act(async()=>send(frames[1],{action:'helperVariablesCommit',requestId:'candidate-write',storyId:'story',historyRevision:'revision',changes:[]}))
  expect(commitHelperVariables).not.toHaveBeenCalled()
  expect(frames[1]!.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperVariablesResult',requestId:'candidate-write',ok:false}),'*')
  const remaining=view!.root.findAllByType('iframe');expect(remaining).toHaveLength(1);expect(remaining[0]).toBe(original)
  expect(frames[0]!.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperDisplayUnlock'}),'*')
})

it('未显示楼层无需重建；拒绝错误序号和陈旧历史，取消迟到的显示发布',async()=>{
  const {registerHelperDisplay}=await import('../src/client/helperDisplay.js')
  const lease={check:vi.fn(),commit:vi.fn(),cancel:vi.fn()},prepare=vi.fn(async()=>lease)
  const stop=registerHelperDisplay('display-bound',prepare)
  const snapshot={...helperSnapshot,messages:[{message_id:0,name:'灯塔',role:'assistant' as const,is_hidden:false,message:'卡面',data:{},extra:{}}]}
  const component=(doc:string)=><SpeechHtmlFrame title="display" srcDoc={doc} widget helperBinding={{sessionId:'display-bound',storyId:'story'}} onHelperRefresh={async()=>snapshot}/>
  const send=(id:string,data:Record<string,unknown>)=>{const event=new Event('message');Object.defineProperties(event,{source:{value:source},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(source),action:'helperDisplayRefresh',requestId:id,storyId:'story',historyRevision:'revision',ids:[0],...data}}});dispatchBridge(event)}
  try{
    await mount(component('old'));await act(async()=>send('bad',{ids:[1]}));await act(async()=>send('stale',{historyRevision:'old'}));expect(prepare).not.toHaveBeenCalled()
    await act(async()=>send('valid',{}));expect(prepare).toHaveBeenCalledOnce();expect(lease.commit).not.toHaveBeenCalled()
    await act(async()=>view!.update(component('new')));expect(lease.cancel).toHaveBeenCalledOnce()
    await act(async()=>send('valid',{action:'helperDisplayApplied'}));expect(lease.commit).not.toHaveBeenCalled()
  }finally{stop()}
})


/** 多卡面属于一个可见消息：真实 React 挂载与真实宿主事件路由协作，只在全体就绪后发一次。 */
it('同一消息的全部卡面就绪才发送显示事件，all 等待新卡后发一次 CHAT_CHANGED',async()=>{
  const {attachHelperEvents}=await import('../src/client/helperEventRouter.js')
  const deliveries:{event:string;args:unknown}[]=[],frames:{postMessage:ReturnType<typeof vi.fn>}[]=[]
  const prepared=new Map<string,{event:string;args:unknown}>()
  const observer=attachHelperEvents('lifecycle-session','story',message=>{
    if(message.action==='helperEventDeliver'){prepared.set(String(message.deliveryId),{event:String(message.listenerId),args:message.args});queueMicrotask(()=>observer.receive({source:'dsh-tavern-card',action:'helperEventPrepared',runtimeId:'observer',deliveryId:message.deliveryId,args:message.args}))}
    if(message.action==='helperEventCancel')prepared.delete(String(message.deliveryId))
    if(message.action==='helperEventExecute'){const pending=prepared.get(String(message.deliveryId));if(!pending)return;prepared.delete(String(message.deliveryId));deliveries.push(pending);queueMicrotask(()=>observer.receive({source:'dsh-tavern-card',action:'helperEventReply',runtimeId:'observer',deliveryId:message.deliveryId,args:pending.args,ok:true}))}
  })
  observer.receive({source:'dsh-tavern-card',action:'helperEventConnect',runtimeId:'observer'})
  for(const name of ['character_message_rendered','chat_id_changed'])observer.receive({source:'dsh-tavern-card',action:'helperEventSubscribe',runtimeId:'observer',listenerId:name,event:name,once:false,position:'normal'})
  const snapshot:HelperSnapshot={...helperSnapshot,messages:[{message_id:0,name:'灯塔',role:'assistant',message:'卡面',is_hidden:false,data:{},extra:{}}]}
  const getHelperSnapshot=vi.fn(async()=>({ok:true as const,value:snapshot}))
  const rpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true,value:{text:'',htmls:['<p>卡一</p>','<p>卡二</p>'],interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,helper:snapshot}}),getHelperSnapshot} as unknown as TavernRemote
  const component=()=> <SpeechBubble remote={rpc} sessionId="lifecycle-session" cardId="card" name="灯塔" rawText="卡面" messageId={9}/>
  const send=(from:unknown,value:Record<string,unknown>)=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),...value}}});dispatchBridge(event)}
  const ready=(frame:unknown,runtimeId:string)=>{send(frame,{action:'helperEventConnect',runtimeId});send(frame,{action:'helperFrameReady',runtimeId})}
  try{
    await act(async()=>{view=create(component(),{createNodeMock:element=>{if(element.type!=='iframe')return null;const frame={postMessage:vi.fn()};frames.push(frame);queueMicrotask(()=>connectFrame(frame));return {contentWindow:frame}}})})
    expect(frames).toHaveLength(2);await act(async()=>ready(frames[0],'a'));expect(deliveries).toEqual([])
    await act(async()=>send(frames[1],{action:'helperFrameReady',runtimeId:'not-connected'}));expect(deliveries).toEqual([])
    await act(async()=>ready(frames[1],'b'));expect(deliveries).toEqual([{event:'character_message_rendered',args:[0,'normal']}])
    await act(async()=>{send(frames[0],{action:'helperFrameReady',runtimeId:'a'});view!.update(component())});expect(deliveries).toHaveLength(1)
    await act(async()=>send(frames[0],{action:'helperDisplayRefresh',requestId:'all',storyId:'story',historyRevision:'revision',ids:null}))
    await act(async()=>{for(const frame of frames){const guard=frame.postMessage.mock.calls.find(([value])=>value.action==='helperDisplayGuard')![0];send(frame,{action:'helperDisplayGuardResult',requestId:guard.requestId,ok:true})}})
    const original=view!.root.findAllByType('iframe')
    await act(async()=>send(frames[0],{action:'helperDisplayApplied',requestId:'all'}));expect(frames).toHaveLength(4);expect(deliveries).toHaveLength(1)
    let staged=view!.root.findAllByType('iframe');expect(staged).toHaveLength(4);expect(staged[0]).toBe(original[0]);expect(staged[1]).toBe(original[1])
    await act(async()=>{ready(frames[2],'c');send(frames[3],{action:'helperFrameReady',runtimeId:'b'})})
    staged=view!.root.findAllByType('iframe');expect(staged).toHaveLength(4);expect(staged[0]).toBe(original[0]);expect(staged[1]).toBe(original[1]);expect(deliveries).toHaveLength(1)
    await act(async()=>ready(frames[3],'d'));expect(deliveries).toEqual([{event:'character_message_rendered',args:[0,'normal']},{event:'character_message_rendered',args:[0,'normal']},{event:'chat_id_changed',args:['story']}])
    const published=view!.root.findAllByType('iframe');expect(published).toHaveLength(2);expect(published[0]).not.toBe(original[0]);expect(published[1]).not.toBe(original[1])
    await act(async()=>send(frames[3],{action:'helperFrameReady',runtimeId:'d'}));expect(deliveries).toHaveLength(3)
  }finally{observer.dispose()}
})

it('纯文本用紧凑剧情上下文发送显示事件，不再补拉完整历史快照',async()=>{
  const {attachHelperEvents}=await import('../src/client/helperEventRouter.js')
  const deliveries:unknown[][]=[]
  let prepared:unknown[]|undefined
  const observer=attachHelperEvents('compact-context','story',message=>{
    if(message.action==='helperEventDeliver'){prepared=message.args;queueMicrotask(()=>observer.receive({source:'dsh-tavern-card',action:'helperEventPrepared',runtimeId:'observer',deliveryId:message.deliveryId,args:message.args}))}
    if(message.action==='helperEventExecute'){
      deliveries.push(prepared??[])
      queueMicrotask(()=>observer.receive({source:'dsh-tavern-card',action:'helperEventReply',runtimeId:'observer',deliveryId:message.deliveryId,args:prepared??[],ok:true}))
    }
  })
  observer.receive({source:'dsh-tavern-card',action:'helperEventConnect',runtimeId:'observer'})
  observer.receive({source:'dsh-tavern-card',action:'helperEventSubscribe',runtimeId:'observer',listenerId:'rendered',event:'character_message_rendered',once:false,position:'normal'})
  const getHelperSnapshot=vi.fn()
  const rpc={...frameLeaseRpc,getHelperSnapshot,renderOutputText:async()=>({ok:true as const,value:{text:'纯文本',html:null,htmls:[],interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
    helperContext:{storyId:'story',historyRevision:'revision',currentMessageId:4,currentMessageRole:'assistant' as const}}})} as unknown as TavernRemote
  try{
    await mount(<SpeechBubble remote={rpc} sessionId="compact-context" cardId="card" name="灯塔" rawText="纯文本" messageId={27}/> )
    await vi.waitFor(()=>expect(deliveries).toEqual([[4,'normal']]))
    expect(getHelperSnapshot).not.toHaveBeenCalled()
    expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  }finally{observer.dispose()}
})

/** 一页中旧气泡停留 H1、新气泡已是 H2；用真实 React 与沙箱回执确认目标选择依据宿主最新快照。 */
it.each(['affected','all'] as const)('新消息追加后 %s 重绘跳过旧显示修订，仍拒绝真正过期请求',async mode=>{
  const {prepareHelperDisplay}=await import('../src/client/helperDisplay.js')
  const frames:{postMessage:ReturnType<typeof vi.fn>}[]=[],counts=new Map<number,number>()
  const messages:HelperSnapshot['messages']=[0,1].map(message_id=>({message_id,name:'灯塔',role:'assistant',is_hidden:false,message:'卡面'+message_id,data:{},extra:{}}))
  const latest=(id:number):HelperSnapshot=>({...helperSnapshot,historyRevision:'H2',currentMessageId:id===17?0:1,messages})
  const getHelperSnapshot=vi.fn(async({messageId}:{messageId:number})=>({ok:true as const,value:latest(messageId)}))
  const renderOutputText=vi.fn(async({messageId}:{messageId:number})=>{
    const count=(counts.get(messageId)??0)+1;counts.set(messageId,count)
    const helper=latest(messageId)
    return {ok:true as const,value:{text:'',htmls:['<p>卡面'+messageId+'</p>'],interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
      helper:messageId===17&&count===1?{...helper,historyRevision:'H1',messages:messages.slice(0,1)}:helper}}
  })
  const rpc={...frameLeaseRpc,getHelperSnapshot,renderOutputText} as unknown as TavernRemote
  const component=<>{[17,27].map(messageId=><SpeechBubble key={messageId} remote={rpc} sessionId="history-display" cardId="card" name="灯塔" rawText={'卡面'+messageId} messageId={messageId}/>)}</>
  const send=(from:unknown,value:Record<string,unknown>)=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),...value}}});dispatchBridge(event)}
  await act(async()=>{view=create(component,{createNodeMock:element=>{if(element.type!=='iframe')return null;const frame={postMessage:vi.fn()};frames.push(frame);queueMicrotask(()=>connectFrame(frame));return {contentWindow:frame}}})})
  expect(frames).toHaveLength(2)
  const original=view!.root.findAllByType('iframe')
  expect(original[0]!.props.srcDoc).toContain('H1');expect(original[1]!.props.srcDoc).toContain('H2')
  await act(async()=>{await expect(prepareHelperDisplay('history-display',{storyId:'another-story',historyRevision:'H2',ids:null})).rejects.toMatchObject({code:'stale'})})
  expect(getHelperSnapshot).not.toHaveBeenCalled()
  await act(async()=>{await expect(prepareHelperDisplay('history-display',{storyId:'story',historyRevision:'H1',ids:null})).rejects.toMatchObject({code:'stale'})})
  expect(renderOutputText).toHaveBeenCalledTimes(2)
  expect(frames.every(frame=>frame.postMessage.mock.calls.every(([value])=>value.action!=='helperDisplayGuard'))).toBe(true)
  await act(async()=>send(frames[1],{action:'helperDisplayRefresh',requestId:'new',storyId:'story',historyRevision:'H2',ids:mode==='all'?null:[1]}))
  const targets=mode==='all'?frames.slice():[frames[1]!]
  if(mode==='affected')expect(frames[0]!.postMessage.mock.calls.some(([value])=>value.action==='helperDisplayGuard')).toBe(false)
  await act(async()=>{for(const frame of targets){const guard=frame.postMessage.mock.calls.find(([value])=>value.action==='helperDisplayGuard')![0];expect(guard.historyRevision).toBe('H2');send(frame,{action:'helperDisplayGuardResult',requestId:guard.requestId,ok:true})}})
  expect(frames[1]!.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperDisplayResult',requestId:'new',ok:true}),'*')
  expect(view!.root.findAllByType('iframe')[0]).toBe(original[0]);expect(view!.root.findAllByType('iframe')[1]).toBe(original[1])
  await act(async()=>send(frames[1],{action:'helperDisplayApplied',requestId:'new'}))
  const staged=view!.root.findAllByType('iframe')
  expect(staged).toHaveLength(mode==='all'?4:3)
  expect(staged[0]).toBe(original[0]);expect(staged[mode==='all'?2:1]).toBe(original[1])
  expect(counts.get(17)).toBe(mode==='all'?2:1);expect(counts.get(27)).toBe(2)
  expect(getHelperSnapshot).toHaveBeenCalledWith({sessionId:'history-display',messageId:17})
  expect(getHelperSnapshot).toHaveBeenCalledWith({sessionId:'history-display',messageId:27})
  await act(async()=>{for(let index=2;index<frames.length;index++){send(frames[index],{action:'helperEventConnect',runtimeId:'updated-'+index});send(frames[index],{action:'helperFrameReady',runtimeId:'updated-'+index})}})
  const updated=view!.root.findAllByType('iframe');expect(updated).toHaveLength(2)
  expect(updated[1]).not.toBe(original[1])
  if(mode==='all'){expect(updated[0]).not.toBe(original[0]);expect(updated[0]!.props.srcDoc).toContain('H2')}
  else expect(updated[0]).toBe(original[0])
})

/** 等待首条消息的后台脚本随剧情通知启动，运行后保持同一沙箱，避免每个新回复重新执行脚本。 */
it('后台脚本空历史等待可由当前剧情通知启动，后续消息及其它剧情通知不重启',async()=>{
  const {notifyHelperStory}=await import('../src/client/helperNotifications.js')
  const trees=parseHelperScriptTrees([{id:'first-script',name:'首消息脚本',enabled:true,content:'window.firstMessageFactory=1'}])
  let available=false
  const getHelperScriptBundle=vi.fn(async()=>({ok:true as const,value:{cardId:'card',revision:'scripts',storyId:'first-story',trees,enabled:true,whitelist:[],
    messageId:available?17:null,...(available?{snapshot:{...helperSnapshot,storyId:'first-story'}}:{})}}))
  const rpc={...frameLeaseRpc,getHelperScriptBundle} as unknown as TavernRemote
  await mount(<HelperScripts remote={rpc} sessionId="first-session"/>)
  expect(getHelperScriptBundle).toHaveBeenCalledOnce();expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  await act(async()=>{notifyHelperStory('first-session','other-story');notifyHelperStory('other-session','first-story')})
  expect(getHelperScriptBundle).toHaveBeenCalledOnce()
  available=true
  await act(async()=>{notifyHelperStory('first-session','first-story');notifyHelperStory('first-session','first-story')})
  expect(getHelperScriptBundle).toHaveBeenCalledTimes(2)
  const running=view!.root.findByType('iframe')
  expect(running.props.srcDoc).toContain('window.firstMessageFactory=1');expect(running.props.sandbox).toBe('allow-scripts')
  await act(async()=>{notifyHelperStory('first-session','first-story');notifyHelperStory('first-session','other-story')})
  expect(getHelperScriptBundle).toHaveBeenCalledTimes(2);expect(view!.root.findByType('iframe')).toBe(running)
  expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({action:'helperSnapshotInvalidated',storyId:'first-story'}),'*')
  await act(async()=>view!.unmount());view=undefined;source.postMessage.mockClear()
  await act(async()=>notifyHelperStory('first-session','first-story'))
  expect(getHelperScriptBundle).toHaveBeenCalledTimes(2);expect(source.postMessage).not.toHaveBeenCalled()
})
it.each(['disabled','failed','empty'] as const)('后台脚本 %s 时普通剧情通知不重试启动',async state=>{
  const {notifyHelperStory}=await import('../src/client/helperNotifications.js')
  const trees=state==='empty'?[]:parseHelperScriptTrees([{id:'script',name:'脚本',enabled:true,content:'window.test=1'}])
  const getHelperScriptBundle=vi.fn(async()=>({ok:true as const,value:{cardId:'card',revision:'scripts',storyId:'waiting-story',trees,enabled:state!=='disabled',whitelist:[],messageId:null,...(state==='failed'?{runtimeError:'脚本快照读取失败'}:{})}}))
  await mount(<HelperScripts remote={{...frameLeaseRpc,getHelperScriptBundle} as unknown as TavernRemote} sessionId="waiting-session"/>)
  await act(async()=>notifyHelperStory('waiting-session','waiting-story'))
  expect(getHelperScriptBundle).toHaveBeenCalledOnce();expect(view!.root.findAllByType('iframe')).toHaveLength(0)
})
/** 脚本编辑布局交互：搜索不丢草稿，跨页签保存校验定位错误，保存成功仍可连续编辑。 */
it('搜索与切换分组保留脚本草稿，非法变量定位到变量页，保存后留在当前脚本',async()=>{
  const trees=parseHelperScriptTrees([{id:'a',name:'晨光',content:'old'},{id:'b',name:'夜色',content:'night'}])
  const saved=vi.fn(),closed=vi.fn()
  const saveCharacterHelperScripts=vi.fn(async(request:{trees:unknown})=>({ok:true,value:{cardId:'card',revision:'v2',trees:request.trees}}))
  await mount(<HelperScriptEditorBody remote={{saveCharacterHelperScripts} as unknown as TavernRemote} library={{cardId:'card',revision:'v1',trees}} onClose={closed} onSaved={saved}/>)
  const click=(label:string)=>view!.root.findAllByType(Btn).find(button=>button.props.children===label)!.props.onClick()
  expect(view!.root.findByProps({'aria-label':'JavaScript 正文'}).props.value).toBe('old')
  expect(view!.root.findAllByType(Btn).find(button=>button.props.children==='上移')!.props.disabled).toBe(true)
  await act(async()=>view!.root.findByProps({'aria-label':'JavaScript 正文'}).props.onChange({target:{value:'edited'}}))
  await act(async()=>view!.root.findByType(SearchInput).props.onChange('夜'))
  await act(async()=>click('夜色'))
  await act(async()=>view!.root.findByType(SearchInput).props.onChange(''))
  await act(async()=>click('晨光'))
  expect(view!.root.findByProps({'aria-label':'JavaScript 正文'}).props.value).toBe('edited')
  await act(async()=>view!.root.findByType(Tabs).props.onChange('data'))
  await act(async()=>view!.root.findByProps({'aria-label':'初始变量（JSON 对象）'}).props.onChange({target:{value:'[]'}}))
  await act(async()=>view!.root.findByType(Tabs).props.onChange('code'))
  await act(async()=>click('保存并重新加载'))
  expect(saveCharacterHelperScripts).not.toHaveBeenCalled()
  expect(view!.root.findByType(Tabs).props.value).toBe('data')
  expect(view!.root.findByProps({role:'alert'}).children.join('')).toContain('晨光')
  await act(async()=>view!.root.findByProps({'aria-label':'初始变量（JSON 对象）'}).props.onChange({target:{value:'{"hp":7}'}}))
  await act(async()=>click('格式化 JSON'))
  expect(view!.root.findByProps({'aria-label':'初始变量（JSON 对象）'}).props.value).toBe('{\n  "hp": 7\n}')
  await act(async()=>{click('保存并重新加载');click('保存并重新加载')})
  expect(saveCharacterHelperScripts).toHaveBeenCalledOnce();expect(saved).toHaveBeenCalledOnce();expect(closed).not.toHaveBeenCalled()
  expect(view!.root.findAllByType(Btn).find(button=>button.props.children==='保存并重新加载')!.props.disabled).toBe(true)
  expect(view!.root.findByProps({'aria-label':'JavaScript 正文'}).props.value).toBe('edited')
})

it('导入先替换草稿并选中新脚本，不直接保存或启用资产',async()=>{
  const saveCharacterHelperScripts=vi.fn()
  await mount(<HelperScriptEditorBody remote={{saveCharacterHelperScripts} as unknown as TavernRemote} library={{cardId:'card',revision:'v1',trees:[]}} onClose={()=>{}} onSaved={()=>{}}/>)
  const file={size:128,text:async()=>JSON.stringify([{id:'imported',name:'导入项',content:'imported code',enabled:false}])} as File
  await act(async()=>view!.root.findByType(FileBtn).props.onFile(file))
  expect(view!.root.findByProps({'aria-label':'JavaScript 正文'}).props.value).toBe('imported code')
  expect(view!.root.findAllByType(Toggle)[0]!.props.checked).toBe(false)
  expect(saveCharacterHelperScripts).not.toHaveBeenCalled()
})

it('脚本诊断必须来自绑定 iframe 的当前运行时，伪造和旧运行时不能改变状态',async()=>{
  const failed=vi.fn(),ready=vi.fn()
  await mount(<SpeechHtmlFrame srcDoc="diagnostic" title="script" helperBinding={{sessionId:'session',storyId:'story'}} onScriptReady={ready} onScriptError={failed}/>)
  const send=(action:string,runtimeId:string,from:unknown=source)=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),action,runtimeId,error:'bad script'}}});dispatchBridge(event)}
  await act(async()=>{send('helperEventConnect','runtime');send('helperScriptDiagnostic','runtime',{});send('helperScriptDiagnostic','stale')})
  expect(failed).not.toHaveBeenCalled()
  await act(async()=>send('helperScriptDiagnostic','runtime'))
  expect(failed).toHaveBeenCalledWith('bad script');expect(ready).toHaveBeenLastCalledWith(false)
})

it('消息选项只接受当前运行时与真实快照，迟到的旧历史不能保留旧按钮',async()=>{
  const snapshot={...helperSnapshot,messages:[{message_id:0,name:'C',role:'assistant' as const,is_hidden:false,message:'text',data:{},extra:{}}]}
  const refresh=vi.fn(async()=>snapshot),failed=vi.fn()
  await mount(<><SpeechHtmlFrame srcDoc="choices" title="script" helperBinding={{sessionId:'session',storyId:'story'}} onScriptReady={()=>{}} onScriptError={failed} onHelperRefresh={refresh}/><ScriptChoices sessionId="session" context={snapshot}/></>)
  const send=(action:string,options:Record<string,unknown>={},from:unknown=source)=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(from),action,runtimeId:'runtime',storyId:'story',historyRevision:'revision',messageId:0,choices:[{label:'Choice',text:'Draft'}],...options}}});dispatchBridge(event)}
  await act(async()=>{send('helperEventConnect');send('helperScriptChoices',{},{});send('helperScriptChoices',{runtimeId:'stale'})})
  expect(refresh).not.toHaveBeenCalled()
  await act(async()=>send('helperScriptChoices'));expect(view!.root.findAllByType(Btn).some(button=>button.props.children==='Choice')).toBe(true)
  await act(async()=>send('helperScriptChoices',{historyRevision:'old'}));expect(failed).toHaveBeenCalled();expect(view!.root.findAllByType(Btn).some(button=>button.props.children==='Choice')).toBe(false)
})

it('旧卡高度回执仅接受本 iframe，原生探测不会覆盖卡片自己报告的收缩高度',async()=>{
 await mount(<SpeechHtmlFrame srcDoc="legacy-height" title="status"/>)
 const send=(data:unknown,from:unknown=source)=>{const event=new Event('message');Object.defineProperties(event,{source:{value:from},data:{value:{runtimeId:frameRuntime(from),...(data as Record<string,unknown>)}}});dispatchBridge(event)}
 await act(async()=>send({type:'iframe-resize',height:430},{}));expect(view!.root.findByType('iframe').props.style.height).toBeUndefined()
 await act(async()=>send({type:'iframe-resize',height:430}));expect(view!.root.findByType('iframe').props.style.height).toBe(430)
 await act(async()=>send({source:'dsh-tavern-card',action:'resize',height:610}));expect(view!.root.findByType('iframe').props.style.height).toBe(430)
 await act(async()=>send({type:'resizeIframe',height:999999}));expect(view!.root.findByType('iframe').props.style.height).toBe(8000)
})

it('单行紧凑卡可缩到 80px 以下，仍保留可见的最小高度',async()=>{
  await mount(<SpeechHtmlFrame srcDoc="compact-height" title="status" widget compact/> )
  const send=(height:number)=>{const event=new Event('message');Object.defineProperties(event,{source:{value:source},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(source),action:'resize',height}}});dispatchBridge(event)}
  expect(view!.root.findByType('iframe').props.style.height).toBe(48)
  await act(async()=>send(31))
  expect(view!.root.findByType('iframe').props.style.height).toBe(31)
  await act(async()=>send(4))
  expect(view!.root.findByType('iframe').props.style.height).toBe(24)
})

/** 超预算诊断必须与实际挂载一致；禁用的脚本集合不应误报运行故障。 */
it.each([true,false])('33 个启用脚本在会话 enabled=%s 时正确发布预算状态',async enabled=>{
  const trees=parseHelperScriptTrees(Array.from({length:33},(_,index)=>({id:'budget-'+index,enabled:true,content:'void 0'})))
  const getHelperScriptBundle=vi.fn(async()=>({ok:true as const,value:{cardId:'card',revision:'budget',storyId:'budget-story',trees,enabled,whitelist:[],messageId:null}}))
  await mount(<HelperScripts remote={{...frameLeaseRpc,getHelperScriptBundle} as unknown as TavernRemote} sessionId="budget-session"/>)
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  const status=scriptStatusStore.getSnapshot().find(item=>item.sessionId==='budget-session')!
  expect(status.state).toBe(enabled?'error':'disabled')
  if(enabled)expect(status.error).toContain('32')
  else expect(status.error).toBeUndefined()
})

it('伪标签加普通 details 渲染为原生折叠与 json 围栏且不挂载 iframe，并正常触发显示完成事件',async()=>{
  const {attachHelperEvents}=await import('../src/client/helperEventRouter.js')
  const deliveries:unknown[][]=[]
  let prepared:unknown[]|undefined
  const observer=attachHelperEvents('plain-details-session','story',message=>{
    if(message.action==='helperEventDeliver'){prepared=message.args;queueMicrotask(()=>observer.receive({source:'dsh-tavern-card',action:'helperEventPrepared',runtimeId:'observer',deliveryId:message.deliveryId,args:message.args}))}
    if(message.action==='helperEventExecute'){
      deliveries.push(prepared??[])
      queueMicrotask(()=>observer.receive({source:'dsh-tavern-card',action:'helperEventReply',runtimeId:'observer',deliveryId:message.deliveryId,args:prepared??[],ok:true}))
    }
  })
  observer.receive({source:'dsh-tavern-card',action:'helperEventConnect',runtimeId:'observer'})
  observer.receive({source:'dsh-tavern-card',action:'helperEventSubscribe',runtimeId:'observer',listenerId:'rendered',event:'character_message_rendered',once:false,position:'normal'})
  const raw=[
    '<Adventurer Profile>',
    '```json',
    '•姓名: 格伦·铁砧',
    '```',
    '<details><summary>____------妖精契约------____</summary>',
    '>契约者: 希尔薇',
    '</details>',
    '<details><summary>状态</summary>',
    '正常',
    '</details>',
    '</Adventurer Profile>',
  ].join('\n')
  const output=presentRenderedOutput(raw,true)
  const parts=splitTemplateDisplay(raw)
  const rpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{...output,parts,interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
    helperContext:{storyId:'story',historyRevision:'rev-1',currentMessageId:4,currentMessageRole:'assistant' as const}}})} as unknown as TavernRemote
  try{
    await mount(<SpeechBubble remote={rpc} sessionId="plain-details-session" cardId="card" name="角色" rawText={raw} messageId={4}/>)
    expect(view!.root.findAllByType('iframe')).toHaveLength(0)
    const markdowns=view!.root.findAllByType(MarkdownText).map(node=>node.props.text)
    expect(markdowns[0]).toBe('```json\n•姓名: 格伦·铁砧\n```')
    expect(markdowns.join('\n')).not.toContain('Adventurer Profile')
    const folds=view!.root.findAllByProps({className:'dsh-tavern-fold'})
    expect(folds).toHaveLength(2)
    expect(folds[0]!.findByType('summary').findByProps({className:'dsh-tavern-foldSummaryText'}).children).toEqual(['____------妖精契约------____'])
    expect(folds[0]!.findByType(MarkdownText).props.text).toBe('>契约者: 希尔薇')
    expect(folds[1]!.findByType('summary').findByProps({className:'dsh-tavern-foldSummaryText'}).children).toEqual(['状态'])
    expect(deliveries).toEqual([[4,'normal']])

    // 关闭交互卡后仍回退为 html 源码围栏，不误删细节内容
    await act(async()=>view!.update(<SpeechBubble remote={rpc} sessionId="plain-details-session" cardId="card" name="角色" rawText={raw} messageId={4} interactiveCards={false}/>))
    expect(view!.root.findAllByProps({className:'dsh-tavern-fold'})).toHaveLength(0)
    expect(view!.root.findAllByType(MarkdownText).map(node=>node.props.text).join('\n')).toContain('```html\n<details>')
  }finally{observer.dispose()}
})

it('普通 details 与真实 iframe 卡面混排时真实卡面的 frameIndex 仍从 0 连续编号，带属性或标题的折叠保持 iframe',async()=>{
  const parts=[
    {kind:'html' as const,text:'<details><summary>纯文本折叠</summary>摘要说明</details>'},
    {kind:'html' as const,text:'<div class="status">真实状态卡</div>'},
    {kind:'html' as const,text:'<details><summary>带外层标题</summary>隔离内容</details>',title:'隔离卡片'},
    {kind:'html' as const,text:'<details class="styled"><summary>带样式类</summary>样式内容</details>'},
  ]
  const rpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{text:'',html:null,htmls:[],parts,interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={rpc} sessionId="mixed-fold" cardId="card" name="角色" rawText="mixed"/>)
  expect(view!.root.findAllByProps({className:'dsh-tavern-fold'})).toHaveLength(1)
  const iframes=view!.root.findAllByType('iframe')
  expect(iframes).toHaveLength(3)
  expect(iframes[0]!.props.srcDoc).toContain('"frameIndex":0')
  expect(iframes[1]!.props.srcDoc).toContain('"frameIndex":1')
  expect(iframes[2]!.props.srcDoc).toContain('"frameIndex":2')
})

it('<summary> 未闭合但以空行分隔正文的纯文本 details 走原生折叠与 MarkdownText，无空行仍回退 iframe',async()=>{
  const raw=[
    '开场引导',
    '',
    '<details>',
    '<summary>你可以在下面选一个出生地',
    '',
    '### 中央大陆',
    '1. 鲁迪乌斯',
    '</details>',
  ].join('\n')
  const output=presentRenderedOutput(raw,true)
  const parts=splitTemplateDisplay(raw)
  const rpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{...output,parts,interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={rpc} sessionId="unclosed-summary" cardId="card" name="角色" rawText={raw}/>)
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  const folds=view!.root.findAllByProps({className:'dsh-tavern-fold'})
  expect(folds).toHaveLength(1)
  expect(folds[0]!.findByType('summary').findByProps({className:'dsh-tavern-foldSummaryText'}).children).toEqual(['你可以在下面选一个出生地'])
  expect(folds[0]!.findByType(MarkdownText).props.text).toBe('### 中央大陆\n1. 鲁迪乌斯')

  const noBlank='<details>\n<summary>无空行未闭合\n正文\n</details>'
  const fallbackRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{...presentRenderedOutput(noBlank,true),
    parts:splitTemplateDisplay(noBlank),interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await act(async()=>view!.update(<SpeechBubble remote={fallbackRpc} sessionId="unclosed-summary-fallback" cardId="card" name="角色" rawText={noBlank}/>))
  expect(view!.root.findAllByProps({className:'dsh-tavern-fold'})).toHaveLength(0)
  expect(view!.root.findAllByType('iframe')).toHaveLength(1)

  // 无空行但紧跟 Markdown 标题/代码围栏的未闭合 <summary> 走原生折叠；相邻无效折叠块各自隔离，不拖累有效折叠。
  const mixed=[
    '<details>',
    '<summary>无空行但紧跟标题',
    '### 中央大陆',
    '1. 鲁迪乌斯',
    '</details>',
    '<details>',
    '<summary>无空行纯文本',
    '普通正文',
    '</details>',
  ].join('\n')
  const mixedRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{...presentRenderedOutput(mixed,true),
    parts:splitTemplateDisplay(mixed),interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await act(async()=>view!.update(<SpeechBubble remote={mixedRpc} sessionId="unclosed-summary-mixed" cardId="card" name="角色" rawText={mixed}/>))
  const mixedFolds=view!.root.findAllByProps({className:'dsh-tavern-fold'})
  expect(mixedFolds).toHaveLength(1)
  expect(mixedFolds[0]!.findByType('summary').findByProps({className:'dsh-tavern-foldSummaryText'}).children).toEqual(['无空行但紧跟标题'])
  expect(mixedFolds[0]!.findByType(MarkdownText).props.text).toBe('### 中央大陆\n1. 鲁迪乌斯')
  const mixedFrames=view!.root.findAllByType('iframe')
  expect(mixedFrames).toHaveLength(1)
  const frameSrcDoc=mixedFrames[0]!.props.srcDoc as string
  const frameBody=frameSrcDoc.slice(frameSrcDoc.indexOf('<body>'))
  expect(frameBody).toContain('无空行纯文本')
  expect(frameBody).not.toContain('无空行但紧跟标题')

  // 宿主 DOM <style> 跨正文与 #31 纯折叠块共存时，无关样式不把折叠块拽进 iframe。
  const withHostCss=[
    '<style>.mes_text { font-family: serif; }</style>',
    '欢迎来到六面世界',
    '<details>',
    '<summary>点击查看出生地<summary>',
    '### 中央大陆',
    '1. 鲁迪乌斯',
    '</details>',
  ].join('\n')
  const hostCssRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{...presentRenderedOutput(withHostCss,true),
    parts:splitTemplateDisplay(withHostCss),interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await act(async()=>view!.update(<SpeechBubble remote={hostCssRpc} sessionId="unclosed-summary-host-css" cardId="card" name="角色" rawText={withHostCss}/>))
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  const hostCssFolds=view!.root.findAllByProps({className:'dsh-tavern-fold'})
  expect(hostCssFolds).toHaveLength(1)
  expect(hostCssFolds[0]!.findByType('summary').findByProps({className:'dsh-tavern-foldSummaryText'}).children).toEqual(['点击查看出生地'])
  expect(hostCssFolds[0]!.findByType(MarkdownText).props.text).toBe('### 中央大陆\n1. 鲁迪乌斯')
})

it('Web GUI 深浅色与 MutationObserver 变更实时向沙箱发送 setColorScheme，不重建 srcDoc',async()=>{
  const observers:Array<()=>void>=[]
  const disconnect=vi.fn()
  class MockMutationObserver {
    constructor(cb:()=>void){observers.push(cb)}
    observe=vi.fn()
    disconnect=disconnect
  }
  let dark=true
  const doc={
    documentElement:{style:{colorScheme:'dark'}},
    body:{hasAttribute:(attr:string)=>attr==='data-ds-dark-theme'&&dark},
  }
  vi.stubGlobal('MutationObserver',MockMutationObserver)
  vi.stubGlobal('document',doc)
  const cardRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{text:'',html:'<div class="card">卡面</div>',
    htmls:['<div class="card">卡面</div>'],parts:[{kind:'html' as const,text:'<div class="card">卡面</div>'}],interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={cardRpc} sessionId="theme-sync" cardId="card" name="灯塔" rawText="卡面"/>)
  const iframe=view!.root.findByType('iframe')
  const initialSrcDoc=iframe.props.srcDoc as string
  expect(initialSrcDoc).toContain('<meta name="color-scheme" content="dark"></head>')
  expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({
    source:'dsh-tavern-card',action:'setColorScheme',colorScheme:'dark',
  }),'*')

  dark=false
  doc.documentElement.style.colorScheme='light'
  await act(async()=>{for(const cb of observers)cb()})
  expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({
    source:'dsh-tavern-card',action:'setColorScheme',colorScheme:'light',
  }),'*')
  expect(view!.root.findByType('iframe').props.srcDoc).toBe(initialSrcDoc)
  await act(async()=>view!.unmount());view=undefined
  expect(disconnect).toHaveBeenCalled()
})

it('只含原生 details 折叠块的气泡点击复制按钮仍写入展开文本而非空串',async()=>{
  const {setSpeakerHeader}=await import('../src/client/displayPrefs.js')
  const writeText=vi.fn(async()=>undefined)
  vi.stubGlobal('navigator',{clipboard:{writeText}})
  const raw='<details><summary>妖精契约</summary>\n>契约者: 希尔薇<br/>契约状态: 稳定\n</details>'
  const output=presentRenderedOutput(raw,true)
  const parts=splitTemplateDisplay(raw)
  const foldRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{...output,parts,interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  try{
    setSpeakerHeader(true)
    await mount(<SpeechBubble remote={foldRpc} sessionId="fold-copy" cardId="card" name="角色" rawText={raw}/>)
    const copyBtn=view!.root.findByProps({className:'dsh-tavern-speechCopy'}).findByType(IconBtn)
    await act(async()=>{copyBtn.props.onClick()})
    expect(writeText).toHaveBeenCalledWith('妖精契约\n>契约者: 希尔薇\n>契约状态: 稳定')
  }finally{setSpeakerHeader(false)}
})

it('交互模式对 MarkdownText 与报错回退统一归一化安全 HTML，关闭交互卡保持原样',async()=>{
  const raw='<font color="#ff6699">「早上好！」</font><br><b>欢迎来到星港</b>\n<img src="https://example.com/cg.png" alt="封面">'
  const normalized='「早上好！」  \n**欢迎来到星港**\n![封面](https://example.com/cg.png)'
  const okRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{
    text:raw,html:null,htmls:[],parts:[{kind:'markdown' as const,text:raw}],interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
  }})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={okRpc} sessionId="norm-on" cardId="card" name="角色" rawText={raw}/>)
  expect(view!.root.findByType(MarkdownText).props.text).toBe(normalized)

  // 关闭交互卡时不改写 Markdown 原文。
  await mount(<SpeechBubble remote={okRpc} sessionId="norm-off" cardId="card" name="角色" rawText={raw} interactiveCards={false}/>)
  expect(view!.root.findByType(MarkdownText).props.text).toBe(raw)

  // 渲染失败回退路径与 NativeAssistantFallback 对齐：交互开启时归一化，关闭交互卡时维持原样。
  const failRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:false as const,error:{message:'渲染失败'}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={failRpc} sessionId="norm-err" cardId="card" name="角色" rawText={raw}/>)
  expect(view!.root.findByType(MarkdownText).props.text).toBe(normalized)

  await mount(<SpeechBubble remote={failRpc} sessionId="norm-err-off" cardId="card" name="角色" rawText={raw} interactiveCards={false}/>)
  expect(view!.root.findByType(MarkdownText).props.text).toBe(raw)
})

it('相邻纯文本 <details> 与状态卡片 <div> 在气泡中分别走原生折叠和独立 iframe',async()=>{
  const raw='<details><summary>行动选项</summary>\n1. 探索酒馆\n2. 离开村庄\n</details>\n<div class="mvu-status">HP: 100</div>'
  const output=presentRenderedOutput(raw,true)
  const parts=splitTemplateDisplay(raw)
  const mixedRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{
    ...output,parts,interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
  }})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={mixedRpc} sessionId="mixed-fold-card" cardId="card" name="角色" rawText={raw}/>)
  const folds=view!.root.findAllByProps({className:'dsh-tavern-fold'})
  expect(folds).toHaveLength(1)
  expect(folds[0]!.findByType('summary').findByProps({className:'dsh-tavern-foldSummaryText'}).children).toEqual(['行动选项'])
  expect(folds[0]!.findByType(MarkdownText).props.text).toBe('1. 探索酒馆\n2. 离开村庄')
  const frames=view!.root.findAllByType('iframe')
  expect(frames).toHaveLength(1)
  expect(frames[0]!.props.srcDoc).toContain('<div class="mvu-status">HP: 100</div>')
})

it('readHostColorScheme 在宿主启动期未设置 style.colorScheme 时回退读取 data-ds-theme-source',async()=>{
  const {readHostColorScheme}=await import('../src/client/displayPrefs.js')
  let darkAttr=false
  let sourceAttr:string|null='dark'
  vi.stubGlobal('document',{
    documentElement:{style:{colorScheme:''},getAttribute:(name:string)=>name==='data-ds-theme-source'?sourceAttr:null},
    body:{hasAttribute:(attr:string)=>attr==='data-ds-dark-theme'&&darkAttr},
  })
  expect(readHostColorScheme()).toBe('dark')
  sourceAttr='light'
  expect(readHostColorScheme()).toBe('light')
  sourceAttr='system'
  expect(readHostColorScheme()).toBe('light')
  darkAttr=true
  expect(readHostColorScheme()).toBe('dark')
  darkAttr=false
  sourceAttr=null
  expect(readHostColorScheme()).toBeUndefined()
})

it('角色详情页交互卡预览同步宿主主题 setColorScheme 且不重建 srcDoc',async()=>{
  const {CharacterInteractivePreview}=await import('../src/client/panel/characters.js')
  const observers:Array<()=>void>=[]
  const disconnect=vi.fn()
  class MockMutationObserver {
    constructor(cb:()=>void){observers.push(cb)}
    observe=vi.fn()
    disconnect=disconnect
  }
  let dark=true
  const doc={
    documentElement:{style:{colorScheme:'dark'},getAttribute:()=>null},
    body:{hasAttribute:(attr:string)=>attr==='data-ds-dark-theme'&&dark},
  }
  vi.stubGlobal('MutationObserver',MockMutationObserver)
  vi.stubGlobal('document',doc)
  await mount(<CharacterInteractivePreview html="<div class='cover'>封面</div>" firstMes="开场" alternateGreetings={[]} name="角色" title="预览"/>)
  const iframe=view!.root.findByType('iframe')
  const initialSrcDoc=iframe.props.srcDoc as string
  expect(initialSrcDoc).toContain('<meta name="color-scheme" content="dark"></head>')
  expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({
    source:'dsh-tavern-card',action:'setColorScheme',colorScheme:'dark',
  }),'*')

  dark=false
  doc.documentElement.style.colorScheme='light'
  await act(async()=>{for(const cb of observers)cb()})
  expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({
    source:'dsh-tavern-card',action:'setColorScheme',colorScheme:'light',
  }),'*')
  expect(view!.root.findByType('iframe').props.srcDoc).toBe(initialSrcDoc)
  await act(async()=>view!.unmount());view=undefined
  expect(disconnect).toHaveBeenCalled()
})

it('渲染失败回退路径将纯 <details> 保留为安全围栏而不吞掉正文，同时去除外层自定义伪标签',async()=>{
  const raw=[
    '<Adventurer Profile>',
    '```json',
    '{"hp":10}',
    '```',
    '<details><summary>____------妖精契约------____</summary>',
    '>契约者: 希尔薇',
    '</details>',
    '</Adventurer Profile>',
  ].join('\n')
  const failRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:false as const,error:{message:'服务暂不可用'}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={failRpc} sessionId="err-preserve-details" cardId="card" name="角色" rawText={raw}/>)
  const shown=view!.root.findByType(MarkdownText).props.text as string
  expect(shown).toContain('```json\n{"hp":10}\n```')
  expect(shown).toContain('```html\n<details><summary>____------妖精契约------____</summary>')
  expect(shown).toContain('>契约者: 希尔薇')
  expect(shown).not.toContain('Adventurer Profile')
})

it('全局关闭交互卡时流式阶段不隐藏 HTML、不归一化 Markdown，并向续写流传入 allowHtml=false',async()=>{
  const streamSource=new MutableSessionEventSource()
  const events:SessionEvent[]=[]
  const add=(type:string,data:unknown)=>{
    const event={type,data,seq:events.length,time:0,...(type.endsWith('/message')?{surfaceOp:'append'}:{})} as SessionEvent
    events.push(event);streamSource.append({type:'event',event});return event.seq
  }
  add('turn/start',{turn:1})
  add('assistant/message',{turn:1,step:1,message:createAssistantMessage({content:[{type:'text',text:'旧台词\n<html><body><script>window.x='}],source:{provider:'fixture',model:'fixture'}}),stream:[{type:'chunk',time:0,chunk:{type:'finish',reason:{kind:'max-tokens'}}}]})
  add('turn/end',{turn:1,reason:{kind:'completed'}})
  add('turn/start',{turn:2})
  add('user/message',createUserMessage({content:[{type:'text',text:CONTINUE_INSTRUCTION_PREFIX+'继续'}],source:{kind:'dsh-tavern',form:'notice',summary:'续写'}}))
  const pendingRpc={...frameLeaseRpc,renderOutputText:()=>new Promise<never>(()=>{})} as unknown as TavernRemote
  try{
    setGlobalInteractiveCards(false)
    await mount(<SpeechBubble remote={pendingRpc} sessionId="global-off-stream" cardId="card" name="角色"
      rawText="<font color='red'><b>光</b></font>1;</script></body></html>尾声" streaming turn={2} streamSource={streamSource} interactiveCards={true}/>)
    expect(view!.root.findAllByProps({role:'status'})).toHaveLength(0)
    const shown=view!.root.findByType(MarkdownText).props.text as string
    expect(shown).toContain("<font color='red'><b>光</b></font>")
    expect(shown).not.toContain('<html><body>')
  }finally{
    setGlobalInteractiveCards(true)
  }
})

it('绑定重载前后都不含真实 iframe 时保持折叠投影挂载，含真实 iframe 时仍按新投影重建',async()=>{
  let foldCalls=0
  const foldRpc={...frameLeaseRpc,renderOutputText:async()=>{
    foldCalls+=1
    const body=foldCalls===1?'>契约者: 希尔薇':'>契约者: 希尔薇（已更新）'
    return {ok:true as const,value:{text:'',html:null,htmls:[],
      parts:[{kind:'html' as const,text:`<details><summary>妖精契约</summary>\n${body}\n</details>`}],
      interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}}
  }} as unknown as TavernRemote
  markdownLifecycle.mounts=0
  await mount(<SpeechBubble remote={foldRpc} sessionId="keep-fold-mount" cardId="card" name="角色"
    rawText="<details><summary>妖精契约</summary>\n>契约者: 希尔薇\n</details>" bindingRevision="rev-1"/>)
  expect(markdownLifecycle.mounts).toBe(1)
  expect(view!.root.findByType(MarkdownText).props.text).toBe('>契约者: 希尔薇')

  await act(async()=>view!.update(<SpeechBubble remote={foldRpc} sessionId="keep-fold-mount" cardId="card" name="角色"
    rawText="<details><summary>妖精契约</summary>\n>契约者: 希尔薇\n</details>" bindingRevision="rev-2"/>))
  expect(foldCalls).toBe(2)
  expect(markdownLifecycle.mounts).toBe(1)
  expect(view!.root.findByType(MarkdownText).props.text).toBe('>契约者: 希尔薇（已更新）')

  await act(async()=>view!.unmount());view=undefined
  let iframeCalls=0
  const cardRpc={...frameLeaseRpc,renderOutputText:async()=>{
    iframeCalls+=1
    return {ok:true as const,value:{text:`正文${iframeCalls}`,html:null,htmls:[],
      parts:[{kind:'markdown' as const,text:`正文${iframeCalls}`},{kind:'html' as const,text:`<div class="card">卡面${iframeCalls}</div>`}],
      interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}}
  }} as unknown as TavernRemote
  markdownLifecycle.mounts=0
  await mount(<SpeechBubble remote={cardRpc} sessionId="remount-iframe" cardId="card" name="角色"
    rawText="正文<div class='card'>卡面</div>" bindingRevision="rev-1"/>)
  expect(markdownLifecycle.mounts).toBe(1)
  await act(async()=>view!.update(<SpeechBubble remote={cardRpc} sessionId="remount-iframe" cardId="card" name="角色"
    rawText="正文<div class='card'>卡面</div>" bindingRevision="rev-2"/>))
  expect(iframeCalls).toBe(2)
  expect(markdownLifecycle.mounts).toBe(2)
})

it('单段非整页 HTML 片段启用紧凑高度，SpeechHtmlFrame 切换 srcDoc 同步复位高度不丢失后续 resize',async()=>{
  const fragRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{text:'',html:null,htmls:[],
    parts:[{kind:'html' as const,text:'<div class="bar">HP 100</div>'}],interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={fragRpc} sessionId="single-frag-compact" cardId="card" name="角色" rawText="frag"/>)
  expect(view!.root.findByType('iframe').props.style.height).toBe(48)

  const coverRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{text:'',html:null,htmls:[],
    parts:[{kind:'html' as const,text:'<!DOCTYPE html><html><body><div>封面</div></body></html>'}],interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}})} as unknown as TavernRemote
  await act(async()=>view!.update(<SpeechBubble remote={coverRpc} sessionId="full-doc-cover" cardId="card" name="角色" rawText="cover"/>))
  expect(view!.root.findByType('iframe').props.style.height).toBeUndefined()

  await act(async()=>view!.unmount());view=undefined
  await mount(<SpeechHtmlFrame srcDoc="doc-a" title="status" widget compact/>)
  const sendResize=(height:number)=>{
    const event=new Event('message')
    Object.defineProperties(event,{source:{value:source},data:{value:{source:'dsh-tavern-card',runtimeId:frameRuntime(source),action:'resize',height}}})
    dispatchBridge(event)
  }
  await act(async()=>sendResize(120))
  expect(view!.root.findByType('iframe').props.style.height).toBe(120)
  await act(async()=>view!.update(<SpeechHtmlFrame srcDoc="doc-b" title="status" widget compact/>))
  expect(view!.root.findByType('iframe').props.style.height).toBe(48)
  await act(async()=>{connectFrame();sendResize(96)})
  expect(view!.root.findByType('iframe').props.style.height).toBe(96)
})

it('复制按钮对 Markdown 归一化、pendingHtml 下仍展开纯 details、纯 iframe 卡不复制空串，旧 htmls 正文在前',async()=>{
  const writeText=vi.fn(async()=>undefined)
  vi.stubGlobal('navigator',{clipboard:{writeText}})
  try{
    setSpeakerHeader(true)
    const pendingFoldRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{
      text:'<font color="gold"><b>标题</b></font>',html:null,htmls:[],pendingHtml:true,
      parts:[
        {kind:'markdown' as const,text:'<font color="gold"><b>标题</b></font>'},
        {kind:'html' as const,text:'<details><summary>契约</summary>\n>希尔薇\n</details>'},
      ],
      interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
    }})} as unknown as TavernRemote
    await mount(<SpeechBubble remote={pendingFoldRpc} sessionId="copy-pending-fold" cardId="card" name="角色" rawText="raw"/>)
    await act(async()=>{view!.root.findByProps({className:'dsh-tavern-speechCopy'}).findByType(IconBtn).props.onClick()})
    expect(writeText).toHaveBeenLastCalledWith('**标题**\n\n契约\n>希尔薇')

    writeText.mockClear()
    const iframeOnlyRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{
      text:'',html:null,htmls:[],parts:[{kind:'html' as const,text:'<div class="card">纯交互卡</div>'}],
      interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
    }})} as unknown as TavernRemote
    await act(async()=>view!.update(<SpeechBubble remote={iframeOnlyRpc} sessionId="copy-iframe-only" cardId="card" name="角色" rawText="<div class='card'>纯交互卡</div>"/>))
    await act(async()=>{view!.root.findByProps({className:'dsh-tavern-speechCopy'}).findByType(IconBtn).props.onClick()})
    expect(writeText).not.toHaveBeenCalled()

    const legacyRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{
      text:'开场正文',html:null,htmls:['<details><summary>折叠块</summary>明细</details>'],parts:[],
      interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
    }})} as unknown as TavernRemote
    await act(async()=>view!.update(<SpeechBubble remote={legacyRpc} sessionId="copy-legacy-order" cardId="card" name="角色" rawText="raw"/>))
    await act(async()=>{view!.root.findByProps({className:'dsh-tavern-speechCopy'}).findByType(IconBtn).props.onClick()})
    expect(writeText).toHaveBeenLastCalledWith('开场正文\n\n折叠块\n明细')
  }finally{
    setSpeakerHeader(false)
  }
})

it('冷加载续写楼层即使 rawText 不含特殊符号也抑制 plainReadyFallback，等待服务端结果',async()=>{
  const streamSource=new MutableSessionEventSource()
  const events:SessionEvent[]=[]
  const add=(type:string,data:unknown)=>{
    const event={type,data,seq:events.length,time:0,...(type.endsWith('/message')?{surfaceOp:'append'}:{})} as SessionEvent
    events.push(event);streamSource.append({type:'event',event});return event.seq
  }
  add('turn/start',{turn:1})
  add('assistant/message',{turn:1,step:1,message:createAssistantMessage({content:[{type:'text',text:"台词<UpdateVariable>_.add('hp',"}],source:{provider:'fixture',model:'fixture'}}),stream:[{type:'chunk',time:0,chunk:{type:'finish',reason:{kind:'max-tokens'}}}]})
  add('turn/end',{turn:1,reason:{kind:'completed'}})
  add('turn/start',{turn:2})
  add('user/message',createUserMessage({content:[{type:'text',text:CONTINUE_INSTRUCTION_PREFIX+'继续'}],source:{kind:'dsh-tavern',form:'notice',summary:'续写'}}))
  const pendingRpc={...frameLeaseRpc,renderOutputText:()=>new Promise<never>(()=>{})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={pendingRpc} sessionId="cold-continuation" cardId="card" name="角色"
    rawText="2);巡逻完成" turn={2} streamSource={streamSource}/>)
  expect(view!.root.findAllByType(MarkdownText)).toHaveLength(0)
  expect(view!.root.findAllByType(Skeleton)).toHaveLength(1)

  await act(async()=>view!.update(<SpeechBubble remote={pendingRpc} sessionId="cold-normal" cardId="card" name="角色"
    rawText="普通纯文本" turn={1} streamSource={streamSource}/>))
  expect(view!.root.findAllByType(MarkdownText)).toHaveLength(1)
  expect(view!.root.findByType(MarkdownText).props.text).toBe('普通纯文本')
})

it('旧格式返回空 parts 数组与非空 htmls 时，DisplayProjection 与 renderedHasIframeHtml 与 onCopy 口径一致',async()=>{
  let calls=0
  const legacyCardRpc={...frameLeaseRpc,renderOutputText:async()=>{
    calls+=1
    return {ok:true as const,value:{
      text:`正文${calls}`,html:null,htmls:[`<div class="card">旧卡${calls}</div>`],parts:[],
      interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
    }}
  }} as unknown as TavernRemote
  markdownLifecycle.mounts=0
  await mount(<SpeechBubble remote={legacyCardRpc} sessionId="legacy-empty-parts" cardId="card" name="角色"
    rawText="<div class='card'>旧卡</div>" bindingRevision="rev-1"/>)
  expect(view!.root.findAllByType('iframe')).toHaveLength(1)
  expect(view!.root.findByType('iframe').props.srcDoc).toContain('旧卡1')
  expect(markdownLifecycle.mounts).toBe(1)

  await act(async()=>view!.update(<SpeechBubble remote={legacyCardRpc} sessionId="legacy-empty-parts" cardId="card" name="角色"
    rawText="<div class='card'>旧卡</div>" bindingRevision="rev-2"/>))
  expect(calls).toBe(2)
  expect(view!.root.findByType('iframe').props.srcDoc).toContain('旧卡2')
  expect(markdownLifecycle.mounts).toBe(2)
})

it('原生折叠标题以纯 React 渲染行内 Markdown 且拒绝原始 HTML，零宽标题回退默认文案，并透传 textInteractionSource',async()=>{
  const parts=[
    {kind:'markdown' as const,text:'普通正文'},
    {kind:'html' as const,text:'<details><summary>**加粗** *斜体* `HP: 100` ~~旧~~ \\*转义\\*</summary>详情体</details>'},
    {kind:'html' as const,text:'<details><summary>&lt;img src=x onerror=alert(1)&gt;</summary>安全正文</details>'},
    {kind:'html' as const,text:'<details><summary>&#x200b;</summary>无标题内容</details>'},
    {kind:'html' as const,text:`<details><summary>${'*'.repeat(4000)}${'`'.repeat(4000)}</summary>压力测试</details>`},
  ]
  const rpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{
    text:'普通正文',html:null,htmls:[],parts,interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
  }})} as unknown as TavernRemote
  const started=performance.now()
  await mount(<SpeechBubble remote={rpc} sessionId="summary-md" cardId="card" name="角色" rawText="summary" messageId={9}/>)
  expect(performance.now()-started).toBeLessThan(1000)

  const folds=view!.root.findAllByProps({className:'dsh-tavern-fold'})
  expect(folds).toHaveLength(4)
  const firstSummary=folds[0]!.findByProps({className:'dsh-tavern-foldSummaryText'})
  expect(firstSummary.findByType('strong').children).toEqual(['加粗'])
  expect(firstSummary.findByType('em').children).toEqual(['斜体'])
  expect(firstSummary.findByType('code').children).toEqual(['HP: 100'])
  expect(firstSummary.findByType('del').children).toEqual(['旧'])
  expect(firstSummary.children.join('')).toContain('*转义*')

  const htmlSummary=folds[1]!.findByProps({className:'dsh-tavern-foldSummaryText'})
  expect(view!.root.findAllByType('img')).toHaveLength(0)
  expect(htmlSummary.children).toEqual(['<img src=x onerror=alert(1)>'])

  const zwspSummary=folds[2]!.findByProps({className:'dsh-tavern-foldSummaryText'})
  expect(zwspSummary.children).toEqual(['详情'])

  const markdowns=view!.root.findAllByType(MarkdownText)
  expect(markdowns.every(node=>node.props.textInteractionSource===true)).toBe(true)

  await act(async()=>view!.update(<SpeechBubble remote={rpc} sessionId="summary-md-no-id" cardId="card" name="角色" rawText="summary"/>))
  expect(view!.root.findAllByType(MarkdownText).every(node=>node.props.textInteractionSource===false)).toBe(true)
})

it('流式阶段提前渲染已完成纯 <details> 并实时续播正文，streaming->handoff 复用同一 key 不重挂 MarkdownText',async()=>{
  const raw='<details><summary>状态栏</summary>生命：100</details>\n\n后续实时台词'
  let resolveRender!: (value: {ok:true;value:Record<string,unknown>}) => void
  const rpc={...frameLeaseRpc,renderOutputText:()=>new Promise(resolve=>{resolveRender=resolve})} as unknown as TavernRemote
  markdownLifecycle.mounts=0
  await mount(<SpeechBubble remote={rpc} sessionId="stream-details-handoff" cardId="card" name="角色" rawText={raw} streaming/>)
  expect(view!.root.findAllByType('iframe')).toHaveLength(0)
  expect(view!.root.findAllByProps({className:'dsh-tavern-fold'})).toHaveLength(1)
  expect(view!.root.findAllByType(MarkdownText).map(n=>n.props.text)).toEqual(['生命：100','后续实时台词'])
  const mountsWhileStreaming=markdownLifecycle.mounts

  // streaming: true -> false 进入 handoffActive，共享 streaming-part-* key，不卸载重挂 MarkdownText / Fold。
  await act(async()=>view!.update(<SpeechBubble remote={rpc} sessionId="stream-details-handoff" cardId="card" name="角色" rawText={raw} streaming={false}/>))
  expect(markdownLifecycle.mounts).toBe(mountsWhileStreaming)
  expect(view!.root.findAllByProps({className:'dsh-tavern-fold'})).toHaveLength(1)
  expect(view!.root.findAllByType(MarkdownText).map(n=>n.props.text)).toEqual(['生命：100','后续实时台词'])

  // 服务端就绪后切换为正式投影。
  await act(async()=>resolveRender({ok:true,value:{...presentRenderedOutput(raw,true),parts:splitTemplateDisplay(raw),interactiveCards:true,
    whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false}}))
  expect(view!.root.findAllByProps({className:'dsh-tavern-fold'})).toHaveLength(1)
})

it('归一化清空文本片段时不渲染空白 MarkdownText 占位，冷加载骨架期间禁用复制不泄露原始 EJS',async()=>{
  const emptyLeadRpc={...frameLeaseRpc,renderOutputText:async()=>({ok:true as const,value:{
    text:'',html:null,htmls:[],
    parts:[{kind:'markdown' as const,text:'<font color="gold"></font>'},{kind:'html' as const,text:'<details><summary>状态</summary>正常</details>'}],
    interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
  }})} as unknown as TavernRemote
  await mount(<SpeechBubble remote={emptyLeadRpc} sessionId="skip-empty-md" cardId="card" name="角色" rawText="<details/>"/>)
  const markdowns=view!.root.findAllByType(MarkdownText)
  expect(markdowns).toHaveLength(1)
  expect(markdowns[0]!.props.text).toBe('正常')

  await act(async()=>view!.unmount());view=undefined
  const writeText=vi.fn(async()=>undefined)
  vi.stubGlobal('navigator',{clipboard:{writeText}})
  const pendingRpc={...frameLeaseRpc,renderOutputText:()=>new Promise<never>(()=>{})} as unknown as TavernRemote
  try{
    setSpeakerHeader(true)
    await mount(<SpeechBubble remote={pendingRpc} sessionId="cold-ejs-copy" cardId="card" name="角色" rawText="<% const secret = 1 %>\n你好"/>)
    expect(view!.root.findAllByType(Skeleton)).toHaveLength(1)
    const copyBtn=view!.root.findByProps({className:'dsh-tavern-speechCopy'}).findByType(IconBtn)
    expect(copyBtn.props.disabled).toBe(true)
    await act(async()=>{await copyBtn.props.onClick()})
    expect(writeText).not.toHaveBeenCalled()
  }finally{
    setSpeakerHeader(false)
  }
})

it('无 iframe 的纯折叠气泡响应 helperDisplayRefresh 时原地更新而不递增投影 key，不折叠已展开的 <details>',async()=>{
  const {prepareHelperDisplay}=await import('../src/client/helperDisplay.js')
  const {attachHelperEvents}=await import('../src/client/helperEventRouter.js')
  const deliveries:string[]=[]
  const eventsByDelivery=new Map<string,string>()
  const observer=attachHelperEvents('inplace-refresh','story',message=>{
    if(message.action==='helperEventDeliver'){
      eventsByDelivery.set(String(message.deliveryId),String(message.listenerId))
      queueMicrotask(()=>observer.receive({source:'dsh-tavern-card',action:'helperEventPrepared',runtimeId:'obs',deliveryId:message.deliveryId,args:message.args}))
    }
    if(message.action==='helperEventExecute'){
      deliveries.push(eventsByDelivery.get(String(message.deliveryId))??'')
      queueMicrotask(()=>observer.receive({source:'dsh-tavern-card',action:'helperEventReply',runtimeId:'obs',deliveryId:message.deliveryId,args:[],ok:true}))
    }
  })
  observer.receive({source:'dsh-tavern-card',action:'helperEventConnect',runtimeId:'obs'})
  observer.receive({source:'dsh-tavern-card',action:'helperEventSubscribe',runtimeId:'obs',listenerId:'character_message_rendered',event:'character_message_rendered',once:false,position:'normal'})
  observer.receive({source:'dsh-tavern-card',action:'helperEventSubscribe',runtimeId:'obs',listenerId:'chat_id_changed',event:'chat_id_changed',once:false,position:'normal'})
  const snapshot:HelperSnapshot={...helperSnapshot,messages:[{message_id:0,name:'灯塔',role:'assistant',is_hidden:false,message:'fold',data:{},extra:{}}]}
  let version=1
  const rpc={...frameLeaseRpc,
    getHelperSnapshot:async()=>({ok:true as const,value:snapshot}),
    renderOutputText:async()=>({ok:true as const,value:{
      text:'',html:null,htmls:[],
      parts:[{kind:'html' as const,text:`<details><summary>状态</summary>生命：${version*100}</details>`}],
      interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
      helperContext:{storyId:'story',historyRevision:'revision',currentMessageId:0,currentMessageRole:'assistant' as const},
    }}),
  } as unknown as TavernRemote
  try{
    markdownLifecycle.mounts=0
    await mount(<SpeechBubble remote={rpc} sessionId="inplace-refresh" cardId="card" name="灯塔" rawText="<details/>" messageId={5}/>)
    expect(markdownLifecycle.mounts).toBe(1)
    expect(view!.root.findByType(MarkdownText).props.text).toBe('生命：100')
    expect(deliveries).toEqual(['character_message_rendered'])

    version=2
    const lease=await prepareHelperDisplay('inplace-refresh',{storyId:'story',historyRevision:'revision',ids:null})
    await act(async()=>{lease.commit();await Promise.resolve();await Promise.resolve()})
    await vi.waitFor(()=>expect(deliveries).toEqual(['character_message_rendered','character_message_rendered','chat_id_changed']))
    expect(markdownLifecycle.mounts).toBe(1)
    expect(view!.root.findByType(MarkdownText).props.text).toBe('生命：200')
  }finally{
    observer.dispose()
  }
})

it('无 iframe 的 in-place 刷新在收口失败回滚到旧值时不重发多余的 character_message_rendered',async()=>{
  const {prepareHelperDisplay}=await import('../src/client/helperDisplay.js')
  const {attachHelperEvents}=await import('../src/client/helperEventRouter.js')
  let failNextExecute=false
  const deliveries:string[]=[]
  const eventsByDelivery=new Map<string,string>()
  const observer=attachHelperEvents('inplace-rollback','story',message=>{
    if(message.action==='helperEventDeliver'){
      eventsByDelivery.set(String(message.deliveryId),String(message.listenerId))
      queueMicrotask(()=>observer.receive({source:'dsh-tavern-card',action:'helperEventPrepared',runtimeId:'obs',deliveryId:message.deliveryId,args:message.args}))
    }
    if(message.action==='helperEventExecute'){
      const name=eventsByDelivery.get(String(message.deliveryId))??''
      deliveries.push(name)
      const fail=failNextExecute&&name==='character_message_rendered'
      queueMicrotask(()=>observer.receive({source:'dsh-tavern-card',action:'helperEventReply',runtimeId:'obs',deliveryId:message.deliveryId,args:[],ok:!fail,...(fail?{error:'监听器失败'}:{})}))
    }
  })
  observer.receive({source:'dsh-tavern-card',action:'helperEventConnect',runtimeId:'obs'})
  observer.receive({source:'dsh-tavern-card',action:'helperEventSubscribe',runtimeId:'obs',listenerId:'character_message_rendered',event:'character_message_rendered',once:false,position:'normal'})
  const snapshot:HelperSnapshot={...helperSnapshot,messages:[{message_id:0,name:'灯塔',role:'assistant',is_hidden:false,message:'fold',data:{},extra:{}}]}
  let version=1
  const rpc={...frameLeaseRpc,
    getHelperSnapshot:async()=>({ok:true as const,value:snapshot}),
    renderOutputText:async()=>({ok:true as const,value:{
      text:'',html:null,htmls:[],
      parts:[{kind:'html' as const,text:`<details><summary>状态</summary>生命：${version*100}</details>`}],
      interactiveCards:true,whitelist:[],greetings:[],greetingIndex:0,canSwipeGreeting:false,
      helperContext:{storyId:'story',historyRevision:'revision',currentMessageId:0,currentMessageRole:'assistant' as const},
    }}),
  } as unknown as TavernRemote
  try{
    markdownLifecycle.mounts=0
    await mount(<SpeechBubble remote={rpc} sessionId="inplace-rollback" cardId="card" name="灯塔" rawText="<details/>" messageId={5}/>)
    expect(deliveries).toEqual(['character_message_rendered'])
    expect(view!.root.findByType(MarkdownText).props.text).toBe('生命：100')

    version=2
    failNextExecute=true
    const lease=await prepareHelperDisplay('inplace-rollback',{storyId:'story',historyRevision:'revision',ids:[0]})
    await act(async()=>{lease.commit();await Promise.resolve();await Promise.resolve()})
    await vi.waitFor(()=>expect(view!.root.findByType(MarkdownText).props.text).toBe('生命：100'))
    await act(async()=>{await Promise.resolve();await Promise.resolve()})
    // 仅在首屏和失败的 V2 尝试各发 1 次；回滚到已发布的 V1 时不得再发第 3 次。
    expect(deliveries).toEqual(['character_message_rendered','character_message_rendered'])
    expect(markdownLifecycle.mounts).toBe(1)
  }finally{
    observer.dispose()
  }
})
