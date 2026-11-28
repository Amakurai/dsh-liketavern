/**
 * 展示层机读标签收起：UpdateVariable / JSONPatch / 流式未闭合尾巴 / 协议标签
 *（customize_HCI、now_plot 等），不误伤普通正文与 HTML。
 */
import MarkdownIt from 'markdown-it'
import { describe, expect, it } from 'vitest'
import {
  collectCrossPartCustomTags,
  collectStandaloneCustomTagNames,
  hideIncompleteHtml,
  presentRenderedOutput,
  presentStreamingOutput,
  presentStreamingParts,
  stripContinuedDisplayMetaParts,
  stripDisplayMeta,
  stripDisplayOpaqueMeta,
  stripOpaqueDisplayMeta,
} from '../src/core/displaySanitize.js'

const SAMPLE = `他点了点头。

<UpdateVariable> <Analysis> notes </Analysis> <JSONPatch> [ { "op": "replace", "path": "/state/flag", "value": true }, { "op": "delta", "path": "/status/score", "value": 2 } ] </JSONPatch> </UpdateVariable>`

/** 流式只延迟卡面尾部，既不运行残缺脚本，也不把普通代码说明当成交互卡。 */
describe('presentStreamingOutput', () => {
  it.each([
    '<!doctype html><html><head><style>body{color:red}',
    '<HTML lang="zh"><body><button>按钮</button></body></HTML>',
    '<div class="card" title="还没写完',
    '<script>window.marker=1;',
    '```html\n<button>按钮',
    '~~~xml title="状态"\n<scene>未完成',
    '```\n<div>部分内容',
    '```text\n<!doctype html><html>',
  ])('隐藏生成中的卡面源码 %s', raw => {
    expect(presentStreamingOutput(`台词。\n${raw}`, true)).toEqual({ text: '台词。', pendingHtml: true })
  })
  it('保留普通文字、行内标签示例、其它语言及缩进代码，跳过注释和属性里的假起点', () => {
    for (const text of ['普通台词。', '他说：<你真行>', '示例 `<html>` 后文',
      '```js\nconst html="<div>例子</div>";\n```', '    <html>代码</html>',
      '<span title="<div>说明</div>">普通内容</span>', '<pre><html>说明</html></pre>']) {
      expect(presentStreamingOutput(text, true)).toEqual({ text, pendingHtml: false })
    }
    expect(presentStreamingOutput('正文<!-- <div>说明 -->\n<body>卡片', true)).toEqual({ text: '正文', pendingHtml: true })
  })
  it('隐藏 MVU 协议并保留关闭交互卡时的源码选择', () => {
    const html = '<html><body>卡面</body></html>'
    const raw = '<initvar>hp:10</initvar>台词\n' + html + '<UpdateVariable>_.add("hp",1)</UpdateVariable>'
    expect(presentStreamingOutput(raw, true)).toEqual({ text: '台词', pendingHtml: true })
    expect(presentStreamingOutput(raw, false)).toEqual({ text: '台词\n' + html, pendingHtml: false })
    expect(presentStreamingOutput('台词\n<UpdateVariable>_.add("hp",1)', true)).toEqual({ text: '台词', pendingHtml: false })
  })
})

/** 停止后的半张卡也不能泄漏脚本；闭合完成的独立卡面与代码示例不受影响。 */
describe('incomplete HTML display',()=>{
  it.each([
    '<!doctype html><html><head><style>body{color:red}',
    '<div title="未完成属性',
    '```html\n<button>按钮',
    '<div>卡面</div><script>window.pending=',
  ])('未完成的卡片改为待续写提示：%s',html=>{
    expect(presentRenderedOutput('台词。\n'+html,true)).toEqual({text:'台词。',html:null,htmls:[],pendingHtml:true})
    expect(presentRenderedOutput(html,false).pendingHtml).toBeUndefined()
  })
  it('保留已完成的卡片、显式闭合围栏和代码说明',()=>{
    const card='<div>完整卡片</div>'
    const shown=presentRenderedOutput(card+'\n中间台词\n<html><body>未完成',true)
    expect(shown).toEqual({text:'中间台词',html:card,htmls:[card],pendingHtml:true})
    expect(presentRenderedOutput('```html\n<button>按钮</button>\n```\n<script>尚未完成',true)).toEqual({text:'',html:'<button>按钮</button>',htmls:['<button>按钮</button>'],pendingHtml:true})
    for(const text of ['示例 `<html>`', '```js\nconst x="<div>";\n```', '    <html>未闭合示例']){
      expect(presentRenderedOutput(text,true).pendingHtml).toBeUndefined()
    }
    const script='<div>卡片</div><script>const text="<html>";</script>'
    expect(presentRenderedOutput(script,true)).toEqual({text:'',html:script,htmls:[script]})
  })
  it('行首的半个 HTML 标签暂缓展示，普通比较符号、未知标签和代码示例保留',()=>{
    for(const source of ['<ht','<di','<!doc','<!doctype ht']){
      expect(presentRenderedOutput('前文\n'+source,true)).toEqual({text:'前文',html:null,htmls:[],pendingHtml:true})
    }
    for(const source of ['值 x < height','<3','单个符号 <','<http','`<ht`','    <ht','```js\nconst tag="<ht']){
      expect(presentRenderedOutput(source,true).pendingHtml).toBeUndefined()
    }
  })
})

describe('stripDisplayMeta', () => {
  it('MVU 初值块只用于初始化，普通正文和卡面都不展示初值源码', () => {
    const initial = '<initvar>\nhp: 10\nprivate_note: 灯塔初值\n</initvar>'
    expect(stripDisplayMeta(`开场前文\n${initial}\n开场后文`)).toBe('开场前文\n\n开场后文')
    expect(stripDisplayMeta('开场\n<INITVAR>hp: 10')).toBe('开场')
    const html = '<!doctype html><html><body><button>读取变量</button><script>const sample="<initvar>hp:10</initvar>";</script></body></html>'
    const shown = presentRenderedOutput(`${initial}\n${html}`, true)
    expect(shown.text).toBe('')
    expect(shown.htmls).toEqual([html])
    const disabled = presentRenderedOutput(`${initial}\n${html}`, false)
    expect(disabled.text).not.toContain('private_note')
    expect(disabled.text).toContain('读取变量')
  })

  it('收起 UpdateVariable（含嵌套 Analysis/JSONPatch），留下正文', () => {
    expect(stripDisplayMeta(SAMPLE)).toBe('他点了点头。')
  })

  it('整段都是机读块时展示为空', () => {
    const only = SAMPLE.slice(SAMPLE.indexOf('<UpdateVariable>'))
    expect(stripDisplayMeta(only)).toBe('')
  })

  it('单独的 JSONPatch / Analysis 也会收起', () => {
    expect(stripDisplayMeta('台词\n<JSONPatch>[{"op":"add"}]</JSONPatch>\n尾')).toBe('台词\n\n尾')
    expect(stripDisplayMeta('<Analysis>内部独白</Analysis>\n可见')).toBe('可见')
  })

  it('流式未闭合时从开标签切到文末', () => {
    expect(stripDisplayMeta('前文\n<UpdateVariable> <Analysis> - 时间流逝：')).toBe('前文')
  })

  it('不误伤普通尖括号台词与 HTML 封面骨架', () => {
    expect(stripDisplayMeta('他说："<你真行>"。')).toBe('他说："<你真行>"。')
    const html = '<!DOCTYPE html><html><body><p>cover</p></body></html>'
    expect(stripDisplayMeta(html)).toBe(html)
  })

  it('邮箱自动链接与相近 custom element 不被当成机读标签', () => {
    for (const text of [
      'contact <think@example.com> visible',
      'contact <Analysis@example.com> visible',
      '<think-box>legit</think-box> after',
      '<think:note>legit</think:note> after',
    ]) expect(stripDisplayMeta(text)).toBe(text)
  })

  it('交互卡 HTML 与后面的正文拆开，正文再收起机读标签', () => {
    const rendered = '```html\n<!DOCTYPE html>\n<html><body>player</body></html>\n```\n可见正文。\n<UpdateVariable>x</UpdateVariable>'
    const shown = presentRenderedOutput(rendered, true)
    expect(shown.html).toContain('player')
    expect(shown.text).toBe('可见正文。')
  })

  it('交互卡关闭时不抽 HTML，仍留下正文', () => {
    const rendered = '```html\n<!DOCTYPE html>\n<html><body>player</body></html>\n```\n可见正文。'
    const shown = presentRenderedOutput(rendered, false)
    expect(shown.html).toBeNull()
    expect(shown.text).toContain('player')
    expect(shown.text).toContain('可见正文。')
    expect(shown.text).toContain('```html')
  })

  it('连续两段封面 HTML 都进 htmls，不把第二段源码当正文', () => {
    const rendered =
      '```html\n<!DOCTYPE html>\n<html><body>cover</body></html>\n```\n```html\n<!DOCTYPE html>\n<html><body>player</body></html>\n```\n{{user}}，你好。'
    const shown = presentRenderedOutput(rendered, true)
    expect(shown.htmls).toHaveLength(2)
    expect(shown.htmls[0]).toContain('cover')
    expect(shown.htmls[1]).toContain('player')
    expect(shown.text).toContain('你好')
    expect(shown.text).not.toContain('<!DOCTYPE')
  })

  it('超过八段交互卡时仍逐段隔离，源码不流入正文', () => {
    const rendered = Array.from({ length: 9 }, (_, index) => `<div>卡面 ${index}</div>\n台词 ${index}`).join('\n')
    const shown = presentRenderedOutput(rendered, true)
    expect(shown.htmls).toHaveLength(9)
    expect(shown.htmls[8]).toBe('<div>卡面 8</div>')
    expect(shown.text).not.toContain('<div>')
    expect(shown.text).toContain('台词 8')
  })

  it('超过片段预算时明确失败，不返回残留的交互 HTML', () => {
    const rendered = Array.from({ length: 129 }, (_, index) => `<div>卡面 ${index}</div>\n台词 ${index}`).join('\n')
    expect(() => presentRenderedOutput(rendered, true)).toThrow('交互卡展示片段过多')
  })

  it('收起 StatusPlaceHolderImpl 占位', () => {
    expect(stripDisplayMeta('<StatusPlaceHolderImpl/>\n正文')).toBe('正文')
  })

  it('收起未闭合的日志小部件 HTML', () => {
    const story = '可见正文。'
    const widget = `${story}\n\n<div class="foo-stream-log" style="width: 96%"><details class="note-box"><summary>log</summary>`
    expect(stripDisplayMeta(widget)).toBe(story)
  })

  it('收起 HTML 注释', () => {
    expect(stripDisplayMeta('<!--meta: 0,4,3,6,7,16 -->\n可见正文。')).toBe('可见正文。')
  })

  it('收起未转换的协议标签，留下内部正文', () => {
    const raw = `<customize_HCI> <now_plot> <world_situation> <world_status>
时空设定
</world_status> </world_situation>
<now_main_plot>
"台词。"
</now_main_plot>`
    const shown = stripDisplayMeta(raw)
    expect(shown).not.toContain('customize_HCI')
    expect(shown).not.toContain('now_plot')
    expect(shown).not.toContain('world_status')
    expect(shown).toContain('时空设定')
    expect(shown).toContain('"台词。"')
  })

  it('不把普通 HTML 标签当协议标签收起', () => {
    expect(stripDisplayMeta('他说 <div class="note">旁白</div> 完。')).toBe('他说 <div class="note">旁白</div> 完。')
    const upper='第一行<BR>第二行 <B>加粗</B> <DIV><TABLE><TR><TD>数字</TD></TR></TABLE><SVG><PATH d="M0 0"/></SVG></DIV>'
    expect(stripDisplayMeta(upper)).toBe(upper)
  })

  it('style 小部件进 htmls，前面的协议标签从正文收起', () => {
    const rendered = '<customize_HCI><style>.x{}</style><div class="x">ui</div>\n可见正文。'
    const shown = presentRenderedOutput(rendered, true)
    expect(shown.html).toContain('<style>')
    expect(shown.text).toBe('可见正文。')
    expect(shown.text).not.toContain('customize_HCI')
  })
})


/** 审查修复回归：禁用不丢内容，不执行 HTML，不让嵌入反引号逃逸围栏。 */
describe('审查修复回归：交互卡回退', () => {
  it.each([
    '<div class="character-card">关键线索：钥匙在柜子里</div>',
    '<details class="hint-box"><summary>线索</summary>关键线索：钥匙在柜子里</details>',
    '<!doctype html><html><body>关键线索：钥匙在柜子里</body></html>',
  ])('关闭交互卡仍按原顺序显示线索：%s', html => {
    const result = presentRenderedOutput(`前文\n${html}\n后文\n<UpdateVariable>secret</UpdateVariable>`, false)
    expect(result.htmls).toEqual([]); expect(result.html).toBeNull()
    expect(result.text).toContain(html)
    expect(result.text.indexOf('前文')).toBeLessThan(result.text.indexOf('关键线索'))
    expect(result.text.indexOf('关键线索')).toBeLessThan(result.text.indexOf('后文'))
    expect(result.text).not.toContain('secret')
    expect(result.text).toContain('```html')
  })
  it('HTML 内有三反引号时使用更长围栏，不把脚本暴露为 Markdown HTML', () => {
    const html = '<div>```\n<script>untrusted()</script></div>'
    const result = presentRenderedOutput(html, false)
    expect(result.text).toBe(`\`\`\`\`html\n${html}\n\`\`\`\``)
  })

  it.each(['think', 'thinking', 'Analysis', 'UpdateVariable', 'JSONPatch'])(
    '机读块 %s 包住 HTML 时开启或关闭交互卡都不泄漏', tag => {
      const rendered = `<${tag} data-note=">"><div>隐藏推理</div>尾部秘密</${tag}>可见答案`
      for (const allowHtml of [false, true]) {
        const result = presentRenderedOutput(rendered, allowHtml)
        expect(result.text).toBe('可见答案')
        expect(result.htmls).toEqual([])
        expect(JSON.stringify(result)).not.toContain('隐藏推理')
        expect(JSON.stringify(result)).not.toContain('尾部秘密')
      }
    },
  )

  it('HTML 内的机读块与注释在源码回退中隐藏，脚本字符串和合法卡面保持原样', () => {
    const rendered = '<div class="card">公开<Analysis>内部秘密</Analysis><!--注释秘密-->'
      + '<details><summary>线索</summary>可见内容</details>'
      + '<script>const literal = "<think>代码字面量</think>"</script></div>'
    const interactive = presentRenderedOutput(rendered, true)
    expect(interactive.htmls[0]).toContain('可见内容')
    expect(interactive.htmls[0]).toContain('<!--注释秘密-->')
    expect(interactive.htmls[0]).toContain('<think>代码字面量</think>')
    expect(JSON.stringify(interactive)).not.toContain('内部秘密')

    const disabled = presentRenderedOutput(rendered, false)
    expect(disabled.text).toContain('<details><summary>线索</summary>可见内容</details>')
    expect(disabled.text).toContain('<think>代码字面量</think>')
    expect(disabled.text).not.toContain('内部秘密')
    expect(disabled.text).not.toContain('注释秘密')
  })

  it('脚本文字中的畸形伪标签不妨碍脚本后的机读块收起', () => {
    const rendered = `<script>const x = "<foo q='";</script><think><div>SECRET</div>TAIL</think>VISIBLE`
    expect(stripOpaqueDisplayMeta(rendered)).toBe(`<script>const x = "<foo q='";</script>VISIBLE`)
    for (const allowHtml of [true, false]) {
      const result = presentRenderedOutput(rendered, allowHtml)
      expect(JSON.stringify(result)).not.toContain('SECRET')
      expect(JSON.stringify(result)).not.toContain('TAIL')
      expect(JSON.stringify(result)).toContain('VISIBLE')
    }
    expect(stripOpaqueDisplayMeta('<script>未闭合 <think>SECRET</think>VISIBLE'))
      .toBe('<script>未闭合 VISIBLE')
  })

  it('Markdown 邮箱与尖括号文本不被误认成不透明 HTML 元素', () => {
    for (const rendered of [
      'contact <script@example.com> <think><div>SECRET</div>TAIL</think>VISIBLE',
      'x < script> <think><div>SECRET</div>TAIL</think>VISIBLE',
    ]) {
      for (const allowHtml of [true, false]) {
        const result = presentRenderedOutput(rendered, allowHtml)
        expect(JSON.stringify(result)).not.toContain('SECRET')
        expect(JSON.stringify(result)).not.toContain('TAIL')
        expect(JSON.stringify(result)).toContain('VISIBLE')
      }
    }
  })

  it('嵌套与未闭合机读块按隐私优先隐藏到边界或文末', () => {
    expect(stripOpaqueDisplayMeta('<think><Analysis>秘密</Analysis><div>隐藏卡</div></think>公开')).toBe('公开')
    expect(presentRenderedOutput('开头<think><div>未闭合秘密</div>', false).text).toBe('开头')
    expect(stripOpaqueDisplayMeta('公开<think')).toBe('公开')
  })

  it('畸形尖括号不吞掉后续机读开标签', () => {
    for (const rendered of [
      'x < y <think><div>secret</div>tail</think> visible',
      'x <not q="unterminated <think><div>secret</div>tail</think> visible',
      '<think foo=<div>secret</div></think>visible',
    ]) {
      for (const allowHtml of [true, false]) {
        const result = presentRenderedOutput(rendered, allowHtml)
        expect(JSON.stringify(result)).not.toContain('secret')
        expect(JSON.stringify(result)).not.toContain('tail')
      }
    }
  })

  it('错序闭合保持尚未安全闭合的机读边界', () => {
    const rendered = '<think><Analysis>一</think>交叉泄漏</Analysis>公开'
    expect(stripOpaqueDisplayMeta(rendered)).toBe('')
    expect(JSON.stringify(presentRenderedOutput(rendered, true))).not.toContain('交叉泄漏')
    expect(JSON.stringify(presentRenderedOutput(rendered, false))).not.toContain('交叉泄漏')
  })

  it('完整 HTML 直接入口也先清理机读块', () => {
    const rendered = '<think><html><body>隐藏</body></html>尾部秘密</think>公开'
    expect(stripDisplayMeta(rendered)).toBe('公开')
  })

  it('大量短注释按单次线性扫描处理，后续机读块仍收起', () => {
    const comments = '<!---->'.repeat(20_000)
    expect(stripOpaqueDisplayMeta(`${comments}<think>SECRET</think>VISIBLE`)).toBe(`${comments}VISIBLE`)
  })

  it('无尖括号或实体候选的大段正文走零映射快速路径', () => {
    const plain = 'a'.repeat(1024 * 1024)
    expect(stripOpaqueDisplayMeta(plain)).toBe(plain)
  })

  it('大段正文末尾的单个 &amp; 不建立逐字符映射且原样保留', () => {
    const plain = `${'a'.repeat(1024 * 1024)}&amp;`
    const attributed = `<div data-note="${plain}">VISIBLE</div>`
    const started = performance.now()
    for (let run = 0; run < 3; run++) expect(stripOpaqueDisplayMeta(plain)).toBe(plain)
    expect(stripOpaqueDisplayMeta(attributed)).toBe(attributed)
    expect(performance.now() - started).toBeLessThan(300)
  })

  it('轻量预判后仍收起多层实体编码的机读标签', () => {
    const rendered = '&amp;amp;lt;think&amp;amp;gt;SECRET'
      + '&amp;amp;lt;&amp;amp;sol;think&amp;amp;gt;VISIBLE'
    expect(stripOpaqueDisplayMeta(rendered)).toBe('VISIBLE')
  })

  it('机读块内未闭合反引号或围栏被拒绝后不翻转后续行内代码奇偶配对', () => {
    const inlineStray = '<think>思考 `未闭合反引号</think>前文 `<UpdateVariable>代码示例</UpdateVariable>` 中间<UpdateVariable>真实补丁</UpdateVariable>后文 `尾码`'
    expect(stripDisplayMeta(inlineStray)).toBe('前文 `<UpdateVariable>代码示例</UpdateVariable>` 中间后文 `尾码`')
    const fenceStray = '<think>\n```\n未闭合围栏\n</think>\n正文 `<UpdateVariable>代码示例</UpdateVariable>`\n<UpdateVariable>真实补丁</UpdateVariable>'
    expect(stripDisplayMeta(fenceStray)).toBe('正文 `<UpdateVariable>代码示例</UpdateVariable>`')
    const fenceBlockAfterStray = '<think>\n```\n未闭合围栏\n</think>\n正文\n```\n<UpdateVariable>代码示例</UpdateVariable>\n```\n<UpdateVariable>真实补丁</UpdateVariable>'
    expect(stripDisplayMeta(fenceBlockAfterStray)).toBe('正文\n```\n<UpdateVariable>代码示例</UpdateVariable>\n```')
  })

  it('无标签纯 Markdown 与流式输出快速路径保持排版与闭合/未闭合协议清理一致', () => {
    expect(stripDisplayMeta('第一段  \n\n\n第二段 `inline code` 尾')).toBe('第一段\n\n第二段 `inline code` 尾')
    expect(presentStreamingOutput('正在输出普通 Markdown `code` 片段', true)).toEqual({
      text: '正在输出普通 Markdown `code` 片段',
      pendingHtml: false,
    })
    expect(stripDisplayMeta('前文<initvar/>中<Analysis>一</Analysis>后<JSONPatch>未闭合')).toBe('前文中后')
  })

  it('行首自定义伪标签不吞掉后续代码围栏，CommonMark 渲染出 json 代码块', () => {
    const md = new MarkdownIt('commonmark')
    const repro = [
      '<Adventurer Profile>',
      '```json',
      '•姓名: 格伦·铁砧',
      '•性别: 男',
      '•种族: 矮人',
      '```',
      '<details><summary>____------妖精契约------____</summary>',
      '>契约者: 希尔薇',
      '</details>',
      '</Adventurer Profile>',
    ].join('\n')

    expect(md.render(repro)).not.toContain('<pre><code class="language-json">')

    const shown = presentRenderedOutput(repro, true)
    expect(shown.htmls).toEqual([
      '<details><summary>____------妖精契约------____</summary>\n>契约者: 希尔薇\n</details>',
    ])
    expect(shown.text).toBe('```json\n•姓名: 格伦·铁砧\n•性别: 男\n•种族: 矮人\n```')

    const markup = md.render(shown.text)
    expect(markup).toContain('<pre><code class="language-json">')
    expect(markup).toContain('格伦·铁砧')
    expect(markup).not.toContain('Adventurer Profile')

    const statusSample = '<status1>\n```json\n{"hp": 10}\n```\n</status1>'
    expect(md.render(statusSample)).not.toContain('<pre><code class="language-json">')
    const strippedStatus = stripDisplayMeta(statusSample)
    expect(strippedStatus).toBe('```json\n{"hp": 10}\n```')
    const statusMarkup = md.render(strippedStatus)
    expect(statusMarkup).toContain('<pre><code class="language-json">')
    expect(statusMarkup).toContain('&quot;hp&quot;')
    expect(statusMarkup).not.toContain('status1')

    const disabled = presentRenderedOutput(repro, false)
    expect(disabled.htmls).toEqual([])
    expect(disabled.text).toContain('```json\n•姓名: 格伦·铁砧')
    expect(disabled.text).toContain('```html\n<details>')
    expect(disabled.text).not.toContain('Adventurer Profile')
  })

  it('清理引用块内、多伪标签同行、配对同行残余及未闭合流式伪标签行', () => {
    expect(stripDisplayMeta('<Adventurer Profile> <status1>\n正文\n</status1> </Adventurer Profile>')).toBe('正文')
    expect(stripDisplayMeta('> <Adventurer Profile>\n> ```json\n> {"a": 1}\n> ```\n> </Adventurer Profile>'))
      .toBe('>\n> ```json\n> {"a": 1}\n> ```\n>')
    expect(stripDisplayMeta('<status1>\n种族: 矮人</status1>')).toBe('种族: 矮人')
    expect(stripDisplayMeta('前文<status1>\n</status1>')).toBe('前文')
    expect(stripDisplayMeta('<Adventurer Profile>\n已输出台词')).toBe('已输出台词')
    expect(stripDisplayMeta('<rpg:status>\n```json\n{"lv":1}\n```\n</rpg:status>')).toBe('```json\n{"lv":1}\n```')
  })

  it('清理含引号内 > 的自定义伪标签并保留 CommonMark 两空格硬换行', () => {
    const md = new MarkdownIt('commonmark')
    const quotedAttr = '<status title="HP > 50%">\n```json\n{"hp": 80}\n```\n</status>'
    const cleaned = stripDisplayMeta(quotedAttr)
    expect(cleaned).toBe('```json\n{"hp": 80}\n```')
    expect(md.render(cleaned)).toContain('<pre><code class="language-json">')

    // 非空续行前的两个空格属于 CommonMark 硬换行，tidy 必须保留；空白行前的行尾空格仍照常裁剪。
    expect(stripDisplayMeta('第一行  \n第二行')).toBe('第一行  \n第二行')
    expect(md.render(stripDisplayMeta('第一行  \n第二行'))).toContain('第一行<br />\n第二行')
    expect(stripDisplayMeta('第一行   \n第二行 \n第三行\t\n第四行')).toBe('第一行  \n第二行\n第三行\n第四行')
    expect(stripDisplayMeta('前段  \n   \n后段')).toBe('前段\n\n后段')
  })

  it('伪标签清理不误伤代码示例、缩进代码、自动链接、盘符路径、泛型与标准 HTML', () => {
    const preserved = [
      '```text\n<Adventurer Profile>\n<status1>\n```',
      '行内 `<Adventurer Profile>` 与 `<status1>` 保留',
      '代码示例：\n\n    <status1>',
      '代码示例：\n\n\t<Adventurer Profile>',
      '<https://example.com/>',
      '<mailto:a@b.com>',
      '<urn:isbn:0451450523>',
      '<C:/Users/foo>',
      '类型 Array<string> 保留',
      '<think-box>legit</think-box> after',
      '<DIV>\n正文\n</DIV>',
      '<menuitem>项</menuitem>',
    ]
    for (const sample of preserved) {
      expect(stripDisplayMeta(sample)).toBe(sample)
    }
  })

  it('自闭合容器标签不触发 pendingHtml，大写 URI/邮箱自动链接与代码内注释宏不被误删', () => {
    // <div/> / <svg .../> 等自闭合容器不应触发未闭合卡面并隐藏整段后文。
    for (const sample of ['前文\n<div/>\n后文不能消失', '前文\n<svg width="16" height="16"/>\n后文不能消失', '前文<audio/>后文']) {
      expect(presentStreamingOutput(sample, true)).toEqual({ text: sample, pendingHtml: false })
      const shown = presentRenderedOutput(sample, true)
      expect(shown.pendingHtml).toBeUndefined()
      expect(shown.text).toContain('后文')
    }

    // 协议标签含引号内 > 仍可剥离，但合法大写 URI / 邮箱自动链接必须完整保留。
    expect(stripDisplayMeta('台词 <CharStatus title="HP > 50%">状态</CharStatus> 结束')).toBe('台词 状态 结束')
    expect(stripDisplayMeta('参考 <HTTPS://example.com/docs> 和 <User_Name@example.com>'))
      .toBe('参考 <HTTPS://example.com/docs> 和 <User_Name@example.com>')

    // ST 作者注释宏 {{// ... }} 在正文清理，但行内与围栏代码示例里原样保留。
    expect(stripDisplayMeta('{{// 开场白注释 }}\n欢迎来到星港')).toBe('欢迎来到星港')
    expect(stripDisplayMeta('`{{// keep }}` {{// drop }} 正文')).toBe('`{{// keep }}`  正文')
    expect(stripDisplayMeta('```text\n{{// keep }}\n```')).toBe('```text\n{{// keep }}\n```')
  })

  it('带前导 <link> 的分离样式合并到真实卡面，且流式阶段不泄漏前导 <link> 或孤立引用前缀', () => {
    const separated = '<link rel="stylesheet" href="https://fonts.example.com/a.css">\n<style>.bar{color:red}</style>\n她走了过来。\n<div class="bar">HP 10</div>'
    const shown = presentRenderedOutput(separated, true)
    expect(shown.pendingHtml).toBeUndefined()
    expect(shown.text).toBe('她走了过来。')
    expect(shown.htmls).toHaveLength(1)
    expect(shown.htmls[0]).toContain('<link rel="stylesheet"')
    expect(shown.htmls[0]).toContain('<style>.bar{color:red}</style>')
    expect(shown.htmls[0]).toContain('<div class="bar">HP 10</div>')

    // 流式输出遇到前导 <link> + <style> 时立即进入卡面占位，不把原始 <link> 暴露给用户。
    expect(presentStreamingOutput(separated, true)).toEqual({ text: '', pendingHtml: true })
    // 未闭合的 <link> + <style> 在完成态同样一并隐藏为 pendingHtml。
    const broken = '前文\n<link rel="stylesheet" href="https://fonts.example.com/a.css">\n<style>.bar{color:red'
    expect(presentRenderedOutput(broken, true)).toEqual({ html: null, htmls: [], text: '前文', pendingHtml: true })
    // 引用中的折叠块流式阶段不闪现孤立的 >。
    expect(presentStreamingOutput('> <details><summary>A</summary>1', true)).toEqual({ text: '', pendingHtml: true })
    expect(presentStreamingOutput('> 旁白\n> <details><summary>A</summary>1', true)).toEqual({ text: '> 旁白', pendingHtml: true })
  })

  it('后置分离样式向前回并、共享样式分发给多张卡片，且纯宿主 DOM 样式不生成空白 iframe', () => {
    // 尾部 <style> 被正文隔开时并回前面的卡片，不留空白 iframe。
    const trailing = '<div class="card">状态栏</div>\n她缓缓走来。\n<style>.card{color:red}</style>'
    const shownTrailing = presentRenderedOutput(trailing, true)
    expect(shownTrailing.text).toBe('她缓缓走来。')
    expect(shownTrailing.htmls).toEqual(['<div class="card">状态栏</div>\n<style>.card{color:red}</style>'])

    // 顶部共享 <style> 跨正文分发给全部非纯折叠 HTML 卡，同时不把无关的纯 <details> 拖进 iframe。
    const multi = '<style>.a{color:red}.b{color:blue}</style>\n开场\n<div class="a">一</div>\n中段\n<div class="b">二</div>\n<details><summary>纯折叠</summary>文字</details>'
    const shownMulti = presentRenderedOutput(multi, true)
    expect(shownMulti.htmls).toEqual([
      '<style>.a{color:red}.b{color:blue}</style>\n<div class="a">一</div>',
      '<style>.a{color:red}.b{color:blue}</style>\n<div class="b">二</div>',
      '<details><summary>纯折叠</summary>文字</details>',
    ])

    // 仅有面向 SillyTavern 宿主聊天的 <style> + 普通台词时，在沙箱里不生成空白 iframe。
    const hostCssOnly = '<style>.mes_text { font-family: serif; }</style>\n她轻轻推开门。'
    expect(presentRenderedOutput(hostCssOnly, true)).toEqual({ html: null, htmls: [], text: '她轻轻推开门。' })

    // 宿主 DOM 样式后只有 #31 纯折叠块（无其它 HTML 卡片）时，不把无关样式强挂到纯折叠块将其拖入 iframe。
    const issue31Fold = '<details>\n<summary>你可以从列表中选择一个家庭和地区\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>'
    const hostCssWithFold = `<style>.mes_text { font-family: serif; }</style>\n欢迎来到六面世界。\n${issue31Fold}`
    expect(presentRenderedOutput(hostCssWithFold, true)).toEqual({
      html: issue31Fold,
      htmls: [issue31Fold],
      text: '欢迎来到六面世界。',
    })

    // 显式作用到 details/summary 或带外部 <link> 的样式仍按原语义并入折叠块。
    const detailsCss = `<style>details { border: 1px solid gold; }</style>\n开场\n${issue31Fold}`
    expect(presentRenderedOutput(detailsCss, true).htmls).toEqual([
      `<style>details { border: 1px solid gold; }</style>\n${issue31Fold}`,
    ])
    const linkCss = `<link rel="stylesheet" href="https://fonts.example.com/a.css">\n<style>.x{}</style>\n开场\n${issue31Fold}`
    expect(presentRenderedOutput(linkCss, true).htmls).toEqual([
      `<link rel="stylesheet" href="https://fonts.example.com/a.css">\n<style>.x{}</style>\n${issue31Fold}`,
    ])

    // 含内部 HTML 的样式化 <details> 不应被误判成纯折叠块而漏掉共享 CSS；夹在真实卡片与纯折叠间的样式向前回并到真实卡片。
    const styledDetails = '<details><summary>记录</summary><div class="bar">状态</div></details>'
    const sharedStyled = `<style>.bar{color:red}</style>\n开场\n${styledDetails}\n中段\n<div class="bar">主卡</div>`
    expect(presentRenderedOutput(sharedStyled, true).htmls).toEqual([
      `<style>.bar{color:red}</style>\n${styledDetails}`,
      '<style>.bar{color:red}</style>\n<div class="bar">主卡</div>',
    ])
    const middleStyle = `<div class="bar">状态</div>\n中段\n<style>.bar{color:red}</style>\n后段\n${issue31Fold}`
    expect(presentRenderedOutput(middleStyle, true).htmls).toEqual([
      '<div class="bar">状态</div>\n<style>.bar{color:red}</style>',
      issue31Fold,
    ])
  })
})

describe('Lane C 展示净化全面回归（#28/#31 边界、代码保护、流式与线性复杂度）', () => {
  it('纯 <details> 原生折叠内的行内代码与围栏代码受机读保护，非纯卡片仍剥离机读块', () => {
    const foldWithThink = '<details>\n<summary>标签说明\n\n### 注意事项\n请勿输出 `<think>` 或 `<UpdateVariable>` 标签。\n</details>\n\n接下来的正式剧情！'
    const rendered = presentRenderedOutput(foldWithThink, true)
    expect(rendered.pendingHtml).toBeUndefined()
    expect(rendered.htmls).toEqual(['<details>\n<summary>标签说明\n\n### 注意事项\n请勿输出 `<think>` 或 `<UpdateVariable>` 标签。\n</details>'])
    expect(rendered.text).toBe('接下来的正式剧情！')

    const summaryThink = '<details>\n<summary>关于 `<think>` 的说明\n\n### 详情\n内容\n</details>\n后文'
    const renderedSummary = presentRenderedOutput(summaryThink, true)
    expect(renderedSummary.pendingHtml).toBeUndefined()
    expect(renderedSummary.htmls).toEqual(['<details>\n<summary>关于 `<think>` 的说明\n\n### 详情\n内容\n</details>'])
    expect(renderedSummary.text).toBe('后文')

    const foldWithJsonMeta = '<details>\n<summary>JSON 模板\n\n```json\n{"example": "<UpdateVariable>demo</UpdateVariable>", "t": "<think>hi</think>"}\n```\n</details>'
    expect(presentRenderedOutput(foldWithJsonMeta, true).html).toBe(foldWithJsonMeta)

    const foldWithHtmlComment = '<details>\n<summary>HTML 示例\n\n```html\n<!-- 注释 -->\n<p>hello</p>\n```\n</details>'
    expect(presentRenderedOutput(foldWithHtmlComment, false).text).toContain('<!-- 注释 -->')

    // 非纯 <details>（将进入 iframe）里的反引号机读块必须继续剥离。
    expect(stripDisplayOpaqueMeta('<details class="card">`<think>LEAK</think>`</details>')).not.toContain('LEAK')
    expect(stripDisplayOpaqueMeta('<details><summary>S</summary>`<think>LEAK</think>`<div>card</div></details>')).not.toContain('LEAK')
  })

  it('stripWidgetTail 与 stripClosedHtmlWidgets 按精确 HTML5 标签边界匹配并平衡嵌套 <details>', () => {
    for (const sample of [
      '前文\n<style:1>\n```json\n{"a":1}\n```\n</style:1>\n后文',
      '前文\n<style.info>\n```json\n{"a":1}\n```\n</style.info>\n后文',
    ]) {
      const out = presentRenderedOutput(sample, true)
      expect(out.pendingHtml).toBeUndefined()
      expect(out.text).toContain('```json\n{"a":1}\n```')
      expect(out.text).toContain('后文')
    }
    for (const customElem of [
      '前文\n<style-card>内容</style-card>\n后文',
      '前文\n<details-box>内容</details-box>\n后文',
      '前文\n<div-box>内容</div-box>\n后文',
    ]) {
      expect(presentRenderedOutput(customElem, true).text).toBe(customElem)
    }

    const multiWordHtmlPrefix = '前文\n<Main Quest>\n```json\n{"theme":"dark"}\n```\n</Main Quest>\n后文'
    for (const allowHtml of [true, false]) {
      const out = presentRenderedOutput(multiWordHtmlPrefix, allowHtml)
      expect(out.pendingHtml).toBeUndefined()
      expect(out.text).toContain('```json\n{"theme":"dark"}\n```')
      expect(out.text).toContain('后文')
      expect(out.text).not.toContain('Main Quest')
    }

    expect(stripDisplayMeta('<details><summary>外</summary><details><summary>内</summary>1</details>外2</details>')).toBe('')
    expect(stripDisplayMeta('<details:x>保留正文</details:x>\n<details><summary>A</summary>1</details>')).toBe('<details:x>保留正文</details:x>')
    expect(stripDisplayMeta('<script>const x = "<UpdateVariable>示例";</script>\n可见正文')).toContain('可见正文')
  })

  it('isCoverHtml 跳过注释/缩进代码/属性/ST 注释宏/多词伪标签，且 ST 注释宏在自定义伪标签与小部件之前清理', () => {
    expect(stripDisplayMeta('<!-- <html> -->\n<Adventurer Profile>\n```json\n{"hp":10}\n```\n</Adventurer Profile>'))
      .toBe('```json\n{"hp":10}\n```')
    expect(presentRenderedOutput('示例：\n\n    <body>hi</body>\n\n<status1>\n```json\n{"hp":10}\n```\n</status1>', true).text)
      .toBe('示例：\n\n    <body>hi</body>\n\n```json\n{"hp":10}\n```')
    expect(stripDisplayMeta('<span title="<html>">hi</span>\n<status1>\n```json\n{"hp":10}\n```\n</status1>'))
      .toBe('<span title="<html>">hi</span>\n\n```json\n{"hp":10}\n```')
    expect(stripDisplayMeta('{{// <!DOCTYPE html> }}\n<status1>\n```json\n{"hp":10}\n```\n</status1>'))
      .toBe('```json\n{"hp":10}\n```')
    expect([...collectStandaloneCustomTagNames('<!-- <html> -->\n<Adventurer Profile>')]).toContain('adventurer profile')

    expect(stripDisplayMeta('{{// 状态栏 }}<Adventurer Profile>\n```json\n{"hp":10}\n```\n</Adventurer Profile>{{// 结束 }}'))
      .toBe('```json\n{"hp":10}\n```')
    expect([...collectStandaloneCustomTagNames('{{// start }}<Adventurer Profile>')]).toContain('adventurer profile')
    expect(stripDisplayMeta('{{// 注意不要写 <div class="status-box"> }}\n可见正文')).toBe('可见正文')
    expect(stripDisplayMeta('{{// 注意不要写 <style> }}\n可见正文')).toBe('可见正文')
    expect(stripDisplayMeta('<Body Status>\n```json\n{"hp":10}\n```\n</Body Status>')).toBe('```json\n{"hp":10}\n```')
  })

  it('机读块内部未闭合注释/脚本/引号/畸形声明不吞掉真实闭标签，非 ASCII 闭合伪标签在关闭卡面时对称保留', () => {
    expect(presentRenderedOutput('<think>\n注释以 <!-- 开头\n</think>\n<Adventurer Profile>\n```json\n{"hp":10}\n```\n</Adventurer Profile>', true).text)
      .toBe('```json\n{"hp":10}\n```')
    const uvWithScript = '<UpdateVariable>\n_.set("tag", "<script>")\n</UpdateVariable>\n<details>\n<summary>标题\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>'
    expect(presentRenderedOutput(uvWithScript, true).htmls).toEqual(['<details>\n<summary>标题\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>'])
    expect(stripOpaqueDisplayMeta('<think>\n检查 <div class="foo 未闭合\n</think>\n可见正文')).toBe('\n可见正文')
    expect(stripOpaqueDisplayMeta('<think>a </ b</think>VISIBLE')).toBe('VISIBLE')
    expect(stripOpaqueDisplayMeta('<think>a <! b</think>VISIBLE')).toBe('VISIBLE')
    expect(stripOpaqueDisplayMeta('<think>a <? b</think>VISIBLE')).toBe('VISIBLE')

    const cjkTags = '<冒险者档案>\n```json\n{"a":1}\n```\n</冒险者档案>'
    expect(presentRenderedOutput(cjkTags, false).text).toContain('</冒险者档案>')
    expect(stripDisplayOpaqueMeta('<svg><冒险者档案>内容</冒险者档案></svg>', true))
      .toBe('<svg><冒险者档案>内容</冒险者档案></svg>')
    expect(stripDisplayOpaqueMeta('<select><冒险者档案>内容</冒险者档案></select>', true))
      .toBe('<select><冒险者档案>内容</冒险者档案></select>')
    expect(stripOpaqueDisplayMeta('<think><!-->secret</think><!-- ok -->visible')).toBe('<!-- ok -->visible')
    expect(stripOpaqueDisplayMeta('<think><!-- a --!>secret</think><!-- ok -->visible')).toBe('<!-- ok -->visible')
    expect(stripDisplayOpaqueMeta('<think><!-->secret</think><!-- ok -->`code`')).toBe('<!-- ok -->`code`')
  })

  it('被拒绝围栏/行内闭符不反向重开掩护机读块；HTML5 无空格/@click 容器仍剥离机读块；<think> 不向后续代码泄漏 HTML 状态', () => {
    const rejectedFence = '<think>secret\n```json\n</think>\n```\n<Adventurer Profile>\n<think>SECRET2</think>\n<status1>'
    const cleanedFence = stripDisplayMeta(rejectedFence)
    expect(cleanedFence).not.toContain('SECRET2')
    expect(cleanedFence).not.toContain('Adventurer Profile')
    expect(cleanedFence).not.toContain('status1')

    const rejectedInline = stripDisplayOpaqueMeta('<think>secret `</think>` <think>SECRET2</think> `normal`')
    expect(rejectedInline).not.toContain('SECRET2')
    expect(rejectedInline).toContain('`normal`')

    const cardFence = stripDisplayOpaqueMeta('<div class="card">\n```\n</div>\n```\n<think>SECRET</think>')
    expect(cardFence).not.toContain('SECRET')

    expect(stripDisplayOpaqueMeta('<div id="a"class="b">`<think>SECRET</think>`</div>')).toBe('<div id="a"class="b">``</div>')
    expect(stripDisplayOpaqueMeta('<div @click="x">`<think>SECRET</think>`</div>')).toBe('<div @click="x">``</div>')

    const leakFromThink = '<think>用户想要一个 <details> 或 <div></think>\n<Adventurer Profile>\n```json\n{"tag": "<UpdateVariable>示例</UpdateVariable>"}\n```\n</Adventurer Profile>'
    expect(presentRenderedOutput(leakFromThink, true).text).toContain('"<UpdateVariable>示例</UpdateVariable>"')
    expect(stripDisplayMeta('<think>想想 <div> 的用法</think>\n```js\nconst s = "</div><UpdateVariable>keep</UpdateVariable>";\n```'))
      .toContain('<UpdateVariable>keep</UpdateVariable>')
  })

  it('4 列缩进代码、1-3 格独立围栏、PUA 哨兵防伪造、引用内缩进与空/普通文本围栏边界', () => {
    const indentedAll = '示例：\n\n    <AdventurerProfile>\n    <status_bar>\n    <HP>100</HP>\n    <think>example</think>\n    {{// keep }}\n    <!-- comment -->'
    expect(stripDisplayMeta(indentedAll)).toBe(indentedAll)
    expect(presentRenderedOutput('示例：\n\n    <div class="status-box">示例</div>\n\n后续重要剧情', true).text)
      .toBe('示例：\n\n    <div class="status-box">示例</div>\n\n后续重要剧情')
    expect(presentRenderedOutput('示例：\n\n    <details><summary>问</summary>答</details>\n\n后续重要剧情', true).text)
      .toBe('示例：\n\n    <details><summary>问</summary>答</details>\n\n后续重要剧情')
    expect(stripDisplayMeta('    <status1>\n    line2')).toBe('    <status1>\n    line2')
    expect(presentRenderedOutput('    <Adventurer Profile>\n    ```json', true).text).toBe('    <Adventurer Profile>\n    ```json')
    // 段落续行与列表续行并非缩进代码，机读块仍必须剥离。
    expect(stripDisplayMeta('正文\n    <think>SECRET</think>')).toBe('正文')
    expect(stripDisplayMeta('- 项目\n    <UpdateVariable>SECRET</UpdateVariable>')).toBe('- 项目')

    // 1-3 格前导缩进的独立围栏保留开行缩进对齐。
    expect(stripDisplayMeta('<Adventurer Profile>\n  ```json\n  {"a": 1}\n  ```\n</Adventurer Profile>'))
      .toBe('  ```json\n  {"a": 1}\n  ```')

    // PUA 单字符哨兵杜绝通过剥离标签拼接伪造占位符。
    const forged = '`secret` \uE000tavern<think></think>Code0\uE001'
    expect(stripDisplayOpaqueMeta(forged)).toBe('`secret` \uE000tavernCode0\uE001')

    // 引用内 4 列缩进代码不误提为交互卡。
    const quotedIndented = presentRenderedOutput('>     <div class="x">code</div>', true)
    expect(quotedIndented.pendingHtml).toBeUndefined()
    expect(quotedIndented.text).toContain('<div class="x">code</div>')

    // 已闭合空 html 围栏与含未闭合 <div> 的普通文本围栏不误判 pendingHtml。
    const emptyFence = presentRenderedOutput('前文\n```html\n```\n后文', true)
    expect(emptyFence.pendingHtml).toBeUndefined()
    expect(emptyFence.text).toContain('后文')
    const plainUnclosedDivFence = presentRenderedOutput('说明：\n```\n<div>unclosed example\n```\n后续正文', true)
    expect(plainUnclosedDivFence.pendingHtml).toBeUndefined()
    expect(plainUnclosedDivFence.text).toContain('后续正文')
  })

  it('allowHtml=false 流式保留小部件/折叠块、hideIncompleteHtml/disabledHtmlText 去孤立引用前缀、流式前缀防闪烁与续写代码保护', () => {
    const issue31 = '<details>\n<summary>标题\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>'
    expect(presentStreamingOutput(`前文\n${issue31}\n后文`, false)).toEqual({
      text: `前文\n${issue31}\n后文`,
      pendingHtml: false,
    })
    expect(presentStreamingOutput('<div class="status-box">HP 10</div>\n角色继续说话', false)).toEqual({
      text: '<div class="status-box">HP 10</div>\n角色继续说话',
      pendingHtml: false,
    })
    expect(stripDisplayMeta(issue31, undefined, { keepHtmlWidgets: true })).toBe(issue31)

    expect(hideIncompleteHtml('> <details>\n> <summary>标题\n>\n> ### 区域')).toEqual({ text: '', pendingHtml: true })
    expect(hideIncompleteHtml('> 旁白\n> <details>\n> <summary>标题')).toEqual({ text: '> 旁白', pendingHtml: true })
    const disabledQuoted = presentRenderedOutput('> <details>\n> <summary>背景</summary>\n> 内容\n> </details>', false)
    expect(disabledQuoted.text.startsWith('```html\n')).toBe(true)

    // 单字母 `<A` 不闪烁为 pendingHtml；引用块内 `> <det` 正确挂起；带属性 `<center style=...>` 挂起而纯 `<center>` 不挂起。
    expect(presentStreamingOutput('<A', true)).toEqual({ text: '<A', pendingHtml: false })
    expect(presentStreamingOutput('> <det', true)).toEqual({ text: '', pendingHtml: true })
    expect(presentStreamingOutput('前文\n<center style="color:red">卡片', true)).toEqual({ text: '前文', pendingHtml: true })
    expect(presentStreamingOutput('前文\n<center>普通标题', true)).toEqual({ text: '前文\n<center>普通标题', pendingHtml: false })

    // 续写机读清理保护前文 JSON 围栏里的 `<think>` 不吞掉续写正文。
    const cont = stripContinuedDisplayMetaParts([
      { text: '<Adventurer Profile>\n```json\n{"example": "<think>"}\n```\n正文第一段' },
      { text: '正文第二段' },
    ])
    expect(cont[1]?.text).toBe('正文第二段')
  })

  it('CSS 选择器不误劫持纯折叠块或生成空白宿主伪元素 iframe，presentRenderedOutput 先净化再合并与保留 Setext 空行', () => {
    const cardBodyCss = '<style>.card-body { color: #fff; } .badge::before { content: "★"; }</style>\n\n正文\n\n<details><summary>契约</summary>\n>契约者: 希尔薇\n</details>\n\n<div class="card-body">状态</div>'
    const out = presentRenderedOutput(cardBodyCss, true)
    expect(out.htmls).toEqual([
      '<details><summary>契约</summary>\n>契约者: 希尔薇\n</details>',
      '<style>.card-body { color: #fff; } .badge::before { content: "★"; }</style>\n<div class="card-body">状态</div>',
    ])

    const hostPseudo = '<style>.mes_text::before { content: "★"; }</style>\n普通台词。'
    expect(presentRenderedOutput(hostPseudo, true)).toEqual({ html: null, htmls: [], text: '普通台词。' })

    const setextSafe = presentRenderedOutput('第一段正文\n\n<details><summary>折叠</summary>内容</details>\n\n---', true)
    expect(setextSafe.text).toBe('第一段正文\n\n---')

    const tagOnlyBetween = presentRenderedOutput('```html\n<div>卡1</div>\n```\n<status1></status1>\n<style>.x{color:red}</style>', true)
    expect(tagOnlyBetween.htmls).toEqual(['<div>卡1</div>', '<style>.x{color:red}</style>'])
  })

  it('ReDoS 与二次循环防线：病态样式/小部件/脚本/引号/未闭合标签与注释输入均在线性时间内完成', () => {
    const start = performance.now()
    presentRenderedOutput(`${'<style></style>'.repeat(500)}<div>x</div>`, true)
    presentRenderedOutput(`<style>${'body '.repeat(8000)}</style>\n正文`, true)
    stripDisplayMeta('<details/>'.repeat(8000))
    stripDisplayMeta(`<div ${'a-'.repeat(4000)}/>`)
    stripOpaqueDisplayMeta('<script><think/>'.repeat(4000))
    stripOpaqueDisplayMeta(`<UpdateVariable>${'<think/>'.repeat(4000)}${'</thinking>'.repeat(4000)}</UpdateVariable>ok`)
    stripOpaqueDisplayMeta(`${'<think/>'.repeat(4000)}${'<Analysis></Analysis>'.repeat(4000)}ok`)
    stripDisplayMeta(`${'<script>'.repeat(4000)}\`x\``)
    presentStreamingOutput('<code>'.repeat(8000), true)
    presentRenderedOutput(`${'\n>'.repeat(4000)}x\n<div>a</div>`, true)
    // 未闭合标签/引号、前导 link、注释/CDATA/声明循环与代码保护均不得退化为 O(N^2)。
    presentStreamingOutput('<span '.repeat(8000), true)
    presentStreamingOutput(`${'<span '.repeat(8000)}>`, true)
    presentStreamingOutput(`${'<span a="'.repeat(8000)}>`, true)
    hideIncompleteHtml(`${'<span a="x"b="'.repeat(4000)}"<>`)
    stripDisplayOpaqueMeta(`${'<span a="x"b="'.repeat(4000)}"<>\`a\``)
    presentStreamingOutput('<link><span '.repeat(4000), true)
    presentStreamingOutput('<link><!-- '.repeat(4000), true)
    stripDisplayMeta('<span '.repeat(8000))
    stripDisplayMeta('<a>'.repeat(8000))
    stripDisplayMeta(`<!-- -->${'<!-- '.repeat(8000)}`)
    stripOpaqueDisplayMeta('<think><!-- '.repeat(8000))
    stripOpaqueDisplayMeta('<think><![CDATA['.repeat(8000))
    stripOpaqueDisplayMeta(`${'<think><! '.repeat(4000)}a>`)
    stripDisplayOpaqueMeta(`<think>${'<!-- '.repeat(8000)}\`a\``)
    stripDisplayOpaqueMeta(`${'<div '.repeat(8000)}\`a\``)
    stripDisplayOpaqueMeta(`${'</div '.repeat(8000)}\`a\``)
    stripDisplayOpaqueMeta(`${'<div a="'.repeat(8000)}\`a\``)
    stripDisplayOpaqueMeta(`<think>${'`a`'.repeat(8000)}`)
    presentStreamingOutput(`${'> '.repeat(4000)}${'<span '.repeat(4000)}`, true)
    // ST 注释宏外层线性剥离防线（含未闭合注释/脚本/振荡引号）
    stripDisplayMeta(`{{// x }}${'<!-- '.repeat(4000)}`)
    stripDisplayMeta(`{{// x }}${'<script>'.repeat(4000)}`)
    stripDisplayOpaqueMeta(`{{// a `.repeat(4000))
    expect(performance.now() - start).toBeLessThan(2500)
  })

  it('Round 2 P0-2 / P1-7: 可执行 HTML 围栏内 4 格缩进机读块不泄漏；围栏/注释/容器/伪标签后的 4 格缩进代码受保护', () => {
    // P0-2: 已闭合 HTML 围栏与裸 div 围栏内空行后的 4 空格 <think> 必须剥离。
    for (const htmlFence of [
      '```html\n<div class="card">\n\n    <think>SECRET</think>\n</div>\n```',
      '```\n<div>\n\n    <think>SECRET</think>\n</div>\n```',
    ]) {
      expect(stripDisplayOpaqueMeta(htmlFence)).not.toContain('SECRET')
      expect(presentStreamingOutput(htmlFence, false).text).not.toContain('SECRET')
    }

    // P1-7: 围栏、HTML 容器闭合行、HTML 注释行与独占伪标签行后的 4 空格缩进代码受保护，不被 stripWidgetTail 截断。
    const afterFence = '```json\n{"a":1}\n```\n    <div class="stream-log">code\n\n后续正文'
    const outFence = presentRenderedOutput(afterFence, true)
    expect(outFence.text).toContain('    <div class="stream-log">code')
    expect(outFence.text).toContain('后续正文')

    const afterDetails = '<details><summary>S</summary>Body</details>\n    <think>example</think>\n    <div class="stream-log">code\n\n后续正文'
    const outDetails = presentRenderedOutput(afterDetails, true)
    expect(outDetails.text).toContain('    <think>example</think>')
    expect(outDetails.text).toContain('    <div class="stream-log">code')
    expect(outDetails.text).toContain('后续正文')

    expect(stripDisplayMeta('<!-- comment -->\n    <think>example</think>')).toBe('    <think>example</think>')
    expect(stripDisplayMeta('<Adventurer Profile>\n    <think>example</think>\n    <HP>100</HP>\n</Adventurer Profile>'))
      .toBe('    <think>example</think>\n    <HP>100</HP>')
  })

  it('Round 2 P0-6 (Ruling B): 顶层 raw-text 多词伪标签不吞正文/不触发 pendingHtml，成对安全剥离且不泄漏机读块', () => {
    const styleGuide = '前文说明。\n<Style Guide>\n### 风格指南\n保持简洁。\n</Style Guide>\n后续重要剧情不能消失！'
    const outT = presentRenderedOutput(styleGuide, true)
    expect(outT.pendingHtml).toBeUndefined()
    expect(outT.htmls).toEqual([])
    expect(outT.text).toContain('前文说明。')
    expect(outT.text).toContain('### 风格指南')
    expect(outT.text).toContain('后续重要剧情不能消失！')
    expect(outT.text).not.toContain('Style Guide')

    const outF = presentRenderedOutput(styleGuide, false)
    expect(outF.text).toContain('### 风格指南')
    expect(outF.text).not.toContain('Style Guide')

    // <Script Log> 与 <Title Card> 跨 <details> 成对剥离且内部 <think> 仍被彻底隐藏。
    const scriptLog = '<Script Log>\n<think>SECRET</think>\n```json\n{"a":1}\n```\n</Script Log>\n后文！'
    const scriptOut = presentRenderedOutput(scriptLog, true)
    expect(scriptOut.pendingHtml).toBeUndefined()
    expect(scriptOut.text).not.toContain('SECRET')
    expect(scriptOut.text).not.toContain('Script Log')
    expect(scriptOut.text).toContain('```json\n{"a":1}\n```')
    expect(scriptOut.text).toContain('后文！')

    const titleWithDetails = '<Title Card>\n```json\n{"a":1}\n```\n<details><summary>S</summary>\nB\n</details>\n</Title Card>'
    const titleT = presentRenderedOutput(titleWithDetails, true)
    expect(titleT.pendingHtml).toBeUndefined()
    expect(titleT.htmls).toEqual(['<details><summary>S</summary>\nB\n</details>'])
    expect(titleT.text).toBe('```json\n{"a":1}\n```')
    const titleF = presentRenderedOutput(titleWithDetails, false)
    expect(titleF.text).toContain('```json\n{"a":1}\n```')
    expect(titleF.text).toContain('<details><summary>S</summary>\nB\n</details>')
    expect(titleF.text).not.toContain('Title Card')

    // 未配对 <Style Guide> 不触发 pendingHtml，也不删正文。
    const unpaired = '前文\n\n<Style Guide>\n```json\n{"k":1}\n```\n正文'
    expect(presentStreamingOutput(unpaired, true).pendingHtml).toBe(false)
    expect(presentRenderedOutput(unpaired, true).pendingHtml).toBeUndefined()
    expect(presentRenderedOutput(unpaired, true).text).toContain('正文')
  })

  it('Round 2 P1-1: 外层 ST 注释宏在机读清理与拆卡前剥离，防吞文、防提前闭合 </think>、防误提 iframe，保留代码与脚本内字面量', () => {
    const withUnclosedComment = '{{// 注意不要写 <!-- 注释 }}\n<Adventurer Profile>\n```json\n{"hp":10}\n```\n</Adventurer Profile>'
    expect(presentRenderedOutput(withUnclosedComment, true).text).toBe('```json\n{"hp":10}\n```')
    expect(presentRenderedOutput(withUnclosedComment, false).text).toBe('```json\n{"hp":10}\n```')

    const withUpdateVar = '{{// 记得在结尾更新 <UpdateVariable> }}\n<details>\n<summary>出生地\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>'
    expect(presentRenderedOutput(withUpdateVar, true).htmls).toEqual([
      '<details>\n<summary>出生地\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>',
    ])

    // 隐私：{{// </think> }} 不得提前闭合外层 <think> 泄漏 SECRET2。
    expect(stripDisplayMeta('前文\n<think>SECRET1 {{// </think> }} SECRET2</think>\n后文')).toBe('前文\n\n后文')
    expect(presentRenderedOutput('前文\n<think>SECRET1 {{// </think> }} SECRET2</think>\n后文', true).text).toBe('前文\n\n后文')
    expect(stripDisplayMeta('前文\n<think>SECRET1 `{{// </think> }}` SECRET2</think>\n后文')).toBe('前文\n\n后文')

    // 注释内 HTML 示例不触发 pendingHtml 也不提成 iframe。
    expect(presentRenderedOutput('{{// 不要用 <details><summary>x</summary> }}\n可见正文', true)).toEqual({
      html: null, htmls: [], text: '可见正文',
    })
    expect(presentRenderedOutput('{{// 不要写 <div class="card">示例</div> 这种卡片 }}\n可见正文', true)).toEqual({
      html: null, htmls: [], text: '可见正文',
    })
    expect(presentRenderedOutput('<div>{{// <think>SECRET</think> }}</div>', true).htmls).toEqual(['<div></div>'])

    // 续写与代码/脚本/属性内保留字面量。
    const cont = stripContinuedDisplayMetaParts([
      { text: '{{// 注意不要写 <think> }}\n正文1' },
      { text: '正文2' },
    ])
    expect(cont[1]?.text).toBe('正文2')
    expect(stripDisplayOpaqueMeta('<script>const s = "{{// keep }}";</script>')).toContain('{{// keep }}')
    expect(stripDisplayOpaqueMeta('<div data-tpl="{{// keep }}">hi</div>')).toContain('{{// keep }}')
    expect(stripDisplayMeta('`{{// keep }}` {{// drop }} 正文')).toBe('`{{// keep }}`  正文')
  })

  it('Round 2 P1-2 / P1-3 / P1-4 / P1-5: a<b 不破坏小部件扫描；isCoverHtml 仅限开头外壳且 keepHtmlWidgets 绕过；跨片段伪标签收敛', () => {
    // P1-2: 普通比较式 `a<b` 不阻断后续 `<details>` / `<style>` / `status-box` 清理。
    expect(stripDisplayMeta('a<b\n<details><summary>S</summary>1</details>')).toBe('a<b')
    expect(stripDisplayMeta('a<b\n<style>.x{color:red}</style>')).toBe('a<b')
    expect(stripDisplayMeta('a<b\n<div class="status-box">HP')).toBe('a<b')

    // P1-3: 混合正文后的 <body>/<!DOCTYPE html> 不再触发 isCoverHtml 跳过前文伪标签与注释清理。
    const mixedStream = '主角说：“快看！”\n<Adventurer Profile>\n```json\n{"hp":10}\n```\n</Adventurer Profile>\n<body>卡片</body>'
    const streamF = presentStreamingOutput(mixedStream, false)
    expect(streamF.text).not.toContain('Adventurer Profile')
    expect(streamF.text).toContain('```json\n{"hp":10}\n```')
    expect(streamF.text).toContain('<body>卡片</body>')

    const mixedUnclosed = '<!-- c -->\n{{// st }}\n<Adventurer Profile>\n```json\n{"hp":10}\n```\n</Adventurer Profile>\n<body>未闭合'
    const renderedF = presentRenderedOutput(mixedUnclosed, false)
    expect(renderedF.text).not.toContain('Adventurer Profile')
    expect(renderedF.text).not.toContain('{{// st }}')
    expect(renderedF.text).toContain('```json\n{"hp":10}\n```')
    expect(renderedF.text).toContain('```html\n<body>未闭合\n```')

    // 真实封面文档（含前导注释/ST 注释/<style>）仍保持 isCoverHtml 保护。
    const realCover = '  <!-- head -->\n<style>.x{color:red}</style>\n<!DOCTYPE html><html><body><p>cover</p></body></html>'
    expect(stripDisplayMeta(realCover)).toBe(realCover)

    // P1-4: 带属性自定义元素跨卡片拆片时不再误删闭标签；collectStandaloneCustomTagNames 同步排除。
    expect(collectStandaloneCustomTagNames('<my-widget data-x="1">\n正文\n</my-widget>').has('my-widget')).toBe(false)
    const crossWidget = '<my-widget data-x="1">\n<div>卡面</div>\n</my-widget>'
    const crossOut = presentRenderedOutput(crossWidget, true)
    expect(crossOut.text).toContain('<my-widget data-x="1">')
    expect(crossOut.text).toContain('</my-widget>')

    // P1-5: 跨折叠块成对全小写多词安全伪标签 `<time status>...</time status>` 正确共享剥离。
    const crossLower = collectCrossPartCustomTags(['<time status>\n前文', '</time status> 尾注'])
    expect(crossLower.extraLowerPaired?.has('time status')).toBe(true)
    const lowerOut = presentRenderedOutput('<time status>\n前文\n<details><summary>S</summary>B</details>\n</time status> 尾注', true)
    expect(lowerOut.text).toBe('前文\n尾注')
  })

  it('Round 2 P1-6 / P1-8 / P2: 同行围栏伪标签成对预拆、ASCII 标点闭伪标签对称、EOF 半多词伪标签、CSS 嵌套与单行制表符缩进', () => {
    // P1-6: 同行 ```</Tag> 与 <Tag> ```json 仅在成对时拆分。
    const sameClose = '<Adventurer Profile>\n```json\n{"hp":100}\n```</Adventurer Profile>\n<details><summary>契约</summary>\n>契约者: 希尔薇\n</details>'
    const outClose = presentRenderedOutput(sameClose, true)
    expect(outClose.text).toBe('```json\n{"hp":100}\n```')
    expect(outClose.htmls).toEqual(['<details><summary>契约</summary>\n>契约者: 希尔薇\n</details>'])

    const sameCloseSpace = '<status1>\n```json\n{"hp":100}\n``` </status1>\n后续正常正文'
    expect(presentRenderedOutput(sameCloseSpace, true).text).toBe('```json\n{"hp":100}\n```\n\n后续正常正文')

    const sameOpen = '<Adventurer Profile> ```json\n{"hp":100}\n```\n</Adventurer Profile>'
    expect(presentRenderedOutput(sameOpen, true).text).toBe('```json\n{"hp":100}\n```')

    // 未配对代码示例不误拆。
    const unpairedFence = '```markdown\n```</not-open>\n```'
    expect(stripDisplayMeta(unpairedFence)).toBe(unpairedFence)

    // P1-8: ASCII 标点伪闭标签在 allowHtml=false 中对称保留，同时 </?foo ...> 畸形闭标签仍被拦截。
    for (const pair of [
      "<Adventurer's Profile>\n正文\n</Adventurer's Profile>",
      '<[Status]>\n正文\n</[Status]>',
      '<---Status--->\n正文\n</---Status--->',
    ]) {
      const disabled = presentRenderedOutput(pair, false).text
      expect(disabled).toBe(pair)
    }

    // P2: EOF 半截多词伪标签不误判 pendingHtml；嵌套 CSS Nesting `body { & .inner { ... } background: #111; }` 保留独立视觉盒。
    expect(presentStreamingOutput('前文\n\n<Main Quest', true)).toEqual({ text: '前文\n\n<Main Quest', pendingHtml: false })
    expect(presentRenderedOutput('前文\n\n<Main Quest', true)).toEqual({ html: null, htmls: [], text: '前文\n\n<Main Quest' })
    const nestedCss = '<style>body { & .inner { color: red; } background: #111; }</style>\n\n正文'
    expect(presentRenderedOutput(nestedCss, true).htmls).toEqual(['<style>body { & .inner { color: red; } background: #111; }</style>'])
    const nestedMediaCss = '<style>body { @media (min-width: 1px) { background: #111; } }</style>\n\n正文'
    expect(presentRenderedOutput(nestedMediaCss, true).htmls).toEqual(['<style>body { @media (min-width: 1px) { background: #111; } }</style>'])

    // P2: 单行制表符缩进代码保留 `\t`；allowHtml=false 将未闭合 #31 `<details>` 安全围栏化。
    expect(stripDisplayMeta('\t<status1>')).toBe('\t<status1>')
    expect(stripDisplayMeta('\t<Adventurer Profile>')).toBe('\t<Adventurer Profile>')
    const unclosed31 = '<details>\n<summary>出生地\n\n### 中央大陆\n1. 鲁迪乌斯'
    expect(presentRenderedOutput(unclosed31, false).text).toBe(`\`\`\`html\n${unclosed31}\n\`\`\``)
  })

  it('Round 2 P1-15 (Ruling C): presentStreamingParts 放行前置已完成纯折叠块与后续实时正文，原位占位非纯卡片且防配套样式闪烁', () => {
    const fold = '<details><summary>状态</summary>\n- HP: 100\n</details>'
    // 已完成纯折叠块位于文末（尚无后续正文）或紧跟 `<sty` 配套样式前缀时，暂不放行，等待正文或样式落定。
    expect(presentStreamingParts(fold, true)).toEqual({ parts: [], text: '', pendingHtml: true })
    expect(presentStreamingParts(`${fold}\n<sty`, true)).toEqual({ parts: [], text: '', pendingHtml: true })

    // 一旦到达非配套正文，放行已完成纯折叠块并实时输出后续正文。
    const withProse = presentStreamingParts(`${fold}\n\n角色推开酒馆大门，走向`, true)
    expect(withProse).toEqual({
      parts: [
        { kind: 'plain-details', html: fold },
        { kind: 'markdown', text: '角色推开酒馆大门，走向' },
      ],
      text: '角色推开酒馆大门，走向',
      pendingHtml: false,
    })

    // 已完成非纯 HTML 卡片输出 pending-card（绝不挂载 iframe），同时实时流式输出后续正文；尾部半张卡设置 pendingHtml: true。
    const withDivAndTail = presentStreamingParts('<div class="card">状态</div>\n\n正文前半\n<details><summary>未完成', true)
    expect(withDivAndTail).toEqual({
      parts: [
        { kind: 'pending-card' },
        { kind: 'markdown', text: '正文前半' },
      ],
      text: '正文前半',
      pendingHtml: true,
    })

    // 含 EJS `<%` 的纯折叠块在流式阶段走 pending-card，绝不暴露原始 EJS。
    const withEjs = presentStreamingParts('<details><summary>A</summary><%= hp %></details>\n正文', true)
    expect(withEjs.parts[0]).toEqual({ kind: 'pending-card' })
    expect(withEjs.parts[1]).toEqual({ kind: 'markdown', text: '正文' })

    // 跨折叠块自定义伪标签在流式分段中共享剥离；allowHtml=false 与 presentStreamingOutput 一致。
    const wrapped = presentStreamingParts(`<Adventurer Profile>\n\`\`\`json\n{"hp":10}\n\`\`\`\n${fold}\n</Adventurer Profile>\n继续说话`, true)
    expect(wrapped).toEqual({
      parts: [
        { kind: 'markdown', text: '```json\n{"hp":10}\n```' },
        { kind: 'plain-details', html: fold },
        { kind: 'markdown', text: '继续说话' },
      ],
      text: '```json\n{"hp":10}\n```\n继续说话',
      pendingHtml: false,
    })
    expect(presentStreamingParts(`${fold}\n正文`, false)).toEqual({
      parts: [{ kind: 'markdown', text: `${fold}\n正文` }],
      text: `${fold}\n正文`,
      pendingHtml: false,
    })
  })

  it('Round 2 #213: 无语言/text 围栏若在 HTML 块后附带说明正文，与 htmlFence 一致保持为代码块而不剥离内部示例标签', () => {
    const textExample = [
      '```text',
      '<details><summary>契约</summary>',
      '<think>example</think>',
      '>契约者: 希尔薇',
      '</details>',
      '上面是折叠块语法示例',
      '```',
      '',
      '正常回复正文',
    ].join('\n')
    const bareExample = textExample.replace('```text', '```')

    for (const input of [textExample, bareExample]) {
      const rendered = presentRenderedOutput(input, true)
      expect(rendered.htmls).toEqual([])
      expect(rendered.text).toContain('<think>example</think>')
      expect(rendered.text).toContain('上面是折叠块语法示例')

      const streaming = presentStreamingOutput(input, true)
      expect(streaming.pendingHtml).toBe(false)
      expect(streaming.text).toContain('<think>example</think>')

      const parts = presentStreamingParts(input, true)
      expect(parts.pendingHtml).toBe(false)
      expect(parts.parts).toHaveLength(1)
      expect(parts.parts[0]?.kind).toBe('markdown')
      expect(parts.text).toContain('<think>example</think>')

      expect(stripDisplayMeta(input)).toContain('<think>example</think>')
    }

    // 仅由 HTML 块与注释覆盖的 `text` 围栏仍作为可执行 HTML 围栏识别，不被误当作普通代码块。
    const pureHtmlFence = '```text\n<!-- 卡片 -->\n<div class="card">状态</div>\n```\n后续正文'
    expect(presentRenderedOutput(pureHtmlFence, true).htmls).toHaveLength(1)
    const pureParts = presentStreamingParts(pureHtmlFence, true)
    expect(pureParts.parts).toEqual([
      { kind: 'pending-card' },
      { kind: 'markdown', text: '后续正文' },
    ])
  })

  it('Round 2 #223: 制表符缩进不触发同行围栏预拆、合并同行开闭伪标签、禁用卡面不误围栏短前缀、流式去重与引用尾部防孤立 >', () => {
    // 1. 制表符缩进代码（CommonMark 4 列缩进）不得被同行围栏预拆破坏；合并同行开闭伪标签正常拆分剥离。
    const tabOpen = '\t<Adventurer Profile> ```json\n\t{"a":1}\n\t```\n</Adventurer Profile>'
    expect(presentRenderedOutput(tabOpen, true).text).toBe('\t<Adventurer Profile> ```json\n\t{"a":1}\n\t```')
    const tabClose = '<Adventurer Profile>\n\t```json\n\t{"a":1}\n\t```</Adventurer Profile>'
    expect(presentRenderedOutput(tabClose, true).text).toBe('\t```json\n\t{"a":1}\n\t```</Adventurer Profile>')

    const combinedSameLine = '<Adventurer Profile> ```json\n{"a":1}\n```</Adventurer Profile>\n正文'
    const combinedOut = presentRenderedOutput(combinedSameLine, true).text
    expect(combinedOut).not.toContain('<Adventurer Profile>')
    expect(combinedOut).not.toContain('</Adventurer Profile>')
    expect(combinedOut).toContain('```json\n{"a":1}\n```')
    expect(combinedOut).toContain('正文')

    // 2. disabledHtmlText 对 2 字母非 HTML 残缺前缀保持纯文本，仅对真实块级 HTML 未闭合尾部加源码围栏。
    for (const stub of ['<as', '<de', '<he', '<fo', '<ta']) {
      expect(presentRenderedOutput(`台词\n\n${stub}`, false).text).toBe(`台词\n\n${stub}`)
    }
    const unclosedDetailsDisabled = presentRenderedOutput('台词\n\n<details>\n<summary>未闭合', false).text
    expect(unclosedDetailsDisabled).toContain('```html\n<details>\n<summary>未闭合\n```')
    const unclosedDoctypeDisabled = presentRenderedOutput('台词\n\n<!doctype html><html><body>未闭合', false).text
    expect(unclosedDoctypeDisabled).toContain('```html\n<!doctype html><html><body>未闭合\n```')

    // 3a. 连续卡片且尾部未完成时弹出尾部冗余 pending-card，避免双份加载骨架叠层。
    expect(presentStreamingParts('<div class="a">1</div>\n<div class="b">2', true)).toEqual({
      parts: [],
      text: '',
      pendingHtml: true,
    })
    expect(presentStreamingParts('<Adventurer Profile>\n<div class="a">1</div>\n</Adventurer Profile>\n<div class="b">2', true)).toEqual({
      parts: [],
      text: '',
      pendingHtml: true,
    })
    const fold = '<details><summary>S</summary>B</details>'
    expect(presentStreamingParts(`${fold}\n<div class="a">1</div>\n<div class="b">2`, true)).toEqual({
      parts: [{ kind: 'plain-details', html: fold }],
      text: '',
      pendingHtml: true,
    })

    // 3b. 引用内纯折叠块后仅跟 `> ` 或 `> <sty` 时不误判为已落定正文，不留孤立 `>`；真正引用正文正常放行。
    expect(presentStreamingParts(`> ${fold}\n> `, true)).toEqual({
      parts: [],
      text: '',
      pendingHtml: true,
    })
    expect(presentStreamingParts(`> ${fold}\n> <sty`, true)).toEqual({
      parts: [],
      text: '',
      pendingHtml: true,
    })
    const quotedSettled = presentStreamingParts(`> ${fold}\n> 后续正文`, true)
    expect(quotedSettled).toEqual({
      parts: [
        { kind: 'plain-details', html: fold },
        { kind: 'markdown', text: '> 后续正文' },
      ],
      text: '> 后续正文',
      pendingHtml: false,
    })
  })
})
