/** 单次消息展示的读取范围。按需合并历史与模板快照读取，不缓存跨请求的剧情状态。 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { TavernConfigRaw } from '../config.js'
import { hasApplicableOrMalformedRegex, hasDepthScopedRegex } from '../../core/regex.js'
import { expandIdentityMacros } from '../../core/macros.js'
import { chatPickSeed } from '../../core/binding.js'
import { DEFAULT_USER_NAME } from '../../core/persona.js'
import { cardGreetingVariants, isTavernGreetingEvent } from '../../core/greetingLog.js'
import { CHAT_BOOK_CORRUPT_MESSAGE, loadBoundLoreEntries } from '../pipeline.js'
import { templateCardData } from '../../core/templateAssets.js'
import { characterPromptName } from '../../core/characterData.js'
import { loadTemplateMetadata, loadTemplateOutputs } from '../../state/template.js'
import { loadGreetingDisplaySafe, type GreetingDisplayRecord } from '../../state/greetingDisplay.js'
import { loadTemplateAvatars } from '../templateAvatar.js'
import { displaySessionHasUserMessage, readDisplaySessionEvents } from '../sessionEvents.js'
import { continuationDisplaySources } from '../../core/continuationDisplay.js'
import { getHelperWorldbookContext } from '../helperWorldbook.js'
import { loadHelperDisplaySet } from '../helperRuntime.js'
import type { TavernState } from '../state.js'
import type { ComputeJobs } from '../computeWorker.js'
import type { TemplateContext } from '../../core/template.js'
import type { TavernMethodRequests } from '../../remote.js'

export type DisplayItem = TavernMethodRequests['renderOutputTexts']['items'][number]

/** 后续步骤只拿到展示用的值和读取函数，工作区句柄留在加载器内部。 */
export interface DisplayScope {
  settings: TavernConfigRaw
  liveEvents: readonly SessionEvent[] | undefined
  canSwipeGreeting: boolean
  binding(): ReturnType<TavernState['loadBinding']>
  displayEvents(): Promise<readonly SessionEvent[]>
  firstGreeting(): Promise<{ seq: number; messageId: string } | null>
  greetingDisplay(): Promise<GreetingDisplayRecord | null>
  continuationSources: typeof continuationDisplaySources
  templateOutputs(ids: readonly number[]): ReturnType<typeof loadTemplateOutputs>
  assets(): Promise<{
    renderContext: {
      rules: Awaited<ReturnType<TavernState['rulesFor']>>
      macroCtx: ComputeJobs['renderBatch']['input']['macroCtx']
    }
    hasRenderRegex: boolean
    hasDepthRenderRegex: boolean
    names: { char: string; user: string }
    greetings: string[]
    cardCss: string
  }>
  previewContext(): Promise<{
    chatBookCorrupt: boolean
    context: Omit<TemplateContext, 'history' | 'now' | 'seed' | 'phase'>
  }>
  helperSet(withSnapshot: boolean, storyId: string): ReturnType<typeof loadHelperDisplaySet>
  helperExtras(): Promise<{
    helperScripts: Awaited<ReturnType<TavernState['getSessionHelperScripts']>>
    helperWorldbooks: Awaited<ReturnType<typeof getHelperWorldbookContext>>
  }>
}

function once<T>(load: () => Promise<T>): () => Promise<T> {
  let value: Promise<T> | undefined
  return () => value ??= load()
}

/** 调用方先等待楼层提交，随后整批固定同一份配置、绑定和在线事件。惰性读取只活到这次 RPC 结束。 */
export function createDisplayScope(
  ctx: Context,
  state: TavernState,
  settings: TavernConfigRaw,
  sessionId: string,
  items: readonly DisplayItem[],
): DisplayScope {
  const liveEvents = ctx.sessions.get(sessionId as Session['id'])?.snapshotEvents()
  const binding = once(() => state.loadBinding(sessionId))
  const displayEvents = once(async () => liveEvents ?? readDisplaySessionEvents(ctx, sessionId))
  const continuationCache = new Map<string, ReturnType<typeof continuationDisplaySources>>()
  const continuationSources = (events: readonly SessionEvent[], messageId: number, text: string) => {
    const key = `${messageId}\0${text}`
    const hit = continuationCache.get(key)
    if (hit !== undefined) return hit
    const computed = continuationDisplaySources(events, messageId, text)
    continuationCache.set(key, computed)
    return computed
  }
  const firstGreeting = once(async (): Promise<{ seq: number; messageId: string } | null> => {
    const events = await displayEvents().catch(() => null)
    if (!events) return null
    for (const event of events) {
      if (event.type !== 'assistant/message') continue
      if ('surfaceOp' in event && event.surfaceOp !== undefined && event.surfaceOp !== 'append') continue
      if (isTavernGreetingEvent(event)) {
        return { seq: event.seq, messageId: String(event.data.message.id) }
      }
    }
    return null
  })
  const assets = once(async () => {
    const current = await binding()
    if (!current?.storyId) throw new Error('展示请求缺少剧情绑定')
    const [rules, ws, persona, story, cardCss] = await Promise.all([
      state.rulesFor(current),
      state.loadCharacter(current.cardId),
      state.resolvePersona(current.personaId),
      state.storyWorkspace(current.cardId, current.storyId),
      state.loadCharacterCustomCss(current.cardId),
    ])
    const names = { char: ws ? characterPromptName(ws.card) : 'Assistant', user: persona?.name.trim() || DEFAULT_USER_NAME }
    const greetings = (ws ? cardGreetingVariants(ws.card.firstMes, ws.card.alternateGreetings) : []).map((g) =>
      expandIdentityMacros(g, names),
    )
    const hasRenderRegex = hasApplicableOrMalformedRegex(rules, { scope: 'output', timing: 'render' })
    const hasDepthRenderRegex = hasRenderRegex && hasDepthScopedRegex(rules, { scope: 'output', timing: 'render' })
    const renderContext = { rules, macroCtx: { ...names, outlets: {}, pickSeed: chatPickSeed(current) } }
    const view = { renderContext, hasRenderRegex, hasDepthRenderRegex, names, greetings, cardCss }
    return { view, ws, persona, story }
  })
  const greetingDisplay = once(async (): Promise<GreetingDisplayRecord | null> => {
    const { story } = await assets()
    return loadGreetingDisplaySafe(story.fs, (error) => {
      try {
        ctx.logger.warn(`dsh-tavern: 开场白展示原稿读取失败，降级使用宿主消息正文：${error instanceof Error ? error.message : String(error)}`)
      } catch { /* 日志失败不阻断展示 */ }
    })
  })
  const validId = (id: number | undefined): id is number => id !== undefined && Number.isSafeInteger(id) && id >= 0
  const prefetchedOutputs = once(async (): Promise<{ covered: ReadonlySet<number>; outputs: Awaited<ReturnType<typeof loadTemplateOutputs>> } | null> => {
    const validItems = items.filter((item): item is DisplayItem & { messageId: number } => validId(item.messageId))
    if (validItems.length === 0) return { covered: new Set(), outputs: {} }
    const { story } = await assets()
    const events = await displayEvents().catch(() => null)
    if (!events) return null
    const covered = new Set<number>()
    for (const item of validItems) {
      covered.add(item.messageId)
      for (const src of continuationSources(events, item.messageId, item.text ?? '')) {
        if (validId(src.seq)) covered.add(src.seq)
      }
    }
    try {
      const outputs = await loadTemplateOutputs(story.fs, [...covered])
      return { covered, outputs }
    } catch {
      // 某一条历史快照若损坏，退回逐条读取以保持「单项失败只影响该项」。
      return null
    }
  })
  // 只有开场白和独立预览会读取模板环境。整批复用输入，实际计算仍为每条消息创建独立副本。
  const previewContext = once(async () => {
    const current = await binding()
    if (!current) throw new Error('展示请求缺少角色绑定')
    const { story, persona, ws, view: { names } } = await assets()
    const [preset, templates, lore, avatars] = await Promise.all([
      current.presetId ? state.loadPreset(current.presetId) : null,
      loadTemplateMetadata(story.fs),
      loadBoundLoreEntries(state, current, { onCorruptChatBook: 'report', persona }),
      loadTemplateAvatars(state, current.cardId, persona),
    ])
    const chatBookCorrupt = lore.chatBookCorrupt
    if (chatBookCorrupt) {
      try { ctx.logger.warn(`dsh-tavern: 展示渲染降级：${CHAT_BOOK_CORRUPT_MESSAGE}`) } catch { /* 日志失败不阻断展示 */ }
    }
    return {
      chatBookCorrupt,
      context: {
        variables: templates.variables,
        ...names,
        card: ws ? templateCardData(ws.card) : { name: names.char },
        ...avatars,
        entries: lore.entries,
        presets: preset?.entries.filter(e => e.enabled) ?? [],
        sessionId,
        cardId: current.cardId,
      },
    }
  })

  return {
    previewContext,
    settings, liveEvents,
    canSwipeGreeting: Boolean(liveEvents && !displaySessionHasUserMessage(liveEvents)),
    binding,
    assets: async () => (await assets()).view,
    displayEvents,
    firstGreeting,
    greetingDisplay,
    templateOutputs: async (ids: readonly number[]): ReturnType<typeof loadTemplateOutputs> => {
      if (ids.length === 0) return {}
      if (ids.every(validId)) {
        const batch = await prefetchedOutputs()
        if (batch && ids.every((id) => batch.covered.has(id))) return batch.outputs
      }
      const { story } = await assets()
      return loadTemplateOutputs(story.fs, ids)
    },
    continuationSources,
    helperSet: (withSnapshot: boolean, storyId: string) =>
      loadHelperDisplaySet(ctx, state, sessionId, withSnapshot, storyId),
    helperExtras: once(async () => {
      const storyId = (await binding())?.storyId
      if (!storyId) throw new Error('展示请求缺少剧情绑定')
      const [helperScripts, helperWorldbooks] = await Promise.all([
        state.getSessionHelperScripts(sessionId, storyId),
        getHelperWorldbookContext(state, sessionId, storyId),
      ])
      return { helperScripts, helperWorldbooks }
    }),
  }
}
