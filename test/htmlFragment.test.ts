/** 内联样式卡面的识别回归：手写状态栏、嵌套及相邻容器、正文顺序、代码示例与不完整输出。 */
import { expect, it } from 'vitest'
import { collectRenderedHtml, splitRenderedHtml } from '../src/core/regex.js'
import { findHtmlDocument, findHtmlFragment, isFullHtmlDocument } from '../src/core/htmlFragment.js'
import { findHtmlFence } from '../src/core/htmlFence.js'
import { presentRenderedOutput } from '../src/core/displaySanitize.js'
import { isPlainDetailsHtml } from '../src/core/plainDetails.js'
import { splitTemplateDisplay } from '../src/core/templateDisplay.js'

const status = '<div style="display:flex;align-items:center"><span style="width:60px">好感度</span><div style="flex:1"><div style="width:5%;background:linear-gradient(90deg,#9bbde0,#f2a6b0)"></div></div><span>5</span></div>'
const diary = '<div style="padding:16px"><div style="font-weight:bold">日记</div><div style="white-space:pre-wrap">今天去了图书馆。</div></div>'
const expandable = '<div class="record"><details><summary>记录</summary><div class="content" style="opacity:0">内容</div></details></div>'
const revealStyle = '<style>.record details[open] .content{opacity:1!important}</style>'

it('完整文档判断跳过代码与脚本字符串，只识别实际文档边界',()=>{
  expect(isFullHtmlDocument('<!DOCTYPE html><html><body>卡面</body></html>')).toBe(true)
  expect(isFullHtmlDocument('<html lang="zh"><body class="cover">省略 html 闭标签</body>\n')).toBe(true)
  expect(isFullHtmlDocument('<body class="cover">卡面</body>')).toBe(true)
  expect(isFullHtmlDocument('<html><body>仍在流式输出')).toBe(false)
  expect(isFullHtmlDocument('<html><body>卡面</body>后续台词')).toBe(false)
  expect(isFullHtmlDocument('```html\n<html><body>示例</body></html>\n```')).toBe(false)
  expect(isFullHtmlDocument('<script>const sample="<html><body>x</body></html>"</script><div>部件</div>')).toBe(false)
})

it('template 与 noscript 内容保持惰性，后续真实卡面仍按原字节识别',()=>{
  const inert='<template id="samples"><script>const close="</template><div>伪卡</div>"</script>'
    +'<template><html><body>文档示例</body></html></template><div>片段示例</div></template>'
  expect(isFullHtmlDocument(inert)).toBe(false)
  expect(splitRenderedHtml(inert)).toEqual({html:null,rest:inert})
  const card=inert+'\n<div class="real-card">真实卡面</div>'
  expect(splitRenderedHtml(card)).toEqual({html:card,rest:''})

  const noScript='<noscript><html><body>回退文档</body></html><div>回退片段</div></noscript>'
  expect(isFullHtmlDocument(noScript)).toBe(false)
  expect(splitRenderedHtml(noScript+'\n<section>真实状态</section>')).toEqual({
    html:noScript+'\n<section>真实状态</section>',rest:'',
  })
})

it.each([
  expandable + '\n' + revealStyle,
  revealStyle + '\n' + expandable,
  expandable + '\n<!-- 组件依赖 -->\n' + revealStyle + '\n<script>document.querySelector(".record").dataset.ready="yes"</script>',
])('组件及前后相邻样式脚本留在同一沙箱，正文不会被吞入：%s', html => {
  expect(splitTemplateDisplay('前文\n' + html + '\n后文')).toEqual([
    {kind:'markdown',text:'前文'}, {kind:'html',text:html}, {kind:'markdown',text:'后文'},
  ])
  expect(presentRenderedOutput(html, true)).toEqual({html,htmls:[html],text:''})
})

it('样式片段不吞入下一张独立文档，正文和显式围栏仍保留各自边界', () => {
  const widget = expandable + '\n' + revealStyle
  const page = '<!DOCTYPE html><html><body><div>独立状态页</div></body></html>'
  expect(splitTemplateDisplay(widget + '\n' + page + '\n后文')).toEqual([
    {kind:'html',text:widget}, {kind:'html',text:page}, {kind:'markdown',text:'后文'},
  ])
  expect(splitTemplateDisplay('```html\n'+expandable+'\n```\n'+revealStyle)).toEqual([
    {kind:'html',text:expandable}, {kind:'html',text:revealStyle},
  ])
  expect(splitTemplateDisplay(widget+'\n中间台词\n'+diary)).toEqual([
    {kind:'html',text:widget}, {kind:'markdown',text:'中间台词'}, {kind:'html',text:diary},
  ])
})

it('无 html/style/script 外壳的内联样式状态栏进入 HTML，嵌套与相邻块原字节保留', () => {
  const html = status + ' ' + diary
  expect(presentRenderedOutput(html, true)).toEqual({html, htmls:[html], text:''})
  expect(splitTemplateDisplay('前文\n' + html + '\n后文')).toEqual([
    {kind:'markdown',text:'前文'}, {kind:'html',text:html}, {kind:'markdown',text:'后文'},
  ])
  expect(presentRenderedOutput(html, false)).toEqual({html:null,htmls:[],text:'```html\n'+html+'\n```'})
})

it('显式 html 围栏中的裸片段进入沙箱，围栏外两侧正文不遗失', () => {
  expect(splitTemplateDisplay('前文\n```html\n' + status + '\n```\n后文')).toEqual([
    {kind:'markdown',text:'前文'}, {kind:'html',text:status}, {kind:'markdown',text:'后文'},
  ])
  expect(splitTemplateDisplay('前文\n```html\r\n\r\n  ' + status + '\r\n```\n后文')).toEqual([
    {kind:'markdown',text:'前文'}, {kind:'html',text:status}, {kind:'markdown',text:'后文'},
  ])
  const controls='<button type="button">继续</button>\n<p>没有 div 外壳</p>'
  expect(splitTemplateDisplay('前文\n```html\n'+controls+'\n```\n后文')).toEqual([
    {kind:'markdown',text:'前文'}, {kind:'html',text:controls}, {kind:'markdown',text:'后文'},
  ])
  expect(splitTemplateDisplay('```xml\n<status-card hp="7"/>\n```')).toEqual([
    {kind:'html',text:'<status-card hp="7"/>'},
  ])
})

/** 社区卡会把样式先写在正文上方；隔离 iframe 必须让样式与目标组件同处一页。 */
it('独立样式跨过台词归入后续卡面，不留下空白 iframe',()=>{
  const style='<style>.bar{color:red}</style>',card='<div class="bar">HP 10</div>'
  const source=style+'\n她走了过来。\n'+card
  expect(splitTemplateDisplay(source)).toEqual([
    {kind:'markdown',text:'她走了过来。'},
    {kind:'html',text:style+'\n'+card},
  ])
  expect(presentRenderedOutput(source,true)).toEqual({html:style+'\n'+card,htmls:[style+'\n'+card],text:'她走了过来。'})
})

/** 未闭合的普通 code/pre 提及不应屏蔽后面明确给出的 HTML 卡。 */
it.each(['code','pre'])('正文中未闭合的 <%s> 后仍识别独立卡面与围栏',tag=>{
  const prefix=`他提到 <${tag}> 标签。`
  const card='<div class="status">HP 10</div>'
  expect(splitTemplateDisplay(prefix+'\n'+card)).toEqual([
    {kind:'markdown',text:prefix},{kind:'html',text:card},
  ])
  expect(splitTemplateDisplay(prefix+'\n```html title="状态"\n'+card+'\n```\n后文')).toEqual([
    {kind:'markdown',text:prefix},{kind:'html',text:card},{kind:'markdown',text:'后文'},
  ])
})

it('带附加属性的 HTML 围栏仍以第一个 info 单词判定语言',()=>{
  const html='<button type="button">继续</button>'
  expect(splitTemplateDisplay('前文\n```html title="选择"\n'+html+'\n```\n后文')).toEqual([
    {kind:'markdown',text:'前文'},{kind:'html',text:html},{kind:'markdown',text:'后文'},
  ])
})

it('样式或脚本前导与相邻普通元素、空元素保持在同一个卡面',()=>{
  const styled='<style>p{color:red}.portrait{width:32px}</style>\n<p>状态</p>\n<img class="portrait" src="data:image/png;base64,AA==">'
  expect(splitTemplateDisplay('前文\n'+styled+'\n后文')).toEqual([
    {kind:'markdown',text:'前文'},{kind:'html',text:styled},{kind:'markdown',text:'后文'},
  ])
  // 没有明确围栏或前导卡面时仍不把普通段落从 Markdown 提升为脚本沙箱。
  expect(splitRenderedHtml('<p>普通 HTML 段落</p>')).toEqual({html:null,rest:'<p>普通 HTML 段落</p>'})
  const selfClosing='<style>.portrait{width:32px}</style><img class="portrait" src="data:image/png;base64,AA=="/>'
  expect(splitTemplateDisplay(selfClosing)).toEqual([{kind:'html',text:selfClosing}])
})

it('多个片段之间的台词保留 Markdown 顺序，根容器大小写和属性内闭标签不影响边界', () => {
  const first = '<DIV title="a > b </DIV>"><div>一</div><!-- </DIV> --></DIV>'
  expect(splitTemplateDisplay(first+'\n中间台词\n<section><div>二</div></section>\n结尾')).toEqual([
    {kind:'html',text:first}, {kind:'markdown',text:'中间台词'},
    {kind:'html',text:'<section><div>二</div></section>'}, {kind:'markdown',text:'结尾'},
  ])
})

it.each([
  '`<div style="color:red">示例</div>`',
  '```javascript\nconst example = "<div>示例</div>";\n```',
  '~~~javascript\nconst example = "<div>示例</div>";\n~~~',
  '    <div>缩进代码</div>',
  '`<style>.example{color:red}</style>`',
  '```javascript\nconst example = "<script>alert(1)</script>";\n```',
  '    <style>.example{color:red}</style>',
  '<!-- <div>注释</div> -->',
  '<div style="color:red"><div>未完成的外层</div>',
  '他说：<你真行>。',
  '&lt;div&gt;转义示例&lt;/div&gt;',
])('普通台词、代码或未完成片段不被当成卡面：%s', text => {
  expect(splitRenderedHtml(text)).toEqual({html:null,rest:text.trim()})
})

it('前面的代码示例不阻止后面的真实片段被识别，textarea 内标签不提前结束容器', () => {
  const example = '`<div>示例</div>`', html = '<div><textarea></div></textarea><span>真实卡面</span></div>'
  expect(splitRenderedHtml(example+'\n'+html+'\n正文')).toEqual({html,rest:example+'\n正文'})
  const same='<div>同文</div>'
  expect(splitTemplateDisplay('`'+same+'`\n'+same)).toEqual([{kind:'markdown',text:'`'+same+'`'},{kind:'html',text:same}])
})

/** 文档识别也必须遵守代码与注释边界，不能把示例字符串提升成正在运行的卡片。 */
it.each([
  '`<html><body>文档示例</body></html>`',
  '<!-- <html><body>注释示例</body></html> -->',
  '```javascript\nconst sample = "<html><body>代码示例</body></html>";\n```',
  '    <html><body>缩进示例</body></html>',
  '    <html><body><div>缩进卡片示例</div></body></html>',
  '<!--\n```html\n<html><body>注释卡片示例</body></html>\n```\n-->',
  '````markdown\n```html\n<html><body>代码里的围栏</body></html>\n```\n````',
])('完整 HTML 出现在非卡面代码或注释时仍保留原文：%s', text => {
  expect(splitRenderedHtml(text)).toEqual({html:null,rest:text.trim()})
})

it('整页卡面脚本里的结束标签字符串不会截断文档，也不会吞掉后续正文', () => {
  const html='<html><head><script>const example="</html>";</script></head><body><div>实际卡片</div></body></html>'
  expect(splitTemplateDisplay('前文\n'+html+'\n后文')).toEqual([
    {kind:'markdown',text:'前文'},{kind:'html',text:html},{kind:'markdown',text:'后文'},
  ])
})

it('没有外层 div 的折叠卡与配套样式仍在一个沙箱', () => {
  const html='<details><summary>记录</summary><p style="opacity:0">内容</p></details>\n<style>details[open]>p{opacity:1!important}</style>'
  expect(splitTemplateDisplay(html)).toEqual([{kind:'html',text:html}])
})

it.each(['~~~html','````html','```HTML'])('完整识别不同围栏标记，后续台词不残留关闭符号：%s', opening => {
  const marker=opening.replace(/html/i,'')
  expect(splitTemplateDisplay('前文\n'+opening+'\n'+diary+'\n'+marker+'\n后文')).toEqual([
    {kind:'markdown',text:'前文'},{kind:'html',text:diary},{kind:'markdown',text:'后文'},
  ])
})

it('前面的普通代码块不会挡住后面的真实 HTML 围栏', () => {
  const code='```text\n这是一段纯文本\n```'
  expect(splitTemplateDisplay(code+'\n```html\n'+diary+'\n```\n后文')).toEqual([
    {kind:'markdown',text:code},{kind:'html',text:diary},{kind:'markdown',text:'后文'},
  ])
})

/** 正文标点不能永久开启代码状态；文档和片段都必须在刷新时稳定恢复同一张卡。 */
it.each([diary,'<!DOCTYPE html><html><body><div>实际状态页</div></body></html>'])('未成对反引号和行中波浪不阻断后续 HTML：%s',html=>{
  for(const prefix of ['他说：`这是什么。','他说：``这是什么。','价格是 ~~~ 元。','价格是 ~~~~ 元。','他说：\\`这是什么。']) {
    const source=prefix+'\n\n'+html+'\n后文'
    expect(splitRenderedHtml(source)).toEqual({html,rest:prefix+'\n后文'})
    expect(presentRenderedOutput(source,true).htmls).toEqual([html])
    expect(splitTemplateDisplay(source)).toEqual([
      {kind:'markdown',text:prefix},{kind:'html',text:html},{kind:'markdown',text:'后文'},
    ])
  }
})

it.each([diary,'<html><body>文档示例</body></html>'])('真正的代码跨度、围栏及缩进仍不提升为卡面：%s',html=>{
  for(const source of [
    '`'+html+'`',
    '``前文 ` '+html+' 后文``',
    '`前文\n'+html+'\n后文`',
    '```javascript\n'+html+'\n```',
    '~~~javascript\n'+html+'\n~~~~',
    '```javascript\n'+html,
    '~~~javascript\n'+html,
    '```html\n'+html,
    '    '+html,
    '\t'+html,
    '> ```javascript\n> '+html+'\n> ```',
    '- ```javascript\n  '+html+'\n  ```',
    '> ```html\n> '+html+'\n> ```',
    '- ```html\n  '+html+'\n  ```',
    '```javascript\n> ```\n'+html+'\n```',
    '> ```javascript\n>> ```\n> '+html+'\n> ```',
    '- ```javascript\n```\n  '+html+'\n  ```',
  ]) expect(splitRenderedHtml(source)).toEqual({html:null,rest:source.trim()})
})

/** 列表标记后的 Tab 到达下一制表位；缩进不足的伪闭符不能把示例内容提升成可执行卡面。 */
it.each(['```','~~~'])('列表 Tab 缩进按列计算，较浅的 %s 标记不能提前结束代码保护',marker=>{
  for(const html of [diary,'<html><body>文档示例</body></html>']) {
    const source='-\t'+marker+'javascript\n  '+marker+'\n'+html+'\n  '+marker
    expect(splitRenderedHtml(source)).toEqual({html:null,rest:source})
    expect(splitTemplateDisplay(source)).toEqual([{kind:'markdown',text:source}])
    const closed='-\t'+marker+'javascript\n\t<div>代码示例</div>\n\t'+marker
    expect(splitRenderedHtml(closed+'\n\n'+html)).toEqual({html,rest:closed})
  }
})

/** 引用前缀占据真实列位置，列表后的 Tab 与闭围栏必须从同一制表位口径计算。 */
it.each(['```','~~~'])('引用中的列表 Tab 围栏 %s 正常闭合，后续真实卡面仍可显示',marker=>{
  for(const [opening,body,closing] of [['> -\t','> \t','> \t'],['> -\t','>   ','>   '],['>\t-\t','>\t\t','>\t\t']]) {
    const code=opening+marker+'javascript\n'+body+'<div>代码示例</div>\n'+closing+marker
    expect(splitRenderedHtml(code+'\n\n'+diary)).toEqual({html:diary,rest:code})
    expect(splitTemplateDisplay(code+'\n\n'+diary)).toEqual([{kind:'markdown',text:code},{kind:'html',text:diary}])
  }
})

it('inline 代码总以最近的等长标记结束，内部不同长度标记与转义不改变边界',()=>{
  const samples=[
    '`<div>一</div>` ``<div>二</div>``',
    '``<div>`一`</div>`` `<div>二</div>`',
    '\\``<div>一</div>`',
    '`<div>一</div>\\`',
  ]
  for(const sample of samples)expect(splitRenderedHtml(sample+'\n\n'+diary)).toEqual({html:diary,rest:sample})
})

it.each([diary,'<!DOCTYPE html><html><body>实际文档</body></html>'])('成对代码之后仍识别真实卡片与 HTML 围栏：%s',html=>{
  for(const example of ['`<div>代码示例</div>`','```javascript\n<div>代码示例</div>\n````','~~~javascript\n<div>代码示例</div>\n~~~~']) {
    expect(splitRenderedHtml(example+'\n\n'+html)).toEqual({html,rest:example})
  }
  for(const marker of ['```','~~~']) {
    expect(splitTemplateDisplay('正文包含 ` 标点\n\n'+marker+'html\n'+html+'\n'+marker+'\n后文 ` 符号')).toEqual([
      {kind:'markdown',text:'正文包含 ` 标点'},{kind:'html',text:html},{kind:'markdown',text:'后文 ` 符号'},
    ])
  }
})

it('纯文本 <details> 与相邻非 <details> 卡片拆分，带共享样式时仍留在同一沙箱', () => {
  const plainFold = '<details><summary>行动选项</summary>\n1. 探索酒馆\n2. 离开村庄\n</details>'
  const mvuCard = '<div class="mvu-status">HP: 100</div>'
  expect(splitTemplateDisplay(`${plainFold}\n${mvuCard}`)).toEqual([
    { kind: 'html', text: plainFold },
    { kind: 'html', text: mvuCard },
  ])
  expect(splitTemplateDisplay(`${mvuCard}\n${plainFold}`)).toEqual([
    { kind: 'html', text: mvuCard },
    { kind: 'html', text: plainFold },
  ])

  // 前导或后置 <style> 显式共享样式时仍保留在同一个卡面。
  const styledPair = `<style>details{color:red}.mvu-status{color:blue}</style>\n${mvuCard}\n${plainFold}`
  expect(splitTemplateDisplay(styledPair)).toEqual([{ kind: 'html', text: styledPair }])
  const trailingStyle = `${plainFold}\n<style>details{color:red}</style>`
  expect(splitTemplateDisplay(trailingStyle)).toEqual([{ kind: 'html', text: trailingStyle }])
})

it('前导 <link>/<meta>、媒体/图形容器、<center> 卡面与未引号尾斜杠属性正确识别', () => {
  const fontLink = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Serif+SC">'
  const styledCard = `${fontLink}\n<style>.card{font-family:serif}</style>\n<div class="card">星港</div>`
  expect(splitTemplateDisplay(`前文\n${styledCard}\n后文`)).toEqual([
    { kind: 'markdown', text: '前文' },
    { kind: 'html', text: styledCard },
    { kind: 'markdown', text: '后文' },
  ])
  // 无后续卡面时孤立 <link> 不升级为 iframe，且不跨过代码围栏吞并后面的卡片。
  expect(splitRenderedHtml(`${fontLink}\n普通正文`)).toEqual({ html: null, rest: `${fontLink}\n普通正文` })
  expect(splitTemplateDisplay(`${fontLink}\n\`\`\`html\n<div class="fence">围栏卡</div>\n\`\`\`\n<div class="tail">尾卡</div>`)).toEqual([
    { kind: 'markdown', text: fontLink },
    { kind: 'html', text: '<div class="fence">围栏卡</div>' },
    { kind: 'html', text: '<div class="tail">尾卡</div>' },
  ])

  // 音频、视频、SVG、画布与对话框容器进入沙箱。
  for (const mediaHtml of [
    '<audio controls src="https://example.com/bgm.mp3"></audio>',
    '<video controls width="320"><source src="https://example.com/pv.mp4"></video>',
    '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>',
    '<canvas id="map" width="200" height="100"></canvas>',
    '<dialog open><p>提示</p></dialog>',
  ]) {
    expect(splitTemplateDisplay(`前文\n${mediaHtml}\n后文`)).toEqual([
      { kind: 'markdown', text: '前文' },
      { kind: 'html', text: mediaHtml },
      { kind: 'markdown', text: '后文' },
    ])
  }

  // <center> 仅在带属性或内含 HTML/样式卡面时进入 iframe；纯 Markdown <center> 留给宿主归一化。
  for (const cardCenter of [
    '<center><div class="card">居中卡片</div></center>',
    '<center style="color:gold">★ 欢迎 ★</center>',
    '<center><img src="https://example.com/cg.png" width="240"><h2>标题</h2></center>',
  ]) {
    expect(splitTemplateDisplay(cardCenter)).toEqual([{ kind: 'html', text: cardCenter }])
  }
  expect(splitRenderedHtml('<center>### 序章</center>')).toEqual({ html: null, rest: '<center>### 序章</center>' })

  // 未引号属性值末尾的 `/` 不得把开放标签误判为自闭合。
  const unquotedSlash = '<div data-href=https://example.com/>状态内容</div>'
  expect(splitTemplateDisplay(unquotedSlash)).toEqual([{ kind: 'html', text: unquotedSlash }])
})

it('支持 DOCTYPE 片段卡、跨注释共享尾样式及 htm/xhtml 围栏，且不把带内嵌示例标签的 text 围栏误判为卡面', () => {
  // 无 <html>/<body> 壳的 DOCTYPE 片段卡应完整进入沙箱，不能被判成未闭合整页并丢弃。
  const doctypeFragment = '<!DOCTYPE html>\n<style>.c{color:red}</style>\n<div class="c">状态栏</div>'
  expect(splitTemplateDisplay(doctypeFragment)).toEqual([{ kind: 'html', text: doctypeFragment }])
  expect(presentRenderedOutput(doctypeFragment, true)).toEqual({
    html: doctypeFragment,
    htmls: [doctypeFragment],
    text: '',
  })

  // <details> 与尾部 <style> 之间夹 HTML 注释时仍留在同一沙箱共享样式。
  const commentedStyle = '<div class="bar">状态</div>\n<details><summary>详情</summary>内容</details>\n<!-- style -->\n<style>.bar{color:red}</style>'
  expect(splitTemplateDisplay(commentedStyle)).toEqual([{ kind: 'html', text: commentedStyle }])

  // htm / xhtml 显式围栏按 HTML 卡面提取；text 围栏正文里仅含行中示例标签时保持代码块。
  expect(splitTemplateDisplay('```htm\n<div class="card">卡面</div>\n```')).toEqual([
    { kind: 'html', text: '<div class="card">卡面</div>' },
  ])
  expect(splitTemplateDisplay('```xhtml\n<section>章节卡</section>\n```')).toEqual([
    { kind: 'html', text: '<section>章节卡</section>' },
  ])
  const proseFence = '```text\n说明：\n<audio>示例</audio>\n```'
  expect(splitTemplateDisplay(proseFence)).toEqual([{ kind: 'markdown', text: proseFence }])
  expect(presentRenderedOutput(proseFence, true)).toEqual({ html: null, htmls: [], text: proseFence })

  // 省略 <html> 的 DOCTYPE + <body>（含可选 <head>）文档，在 </body> 后紧跟台词时正常拆分且不触发 pendingHtml。
  const doctypeBody = '<!DOCTYPE html>\n<body><div>卡片</div></body>'
  expect(splitTemplateDisplay(`${doctypeBody}\n后文`)).toEqual([
    { kind: 'html', text: doctypeBody },
    { kind: 'markdown', text: '后文' },
  ])
  expect(presentRenderedOutput(`${doctypeBody}\n后文`, true)).toEqual({
    html: doctypeBody,
    htmls: [doctypeBody],
    text: '后文',
  })
  const doctypeHeadBody = '<!DOCTYPE html>\n<head><style>.a{color:red}</style></head>\n<body><div class="a">卡片</div></body>'
  expect(splitTemplateDisplay(`${doctypeHeadBody}\n后文`)).toEqual([
    { kind: 'html', text: doctypeHeadBody },
    { kind: 'markdown', text: '后文' },
  ])
  // 显式写了 <html> 但缺 </html> 且后面跟台词的未闭合文档仍保持拒绝语义。
  expect(isFullHtmlDocument('<html><body>卡面</body>后续台词')).toBe(false)
})

it('有效纯折叠块（含 #31 未闭合 summary）与相邻非纯折叠块自动拆分，不被同层无效块拖入 iframe', () => {
  const issue31Fold = '<details>\n<summary>出生地列表\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>'
  const noBlankBlockFold = '<details>\n<summary>角色列表\n### 魔大陆\n1. 洛琪希\n</details>'
  const unclosedPlain = '<details>\n<summary>无空行未闭合\n正文\n</details>'
  const customWidgetFold = '<details><summary>状态卡</summary>\n<my-status>HP: 100</my-status>\n</details>'
  const kbdFold = '<details><summary>操作提示</summary>\n按 <kbd class="key">Enter</kbd> 继续\n</details>'
  const strayBacktickFold = '<details><summary>命令 `help 说明</summary>\n请参考 `<div class="demo">` 的写法\n</details>'
  const mvuCard = '<div class="mvu-status">HP: 100</div>'

  // 两个都可走原生折叠的相邻块维持合并，减少碎片。
  expect(splitTemplateDisplay(`${issue31Fold}\n${noBlankBlockFold}`)).toEqual([
    { kind: 'html', text: `${issue31Fold}\n${noBlankBlockFold}` },
  ])

  // 相邻块中只要有一方不能走原生折叠，必须拆分各自片段（正反顺序皆如此）。
  for (const nonPlain of [unclosedPlain, customWidgetFold, kbdFold]) {
    expect(splitTemplateDisplay(`${issue31Fold}\n${nonPlain}`)).toEqual([
      { kind: 'html', text: issue31Fold },
      { kind: 'html', text: nonPlain },
    ])
    expect(splitTemplateDisplay(`${nonPlain}\n${issue31Fold}`)).toEqual([
      { kind: 'html', text: nonPlain },
      { kind: 'html', text: issue31Fold },
    ])
  }

  // 摘要内孤立反引号与无空行未闭合块紧邻 <div> 卡片时也正确拆分。
  expect(splitTemplateDisplay(`${strayBacktickFold}\n${mvuCard}`)).toEqual([
    { kind: 'html', text: strayBacktickFold },
    { kind: 'html', text: mvuCard },
  ])
  expect(splitTemplateDisplay(`${noBlankBlockFold}\n${mvuCard}`)).toEqual([
    { kind: 'html', text: noBlankBlockFold },
    { kind: 'html', text: mvuCard },
  ])

  // 含多伪标签同行的纯折叠块可与相邻 <div> 拆分；含未声明行内闭标签的非纯折叠块与纯折叠块隔离。
  const multiPseudoFold = '<details><summary>档案</summary>\n<Adventurer Profile> <status1>\n内容\n</status1> </Adventurer Profile>\n</details>'
  const residualCloseFold = '<details><summary>残余标签</summary>\n正文 </unknown> 结束\n</details>'
  expect(splitTemplateDisplay(`${multiPseudoFold}\n${mvuCard}`)).toEqual([
    { kind: 'html', text: multiPseudoFold },
    { kind: 'html', text: mvuCard },
  ])
  expect(splitTemplateDisplay(`${issue31Fold}\n${residualCloseFold}`)).toEqual([
    { kind: 'html', text: issue31Fold },
    { kind: 'html', text: residualCloseFold },
  ])

  // 纯 <details> 后紧跟只面向下一张真实卡片的 <style> + <div> 时，拆分原生折叠块与样式卡片。
  const cardWithStyle = '<style>.card{color:red}</style>\n<div class="card">状态卡</div>'
  expect(splitTemplateDisplay(`${issue31Fold}\n${cardWithStyle}`)).toEqual([
    { kind: 'html', text: issue31Fold },
    { kind: 'html', text: cardWithStyle },
  ])
  // <center> 内纯 http(s) 链接留给宿主 Markdown 归一化后可正常点击；带样式或危险协议仍进 iframe。
  expect(splitRenderedHtml('<center><a href="https://example.com" target="_blank">图鉴</a></center>'))
    .toEqual({ html: null, rest: '<center><a href="https://example.com" target="_blank">图鉴</a></center>' })
  expect(splitRenderedHtml('<center><a href="https://example.com" style="color:gold">金色链接</a></center>').html)
    .toContain('style="color:gold"')
  expect(splitRenderedHtml('<center><a href="javascript:alert(1)">危险</a></center>').html)
    .toContain('javascript:alert(1)')
})

it('已完成卡面遇到自定义伪标签或多词伪标签时立即断开，不吞入后续 JSON 围栏且不劫持文档/容器', () => {
  const card = '<div class="status">HP: 100</div>'
  for (const tag of ['status1', 'Adventurer Profile', 'Time Status', 'Header Info', 'Main Quest']) {
    const wrapped = `${card}\n<${tag}>\n\`\`\`json\n{"hp":100}\n\`\`\`\n</${tag}>`
    const frag = findHtmlFragment(wrapped)
    expect(frag).toEqual({ start: 0, end: card.length })
  }

  // 多词伪标签（首词命中窄白名单内的章节/角色卡标题词）既不触发完整文档也不触发片段卡；
  // 真实 HTML 布尔属性与未入白名单的危险/结构/原始文本标签（如 `<div Card>`、`<Style media>`）保持严格识别。
  for (const pseudo of [
    '<Body Status>\n```json\n{"hp":10}\n```\n</Body Status>',
    '<Time Status>\n```json\n{"day":1}\n```\n</Time Status>',
    '<Main Quest>\n```json\n{"step":1}\n```\n</Main Quest>',
    '<Section 1>\n正文\n</Section 1>',
    '<Map Info>\n正文\n</Map Info>',
    '<Header Info>\n正文\n</Header Info>',
  ]) {
    expect(findHtmlDocument(pseudo)).toBeNull()
    expect(findHtmlFragment(pseudo)).toBeNull()
  }
  expect(findHtmlFragment('<div Card>状态</div>')).toEqual({ start: 0, end: '<div Card>状态</div>'.length })
  expect(findHtmlFragment('<Style media>.a{color:red}</style>')).toEqual({
    start: 0,
    end: '<Style media>.a{color:red}</style>'.length,
  })

  // 真实容器内出现白名单多词伪标签（如 <Main Quest>）不干扰外层容器闭合。
  const divWithPseudo = '<div><Main Quest>说明</Main Quest></div>'
  expect(findHtmlFragment(divWithPseudo)).toEqual({ start: 0, end: divWithPseudo.length })

  // 真实布尔属性与合法自定义元素仍保持原有识别。
  expect(findHtmlFragment('<details open><summary>S</summary>B</details>')).not.toBeNull()
  expect(findHtmlFragment('<div card>状态</div>')).not.toBeNull()
  const activeCustom = '<div class="wrap">A</div>\n<my-widget>B</my-widget>'
  expect(findHtmlFragment(activeCustom)).toEqual({ start: 0, end: activeCustom.length })
})

it('CSS 选择器按真实类型选择器判定：.card-body 等类名不劫持纯折叠，尾随 <script>/<link> 保持共享', () => {
  const plainFold = '<details><summary>契约</summary>\n>契约者: 希尔薇\n</details>'
  const nonTargetingStyles = [
    '<style>.card-body { color: #fff; }</style>',
    '<style>.summary-box { padding: 8px; }</style>',
    '<style>.item-details { margin: 4px; }</style>',
    '<style>.html-card { border: 1px solid #333; }</style>',
    '<style>.card { color: var(--body-text); /* details */ }</style>',
  ]
  for (const style of nonTargetingStyles) {
    const afterFold = `${plainFold}\n${style}\n<div class="card-body">状态栏</div>`
    const first = findHtmlFragment(afterFold)
    expect(first).toEqual({ start: 0, end: plainFold.length })

    const beforeFold = `${style}\n${plainFold}\n<div class="card-body">状态栏</div>`
    const firstBefore = findHtmlFragment(beforeFold)
    expect(firstBefore).toEqual({ start: 0, end: style.length })
  }

  // 紧跟纯折叠块的 <style> 后若还有 <script>、<link> 或 <meta>+<link>/<script>，不得把折叠块拆离。
  const foldStyleScript = `${plainFold}\n<style>.x{color:red}</style>\n<script>document.querySelector('details').open=true</script>`
  expect(findHtmlFragment(foldStyleScript)).toEqual({ start: 0, end: foldStyleScript.length })

  const foldStyleLink = `${plainFold}\n<style>.x{color:red}</style>\n<link rel="stylesheet" href="https://example.com/a.css">`
  expect(findHtmlFragment(foldStyleLink)).toEqual({ start: 0, end: foldStyleLink.length })

  const foldStyleMetaLink = `${plainFold}\n<style>.x{color:red}</style>\n<meta charset="utf-8">\n<link rel="stylesheet" href="https://example.com/a.css">`
  expect(findHtmlFragment(foldStyleMetaLink)).toEqual({ start: 0, end: foldStyleMetaLink.length })

  // <style>+<meta>+<div> 则允许拆分纯折叠块与独立卡片。
  const foldStyleMetaDiv = `${plainFold}\n<style>.x{color:red}</style>\n<meta charset="utf-8">\n<div class="x">状态</div>`
  expect(findHtmlFragment(foldStyleMetaDiv)).toEqual({ start: 0, end: plainFold.length })

  // 紧跟纯折叠块的白名单多词伪标签（如 <Main Quest>）不与纯折叠合并。
  const foldThenMainQuest = `${plainFold}\n<Main Quest>\n正文\n</Main Quest>`
  expect(findHtmlFragment(foldThenMainQuest)).toEqual({ start: 0, end: plainFold.length })
})

it('相邻纯 <details> 累计块数与字节数超限时自动拆批，全部保持原生折叠', () => {
  const blocks65 = Array.from({ length: 65 }, (_, i) => `<details><summary>S${i}</summary>B${i}</details>`).join('\n')
  const collected = collectRenderedHtml(blocks65)
  expect(collected.rest).toBe('')
  expect(collected.htmls).toHaveLength(2)
  expect(collected.htmls.every(html => isPlainDetailsHtml(html))).toBe(true)

  const big1 = `<details><summary>A</summary>\n${'a'.repeat(140 * 1024)}\n</details>`
  const big2 = `<details><summary>B</summary>\n${'b'.repeat(140 * 1024)}\n</details>`
  const collectedBig = collectRenderedHtml(`${big1}\n${big2}`)
  expect(collectedBig.rest).toBe('')
  expect(collectedBig.htmls).toEqual([big1, big2])
  expect(collectedBig.htmls.every(html => isPlainDetailsHtml(html))).toBe(true)
})

it('未闭合注释不吞并后续正文，引用块内 4 列缩进代码不被提取，findHtmlFence 不被伪标签或缩进样式阻断', () => {
  const plainFold = '<details><summary>契约</summary>\n>契约者: 希尔薇\n</details>'
  const unclosedComment = `${plainFold}\n<!-- unclosed comment\n后续正文不能丢失`
  expect(findHtmlFragment(unclosedComment)).toEqual({ start: 0, end: plainFold.length })

  const abruptComment = `${plainFold}\n<!--> abrupt -->\n后文`
  expect(findHtmlFragment(abruptComment)).toEqual({ start: 0, end: plainFold.length })

  // 引用块内 4 列缩进属于 CommonMark 缩进代码块。
  for (const quotedCode of [
    '>     <details><summary>code</summary>body</details>',
    '>     <div>code</div>',
    '>     <html><body>code</body></html>',
  ]) {
    expect(findHtmlFragment(quotedCode)).toBeNull()
    expect(findHtmlDocument(quotedCode)).toBeNull()
  }

  // 顶层 4 空格缩进的未闭合 <style> 不阻断后面的真实卡片。
  const indentedStyleThenCard = '    <style>\n    .example { color: red; }\n\n<div class="card">Real</div>'
  const realCardStart = indentedStyleThenCard.indexOf('<div')
  expect(findHtmlFragment(indentedStyleThenCard)).toEqual({
    start: realCardStart,
    end: indentedStyleThenCard.length,
  })

  // findHtmlFence：自定义连字符伪标签、多词伪标签与缩进 <style> 均不得阻断后续 ```html 围栏。
  const fencedCard = '```html\n<div class="card">Hello</div>\n```'
  for (const prefix of [
    '<title-card>\n章节标题\n</title-card>',
    '<style-guide>\n说明\n</style-guide>',
    '<script-note>\n说明\n</script-note>',
    '<template-v2>\n说明\n</template-v2>',
    '<Body Status>\n说明\n</Body Status>',
    '<Main Quest>\n说明\n</Main Quest>',
    '    <style>\n    .example { color: red; }',
    '>     <style>',
  ]) {
    const sample = `${prefix}\n\n${fencedCard}`
    const fence = findHtmlFence(sample)
    expect(fence).not.toBeNull()
    expect(sample.slice(fence!.contentStart, fence!.contentEnd)).toBe('<div class="card">Hello</div>')
  }
})

it('病态重复未闭合 <center>/<code> 与单行海量标签保持线性 O(n) 且不漏检末尾真卡', () => {
  const t0 = performance.now()
  const centersWithValid = `${'<center>'.repeat(4000)}<div>real</div></center>`
  const foundCenter = findHtmlFragment(centersWithValid)
  expect(foundCenter).not.toBeNull()
  expect(centersWithValid.slice(foundCenter!.start, foundCenter!.end)).toBe('<center><div>real</div></center>')

  expect(findHtmlFragment('<center>'.repeat(4000))).toBeNull()
  expect(findHtmlFragment(`${'<center>'.repeat(4000)}${'</center>'.repeat(4000)}`)).toBeNull()

  // 外层未闭合 <center> 后接未闭合 <script> 时，内层已闭合真卡不得被误抑制。
  const innerCardBeforeUnclosedScript = '<center><center><div>x</div></center><script>unclosed'
  const foundInner = findHtmlFragment(innerCardBeforeUnclosedScript)
  expect(foundInner).not.toBeNull()
  expect(innerCardBeforeUnclosedScript.slice(foundInner!.start, foundInner!.end)).toBe('<center><div>x</div></center>')

  // 共享位置感知 unclosedOpaque：重复 <center><code></center> 线性跳过，且前段闭合 <code> 内的 <div> 不会被漏跳。
  expect(findHtmlFragment('<center><code></center>'.repeat(4000))).toBeNull()
  expect(findHtmlFragment('<center><pre></center>'.repeat(4000))).toBeNull()
  expect(findHtmlFragment('<center><code><div>fake</div></code><code>unclosed</center>')).toBeNull()

  const codesThenCard = `${'<code>'.repeat(8000)}<div class="c">ok</div>`
  const foundCodeCard = findHtmlFragment(codesThenCard)
  expect(foundCodeCard).not.toBeNull()
  expect(codesThenCard.slice(foundCodeCard!.start, foundCodeCard!.end)).toBe('<div class="c">ok</div>')

  const codesThenFence = `${'<code>'.repeat(8000)}\n\`\`\`html\n<div>ok</div>\n\`\`\``
  const foundCodeFence = findHtmlFence(codesThenFence)
  expect(foundCodeFence).not.toBeNull()
  expect(codesThenFence.slice(foundCodeFence!.contentStart, foundCodeFence!.contentEnd)).toBe('<div>ok</div>')

  expect(findHtmlFragment('<span>'.repeat(16000))).toBeNull()
  expect(findHtmlFragment(`${'<center>'.repeat(2000)}<details><summary>S</summary>B</details>${'</center>'.repeat(2000)}`)).toEqual({
    start: '<center>'.length * 2000,
    end: '<center>'.length * 2000 + '<details><summary>S</summary>B</details>'.length,
  })
  expect(findHtmlFragment('<center><details><summary>S</summary>B</details>'.repeat(2000))).toEqual({
    start: '<center>'.length,
    end: '<center>'.length + '<details><summary>S</summary>B</details>'.length,
  })
  expect(performance.now() - t0).toBeLessThan(1500)
})

it('Ruling B Tier 1/2 多词伪标签：顶层不触发卡片/截断，闭卡内无闭合原始文本伪标签不抹除后续正文', () => {
  const card = '<div class="card">卡片</div>'
  // Tier 1 扩展白名单多词伪标签顶层不触发文档或片段，且立即断开活跃卡片。
  for (const tag of ['Details Panel', 'Form Data', 'Canvas Map', 'Center Stage', 'Code Block', 'Select Menu', 'Meta Info', 'Link List', 'Object Info']) {
    const sample = `<${tag}>\n\`\`\`json\n{"a":1}\n\`\`\`\n</${tag}>`
    expect(findHtmlDocument(sample)).toBeNull()
    expect(findHtmlFragment(sample)).toBeNull()
    expect(findHtmlFragment(`${card}\n${sample}`)).toEqual({ start: 0, end: card.length })
  }
  // 真实 HTML 布尔属性（含全大写 `DETAILS OPEN`）仍严格保留为真实 HTML。
  for (const realHtml of [
    '<details open><summary>S</summary>B</details>',
    '<DETAILS OPEN><summary>S</summary>B</DETAILS>',
    '<div hidden>隐藏卡片</div>',
    '<video autoplay muted></video>',
  ]) {
    expect(findHtmlFragment(realHtml)).toEqual({ start: 0, end: realHtml.length })
  }

  // Tier 2 原始文本/RCDATA Title-Case 多词伪标签在顶层忽略且不阻断后续文档、片段或围栏卡。
  const doc = '<!DOCTYPE html><html><body>真实封面</body></html>'
  const fenced = '```html\n<div class="card">围栏卡</div>\n```'
  const plainFold = '<details><summary>契约</summary>\n>契约者: 希尔薇\n</details>'
  for (const rawTag of ['Style Guide', 'Script Log', 'Title Card', 'Template Info', 'Summary Info', 'Image Prompt', 'Textarea Note']) {
    const block = `<${rawTag}>\n说明内容\n</${rawTag}>`
    expect(findHtmlFragment(block)).toBeNull()
    expect(findHtmlDocument(block)).toBeNull()
    expect(findHtmlFragment(`${card}\n${block}`)).toEqual({ start: 0, end: card.length })

    const withCard = `${block}\n\n${card}`
    expect(findHtmlFragment(withCard)).toEqual({ start: withCard.indexOf(card), end: withCard.length })

    const withDoc = `${block}\n\n${doc}`
    expect(findHtmlDocument(withDoc)).toEqual({ start: withDoc.indexOf(doc), end: withDoc.length })

    const withFence = `${block}\n\n${fenced}`
    const locatedFence = findHtmlFence(withFence)
    expect(locatedFence).not.toBeNull()
    expect(withFence.slice(locatedFence!.contentStart, locatedFence!.contentEnd)).toBe('<div class="card">围栏卡</div>')

    // 紧跟纯折叠块的 Tier 2 伪标签不会阻断折叠块与前卡拆分。
    const divThenFoldThenRaw = `${card}\n${plainFold}\n${block}`
    expect(findHtmlFragment(divThenFoldThenRaw)).toEqual({ start: 0, end: card.length })
    expect(findHtmlFragment(`${plainFold}\n${block}`)).toEqual({ start: 0, end: plainFold.length })
  }

  // #174 #1：闭合 `<details>` 内部出现 Tier 2 原始文本伪标签（无真实 `</style>` 等闭合）时，
  // 不得触发 opaque 中止并吞噬后续两千字正文；且该折叠块仍不走 plainDetails，安全留给 iframe。
  const tailProse = '后续重要剧情！'.repeat(300)
  for (const rawTag of ['Style Guide', 'Title Card', 'Script Log', 'Template Info', 'Textarea Note', 'Summary Info', 'Image Prompt']) {
    const fold = `<details><summary>档案</summary>\n<${rawTag}>\n说明\n</${rawTag}>\n</details>`
    const full = `${fold}\n\n${tailProse}`
    const frag = findHtmlFragment(full)
    expect(frag).toEqual({ start: 0, end: fold.length })
    expect(isPlainDetailsHtml(fold)).toBe(false)
  }

  // 真实未闭合 `<style>`（非 Title-Case 多词伪标签）仍按原语义中止，不提前截断流式半卡。
  expect(findHtmlFragment(`<details><summary>档案</summary>\n<style>.x{color:red}\n</details>\n${tailProse}`)).toBeNull()
  // 后方存在真实 `</style>` 时不越过原始文本边界把后续脚本拆出。
  expect(findHtmlFragment('<details><Style Guide></details><script>alert(1)</script></style>')).toBeNull()
})

it('多词伪闭标签与活跃卡片后的无 `=` 白名单多词标签不吞并后续 JSON 围栏', () => {
  const card = '<div class="card">Hi</div>'
  const jsonFence = '```json\n{"a":1}\n```'
  for (const sample of [
    `${card}\n<time status>\n${jsonFence}\n</time status>`,
    `${card}\n<time status>\n${jsonFence}`,
    `${card}\n<data log>\n${jsonFence}\n</data log>`,
    `${card}\n<label info>\n${jsonFence}\n</label info>`,
    `${card}\n<span status>\n${jsonFence}\n</span status>`,
    `${card}\n<section info>\n${jsonFence}\n</section info>`,
    `${card}\n<div status>\n${jsonFence}\n</div status>`,
    `${card}\n</time status>\n${jsonFence}`,
  ]) {
    expect(findHtmlFragment(sample)).toEqual({ start: 0, end: card.length })
  }

  // 成对全小写安全章节伪标签单独出现时不升级为卡片或文档，且不阻断后续真卡。
  const pairedSection = `<section info>\n${jsonFence}\n</section info>`
  expect(findHtmlFragment(pairedSection)).toBeNull()
  const pairedThenCard = `${pairedSection}\n\n${card}`
  expect(findHtmlFragment(pairedThenCard)).toEqual({ start: pairedThenCard.indexOf(card), end: pairedThenCard.length })

  const pairedBody = `<body status>\n${jsonFence}\n</body status>`
  expect(findHtmlDocument(pairedBody)).toBeNull()
  expect(findHtmlFragment(pairedBody)).toBeNull()

  // 合法的 HTML 元素、布尔属性与 `data-*` 属性仍正常留在同一活跃卡片中。
  for (const validAttached of [
    `${card}\n<time datetime="2026-01-01">今天</time>`,
    `${card}\n<p hidden>备注</p>`,
    `${card}\n<span data-active>在线</span>`,
  ]) {
    expect(findHtmlFragment(validAttached)).toEqual({ start: 0, end: validAttached.length })
  }
})

it('无属性 `<center>` 包裹纯 `<details>`（含 #28/#31 与 Ruling A）豁免为原生折叠，真实 HTML 保留 iframe', () => {
  const plain28 = '<details><summary>契约</summary>\n>契约者: 希尔薇\n</details>'
  const plain31 = '<details>\n<summary>出生地\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>'
  const plainOpenTrue = '<details open="true"><summary>展开</summary>\n按 <kbd>Enter</kbd> 继续\n</details>'
  const plainOpenOne = '<details open="1"><summary>展开</summary>\n正文\n</details>'

  for (const fold of [plain28, plain31, plainOpenTrue, plainOpenOne]) {
    const wrapped = `<center>\n${fold}\n</center>`
    const frag = findHtmlFragment(wrapped)
    expect(frag).not.toBeNull()
    expect(wrapped.slice(frag!.start, frag!.end)).toBe(fold)
    expect(isPlainDetailsHtml(fold)).toBe(true)
  }

  // 相邻多个纯折叠块在 `<center>` 内一并提取为原生折叠。
  const twoInCenter = `<center>\n${plain28}\n${plain31}\n</center>`
  const twoFrag = findHtmlFragment(twoInCenter)
  expect(twoInCenter.slice(twoFrag!.start, twoFrag!.end)).toBe(`${plain28}\n${plain31}`)

  // 紧跟真实卡片或无关样式的 `<center><details>` 正确拆分；面向 details 的 `<style>` 仍合并进同一 iframe。
  const card = '<div class="card">状态栏</div>'
  expect(splitTemplateDisplay(`${card}\n<center>${plain28}</center>`)).toEqual([
    { kind: 'html', text: card },
    { kind: 'markdown', text: '<center>' },
    { kind: 'html', text: plain28 },
    { kind: 'markdown', text: '</center>' },
  ])
  const styledDetails = `<style>details{color:red}</style>\n<center>${plain28}</center>`
  expect(findHtmlFragment(styledDetails)).toEqual({ start: 0, end: styledDetails.length })
  const unrelatedStyle = `<style>.card{color:red}</style>\n<center>${plain28}</center>`
  expect(findHtmlFragment(unrelatedStyle)).toEqual({ start: 0, end: '<style>.card{color:red}</style>'.length })

  // `open="true"`/`open="1"` 与相邻 `<div>` 自动拆分，`open="false"` 维持非纯折叠语义。
  expect(splitTemplateDisplay(`${plainOpenTrue}\n${card}`)).toEqual([
    { kind: 'html', text: plainOpenTrue },
    { kind: 'html', text: card },
  ])
  expect(splitTemplateDisplay(`${plainOpenOne}\n${card}`)).toEqual([
    { kind: 'html', text: plainOpenOne },
    { kind: 'html', text: card },
  ])
  const openFalse = '<details open="false"><summary>折叠</summary>正文</details>'
  expect(isPlainDetailsHtml(openFalse)).toBe(false)
  expect(splitTemplateDisplay(`${plain28}\n${openFalse}`)).toEqual([
    { kind: 'html', text: plain28 },
    { kind: 'html', text: openFalse },
  ])

  // 带属性的 `<center>` 或内含真实 HTML 容器/样式/非纯 `<details>` 必须保留整块 `<center>` 进 iframe。
  for (const cardCenter of [
    `<center style="color:gold">${plain28}</center>`,
    '<center><details><summary>卡</summary><div class="inner">内容</div></details></center>',
    `<center>${plain28}\n${card}</center>`,
    `<center>${plain28}\n<style>.x{color:red}</style></center>`,
    '<center><details><summary>错位</summary>正文</center></details>',
  ]) {
    const frag = findHtmlFragment(cardCenter)
    expect(frag).not.toBeNull()
    expect(cardCenter.slice(frag!.start, frag!.end).startsWith('<center')).toBe(true)
  }
})

it('列表 4 空格续行 `<details>` 正常提取不丢失，列表内超缩进代码与围栏伪列表仍受保护', () => {
  const listFold = '- 列表项\n\n    <details><summary>子折叠</summary>\n    正文\n    </details>\n\n后续正文'
  const expectedFold = '<details><summary>子折叠</summary>\n    正文\n    </details>'
  const frag = findHtmlFragment(listFold)
  expect(frag).not.toBeNull()
  expect(listFold.slice(frag!.start, frag!.end)).toBe(expectedFold)
  expect(isPlainDetailsHtml(expectedFold)).toBe(true)
  expect(splitTemplateDisplay(listFold)).toEqual([
    { kind: 'markdown', text: '- 列表项' },
    { kind: 'html', text: expectedFold },
    { kind: 'markdown', text: '后续正文' },
  ])
  expect(presentRenderedOutput(listFold, true)).toEqual({
    html: expectedFold,
    htmls: [expectedFold],
    text: '- 列表项\n后续正文',
  })

  // 无空行续行、宽有序列表、空列表标记行、嵌套列表及引用内列表均按 CommonMark 列表缩进栈识别。
  for (const sample of [
    '- 列表项\n    <details><summary>子折叠</summary>\n    正文\n    </details>',
    '10. 列表项\n\n    <details><summary>子折叠</summary>\n    正文\n    </details>',
    '10.\n    <details><summary>子折叠</summary>\n    正文\n    </details>',
    '10. 外层\n    - 内层\n\n        <details><summary>子折叠</summary>\n        正文\n        </details>',
    '> - 引用列表\n>\n>     <details><summary>子折叠</summary>\n>     正文\n>     </details>',
  ]) {
    const found = findHtmlFragment(sample)
    expect(found, sample).not.toBeNull()
    expect(sample.slice(found!.start, found!.end)).toContain('<details>')
  }

  // 列表项内达到相对 4 列（`- ` + 6 空格）仍是缩进代码；非中断 `2. ` 与围栏内的 `- 假列表` 不得污染列表缩进栈。
  for (const indentedCode of [
    '- 列表项\n\n      <details><summary>6空格代码</summary>\n      正文\n      </details>',
    '普通段落\n2. 不能中断段落的编号\n\n    <div class="code">顶层缩进代码</div>',
    '```text\n- 围栏内假列表\n```\n\n    <div class="code">围栏后缩进代码</div>',
  ]) {
    expect(findHtmlFragment(indentedCode), indentedCode).toBeNull()
  }
})

it('无语言/text 围栏遵守严格 HTML5 注释闭合与全块 HTML 覆盖，带尾随说明的示例保持代码块', () => {
  // #179 #6：`--!>` / `<!-->` / `<!--->` 畸形注释不被当成合法前导注释，围栏保持代码块。
  for (const badCommentFence of [
    '```\n<!-- a --!>x<!-- -->\n<div>Card</div>\n```',
    '```text\n<!--> abrupt\n<div>Card</div>\n```',
    '```\n<!---> abrupt\n<div>Card</div>\n```',
  ]) {
    expect(findHtmlFence(badCommentFence), badCommentFence).toBeNull()
  }

  // #169 #3：无语言/text 围栏里 HTML 块后跟说明正文时，不误提升为 iframe。
  for (const proseExample of [
    '```text\n<details><summary>标题</summary>\n内容\n</details>\n上面是折叠块语法示例\n```',
    '```\n<details><summary>标题</summary>\n内容\n</details>\n上面是折叠块语法示例\n```',
    '```text\n<div>示例卡片</div>\n以上是 HTML 写法说明\n```',
    '```\n<div>示例一</div>\n中间说明文字\n<div>示例二</div>\n```',
  ]) {
    expect(findHtmlFence(proseExample), proseExample).toBeNull()
    expect(splitRenderedHtml(proseExample)).toEqual({ html: null, rest: proseExample })
  }

  // 完整由 HTML 块（含多块相邻拆分块、文档及前后闭合注释）覆盖的无语言/text 围栏仍正常提取。
  const multiBlocks = '<details><summary>A</summary>1</details>\n<div class="b">B</div>'
  const multiFence = `\`\`\`text\n${multiBlocks}\n\`\`\``
  const foundMulti = findHtmlFence(multiFence)
  expect(foundMulti).not.toBeNull()
  expect(multiFence.slice(foundMulti!.contentStart, foundMulti!.contentEnd)).toBe(multiBlocks)

  const commentedCard = '<!-- header -->\n<div class="a">A</div>\n<!-- footer -->'
  const commentedFence = `\`\`\`\n${commentedCard}\n\`\`\``
  const foundCommented = findHtmlFence(commentedFence)
  expect(foundCommented).not.toBeNull()
  expect(commentedFence.slice(foundCommented!.contentStart, foundCommented!.contentEnd)).toBe(commentedCard)

  const fragThenDoc = '<div class="a">A</div>\n<!DOCTYPE html><html><body>B</body></html>'
  const fragDocFence = `\`\`\`\n${fragThenDoc}\n\`\`\``
  const foundFragDoc = findHtmlFence(fragDocFence)
  expect(foundFragDoc).not.toBeNull()
  expect(fragDocFence.slice(foundFragDoc!.contentStart, foundFragDoc!.contentEnd)).toBe(fragThenDoc)
})
