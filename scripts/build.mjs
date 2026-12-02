/**
 * 并行构建入口：
 * - 无相互依赖的检查点固定引擎校验复制、模板沙箱依赖打包与卡面库打包并行执行；
 * - 卡面库生成 `.d.ts` 后立即启动 `tsc -p tsconfig.json`，完成后打包单文件 `lib/client.js`。
 * 所有产物字节与顺序构建完全一致，显著缩短本地与双平台 CI 墙钟耗时。
 */
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tscBin = join(root, 'node_modules/typescript/bin/tsc')

function runNode(args, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      stdio: 'inherit',
      windowsHide: true,
    })
    child.on('error', (error) => reject(new Error(`${label} 启动失败：${error.message}`)))
    child.on('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`${label} 失败（退出码 ${code ?? signal ?? 'unknown'}）`))
    })
  })
}

const checkpointTask = runNode([join(root, 'scripts/build-checkpoint-engine.mjs')], 'build-checkpoint-engine')
const templateVendorTask = runNode([join(root, 'scripts/build-template-vendor.mjs')], 'build-template-vendor')
const clientPipelineTask = (async () => {
  await runNode([join(root, 'scripts/build-card-vendor.mjs')], 'build-card-vendor')
  await runNode([tscBin, '-p', join(root, 'tsconfig.json')], 'tsc')
  await runNode([join(root, 'scripts/build-client.mjs')], 'build-client')
})()

await Promise.all([checkpointTask, templateVendorTask, clientPipelineTask])
