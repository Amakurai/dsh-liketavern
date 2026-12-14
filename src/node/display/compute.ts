/** 展示正则调度。先收齐准备结果，再把同一读取范围内的计算放进 worker，按原位置收回每一项。 */
import { isolated } from '../isolated.js'
import type { ComputeJobs } from '../computeWorker.js'
import { collectDisplayRegexDiagnostics } from '../templateDisplay.js'
import { presentDisplay, type DisplayDraft, type DisplayMetadata } from './present.js'

type Batch = ComputeJobs['renderBatch']
type Job = {
  kind: 'job'
  context: Omit<Batch['input'], 'items'>
  item: Batch['input']['items'][number]
  meta: DisplayMetadata
}
export type DisplayPlan = Job | { kind: 'ready'; draft: DisplayDraft }

function finish(job: Job, result: Batch['output'][number] | undefined): DisplayDraft {
  if (!result) throw new Error('展示批次返回缺失')
  if (!result.ok) throw new Error(result.error)
  if (result.kind !== job.item.kind) throw new Error('展示批次返回类型不匹配')
  if (result.kind === 'display') return presentDisplay(job.meta, result.value, result.value.regexDiagnostics)
  const diagnostics = collectDisplayRegexDiagnostics(result.value.errors, job.context.rules)
  return presentDisplay(job.meta, result.value, diagnostics)
}

export async function computeDisplay(plan: DisplayPlan): Promise<DisplayDraft> {
  if (plan.kind === 'ready') return plan.draft
  const { item, context } = plan
  const depth = item.depth === undefined ? {} : { depth: item.depth }
  if (item.kind === 'render') {
    const value = await isolated('render', { ...context, ...depth, text: item.text })
    return finish(plan, { ok: true, kind: 'render', value })
  }
  const value = await isolated('display', {
    ...context, ...depth, parts: item.parts,
    ...(item.appendMvuPlaceholder ? { appendMvuPlaceholder: true } : {}),
  })
  return finish(plan, { ok: true, kind: 'display', value })
}

export async function computeDisplayBatch(
  plans: readonly PromiseSettledResult<DisplayPlan>[],
): Promise<PromiseSettledResult<DisplayDraft>[]> {
  const jobs = plans.flatMap(plan => plan.status === 'fulfilled' && plan.value.kind === 'job' ? [plan.value] : [])
  const context = jobs[0]?.context
  let results: Batch['output'] | undefined
  // 以同一个上下文对象为边界，避免仅比较角色名等几个字段就混用不同的宏变量或规则。
  if (context && jobs.length > 1 && jobs.every(job => job.context === context)) {
    try {
      results = await isolated('renderBatch', { ...context, items: jobs.map(job => job.item) })
    } catch {
      // 整批超限或 worker 终止时逐条隔离执行。正常返回的单项错误不重试。
    }
  }

  let jobIndex = 0
  return Promise.allSettled(plans.map(async plan => {
    if (plan.status === 'rejected') throw plan.reason
    if (plan.value.kind === 'ready') return plan.value.draft
    return results ? finish(plan.value, results[jobIndex++]) : computeDisplay(plan.value)
  }))
}
