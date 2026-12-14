/** 单条和批量气泡的读取入口。共享计算链路，分别返回完整卡面或带公共快照引用的批次。 */
import type { Context } from '@deepseek-ai/cordis'
import type { TavernSettingsScope } from '../config.js'
import type { HelperDisplaySet } from '../helperRuntime.js'
import { helperSnapshotAt } from '../../core/helperRuntime.js'
import type { TavernState } from '../state.js'
import type { TavernMethodResults, TavernMethodRequests } from '../../remote.js'
import { createDisplayScope, type DisplayScope } from './scope.js'
import { prepareDisplay } from './prepare.js'
import { computeDisplay, computeDisplayBatch } from './compute.js'

export async function renderOutputText(
  ctx: Context, state: TavernState, settings: TavernSettingsScope, request: TavernMethodRequests['renderOutputText'],
): Promise<TavernMethodResults['renderOutputText']> {
  await state.waitForSessionCommits(request.sessionId)
  const scope = createDisplayScope(ctx, state, settings.get(), request.sessionId, [request])
  const { output, helperLookup } = await computeDisplay(await prepareDisplay(scope, request))
  if (!helperLookup) return output
  const displaySet = await scope.helperSet(helperLookup.hasIframeHtml, helperLookup.storyId)
  if (helperLookup.hasIframeHtml) {
    if (displaySet.snapshotError !== undefined) throw displaySet.snapshotError
    if (!displaySet.base) throw new Error('展示结果缺少卡面快照')
    const currentMessageId = displaySet.context(helperLookup.messageId).currentMessageId
    const extras = await scope.helperExtras()
    return {
      ...output,
      helper: helperSnapshotAt(displaySet.base, currentMessageId),
      ...extras,
    }
  }
  return {
    ...output,
    helperContext: displaySet.context(helperLookup.messageId),
  }
}

/**
 * 长历史首屏一次挂载几十个气泡：合并为一批共享绑定、资产、历史与变量的读取，卡面快照、
 * 脚本库与世界书在响应中只出现一次，由客户端按引用重组。单项失败只影响该项。
 */
export async function renderOutputTexts(
  ctx: Context, state: TavernState, settings: TavernSettingsScope, request: TavernMethodRequests['renderOutputTexts'],
): Promise<TavernMethodResults['renderOutputTexts']> {
  await state.waitForSessionCommits(request.sessionId)
  const scope = createDisplayScope(ctx, state, settings.get(), request.sessionId, request.items)
  const plans = await Promise.allSettled(request.items.map(item => prepareDisplay(scope, item)))
  const drafts = await computeDisplayBatch(plans)
  const lookups = drafts.flatMap((res) => (res.status === 'fulfilled' && res.value.helperLookup ? [res.value.helperLookup] : []))
  const needSnapshot = lookups.some((lookup) => lookup.hasIframeHtml)
  let displaySet: HelperDisplaySet | undefined
  let displaySetError: unknown
  if (lookups.length > 0) {
    try {
      displaySet = await scope.helperSet(needSnapshot, lookups[0]!.storyId)
    } catch (error) {
      displaySetError = error
    }
  }
  let extras: Awaited<ReturnType<DisplayScope['helperExtras']>> | undefined
  let extrasError: unknown
  if (needSnapshot && displaySet && displaySet.snapshotError === undefined) {
    try {
      extras = await scope.helperExtras()
    } catch (error) {
      extrasError = error
    }
  }
  const batch: TavernMethodResults['renderOutputTexts'] = { items: [] }
  const failItem = (reason: unknown) => ({ ok: false as const, error: reason instanceof Error ? reason.message : String(reason) })
  for (const result of drafts) {
    if (result.status === 'rejected') {
      batch.items.push(failItem(result.reason))
      continue
    }
    const { output, helperLookup } = result.value
    const { cardCss, greetings, ...outputWithoutShared } = output
    if (cardCss) batch.cardCss ??= cardCss
    batch.greetings ??= greetings
    const shared = {
      ...outputWithoutShared,
      ...(cardCss ? { cardCssRef: true as const } : {}),
      ...(batch.greetings === greetings ? { greetingsRef: true as const } : { greetings }),
    }
    if (!helperLookup) {
      batch.items.push({ ok: true, value: shared })
      continue
    }
    if (!displaySet) {
      batch.items.push(failItem(displaySetError ?? '展示结果缺少剧情上下文'))
      continue
    }
    try {
      if (helperLookup.hasIframeHtml) {
        if (displaySet.snapshotError !== undefined) throw displaySet.snapshotError
        if (!displaySet.base) throw new Error('展示结果缺少卡面快照')
        const currentMessageId = displaySet.context(helperLookup.messageId).currentMessageId
        if (!extras) throw extrasError ?? new Error('展示结果缺少脚本库或世界书上下文')
        batch.helperBase ??= displaySet.base
        if (!batch.helperScripts) Object.assign(batch, extras)
        batch.items.push({ ok: true, value: { ...shared, helperMessageId: currentMessageId, helperExtras: true } })
      } else {
        const helperContext = displaySet.context(helperLookup.messageId)
        batch.items.push({ ok: true, value: { ...shared, helperContext } })
      }
    } catch (error) {
      batch.items.push(failItem(error))
    }
  }
  return batch
}
