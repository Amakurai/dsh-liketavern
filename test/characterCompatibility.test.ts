/** 导入兼容报告的纯函数行为：识别现有边界、保留原文、不执行第三方代码，并对巨大/深层数据明确报告扫描不完整。 */
import { describe, expect, it } from 'vitest'
import { CHARACTER_COMPATIBILITY_CODES, hasInteractiveHtmlSignal, inspectCharacterCompatibility } from '../src/core/characterCompatibility.js'
import { parseJsonCard } from '../src/state/card.js'
import { zh, en } from '../src/client/locales/characters.js'

const inspect = (data: Record<string, unknown>) => inspectCharacterCompatibility(parseJsonCard({ spec: 'chara_card_v2', data: { name: '预检工厂', ...data } }))
const script = (content: string, id = 'script') => ({ id, type: 'script', name: '测试脚本', enabled: true, content })

describe('角色卡只读静态兼容报告', () => {
  it('普通卡只声明已解析基础字段，不宣称整体兼容或运行通过', () => {
    expect(inspect({ first_mes: '你好' })).toEqual({ version: 1, complete: true, scannedChars: 2,
      findings: [{ code: 'cardFields', status: 'supported', count: 1, locations: ['card'] }] })
  })

  it('在卡字段、正则替换、世界书和脚本中汇总能力，报告不携带代码且不修改输入', () => {
    const card = parseJsonCard({ name: '混合卡', description: '<% throw new Error("must not execute") %>',
      first_mes: '<div><img src="https://example.invalid/a.png"></div>',
      extensions: { regex_scripts: [{ findRegex: '/(a+)+$/', replaceString: '<script>generateRaw(); fetch("https://example.invalid"); parent.document.body</script>' }],
        tavern_helper: { scripts: [script('getWorldbook("a"); replaceVariables({}); getScriptTrees();')] } },
      character_book: { entries: [{ content: '设定', extensions: { vectorized: true } }] } })
    const before = JSON.stringify(card)
    const report = inspectCharacterCompatibility(card)
    expect(report.complete).toBe(true)
    expect(report.findings.map(row => row.code)).toEqual(expect.arrayContaining([
      'cardFields', 'regex', 'templates', 'html', 'scripts', 'unsupportedApi', 'parentAccess', 'network', 'externalMedia', 'vectorLore',
    ]))
    expect(report.findings.find(row => row.code === 'unsupportedApi')?.locations).toEqual(['regexScripts[0].replaceString'])
    expect(report.findings.find(row => row.code === 'vectorLore')?.status).toBe('unsupported')
    expect(JSON.stringify(report)).not.toContain('must not execute')
    expect(JSON.stringify(report)).not.toContain('example.invalid')
    expect(JSON.stringify(card)).toBe(before)
  })

  it.each([
    { tavern_helper: { scripts: [script("import 'https://cdn.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js';")] } },
    { TavernHelper_scripts: [script('import "https://fastly.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js"')] },
    { tavern_helper: [['scripts', [script("import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js'")]]] },
    { tavern_helper: { scripts: [script("import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js';")] } },
    { TavernHelper_scripts: [script('import "https://fastly.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js"')] },
    { tavern_helper: [['scripts', [script("import 'https://cdn.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js'")]]] },
  ])('支持已有三种脚本库格式的纯官方入口，不误报该入口必须下载外链框架：%j', extensions => {
    const findings = inspect({ extensions }).findings
    expect(findings.find(row => row.code === 'nativeMvu')).toMatchObject({ status: 'supported', count: 1 })
    expect(findings.some(row => row.code === 'customMvu' || row.code === 'externalScript' || row.code === 'invalidScripts')).toBe(false)
  })

  it.each(['', '@beta'])('官方 URL %s 附带额外代码仍按自定义模块报告，外链原文和已有 API 不被修改', ref => {
    const findings = inspect({ extensions: { tavern_helper: { scripts: [script(
      `import 'https://cdn.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate${ref}/artifact/bundle.js'; parent.Vue.createApp({}); Mvu.getMvuData();`,
    )] } } }).findings
    expect(findings.map(row => row.code)).toEqual(expect.arrayContaining(['customMvu', 'externalScript', 'parentAccess']))
    expect(findings.some(row => row.code === 'nativeMvu' || row.code === 'unsupportedApi')).toBe(false)
  })

  it.each([
    'https://testingcf.jsdelivr.net.attacker.invalid/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js',
    'https://testingcf.jsdelivr.net@attacker.invalid/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js',
    'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta-other/artifact/bundle.js',
    'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js?variant=1',
  ])('相似 MVU 地址仍报告外部自定义模块，不声明原生支持：%s', url => {
    const findings = inspect({ extensions: { tavern_helper: { scripts: [script(`import '${url}';`)] } } }).findings
    expect(findings.map(row => row.code)).toEqual(expect.arrayContaining(['customMvu', 'externalScript']))
    expect(findings.some(row => row.code === 'nativeMvu')).toBe(false)
  })

  it('非法脚本库显示无法加载的结构问题，禁用脚本也纳入静态检查', () => {
    expect(inspect({ extensions: { tavern_helper: { scripts: [script(''), script('')] } } }).findings)
      .toContainEqual(expect.objectContaining({ code: 'invalidScripts', status: 'unsupported' }))
    expect(inspect({ extensions: { tavern_helper: { scripts: [{ ...script('injectPrompts([])'), enabled: false }] } } }).findings)
      .toContainEqual(expect.objectContaining({ code: 'unsupportedApi', status: 'unsupported' }))
  })

  it('MVU 支持声明只来自有效库的真实脚本正文，同名变量字段不能冒充框架入口', () => {
    const official = "import 'https://cdn.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js'"
    for (const scripts of [
      [script(official), script(official)],
      [{ ...script(''), data: { content: official } }],
    ]) expect(inspect({ extensions: { tavern_helper: { scripts } } }).findings.some(row => row.code === 'nativeMvu')).toBe(false)
  })

  it('父窗口美元符号别名和 Markdown 外部图片也列出，不发起请求', () => {
    const report = inspect({ first_mes: '![头像](https://example.invalid/image.png)', extensions: { tavern_helper: {
      scripts: [script('parent.$("#send_textarea");')],
    } } })
    expect(report.findings.map(row => row.code)).toEqual(expect.arrayContaining(['parentAccess', 'externalMedia']))
  })

  it('普通变量里的 vectorized 不等同于世界书向量标记；已实现的现代桥接口不误报', () => {
    const report = inspect({ extensions: { vectorized: true, tavern_helper: { scripts: [script(
      'getWorldbook("a"); replaceWorldbook("a", []); deleteChatMessages([0]); getScriptTrees(); replaceScriptTrees([]); getChatMessages(); setChatMessages([]);',
    )] } } })
    expect(report.findings.some(row => row.status === 'unsupported')).toBe(false)
  })

  it('大字符串、过多节点和过深结构明确不完整，计数/位置/扫描长度有界', () => {
    for (const data of [
      { description: 'x'.repeat(256 * 1024 + 1) },
      { alternate_greetings: Array.from({ length: 17000 }, () => 'parent.document') },
      { extensions: Array.from({ length: 30 }).reduce<Record<string, unknown>>(inner => ({ nested: inner }), { text: 'fetch("hidden")' }) },
      { alternate_greetings: Array.from({ length: 10 }, () => 'x'.repeat(256 * 1024)) },
    ]) {
      const report = inspect(data)
      expect(report.complete).toBe(false)
      expect(report.scannedChars).toBeLessThanOrEqual(2 * 1024 * 1024)
      expect(report.findings.find(row => row.code === 'scanLimit')).toMatchObject({ status: 'review' })
      expect(report.findings.every(row => row.locations.length <= 3 && row.locations.every(path => path.length <= 240))).toBe(true)
    }
  })

  it('每种报告信号在两种语言均有完整说明', () => {
    for (const code of CHARACTER_COMPATIBILITY_CODES) for (const suffix of ['title', 'desc']) {
      const key = `characters.compatibility.${code}.${suffix}` as keyof typeof zh
      expect(zh[key], key).toBeTruthy()
      expect(en[key], key).toBeTruthy()
    }
  })

  it('Issue #28 与 Issue #31 的纯 <details>、嵌套/引用纯折叠不误报为隔离卡面 HTML', () => {
    const issue28FirstMes = [
      '欢迎来到异世界！',
      '<Adventurer Profile>',
      '```json',
      '{"name":"旅人","hp":100}',
      '```',
      '<details><summary>____------妖精契约------____</summary>',
      '>契约者: 希尔薇<br/>契约状态: 稳定',
      '</details>',
      '</Adventurer Profile>',
    ].join('\n')
    const issue31FirstMes = [
      '<details>',
      '<summary>你可以从列表中选择一个家庭和地区',
      '',
      '### 中央大陆',
      '1. 鲁迪乌斯',
      '2. 爱丽丝',
      '</details>',
    ].join('\n')
    const quotedDetails = [
      '> <details>',
      '> <summary>旅途日志</summary>',
      '> 第一天：抵达王都。',
      '> </details>',
    ].join('\n')
    const inlineHtmlDetails = [
      '<details><summary><b>角色</b>状态</summary>',
      '<b>姓名</b>：格伦<br>',
      '### 技能',
      '1. 锻造',
      '</details>',
    ].join('\n')
    for (const first_mes of [issue28FirstMes, issue31FirstMes, quotedDetails, inlineHtmlDetails]) {
      const report = inspect({ first_mes })
      expect(report.findings.some(row => row.code === 'html'), first_mes).toBe(false)
    }
  })

  it('多词自定义伪标签、连字符自定义标签、HTML 注释与行内/非 HTML 围栏示例不误报 html', () => {
    const report = inspect({
      description: [
        '<Style Guide>\n保持冷静的叙事风格。\n</Style Guide>',
        '<Body Status>\nHP: 100\n</Body Status>',
        '<Table Info>\n第一列\n</Table Info>',
        '<Details Panel>\n冒险开始！\n</Details Panel>',
        '<Script Log>\n第 1 幕\n</Script Log>',
      ].join('\n\n'),
      personality: [
        '<body-status>HP: 100</body-status>',
        '<style-guide>冷静</style-guide>',
        '<details-panel>信息</details-panel>',
        '<table-info>数据</table-info>',
        '<button-prompt>点击</button-prompt>',
      ].join('\n'),
      system_prompt: [
        '禁止输出 `<div>`、`<script>` 或 `<style>`，请仅使用 `<details>`。',
        '```json',
        '{"template":"<div class=\\"card\\">示例</div>"}',
        '```',
        '```markdown',
        '<table><tr><td>示例</td></tr></table>',
        '```',
        '<!-- <div class="commented">已注释掉的旧卡片</div> -->',
      ].join('\n'),
    })
    expect(report.findings.some(row => row.code === 'html')).toBe(false)
  })

  it.each([
    ['真实 div 卡片', { first_mes: '<div class="card">互动封面</div>' }],
    ['DOCTYPE 完整文档', { first_mes: '<!DOCTYPE html><html><body>封面</body></html>' }],
    ['伴随 <style> 的纯 <details>（前导样式）', { first_mes: '<style>details{color:red}</style>\n<details><summary>状态</summary>正常</details>' }],
    ['伴随 <style> 的纯 <details>（后置样式）', { first_mes: '<details><summary>状态</summary>正常</details>\n<style>details{color:red}</style>' }],
    ['带 class 属性的 <details>', { first_mes: '<details class="card"><summary>状态</summary>正常</details>' }],
    ['内嵌非纯 <div> 的 <details>', { first_mes: '<details><summary>状态</summary><div class="bar">HP</div></details>' }],
    ['未闭合的 <details>', { first_mes: '<details><summary>状态</summary>未闭合正文' }],
    ['HTML 围栏包裹的 <details>', { first_mes: '```html\n<details><summary>状态</summary>正常</details>\n```' }],
    ['XML 围栏包裹的 <table>', { first_mes: '```xml\n<table><tr><td>1</td></tr></table>\n```' }],
    ['布尔属性真实 HTML 容器 (<div hidden>)', { first_mes: '<div hidden>隐藏层</div>' }],
    ['带布尔属性 <style scoped>', { first_mes: '<style scoped>p{color:red}</style>' }],
    ['abrupt 注释后的真实 <div>', { first_mes: '<!--><div class="card">生效</div>' }],
    ['正则替换中的 <script>', { extensions: { regex_scripts: [{ findRegex: '/foo/', replaceString: '<script>alert(1)</script>' }] } }],
  ])('真实 HTML 与需隔离的卡面仍准确报告 html：%s', (_label, data) => {
    const report = inspect(data)
    expect(report.findings).toContainEqual(expect.objectContaining({ code: 'html', status: 'review' }))
  })

  it('hasInteractiveHtmlSignal 在对抗性长输入上保持线性 O(n) 性能', () => {
    const inputs = [
      '<details><summary>项</summary>正文</details>'.repeat(2000),
      '<Style Guide>\n正文\n</Style Guide>\n'.repeat(2000),
      '<div ' + 'a="'.repeat(4000),
      '<div ' + 'a="'.repeat(4000) + '>',
      '<!--'.repeat(4000),
      '<!--'.repeat(4000) + '--!>',
      '`<div>` '.repeat(4000),
    ]
    const start = performance.now()
    expect(hasInteractiveHtmlSignal(inputs[0]!)).toBe(false)
    expect(hasInteractiveHtmlSignal(inputs[1]!)).toBe(false)
    expect(hasInteractiveHtmlSignal(inputs[2]!)).toBe(false)
    expect(hasInteractiveHtmlSignal(inputs[3]!)).toBe(true)
    expect(hasInteractiveHtmlSignal(inputs[4]!)).toBe(false)
    expect(hasInteractiveHtmlSignal(inputs[5]!)).toBe(false)
    expect(hasInteractiveHtmlSignal(inputs[6]!)).toBe(false)
    expect(performance.now() - start).toBeLessThan(1500)
  })
})
