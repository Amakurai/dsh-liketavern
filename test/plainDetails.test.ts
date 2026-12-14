/**
 * 纯文本/Markdown `<details>` 折叠块解析测试：
 * 验证无脚本/样式的折叠块结构提取、公共缩进剥离、嵌套 `<details>`、实体解码，
 * 以及包含任意其它 HTML、样式或事件属性时严格回退 `null` 的安全边界。
 */
import { describe, expect, it } from 'vitest'
import { formatPlainDetailsText, isPlainDetailsHtml, parsePlainDetailsBlocks } from '../src/core/plainDetails.js'
import { markdownCodeScanner } from '../src/core/markdownCode.js'
import {
  MAX_PLAIN_DETAILS_BLOCKS,
  MAX_PLAIN_DETAILS_CHARS,
  MAX_PLAIN_DETAILS_DEPTH,
  collectAttributedCustomElementNames,
  collectLowercaseMultiWordPairs,
  collectRawTextMultiWordPairs,
  countPlainDetailsBlocks,
  createCustomTagTokenEndScanner,
  createHtmlTagEndScanner,
  cssTargetsPlainDetails,
  decodeSummaryEntities,
  dedentCommonIndent,
  extractStandaloneCustomTagLine,
  findHtmlCommentEnd,
  findHtmlTagEnd,
  findPlainDetailsCloseEnd,
  hasResidualTag,
  isAutolinkToken,
  isHtml5SelfClosingTag,
  isKnownHtmlElementName,
  isMultiWordPseudoTagToken,
  isPlainDetailsStructure,
  isRawTextMultiWordPseudoTagToken,
  pickUnusedSentinel,
  sanitizePlainDetailsChunk,
  scanPlainSummary,
  stripCustomTags,
  stripLeadingHtmlQuote,
  stripProtocolTags,
  unwrapBlockquotedDetails,
} from '../src/core/plainDetailsSyntax.js'

describe('parsePlainDetailsBlocks', () => {
  it('公共缩进为零时保留后续缩进和换行，行内续接只裁剪首行，独立注释不决定缩进', () => {
    const text = '   起句\r\n顶格\r\n    缩进\t'
    expect(dedentCommonIndent(text)).toBe(text)
    expect(dedentCommonIndent(text, true)).toBe('起句\r\n顶格\r\n    缩进\t')
    expect(dedentCommonIndent(' \t\n顶格\n\t续行', true)).toBe('\n顶格\n\t续行')
    expect(dedentCommonIndent('<!--注释-->\n   首段\n   次段')).toBe('<!--注释-->\n首段\n次段')
  })

  it('三空格引用闭合行仍可去壳，普通 Markdown 正文保留硬换行并隐藏实体和 ST 注释', () => {
    const quoted = '<details><summary>标题</summary>\r\n   > 正文\r\n   > </details>'
    expect(unwrapBlockquotedDetails(quoted)).toBe('<details><summary>标题</summary>\r\n正文\r\n</details>')
    const fold = '<details><summary>标题</summary>\n甲  \n乙\n&lt;think&gt;隐藏&lt;/think&gt;{{// 注释 }}尾声</details>'
    expect(parsePlainDetailsBlocks(fold)).toEqual([{
      open: false, summary: '标题', children: [{ kind: 'markdown', text: '甲  \n乙\n尾声' }],
    }])
  })

  it('长正文两端只配对独占整行的多词标签，跳过缩进代码及同一行的多个标签', () => {
    const prose = '港口的灯光\r\n'.repeat(1000)
    const texts = [
      prose + '> <time status>\r\n> <Style Guide>\n    <time unchecked>\n<time aside><time aside>\n',
      prose + '</time aside>\r\n</time unchecked>\n</time status>\n</Style Guide>',
    ]
    expect(collectLowercaseMultiWordPairs(texts)).toEqual(new Set(['time status']))
    expect(collectRawTextMultiWordPairs(texts)).toEqual(new Set(['style guide']))
  })

  it('解析单个与连续多个纯文本/Markdown 折叠块', () => {
    const single = '<details><summary>____------妖精契约------____</summary>\n>契约者: 希尔薇\n</details>'
    expect(parsePlainDetailsBlocks(single)).toEqual([
      {
        open: false,
        summary: '____------妖精契约------____',
        children: [{ kind: 'markdown', text: '>契约者: 希尔薇' }],
      },
    ])
    expect(isPlainDetailsHtml(single)).toBe(true)

    const five = Array.from({ length: 5 }, (_, index) =>
      `<details><summary>条目 ${index + 1}</summary>\n\`\`\`json\n{"idx": ${index}}\n\`\`\`\n</details>`,
    ).join('\n')
    const parsed = parsePlainDetailsBlocks(five)
    expect(parsed).toHaveLength(5)
    expect(parsed?.[4]).toEqual({
      open: false,
      summary: '条目 5',
      children: [{ kind: 'markdown', text: '```json\n{"idx": 4}\n```' }],
    })
  })

  it('支持 open 布尔属性、省略 summary、空 summary 与实体一次解码', () => {
    expect(parsePlainDetailsBlocks('<details open><summary>A &amp; B &lt;1&gt; &#39;ok&#39; &amp;lt;</summary>\n内容\n</details>')).toEqual([
      {
        open: true,
        summary: "A & B <1> 'ok' &lt;",
        children: [{ kind: 'markdown', text: '内容' }],
      },
    ])
    expect(parsePlainDetailsBlocks('<details open="open">\n无标题内容\n</details>')).toEqual([
      {
        open: true,
        summary: null,
        children: [{ kind: 'markdown', text: '无标题内容' }],
      },
    ])
    expect(parsePlainDetailsBlocks('<details><summary>   </summary></details>')).toEqual([
      {
        open: false,
        summary: '',
        children: [],
      },
    ])
  })

  it('剥离 HTML 习惯的公共缩进，同时保留内部围栏代码与嵌套纯折叠块', () => {
    const indented = [
      '<details>',
      '    <summary>嵌套状态</summary>',
      '    第一行<br/>第二行',
      '    <status1>',
      '    ```json',
      '    {"hp": 10}',
      '    ```',
      '    </status1>',
      '    <details open>',
      '      <summary>子项</summary>',
      '      > 引用说明',
      '      <UpdateVariable>hidden</UpdateVariable>',
      '    </details>',
      '</details>',
    ].join('\n')

    expect(parsePlainDetailsBlocks(indented)).toEqual([
      {
        open: false,
        summary: '嵌套状态',
        children: [
          {
            kind: 'markdown',
            text: '第一行  \n第二行\n\n```json\n{"hp": 10}\n```',
          },
          {
            kind: 'details',
            block: {
              open: true,
              summary: '子项',
              children: [{ kind: 'markdown', text: '> 引用说明' }],
            },
          },
        ],
      },
    ])
  })

  it('代码块与行内代码内的 HTML 标签示例不影响原生折叠识别，自动链接照常保留', () => {
    const sample = [
      '<details><summary>用法示例</summary>',
      '参考 `<div class="x">` 与 <https://example.com>',
      '```html',
      '<div class="card"><script>alert(1)</script></div>',
      '```',
      '</details>',
    ].join('\n')
    expect(parsePlainDetailsBlocks(sample)).toEqual([
      {
        open: false,
        summary: '用法示例',
        children: [
          {
            kind: 'markdown',
            text: '参考 `<div class="x">` 与 <https://example.com>\n```html\n<div class="card"><script>alert(1)</script></div>\n```',
          },
        ],
      },
    ])
  })

  it('未闭合 <summary> 在首个空行处切分摘要与正文，并兼容 CRLF、缩进、兄弟块、嵌套块与实体解码', () => {
    const issue31 = [
      '<details>',
      '<summary>你可以从列表中选择一个家庭和地区，或者你可能希望出生在一个与列表中的任何角色都无关的随机家庭中。',
      '',
      '### 中央大陆，菲托亚领地，布耶纳村：',
      '1. 鲁迪乌斯·格雷拉特。……',
      '2. 希露菲叶特。……',
      '</details>',
    ].join('\n')
    expect(parsePlainDetailsBlocks(issue31)).toEqual([
      {
        open: false,
        summary: '你可以从列表中选择一个家庭和地区，或者你可能希望出生在一个与列表中的任何角色都无关的随机家庭中。',
        children: [
          {
            kind: 'markdown',
            text: '### 中央大陆，菲托亚领地，布耶纳村：\n1. 鲁迪乌斯·格雷拉特。……\n2. 希露菲叶特。……',
          },
        ],
      },
    ])
    expect(isPlainDetailsHtml(issue31)).toBe(true)

    const crlfIndented = [
      '<details open>',
      '    <summary>A &amp; B &lt;选择&gt;',
      '  \t  ',
      '    ### 区域',
      '    1. 第一项<br/>补充说明',
      '    参考 `<div class="x">` 与 <https://example.com>',
      '    <UpdateVariable>hidden</UpdateVariable>',
      '</details>',
    ].join('\r\n')
    expect(parsePlainDetailsBlocks(crlfIndented)).toEqual([
      {
        open: true,
        summary: 'A & B <选择>',
        children: [
          {
            kind: 'markdown',
            text: '### 区域\r\n1. 第一项  \n补充说明\r\n参考 `<div class="x">` 与 <https://example.com>',
          },
        ],
      },
    ])

    // 紧跟另一个闭合/未闭合 <details> 或内含嵌套 <details> 时，不能误把后续块的 </summary> 当作本块闭合
    const siblingAndNested = [
      '<details>',
      '<summary>外层未闭合标题',
      '',
      '导语说明',
      '<details>',
      '<summary>内层正常标题</summary>',
      '内层正文',
      '</details>',
      '</details>',
      '<details>',
      '<summary>第二个块',
      '',
      '第二段正文',
      '</details>',
    ].join('\n')
    expect(parsePlainDetailsBlocks(siblingAndNested)).toEqual([
      {
        open: false,
        summary: '外层未闭合标题',
        children: [
          { kind: 'markdown', text: '导语说明' },
          {
            kind: 'details',
            block: {
              open: false,
              summary: '内层正常标题',
              children: [{ kind: 'markdown', text: '内层正文' }],
            },
          },
        ],
      },
      {
        open: false,
        summary: '第二个块',
        children: [{ kind: 'markdown', text: '第二段正文' }],
      },
    ])

    // 正常闭合且含空行的 <summary> 维持原样，未闭合摘要内的反引号也不污染正文代码扫描
    expect(parsePlainDetailsBlocks('<details><summary>第一行\n\n第二行</summary>\n正文\n</details>')).toEqual([
      {
        open: false,
        summary: '第一行\n\n第二行',
        children: [{ kind: 'markdown', text: '正文' }],
      },
    ])
    expect(parsePlainDetailsBlocks('<details>\n<summary>\n换行标题\n\n正文内容\n</details>')).toEqual([
      {
        open: false,
        summary: '换行标题',
        children: [{ kind: 'markdown', text: '正文内容' }],
      },
    ])
    expect(parsePlainDetailsBlocks('<details>\n<summary>命令 `help\n\n参考 `<div class="demo">` 写法\n</details>')).toEqual([
      {
        open: false,
        summary: '命令 `help',
        children: [{ kind: 'markdown', text: '参考 `<div class="demo">` 写法' }],
      },
    ])
  })

  it('支持无属性 <hr>、GFM 表格内 <br>、摘要自动链接/行内代码/注释/常见实体、泛型与引用块包裹折叠', () => {
    const hrSample = '<details><summary>章节 &mdash; 启程 &hellip; &starf;</summary>\n第一章\n<hr/>\n第二章\n</details>'
    expect(parsePlainDetailsBlocks(hrSample)).toEqual([
      {
        open: false,
        summary: '章节 — 启程 … ★',
        children: [{ kind: 'markdown', text: '第一章\n\n---\n\n第二章' }],
      },
    ])

    const tableSample = [
      '<details><summary>技能一览</summary>',
      '| 技能 | 说明 |',
      '| --- | --- |',
      '| 火球术 | 火焰伤害<br/>附加灼烧 |',
      '',
      '备注第一行<br/>备注第二行',
      '</details>',
    ].join('\n')
    expect(parsePlainDetailsBlocks(tableSample)).toEqual([
      {
        open: false,
        summary: '技能一览',
        children: [{
          kind: 'markdown',
          text: '| 技能 | 说明 |\n| --- | --- |\n| 火球术 | 火焰伤害 附加灼烧 |\n\n备注第一行  \n备注第二行',
        }],
      },
    ])

    // 摘要中允许自动链接、配对行内代码与闭合注释（闭合和未闭合摘要均生效）。
    expect(parsePlainDetailsBlocks('<details><summary>文档 <https://example.com> `<div>` <!-- note --></summary>\n类型 Array<string>\n</details>')).toEqual([
      {
        open: false,
        summary: '文档 <https://example.com> `<div>`',
        children: [{ kind: 'markdown', text: '类型 Array<string>' }],
      },
    ])
    expect(parsePlainDetailsBlocks('<details>\n<summary>参考 `<code>` 与 <https://example.com>\n\n正文内容\n</details>')).toEqual([
      {
        open: false,
        summary: '参考 `<code>` 与 <https://example.com>',
        children: [{ kind: 'markdown', text: '正文内容' }],
      },
    ])

    // 引用块整块包裹 <details> 时剥离外层 > 前缀并保留内层引用。
    const blockquoted = [
      '<details>',
      '> <summary>背景设定</summary>',
      '>',
      '> ### 中央大陆',
      '> > 角色独白',
      '> </details>',
    ].join('\n')
    expect(parsePlainDetailsBlocks(blockquoted)).toEqual([
      {
        open: false,
        summary: '背景设定',
        children: [{ kind: 'markdown', text: '### 中央大陆\n> 角色独白' }],
      },
    ])
  })

  it('未闭合 <summary> 无空行紧跟 Markdown 块、嵌套折叠、<hr>/<br> 或伪标签时准确切分摘要与正文', () => {
    // 紧跟标题、有序/无序列表、引用块、分隔线、GFM 表格、缩进正文与引用包裹折叠
    expect(parsePlainDetailsBlocks([
      '<details>',
      '<summary>点击查看出生地列表',
      '### 中央大陆，菲托亚领地，布耶纳村：',
      '1. 鲁迪乌斯·格雷拉特',
      '</details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: '点击查看出生地列表',
      children: [{ kind: 'markdown', text: '### 中央大陆，菲托亚领地，布耶纳村：\n1. 鲁迪乌斯·格雷拉特' }],
    }])

    expect(parsePlainDetailsBlocks('<details>\n<summary>可选出生地\n1. 布耶纳村\n2. 罗亚\n</details>')).toEqual([{
      open: false,
      summary: '可选出生地',
      children: [{ kind: 'markdown', text: '1. 布耶纳村\n2. 罗亚' }],
    }])

    expect(parsePlainDetailsBlocks('<details>\n<summary>可选人物\n- 鲁迪乌斯\n- 希露菲\n</details>')).toEqual([{
      open: false,
      summary: '可选人物',
      children: [{ kind: 'markdown', text: '- 鲁迪乌斯\n- 希露菲' }],
    }])

    expect(parsePlainDetailsBlocks('<details>\n<summary>妖精契约\n>契约者: 希尔薇\n</details>')).toEqual([{
      open: false,
      summary: '妖精契约',
      children: [{ kind: 'markdown', text: '>契约者: 希尔薇' }],
    }])

    expect(parsePlainDetailsBlocks('<details>\n<summary>背景设定\n---\n这里是正文\n</details>')).toEqual([{
      open: false,
      summary: '背景设定',
      children: [{ kind: 'markdown', text: '---\n这里是正文' }],
    }])

    expect(parsePlainDetailsBlocks([
      '<details>',
      '    <summary>技能一览',
      '    | 技能 | 说明 |',
      '    | --- | --- |',
      '    | 火球术 | 火焰伤害<br/>附加灼烧 |',
      '</details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: '技能一览',
      children: [{ kind: 'markdown', text: '| 技能 | 说明 |\n| --- | --- |\n| 火球术 | 火焰伤害 附加灼烧 |' }],
    }])

    expect(parsePlainDetailsBlocks([
      '<details>',
      '<summary>状态栏',
      '```json',
      '{"hp": 100, "note": "</summary>"}',
      '```',
      '</details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: '状态栏',
      children: [{ kind: 'markdown', text: '```json\n{"hp": 100, "note": "</summary>"}\n```' }],
    }])

    expect(parsePlainDetailsBlocks([
      '<details>',
      '<summary>世界观设定',
      '<details>',
      '<summary>中央大陆',
      '### 菲托亚领地',
      '1. 布耶纳村',
      '</details>',
      '</details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: '世界观设定',
      children: [{
        kind: 'details',
        block: {
          open: false,
          summary: '中央大陆',
          children: [{ kind: 'markdown', text: '### 菲托亚领地\n1. 布耶纳村' }],
        },
      }],
    }])

    expect(parsePlainDetailsBlocks('<details>\n<summary>章节说明\n<hr/>\n正文内容\n</details>')).toEqual([{
      open: false,
      summary: '章节说明',
      children: [{ kind: 'markdown', text: '---\n\n正文内容' }],
    }])

    expect(parsePlainDetailsBlocks('<details>\n<summary>点击查看状态\n<br/>\nHP: 100\n</details>')).toEqual([{
      open: false,
      summary: '点击查看状态',
      children: [{ kind: 'markdown', text: 'HP: 100' }],
    }])

    expect(parsePlainDetailsBlocks('<details>\n<summary>点击查看状态<br/>\nHP: 100<br/>MP: 50\n</details>')).toEqual([{
      open: false,
      summary: '点击查看状态',
      children: [{ kind: 'markdown', text: 'HP: 100  \nMP: 50' }],
    }])

    expect(parsePlainDetailsBlocks('<details>\n<summary>点击查看状态<br><br>\nHP: 100\n</details>')).toEqual([{
      open: false,
      summary: '点击查看状态',
      children: [{ kind: 'markdown', text: 'HP: 100' }],
    }])

    expect(parsePlainDetailsBlocks([
      '<details>',
      '<summary>角色档案',
      '<status1>',
      '```json',
      '{"hp": 10}',
      '```',
      '</status1>',
      '</details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: '角色档案',
      children: [{ kind: 'markdown', text: '```json\n{"hp": 10}\n```' }],
    }])

    expect(parsePlainDetailsBlocks([
      '<details>',
      '<summary>回合记录',
      '<UpdateVariable>hidden</UpdateVariable>',
      '生命值 +10',
      '</details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: '回合记录',
      children: [{ kind: 'markdown', text: '生命值 +10' }],
    }])

    // 紧接未闭合摘要的首行装饰短横线标题不误切空摘要；前导空行在存在真实标题时不吞掉标题，无标题时回落空摘要。
    expect(parsePlainDetailsBlocks('<details>\n<summary>\n- 请选择出生地 -\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>')).toEqual([{
      open: false,
      summary: '- 请选择出生地 -',
      children: [{ kind: 'markdown', text: '### 中央大陆\n1. 鲁迪乌斯' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>\n\n点击查看出生地\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>')).toEqual([{
      open: false,
      summary: '点击查看出生地',
      children: [{ kind: 'markdown', text: '### 中央大陆\n1. 鲁迪乌斯' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>\n\n### 中央大陆\n\n1. 鲁迪乌斯\n</details>')).toEqual([{
      open: false,
      summary: '',
      children: [{ kind: 'markdown', text: '### 中央大陆\n\n1. 鲁迪乌斯' }],
    }])

    // 引用块包裹的未闭合 <summary> 同样生效。
    expect(parsePlainDetailsBlocks([
      '<details>',
      '> <summary>背景设定',
      '> ### 中央大陆',
      '> 1. 鲁迪乌斯',
      '> </details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: '背景设定',
      children: [{ kind: 'markdown', text: '### 中央大陆\n1. 鲁迪乌斯' }],
    }])
  })

  it('未闭合 <summary> 正文代码中的 </summary> 与 <!-- 不破坏切分；摘要允许安全泛型且无二次复杂度退化', () => {
    expect(parsePlainDetailsBlocks([
      '<details>',
      '<summary>HTML 提示',
      '',
      '记得用 `</summary>` 闭合标题',
      '</details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: 'HTML 提示',
      children: [{ kind: 'markdown', text: '记得用 `</summary>` 闭合标题' }],
    }])

    expect(parsePlainDetailsBlocks([
      '<details>',
      '<summary>HTML 示例',
      '',
      '```html',
      '第一段',
      '',
      '记得闭合 </summary>',
      '<!-- 注释示例 -->',
      '```',
      '</details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: 'HTML 示例',
      children: [{ kind: 'markdown', text: '```html\n第一段\n\n记得闭合 </summary>\n<!-- 注释示例 -->\n```' }],
    }])

    expect(parsePlainDetailsBlocks([
      '<details>',
      '<summary>波浪围栏示例',
      '',
      '~~~html',
      '记得闭合 </summary>',
      '<!-- 注释示例 -->',
      '~~~',
      '</details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: '波浪围栏示例',
      children: [{ kind: 'markdown', text: '~~~html\n记得闭合 </summary>\n<!-- 注释示例 -->\n~~~' }],
    }])

    // 围栏内未闭合的 `<!--` 会改变浏览器 HTML 注释边界，仍保持严格回退 null。
    expect(parsePlainDetailsBlocks([
      '<details>',
      '<summary>未闭合注释示例',
      '',
      '```html',
      '<!-- 未闭合注释',
      '```',
      '</details>',
    ].join('\n'))).toBeNull()

    // 摘要内孤立反引号不跨过无空行正文块起点配对正文行内代码。
    expect(parsePlainDetailsBlocks([
      '<details>',
      '<summary>命令 `help',
      '### 用法',
      '参考 `<div class="demo">` 写法',
      '</details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: '命令 `help',
      children: [{ kind: 'markdown', text: '### 用法\n参考 `<div class="demo">` 写法' }],
    }])

    // 正常闭合且多行带 Markdown 符号的摘要仍按原样闭合；摘要内支持行内泛型。
    expect(parsePlainDetailsBlocks('<details><summary>标题\n> 副标题</summary>\n正文\n</details>')).toEqual([{
      open: false,
      summary: '标题\n> 副标题',
      children: [{ kind: 'markdown', text: '正文' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>类型 Array<string> 说明</summary>\n正文\n</details>')).toEqual([{
      open: false,
      summary: '类型 Array<string> 说明',
      children: [{ kind: 'markdown', text: '正文' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>类型 Array<string> 说明\n\n### 字段\n1. name\n</details>')).toEqual([{
      open: false,
      summary: '类型 Array<string> 说明',
      children: [{ kind: 'markdown', text: '### 字段\n1. name' }],
    }])

    // 常见笔误：摘要行尾漏写斜杠写成 `<summary>` 后换行，按闭合边界处理。
    expect(parsePlainDetailsBlocks('<details>\n<summary>点击查看出生地<summary>\n正文说明\n</details>')).toEqual([{
      open: false,
      summary: '点击查看出生地',
      children: [{ kind: 'markdown', text: '正文说明' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>点击查看出生地<summary>\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>')).toEqual([{
      open: false,
      summary: '点击查看出生地',
      children: [{ kind: 'markdown', text: '### 中央大陆\n1. 鲁迪乌斯' }],
    }])

    // 大量未配对反引号在 O(n) 时间内快速完成，无二次扫描退化。
    const strayBackticks = `<details><summary>${'a`b '.repeat(3000)}\n正文\n</details>`
    const started = performance.now()
    expect(parsePlainDetailsBlocks(strayBackticks)).toBeNull()
    expect(performance.now() - started).toBeLessThan(200)
  })

  it.each([
    '<details class="card"><summary>标题</summary>内容</details>',
    '<details style="color:red"><summary>标题</summary>内容</details>',
    '<details onclick="alert(1)"><summary>标题</summary>内容</details>',
    '<details open="false"><summary>标题</summary>内容</details>',
    '<details><summary style="color:red">标题</summary>内容</details>',
    '<details><summary><b style="color:red">加粗标题</b></summary>内容</details>',
    '<details><summary>未闭合注释 <!-- 没关</summary>内容</details>',
    '<details><summary>标题</summary><hr style="border-color:red">内容</details>',
    '<details><summary>标题</summary><div class="content">内容</div></details>',
    '<details><summary>标题</summary><p>段落</p></details>',
    '<details><summary>标题</summary><style>.x{}</style>内容</details>',
    '<details><summary>标题</summary><script>alert(1)</script></details>',
    '<details><summary>标题</summary><br class="sep"/>内容</details>',
    '<details><summary>标题</summary>行内 <my-widget>内容</my-widget></details>',
    '<details><summary>标题</summary><!-- 未闭合注释</details>',
    '<details><summary>标题</summary>内容</details>\n<div>相邻卡片</div>',
    '前置文字\n<details><summary>标题</summary>内容</details>',
    '<details><summary>未闭合且无空行\n正文</details>',
    '<details><summary>未闭合且无空行\n正文</details>\n\n<details><summary>第二块</summary>正文</details>',
    '<details><summary><a href="https://a.test">带链接的未闭合摘要</a>\n\n正文</details>',
    '<details><summary>未闭合摘要\n\n<div class="card">复杂卡片</div></details>',
    '<details><summary>未闭合摘要\n\n<script>alert(1)</script></details>',
    '<details><summary>未闭合摘要\n\n<summary>重复摘要</summary>\n正文</details>',
    '<details><summary>标题<summary>\n副标题</summary>\n正文</details>',
    '<details><summary>标题<summary>另一标题</summary>\n正文</details>',
    '<details><summary><summary>\n正文</details>',
    '<details><summary>标题<summary class="x">\n正文</details>',
    '<details><summary>闭合摘要\n\n<UpdateVariable>hidden</UpdateVariable></summary>\n正文</details>',
    '<details><summary>闭合摘要\n\n第一行<br/>第二行</summary>\n正文</details>',
    '<details><summary>第一行<br/>\n第二行</summary>\n正文</details>',
    '<details><summary>第一行\n<br/>\n第二行</summary>\n正文</details>',
    '<details><summary>闭合摘要\n\n```html\n<div>x</div>\n```\n</summary>\n正文</details>',
    '<details><summary>闭合摘要\n\n记得用 `</summary>` 闭合</summary>\n正文</details>',
    '<details><summary>攻击标题\n\n```\n</details>\n<script>window.pwned=1</script>\n<details><summary>二</summary>\n```\n</details>',
    '<details><summary>攻击标题\n```\n</details>\n<script>window.pwned=1</script>\n<details><summary>二</summary>\n```\n</details>',
    '<details><summary>第一行\n<br/>第二行</summary>\n正文</details>',
    '<details><summary>标题\n<br class="x"/>1. 条目\n</details>',
    '<details><summary>标题\n<hr style="border:none"/>正文\n</details>',
  ])('含样式/脚本/属性/HTML 或混杂顶层内容时严格返回 null：%s', html => {
    expect(parsePlainDetailsBlocks(html)).toBeNull()
    expect(isPlainDetailsHtml(html)).toBe(false)
    expect(isPlainDetailsStructure(html)).toBe(false)
    expect(countPlainDetailsBlocks(html)).toBeNull()
  })

  it('未闭合 <summary> 后紧跟行首 <br>/<hr> 正文可切分，且 <br> 遇换行不叠成双换行', () => {
    expect(parsePlainDetailsBlocks('<details>\n<summary>可选出生地\n<br/>1. 鲁迪乌斯\n2. 希露菲\n</details>')).toEqual([{
      open: false,
      summary: '可选出生地',
      children: [{ kind: 'markdown', text: '1. 鲁迪乌斯\n2. 希露菲' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>章节说明\n<hr/>这里是正文\n</details>')).toEqual([{
      open: false,
      summary: '章节说明',
      children: [{ kind: 'markdown', text: '---\n\n这里是正文' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>价格 100&yen; &middot; 25&deg;C &harr; &infin;</summary>\nHP: 100<br/>\nMP: 50\n</details>')).toEqual([{
      open: false,
      summary: '价格 100¥ · 25°C ↔ ∞',
      children: [{ kind: 'markdown', text: 'HP: 100  \nMP: 50' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>契约</summary>\n> 第一行<br/>\n> 第二行\n</details>')).toEqual([{
      open: false,
      summary: '契约',
      children: [{ kind: 'markdown', text: '> 第一行  \n> 第二行' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>日记</summary>\n> 第一行<br><br>\n> 第二行\n</details>')).toEqual([{
      open: false,
      summary: '日记',
      children: [{ kind: 'markdown', text: '> 第一行\n>\n> 第二行' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>段落</summary>\n第一段\n<br/>\n第二段\n</details>')).toEqual([{
      open: false,
      summary: '段落',
      children: [{ kind: 'markdown', text: '第一段\n\n第二段' }],
    }])
  })

  it('isPlainDetailsStructure 与 parsePlainDetailsBlocks 对非独立伪标签及逆序独占伪标签保持严格同口径', () => {
    const samples: Array<[string, boolean]> = [
      ['<details><summary>标题</summary>\n效果：<custom tag> 说明\n</details>', false],
      ['<details><summary>标题\n\n正文 <custom tag> 测试\n</details>', false],
      ['<details><summary>标题</summary>\n第一行</status1>\n<status1>\n</details>', true],
      ['<details><summary>标题</summary>\n<foo>正文</foo>\n<foo>\n</details>', true],
      ['<details><summary>外层</summary>\n第一行</status1>\n<details><summary>内层</summary><status1>\n</details>\n</details>', false],
    ]
    for (const [sample, expected] of samples) {
      expect(isPlainDetailsStructure(sample)).toBe(expected)
      expect(parsePlainDetailsBlocks(sample) !== null).toBe(expected)
    }
  })
})

describe('formatPlainDetailsText', () => {
  it('按标题、正文、<br> 换行与嵌套折叠展开纯文本，空块跳过', () => {
    const html = [
      '<details><summary>____------妖精契约------____</summary>',
      '第一行<br/>第二行',
      '<details><summary>子项</summary>> 引用说明</details>',
      '</details>',
      '<details><summary>未闭合标题',
      '',
      '### 列表',
      '1. 条目</details>',
      '<details>无标题内容</details>',
      '<details><summary>   </summary></details>',
    ].join('\n')
    const blocks = parsePlainDetailsBlocks(html)
    expect(blocks).not.toBeNull()
    expect(formatPlainDetailsText(blocks!)).toBe([
      '____------妖精契约------____',
      '第一行\n第二行',
      '子项\n> 引用说明',
    ].join('\n') + '\n\n未闭合标题\n### 列表\n1. 条目\n\n无标题内容')
  })

  it('纯 <details> 内引用块里的 <br><br> 延续引用前缀，不让后半段脱离引用块', () => {
    const blocks = parsePlainDetailsBlocks('<details><summary>日记</summary>\n> 第一行<br><br>第二行\n</details>')
    expect(blocks).toEqual([
      {
        open: false,
        summary: '日记',
        children: [{ kind: 'markdown', text: '> 第一行\n>\n> 第二行' }],
      },
    ])
  })

  it('formatPlainDetailsText 剥离 CommonMark 硬换行尾随两空格并统一归一化 CRLF', () => {
    const blocks = parsePlainDetailsBlocks('<details><summary>状态</summary>\r\nHP: 100<br/>\r\nMP: 50\r\n</details>')
    expect(blocks).not.toBeNull()
    expect(formatPlainDetailsText(blocks!)).toBe('状态\nHP: 100\nMP: 50')
  })
})

describe('Lane A 安全隔离、#31/#28 边界修复与 O(n) 共享原语回归', () => {
  it('拦截 EMAIL_AUTOLINK_RE 斜杠/等号绕过、危险 URI 协议、HTML5 未引号属性绕过与 16 字节截断探测', () => {
    expect(isAutolinkToken('<img/src=x/onerror=foo@a.b>')).toBe(false)
    expect(isAutolinkToken('<script/x@a.b>')).toBe(false)
    expect(isAutolinkToken('</script/x@a.b>')).toBe(false)
    expect(isAutolinkToken('<javascript:void(0)>')).toBe(false)
    expect(isAutolinkToken('<vbscript:x>')).toBe(false)
    expect(isAutolinkToken('<data:text/plain,hi>')).toBe(false)
    expect(isAutolinkToken('<blob:https://example.com/1>')).toBe(false)
    expect(isAutolinkToken('<file:///etc/passwd>')).toBe(false)
    expect(isAutolinkToken('<ssh://host/path>')).toBe(false)
    expect(isAutolinkToken('<https://example.com>')).toBe(true)
    expect(isAutolinkToken('<mailto:a@b.com>')).toBe(true)
    expect(isAutolinkToken('<urn:isbn:0451450523>')).toBe(true)

    for (const unsafe of [
      '<details><summary>T</summary><img/src=x/onerror=foo@a.b></details>',
      '<details><summary>T</summary><script/x@a.b>void(0)</script/x@a.b></details>',
      '<details><summary><script/x@a.b>`<think>SECRET</think>`</script/x@a.b></summary>body</details>',
      '<details><summary><javascript:void(0)></summary>body</details>',
      '<details><summary>T</summary><file:///etc/passwd></details>',
      '<details><summary>T</summary><img src=x" onerror=foo></details>',
      '<details><summary>T</summary><img src=a<1 onerror=foo></details>',
      '<details><summary>T</summary><script x=a">void(0)</script x=a\'></details>',
      '<details><summary>T</summary><div class=card" style=color:red>HTML</div x=a\'></details>',
      '<details><summary>T</summary>\n```\n</details x=a">\n<script>void(0)</script>\n```\n</details>',
      '<details><summary>Click `here</summary       >\n<script>void(0)</script>\n`</summary>\nsafe\n</details>',
      '<details><summary>Click `here</details       >\n<div class="card"><script>void(0)</script></div>\nx `</summary>\nsafe\n</details>',
      '<details>\n<summary>Title\n\n`</details       >\n<script>void(0)</script>`</summary>\nsafe\n</details>',
      '<details><summary>闭合\n\n测试 `</summary       >` 闭合</summary>\n正文\n</details>',
      '<details><summary>示例 `<!-- 未闭合`</summary>\n正文\n</details>',
      '<details><summary>T</summary>\n<noembed>\nhello\n</noembed>\n</details>',
      '<details><summary>S</summary>\n<status1>姓名: 格伦\n</details>',
      '<details><summary>链接</summary>\n<https://example.com/a`b> 文本 </status1> `end\n</details>',
      '<details><summary>S</summary><!--> <script>alert(1)</script> --></details>',
      '<details><summary>S</summary><!-- a --!> b --></details>',
      // #82 P0：禁止多词伪标签放行 script/iframe/svg/div/img/summary 等危险或结构 HTML 元素（开闭同口径）
      '<details><summary>T</summary>\n<script Status>\n`<think>SECRET</think>`\n</script Status>\n</details>',
      '<details><summary>T</summary>\n<script Status>\nvoid(0)\n</script Status>\n</details>',
      '<details><summary>T</summary>\n<SCRIPT FOO>\nalert(1)\n</details>',
      '<details><summary>T</summary>\n</script foo>\n</details>',
      '<details><summary>T</summary>\n</summary foo>\n</details>',
      '<details><summary>T</summary>\n<iframe Card>\nhello\n</iframe Card>\n</details>',
      '<details><summary>T</summary>\n<svg View>\nhello\n</svg View>\n</details>',
      '<details><summary>T</summary>\n<div Card>\nhello\n</div Card>\n</details>',
      '<details><summary>T</summary>\n<img Alt1>\n</details>',
      // #97 P0：禁止 HTML5 raw-text (style)、RCDATA (title)、<img> 别名 (image)、结构子元素 (summary) 与全小写属性样式通过多词伪标签白名单
      '<details><summary>T</summary>\n<Style Guide>\n`<think>SECRET</think>`\n</Style Guide>\n</details>',
      '<details><summary>T</summary>\n<Title Info>\n`<think>SECRET</think>`\n</Title Info>\n</details>',
      '<details><summary>T</summary>\n<Image Card>\nhello\n</Image Card>\n</details>',
      '<details><summary>T</summary>\n<Summary Info>\nhello\n</Summary Info>\n</details>',
      '<details><summary>T</summary>\n<Time datetime>\nhello\n</Time datetime>\n</details>',
      // #94 #3：多行行内代码跨 `<details>` 绝不跌落伪造嵌套折叠
      '<details><summary>写法</summary>\n示例 `\n<details>\n` 和 `</details>`\n</details>',
      // #114 P0：正文内非白名单协议 CommonMark URI 自动链接一律拒绝（即使含 `(`, `=`, `?`, `\`, `` ` ``）
      '<details><summary>T</summary>\n<javascript:void(0)>\n</details>',
      '<details><summary>T</summary>\n<vbscript:msgbox(1)>\n</details>',
      '<details><summary>T</summary>\n<ms-msdt:id=PCWDiagnostic>\n</details>',
      '<details><summary>T</summary>\n<dsh-app:exec?cmd=1>\n</details>',
      '<details><summary>T</summary>\n<custom-scheme:open(1)>\n</details>',
      '<details><summary>T</summary>\n<file:C:\\Users\\a(1)>\n</details>',
      '<details><summary>T</summary>\n<javascript:alert`1`>\n</details>',
    ]) {
      expect(isPlainDetailsStructure(unsafe), unsafe).toBe(false)
      expect(countPlainDetailsBlocks(unsafe), unsafe).toBeNull()
      expect(parsePlainDetailsBlocks(unsafe), unsafe).toBeNull()
    }

    for (const tag of ['noembed', 'listing', 'isindex', 'animate', 'set', 'discard', 'desc', 'metadata', 'marker', 'switch', 'annotation', 'ms', 'selectedcontent', 'feBlend', 'annotation-xml']) {
      expect(isKnownHtmlElementName(tag), tag).toBe(true)
    }
  })

  it('#31 摘要边界：孤立反引号不跨嵌套/围栏/HTML 窃取 </summary>，保留装饰波浪线、多行泛型、空摘要块与实体大小写', () => {
    // 外层未闭合摘要 + 孤立反引号 + 嵌套 <details> 内含反引号标题：绝不窃取内层 </summary>
    const nestedWithBacktick = [
      '<details>',
      '<summary>外层标题',
      '',
      '提示：反引号 ` 示例',
      '',
      '<details>',
      '<summary>内层标题 `code`</summary>',
      '内层正文',
      '</details>',
      '</details>',
    ].join('\n')
    expect(parsePlainDetailsBlocks(nestedWithBacktick)).toEqual([{
      open: false,
      summary: '外层标题',
      children: [
        { kind: 'markdown', text: '提示：反引号 ` 示例' },
        {
          kind: 'details',
          block: {
            open: false,
            summary: '内层标题 `code`',
            children: [{ kind: 'markdown', text: '内层正文' }],
          },
        },
      ],
    }])
    // 未以空行隔开时 scanPlainSummary 仍在外层空行切分（不窃取内层 </summary>），正文因反引号跨 <details> 保守回退 null
    const unseparatedNestedWithBacktick = [
      '<details>',
      '<summary>外层标题',
      '',
      '提示：反引号 ` 示例',
      '<details>',
      '<summary>内层标题 `code`</summary>',
      '内层正文',
      '</details>',
      '</details>',
    ].join('\n')
    expect(scanPlainSummary(unseparatedNestedWithBacktick, unseparatedNestedWithBacktick.indexOf('<summary>') + '<summary>'.length)?.summary).toBe('外层标题')
    expect(parsePlainDetailsBlocks(unseparatedNestedWithBacktick)).toBeNull()

    // 孤立反引号 + 围栏代码块内含 </summary>（反引号与波浪围栏）
    const fencedAfterStray = [
      '<details>',
      '<summary>标题',
      '',
      '注意：单反引号 ` 会触发问题',
      '```html',
      '示例 `code`',
      '</summary>',
      '```',
      '</details>',
    ].join('\n')
    expect(parsePlainDetailsBlocks(fencedAfterStray)).toEqual([{
      open: false,
      summary: '标题',
      children: [{ kind: 'markdown', text: '注意：单反引号 ` 会触发问题\n```html\n示例 `code`\n</summary>\n```' }],
    }])

    // 行内孤立反引号 + 嵌套 <details> 或行首 HTML/script 严格回退 null
    expect(parsePlainDetailsBlocks('<details><summary>外层 `foo <details><summary>内层 `bar`</summary>正文</details></details>')).toBeNull()
    expect(parsePlainDetailsBlocks('<details><summary>第一段 `a\n<div class="card">卡片 `b`</summary>\n正文\n</details>')).toBeNull()
    expect(parsePlainDetailsBlocks('<details><summary>第一段 `a\n<script>alert(1)</script> `b`</summary>\n正文\n</details>')).toBeNull()

    // 合法闭合与未闭合摘要中的未配对装饰波浪线不被误判为代码围栏
    expect(parsePlainDetailsBlocks('<details><summary>\n~~~ 妖精契约 ~~~\n</summary>\n正文\n</details>')).toEqual([{
      open: false,
      summary: '~~~ 妖精契约 ~~~',
      children: [{ kind: 'markdown', text: '正文' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>标题\n~~~code~~~\n</summary>\n正文\n</details>')).toEqual([{
      open: false,
      summary: '标题\n~~~code~~~',
      children: [{ kind: 'markdown', text: '正文' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>\n~~~ 妖精契约 ~~~\n\n### 正文\n</details>')).toEqual([{
      open: false,
      summary: '~~~ 妖精契约 ~~~',
      children: [{ kind: 'markdown', text: '### 正文' }],
    }])

    // 空摘要紧跟标题或有序列表直接切分正文，且不破坏单行装饰短横线标题
    expect(parsePlainDetailsBlocks('<details>\n<summary>\n### 中央大陆\n1. 鲁迪乌斯\n</details>')).toEqual([{
      open: false,
      summary: '',
      children: [{ kind: 'markdown', text: '### 中央大陆\n1. 鲁迪乌斯' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>   \n1. 第一项\n2. 第二项\n</details>')).toEqual([{
      open: false,
      summary: '',
      children: [{ kind: 'markdown', text: '1. 第一项\n2. 第二项' }],
    }])

    // leadingEmptySplit 与行内 `</summary>`、多行闭合摘要中的 Array<string>、ST 注释宏、CR 换行与自闭合伪标签
    expect(parsePlainDetailsBlocks('<details>\n<summary>\n\n记得用 `</summary>` 闭合标题\n</details>')).toEqual([{
      open: false,
      summary: '',
      children: [{ kind: 'markdown', text: '记得用 `</summary>` 闭合标题' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>API 文档\n\n返回类型 Array<string> 说明</summary>\n正文内容\n</details>')).toEqual([{
      open: false,
      summary: 'API 文档\n\n返回类型 Array<string> 说明',
      children: [{ kind: 'markdown', text: '正文内容' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>{{// 备注 }}选择地区 `{{// keep }}`\n\n### 中央大陆\n</details>')).toEqual([{
      open: false,
      summary: '选择地区 `{{// keep }}`',
      children: [{ kind: 'markdown', text: '### 中央大陆' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\r<summary>标题\r\r### 正文\r</details>')).toEqual([{
      open: false,
      summary: '标题',
      children: [{ kind: 'markdown', text: '### 正文' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary><br/>\n正文\n</details>')).toEqual([{
      open: false,
      summary: '',
      children: [{ kind: 'markdown', text: '正文' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>角色档案\n<status1/>\n正文\n</details>')).toEqual([{
      open: false,
      summary: '角色档案',
      children: [{ kind: 'markdown', text: '正文' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>参考编号\n<urn:isbn:0451450523>\n</details>')).toBeNull()

    // 大小写敏感实体精确解码
    expect(decodeSummaryEntities('A &rArr; B &hArr; C &rarr; D &AMP; E')).toBe('A ⇒ B ⇔ C → D & E')
  })

  it('正文代码边界、缩进剥离、<br>/<hr> 引用表格守卫、同层伪标签共享、引用块去壳与零漂移校验', () => {
    // P0-1：行内 `<details>` + `</details>` 严禁伪造嵌套折叠；闭合围栏内未配对 <details>/</details> 完整保留
    expect(parsePlainDetailsBlocks('<details><summary>说明</summary>\n用 `<details>` 开头，用 `</details>` 结尾。\n</details>')).toBeNull()
    expect(parsePlainDetailsBlocks([
      '<details><summary>步骤</summary>',
      '第一步：',
      '```html',
      '<details>',
      '```',
      '第二步：',
      '```html',
      '</details>',
      '```',
      '</details>',
    ].join('\n'))).toEqual([{
      open: false,
      summary: '步骤',
      children: [{ kind: 'markdown', text: '第一步：\n```html\n<details>\n```\n第二步：\n```html\n</details>\n```' }],
    }])

    // 行内续接首行（含 </summary> 后 4 空格）与 0–3 列伪标签/注释/单行机读块不破坏公共缩进剥离；真缩进代码块首行缩进保留
    expect(parsePlainDetailsBlocks('<details>\n    <summary>状态</summary>简介\n\n    ### 属性\n    1. 力量：10\n</details>')).toEqual([{
      open: false,
      summary: '状态',
      children: [{ kind: 'markdown', text: '简介\n\n### 属性\n1. 力量：10' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n    <summary>状态</summary>    简介\n\n    ### 属性\n    1. 力量：10\n</details>')).toEqual([{
      open: false,
      summary: '状态',
      children: [{ kind: 'markdown', text: '简介\n\n### 属性\n1. 力量：10' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>状态</summary>    简介\n\n### 属性\n</details>')).toEqual([{
      open: false,
      summary: '状态',
      children: [{ kind: 'markdown', text: '简介\n\n### 属性' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n    <summary>状态</summary>\n<UpdateVariable>hidden</UpdateVariable>\n    ### 属性\n    1. 力量：10\n</details>')).toEqual([{
      open: false,
      summary: '状态',
      children: [{ kind: 'markdown', text: '### 属性\n1. 力量：10' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n  <summary>状态</summary>\n  <status1>\n      ### 属性\n      1. 力量：10\n  </status1>\n</details>')).toEqual([{
      open: false,
      summary: '状态',
      children: [{ kind: 'markdown', text: '### 属性\n1. 力量：10' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n    <summary>S</summary>\n<Adventurer Profile>\n    ```json\n    {"hp": 10}\n    ```\n</Adventurer Profile>\n</details>')).toEqual([{
      open: false,
      summary: 'S',
      children: [{ kind: 'markdown', text: '```json\n{"hp": 10}\n```' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n    <summary>Demo</summary>\n    ```html\n    <!-- comment -->\n    <details>unclosed\n    ```\n</details>')).toEqual([{
      open: false,
      summary: 'Demo',
      children: [{ kind: 'markdown', text: '```html\n<!-- comment -->\n<details>unclosed\n```' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n    <summary>示例</summary>\n    ~~~html\n    <details />\n    ~~~\n</details>')).toEqual([{
      open: false,
      summary: '示例',
      children: [{ kind: 'markdown', text: '~~~html\n<details />\n~~~' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n<summary>配置示例\n\n    key: value\n    flag: true\n\n说明文字\n</details>')).toEqual([{
      open: false,
      summary: '配置示例',
      children: [{ kind: 'markdown', text: '    key: value\n    flag: true\n\n说明文字' }],
    }])

    // 引用块内 <br> 硬换行（含制表符前导）、<br><br> 深度对比与脱离引用、<hr> 发射 `***` 防 Setext H2 与文末无空 `>`、表格内 <hr> 回退 iframe
    expect(parsePlainDetailsBlocks('<details><summary>T</summary>\n>契约者: 希尔薇<br>- 附注\n</details>')).toEqual([{
      open: false,
      summary: 'T',
      children: [{ kind: 'markdown', text: '>契约者: 希尔薇  \n>- 附注' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>状态</summary>\nHP: 100\t<br/>\nMP: 50\n</details>')).toEqual([{
      open: false,
      summary: '状态',
      children: [{ kind: 'markdown', text: 'HP: 100  \nMP: 50' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>状态</summary>\nHP: 100\t<br/>MP: 50\n</details>')).toEqual([{
      open: false,
      summary: '状态',
      children: [{ kind: 'markdown', text: 'HP: 100  \nMP: 50' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>T</summary>\n> > 第一行<br><br>\n>> 第二行\n</details>')).toEqual([{
      open: false,
      summary: 'T',
      children: [{ kind: 'markdown', text: '> > 第一行\n> >\n>> 第二行' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>日记</summary>\n> 第一行<br><br>\n普通正文\n</details>')).toEqual([{
      open: false,
      summary: '日记',
      children: [{ kind: 'markdown', text: '> 第一行\n\n普通正文' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>T</summary>\n> 第一段\n> <hr>\n> 第二段\n</details>')).toEqual([{
      open: false,
      summary: 'T',
      children: [{ kind: 'markdown', text: '> 第一段\n> ***\n>\n> 第二段' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>日记</summary>\n> 第一段\n> <hr/>\n</details>')).toEqual([{
      open: false,
      summary: '日记',
      children: [{ kind: 'markdown', text: '> 第一段\n> ***' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>日记</summary>\n> 第一段\n> <hr/>\n普通正文\n</details>')).toEqual([{
      open: false,
      summary: '日记',
      children: [{ kind: 'markdown', text: '> 第一段\n> ***\n\n普通正文' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>T</summary>\n| A | B |\n| - | - |\n| 1 | x<hr/>y |\n</details>')).toBeNull()

    // 同层兄弟分片共享自定义伪标签名（不跨嵌套层），以及直接机读块/实体机读块零漂移
    const wrappedNested = '<details><summary>S</summary>\n<Adventurer Profile>\n前文\n<details><summary>Inner</summary>x</details>\n后文</Adventurer Profile>\n</details>'
    expect(parsePlainDetailsBlocks(wrappedNested)).toEqual([{
      open: false,
      summary: 'S',
      children: [
        { kind: 'markdown', text: '前文' },
        { kind: 'details', block: { open: false, summary: 'Inner', children: [{ kind: 'markdown', text: 'x' }] } },
        { kind: 'markdown', text: '后文' },
      ],
    }])
    expect(countPlainDetailsBlocks(wrappedNested)).toBe(2)

    const parityCases: Array<[string, boolean]> = [
      ['<details><summary>T</summary>\n{{// note }}<Adventurer Profile>\n正文\n</Adventurer Profile>\n</details>', true],
      ['<details><summary>T</summary>\n&lt;think&gt;<foo>x</foo>&lt;/think&gt;\n可见正文\n</details>', true],
      ['<details><summary>T</summary>\n<think note=a"b>SECRET</think>\nvisible </unknown>\n</details>', false],
      ['<details><summary>T</summary>\n<sty<UpdateVariable>x</UpdateVariable>le>\n</bad>\n</details>', false],
      ['<details><summary>T</summary>\n<UpdateVariable>{"html":"<b>hi</b>"}</UpdateVariable>\n可见正文\n</details>', true],
      ['<details><summary>T</summary>\n<Time Status>\n```json\n{"day":1}\n```\n</Time Status>\n</details>', true],
    ]
    for (const [sample, expected] of parityCases) {
      expect(isPlainDetailsStructure(sample), sample).toBe(expected)
      expect(countPlainDetailsBlocks(sample) !== null, sample).toBe(expected)
      expect(parsePlainDetailsBlocks(sample) !== null, sample).toBe(expected)
    }

    // 引用块去壳：绝不误剥 #28 风格正文内引用行，支持同层行末闭合、尾随注释、嵌套引用折叠（含额外空格与多层 `>` 空行/注释）
    expect(parsePlainDetailsBlocks('<details><summary>契约</summary>\n>契约者: 希尔薇</details>')).toEqual([{
      open: false,
      summary: '契约',
      children: [{ kind: 'markdown', text: '>契约者: 希尔薇' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n> <summary>背景设定</summary>\n> 正文内容</details>')).toEqual([{
      open: false,
      summary: '背景设定',
      children: [{ kind: 'markdown', text: '正文内容' }],
    }])
    expect(parsePlainDetailsBlocks('<details>\n> <summary>背景设定</summary>\n> 正文内容\n> </details>\n> <!-- note -->')).toEqual([{
      open: false,
      summary: '背景设定',
      children: [{ kind: 'markdown', text: '正文内容' }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>外层</summary>\n> <details>\n> <summary>内层</summary>\n> 内容\n> </details>\n</details>')).toEqual([{
      open: false,
      summary: '外层',
      children: [{ kind: 'details', block: { open: false, summary: '内层', children: [{ kind: 'markdown', text: '内容' }] } }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>外层</summary>\n>  <details>\n>  <summary>内层</summary>\n>  内容\n>  </details>\n</details>')).toEqual([{
      open: false,
      summary: '外层',
      children: [{ kind: 'details', block: { open: false, summary: '内层', children: [{ kind: 'markdown', text: '内容' }] } }],
    }])
    expect(parsePlainDetailsBlocks('<details><summary>外层</summary>\n> <details>\n>\n> <!-- note -->\n> <summary>命令 `help 说明</summary>\n> 请参考 `<div class="demo">` 的写法\n> </details>\n</details>')).toEqual([{
      open: false,
      summary: '外层',
      children: [{ kind: 'details', block: { open: false, summary: '命令 `help 说明', children: [{ kind: 'markdown', text: '请参考 `<div class="demo">` 的写法' }] } }],
    }])
    const quotedWithBacktick = '> <details>\n> <summary>命令 `help 说明</summary>\n> 参考 `a` 与 `b`\n> </details>'
    const startIdx = quotedWithBacktick.indexOf('<details>')
    expect(findPlainDetailsCloseEnd(quotedWithBacktick, startIdx, markdownCodeScanner(quotedWithBacktick))).toBe(quotedWithBacktick.length)
    const quotedWithBlankBeforeSummary = '> <details>\n>\n> <!-- note -->\n> <summary>命令 `help 说明</summary>\n> 参考 `a` 与 `<details>x</details>`\n> </details>'
    expect(findPlainDetailsCloseEnd(quotedWithBlankBeforeSummary, quotedWithBlankBeforeSummary.indexOf('<details>'), markdownCodeScanner(quotedWithBlankBeforeSummary))).toBe(quotedWithBlankBeforeSummary.length)
  })

  it('#28 多词伪标签、协议标签精确化与 9 个锁定共享导出契约', () => {
    // isMultiWordPseudoTagToken 与多词完整键隔离（Ruling B Tier 1）
    for (const pseudo of [
      '<Time Status>', '</Time Status>', '<Body Status>', '<Main Quest>', '<Section 1>',
      '<Map Info>', '<Data Sheet>', '<Adventurer Profile>', '<Adventurer\u3000Profile>',
      '<Details Panel>', '<Form Data>', '<Div Card>', '<Svg View>', '<P Status>',
      '<DIV CARD>', '<BODY STATUS>', '<MAIN QUEST>',
    ]) {
      expect(isMultiWordPseudoTagToken(pseudo), pseudo).toBe(true)
    }
    for (const html of [
      '<details open>', '<DETAILS OPEN>', '<div hidden>', '<div card>', '<video autoplay muted>',
      '<a href="x">', '<HP/MP>', '<You found a sword!>', '<x = 1>',
      '<script Status>', '</script Status>', '<SCRIPT FOO>', '</script foo>', '</summary foo>',
      '<Style Guide>', '</Style Guide>', '<Style media>', '<style Guide>', '<Title Info>',
      '<Textarea Note>', '<Template Info>', '<Image alt>', '<Image Card>', '<Summary Info>',
      '<Time datetime>', '<iframe Card>', '<div Card>', '<svg View>', '<img Alt1>',
    ]) {
      expect(isMultiWordPseudoTagToken(html), html).toBe(false)
    }
    for (const preservedHtml of [
      '<Style media>\nbody{color:red}\n</Style media>',
      '<style guide>\nbody{color:red}\n</style guide>',
      '<Title Info>\nhello\n</Title Info>',
      '<Image alt>\nhello\n</Image alt>',
    ]) {
      expect(stripCustomTags(preservedHtml), preservedHtml).toBe(preservedHtml)
    }
    expect(stripCustomTags('<Time Status>\n```json\n{"day":1}\n```\n</Time Status>')).toBe('\n```json\n{"day":1}\n```\n')
    expect(stripCustomTags('<time status>\n```json\n{"day":1}\n```\n</time status>')).toBe('\n```json\n{"day":1}\n```\n')
    expect(stripCustomTags('<status1 active title="HP > 50%">\n```json\n{"a":1}\n```\n</status1>')).toBe('\n```json\n{"a":1}\n```\n')
    expect(stripCustomTags('<status1 url=https://a.com/b>\n```json\n{"a":1}\n```\n</status1>')).toBe('\n```json\n{"a":1}\n```\n')
    expect(stripCustomTags('<Adventurer Profile>\n```json\n{"hp":10}\n```\n</Adventurer Profile>\n泛型 Array<Adventurer> 和 <Adventurer Name>'))
      .toBe('\n```json\n{"hp":10}\n```\n\n泛型 Array<Adventurer> 和 <Adventurer Name>')
    expect(stripCustomTags('<status1>\n```json\n{"hp":10}\n```\n</status1>\n类型 Result<status1>'))
      .toBe('\n```json\n{"hp":10}\n```\n\n类型 Result<status1>')
    expect(stripCustomTags('- <status1>\n  ```json\n  {"a":1}\n  ```')).toBe('-\n  ```json\n  {"a":1}\n  ```')
    expect(stripCustomTags('-    <status1>\n  ```json\n  {"a":1}\n  ```')).toBe('-\n  ```json\n  {"a":1}\n  ```')
    // 列表标记后 5+ 空格属于 CommonMark 列表内缩进代码块，绝不剥离
    expect(stripCustomTags('-     <status1>')).toBe('-     <status1>')
    expect(stripCustomTags('1.     <status1>')).toBe('1.     <status1>')
    expect(stripCustomTags('<status1><br>\n```json\n{"a":1}\n```')).toBe('<br>\n```json\n{"a":1}\n```')
    expect(stripCustomTags('<status:1>\n```json\n{"a":1}\n```\n</status:1>')).toBe('\n```json\n{"a":1}\n```\n')
    expect(stripCustomTags('前文\n<status1>    四空格\n</status1>')).toBe('前文\n四空格\n')
    expect(stripCustomTags('示例：\n\n    <status-1 data-demo="1">\n\n<status-1>\n```json\n{"a":1}\n```\n</status-1>'))
      .toBe('示例：\n\n    <status-1 data-demo="1">\n\n\n```json\n{"a":1}\n```\n')
    for (const preserved of [
      '<HP/MP>\n100/50', '<Yes/No>', '<You found a shiny sword!>', '<Chapter 1: The Beginning>',
      '<x = 1>', '</status1/>', '<my-widget data-x="1">\n正文\n</my-widget>', '<my-widget active>\n正文\n</my-widget>',
    ]) {
      expect(stripCustomTags(preserved), preserved).toBe(preserved)
    }

    // stripProtocolTags 逐行、不跨段、跳过缩进代码/普通 HTML 属性值/自定义元素/泛型/散文，支持布尔+键值复合属性并收敛暴露缩进
    expect(stripProtocolTags('如果伤害 <HP 则存活。\n\n第二段重要剧情！\n\n> 她轻声说道。'))
      .toBe('如果伤害 <HP 则存活。\n\n第二段重要剧情！\n\n> 她轻声说道。')
    expect(stripProtocolTags('if (a <HP and b > 0)')).toBe('if (a <HP and b > 0)')
    expect(stripProtocolTags('状态 <HP/MP> 提示 <AI: 你好> <MY-widget>ok</MY-widget> Array<UserData> List<NPC>'))
      .toBe('状态 <HP/MP> 提示 <AI: 你好> <MY-widget>ok</MY-widget> Array<UserData> List<NPC>')
    expect(stripProtocolTags('示例：\n\n    <world_status>ok</world_status>\n    <CharStatus>1</CharStatus>'))
      .toBe('示例：\n\n    <world_status>ok</world_status>\n    <CharStatus>1</CharStatus>')
    expect(stripProtocolTags('<span title="<CharStatus>">ok</span>')).toBe('<span title="<CharStatus>">ok</span>')
    expect(stripProtocolTags('<div data-note="<world_status>ok</world_status>">visible</div>'))
      .toBe('<div data-note="<world_status>ok</world_status>">visible</div>')
    expect(stripProtocolTags('前文\n<CharStatus>    四空格\n</CharStatus>')).toBe('前文\n四空格\n')
    expect(stripProtocolTags('<CharStatus active title="HP > 50%">ok</CharStatus>')).toBe('ok')
    expect(stripProtocolTags('<CharStatus title="HP > 50%">状态</CharStatus>')).toBe('状态')

    // cssTargetsPlainDetails
    expect(cssTargetsPlainDetails('.card-body { color: #fff; } .summary-box { margin: 0; } .item-details { padding: 0; } .card { color: var(--body-text); } .badge::before { content: "★"; } /* details {} */ [class*="x"] { color: red; }', false)).toBe(false)
    expect(cssTargetsPlainDetails('details { border: 1px solid gold; }', false)).toBe(true)
    expect(cssTargetsPlainDetails('@media (prefers-color-scheme: dark) { summary { color: #fff; } }', false)).toBe(true)
    expect(cssTargetsPlainDetails('::details-content { padding: 8px; }', false)).toBe(true)
    expect(cssTargetsPlainDetails('<link rel="stylesheet" href="https://example.com/a.css"><style>.x{}</style>', true)).toBe(true)
    expect(cssTargetsPlainDetails('<!-- details --><style>.mes_text { font-family: serif; }</style>', true)).toBe(false)

    // findHtmlCommentEnd / findHtmlTagEnd / isHtml5SelfClosingTag / stripLeadingHtmlQuote / pickUnusedSentinel / sanitizePlainDetailsChunk
    expect(findHtmlCommentEnd('<!-- ok -->', 0)).toBe(11)
    expect(findHtmlCommentEnd('<!--> bad -->', 0)).toBe(-1)
    expect(findHtmlCommentEnd('<!-- bad --!>', 0)).toBe(-1)
    expect(findHtmlTagEnd('<div id="a>b">', 0)).toBe(14)
    expect(findHtmlTagEnd('<img src=x" onerror=foo>', 0)).toBe(24)
    expect(isHtml5SelfClosingTag('<a href=https://x/>', 2, 19)).toBe(false)
    expect(isHtml5SelfClosingTag('<details open/>', 8, 15)).toBe(true)
    expect(stripLeadingHtmlQuote('前文\n> \n> > ')).toBe('前文')
    expect(stripLeadingHtmlQuote('> ')).toBe('')
    const sentinel = pickUnusedSentinel('\uE000\uE001normal')
    expect(sentinel.length).toBe(1)
    expect('\uE000\uE001normal'.includes(sentinel)).toBe(false)
    expect(sanitizePlainDetailsChunk('`secret` \uE000tavern<think></think>Pd0\uE001')).toBe('`secret` \uE000tavernPd0\uE001')
  })

  it('全部正则与扫描路径在对抗性输入下保持严格 O(n) 耗时', () => {
    const t0 = performance.now()
    expect(parsePlainDetailsBlocks(`<details><summary>T\n<a${' '.repeat(2500)}x\n</details>`)).toBeNull()
    expect(stripProtocolTags(`<${'A'.repeat(4000)}${' '.repeat(4000)}`)).toHaveLength(8001)
    const oscillatingQuotes = `${'<span a="x"b="'.repeat(8000)}"<>`
    expect(stripProtocolTags(oscillatingQuotes)).toBe(oscillatingQuotes)
    expect(stripCustomTags(`<status1>\n${oscillatingQuotes}\n</status1>`)).toBe(`\n${oscillatingQuotes}\n`)
    expect(stripLeadingHtmlQuote(`${'\n>'.repeat(4000)}x`)).toContain('x')
    const manyDetails = '<details><summary>`a`</summary>b</details>'.repeat(1600)
    const manyCode = markdownCodeScanner(manyDetails)
    let cursor = 0
    while (cursor < manyDetails.length) {
      const end = findPlainDetailsCloseEnd(manyDetails, cursor, manyCode)
      expect(end).not.toBeNull()
      cursor = end!
    }
    expect(parsePlainDetailsBlocks(`<details><summary>S</summary>${'a<br><br>'.repeat(8000)}</details>`)).not.toBeNull()
    expect(extractStandaloneCustomTagLine(`<a${' '.repeat(8000)}x`)).toBeNull()
    expect(sanitizePlainDetailsChunk(`a\n${' '.repeat(8000)}x`)).toContain('x')
    expect(parsePlainDetailsBlocks(`<details><summary>${'{{// a}}'.repeat(4000)}${'\n'.repeat(4000)}</details>`)).not.toBeNull()
    expect(parsePlainDetailsBlocks(`<details><summary><!-- c -->${' '.repeat(20000)}${'\n'.repeat(2000)}</details>`)).not.toBeNull()
    const distinctWidths = Array.from({ length: 300 }, (_, i) => '`'.repeat(i + 1) + 'a').join(' ') + '\n' + 'a|b\n'.repeat(200)
    expect(scanPlainSummary(`${distinctWidths}</details>`, 0)).toBeNull()
    expect(parsePlainDetailsBlocks(`<details><summary>S</summary>${'<foo '.repeat(4000)}</details>`)).not.toBeNull()
    expect(parsePlainDetailsBlocks(`<details><summary>T</summary>${'<foo '.repeat(8000)}\nx=1</details>`)).not.toBeNull()
    expect(hasResidualTag(`${'<foo '.repeat(8000)}\nx=1`)).toBe(false)
    expect(parsePlainDetailsBlocks(`<details><summary>T</summary>${'a<hr>'.repeat(8000)}</details>`)).not.toBeNull()
    expect(parsePlainDetailsBlocks(`<details><summary>T</summary>\n    ${'``` '.repeat(6000)}\n</details>`)).not.toBeNull()
    expect(parsePlainDetailsBlocks(`<details><summary>T</summary><UpdateVariable>\n${'<think/>\n'.repeat(4000)}${'</thinking>\n'.repeat(4000)}</UpdateVariable>\n正文</details>`)).toEqual([{
      open: false,
      summary: 'T',
      children: [{ kind: 'markdown', text: '正文' }],
    }])
    expect(sanitizePlainDetailsChunk(`${'<think/>\n'.repeat(4000)}${'</thinking>\n'.repeat(4000)}可见`)).toBe('可见')
    expect(unwrapBlockquotedDetails(`> <details><summary>T</summary>\n> 正文</details>${'<!--a-->'.repeat(4000)}`)).toContain('<details>')
    expect(sanitizePlainDetailsChunk(`<think>\n${'```lang\n'.repeat(2000)}秘密\n</think>\n公开结论`)).toBe('公开结论')
    // P0-4 (#181 #2)：无引号 `<foo ` + 尾部未闭合引号 `a=">` 在正文扫描、残留校验与摘要扫描中均为严格 O(n)
    const unclosedQuoteTail = `${'<foo '.repeat(8000)}\n<bar a=">`
    expect(parsePlainDetailsBlocks(`<details><summary>T</summary>${unclosedQuoteTail}</details>`)).toBeNull()
    expect(hasResidualTag(unclosedQuoteTail)).toBe(true)
    expect(parsePlainDetailsBlocks(`<details><summary>${'<b '.repeat(4000)}</details>`)).toBeNull()
    expect(parsePlainDetailsBlocks(`<details><summary>T</summary>${'<b>'.repeat(4000)}${'</b>'.repeat(4000)}</details>`)).toBeNull()
    expect(parsePlainDetailsBlocks(`<details><summary>T</summary>${'<b>'.repeat(4000)}</details>`)).toBeNull()
    expect(performance.now() - t0).toBeLessThan(3000)
  })
})

describe('Round 2 Lane R2-A：Ruling A/B、P1-11 CSS 作用域、资源上限与共享扫描原语', () => {
  const expectParity = (html: string, expectedPlain: boolean): ReturnType<typeof parsePlainDetailsBlocks> => {
    const parsed = parsePlainDetailsBlocks(html)
    const count = countPlainDetailsBlocks(html)
    const struct = isPlainDetailsStructure(html)
    const isHtml = isPlainDetailsHtml(html)
    expect(struct, html).toBe(expectedPlain)
    expect(isHtml, html).toBe(expectedPlain)
    expect(count !== null, html).toBe(expectedPlain)
    expect(parsed !== null, html).toBe(expectedPlain)
    return parsed
  }

  it('Ruling A：正文安全无属性内联 HTML 与 http(s) 链接转为纯 Markdown，非法/不平衡/不可定界一律 fail-closed', () => {
    const richBody = [
      '<details><summary>角色资料</summary>',
      '<b>姓名</b>：<strong>鲁迪乌斯</strong> / <i>称号</i>：<em>泥沼</em>',
      '<s>旧称号</s> <del>删除</del> <strike>划线</strike> <u>下划线</u> <small>附注</small> <mark>高亮</mark>',
      '代码：<code>Array&lt;string&gt;</code> 与 <kbd>Ctrl+S</kbd>',
      '注音：<ruby>漢<rp>(</rp><rt>かん</rt><rp>)</rp>字<rp>(</rp><rt>じ</rt><rp>)</rp></ruby> 与 <ruby><rb>東京</rb><rt>とうきょう</rt></ruby>',
      '复合：<b><i>粗斜体</i></b>、<i><b>斜粗体</b></i>、<u><b>下划粗体</b></u>、<b><u>粗体下划</u></b>',
      '链接：<a href="https://example.com/wiki?a=1&amp;b=2" target="_blank" rel="noopener" title="维基"><b>词条</b></a> 与 <b><a href="https://example.com/(doc)">文档</a></b>',
      '泛型：<b>Array<string></b></br>行二',
      '<b>多行第一行<br/>多行第二行</b>',
      '<b>多段一<br><br>多段二</b>',
      '</details>',
    ].join('\n')
    const blocks = expectParity(richBody, true)
    expect(blocks).toEqual([{
      open: false,
      summary: '角色资料',
      children: [{
        kind: 'markdown',
        text: [
          '**姓名**：**鲁迪乌斯** / *称号*：*泥沼*',
          '~~旧称号~~ ~~删除~~ ~~划线~~ 下划线 附注 高亮',
          '代码：`Array<string>` 与 `Ctrl+S`',
          '注音：漢(かん)字(じ) 与 東京(とうきょう)',
          '复合：***粗斜体***、***斜粗体***、**下划粗体**、**粗体下划**',
          '链接：[**词条**](https://example.com/wiki?a=1&b=2 "维基") 与 **[文档](https://example.com/%28doc%29)**',
          '泛型：**Array<string>**  \n行二',
          '**多行第一行  \n多行第二行**',
          '**多段一**\n\n**多段二**',
        ].join('\n'),
      }],
    }])

    // 表格 <br> 单空格收敛与列表同行 <br><br> 续段缩进
    expect(expectParity('<details><summary>技能</summary>\n| 技能 | 效果 |\n| - | - |\n| 火球术 | 火焰 <br/> 灼烧 |\n</details>', true)).toEqual([{
      open: false,
      summary: '技能',
      children: [{ kind: 'markdown', text: '| 技能 | 效果 |\n| - | - |\n| 火球术 | 火焰 灼烧 |' }],
    }])
    expect(expectParity('<details><summary>列表</summary>\n- 第一项<br><br>续段说明\n- 第二项\n</details>', true)).toEqual([{
      open: false,
      summary: '列表',
      children: [{ kind: 'markdown', text: '- 第一项\n\n  续段说明\n- 第二项' }],
    }])
    expect(expectParity('<details><summary>列表</summary>\n- 第一项<br><br>- 第二项\n</details>', true)).toEqual([{
      open: false,
      summary: '列表',
      children: [{ kind: 'markdown', text: '- 第一项\n\n- 第二项' }],
    }])

    // fail-closed：不可定界、未闭合、错配、危险协议、禁止属性或结构标签全部退回 null（零原始 HTML 泄露）
    const sixtyFiveLines = Array.from({ length: 65 }, (_, idx) => `行 ${idx + 1}`).join('\n')
    for (const rejected of [
      '<details><summary>T</summary>a<b>(x)</b>b</details>',
      '<details><summary>T</summary>中<b>(x)</b>文</details>',
      '<details><summary>T</summary><b>未闭合粗体</details>',
      '<details><summary>T</summary><u>未闭合下划线</details>',
      '<details><summary>T</summary>孤立闭合</b></details>',
      '<details><summary>T</summary><b><i>错配</b></i></details>',
      '<details><summary>T</summary><b>尾部转义\\</b></details>',
      '<details><summary>T</summary><i>2 * 3</i></details>',
      '<details><summary>T</summary><b style="color:red">带样式</b></details>',
      '<details><summary>T</summary><b class="hl">带类</b></details>',
      '<details><summary>T</summary><a href="javascript:alert(1)">XSS</a></details>',
      '<details><summary>T</summary><a href="&#106;avascript:alert(1)">XSS</a></details>',
      '<details><summary>T</summary><a href="https://example.com" style="color:red">样式链接</a></details>',
      '<details><summary>T</summary><a href="https://example.com" onclick="alert(1)">事件链接</a></details>',
      '<details><summary>T</summary><a href="https://a.test"><a href="https://b.test">嵌套</a></a></details>',
      '<details><summary>T</summary><span>行内 span</span></details>',
      '<details><summary>T</summary><font color="red">字体</font></details>',
      '<details><summary>T</summary><img src="https://example.com/a.png"></details>',
      '<details><summary>T</summary><table><tr><td>1</td></tr></table></details>',
      '<details><summary>T</summary><ul><li>1</li></ul></details>',
      '<details><summary>T</summary><rt>孤立注音</rt></details>',
      '<details><summary>T</summary><code><b>嵌套粗体</b></code></details>',
      '<details><summary>T</summary><b>跨块\n### 标题</b></details>',
      `<details><summary>T</summary><b>${sixtyFiveLines}</b></details>`,
      '<details><summary>T</summary><b>跨折叠<details><summary>内</summary>x</details>后</b></details>',
    ]) {
      expectParity(rejected, false)
    }
  })

  it('Ruling A：<summary> 安全内联 HTML、零宽摘要、open=true|1、良性属性、软块切分、拼写纠错、{{// }} 与带属性伪标签', () => {
    // 闭合与未闭合 <summary> 中的安全内联格式化
    expect(expectParity('<details><summary><b>加粗</b> <i>斜体</i> <s>删除</s> <code>&lt;tag&gt;</code> <code>&amp;lt;</code> <ruby>漢<rp>(</rp><rt>かん</rt><rp>)</rp></ruby></summary>\n正文\n</details>', true)).toEqual([{
      open: false,
      summary: '**加粗** *斜体* ~~删除~~ `<tag>` `&lt;` 漢(かん)',
      children: [{ kind: 'markdown', text: '正文' }],
    }])
    expect(expectParity('<details><summary><b>未闭合加粗标题</b>\n\n### 中央大陆\n1. 鲁迪乌斯\n</details>', true)).toEqual([{
      open: false,
      summary: '**未闭合加粗标题**',
      children: [{ kind: 'markdown', text: '### 中央大陆\n1. 鲁迪乌斯' }],
    }])

    // 零宽空白摘要归一为空串
    const zwBlocks = expectParity('<details><summary>\u200B\u200C\uFEFF</summary>正文内容</details>', true)
    expect(zwBlocks?.[0]?.summary).toBe('')
    expect(formatPlainDetailsText(zwBlocks!)).toBe('正文内容')
    expect(formatPlainDetailsText([{ open: false, summary: '\u200B\u2060', children: [{ kind: 'markdown', text: '行一' }] }])).toBe('行一')

    // open="true" / open="1" / 大小写与良性 <summary> 属性
    for (const openHtml of [
      '<details open="true"><summary>开</summary>正文</details>',
      '<details OPEN="TRUE"><summary>开</summary>正文</details>',
      '<details open="1"><summary>开</summary>正文</details>',
      "<details open='1'><summary>开</summary>正文</details>",
      '<details open=true><summary>开</summary>正文</details>',
      '<DETAILS OPEN="open"><summary>开</summary>正文</DETAILS>',
      '<details open=""><summary>开</summary>正文</details>',
      "<details open=''><summary>开</summary>正文</details>",
      "<details open='open'><summary>开</summary>正文</details>",
      '<details open=open><summary>开</summary>正文</details>',
    ]) {
      expect(expectParity(openHtml, true)?.[0]?.open).toBe(true)
    }
    expect(expectParity('<details><summary style="cursor: pointer; user-select: none; font-weight: 600" title="提示" lang="zh" dir="ltr" tabindex="0" role="button">良性标题</summary>正文</details>', true)).toEqual([{
      open: false,
      summary: '良性标题',
      children: [{ kind: 'markdown', text: '正文' }],
    }])
    for (const badSummaryAttr of [
      '<details><summary style="cursor:pointer;color:red">坏</summary>正文</details>',
      '<details><summary style="cursor:url(https://a.test/x.cur)">坏</summary>正文</details>',
      '<details><summary role="dialog">坏</summary>正文</details>',
      '<details><summary class="btn">坏</summary>正文</details>',
      '<details><summary onclick="alert(1)">坏</summary>正文</details>',
      '<details><summary><b>未闭合粗体</summary>正文</details>',
      '<details/>',
      '<details><summary>无闭合',
    ]) {
      expectParity(badSummaryAttr, false)
    }

    // soft-block 切分（粗体小节、无空格井号标题、中文方括号、Unicode 分隔线、CJK 列表）
    for (const [input, expectedSummary, expectedBody] of [
      ['<details><summary>选择出生地\n**中央大陆：**\n1. 鲁迪乌斯\n</details>', '选择出生地', '**中央大陆：**\n1. 鲁迪乌斯'],
      ['<details><summary>选择出生地\n###中央大陆\n1. 鲁迪乌斯\n</details>', '选择出生地', '###中央大陆\n1. 鲁迪乌斯'],
      ['<details><summary>选择出生地\n【中央大陆】\n1. 鲁迪乌斯\n</details>', '选择出生地', '【中央大陆】\n1. 鲁迪乌斯'],
      ['<details><summary>角色面板\n═══════════\nHP: 100\n</details>', '角色面板', '═══════════\nHP: 100'],
      ['<details><summary>角色面板\n• 姓名: 鲁迪乌斯\n• 职业: 法师\n</details>', '角色面板', '• 姓名: 鲁迪乌斯\n• 职业: 法师'],
      ['<details><summary>角色面板\n① 鲁迪乌斯\n② 希露菲\n</details>', '角色面板', '① 鲁迪乌斯\n② 希露菲'],
      ['<details><summary>角色面板\n一、中央大陆\n二、魔大陆\n</details>', '角色面板', '一、中央大陆\n二、魔大陆'],
      ['<details><summary>角色面板\n１．第一项\n２．第二项\n</details>', '角色面板', '１．第一项\n２．第二项'],
    ] as const) {
      expect(expectParity(input, true)).toEqual([{
        open: false,
        summary: expectedSummary,
        children: [{ kind: 'markdown', text: expectedBody }],
      }])
    }

    // <summary> 常见手误纠错 + {{// ...}} 忽略 + 同行 `<details>` 行内代码
    expect(expectParity('<details><summary>标题</summary/>正文</details>', true)?.[0]?.summary).toBe('标题')
    expect(expectParity('<details><summary/>正文</details>', true)?.[0]?.summary).toBe('')
    expect(expectParity('<details><summary>标题< /summary>\n正文</details>', true)?.[0]?.summary).toBe('标题')
    expect(expectParity('<details><summary>标题</summery>\n正文</details>', true)?.[0]?.summary).toBe('标题')
    expect(expectParity('<details><summary>标题</sumary>\n正文</details>', true)?.[0]?.summary).toBe('标题')
    expect(expectParity('<details><summary>标题</summay>\n正文</details>', true)?.[0]?.summary).toBe('标题')
    expect(expectParity('{{// 前置注 }}<details>{{// 内部注 }}<summary>标题</summary>正文</details>{{// 尾注 }}', true)).toEqual([{
      open: false,
      summary: '标题',
      children: [{ kind: 'markdown', text: '正文' }],
    }])
    expect(expectParity('<details><summary>用 `<details>` 语法示例</summary>\n正文\n</details>', true)).toEqual([{
      open: false,
      summary: '用 `<details>` 语法示例',
      children: [{ kind: 'markdown', text: '正文' }],
    }])

    // 带安全属性独占伪标签与行内协议标签（含开闭键对齐与 on* 严格拒判）
    expect(expectParity('<details><summary>状态</summary>\n<Status Bar name="hero">\nHP: 100\n尾注</Status Bar>\n</details>', true)).toEqual([{
      open: false,
      summary: '状态',
      children: [{ kind: 'markdown', text: 'HP: 100\n尾注' }],
    }])
    expect(expectParity('<details><summary>状态</summary>\n<status1 id="1">\nHP: 100\n</status1>\n</details>', true)).toEqual([{
      open: false,
      summary: '状态',
      children: [{ kind: 'markdown', text: 'HP: 100' }],
    }])
    expect(expectParity('<details><summary>状态</summary>\n属性：<CharStatus name="hero">HP 100</CharStatus>\n</details>', true)).toEqual([{
      open: false,
      summary: '状态',
      children: [{ kind: 'markdown', text: '属性：HP 100' }],
    }])
    expectParity('<details><summary>状态</summary>\n<Status Bar onclick="alert(1)">\nHP: 100\n</Status Bar>\n</details>', false)
    expectParity('<details><summary>状态</summary>\n<CustomCard onclick="alert(1)">\nHP: 100\n</CustomCard>\n</details>', false)
  })

  it('Ruling B Tier 2 与新共享导出：isRawTextMultiWordPseudoTagToken / collectAttributedCustomElementNames / collectLowercaseMultiWordPairs / 扫描器', () => {
    for (const rawPseudo of [
      '<Style Guide>', '</Style Guide>', '<Script Log>', '</Script Log>',
      '<Title Card>', '</Title Card>', '<Textarea Note>', '<Template Info>',
      '<Summary Info>', '<Image Prompt>', '<Style　Guide>',
    ]) {
      expect(isRawTextMultiWordPseudoTagToken(rawPseudo), rawPseudo).toBe(true)
      expect(isMultiWordPseudoTagToken(rawPseudo), rawPseudo).toBe(false)
    }
    for (const nonRaw of [
      '<style Guide>', '<STYLE GUIDE>', '</style>', '</script>', '</title>',
      '<Style media>', '<Style Guide id="1">', '<img Alt1>', '<iframe Card>',
      '<Time Status>', '<Details Panel>',
    ]) {
      expect(isRawTextMultiWordPseudoTagToken(nonRaw), nonRaw).toBe(false)
    }

    // Tier 2 绝不进入 plainDetails，且 stripCustomTags 仅在 opt-in 且成对时剥离，绝不剥离 </style>/</script>/</title>
    expectParity('<details><summary>T</summary>\n<Style Guide>\n正文\n</Style Guide>\n</details>', false)
    expect(stripCustomTags('<Style Guide>\n正文\n</Style Guide>')).toBe('<Style Guide>\n正文\n</Style Guide>')
    expect(stripCustomTags('<Style Guide>\n正文\n</Style Guide>', undefined, { stripPairedRawTextPseudoTags: true })).toBe('\n正文\n')
    expect(stripCustomTags('<Style Guide>\n正文\n</style>', undefined, { stripPairedRawTextPseudoTags: true })).toBe('<Style Guide>\n正文\n</style>')
    expect(stripCustomTags('<Script Log>\n正文\n</script>', undefined, { stripPairedRawTextPseudoTags: true })).toBe('<Script Log>\n正文\n</script>')

    // collectAttributedCustomElementNames & collectLowercaseMultiWordPairs & 跨分片成对全小写多词标签
    expect(Array.from(collectAttributedCustomElementNames('<my-widget data-x="1">hi</my-widget>\n    <ignored-el a="1">') ?? [])).toEqual(['my-widget'])
    const pairedLower = collectLowercaseMultiWordPairs(['<time status>\n前文', '后文\n</time status>'])
    expect(Array.from(pairedLower ?? [])).toEqual(['time status'])
    expect(stripCustomTags('<time status>\n前文', undefined, { extraLowerPaired: pairedLower ?? undefined })).toBe('\n前文')
    expect(expectParity('<details><summary>外</summary>\n<time status>\n前文\n<details><summary>内</summary>x</details>\n后文\n</time status>\n</details>', true)).toEqual([{
      open: false,
      summary: '外',
      children: [
        { kind: 'markdown', text: '前文' },
        { kind: 'details', block: { open: false, summary: '内', children: [{ kind: 'markdown', text: 'x' }] } },
        { kind: 'markdown', text: '后文' },
      ],
    }])

    // createHtmlTagEndScanner（含 abortOnUnquotedLt）与 createCustomTagTokenEndScanner
    const abortScan = createHtmlTagEndScanner('a<b && c>d', 10, true)
    expect(abortScan(2)).toBe(9)
    const abortOnNestedLt = createHtmlTagEndScanner('<foo a <bar>', 12, true)
    expect(abortOnNestedLt(4)).toBe(-1)
    const tokenScan = createCustomTagTokenEndScanner('<status title="a>b">ok')
    expect(tokenScan(0)).toBe(19)
  })

  it('P1-11：cssTargetsPlainDetails 区分全局与作用域通配/伪元素/@keyframes/@scope/@counter-style', () => {
    for (const nonTargeting of [
      '.card * { box-sizing: border-box; }',
      '.card > * { margin: 0; }',
      '#app *::before { content: ""; }',
      '@media (max-width: 600px) { .card * { font-size: 14px; } }',
      '@scope (.card) { * { color: red; } }',
      '@keyframes details { from { opacity: 0; } to { opacity: 1; } }',
      '@counter-style summary { system: cyclic; symbols: "★"; }',
      'li::marker { color: gold; }',
      '.modal[open] { display: block; }',
    ]) {
      expect(cssTargetsPlainDetails(nonTargeting, false), nonTargeting).toBe(false)
    }
    for (const targeting of [
      '* { box-sizing: border-box; }',
      '*, *::before { margin: 0; }',
      ':where(*) { color: red; }',
      ':is(*) { color: red; }',
      '::marker { color: gold; }',
      '[open] { border: 1px solid gold; }',
      '@scope (details) { * { color: red; } }',
    ]) {
      expect(cssTargetsPlainDetails(targeting, false), targeting).toBe(true)
    }
  })

  it('覆盖资源上限（MAX_PLAIN_DETAILS_CHARS/DEPTH/BLOCKS）与 decodeSummaryEntities 边界', () => {
    // 字符上限精确边界
    const shell = '<details><summary>T</summary></details>'
    const exactBody = 'a'.repeat(MAX_PLAIN_DETAILS_CHARS - shell.length)
    expectParity(`<details><summary>T</summary>${exactBody}</details>`, true)
    expectParity(`<details><summary>T</summary>${exactBody}a</details>`, false)

    // 深度上限精确边界（8 允许，9 拒绝）
    const makeNested = (depth: number): string =>
      depth <= 1
        ? '<details><summary>L1</summary>x</details>'
        : `<details><summary>L${depth}</summary>${makeNested(depth - 1)}</details>`
    expectParity(makeNested(MAX_PLAIN_DETAILS_DEPTH), true)
    expectParity(makeNested(MAX_PLAIN_DETAILS_DEPTH + 1), false)

    // 块数上限精确边界（64 允许，65 拒绝）
    const oneBlock = '<details><summary>S</summary>x</details>'
    expect(countPlainDetailsBlocks(oneBlock.repeat(MAX_PLAIN_DETAILS_BLOCKS))).toBe(MAX_PLAIN_DETAILS_BLOCKS)
    expectParity(oneBlock.repeat(MAX_PLAIN_DETAILS_BLOCKS), true)
    expectParity(oneBlock.repeat(MAX_PLAIN_DETAILS_BLOCKS + 1), false)

    // decodeSummaryEntities：十六进制、Emoji 代理对、拒绝孤立代理与 C0/C1 控制字符、放行 TAB/LF/CR、越界、大小写敏感与未闭合实体
    expect(decodeSummaryEntities('&#x41; &#x1F600; &#128512;')).toBe('A 😀 😀')
    expect(decodeSummaryEntities('&#xD800; &#xDFFF; &#0; &#x1F; &#x7F; &#x9F; &#x110000;'))
      .toBe('&#xD800; &#xDFFF; &#0; &#x1F; &#x7F; &#x9F; &#x110000;')
    expect(decodeSummaryEntities('a&#9;b&#10;c&#13;d')).toBe('a\tb\nc\rd')
    expect(decodeSummaryEntities('&MDASH; &AMP; &nope; &amp')).toBe('&MDASH; & &nope; &amp')
  })

  it('同行评审修复（#204/#207）：链接反斜杠/控制字符防护、@scope 根目标、多行 <code> 守卫、单行 `<details>` 摘要、自动链接粗体与跨分片 Tier-2 伪标签', () => {
    // 1. P0：Markdown 链接目标劫持与 URL 控制字符/反斜杠净化
    expect(expectParity('<details><summary>S</summary><a href="https://safe.example">click\\](https://evil.example)</a></details>', true)).toEqual([{
      open: false,
      summary: 'S',
      children: [{ kind: 'markdown', text: '[click\\\\\\](https://evil.example)](https://safe.example)' }],
    }])
    expect(expectParity('<details><summary>S</summary><a href="https://safe.example/a\\b">路径</a></details>', true)).toEqual([{
      open: false,
      summary: 'S',
      children: [{ kind: 'markdown', text: '[路径](https://safe.example/a%5Cb)' }],
    }])
    expectParity('<details><summary>S</summary><a href="https://safe.example/a\u0007b">原始控制字符</a></details>', false)
    expectParity('<details><summary>S</summary><a href="https://safe.example/a\u001fb">原始控制字符2</a></details>', false)
    expectParity('<details><summary>S</summary><a href="https://safe.example/a\u007fb">原始DEL</a></details>', false)
    expectParity('<details><summary>S</summary><a href="https://safe.example/a&#x07;b">控制字符</a></details>', false)
    expectParity('<details><summary>S</summary><a href="https://safe.example/a&#x1f;b">控制字符2</a></details>', false)
    expectParity('<details><summary>S</summary><a href="https://safe.example/a&#x7f;b">DEL</a></details>', false)

    // 2. P1：cssTargetsPlainDetails 对 @scope (details|summary|body) 与无前导隐式 @scope { * } 正确返回 true
    for (const targetingScope of [
      '@scope (details) { p { color: red; } }',
      '@scope (summary) { span { color: red; } }',
      '@scope (body) { .x { color: red; } }',
      '@scope { * { color: red; } }',
    ]) {
      expect(cssTargetsPlainDetails(targetingScope, false), targetingScope).toBe(true)
    }
    expect(cssTargetsPlainDetails('@scope (.card) { * { color: red; } }', false)).toBe(false)

    // 3. P1：<code>/<kbd> 拒绝空白空行、块级续行与实体解码空行，并把普通单行折行折叠为空格
    expectParity('<details><summary>S</summary><code>a\n \nb</code></details>', false)
    expectParity('<details><summary>S</summary><code>a\n### b</code></details>', false)
    expectParity('<details><summary>S</summary><kbd>a\n> quote</kbd></details>', false)
    expectParity('<details><summary>S</summary><code>a&#10;&#10;b</code></details>', false)
    expect(expectParity('<details><summary>S</summary><code>foo\nbar</code></details>', true)).toEqual([{
      open: false,
      summary: 'S',
      children: [{ kind: 'markdown', text: '`foo bar`' }],
    }])

    // 4. P1：单行闭合 <summary> 含行内 `<details>` 代码正常通过，且不放行 </summary> 前的真实 </details>
    expect(expectParity('<details><summary>用 `<details>` 开头</summary>正文</details>', true)).toEqual([{
      open: false,
      summary: '用 `<details>` 开头',
      children: [{ kind: 'markdown', text: '正文' }],
    }])
    expectParity('<details><summary>用 `<details></details><script>x</script></summary>正文</details>', false)

    // 5. P2：<b><https://example.com></b> 识别安全自动链接而非误判原始 HTML 标签
    expect(expectParity('<details><summary>S</summary><b><https://example.com></b></details>', true)).toEqual([{
      open: false,
      summary: 'S',
      children: [{ kind: 'markdown', text: '**<https://example.com>**' }],
    }])
    expectParity('<details><summary>S</summary><b><javascript:alert(1)></b></details>', false)

    // 6. P1：collectAttributedCustomElementNames 遇未引号 `<` 中止，不吞掉后续带属性自定义元素
    const withBrokenLt = 'x <a-b is smaller than y\n<my-widget data-x="1">\n正文\n</my-widget>'
    expect(Array.from(collectAttributedCustomElementNames(withBrokenLt) ?? [])).toEqual(['my-widget'])
    expect(stripCustomTags(withBrokenLt)).toBe(withBrokenLt)

    // 7. P1：collectRawTextMultiWordPairs + extraRawPaired 支持跨分片 Tier-2 成对伪标签剥离，且不匹配 </style>
    const pairedRaw = collectRawTextMultiWordPairs(['<Style Guide>\n前文', '后文\n</Style Guide>'])
    expect(Array.from(pairedRaw ?? [])).toEqual(['style guide'])
    expect(stripCustomTags('<Style Guide>\n前文', undefined, { extraRawPaired: pairedRaw ?? undefined })).toBe('\n前文')
    expect(stripCustomTags('后文\n</Style Guide>', undefined, { extraRawPaired: pairedRaw ?? undefined })).toBe('后文\n')
    expect(stripCustomTags('<Style Guide>\n前文\n</style>', undefined, { extraRawPaired: pairedRaw ?? undefined })).toBe('\n前文\n</style>')
    expect(collectRawTextMultiWordPairs(['<Style Guide>\n前文', '后文\n</style>'])).toBeNull()

    // 8. P2：HTML_BOOLEAN_ATTRS 保护 popover/contenteditable，且 <Status Bar name = "hero"> 与 </Status Bar> 键对齐
    expect(isMultiWordPseudoTagToken('<div popover>')).toBe(false)
    expect(isMultiWordPseudoTagToken('<DIV POPOVER>')).toBe(false)
    expect(isMultiWordPseudoTagToken('<div contenteditable>')).toBe(false)
    expect(isMultiWordPseudoTagToken('<DIV CONTENTEDITABLE>')).toBe(false)
    expect(expectParity('<details><summary>状态</summary>\n<Status Bar name = "hero">\nHP: 100\n尾注</Status Bar>\n</details>', true)).toEqual([{
      open: false,
      summary: '状态',
      children: [{ kind: 'markdown', text: 'HP: 100\n尾注' }],
    }])
  })
})
