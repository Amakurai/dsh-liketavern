/**
 * 运行 node scripts/benchmark-template-start.mjs [旧版 lib 目录]。
 * 在真实隔离器中展示合成模板。冷启动计入新建 worker 和初始化 VM，复用只保留 worker，不复用剧情或变量。
 */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { emptyTemplateScopes } from '../lib/core/template.js'
import { parseLorebook } from '../lib/state/lorebook.js'
import * as current from '../lib/node/isolated.js'

const baseline = process.argv[2]
const runtimes = baseline
  ? [await import(pathToFileURL(join(baseline, 'node/isolated.js')).href), current]
  : [current]
const initial = parseLorebook({ entries: [
  { uid: 1, comment: '[InitialVariables]', content: 'port:\n  name: 雾港', constant: true },
] }, { source: 'character', sourceRef: 'sample' })
const samples = 7
const median = values => +values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(1)
const results = []
for (const [scenario, entries, text] of [
  ['普通模板', [], '<%- z.string().parse(char) %>已点灯。'],
  ['YAML 初值', initial, '<%- getvar("port.name") %>已点灯。'],
]) {
  const input = { texts: [text], context: {
    variables: emptyTemplateScopes(), char: '雾港', user: '守夜人', card: {}, entries, presets: [],
    history: [], now: 1000, seed: 7, phase: 'render',
  } }
  const timings = runtimes.map(() => ({ cold: [], warm: [] }))
  let expected
  // 首轮预热本机文件缓存；每组结束都回收 worker，下一轮重新冷启动。
  for (let round = 0; round <= samples; round++) {
    const order = [...runtimes.keys()]
    if (round % 2) order.reverse()
    for (const index of order) {
      const runtime = runtimes[index]
      const started = runtime.isolatedWorkerStats().workersStarted
      try {
        for (const phase of ['cold', 'warm']) {
          const start = performance.now()
          const output = await runtime.isolated('template', input)
          if (round) timings[index][phase].push(performance.now() - start)
          assert.deepStrictEqual(output.texts, ['雾港已点灯。'])
          expected ??= output
          assert.deepStrictEqual(output, expected)
          assert.equal(runtime.isolatedWorkerStats().workersStarted, started + 1)
        }
      } finally {
        await runtime.disposeIdleComputeWorkers()
      }
    }
  }
  for (const [index, { cold, warm }] of timings.entries()) {
    results.push({ scenario, version: runtimes[index] === current ? '当前' : '基线', coldMs: median(cold), warmMs: median(warm) })
  }
}
console.log(JSON.stringify({ node: process.version, baseline, samples, results }, null, 2))
