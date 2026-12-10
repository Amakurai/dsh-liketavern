/**
 * 把 tsc 产出的 lib/client/index.js 打成宿主可加载的单文件 CJS bundle（lib/client.js）。
 * 宿主提供的模块保持 external（bundle 内为 require(...)），产物外包 ModuleLoader 注册壳。
 * 用法：node scripts/build-client.mjs（须在 npx tsc 之后运行，npm run build 已串好）。
 */
import { build, transform } from 'esbuild-vendor'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** 宿主 seed 模块表提供的依赖，保持 require 引入（0.1.2 的 seed 词：react 系、cordis、ui-slots、ui-primitives、client-store）。 */
const external = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
]

let stylesMinified = false
let cardBridgeMinified = false
const result = await build({
  entryPoints: [join(root, 'lib/client/index.js')],
  bundle: true,
  format: 'cjs',
  target: 'es2022',
  platform: 'browser',
  charset: 'utf8',
  minifyWhitespace: true,
  minifySyntax: true,
  // 卡面 iframe 桥接经 Function.prototype.toString() 注入的 26 个函数均已保持自包含无外部词法引用，
  // 因此客户端 bundle 与内嵌桥接均可安全启用标识符压缩。
  minifyIdentifiers: true,
  legalComments: 'none',
  external,
  write: false,
  logLevel: 'info',
  plugins: [{
    name: 'tavern-minify-styles',
    setup(builder) {
      builder.onLoad({ filter: /[\\/]lib[\\/]client[\\/]styles\.js$/ }, async (args) => {
        let source = await readFile(args.path, 'utf8')
        let replaced = 0
        for (const pattern of [
          /(export const CARD_VARIABLE_STYLES = )`([\s\S]*?)`(;)/,
          /(const STYLE = )`([\s\S]*?)`(;)/,
        ]) {
          const match = pattern.exec(source)
          if (!match) continue
          const minified = await transform(match[2], { loader: 'css', minify: true, charset: 'utf8' })
          source = source.replace(pattern, () => `${match[1]}${JSON.stringify(minified.code.trim())}${match[3]}`)
          replaced++
        }
        if (replaced !== 2) throw new Error(`build-client: styles.js 样式常量匹配数量异常（期望 2，实际 ${replaced}）`)
        stylesMinified = true
        return { contents: source, loader: 'js' }
      })
    },
  }, {
    name: 'tavern-minify-card-bridge',
    setup(builder) {
      builder.onLoad({ filter: /[\\/]lib[\\/]core[\\/]cardFrame\.js$/ }, async (args) => {
        const source = await readFile(args.path, 'utf8')
        const sf = ts.createSourceFile(args.path, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS)
        let targetTemplate = null
        for (const stmt of sf.statements) {
          if (!ts.isFunctionDeclaration(stmt) || stmt.name?.text !== 'tavernCardBridgeScript' || !stmt.body) continue
          for (const inner of stmt.body.statements) {
            if (ts.isReturnStatement(inner) && inner.expression && ts.isTemplateExpression(inner.expression)) {
              if (inner.expression.head.text.startsWith('<script data-dsh-tavern-bridge>')) {
                targetTemplate = inner.expression
                break
              }
            }
          }
        }
        if (!targetTemplate) throw new Error('build-client: 未在 cardFrame.js 中定位到 tavernCardBridgeScript 模板字符串')
        const openTag = '<script data-dsh-tavern-bridge>'
        const closeTag = '</script>'
        const spans = targetTemplate.templateSpans
        const lastLit = spans[spans.length - 1]?.literal.text ?? ''
        if (!lastLit.endsWith(closeTag)) throw new Error('build-client: cardFrame.js 桥接脚本末尾缺少 </script>')

        const exprSources = []
        let jsBody = targetTemplate.head.text.slice(openTag.length)
        for (let i = 0; i < spans.length; i++) {
          const span = spans[i]
          const placeholder = `__DSH_BRIDGE_EXPR_${i}__`
          if (jsBody.includes(placeholder)) throw new Error(`build-client: 桥接占位符冲突 ${placeholder}`)
          exprSources.push(source.slice(span.expression.getStart(sf), span.expression.getEnd()))
          const litText = i === spans.length - 1 ? span.literal.text.slice(0, -closeTag.length) : span.literal.text
          jsBody += placeholder + litText
        }

        const minified = await transform(jsBody, {
          loader: 'js',
          minifyWhitespace: true,
          minifySyntax: true,
          minifyIdentifiers: false,
          target: 'es2022',
          charset: 'utf8',
        })
        const minCode = minified.code.trim()
        const placeholderRe = /__DSH_BRIDGE_EXPR_(\d+)__/g
        const seen = new Array(exprSources.length).fill(0)
        const parts = []
        let lastIndex = 0
        for (let m = placeholderRe.exec(minCode); m; m = placeholderRe.exec(minCode)) {
          const idx = Number(m[1])
          if (!Number.isInteger(idx) || idx < 0 || idx >= exprSources.length) {
            throw new Error(`build-client: 非法桥接占位符索引 ${m[1]}`)
          }
          seen[idx]++
          const prefix = (lastIndex === 0 ? openTag : '') + minCode.slice(lastIndex, m.index) + '('
          parts.push(JSON.stringify(prefix))
          parts.push(`(${exprSources[idx]})`)
          parts.push('")"')
          lastIndex = m.index + m[0].length
        }
        const suffix = (lastIndex === 0 ? openTag : '') + minCode.slice(lastIndex) + closeTag
        if (suffix) parts.push(JSON.stringify(suffix))
        for (let i = 0; i < seen.length; i++) {
          if (seen[i] !== 1) throw new Error(`build-client: 桥接占位符 __DSH_BRIDGE_EXPR_${i}__ 出现次数异常（${seen[i]}）`)
        }
        const rewritten = source.slice(0, targetTemplate.getStart(sf)) + parts.join('+') + source.slice(targetTemplate.getEnd())
        cardBridgeMinified = true
        return { contents: rewritten, loader: 'js' }
      })
    },
  }],
})
if (!stylesMinified) throw new Error('build-client: 未命中 styles.js CSS 压缩插件')
if (!cardBridgeMinified) throw new Error('build-client: 未命中 cardFrame.js 桥接脚本压缩插件')

const code = result.outputFiles[0].text

const banner = `window.__ModuleLoader__.load({
  id: "dsh-liketavern",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
`
const footer = `
    return module.exports;
  }
});
`

const bundleText = banner + code + footer
// 自检先于落盘：产物必须包含 ModuleLoader 包裹与三个导出（ESM 输入经 __export 导出）。
const requiredChecks = [
  ['window.__ModuleLoader__.load', /window\.__ModuleLoader__\.load/],
  ['"dsh-liketavern"', /"dsh-liketavern"/],
  ['apply export', /\bapply:\s*\(\)\s*=>/],
  ['inject export', /\binject:\s*\(\)\s*=>/],
  ['name export', /\bname:\s*\(\)\s*=>/],
  ['return module.exports', /return module\.exports/],
]
for (const [label, pattern] of requiredChecks) {
  if (!pattern.test(bundleText)) throw new Error(`build-client: 产物缺少 ${label}`)
}

const out = join(root, 'lib/client.js')
await mkdir(dirname(out), { recursive: true })
await writeFile(out, bundleText, 'utf8')
console.log(`build-client: wrote ${out} (${(Buffer.byteLength(bundleText, 'utf8') / 1024).toFixed(1)} KiB)`)
