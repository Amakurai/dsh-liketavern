/** 隔离运行时按墙钟限时；限制测试文件并发并按实测耗时做确定性 LPT 分片，避免沙箱争抢 CPU 或哈希偏斜拖慢长尾，不放宽产品限额。 */
import { availableParallelism } from 'node:os'
import { relative } from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'
import { BaseSequencer, type TestSpecification } from 'vitest/node'
import { partitionTestShard, sortShardFiles } from './scripts/shard-tests.mjs'

class BalancedSequencer extends BaseSequencer {
  private wrapSpecifications(files: TestSpecification[]) {
    const root = this.ctx.config.root
    return files.map(item => ({
      item,
      relativePath: relative(root, item.moduleId).replaceAll('\\', '/'),
    }))
  }

  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const shard = this.ctx.config.shard
    if (!shard) return files
    return partitionTestShard(this.wrapSpecifications(files), { index: shard.index, count: shard.count })
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return sortShardFiles(this.wrapSpecifications(files))
  }
}

export default defineConfig({
  // 仅登记本文件需回收的工作线程。宿主类、事件和模型选择均直接使用安装包实现。
  plugins: [{
    name: 'tavern-worker-cleanup',
    transform(code, id) {
      if (!id.replaceAll('\\', '/').endsWith('/src/node/isolated.ts')) return null
      const dispose = ";(globalThis[Symbol.for('dsh-liketavern.computeWorkerDisposers')] ??= new Set()).add(disposeIdleComputeWorkers);"
      return { code: `${code}\n${dispose}\n`, map: null }
    },
  }],
  test: {
    // 只收集仓库 test/；.tmp 等被忽略目录里的旧版冒烟副本不能混进本地全量运行。
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setupComputeWorkers.ts'],
    sequence: {
      sequencer: BalancedSequencer,
    },
    // 显式配置 reporter 时默认的 GitHub 注解不会自动追加，必须一并保留。
    reporters: process.env.GITHUB_ACTIONS === 'true' ? [
      'default', 'github-actions',
      'json',
      ['junit', { includeConsoleOutput: false }],
    ] : configDefaults.reporters,
    // 放在全局选项，保留 CLI --outputFile.json/junit 对并行本地诊断的覆盖能力。
    outputFile: { json: '.vitest/results.json', junit: '.vitest/junit.xml' },
    // CI 共享机器串行运行文件，避免多个 QuickJS 实例争抢 CPU 耗尽产品的墙钟预算。
    maxWorkers: process.env.CI ? 1 : Math.min(4, availableParallelism()),
    // 集成用例会依次启动多个 worker；整条用例的时限独立于每次隔离计算的产品限额。
    testTimeout: 15_000,
  },
})
