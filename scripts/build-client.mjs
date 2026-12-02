/**
 * 把 tsc 产出的 lib/client/index.js 打成宿主可加载的单文件 CJS bundle（lib/client.js）。
 * 宿主提供的模块保持 external（bundle 内为 require(...)），产物外包 ModuleLoader 注册壳。
 * 用法：node scripts/build-client.mjs（须在 npx tsc 之后运行，npm run build 已串好）。
 */
import { build, transform } from 'esbuild-vendor'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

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
  }],
})
if (!stylesMinified) throw new Error('build-client: 未命中 styles.js CSS 压缩插件')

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
