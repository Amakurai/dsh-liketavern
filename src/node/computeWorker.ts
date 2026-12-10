/** worker 的纯计算入口；不读取工作区，不接触宿主、会话或网络。重模板依赖按需动态装载，纯正则与无模板组装走快路径。 */
import { parentPort, workerData } from 'node:worker_threads'
import { applyRegexRules } from '../core/regex.js'
import { measureTemplateJson, templateExecutionBudget, type TemplateExecutionBudget } from '../core/templateBudget.js'
import type { assemblePrompt } from '../core/assemble.js'
import type { evaluateWorldInfo } from '../core/worldbook.js'
import type { MacroContext, WorldInfoEntry } from '../core/types.js'
import type { TemplateContext, TemplateScopes, TemplateRegexDescriptor } from '../core/template.js'
import type { TemplateReplay } from '../core/templateReplay.js'
import type { TemplateMessageVariables } from '../core/templateMessageVariables.js'
import type { TemplateDisplayBodySlice, TemplateDisplayPart } from '../core/templateDisplay.js'
import type { presentTemplateDisplayResult } from './templateDisplay.js'
import type { TemplateContinuation } from '../core/templateContinuation.js'

type SerializableMacros = Omit<MacroContext, 'random' | 'onUnknown'>
type AssembleTemplatesWire = Omit<TemplateContext, 'entries' | 'presets' | 'history'> & {
  cardDataOmitted?: true
  entries?: TemplateContext['entries']
  presets?: TemplateContext['presets']
  history?: TemplateContext['history']
}
type AssembleWiEvaluationWire = Omit<ComputeJobs['wi']['input'], 'messages'> & {
  messages?: ComputeJobs['wi']['input']['messages']
}
export interface ComputeJobs {
  assemble: {
    input: Omit<Parameters<typeof assemblePrompt>[0], 'estimateTokens' | 'macroCtx' | 'renderTemplate' | 'transformPrompt'> & { macroCtx: SerializableMacros; seed: number; templates?: AssembleTemplatesWire; templateContinuation?:TemplateContinuation; wiEvaluation?: AssembleWiEvaluationWire }
    output: ReturnType<typeof assemblePrompt> & { templateVariables?: TemplateScopes; templateMessageVariables?:TemplateMessageVariables; templateRegexRules?: TemplateRegexDescriptor[]; templateHasMessageRegex?: boolean; templateReplay?:TemplateReplay; templateContinuation?:TemplateContinuation; evaluatedWi?: ReturnType<typeof evaluateWorldInfo>; deltaDropped?: number }
  }
  wi: {
    input: Omit<Parameters<typeof evaluateWorldInfo>[0], 'estimateTokens' | 'random'> & { seed: number; templates?: TemplateContext }
    output: ReturnType<typeof evaluateWorldInfo>
  }
  render: {
    input: { text: string; rules: Parameters<typeof applyRegexRules>[1]; macroCtx: SerializableMacros; depth?: number }
    output: ReturnType<typeof applyRegexRules>
  }
  template: {
    input: { texts: string[]; context: TemplateContext; decorateOutput?: boolean; preserveCustomTags?: boolean; replay?:TemplateReplay; templateContinuation?:TemplateContinuation }
    output: { texts: string[]; parts:TemplateDisplayPart[][]; bodySlices?:Array<TemplateDisplayBodySlice|undefined>; variables: TemplateScopes; messageVariables:TemplateMessageVariables; templateContinuation?:TemplateContinuation }
  }
  display: {
    input: {parts:TemplateDisplayPart[];rules:Parameters<typeof applyRegexRules>[1];macroCtx:SerializableMacros;depth?:number;appendMvuPlaceholder?:boolean}
    output: ReturnType<typeof presentTemplateDisplayResult>
  }
  renderBatch: {
    input: {
      rules: Parameters<typeof applyRegexRules>[1]
      macroCtx: SerializableMacros
      items: Array<
        | { kind: 'render'; text: string; depth?: number }
        | { kind: 'display'; parts: TemplateDisplayPart[]; depth?: number; appendMvuPlaceholder?: boolean }
      >
    }
    output: Array<
      | { ok: true; kind: 'render'; value: ReturnType<typeof applyRegexRules> }
      | { ok: true; kind: 'display'; value: ReturnType<typeof presentTemplateDisplayResult> }
      | { ok: false; error: string }
    >
  }
}

/** 按任务类别懒加载重依赖，保证纯正则渲染冷启动不解析 QuickJS/模板编排模块。 */
let displayModPromise: Promise<typeof import('./templateDisplay.js')> | undefined
const loadDisplay = () => (displayModPromise ??= import('./templateDisplay.js'))

let wiModsPromise: Promise<{
  evaluateWorldInfo: typeof import('../core/worldbook.js').evaluateWorldInfo
  createTurnRandom: typeof import('../core/macros.js').createTurnRandom
  estimateTokens: typeof import('../core/tokenize.js').estimateTokens
}> | undefined
const loadWiMods = () => (wiModsPromise ??= Promise.all([
  import('../core/worldbook.js'),
  import('../core/macros.js'),
  import('../core/tokenize.js'),
]).then(([wb, macros, tok]) => ({
  evaluateWorldInfo: wb.evaluateWorldInfo,
  createTurnRandom: macros.createTurnRandom,
  estimateTokens: tok.estimateTokens,
})))

let loreModsPromise: Promise<{
  normalizeTemplateLore: typeof import('../core/templateLore.js').normalizeTemplateLore
  parseTemplatePlacement: typeof import('../core/templatePlacement.js').parseTemplatePlacement
}> | undefined
const loadLoreMods = () => (loreModsPromise ??= Promise.all([
  import('../core/templateLore.js'),
  import('../core/templatePlacement.js'),
]).then(([lore, placement]) => ({
  normalizeTemplateLore: lore.normalizeTemplateLore,
  parseTemplatePlacement: placement.parseTemplatePlacement,
})))

let planModPromise: Promise<typeof import('./templatePlan.js')> | undefined
const loadPlan = () => (planModPromise ??= import('./templatePlan.js'))

let replayCoreModPromise: Promise<typeof import('../core/templateReplay.js')> | undefined
const loadReplayCore = () => (replayCoreModPromise ??= import('../core/templateReplay.js'))

let templateRuntimeModsPromise: Promise<{
  TemplateSandbox: typeof import('./templateSandbox.js').TemplateSandbox
  prepareContinuedTemplate: typeof import('./templateContinuation.js').prepareContinuedTemplate
  exportTemplateContinuation: typeof import('./templateContinuation.js').exportTemplateContinuation
  parseTemplateContinuation: typeof import('../state/templateContinuation.js').parseTemplateContinuation
  templatePreloadRevision: typeof import('../state/templateContinuation.js').templatePreloadRevision
  containsTemplateOutlet: typeof import('./templateOutlets.js').containsTemplateOutlet
  TemplateWorkerCache: typeof import('./templateWorkerCache.js').TemplateWorkerCache
  templateWorkerCacheKey: typeof import('./templateWorkerCache.js').templateWorkerCacheKey
  templateReplayDigest: typeof import('./templateWorkerCache.js').templateReplayDigest
}> | undefined
const loadTemplateRuntimeMods = () => (templateRuntimeModsPromise ??= Promise.all([
  import('./templateSandbox.js'),
  import('./templateContinuation.js'),
  import('../state/templateContinuation.js'),
  import('./templateOutlets.js'),
  import('./templateWorkerCache.js'),
]).then(([sandbox, cont, stateCont, outlets, cache]) => ({
  TemplateSandbox: sandbox.TemplateSandbox,
  prepareContinuedTemplate: cont.prepareContinuedTemplate,
  exportTemplateContinuation: cont.exportTemplateContinuation,
  parseTemplateContinuation: stateCont.parseTemplateContinuation,
  templatePreloadRevision: stateCont.templatePreloadRevision,
  containsTemplateOutlet: outlets.containsTemplateOutlet,
  TemplateWorkerCache: cache.TemplateWorkerCache,
  templateWorkerCacheKey: cache.templateWorkerCacheKey,
  templateReplayDigest: cache.templateReplayDigest,
})))

/** 只检查会成为正文的字段，避免为检测标记把包含重复长历史的整个任务编码两遍。 */
function hasTemplateText(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('<%') || value.includes('{{outletPromptsInjected:')
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(hasTemplateText)
  return Object.values(value).some(hasTemplateText)
}

let sandboxCache: import('./templateWorkerCache.js').TemplateWorkerCache | undefined
function safeDispose(sandbox?: { dispose(): void } | null): void {
  try { sandbox?.dispose() } catch {}
}
async function compute(request: typeof workerData):Promise<void> {
  const requestId = request.id
  let cacheKey:string|undefined,cacheHit=false
  let templateClass: typeof import('./templateSandbox.js').TemplateSandbox | null = null
  const send=(message:Record<string,unknown>)=>parentPort!.postMessage({id:requestId,...message})
  try {
    const { kind, input } = request
    let replayWork = 0
    if (request.budget === undefined && (input.replay || input.templateContinuation?.replay)) {
      const { measureTemplateReplayWork } = await loadReplayCore()
      replayWork = Math.max(
        input.replay ? measureTemplateReplayWork(input.replay) : 0,
        input.templateContinuation?.replay ? measureTemplateReplayWork(input.templateContinuation.replay) : 0,
      )
    }
    const budget: TemplateExecutionBudget = request.budget ?? templateExecutionBudget(
      Math.max(measureTemplateJson(input), replayWork),
      undefined,
      kind === 'render' || kind === 'display' || kind === 'renderBatch' ? 'display' : 'template',
    )
    const rehydrateTemplateCard = (card: Record<string, unknown> | undefined): Record<string, unknown> | undefined => {
      if (!card || 'data' in card) return card
      const { creatorcomment: _creatorcomment, ...data } = card
      return { ...card, data }
    }
    const assembleWiEvaluation = kind === 'assemble' && input.wiEvaluation
      ? (input.wiEvaluation.messages
          ? input.wiEvaluation
          : {
              ...input.wiEvaluation,
              messages: Array.isArray(input.historyChatFlags)
                ? input.history.filter((_: unknown, index: number) => input.historyChatFlags[index])
                : input.history,
            })
      : undefined
    const assembleTemplates: TemplateContext | undefined = kind === 'assemble' && input.templates
      ? (() => {
          const { cardDataOmitted, ...templatesRest } = input.templates
          return {
            ...templatesRest,
            card: cardDataOmitted ? (rehydrateTemplateCard(templatesRest.card) ?? templatesRest.card) : templatesRest.card,
            entries: templatesRest.entries ?? assembleWiEvaluation?.entries ?? [],
            presets: templatesRest.presets ?? input.preset.entries.filter((e: { enabled: boolean }) => e.enabled),
            history: templatesRest.history ?? input.history,
          }
        })()
      : undefined
    const hasActiveTemplateState = Boolean(
      assembleTemplates && (
        assembleTemplates.helperMvu !== undefined
        || Object.keys(assembleTemplates.variables.global).length
        || Object.keys(assembleTemplates.variables.local).length
        || Object.keys(assembleTemplates.variables.message).length
        || Object.keys(assembleTemplates.messageVariables?.snapshots ?? {}).length
      )
    )
    let needsTemplates = false
    if (kind === 'template') {
      needsTemplates = true
    } else if (kind === 'wi' && input.templates && input.entries.length > 0) {
      const { normalizeTemplateLore } = await loadLoreMods()
      needsTemplates = input.entries.some((raw: WorldInfoEntry) => {
        const entry = normalizeTemplateLore(raw)
        return entry.enabled && Boolean(entry.templateCondition)
      })
    } else if (kind === 'assemble' && assembleTemplates) {
      // 禁用历史 EJS 求值时（live 管线），历史正文与 lastUserMessage/lastCharMessage/lastMessage
      // 里的字面 `<%` 不应触发 QuickJS 冷启动。
      const historyFlags = Array.isArray(input.historyTemplateFlags) ? input.historyTemplateFlags as readonly boolean[] : undefined
      const scanHistory = historyFlags
        ? input.history.filter((_: unknown, index: number) => historyFlags[index] !== false)
        : input.history
      const scanMacroCtx = historyFlags && historyFlags.every(flag => !flag)
        ? { ...input.macroCtx, lastUserMessage: '', lastCharMessage: '', lastMessage: '' }
        : input.macroCtx
      needsTemplates = Boolean(
        input.templateContinuation || hasActiveTemplateState || assembleTemplates.regexRules?.length
        || [input.card, input.preset, input.personaDescription, scanHistory, input.wi, input.wiEvaluation?.entries,
          input.memories, input.worldDeltas, input.authorNote, input.journalText,
          input.regexRules, scanMacroCtx, assembleTemplates.variables,
          assembleTemplates.messageVariables, assembleTemplates.entries, assembleTemplates.presets].some(hasTemplateText)
      )
      if (!needsTemplates) {
        const entriesToCheck = input.wiEvaluation?.entries && input.wiEvaluation.entries !== assembleTemplates.entries
          ? [...assembleTemplates.entries, ...input.wiEvaluation.entries]
          : assembleTemplates.entries
        if (entriesToCheck.length > 0) {
          const { normalizeTemplateLore, parseTemplatePlacement } = await loadLoreMods()
          needsTemplates = entriesToCheck.some((raw: WorldInfoEntry) => {
            const entry = normalizeTemplateLore(raw)
            // 预处理必须计入：仅靠 @@preprocessing（正文装饰器）或 [Preprocessing]（注释标记）触发的条目
            // 可能完全没有 EJS，漏判会让预处理静默不执行（键与正文不展开），而不是明确失败。
            return entry.enabled && (entry.templatePreload || entry.templatePreprocessing || /^\[Preprocessing\]/i.test(entry.comment)
              || entry.templateCondition || parseTemplatePlacement(entry.comment)
              || /^\[(InitialVariables|RENDER:BEFORE|RENDER:AFTER)\]/i.test(entry.comment)
              || /^\[(?:GENERATE|RENDER|PRELOAD)\b/i.test(entry.comment) || /^\s*@INJECT\b/.test(entry.content) || /^@INJECT\b/i.test(entry.comment))
          })
        }
      }
    }
    const runtimeMods = needsTemplates ? await loadTemplateRuntimeMods() : null
    templateClass = runtimeMods?.TemplateSandbox ?? null
    // 输入解析、预加载与重放都计入计算预算；只有受信模块加载和沙箱初始化走装载预算。
    await templateClass?.prepare(phase => send({ [phase]: true }))
    const beginComputing = () => send({ computing: true })
    const incomingReplay=kind==='assemble' ? input.templateContinuation?.replay : kind==='template' ? input.replay : undefined
    const incomingContext=kind==='assemble' ? assembleTemplates : input.context
    const incomingKey=runtimeMods
      ? ('incomingKey' in request ? (request.incomingKey as string | undefined) : runtimeMods.templateWorkerCacheKey(incomingReplay,incomingContext))
      : undefined
    const ensureCache = () => (sandboxCache ??= new runtimeMods!.TemplateWorkerCache())
    if(!needsTemplates||kind==='wi'||kind==='render'||kind==='display'||kind==='renderBatch')cacheKey=sandboxCache?.key
    else if(!incomingKey)sandboxCache?.clear()
    const restoreCached=()=> {
      const cached=ensureCache().take(incomingKey,incomingReplay,budget.inputChars)
      cacheHit=Boolean(cached)
      return cached
    }
    let value: unknown
    if (kind === 'assemble') {
      const { assembleTemplatePlan } = await loadPlan()
      beginComputing()
      const assembleInput = (assembleTemplates || assembleWiEvaluation)
        ? {
            ...input,
            ...(assembleTemplates ? { templates: assembleTemplates } : {}),
            ...(assembleWiEvaluation ? { wiEvaluation: assembleWiEvaluation } : {}),
          }
        : input
      const sandbox = runtimeMods && assembleTemplates ? await runtimeMods.prepareContinuedTemplate(runtimeMods.TemplateSandbox,assembleTemplates,input.templateContinuation,restoreCached) : null
      beginComputing()
      let retained=false
      try {
        const assembled=assembleTemplatePlan(assembleInput,sandbox)
        sandbox?.sticky('finish')
        // replay() 必须是最后一次查询；它也记录变量导出，缓存 VM 必须与回传日志精确对齐。
        const result={...assembled,...(sandbox && runtimeMods && assembleTemplates ? {templateMessageVariables:sandbox.messageVariables(),
          templateContinuation:runtimeMods.exportTemplateContinuation(sandbox,assembleTemplates),templateRegexRules:sandbox.regexDescriptors(),templateHasMessageRegex:sandbox.hasMessageRegex(),templateReplay:sandbox.replay()} : {})}
        value=result
        if(sandbox && assembleTemplates && result.templateReplay) {cacheKey=ensureCache().keep(sandbox,result.templateReplay,assembleTemplates);retained=true}
      } finally { if(!retained)safeDispose(sandbox) }
    }
    else if (kind === 'template') {
      const [{ templateReplayGenerationContext }, { normalizeTemplateLore }, { renderTemplateDisplay }] = await Promise.all([
        loadReplayCore(),
        loadLoreMods(),
        loadDisplay(),
      ])
      beginComputing()
      const continuation=input.templateContinuation && runtimeMods!.parseTemplateContinuation(input.templateContinuation)
      if(continuation && (!input.replay || continuation.preloadRevision!==runtimeMods!.templatePreloadRevision(templateReplayGenerationContext(input.replay))
        || continuation.replay && continuation.replay !== input.replay && runtimeMods!.templateReplayDigest(continuation.replay)!==runtimeMods!.templateReplayDigest(input.replay))) throw new Error('回复 sticky 状态与生成日志不一致')
      let sandbox: import('./templateSandbox.js').TemplateSandbox
      let freshRenderRecording = false
      if (input.replay) {
        sandbox = restoreCached() ?? await templateClass!.rebuild(input.replay)
      } else if (
        input.context.phase === 'render'
        && input.context.helperMvu === undefined
        && Object.keys(input.context.messageVariables?.snapshots ?? {}).length === 0
      ) {
        // 纯文本卡走快路径后，回复阶段首次按需建沙箱：以空历史 generate 基线开启录制并经 resume 切入 render，
        // 既不破坏 render 初始空快照校验（且排除带 helperMvu 的场景），又使回复注册跨轮 sticky 闭包时导出的 replay 满足 phase === 'generate' 与操作录制契约。
        freshRenderRecording = true
        const generateBase: TemplateContext = {
          ...input.context,
          phase: 'generate',
          history: [],
          historyIdentities: [],
          messageVariables: { version: 1, snapshots: {} },
          renderMessages: undefined,
        }
        sandbox = await templateClass!.create(generateBase, true)
        try {
          sandbox.sticky('begin')
          sandbox.sticky('finish')
          sandbox.resume(input.context)
        } catch (error) {
          safeDispose(sandbox)
          throw error
        }
      } else {
        sandbox = await templateClass!.create(input.context)
      }
      beginComputing()
      let retained=false
      try {
        if(input.replay)sandbox.resume(input.context)
        if(continuation && JSON.stringify(continuation.state)!==JSON.stringify(sandbox.stickyState())) throw new Error('回复 sticky 注册表与已提交状态不一致')
        const entries = (input.context as TemplateContext).entries.map(normalizeTemplateLore)
        const rendered=input.texts.map((text: string,index:number) => {
          const meta=sandbox.setMessageContext(input.context.renderMessages?.[index] ?? null)
          if(input.context.phase==='render') return renderTemplateDisplay(text,entries,sandbox,meta,Boolean(input.decorateOutput),input.preserveCustomTags?{preserveCustomTags:true}:undefined)
          const raw=sandbox.render(text)
          const rendered=runtimeMods!.containsTemplateOutlet(raw) ? sandbox.resolveOutlets(raw) : raw
          return {text:rendered,parts:[{kind:'markdown' as const,text:rendered}],bodySlice:undefined}
        })
        // replay() 必须是最后一次查询；先读取 variables / messageVariables，再按需导出跨轮 continuation，确保缓存 VM 与日志对齐。
        // 调用方显式传入 replay 但未请求 templateContinuation 时保持既有返回结构，不额外附带 continuation。
        const variables = sandbox.variables()
        const messageVariables = sandbox.messageVariables()
        let templateContinuation: TemplateContinuation | undefined
        if (input.templateContinuation || freshRenderRecording) {
          const exportedContinuation = runtimeMods!.exportTemplateContinuation(sandbox, input.context, true)
          if (input.templateContinuation) {
            templateContinuation = { ...exportedContinuation, preloadRevision: input.templateContinuation.preloadRevision }
          } else if (
            exportedContinuation.replay
            || exportedContinuation.state.prompts.length
            || exportedContinuation.state.regex.basic.length
            || exportedContinuation.state.regex.generate.length
            || exportedContinuation.state.regex.message.length
            || exportedContinuation.state.tombstones.prompts.length
            || exportedContinuation.state.tombstones.basic.length
            || exportedContinuation.state.tombstones.generate.length
            || exportedContinuation.state.tombstones.message.length
          ) {
            templateContinuation = exportedContinuation
          }
        }
        const bodySlices = rendered.map((r: { bodySlice?: TemplateDisplayBodySlice }) => r.bodySlice)
        const result = {
          texts: rendered.map((r: { text: string }) => r.text),
          parts: rendered.map((r: { parts: TemplateDisplayPart[] }) => r.parts),
          ...(bodySlices.some((slice: TemplateDisplayBodySlice | undefined) => slice !== undefined) ? { bodySlices } : {}),
          variables,
          messageVariables,
          ...(templateContinuation ? { templateContinuation } : {}),
        }
        value = result
        if (result.templateContinuation?.replay) { cacheKey = ensureCache().keep(sandbox, result.templateContinuation.replay, input.context); retained = true }
      }
      finally { if(!retained)safeDispose(sandbox) }
    }
    else if (kind === 'wi') {
      const [{ evaluateWorldInfo, createTurnRandom, estimateTokens }, loreMods] = await Promise.all([
        loadWiMods(),
        input.templates ? loadLoreMods() : Promise.resolve(null),
      ])
      beginComputing()
      const sandbox = templateClass ? await templateClass.create(input.templates) : null
      beginComputing()
      try {
        const entries = (loreMods ? input.entries.map(loreMods.normalizeTemplateLore) : input.entries).map((entry: WorldInfoEntry) => {
          if (!entry.enabled || !entry.templateCondition) return entry
          if (!sandbox!.condition(entry.templateCondition)) return { ...entry, enabled:false }
          return { ...entry, content:`<% /* conditional lore */ %>${entry.content}` }
        })
        value = evaluateWorldInfo({ ...input, entries, estimateTokens, random: createTurnRandom(input.seed) })
      } finally { safeDispose(sandbox) }
    }
    else if (kind === 'render') { beginComputing(); value = applyRegexRules(input.text, input.rules, { scope: 'output', timing: 'render', ...(input.depth !== undefined ? { depth: input.depth } : {}) }, input.macroCtx) }
    else if (kind === 'display') {
      const { presentTemplateDisplayResult } = await loadDisplay()
      beginComputing()
      value = presentTemplateDisplayResult(
        input.parts,
        input.rules,
        input.macroCtx,
        input.depth,
        input.appendMvuPlaceholder ? { appendMvuPlaceholder: true } : undefined,
      )
    }
    else if (kind === 'renderBatch') {
      const needsDisplay = (input.items as ComputeJobs['renderBatch']['input']['items']).some(item => item.kind === 'display')
      const displayMod = needsDisplay ? await loadDisplay() : null
      beginComputing()
      value = input.items.map((item: ComputeJobs['renderBatch']['input']['items'][number]) => {
        try {
          if (item.kind === 'render') {
            return { ok: true as const, kind: 'render' as const, value: applyRegexRules(item.text, input.rules, { scope: 'output', timing: 'render', ...(item.depth !== undefined ? { depth: item.depth } : {}) }, input.macroCtx) }
          }
          return {
            ok: true as const,
            kind: 'display' as const,
            value: displayMod!.presentTemplateDisplayResult(
              item.parts,
              input.rules,
              input.macroCtx,
              item.depth,
              item.appendMvuPlaceholder ? { appendMvuPlaceholder: true } : undefined,
            ),
          }
        } catch (error) {
          const message = error instanceof Error ? (error.message || error.name || '展示正则计算失败') : (String(error) || '展示正则计算失败')
          return { ok: false as const, error: message }
        }
      })
    }
    else throw new Error('未知提示词任务')
    measureTemplateJson(value, budget.outputChars)
    send({ value, cacheKey, cacheHit })
  } catch (error) {
    sandboxCache?.clear()
    // 空消息错误不能被 host 当成成功：这里保证 error 字段始终是非空失败原因。
    const message=error instanceof Error ? (error.message || error.name || '模板计算失败') : (String(error) || '模板计算失败')
    send({ error: message })
  } finally {
    templateClass?.clearPhaseReporter?.()
  }
}

if(parentPort)parentPort.on('message',request=>{void compute(request)})
