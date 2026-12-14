/**
 * 消息展示的聚合正文与有序片段使用同一份卡面位置。验证围栏切点、隐藏内容、
 * 续写、独立样式和资源上限，对外只返回完成净化的展示字段。
 */
import { describe, expect, it } from 'vitest'
import {
  presentRenderedOutput,
  presentStreamingParts,
  stripContinuedDisplayMetaParts,
  stripDisplayOpaqueMeta,
  stripDisplayOpaqueMetaParts,
} from '../src/core/displaySanitize.js'
import { DISPLAY_META_TAGS } from '../src/core/plainDetailsSyntax.js'
import { locateRenderedHtml } from '../src/core/regex.js'
import { disableInteractiveParts, presentOrderedOutput, sanitizeTemplateDisplayParts } from '../src/core/templateDisplay.js'

describe('同一条消息的卡面位置与正文顺序', () => {
  it('引用折叠与围栏卡面保持原位，聚合正文保留 Setext 分隔空行', () => {
    const fold = '<details open><summary>夜</summary>折叠</details>'
    const card = '<div>卡面</div>'
    const text = `第一行\n> ${fold}\n第二行\n~~~html\n${card}\n~~~\n---\n结尾`
    expect(presentOrderedOutput(text, true)).toEqual({
      html: fold, htmls: [fold, card], text: '第一行\n第二行\n\n---\n结尾',
      parts: [
        { kind: 'markdown', text: '第一行' }, { kind: 'html', text: fold },
        { kind: 'markdown', text: '第二行' }, { kind: 'html', text: card },
        { kind: 'markdown', text: '---\n结尾' },
      ],
    })
    expect(locateRenderedHtml(text)).toMatchObject({ html: fold, rest: `第一行\n第二行\n~~~html\n${card}\n~~~\n---\n结尾` })
    expect(locateRenderedHtml(`开头\n~~~html\n${card}\n~~~\n结尾`)).toMatchObject({ html: card, rest: '开头\n结尾' })
  })

  it('前置样式跳过纯折叠，合并到真实卡面，代码里的同文 HTML 留在正文', () => {
    const css = '<style>.badge{color:red}</style>'
    const fold = '<details><summary>折叠</summary>安全</details>'
    const card = '<div class="badge">灯火</div>'
    const example = '`' + card + '`'
    const shown = presentOrderedOutput([css, example, fold, '中段', card, '尾声'].join('\n'), true)
    expect(shown.htmls).toEqual([fold, css + '\n' + card])
    expect(shown.parts?.map(part => part.text)).toEqual([example, fold, '中段', css + '\n' + card, '尾声'])
    expect(shown.text).toBe(example + '\n中段\n尾声')
  })

  it('贴在第二张卡上的未完成脚本只收起第二张卡，关闭交互时只给出源码', () => {
    const text = '<div>甲</div>\n正文\n<div>乙</div><script>未完'
    expect(presentOrderedOutput(text, true)).toEqual({
      html: '<div>甲</div>', htmls: ['<div>甲</div>'], text: '正文', pendingHtml: true,
      parts: [{ kind: 'html', text: '<div>甲</div>' }, { kind: 'markdown', text: '正文' }],
    })
    expect(presentOrderedOutput(text, false)).toEqual({ html: null, htmls: [], text: expect.stringContaining('```html\n<div>乙</div>') })
    expect(presentOrderedOutput('普通正文', true)).toEqual({ html: null, htmls: [], text: '普通正文' })
  })

  it('第 128 张卡和尾部正文保留，第 129 张明确报错', () => {
    const text = '台词\n<div>卡</div>\n'.repeat(128) + '结尾'
    const shown = presentOrderedOutput(text, true)
    expect(shown.parts).toHaveLength(257)
    expect(shown.parts?.at(-1)).toEqual({ kind: 'markdown', text: '结尾' })
    expect(() => presentOrderedOutput(text + '\n<div>超出</div>', true)).toThrow('交互卡展示片段过多')
  })
})

describe('机读内容在拆分之前收起', () => {
  it('全部机读标签、实体、未结束注释和孤立闭标签都走完整清理，保留代码示例', () => {
    for (const name of DISPLAY_META_TAGS) {
      expect(stripDisplayOpaqueMeta(`甲<${name.toUpperCase()}>隐藏</${name}>乙</${name}>`)).toBe('甲乙')
    }
    expect(stripDisplayOpaqueMeta('甲&lt;t&#104;ink&gt;隐藏&lt;/think&gt;乙<!--未完')).toBe('甲乙')
    expect(stripDisplayOpaqueMeta('`<think>例子</think>`<think>隐藏</think>')).toBe('`<think>例子</think>`')
    expect(stripDisplayOpaqueMeta('<script>const tag = "<think>"</script>')).toBe('<script>const tag = "<think>"</script>')
  })

  it('源码回退保留文档类型，清除指令、注释和畸形闭标签，独立片段不拼成闭标签', () => {
    const source = '<!doctype html><div>甲<?隐藏?>乙<![CDATA[隐藏]]>丙</!隐藏>丁<!--隐藏-->戊</div>'
    expect(stripDisplayOpaqueMeta(source, true)).toBe('<!doctype html><div>甲乙丙丁戊</div>')
    expect(stripDisplayOpaqueMetaParts([{ text: '甲</' }, { text: 'div>乙' }], true))
      .toEqual([{ text: '甲' }, { text: 'div>乙' }])
    expect(stripDisplayOpaqueMeta('甲<custom-card>乙</custom-card>丙', true)).toBe('甲<custom-card>乙</custom-card>丙')
  })

  it('删除内层内容后重新拼出的隐藏标签不能让卡面进入任何展示字段', () => {
    const opener = '<thi<Analysis>内层</Analysis>nk>'
    const text = `开头\n<div>公开</div>\n${opener}私密正文<section>私密卡</section>`
    for (const enabled of [true, false]) {
      for (const shown of [presentOrderedOutput(text, enabled), presentRenderedOutput(text, enabled), presentStreamingParts(text, enabled)]) {
        expect(JSON.stringify(shown)).not.toMatch(/内层|私密/)
        expect(shown.text).toContain('开头')
      }
    }
    expect(presentOrderedOutput(text, true).htmls).toEqual(['<div>公开</div>'])
    const parts = [
      { kind: 'markdown' as const, text: '开头' + opener },
      { kind: 'html' as const, text: '<section>私密卡</section>' },
    ]
    for (const shown of [sanitizeTemplateDisplayParts(parts), disableInteractiveParts(parts)]) {
      expect(shown).toEqual([{ kind: 'markdown', text: '开头' }])
    }
    expect(stripContinuedDisplayMetaParts([{ text: '开头<thi<Analysis>内层' }, { text: '</Analysis>nk>私密' }]))
      .toEqual([{ text: '开头' }, { text: '' }])
  })

  it('重组后的开标签仍能配对原闭标签，保留其后的公开台词和卡面', () => {
    for (const inner of ['<Analysis>内层</Analysis>', '<Analysis/>', '</Analysis>']) {
      const opener = '<thi' + inner + 'nk>'
      const body = '开头' + opener + '私密正文<section>隐藏卡面</section>'
      for (const closer of ['</think>', '&lt;/think&gt;']) {
        const text = body + closer + '尾声\n<div>公开卡面</div>'
        expect(stripDisplayOpaqueMeta(text)).toBe('开头尾声\n<div>公开卡面</div>')
        expect(presentOrderedOutput(text, true).htmls).toEqual(['<div>公开卡面</div>'])
        for (const enabled of [true, false]) {
          for (const shown of [presentOrderedOutput(text, enabled), presentStreamingParts(text, enabled)]) {
            expect(shown.text).toContain('开头尾声')
            expect(JSON.stringify(shown)).not.toMatch(/私密|内层|隐藏卡面/)
          }
        }
        expect(stripDisplayOpaqueMetaParts([{ text: body }, { text: closer + '尾声' }]))
          .toEqual([{ text: '开头' }, { text: '尾声' }])
      }
    }
    expect(stripContinuedDisplayMetaParts([{ text: '甲<thi<Analysis>内' }, { text: '层</Analysis>nk>私密</think>乙' }]))
      .toEqual([{ text: '甲' }, { text: '乙' }])
    expect(stripDisplayOpaqueMeta('甲<think><Analysis>私密</think>仍私密</Analysis>仍私密')).toBe('甲')
  })

  it('实体开标签被孤立闭标签打断时，删除中间标签后仍能配对，保留尾句', () => {
    for (const name of DISPLAY_META_TAGS) {
      const head = name.slice(0, 2), rest = name.slice(2)
      for (const start of ['&lt;', '&#60;', '&amp;lt;']) {
        const prefix = `甲${start}${head}</Analysis>${rest}&gt;私密`
        const suffix = `&lt;/${name}&#x3e;乙`
        expect(stripDisplayOpaqueMeta(prefix + suffix)).toBe('甲乙')
        expect(stripDisplayOpaqueMetaParts([{ text: prefix }, { text: suffix }]))
          .toEqual([{ text: '甲' }, { text: '乙' }])
      }
    }
  })

  it('大量独立区间与跨片段区间共存，保留空片段和标题归属', () => {
    const parts = [
      { kind: 'markdown' as const, text: '甲<think>隐藏</think>'.repeat(300) + '<Analysis>跨段' },
      { kind: 'html' as const, text: '<div>不可见</div>', title: '原题' },
      { kind: 'markdown' as const, text: '' },
      { kind: 'markdown' as const, text: '隐藏</Analysis>乙<JSONPatch>隐藏</JSONPatch>丙' },
    ]
    for (const separator of ['', '\n']) {
      const shown = stripDisplayOpaqueMetaParts(parts, false, separator)
      expect(shown.map(part => part.text)).toEqual(['甲'.repeat(300), '', '', '乙丙'])
      expect(shown[1]).toEqual({ kind: 'html', text: '', title: '原题' })
    }
    expect(parts[1]?.text).toBe('<div>不可见</div>')
  })

  it('清理后脚本或属性的语境改变也不放出已识别的闭标签，跨段删除不挪动正文', () => {
    expect(stripDisplayOpaqueMeta('<initvar/><input value="--></thinking>尾声')).toBe('<input value="-->尾声')
    for (const separator of ['', '\n', '\n\n']) {
      const parts = [
        { text: '甲<Analysis>跨段' }, { text: '隐藏' },
        { text: '隐藏</Analysis>乙<script><Analysis>隐藏</Analysis></thinking>尾声' },
      ]
      expect(stripDisplayOpaqueMetaParts(parts, false, separator))
        .toEqual([{ text: '甲' }, { text: '' }, { text: '乙<script>尾声' }])
    }
    expect(stripDisplayOpaqueMeta('甲</think>'.repeat(1000))).toBe('甲'.repeat(1000))
  })

  it('反复拼出更多标签时有界拒绝，不返回只清理了一部分的结果', () => {
    const text = '<thi'.repeat(20) + '<Analysis/>' + 'nk/>'.repeat(20) + '尾声'
    expect(() => presentOrderedOutput(text, true)).toThrow('展示机读标签重组次数过多')
    expect(() => stripDisplayOpaqueMetaParts([{ text }])).toThrow('展示机读标签重组次数过多')
  })
})
