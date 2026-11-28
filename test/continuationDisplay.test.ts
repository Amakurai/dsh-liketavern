/** 真实消息形状的续写展示：机读命令跨消息闭合，只读清理尾段，普通输入和缓存保留。 */
import { expect,it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { createAssistantMessage,createUserMessage } from '@deepseek-ai/dsh-llm'
import { CONTINUE_INSTRUCTION_PREFIX } from '../src/core/dshPrompt.js'
import { continuationDisplaySources, continuationDisplayText, continuationStreamText } from '../src/core/continuationDisplay.js'
import { continuedMarkdown } from '../src/core/continuationMarkdown.js'
import { presentRenderedOutput } from '../src/core/displaySanitize.js'
import { parsePlainDetailsBlocks } from '../src/core/plainDetails.js'

function fixture(owned=true,prefix="普通台词<UpdateVariable>_.add('hp',"){
  const events:SessionEvent[]=[]
  const add=(type:string,data:unknown)=>events.push({type,data,seq:events.length,time:0,...(type==='assistant/message'?{surfaceOp:'append'}:{})} as SessionEvent)
  const assistant=(turn:number,text:string,reason='stop')=>{
    add('assistant/message',{turn,step:1,message:createAssistantMessage({content:[{type:'text',text}],source:{provider:'fixture',model:'fixture'}}),
      stream:[{type:'chunk',time:0,chunk:{type:'finish',reason:{kind:reason}}}]})
    return events.at(-1)!.seq
  }
  const next=(turn:number)=>{add('turn/start',{turn});add('user/message',createUserMessage({content:[{type:'text',text:CONTINUE_INSTRUCTION_PREFIX+'继续'}],source:owned?{kind:'dsh-tavern',form:'notice',summary:'续写'}:{kind:'user'}}))}
  add('turn/start',{turn:1});assistant(1,prefix,'max-tokens');add('turn/end',{turn:1,reason:{kind:'completed'}})
  return {events,add,assistant,next}
}

it('只隐藏真正续写中的半条命令，当前可见台词与原历史保留',()=>{
  const f=fixture();f.next(2)
  const text='2);</UpdateVariable>续写后的台词',seq=f.assistant(2,text),before=JSON.stringify(f.events)
  expect(continuationDisplayText(f.events,seq,text,text)).toBe('续写后的台词')
  expect(JSON.stringify(f.events)).toBe(before)
  expect(continuationDisplayText(f.events,seq,'独立预览',text)).toBe(text)
  const ordinary=fixture(false);ordinary.next(2);const ordinarySeq=ordinary.assistant(2,text)
  expect(continuationDisplayText(ordinary.events,ordinarySeq,text,text)).toBe(text)
})

it('连续续写保持机读状态，已完成的第一步之后不重复借用旧前文',()=>{
  const f=fixture();f.next(2);f.assistant(2,'2);','max-tokens');f.add('turn/end',{turn:2,reason:{kind:'completed'}});f.next(3)
  const text='</UpdateVariable>最后台词',seq=f.assistant(3,text)
  expect(continuationDisplayText(f.events,seq,text,text)).toBe('最后台词')
  const step=f.assistant(3,'第二步台词')
  expect(continuationDisplayText(f.events,step,'第二步台词','第二步台词')).toBe('第二步台词')
})

it('按需快照只选真实续写链，普通历史和独立预览不读取前文',()=>{
  const f=fixture();const first=f.events.find(event=>event.type==='assistant/message')!.seq
  f.next(2);const second=f.assistant(2,'2);','max-tokens');f.add('turn/end',{turn:2,reason:{kind:'completed'}})
  f.next(3);const raw='</UpdateVariable>最后台词',third=f.assistant(3,raw)
  expect(continuationDisplaySources(f.events,third,raw).map(event=>event.seq)).toEqual([second,first])
  expect(continuationDisplaySources(f.events,third,'独立预览')).toEqual([])
  const ordinary=fixture(false);ordinary.next(2);const seq=ordinary.assistant(2,'普通用户接话')
  expect(continuationDisplaySources(ordinary.events,seq,'普通用户接话')).toEqual([])
  f.add('turn/end',{turn:3,reason:{kind:'completed'}});f.next(4);const fourth=f.assistant(4,'下一轮')
  expect(continuationDisplaySources(f.events,fourth,'下一轮').map(event=>event.seq)).toEqual([third])
})

it('展示使用已提交模板结果，仅收起跨消息协议，不重跑或吞掉卡面',()=>{
  const f=fixture();f.next(2)
  const raw='2);</UpdateVariable><%= committed %>',seq=f.assistant(2,raw)
  const html='<html><body><button>已物化卡面</button></body></html>'
  expect(continuationDisplayText(f.events,seq,raw,'2);</UpdateVariable>'+html)).toBe(html)
})

it('长聊天的正常续写以最近的正常回复为展示边界，不累计所有历史触发截断链预算',()=>{
  const f=fixture()
  let seq=0,text=''
  for(let turn=2;turn<=70;turn++){
    f.next(turn);text=turn===2?'2);</UpdateVariable>正常巡逻完成。':'第 '+turn+' 次正常巡逻。';seq=f.assistant(turn,text)
    f.add('turn/end',{turn,reason:{kind:'completed'}})
  }
  expect(continuationDisplayText(f.events,seq,text,text)).toBe(text)
})

/** 卡片只在续写完成的消息中物化，完整前文不重复，源消息和变量命令保持只读。 */
it('跨多次截断拼回完整卡片，仅保留未完成的 HTML 和当前台词',()=>{
  const completed='<div>之前的完整卡</div>'
  const prefix='<!doctype html><html><body><button id="counter">计数</button><script>window.count='
  const f=fixture(true,completed+'\n之前的台词。\n'+prefix)
  f.next(2);f.assistant(2,'1;','max-tokens');f.add('turn/end',{turn:2,reason:{kind:'completed'}});f.next(3)
  const tail="</script></body></html>\n当前台词。<UpdateVariable>_.add('hp',1);</UpdateVariable>"
  const seq=f.assistant(3,tail),before=JSON.stringify(f.events)
  const visible=presentRenderedOutput(continuationDisplayText(f.events,seq,tail,tail),true)
  expect(visible).toEqual({text:'当前台词。',html:prefix+'1;</script></body></html>',htmls:[prefix+'1;</script></body></html>']})
  expect(JSON.stringify(f.events)).toBe(before)
  f.add('turn/end',{turn:3,reason:{kind:'completed'}});f.next(4)
  const next=f.assistant(4,'下一轮台词')
  expect(continuationDisplayText(f.events,next,'下一轮台词','下一轮台词')).toBe('下一轮台词')
})

it.each([
  ['```html\n<div><button>按钮', '</button></div>\n```', '<div><button>按钮</button></div>'],
  ['<div><button id="x">按钮</button></div><script>document.getElementById("x").onclick=()=>', '{};</script>', '<div><button id="x">按钮</button></div><script>document.getElementById("x").onclick=()=>{};</script>'],
])('围栏和相邻脚本跨消息闭合后仍留在同一卡面：%s',(prefix,tail,html)=>{
  const f=fixture(true,'旧台词\n'+prefix);f.next(2);const seq=f.assistant(2,tail)
  expect(presentRenderedOutput(continuationDisplayText(f.events,seq,tail,tail),true).htmls).toEqual([html])
})

it('已完成卡片不随续写重复执行，普通用户输入不能借用前一张卡',()=>{
  const prefix='<div>旧卡</div>',f=fixture(true,prefix);f.next(2)
  const seq=f.assistant(2,'新台词')
  expect(continuationDisplayText(f.events,seq,'新台词','新台词')).toBe('新台词')
  const user=fixture(false,'<div>');user.next(2);const tail='普通内容</div>',userSeq=user.assistant(2,tail)
  expect(continuationDisplayText(user.events,userSeq,tail,tail)).toBe(tail)
})

it('跨消息卡片只能复用已提交的模板结果，缺失快照明确失败',()=>{
  const f=fixture(true,'<% print("<div>模板卡片") %>');f.next(2)
  const tail='尾部</div>',seq=f.assistant(2,tail)
  expect(continuationDisplayText(f.events,seq,tail,tail,()=>'<div>已提交卡片')).toBe('<div>已提交卡片尾部</div>')
  expect(()=>continuationDisplayText(f.events,seq,tail,tail,()=>undefined)).toThrow('模板尚未提交')
  expect(()=>continuationDisplayText(f.events,seq,tail,tail,()=>'<div>'+'灯'.repeat(90000))).toThrow('256 KiB')
})

it('更早的未提交模板不属于待补全卡面时，不阻断后续纯 HTML 续写',()=>{
  const f=fixture(true,'<% print("旧台词") %>');f.next(2)
  const prefix=f.assistant(2,'<div>卡面','max-tokens');f.add('turn/end',{turn:2,reason:{kind:'completed'}});f.next(3)
  const tail='尾部</div>',seq=f.assistant(3,tail)
  expect(continuationDisplayText(f.events,seq,tail,tail,event=>event.seq===prefix?'<div>卡面':undefined)).toBe('<div>卡面尾部</div>')
})

/** 真实输出上限可落在任意字符；按每个切分点验证，不能只覆盖标签之间的理想边界。 */
it.each([
  '<html><body><button id="count">计数</button><script>window.count=1;</script></body></html>',
  '<!doctype html><html><body><button>计数</button></body></html>',
  '```html\n<button id="count">计数</button><script>window.count=1;</script>\n```',
])('任意字符截断的卡面续写保持完整展示：%s',html=>{
  const expected=presentRenderedOutput(html,true)
  for(let at=1;at<html.length;at++){
    const first=html.slice(0,at),tail=html.slice(at),f=fixture(true,'旧台词\n'+first);f.next(2)
    const seq=f.assistant(2,tail)
    const visible=presentRenderedOutput(continuationDisplayText(f.events,seq,tail,tail),true)
    const previous=presentRenderedOutput(first,true)
    // HTML 允许省略最后的 </html>。前文已经构成完整卡面时，只收起补写闭标签，不运行第二张卡。
    expect(visible,'截断位置 '+at+'，前文 '+first).toEqual(previous.htmls.length&&!previous.pendingHtml
      ? {html:null,htmls:[],text:''}:expected)
  }
})

it.each([
  ['说明\n```js\nconst example = "','<html><body><button>只是示例</button></body></html>";\n```'],
  ['说明\n~~~javascript\nconst example = "','<div><button>只是示例</button></div>";\n~~~'],
  ['内联示例：`','<html><body><button>只是示例</button></body></html>`，继续说明'],
])('普通代码示例的续写不能提升成可运行卡片：%s',(prefix,tail)=>{
  const f=fixture(true,prefix);f.next(2);const seq=f.assistant(2,tail)
  const visible=presentRenderedOutput(continuationDisplayText(f.events,seq,tail,tail),true)
  expect(visible.htmls).toEqual([])
  expect(visible.pendingHtml).toBeUndefined()
  expect(visible.text).toContain('只是示例')
  expect(visible.text).not.toContain('说明\n')
})

it.each([
  '```javascript\nconst example = "<html><body><button>示例</button></body></html>";\n```',
  '~~~js\nconst example = "<div><button>示例</button></div>";\n~~~',
  '`<html><body><button>示例</button></body></html>`',
  '``<div title="`">示例</div>``',
])('代码示例每个字符的截断都不会变成卡面：%s',source=>{
  for(let at=1;at<source.length;at++){
    const f=fixture(true,'说明\n'+source.slice(0,at)),tail=source.slice(at);f.next(2);const seq=f.assistant(2,tail)
    const shown=presentRenderedOutput(continuationDisplayText(f.events,seq,tail,tail),true)
    expect(shown.htmls,'截断位置 '+at).toEqual([])
    expect(shown.pendingHtml,'截断位置 '+at).toBeUndefined()
  }
})

it('代码块结束后的独立卡片仍可运行，代码内部的 HTML 不进入沙箱',()=>{
  const f=fixture(true,'```js\nconst example="');f.next(2)
  const html='<div><button>真实卡片</button></div>',tail='<html><body>只读示例</body></html>";\n```\n台词\n'+html,seq=f.assistant(2,tail)
  const shown=presentRenderedOutput(continuationDisplayText(f.events,seq,tail,tail),true)
  expect(shown.htmls).toEqual([html]);expect(shown.text).toContain('只读示例');expect(shown.text).toContain('台词')
})

it('跨消息的真实脚本保留模板字符串及协议标签字面量，外部 MVU 命令仍隐藏',()=>{
  const html='<html><body><button>卡片</button><script>const example=`<UpdateVariable>文本</UpdateVariable>`;</script></body></html>'
  for(let at=1;at<html.indexOf('</script>');at++){
    const f=fixture(true,'旧台词\n'+html.slice(0,at)),tail=html.slice(at)+'<UpdateVariable>_.add("hp",1);</UpdateVariable>'
    f.next(2);const seq=f.assistant(2,tail)
    const shown=presentRenderedOutput(continuationDisplayText(f.events,seq,tail,tail),true)
    expect(shown,'截断位置 '+at).toEqual({html,htmls:[html],text:''})
  }
})

it('围栏在行尾无换行处切分不产生空代码块，行中切分不凭空多插空行',()=>{
  // LF：前文无尾换行，续写以 \n``` 收口
  expect(continuedMarkdown('<Adventurer Profile>\n```json\n{"hp": 10}','\n```\n<details><summary>契约</summary>\n>希尔薇\n</details>\n</Adventurer Profile>'))
    .toEqual({start:21,text:'<details><summary>契约</summary>\n>希尔薇\n</details>\n</Adventurer Profile>'})
  // CRLF：前文在 \r\n 前或 \r|\n 处切分都不产生空代码块
  expect(continuedMarkdown('```json\r\n{"hp": 10}','\r\n```\r\n后续台词')).toEqual({start:0,text:'后续台词'})
  expect(continuedMarkdown('```json\r\n{"hp": 10}\r','\n```\r\n后续台词')).toEqual({start:0,text:'后续台词'})
  // 行尾切分后继续下一行 JSON：只剥离结束前文行的单个换行，保留刻意留出的空行
  expect(continuedMarkdown('```json\n{"a": 1,','\n"b": 2}\n```\n后文')).toEqual({start:0,text:'```json\n"b": 2}\n```\n后文'})
  expect(continuedMarkdown('```json\n{"a": 1,','\n\n"b": 2}\n```\n后文')).toEqual({start:0,text:'```json\n\n"b": 2}\n```\n后文'})
  // 流式阶段只到达单个 \n 时不闪现空 JSON 块
  expect(continuedMarkdown('```json\n{"hp": 10}','\n')).toEqual({start:0,text:''})
})

it('引用块与列表缩进围栏续写剥离容器前缀，且不破坏代码内比较符或合法缩进',()=>{
  expect(continuedMarkdown('> ```json\n> {"a": 1,\n','> "b": 2}\n> ```\n> 后文'))
    .toEqual({start:2,text:'```json\n"b": 2}\n```\n> 后文'})
  expect(continuedMarkdown('> > ```json\n> > {\n> >   "a": 1,\n','> >   "b": 2\n> > }\n> > ```\n> > 后文'))
    .toEqual({start:4,text:'```json\n  "b": 2\n}\n```\n> > 后文'})
  // 切分落在引用前缀中间（> | "b": 2}）同样剥净剩余前缀空格
  expect(continuedMarkdown('> ```json\n> {"a": 1,\n>',' "b": 2}\n> ```\n> 后文'))
    .toEqual({start:2,text:'```json\n"b": 2}\n```\n> 后文'})
  // 切分落在代码正文中间时不得把 `> b)` 误当引用块前缀删掉
  expect(continuedMarkdown('> ```js\n> if (a ','> b) {\n>   run()\n> }\n> ```\n> 后文'))
    .toEqual({start:2,text:'```js\n> b) {\n  run()\n}\n```\n> 后文'})
  // 列表项内围栏与列表续行围栏：只剥除列表容器缩进，保留 JSON 自身的两空格缩进
  expect(continuedMarkdown('- ```json\n  {\n    "a": 1,\n','    "b": 2\n  }\n  ```\n- 后文'))
    .toEqual({start:2,text:'```json\n  "b": 2\n}\n```\n- 后文'})
  expect(continuedMarkdown('10. Item:\n    ```json\n    {\n      "a": 1,\n','      "b": 2\n    }\n    ```\n后文'))
    .toEqual({start:14,text:'```json\n  "b": 2\n}\n```\n后文'})
})

it('全空白行内代码续写不重复补外层空格，非空白行内代码仍安全加垫',()=>{
  expect(continuedMarkdown('a `',' ` b')).toEqual({start:2,text:'` ` b'})
  expect(continuedMarkdown('a `','  ` b')).toEqual({start:2,text:'`  ` b'})
  expect(continuedMarkdown('a `foo',' ` b')).toEqual({start:2,text:'` ` b'})
  expect(continuedMarkdown('a `foo','bar` b')).toEqual({start:2,text:'` bar ` b'})
})

it('allowHtml=false 跳过跨消息 HTML 重组以免重复卡片，但保留跨消息机读隐藏与普通代码围栏续写',()=>{
  // Issue #31 未闭合 summary 的 details 跨消息切分：关闭交互卡时不把前文半截 details 重复塞回续写
  const detailsPrev='前言\n<details>\n<summary>你可以从列表中选择一个家庭\n\n### 中央大陆\n'
  const detailsTail='1. 鲁迪乌斯\n</details>\n尾声'
  const f1=fixture(true,detailsPrev);f1.next(2);const seq1=f1.assistant(2,detailsTail)
  expect(continuationDisplayText(f1.events,seq1,detailsTail,detailsTail,undefined,{allowHtml:false})).toBe(detailsTail)
  const f1Stream=fixture(true,detailsPrev);f1Stream.next(2)
  expect(continuationStreamText(f1Stream.events,2,undefined,'1. 鲁迪乌斯',undefined,{allowHtml:false})).toBe('1. 鲁迪乌斯')
  // 默认（allowHtml: true）仍完整拼回并可原生解析
  const reassembled=continuationDisplayText(f1.events,seq1,detailsTail,detailsTail)
  const pres=presentRenderedOutput(reassembled,true)
  expect(pres.htmls).toHaveLength(1)
  expect(parsePlainDetailsBlocks(pres.htmls[0]!)).not.toBeNull()
  expect(pres.text).toBe('尾声')

  // allowHtml=false 仍隐藏跨消息 <UpdateVariable> 并续包 ```json 围栏
  const f2=fixture(true,"台词<UpdateVariable>_.add('hp',");f2.next(2)
  const tail2='2);</UpdateVariable>后续台词',seq2=f2.assistant(2,tail2)
  expect(continuationDisplayText(f2.events,seq2,tail2,tail2,undefined,{allowHtml:false})).toBe('后续台词')

  const f3=fixture(true,'<status1>\n```json\n{"a": 1,\n');f3.next(2)
  const tail3='"b": 2}\n```\n</status1> 后续',seq3=f3.assistant(2,tail3)
  expect(continuationDisplayText(f3.events,seq3,tail3,tail3,undefined,{allowHtml:false}))
    .toBe('```json\n"b": 2}\n```\n后续')
})

it('Issue #28 独占行自定义伪标签被续写拦腰切分时不泄漏残片，跨消息孤立闭标签也被安全清理',()=>{
  const issue28='<Adventurer Profile>\n```json\n•姓名: 格伦·铁砧\n•性别: 男\n•种族: 矮人\n```\n<details><summary>____------妖精契约------____</summary>\n>契约者: 希尔薇\n</details>\n</Adventurer Profile>'
  for(let at=1;at<issue28.length;at++){
    const pre=issue28.slice(0,at),cur=issue28.slice(at)
    const f=fixture(true,pre);f.next(2);const seq=f.assistant(2,cur)
    const cont=continuationDisplayText(f.events,seq,cur,cur)
    const shown=presentRenderedOutput(cont,true)
    expect(shown.text,'截断位置 '+at).not.toMatch(/Adventurer|Profile/i)
    expect(shown.text,'截断位置 '+at).not.toContain('```json\n\n```')
    expect(shown.text,'截断位置 '+at).not.toMatch(/^>\s*\n```json/)
    expect(shown.pendingHtml,'截断位置 '+at).toBeUndefined()
    for(const html of shown.htmls)expect(parsePlainDetailsBlocks(html),'截断位置 '+at).not.toBeNull()
  }

  // 非独占行内孤立闭标签（前文独占开标签，续写行内收尾）
  const fInline=fixture(true,'<Adventurer Profile>\n```json\n{"a": 1}\n```\n');fInline.next(2)
  const inlineTail='</Adventurer Profile>    后续台词',seqInline=fInline.assistant(2,inlineTail)
  expect(continuationDisplayText(fInline.events,seqInline,inlineTail,inlineTail)).toBe('后续台词')

  // 闭标签本身被拦腰切分且同行带正文
  const fMidClose=fixture(true,'<status1>\n```json\n{"hp": 10}\n```\n</sta');fMidClose.next(2)
  const midCloseTail='tus1> 后续台词',seqMidClose=fMidClose.assistant(2,midCloseTail)
  expect(continuationDisplayText(fMidClose.events,seqMidClose,midCloseTail,midCloseTail)).toBe('后续台词')

  // 保护规则：代码示例、缩进代码、注释、<script> 与本段新开成对标签不得被误删
  const fProtected=fixture(true,'<status1>\n```json\n{"hp": 10}\n```\n</status1>\n');fProtected.next(2)
  const protectedTail='`</status1>`\n```md\n</status1>\n```\n    </status1>\n<status1>\n新状态\n</status1>'
  const seqProtected=fProtected.assistant(2,protectedTail)
  expect(continuationDisplayText(fProtected.events,seqProtected,protectedTail,protectedTail)).toBe(protectedTail)

  // 未闭合 HTML 注释内的伪标签切分不得被误删
  const fComment=fixture(true,'<!-- note\n<Adventurer');fComment.next(2)
  const commentTail=' Profile>\n-->\n正文',seqComment=fComment.assistant(2,commentTail)
  expect(continuationDisplayText(fComment.events,seqComment,commentTail,commentTail)).toBe(commentTail)

  // 前文遗留的未闭合 HTML 注释、HTML/XML 围栏、<script>/<style> 跨边界进入续写时不得误删内部闭标签，
  // 且闭合之后的正文孤立闭标签仍能被正常清理
  const fCarryComment=fixture(true,'<status1>\n<!-- note\n');fCarryComment.next(2)
  const carryCommentTail='</status1>\n-->\n</status1> 正文',seqCarryComment=fCarryComment.assistant(2,carryCommentTail)
  expect(continuationDisplayText(fCarryComment.events,seqCarryComment,carryCommentTail,carryCommentTail))
    .toBe('</status1>\n-->\n正文')

  for(const [lang,body] of [['html','<div>hi</div>'],['xml','<item/>']] as const){
    const fFenceSplit=fixture(true,'```'+lang+'\n<Adventurer');fFenceSplit.next(2)
    const fenceSplitTail=' Profile>\n'+body+'\n```',seqFenceSplit=fFenceSplit.assistant(2,fenceSplitTail)
    expect(continuationDisplayText(fFenceSplit.events,seqFenceSplit,fenceSplitTail,fenceSplitTail,undefined,{allowHtml:false}))
      .toBe(fenceSplitTail)
  }

  const fHtmlFence=fixture(true,'<status1>\n```html\n<div>');fHtmlFence.next(2)
  const htmlFenceTail='</status1></div>\n```\n</status1> 后续',seqHtmlFence=fHtmlFence.assistant(2,htmlFenceTail)
  expect(continuationDisplayText(fHtmlFence.events,seqHtmlFence,htmlFenceTail,htmlFenceTail,undefined,{allowHtml:false}))
    .toBe('</status1></div>\n```\n后续')

  const fScript=fixture(true,'<status1>\n<script>const s="');fScript.next(2)
  const scriptTail='</status1>";</script>\n</status1> 正文',seqScript=fScript.assistant(2,scriptTail)
  expect(continuationDisplayText(fScript.events,seqScript,scriptTail,scriptTail,undefined,{allowHtml:false}))
    .toBe('</status1>";</script>\n正文')

  const fStyle=fixture(true,'<status1>\n<style>/* ');fStyle.next(2)
  const styleTail='</status1> */</style>\n</status1> 正文',seqStyle=fStyle.assistant(2,styleTail)
  expect(continuationDisplayText(fStyle.events,seqStyle,styleTail,styleTail,undefined,{allowHtml:false}))
    .toBe('</status1> */</style>\n正文')

  // 续写中新开的带属性自定义元素（如 `<status-1 data-x="1">...`）须保留配对闭标签
  const fCustomElem=fixture(true,'<status-1>\n```json\n{"a":1}\n```\n');fCustomElem.next(2)
  const customElemTail='<status-1 data-x="1">widget</status-1>',seqCustomElem=fCustomElem.assistant(2,customElemTail)
  expect(continuationDisplayText(fCustomElem.events,seqCustomElem,customElemTail,customElemTail))
    .toBe(customElemTail)
})

it('Issue #31 未闭合 summary 的 details 任意字符切分均完整重组并可原生折叠',()=>{
  const issue31='<details>\n<summary>你可以从列表中选择一个家庭和地区，或者你可能希望出生在一个与列表中的任何角色都无关的随机家庭中。\n\n### 中央大陆，菲托亚领地，布耶纳村：\n1. 鲁迪乌斯·格雷拉特。\n2. 希露菲叶特。\n</details>'
  for(let at=1;at<issue31.length;at++){
    const pre=issue31.slice(0,at),cur=issue31.slice(at)
    const f=fixture(true,pre);f.next(2);const seq=f.assistant(2,cur)
    const shown=presentRenderedOutput(continuationDisplayText(f.events,seq,cur,cur),true)
    expect(shown.htmls,'截断位置 '+at).toEqual([issue31])
    expect(shown.text,'截断位置 '+at).toBe('')
    expect(parsePlainDetailsBlocks(shown.htmls[0]!),'截断位置 '+at).not.toBeNull()
  }
})

it('流式事件源先落盘本条 stop 消息但 seq 尚未同步时，仍保持续写边界且不误串后续步骤',()=>{
  const f=fixture(true,"普通台词<UpdateVariable>_.add('hp',");f.next(2)
  const full='2);</UpdateVariable>巡逻完成'
  f.assistant(2,full,'stop')
  // 同一条消息（完整或尚未冲刷完最后几字）在 seq 仍为 undefined 时不闪现半条命令
  expect(continuationStreamText(f.events,2,undefined,full)).toBe('巡逻完成')
  expect(continuationStreamText(f.events,2,undefined,'2);</UpdateVariable>巡逻')).toBe('巡逻')
  // 即便同批已附带 turn/end 仍识别为同一条消息
  f.add('turn/end',{turn:2,reason:{kind:'completed'}})
  expect(continuationStreamText(f.events,2,undefined,full)).toBe('巡逻完成')
  // 同轮后续新步骤的不同文本不得重新借用上一轮前文
  expect(continuationStreamText(f.events,2,undefined,'第二步新台词')).toBe('第二步新台词')
  // 若同轮在 firstStop 后又出现了后续消息，即便前缀巧合也不再借用前文
  const f2=fixture(true,"普通台词<UpdateVariable>_.add('hp',");f2.next(2)
  f2.assistant(2,full,'stop')
  f2.assistant(2,'第二步台词','stop')
  expect(continuationStreamText(f2.events,2,undefined,full)).toBe(full)
})

it('HTML5 未引号属性引号（如 <script a=x"b>）在单轮与跨轮续写中均不破坏脚本/样式不透明边界',()=>{
  // 单轮续写正文内含 `<script a=x"b>`：JS 字符串中的 `</status1>` 不得被剥离，外部孤立 `</status1>` 正常清理
  const fInline=fixture(true,'<status1>\n```json\n{"a":1}\n```\n');fInline.next(2)
  const inlineTail='<script a=x"b>const s="</status1>";</script>\n</status1> 正文'
  const seqInline=fInline.assistant(2,inlineTail)
  expect(continuationDisplayText(fInline.events,seqInline,inlineTail,inlineTail,undefined,{allowHtml:false}))
    .toBe('<script a=x"b>const s="</status1>";</script>\n正文')

  // 跨轮 `<script a=x"b>` 与 `<style a=x"b>`：前文开启的原始文本容器保护续写内字符串，闭合后再清理孤立闭标签
  const fCrossScript=fixture(true,'<status1>\n<script a=x"b>const s="');fCrossScript.next(2)
  const crossScriptTail='</status1>";</script>\n</status1> 正文'
  const seqCrossScript=fCrossScript.assistant(2,crossScriptTail)
  expect(continuationDisplayText(fCrossScript.events,seqCrossScript,crossScriptTail,crossScriptTail,undefined,{allowHtml:false}))
    .toBe('</status1>";</script>\n正文')

  const fCrossStyle=fixture(true,'<status1>\n<style a=x"b>/* ');fCrossStyle.next(2)
  const crossStyleTail='</status1> */</style>\n</status1> 正文'
  const seqCrossStyle=fCrossStyle.assistant(2,crossStyleTail)
  expect(continuationDisplayText(fCrossStyle.events,seqCrossStyle,crossStyleTail,crossStyleTail,undefined,{allowHtml:false}))
    .toBe('</status1> */</style>\n正文')
})

it('跨轮命名空间数字标签、带属性自定义元素与成对多词/raw-text 伪标签保持一致净化边界',()=>{
  // 命名空间冒号后允许数字（如 `<ns:01>`）与本段带属性同名标签保护
  const fNs=fixture(true,'<ns:01>\n```json\n{"a":1}\n```\n');fNs.next(2)
  const nsTail='<ns:01 data-v="1">keep</ns:01>\n</ns:01> 后续'
  const seqNs=fNs.assistant(2,nsTail)
  expect(continuationDisplayText(fNs.events,seqNs,nsTail,nsTail))
    .toBe('<ns:01 data-v="1">keep</ns:01>\n后续')

  // 跨轮带属性自定义元素 `<my-widget data-x="1">`：前文或续写带属性时均保留其闭合标签，不被误删
  const fAttrPrev=fixture(true,'<my-widget data-x="1">\n内容\n');fAttrPrev.next(2)
  const attrPrevTail='</my-widget> 后续'
  const seqAttrPrev=fAttrPrev.assistant(2,attrPrevTail)
  expect(continuationDisplayText(fAttrPrev.events,seqAttrPrev,attrPrevTail,attrPrevTail)).toBe(attrPrevTail)

  const fAttrCur=fixture(true,'<my-widget>\n```json\n{"a":1,\n');fAttrCur.next(2)
  const attrCurTail='"b":2}\n```\n</my-widget> 后续\n<my-widget data-x="1">widget</my-widget>'
  const seqAttrCur=fAttrCur.assistant(2,attrCurTail)
  expect(continuationDisplayText(fAttrCur.events,seqAttrCur,attrCurTail,attrCurTail))
    .toBe('```json\n"b":2}\n```\n</my-widget> 后续\n<my-widget data-x="1">widget</my-widget>')

  // 跨轮成对全小写多词安全伪标签 `<time status>...</time status>`（含围栏跨轮与行内收尾、拦腰切分）
  const fLowerFence=fixture(true,'<time status>\n```json\n{"day":1,\n');fLowerFence.next(2)
  const lowerFenceTail='"hour":12}\n```\n</time status>'
  const seqLowerFence=fLowerFence.assistant(2,lowerFenceTail)
  expect(continuationDisplayText(fLowerFence.events,seqLowerFence,lowerFenceTail,lowerFenceTail))
    .toBe('```json\n"hour":12}\n```\n')

  const fLowerInline=fixture(true,'<time status>\n正文\n');fLowerInline.next(2)
  const lowerInlineTail='</time status> 后续台词'
  const seqLowerInline=fLowerInline.assistant(2,lowerInlineTail)
  expect(continuationDisplayText(fLowerInline.events,seqLowerInline,lowerInlineTail,lowerInlineTail))
    .toBe('后续台词')

  const fLowerSplit=fixture(true,'<time ');fLowerSplit.next(2)
  const lowerSplitTail='status>\n```json\n{"day":1}\n```\n</time status>'
  const seqLowerSplit=fLowerSplit.assistant(2,lowerSplitTail)
  expect(continuationDisplayText(fLowerSplit.events,seqLowerSplit,lowerSplitTail,lowerSplitTail))
    .toBe('```json\n{"day":1}\n```\n')

  // 跨轮成对 Tier 2 raw-text 多词伪标签 `<Style Guide>...</Style Guide>`（含围栏、#31 details、行内收尾与切分）
  const fRawFence=fixture(true,'<Style Guide>\n```json\n{"a":1,\n');fRawFence.next(2)
  const rawFenceTail='"b":2}\n```\n</Style Guide>'
  const seqRawFence=fRawFence.assistant(2,rawFenceTail)
  expect(continuationDisplayText(fRawFence.events,seqRawFence,rawFenceTail,rawFenceTail))
    .toBe('```json\n"b":2}\n```\n')

  const fRawDetails=fixture(true,'<Style Guide>\n<details>\n<summary>样式说明\n\n### 条目\n');fRawDetails.next(2)
  const rawDetailsTail='1. 简洁\n</details>\n</Style Guide>'
  const seqRawDetails=fRawDetails.assistant(2,rawDetailsTail)
  const shownRawDetails=presentRenderedOutput(continuationDisplayText(fRawDetails.events,seqRawDetails,rawDetailsTail,rawDetailsTail),true)
  expect(shownRawDetails.text).toBe('')
  expect(shownRawDetails.htmls).toHaveLength(1)
  expect(parsePlainDetailsBlocks(shownRawDetails.htmls[0]!)).not.toBeNull()

  const fRawInline=fixture(true,'<Style Guide>\n说明\n');fRawInline.next(2)
  const rawInlineTail='</Style Guide> 后续正文'
  const seqRawInline=fRawInline.assistant(2,rawInlineTail)
  expect(continuationDisplayText(fRawInline.events,seqRawInline,rawInlineTail,rawInlineTail))
    .toBe('后续正文')

  const fRawSplitOpen=fixture(true,'<Style ');fRawSplitOpen.next(2)
  const rawSplitOpenTail='Guide>\n```json\n{"a":1}\n```\n</Style Guide>'
  const seqRawSplitOpen=fRawSplitOpen.assistant(2,rawSplitOpenTail)
  expect(presentRenderedOutput(continuationDisplayText(fRawSplitOpen.events,seqRawSplitOpen,rawSplitOpenTail,rawSplitOpenTail),true))
    .toEqual({html:null,htmls:[],text:'```json\n{"a":1}\n```'})
  expect(continuationDisplayText(fRawSplitOpen.events,seqRawSplitOpen,rawSplitOpenTail,rawSplitOpenTail,undefined,{allowHtml:false}))
    .toBe('```json\n{"a":1}\n```\n')

  const fRawSplitClose=fixture(true,'<Style Guide>\n说明\n</Style ');fRawSplitClose.next(2)
  const rawSplitCloseTail='Guide> 后续正文'
  const seqRawSplitClose=fRawSplitClose.assistant(2,rawSplitCloseTail)
  expect(continuationDisplayText(fRawSplitClose.events,seqRawSplitClose,rawSplitCloseTail,rawSplitCloseTail))
    .toBe('后续正文')

  const fLowerSplitClose=fixture(true,'<time status>\n说明\n</time ');fLowerSplitClose.next(2)
  const lowerSplitCloseTail='status> 后续正文'
  const seqLowerSplitClose=fLowerSplitClose.assistant(2,lowerSplitCloseTail)
  expect(continuationDisplayText(fLowerSplitClose.events,seqLowerSplitClose,lowerSplitCloseTail,lowerSplitCloseTail))
    .toBe('后续正文')

  // 未配对的 `<Style Guide>/* ... */</style>` 仍保持 HTML5 `<style>` 不透明保护，不误删 CSS 注释中的闭标签
  const fUnpairedStyle=fixture(true,'<status1>\n<Style Guide>/* ');fUnpairedStyle.next(2)
  const unpairedStyleTail='</status1> */</style>\n</status1> 正文'
  const seqUnpairedStyle=fUnpairedStyle.assistant(2,unpairedStyleTail)
  expect(continuationDisplayText(fUnpairedStyle.events,seqUnpairedStyle,unpairedStyleTail,unpairedStyleTail,undefined,{allowHtml:false}))
    .toBe('</status1> */</style>\n正文')
})

it('交替引号超长单行在续写拆分与孤立闭标签清理中保持 O(n) 线性耗时',()=>{
  const oscillating='<span a="x"b="'.repeat(6000)+'"<>'
  // 1. stripUnpairedClosingCustomTags 路径
  const f1=fixture(true,'<status1>\n```json\n{"a":1}\n```\n');f1.next(2)
  const tail1=oscillating+'\n</status1> 尾句'
  const seq1=f1.assistant(2,tail1)
  const start1=performance.now()
  const out1=continuationDisplayText(f1.events,seq1,tail1,tail1)
  const elapsed1=performance.now()-start1
  expect(out1).toBe(oscillating+'\n尾句')
  expect(elapsed1).toBeLessThan(2000)

  // 2. stripSplitCustomTagTail 跨边界单行路径（含前文振荡引号 + 续写收尾闭标签）
  const f2=fixture(true,'<status1>\n'+oscillating+'</sta');f2.next(2)
  const tail2='tus1> 尾句'
  const seq2=f2.assistant(2,tail2)
  const start2=performance.now()
  const out2=continuationDisplayText(f2.events,seq2,tail2,tail2)
  const elapsed2=performance.now()-start2
  expect(out2).toBe(' 尾句')
  expect(elapsed2).toBeLessThan(2000)

  // 3. 大量不同 Tier 2 闭标签候选（</Style A0>...</Style A1999>）单趟批校验保持 O(n)
  const f3=fixture(true,'<Style Target>\n'+'a'.repeat(40000)+'\n');f3.next(2)
  const tail3=Array.from({length:2000},(_,i)=>`</Style A${i}>`).join('')+'</Style Target> 尾句'
  const seq3=f3.assistant(2,tail3)
  const start3=performance.now()
  const out3=continuationDisplayText(f3.events,seq3,tail3,tail3)
  const elapsed3=performance.now()-start3
  expect(out3.endsWith(' 尾句')).toBe(true)
  expect(out3).not.toContain('</Style Target>')
  expect(elapsed3).toBeLessThan(2000)
})
