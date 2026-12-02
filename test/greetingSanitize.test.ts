/** 开场白入模 HTML 净化核心行为测试：覆盖三档模式、超大互动卡性能与压缩率、围栏/实体/非 HTML 尖括号与占位兜底。 */
import { describe, expect, it } from 'vitest'
import { decodeHtmlEntities, isGreetingHtmlMode, sanitizeGreetingForPrompt } from '../src/core/greetingSanitize.js'

/** 构造贴近 Issue #34 场景的 190KB+ 现代 SillyTavern 互动开场白卡面。 */
function buildHeavyHtmlGreeting(repeatStyleBlocks = 360): string {
  const cssChunk = Array.from({ length: repeatStyleBlocks }, (_, i) =>
    `.tavern-card-layer-${i}{background:linear-gradient(135deg,#0f172a,#1e293b);box-shadow:0 8px 32px rgba(0,0,0,.45);border:1px solid rgba(255,255,255,.12);animation:pulse-${i} 3s infinite;}\n@keyframes pulse-${i}{0%{opacity:.6;transform:scale(1)}100%{opacity:1;transform:scale(1.02)}}`,
  ).join('\n')
  const svgChunk = `<svg viewBox="0 0 800 600" width="800" height="600"><g><svg viewBox="0 0 100 100"><path d="${'M0 0 L10 10 '.repeat(400)}"/></svg></g></svg>`
  const jsChunk = `<script>const state = { hp: 100, secret: "<div>not visible</div>" }; for (let i = 0; i < 10; i++) { document.querySelectorAll('.btn').forEach(b => b.addEventListener('click', () => console.log(i > 0))); }</script>`
  const bigDataUri = `data:image/png;base64,${'A'.repeat(4096)}`
  return [
    '```html',
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <title>雾港酒馆 · 序章</title>',
    `  <style>\n${cssChunk}\n  </style>`,
    '</head>',
    '<body>',
    '  <!-- 仅供界面渲染的装饰注释 -->',
    `  ${svgChunk}`,
    `  <div class="stage" style="color:red;padding:24px" onclick="alert(1)" data-bg="${bigDataUri}" data-expr="a > b && c > d">`,
    '    <h1>雾港的雨夜</h1>',
    '    <p>林晚推开橡木门，雨水顺着斗篷滴落在石板上。&ldquo;你来得比约定晚了十分钟。&rdquo;</p>',
    '    <ul><li>桌上的油灯微微摇曳</li><li>墙上的旧挂钟指向十一点</li></ul>',
    '    <table><tr><th>地点</th><th>天气</th></tr><tr><td>雾港码头</td><td>暴雨 &amp; 浓雾</td></tr></table>',
    '  </div>',
    '  <initvar>{"hp":100,"gold":50}</initvar>',
    '  <UpdateVariable>_.set("hp", 100)</UpdateVariable>',
    '  <StatusPlaceHolderImpl/>',
    `  ${jsChunk}`,
    '</body>',
    '</html>',
    '```',
  ].join('\n')
}

describe('greetingSanitize 核心净化器', () => {
  it('校验合法模式并保证 off 模式原样透传', () => {
    expect(isGreetingHtmlMode('off')).toBe(true)
    expect(isGreetingHtmlMode('strip-code')).toBe(true)
    expect(isGreetingHtmlMode('plain-text')).toBe(true)
    expect(isGreetingHtmlMode('invalid')).toBe(false)

    const raw = '<style>.a{color:red}</style><p>你好世界</p>'
    const res = sanitizeGreetingForPrompt(raw, 'off')
    expect(res.mode).toBe('off')
    expect(res.stripped).toBe(false)
    expect(res.promptText).toBe(raw)
    expect(res.rawChars).toBe(raw.length)
    expect(res.promptChars).toBe(raw.length)
  })

  it('在 100KB+ 现代互动开场白上实现 >95% 压缩、保留全部叙事正文且耗时保持线性', () => {
    const heavy = buildHeavyHtmlGreeting(420)
    expect(heavy.length).toBeGreaterThan(100_000)

    const start = performance.now()
    const plain = sanitizeGreetingForPrompt(heavy, 'plain-text')
    const elapsedMs = performance.now() - start

    expect(elapsedMs).toBeLessThan(250)
    expect(plain.stripped).toBe(true)
    expect(plain.placeholderFallback).toBe(false)
    expect(plain.promptChars).toBeLessThan(heavy.length * 0.05)
    expect(plain.promptTokensEst).toBeLessThan(plain.rawTokensEst * 0.05)

    // 全部叙事文本、列表、表格和实体应可读保留
    expect(plain.promptText).toContain('雾港的雨夜')
    expect(plain.promptText).toContain('林晚推开橡木门')
    expect(plain.promptText).toContain('“你来得比约定晚了十分钟。”')
    expect(plain.promptText).toContain('- 桌上的油灯微微摇曳')
    expect(plain.promptText).toContain('雾港码头 | 暴雨 & 浓雾')

    // 视觉代码、脚本、SVG、机读变量块全部去除
    expect(plain.promptText).not.toContain('tavern-card-layer')
    expect(plain.promptText).not.toContain('linear-gradient')
    expect(plain.promptText).not.toContain('querySelectorAll')
    expect(plain.promptText).not.toContain('<svg')
    expect(plain.promptText).not.toContain('initvar')
    expect(plain.promptText).not.toContain('UpdateVariable')
    expect(plain.promptText).not.toContain('StatusPlaceHolderImpl')
    expect(plain.promptText).not.toContain('not visible')
    expect(plain.promptText).not.toContain('data:image/png')
    expect(plain.promptText).not.toContain('装饰注释')
  })

  it('strip-code 模式去除样式/脚本/SVG/事件属性与长 data URI，同时保留干净的 HTML 语义骨架', () => {
    const heavy = buildHeavyHtmlGreeting(20)
    const stripped = sanitizeGreetingForPrompt(heavy, 'strip-code')

    expect(stripped.stripped).toBe(true)
    expect(stripped.placeholderFallback).toBe(false)
    expect(stripped.promptText).toContain('<h1>雾港的雨夜</h1>')
    expect(stripped.promptText).toContain('<div class="stage" data-expr="a > b && c > d">')
    expect(stripped.promptText).not.toContain('<style')
    expect(stripped.promptText).not.toContain('<script')
    expect(stripped.promptText).not.toContain('<svg')
    expect(stripped.promptText).not.toContain('style="color:red')
    expect(stripped.promptText).not.toContain('onclick=')
    expect(stripped.promptText).not.toContain('data:image/png')
    expect(stripped.promptText).not.toContain('initvar')
  })

  it('无类型 HTML 卡片围栏会被识别解包，但非 HTML 代码块与行内代码保持原样', () => {
    const mixed = [
      '前文旁白：请查看以下设定与代码。',
      '',
      '```',
      '<style>.box{display:flex}</style><section><h2>任务简报</h2><p>前往旧灯塔。</p></section>',
      '```',
      '',
      '```python',
      'if x < 10 and y > 2:',
      '    print("<div>keep python code</div>")',
      '```',
      '',
      '行内代码示例：`<span>keep inline</span>`。',
    ].join('\n')

    const plain = sanitizeGreetingForPrompt(mixed, 'plain-text')
    expect(plain.stripped).toBe(true)
    expect(plain.promptText).toContain('任务简报')
    expect(plain.promptText).toContain('前往旧灯塔。')
    expect(plain.promptText).not.toContain('display:flex')
    expect(plain.promptText).toContain('```python')
    expect(plain.promptText).toContain('print("<div>keep python code</div>")')
    expect(plain.promptText).toContain('`<span>keep inline</span>`')
  })

  it('不误伤非 HTML 尖括号比较、中文动作标签与 OOC 标记', () => {
    const prose = '她看着面板上的数值：a < b 且 3 < 5 > 1。\n<微笑>欢迎回来，旅人。\n<OOC>本局偏轻松向</OOC>'
    const plain = sanitizeGreetingForPrompt(prose, 'plain-text')
    expect(plain.stripped).toBe(false)
    expect(plain.promptText).toBe(prose)

    const codeOnly = sanitizeGreetingForPrompt(prose, 'strip-code')
    expect(codeOnly.stripped).toBe(false)
    expect(codeOnly.promptText).toBe(prose)
  })

  it('纯 JS 动态渲染空界面回退为可读占位提示（优先带 <title>）', () => {
    const withTitle = '<!DOCTYPE html><html><head><title>星际终端 &amp; 控制台</title><style>body{margin:0}</style></head><body><div id="app"></div><script>mountApp()</script></body></html>'
    const res1 = sanitizeGreetingForPrompt(withTitle, 'plain-text')
    expect(res1.stripped).toBe(true)
    expect(res1.placeholderFallback).toBe(true)
    expect(res1.promptText).toBe('[交互式开场白界面：星际终端 & 控制台]')

    const withoutTitle = '<style>.x{color:blue}</style><div id="root"></div><script>render()</script>'
    const res2 = sanitizeGreetingForPrompt(withoutTitle, 'plain-text')
    expect(res2.stripped).toBe(true)
    expect(res2.placeholderFallback).toBe(true)
    expect(res2.promptText).toBe('[交互式开场白界面]')
  })

  it('单趟 HTML 实体解码不会二次解码，且安全处理非法码点与 Object.prototype 键名', () => {
    expect(decodeHtmlEntities('&amp;lt;script&amp;gt; &quot;hi&quot; &#x4F60;&#22909; &#x1F319;')).toBe('&lt;script&gt; "hi" 你好 🌙')
    expect(decodeHtmlEntities('&#0; &#xD800; &#x110000; &unknown;')).toBe('&#0; &#xD800; &#x110000; &unknown;')
    expect(decodeHtmlEntities('&toString;&constructor;&valueOf;&__proto__;&amp;')).toBe('&toString;&constructor;&valueOf;&__proto__;&')
  })

  it('对已净化正文重复执行完全幂等', () => {
    const heavy = buildHeavyHtmlGreeting(15)
    for (const mode of ['strip-code', 'plain-text'] as const) {
      const first = sanitizeGreetingForPrompt(heavy, mode)
      const second = sanitizeGreetingForPrompt(first.promptText, mode)
      expect(second.stripped).toBe(false)
      expect(second.promptText).toBe(first.promptText)
    }
  })

  it('首个 HTML 标签之前出现的实体也能正确解码，同时不误伤纯文本，且清理 CDATA 与 ST 注释宏', () => {
    const leadingEntity = '&ldquo;雾港到了。&rdquo;<br><p>观测员推开门。</p>'
    const res = sanitizeGreetingForPrompt(leadingEntity, 'plain-text')
    expect(res.stripped).toBe(true)
    expect(res.promptText).toBe('“雾港到了。”\n\n观测员推开门。')

    // 无 HTML/注释的纯文本保持原样，不擅自改动字符
    const pureText = '普通文本里的 &ldquo;保留字面&rdquo;'
    expect(sanitizeGreetingForPrompt(pureText, 'plain-text').stripped).toBe(false)
    expect(sanitizeGreetingForPrompt(pureText, 'plain-text').promptText).toBe(pureText)

    // ST 注释宏 {{// ... }} 与 <![CDATA[...]]> 正常清理
    const withCommentAndCdata = '{{// 作者排版注释：不应入模 }}<div><![CDATA[正文内容]]></div>'
    const cleaned = sanitizeGreetingForPrompt(withCommentAndCdata, 'plain-text')
    expect(cleaned.stripped).toBe(true)
    expect(cleaned.promptText).toBe('正文内容')
  })

  it('剥离 EJS 非输出脚本/注释、超长 Markdown Base64 图片，正确跳过 SVG 内 CDATA 并紧排列表与表格', () => {
    const bigB64 = 'A'.repeat(200)
    const input = [
      '<%_ const theme = "night"; const pad = 12; _%>',
      '<%# 作者调试注释 %>',
      `<svg><style><![CDATA[ </svg> .x { color: red } ]]></style><text>ICON</text></svg>`,
      `![立绘](data:image/png;base64,${bigB64})`,
      '![正常外链](https://example.com/a.png)',
      '<p>前文介绍。</p>',
      '<ul>',
      '  <li>选项一</li>',
      '  <li>选项二</li>',
      '</ul>',
      '<table>',
      '  <tr><td>HP</td><td>100</td></tr>',
      '  <tr><td>MP</td><td>50</td></tr>',
      '</table>',
      '<p>状态：<%= status %>。后文结束。</p>',
    ].join('\n')

    const plain = sanitizeGreetingForPrompt(input, 'plain-text')
    expect(plain.stripped).toBe(true)
    expect(plain.promptText).not.toContain('const theme')
    expect(plain.promptText).not.toContain('作者调试注释')
    expect(plain.promptText).not.toContain('ICON')
    expect(plain.promptText).not.toContain(bigB64)
    expect(plain.promptText).toContain('![正常外链](https://example.com/a.png)')
    expect(plain.promptText).toContain('- 选项一\n- 选项二')
    expect(plain.promptText).toContain('HP | 100\nMP | 50')
    expect(plain.promptText).toContain('<%= status %>')
    expect(plain.promptText).toContain('前文介绍。\n\n- 选项一')
    expect(plain.promptText).toContain('MP | 50\n\n状态：')
  })

  it('对抗性未闭合多字符分隔符输入保持严格线性耗时 O(n)，无二次方退化', () => {
    const pathological = [
      '{{// 未闭合注释 '.repeat(8_000),
      '<% 未闭合脚本 '.repeat(8_000),
      '<![CDATA[ 未闭合数据 '.repeat(8_000),
      '<!DOCTYPE html '.repeat(8_000),
      '<?xml version="1.0" '.repeat(8_000),
      '![img](data:image/png;base64,AAAA '.repeat(8_000),
      '<div class="unclosed" '.repeat(8_000),
    ].join('')
    const t0 = performance.now()
    const res = sanitizeGreetingForPrompt(pathological, 'plain-text')
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(350)
    expect(res.rawChars).toBe(pathological.length)
  })
})
