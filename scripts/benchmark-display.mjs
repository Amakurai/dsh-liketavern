/**
 * 对照消息的聚合视图与有序片段。先 npm run build，再运行 node scripts/benchmark-display.mjs [旧版 lib 目录]。
 * 默认以同一份内核的分步调用为基准。只处理手写文本，不加载宿主、剧情、模板或第三方正则。
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { presentOrderedOutput } from '../lib/core/templateDisplay.js'

const baseline = process.argv[2]
const core = baseline ? pathToFileURL(join(baseline, 'core') + '/') : new URL('../lib/core/', import.meta.url)
const { presentRenderedOutput, hideIncompleteHtml, stripDisplayOpaqueMeta } = await import(new URL('displaySanitize.js', core))
const { splitTemplateDisplay, presentOrderedOutput: previous } = await import(new URL('templateDisplay.js', core))
function separateScans(text, allowHtml) {
  const output = presentRenderedOutput(text, allowHtml)
  if (!output.htmls.length) return output
  const visible = hideIncompleteHtml(stripDisplayOpaqueMeta(text))
  return { ...output, parts: splitTemplateDisplay(visible.text) }
}
const before = baseline && previous ? previous : separateScans
const prose = '港口的灯亮了，**守夜人**提起灯笼，拨开海雾。\n\n'
const fold = (id, count) => `<details open><summary>第${id}段 · 夜市</summary>\n${prose.repeat(count)}</details>`
const many = (count, part) => Array.from({ length: count }, (_, i) => prose + part(i) + '\n').join('')
const scenarios = [
  ['纯文本', prose.repeat(160), 400],
  ['单张卡面', prose + '<div>海图</div>' + prose, 400],
  ['长折叠', prose + fold(1, 100) + prose, 30],
  ['多段折叠', many(20, i => fold(i, 4)), 8],
  ['多张卡面', many(25, i => `<div id="p${i}">海图</div>`), 30],
  ['整页 HTML', '<!doctype html><html><body>' + '<div class="map">港口</div>\n'.repeat(1100) + '</body></html>', 4],
  ['折叠与围栏', many(12, i => fold(i, 2) + `\n\n~~~html\n<div class="overlay">第${i}层</div>\n~~~\n`), 5],
  ['机读块', prose + '<think>隐藏</think>' + fold(1, 30) + '<UpdateVariable>隐藏</UpdateVariable>', 40],
  ['未闭合尾部', prose + fold(1, 10) + '\n旁白\n<section>待续', 50],
  ['关闭交互', prose + fold(1, 50) + prose, 120, false],
]

const samples = 9
const median = times => times.sort((a, b) => a - b)[Math.floor(times.length / 2)]
const results = []
for (const [scenario, text, repeats, allowHtml = true] of scenarios) {
  assert.deepStrictEqual(presentOrderedOutput(text, allowHtml), before(text, allowHtml), scenario)
  const times = [[], []]
  // 首轮预热，其余轮次交替先后顺序。仅记录耗时，不用墙钟阈值决定正确性。
  for (let round = 0; round <= samples; round++) {
    for (const index of [round % 2, 1 - round % 2]) {
      const render = index === 0 ? before : presentOrderedOutput
      const start = performance.now()
      for (let i = 0; i < repeats; i++) render(text, allowHtml)
      if (round > 0) times[index].push((performance.now() - start) / repeats)
    }
  }
  const [a, b] = times.map(median)
  results.push({ scenario, chars: text.length, repeats, beforeMs: +a.toFixed(3), afterMs: +b.toFixed(3), savedPercent: Math.round(100 * (1 - b / a)) })
}
console.log(JSON.stringify({ node: process.version, baseline: baseline ?? '分步扫描', samples, results }, null, 2))
