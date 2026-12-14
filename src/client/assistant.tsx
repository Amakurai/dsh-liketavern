/**
 * 接管 conversation.chat.node / assistant-step：仅 Tavern 会话用「头像 + 正文」排版，
 * 并套 output/render 正则（标记换成 HTML 封面时进 iframe）。
 *
 * 本组件只在当前会话为 Tavern 时才会被登记（见 client/index.tsx）。若仍被挂到
 * 非 Tavern 会话上（切换瞬间），立刻交回空树之外的原生 Markdown 回退，避免挡住 dsh。
 */
import { Fragment, useEffect, useMemo, useRef } from 'react'
import type { ReactNode, ComponentProps } from 'react'
import { JsonBlock, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  collectCrossPartCustomTags,
  DisplayMetaLimitError,
  hideIncompleteHtml,
  htmlSourceFallback,
  mergeDetachedCardStyles,
  presentRenderedOutput,
  presentStreamingOutput,
  presentStreamingParts,
  stripDisplayMeta,
  stripDisplayOpaqueMeta,
  stripDisplayOpaqueMetaParts,
} from '../core/displaySanitize.js'
import { normalizeHostMarkdown } from '../core/hostMarkdown.js'
import { parsePlainDetailsBlocks, type PlainDetailsBlock } from '../core/plainDetails.js'
import { createHtmlTagEndScanner, pickUnusedSentinel } from '../core/plainDetailsSyntax.js'
import { splitTemplateDisplay, type TemplateDisplayPart } from '../core/templateDisplay.js'
import { CHARACTER_CHANGED_EVENT, cachedCharacterDetail, cachedSessionBinding, invalidateCharacter, invalidateSessionBinding } from './cache.js'
import { useGlobalInteractiveCards } from './displayPrefs.js'
import { guardDisplay } from './displayGuard.js'
import { useMarkdownLabels, useT } from './i18n.js'
import { isTavernSession, type UseSessions } from './mode.js'
import { openChildSession } from './openChild.js'
import { BINDING_CHANGED_EVENT, BRANCH_CHANGED_EVENT, TavernInterruptedFloorActions } from './actions.js'
import { isCardHostedInSidebar, markPendingSidebarOpen } from './sidebarCardStore.js'
import { subscribeKeyedWindowEvent } from './windowEvents.js'
import { PlainDetailsFoldView, SpeechBubble } from './speech.js'
import type { TavernSessions } from './navigation.js'
import type { CharacterDetail, SessionBinding, TavernRemote } from './types.js'
import { Btn, Err, Skeleton, useLoader } from './util.js'

interface AssistantBlock {
  kind: string
  text?: string
  attachment?: unknown
  block?: unknown
}

interface AssistantNode {
  location?: { kind?: string; turn?: { status?: string; turn?: number; end?: { data?: { reason?: { kind?: string } } } } }
  data: {
    status: string
    blocks: AssistantBlock[]
    finalNode?: { seq?: number }
  }
}

/** 同一卡片内会改变 output/render、宏或剧情 helper 身份的绑定字段。 */
function displayBindingRevision(binding: SessionBinding, userName?: string): string {
  return JSON.stringify([
    binding.storyId,
    binding.presetId,
    binding.personaId,
    userName ?? '',
    binding.interactiveCards,
    binding.helperMvu === true,
    binding.lorebookIds,
    binding.characterLorebookId,
    binding.useEmbeddedLorebook !== false,
    binding.characterLorebookIds ?? [],
    binding.worldInfo ?? null,
    binding.greetingIndex,
  ])
}

/** 宿主 owner props 里的会话图片加载器（0.2.1-rc.1 起配合 conversation.images.content factory 渲染消息图片）。 */
type MessageImageLoader = (attachmentId: string, signal?: AbortSignal) => Promise<unknown>

/** 宿主 Slot 注入的 Factory 渲染器（调用 conversation.images.content）。 */
type RenderImagesFactorySlot = (
  name: 'conversation.images.content',
  props: {
    images: readonly { attachment: unknown }[]
    loadImage?: MessageImageLoader
    align: 'start' | 'end'
  },
) => ReactNode

/** 兼容直接传入图片渲染回调的测试与辅助调用。 */
type RenderMessageImages = (owner: {
  images: readonly { attachment: unknown }[]
  loadImage?: MessageImageLoader
  align: 'start' | 'end'
}) => ReactNode

function renderAssistantImages(
  images: readonly { attachment: unknown }[],
  renderFactorySlot?: RenderImagesFactorySlot,
  loadImage?: MessageImageLoader,
  renderMessageImages?: RenderMessageImages,
): ReactNode {
  if (images.length === 0) return null
  if (renderFactorySlot && loadImage) {
    return renderFactorySlot('conversation.images.content', { images, loadImage, align: 'start' })
  }
  if (renderMessageImages) {
    return renderMessageImages({ images, ...(loadImage ? { loadImage } : {}), align: 'start' })
  }
  if (renderFactorySlot) {
    return renderFactorySlot('conversation.images.content', { images, loadImage, align: 'start' })
  }
  return null
}

/** fileMentions 的入参（宿主 AssistantNodeView 同款：turn-tail owner）。 */
interface TurnTailOwner {
  turn: { status?: string }
  seq: number
  openFile?: (path: string) => void
}

/**
 * 宿主只允许最终 turn-tail 上已经核验过的路径变成文件链接。角色气泡和原生回退
 * 必须共用同一份解析结果，否则绑定角色后同一句 Markdown 会突然失去文件跳转能力。
 */
function useAssistantOwner(
  node: AssistantNode,
  useTurnData?: (key: string) => unknown,
  openFile?: (path: string) => void,
  fileMentions?: (owner: TurnTailOwner) => ComponentProps<typeof MarkdownText>['fileMentions'],
) {
  const turn = node.location?.kind === 'turn' || node.location?.kind === 'step' ? node.location.turn : undefined
  const tail = useTurnData?.('turn-tail') as { closing?: { finalNode?: { seq?: number; messageId?: string } } | null } | undefined
  const finalSeq = node.data.finalNode?.seq
  // 0.1.7 的中断回复也可能持久化到 turn-tail；只有这个 owner 实际提供消息 ID 时才有宿主操作栏。
  const hasTailActions = finalSeq !== undefined && tail?.closing?.finalNode?.seq === finalSeq
    && typeof tail.closing.finalNode.messageId === 'string'
  const mentionOwner = useMemo<TurnTailOwner | undefined>(() => {
    if (!turn || turn.status !== 'closed' || finalSeq === undefined) return undefined
    if (tail?.closing?.finalNode?.seq !== finalSeq) return undefined
    return { turn, seq: finalSeq, openFile }
  }, [turn, tail, finalSeq, openFile])
  const mentions = useMemo(
    () => (mentionOwner && fileMentions ? fileMentions(mentionOwner) : undefined),
    [fileMentions, mentionOwner],
  )
  return { mentions, hasTailActions }
}

function ReasoningFold(props: { text: string; streaming?: boolean }) {
  const t = useT()
  if (!props.text.trim()) return null
  return (
    <details className="dsh-tavern-reason">
      <summary>{props.streaming ? t('assistant.thinking') : t('assistant.thought')}</summary>
      <pre>{props.text}</pre>
    </details>
  )
}

export function TavernAssistantNode(props: {
  remote: TavernRemote
  sessionId: string
  sessions?: Pick<TavernSessions,'open'|'refresh'|'binding'>
  useSessions?: UseSessions
  node: AssistantNode
  /**
   * 0.1.7 起宿主把同时含思考与正文的步骤拆成两次渲染：reasoning 段放进「用时」折叠区
   * （折叠时隐藏但仍挂载），response 段是正文。忽略它会在折叠区里再挂一整份卡面与脚本。
   */
  groupPart?: string
  loadImage?: MessageImageLoader
  renderFactorySlot?: RenderImagesFactorySlot
  renderMessageImages?: RenderMessageImages
  useTurnData?: (key: string) => unknown
  openFile?: (path: string) => void
  fileMentions?: (owner: TurnTailOwner) => ComponentProps<typeof MarkdownText>['fileMentions']
}) {
  const { remote, sessionId, sessions, node } = props
  const t = useT()
  const markdownLabels = useMarkdownLabels()
  const globalInteractiveCards = useGlobalInteractiveCards()
  const tavern = isTavernSession(props.useSessions, sessionId)
  // 绑定/角色详情走进程内缓存（key=sessionId / cardId）：N 个 assistant 节点共享一次 RPC。
  const bindingLoader = useLoader(() => cachedSessionBinding(remote, sessionId), [remote, sessionId], tavern)
  // 绑定/解绑或修改互动卡开关后，已渲染的楼层要随之切换排版；否则要等重新挂载才更新（操作条与 chip 同样监听）。
  useEffect(() => {
    if (!tavern) return
    return subscribeKeyedWindowEvent(BINDING_CHANGED_EVENT, sessionId, true, bindingLoader.reload)
  }, [tavern, sessionId, bindingLoader.reload])
  // 重拉与读取失败时沿用同一宿主与会话上次确认的绑定，避免短暂故障卸载互动卡；成功解绑仍立即生效。
  const lastBinding = useRef<{ remote: TavernRemote; sessionId: string; binding: SessionBinding | null; userName?: string } | null>(null)
  if (bindingLoader.state.status === 'ready') {
    lastBinding.current = { remote, sessionId, binding: bindingLoader.state.value.binding, userName: bindingLoader.state.value.userName }
  }
  const rememberedBinding = lastBinding.current?.remote === remote && lastBinding.current.sessionId === sessionId ? lastBinding.current : null
  const binding = bindingLoader.state.status === 'ready'
    ? bindingLoader.state.value.binding
    : (bindingLoader.state.status === 'loading' || bindingLoader.state.status === 'error') && rememberedBinding ? rememberedBinding.binding : null
  const userName = bindingLoader.state.status === 'ready'
    ? bindingLoader.state.value.userName
    : (bindingLoader.state.status === 'loading' || bindingLoader.state.status === 'error') && rememberedBinding ? rememberedBinding.userName : undefined
  const detail = useLoader(
    () => cachedCharacterDetail(remote, binding!.cardId),
    [remote, binding?.cardId],
    tavern && binding !== null,
  )
  useEffect(() => {
    if (!tavern || !binding) return
    return subscribeKeyedWindowEvent(CHARACTER_CHANGED_EVENT, binding.cardId, false, detail.reload)
  }, [tavern, binding?.cardId, detail.reload])
  const streaming = node.data.status === 'running'
  const eventBinding=sessions?.binding?.(sessionId)
  const interrupted = node.data.status === 'interrupted'
  // 详情刷新不应短暂改成通用角色名，否则 name 会改变 srcDoc，销毁卡面草稿和脚本运行时。
  const lastDetail = useRef<{ remote: TavernRemote; cardId: string; value: CharacterDetail } | null>(null)
  if (detail.state.status === 'ready' && binding) lastDetail.current = { remote, cardId: binding.cardId, value: detail.state.value }
  const currentDetail = detail.state.status === 'ready' ? detail.state.value
    : binding && lastDetail.current?.remote === remote && lastDetail.current.cardId === binding.cardId ? lastDetail.current.value : undefined
  const name = currentDetail?.name ?? binding?.cardName ?? ''
  const {
    text,
    hasImages,
    supportsBubbleBlocks,
    hasInterleavedImages,
    hasLateReasoning,
    reasoningText,
  } = useMemo(() => {
    let firstImage = -1
    let firstText = -1
    let lastVisibleNonMedia = -1
    let lastReasoning = -1
    let allSupported = true
    const textParts: string[] = []
    const reasoningParts: string[] = []
    const blocks = node.data.blocks
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]!
      if (block.kind === 'image') {
        if (firstImage < 0) firstImage = i
      } else if (block.kind === 'reasoning') {
        lastReasoning = i
        const chunk = block.text ?? ''
        if (chunk.trim()) reasoningParts.push(chunk)
      } else if (block.kind === 'text') {
        if (firstText < 0) firstText = i
        textParts.push(block.text ?? '')
      } else if (block.kind !== 'tool-call') {
        allSupported = false
      }
      if (block.kind !== 'image' && block.kind !== 'tool-call') lastVisibleNonMedia = i
    }
    return {
      text: textParts.join('\n'),
      hasImages: firstImage >= 0,
      supportsBubbleBlocks: allSupported,
      hasInterleavedImages: firstImage >= 0 && lastVisibleNonMedia > firstImage,
      hasLateReasoning: firstText >= 0 && lastReasoning > firstText,
      reasoningText: reasoningParts.join('\n\n---\n\n'),
    }
  }, [node.data.blocks])
  const { mentions, hasTailActions } = useAssistantOwner(node, props.useTurnData, props.openFile, props.fileMentions)

  if (!tavern) {
    return <NativeAssistantFallback {...props} messageId={node.data.finalNode?.seq} mentions={mentions} streaming={streaming} interrupted={interrupted} />
  }
  // 分段思考已经由宿主折叠；只画内容，不再要求用户多展开一层，也不挂角色气泡与脚本。
  if (props.groupPart === 'reasoning') return reasoningText.trim()
    ? <MarkdownText text={reasoningText} streaming={streaming} labels={markdownLabels} /> : null
  const showReasoning = props.groupPart !== 'response'

  // 首次绑定尚未确认时不把 HTML/EJS 原文交给原生 Markdown，避免异步回包前短暂显示源码。
  // 已知绑定的刷新沿用原气泡；失败仍提供可读回退与恢复入口。
  if (bindingLoader.state.status === 'loading' && !rememberedBinding) {
    return <Skeleton height={56} />
  }

  // 失败不是“没有绑定”：保留可读正文并提供就地恢复，重试先清缓存以绕开仍挂起的旧请求。
  const bindingError = bindingLoader.state.status === 'error' ? (
    <div className="dsh-tavern-notice">
      <Err message={t('assistant.bindingLoadFailed', { message: bindingLoader.state.message })} />
      <Btn onClick={() => { invalidateSessionBinding(sessionId); bindingLoader.reload() }}>{t('assistant.retryBinding')}</Btn>
    </div>
  ) : null
  const detailError = binding && detail.state.status === 'error' ? (
    <div className="dsh-tavern-notice">
      <Err message={t('assistant.bindingLoadFailed', { message: detail.state.message })} />
      <Btn onClick={() => { invalidateCharacter(binding.cardId); detail.reload() }}>{t('assistant.retryBinding')}</Btn>
    </div>
  ) : null

  // 仅未进入宿主持久消息操作栏的中断楼层按 turn 补挂；不能因 status=interrupted 就重复挂载。
  const locationTurn =
    node.location && (node.location.kind === 'turn' || node.location.kind === 'step') ? node.location.turn?.turn : undefined
  // 失败时宿主可能同时保留多条不完整的步骤，统一由 turnTail 提供一次重试。
  const interruptedActions =
    interrupted && node.location?.turn?.end?.data?.reason?.kind !== 'error' && !hasTailActions && binding && typeof locationTurn === 'number' && sessions ? (
      <TavernInterruptedFloorActions remote={remote} sessionId={sessionId} sessions={sessions} turn={locationTurn} />
    ) : null

  if (binding && text && supportsBubbleBlocks && !hasInterleavedImages && !hasLateReasoning) {
    const images = hasImages
      ? renderAssistantImages(
          node.data.blocks.filter((block) => block.kind === 'image').map(({ attachment }) => ({ attachment })),
          props.renderFactorySlot,
          props.loadImage,
          props.renderMessageImages,
        )
      : null
    return (
      <div>
        {bindingError}
        {detailError}
        {showReasoning && <ReasoningFold text={reasoningText} streaming={streaming} />}
        <SpeechBubble
          remote={remote}
          sessionId={sessionId}
          cardId={binding.cardId}
          name={name || t('assistant.characterFallback')}
          characterRevision={currentDetail?.revision}
          bindingRevision={displayBindingRevision(binding, userName)}
          rawText={text}
          fileMentions={mentions}
          media={images}
          messageId={node.data.finalNode?.seq}
          streaming={streaming || node.location?.turn?.status === 'open'}
          streamSource={eventBinding?.sessionId===sessionId?eventBinding.eventSource:undefined}
          turn={node.location?.turn?.turn}
          interactiveCards={binding.interactiveCards}
          onMessageBranch={async branch=>{if(!sessions)throw new Error(t('speech.navigationUnavailable'));window.dispatchEvent(new CustomEvent(BRANCH_CHANGED_EVENT,{detail:sessionId}));await openChildSession(sessions,branch.childSessionId,branch.title,sessionId)}}
          onSwipeGreeting={async (index, frameLease) => {
            if (!sessions) throw new Error(t('speech.navigationUnavailable'))
            const keepInSidebar = isCardHostedInSidebar(sessionId, node.data.finalNode?.seq)
            const r = await remote.swipeGreeting({ sessionId, index, ...(frameLease?{frameLease}:{}) })
            if (!r.ok) throw new Error(r.error.message)
            if (keepInSidebar) markPendingSidebarOpen(r.value.childSessionId)
            await openChildSession(sessions, r.value.childSessionId, r.value.title, sessionId)
          }}
        />
        {interrupted && <div className="dsh-tavern-notice">{t('assistant.stopped')}</div>}
        {interruptedActions}
      </div>
    )
  }

  return (
    <div>
      {bindingError}
      <NativeAssistantFallback
        {...props}
        messageId={node.data.finalNode?.seq}
        mentions={mentions}
        streaming={streaming}
        interrupted={interrupted}
        stripMeta
        normalizeMarkdown={globalInteractiveCards && binding?.interactiveCards !== false}
      />
      {interruptedActions}
    </div>
  )
}

function mergeSetPair(a?: ReadonlySet<string>, b?: ReadonlySet<string>): ReadonlySet<string> | undefined {
  if (!a || a.size === 0) return b && b.size > 0 ? b : undefined
  if (!b || b.size === 0) return a
  const merged = new Set<string>(a)
  for (const item of b) merged.add(item)
  return merged
}

/** 线性遮蔽跨插图块中带属性连字符自定义元素的开闭标签，防止单块清理或归一化误删其闭合标签。 */
function maskPreservedCustomElements(
  text: string,
  preserved?: ReadonlySet<string>,
): { masked: string; restore: (value: string) => string } | null {
  if (!preserved || preserved.size === 0 || !text.includes('<')) return null
  const scanTagEnd = createHtmlTagEndScanner(text, text.length, true)
  const ranges: Array<{ start: number; end: number }> = []
  let cursor = 0
  while (cursor < text.length) {
    const open = text.indexOf('<', cursor)
    if (open < 0) break
    let pos = open + 1
    if (text[pos] === '/') pos++
    const nameStart = pos
    if (pos < text.length && /[A-Za-z]/.test(text[pos]!)) {
      pos++
      while (pos < text.length && /[A-Za-z0-9-]/.test(text[pos]!)) pos++
      const next = text[pos]
      const name = text.slice(nameStart, pos).toLowerCase()
      if (preserved.has(name) && (next === undefined || /[\t\n\f\r />]/.test(next))) {
        const end = scanTagEnd(pos)
        if (end > 0) {
          ranges.push({ start: open, end })
          cursor = end
          continue
        }
      }
    }
    cursor = open + 1
  }
  if (ranges.length === 0) return null
  const sentinel = pickUnusedSentinel(text, 'tavernFallbackElem')
  const saved: string[] = []
  let masked = ''
  let last = 0
  for (const [index, range] of ranges.entries()) {
    masked += text.slice(last, range.start) + `${sentinel}${index}${sentinel}`
    saved.push(text.slice(range.start, range.end))
    last = range.end
  }
  masked += text.slice(last)
  const escaped = sentinel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`${escaped}(\\d+)${escaped}`, 'g')
  return {
    masked,
    restore: (value: string) => (value.includes(sentinel) ? value.replace(pattern, (_raw, index: string) => saved[Number(index)] ?? '') : value),
  }
}

function NativeAssistantFallback(props: {
  node: AssistantNode
  messageId?: number
  loadImage?: MessageImageLoader
  renderFactorySlot?: RenderImagesFactorySlot
  renderMessageImages?: RenderMessageImages
  useTurnData?: (key: string) => unknown
  openFile?: (path: string) => void
  fileMentions?: (owner: TurnTailOwner) => ComponentProps<typeof MarkdownText>['fileMentions']
  mentions?: ComponentProps<typeof MarkdownText>['fileMentions']
  streaming: boolean
  interrupted: boolean
  stripMeta?: boolean
  normalizeMarkdown?: boolean
  groupPart?: string
}) {
  const { node, messageId, loadImage, renderFactorySlot, renderMessageImages, mentions, streaming, interrupted, stripMeta, normalizeMarkdown, groupPart } = props
  const t = useT()
  const markdownLabels = useMarkdownLabels()
  const textInteractionSource = !streaming && Boolean(messageId)
  const blocks = node.data.blocks
  const prePassed = useMemo(() => guardDisplay(() => {
    if (!stripMeta) return null
    const indices: number[] = []
    const textParts: TemplateDisplayPart[] = []
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]
      if (!block) continue
      if (groupPart === 'reasoning' && block.kind !== 'reasoning') continue
      if (groupPart === 'response' && block.kind === 'reasoning') continue
      if (block.kind === 'text') {
        indices.push(i)
        textParts.push({ kind: 'markdown', text: block.text ?? '' })
      }
    }
    if (indices.length <= 1) return null
    // 跨插图切分的多段正文先整体过一次机读剥离与自定义伪标签收集，避免 `<think>`/`<UpdateVariable>`/`<Adventurer Profile>` 跨图泄露。
    const stripped = stripDisplayOpaqueMetaParts(textParts, !normalizeMarkdown)
    const texts = new Map<number, string>()
    const markdownTexts: string[] = []
    for (let j = 0; j < indices.length; j++) {
      const value = stripped[j]?.text ?? ''
      texts.set(indices[j]!, value)
      markdownTexts.push(value)
    }
    const cross = collectCrossPartCustomTags(markdownTexts)
    return { texts, cross }
  }), [blocks, groupPart, normalizeMarkdown, stripMeta])
  type PreparedStreamingPart =
    | { kind: 'markdown'; text: string }
    | { kind: 'folds'; folds: PlainDetailsBlock[] }
    | { kind: 'pending' }
  type PreparedStaticPart =
    | { kind: 'markdown'; text: string }
    | { kind: 'folds'; folds: PlainDetailsBlock[] }
    | { kind: 'html-fallback'; text: string }
  type PreparedBlock =
    | { kind: 'markdown'; index: number; text: string }
    | { kind: 'streaming-parts'; index: number; parts: PreparedStreamingPart[]; pendingHtml: boolean; emptyFallback: boolean }
    | { kind: 'static-empty-incomplete'; index: number }
    | { kind: 'static-parts'; index: number; parts: PreparedStaticPart[]; pendingHtml: boolean; emptyFallback: boolean }
    | { kind: 'reasoning'; index: number; text: string }
    | { kind: 'images'; index: number; attachments: Array<{ attachment: unknown }> }
    | { kind: 'unknown'; index: number; block: unknown }

  // 把文本剥离、HTML/折叠拆分与 Markdown 规范化固定在 blocks 与展示模式变化时，避免父级刷新导致重复解析。
  const display = useMemo(() => guardDisplay(() => {
    if (prePassed === undefined) return undefined
    const crossMetaOptions = prePassed?.cross && (
      prePassed.cross.extraLowerPaired
      || prePassed.cross.extraRawPaired
      || prePassed.cross.preservedCustomElements
    )
      ? {
          extraLowerPaired: prePassed.cross.extraLowerPaired,
          extraRawPaired: prePassed.cross.extraRawPaired,
          preservedCustomElements: prePassed.cross.preservedCustomElements,
        }
      : undefined
    const prepared: PreparedBlock[] = []
    const reasoningParts: string[] = []
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]
      if (!block) continue
      if (stripMeta && groupPart === undefined && block.kind === 'reasoning') {
        reasoningParts.push(block.text ?? '')
      }
      // 与宿主 AssistantMarkdown 相同的分段过滤。
      if (groupPart === 'reasoning' && block.kind !== 'reasoning') continue
      if (groupPart === 'response' && block.kind === 'reasoning') continue
      if (block.kind === 'text') {
        const raw = block.text ?? ''
        const cleanText = prePassed ? (prePassed.texts.get(i) ?? '') : raw
        if (!stripMeta) {
          prepared.push({ kind: 'markdown', index: i, text: raw })
        } else if (!normalizeMarkdown) {
          let shown: string
          const preservedMask = prePassed ? maskPreservedCustomElements(cleanText, prePassed.cross.preservedCustomElements) : null
          try {
            const input = preservedMask ? preservedMask.masked : cleanText
            shown = streaming ? presentStreamingOutput(input, false).text : presentRenderedOutput(input, false).text
            if (prePassed) {
              shown = stripDisplayMeta(shown, prePassed.cross.extraCustomTags, { ...crossMetaOptions, keepHtmlWidgets: true })
            }
            if (preservedMask) shown = preservedMask.restore(shown)
          } catch (error) {
            if (error instanceof DisplayMetaLimitError) throw error
            shown = stripDisplayOpaqueMeta(cleanText)
          }
          if (prePassed && !shown.trim()) continue
          prepared.push({ kind: 'markdown', index: i, text: shown })
        } else if (streaming) {
          const preservedMask = prePassed ? maskPreservedCustomElements(cleanText, prePassed.cross.preservedCustomElements) : null
          const streamDisplay = presentStreamingParts(preservedMask ? preservedMask.masked : cleanText, true)
          const liveParts: PreparedStreamingPart[] = []
          for (const part of streamDisplay.parts) {
            if (part.kind === 'markdown') {
              const cleaned = prePassed ? stripDisplayMeta(part.text, prePassed.cross.extraCustomTags, crossMetaOptions) : part.text
              const normalized = normalizeHostMarkdown(cleaned)
              const shown = preservedMask ? preservedMask.restore(normalized) : normalized
              if (!shown.trim()) continue
              liveParts.push({ kind: 'markdown', text: shown })
              continue
            }
            if (part.kind === 'plain-details') {
              const html = preservedMask ? preservedMask.restore(part.html) : part.html
              const folds = parsePlainDetailsBlocks(html)
              if (folds) {
                liveParts.push({ kind: 'folds', folds })
                continue
              }
            }
            liveParts.push({ kind: 'pending' })
          }
          const emptyFallback = liveParts.length === 0 && !streamDisplay.pendingHtml && !prePassed
          if (liveParts.length > 0 || streamDisplay.pendingHtml || emptyFallback) {
            prepared.push({ kind: 'streaming-parts', index: i, parts: liveParts, pendingHtml: streamDisplay.pendingHtml, emptyFallback })
          }
        } else {
          let parts: TemplateDisplayPart[] | null = null
          let pendingHtml = false
          try {
            const visible = hideIncompleteHtml(prePassed ? cleanText : stripDisplayOpaqueMeta(cleanText))
            pendingHtml = visible.pendingHtml === true
            if (prePassed) {
              const rawParts = splitTemplateDisplay(visible.text, true)
              const localCross = collectCrossPartCustomTags(
                rawParts.filter((part): part is { kind: 'markdown'; text: string } => part.kind === 'markdown').map((part) => part.text),
              )
              const mergedPreserved = mergeSetPair(prePassed.cross.preservedCustomElements, localCross.preservedCustomElements)
              const mergedExtra = mergeSetPair(prePassed.cross.extraCustomTags, localCross.extraCustomTags)
              const effectiveExtra = mergedExtra && mergedPreserved
                ? new Set([...mergedExtra].filter((name) => !mergedPreserved.has(name)))
                : mergedExtra
              const mergedLower = mergeSetPair(prePassed.cross.extraLowerPaired, localCross.extraLowerPaired)
              const mergedRaw = mergeSetPair(prePassed.cross.extraRawPaired, localCross.extraRawPaired)
              const mergedOptions = mergedLower || mergedRaw || mergedPreserved
                ? {
                    extraLowerPaired: mergedLower,
                    extraRawPaired: mergedRaw,
                    preservedCustomElements: mergedPreserved,
                  }
                : undefined
              const sanitized: TemplateDisplayPart[] = []
              for (const part of rawParts) {
                if (part.kind === 'html') {
                  if (part.text.trim()) sanitized.push(part)
                  continue
                }
                const cleaned = stripDisplayMeta(part.text, effectiveExtra, mergedOptions)
                if (cleaned) sanitized.push({ kind: 'markdown', text: cleaned })
              }
              parts = mergeDetachedCardStyles(sanitized)
            } else {
              parts = splitTemplateDisplay(visible.text)
            }
          } catch (error) {
            if (error instanceof DisplayMetaLimitError) throw error
            parts = null
          }
          if (parts === null) {
            let fallback: string
            try {
              fallback = presentRenderedOutput(cleanText, false).text
              if (prePassed) {
                fallback = stripDisplayMeta(fallback, prePassed.cross.extraCustomTags, { ...crossMetaOptions, keepHtmlWidgets: true })
              }
            } catch (error) {
              if (error instanceof DisplayMetaLimitError) throw error
              fallback = stripDisplayOpaqueMeta(cleanText)
            }
            const normalizedFallback = normalizeHostMarkdown(fallback)
            if (!prePassed || normalizedFallback.trim()) {
              prepared.push({ kind: 'markdown', index: i, text: normalizedFallback })
            }
          } else if (parts.length === 0) {
            if (pendingHtml) {
              prepared.push({ kind: 'static-empty-incomplete', index: i })
            } else if (!prePassed) {
              prepared.push({ kind: 'markdown', index: i, text: '' })
            }
          } else {
            const staticParts: PreparedStaticPart[] = []
            for (const part of parts) {
              if (part.kind === 'markdown') {
                const partMask = prePassed ? maskPreservedCustomElements(part.text, prePassed.cross.preservedCustomElements) : null
                const normalized = normalizeHostMarkdown(partMask ? partMask.masked : part.text)
                const shown = partMask ? partMask.restore(normalized) : normalized
                if (!shown.trim()) continue
                staticParts.push({ kind: 'markdown', text: shown })
                continue
              }
              const folds = part.title === undefined ? parsePlainDetailsBlocks(part.text) : null
              if (folds) {
                staticParts.push({ kind: 'folds', folds })
                continue
              }
              staticParts.push({ kind: 'html-fallback', text: htmlSourceFallback(part.text) })
            }
            const emptyFallback = staticParts.length === 0 && !pendingHtml && !prePassed
            if (staticParts.length > 0 || pendingHtml || emptyFallback) {
              prepared.push({ kind: 'static-parts', index: i, parts: staticParts, pendingHtml, emptyFallback })
            }
          }
        }
      } else if (block.kind === 'reasoning') {
        if (stripMeta && groupPart !== 'reasoning') continue
        prepared.push({ kind: 'reasoning', index: i, text: block.text ?? '' })
      } else if (block.kind === 'image') {
        const attachments = [{ attachment: block.attachment }]
        while (i + 1 < blocks.length) {
          const next = blocks[i + 1]
          if (!next || next.kind !== 'image') break
          attachments.push({ attachment: next.attachment })
          i += 1
        }
        prepared.push({ kind: 'images', index: i, attachments })
      } else if (block.kind === 'tool-call') {
        continue
      } else {
        prepared.push({ kind: 'unknown', index: i, block: block.block })
      }
    }
    return { preparedBlocks: prepared, reasoningText: reasoningParts.join('\n\n') }
  }), [blocks, groupPart, normalizeMarkdown, prePassed, streaming, stripMeta])

  if (!display) return <Err message={t('speech.metaLimit')} />
  const { preparedBlocks, reasoningText } = display
  const rendered: ReactNode[] = []
  const defaultSummary = t('speech.detailsSummary')
  for (const item of preparedBlocks) {
    if (item.kind === 'markdown') {
      rendered.push(
        <MarkdownText
          key={item.index}
          text={item.text}
          streaming={streaming}
          fileMentions={mentions}
          labels={markdownLabels}
          textInteractionSource={textInteractionSource}
        />,
      )
    } else if (item.kind === 'streaming-parts') {
      const liveNodes: ReactNode[] = item.parts.map((part, partIndex) => {
        if (part.kind === 'markdown') {
          return (
            <MarkdownText
              key={`md:${partIndex}`}
              text={part.text}
              streaming
              fileMentions={mentions}
              labels={markdownLabels}
            />
          )
        }
        if (part.kind === 'folds') {
          return (
            <Fragment key={`fold:${partIndex}`}>
              {part.folds.map((fold, foldIndex) => (
                <PlainDetailsFoldView
                  key={`plain-fold:${partIndex}:${foldIndex}`}
                  block={fold}
                  defaultSummary={defaultSummary}
                  labels={markdownLabels}
                  fileMentions={mentions}
                />
              ))}
            </Fragment>
          )
        }
        return (
          <div key={`pending:${partIndex}`} role="status">
            <span className="dsh-tavern-muted">{t('speech.cardPending')}</span>
            <Skeleton height={48} />
          </div>
        )
      })
      if (item.pendingHtml) {
        liveNodes.push(
          <div key="streaming-card" role="status">
            <span className="dsh-tavern-muted">{t('speech.cardPending')}</span>
            <Skeleton height={48} />
          </div>,
        )
      }
      if (item.emptyFallback) {
        liveNodes.push(
          <MarkdownText key="md:empty" text="" streaming fileMentions={mentions} labels={markdownLabels} />,
        )
      }
      rendered.push(<Fragment key={item.index}>{liveNodes}</Fragment>)
    } else if (item.kind === 'static-empty-incomplete') {
      rendered.push(
        <div key={item.index} className="dsh-tavern-muted" role="status">{t('speech.cardIncomplete')}</div>,
      )
    } else if (item.kind === 'static-parts') {
      const partNodes: ReactNode[] = item.parts.map((part, partIndex) => {
        if (part.kind === 'markdown') {
          return (
            <MarkdownText
              key={`md:${partIndex}`}
              text={part.text}
              streaming={false}
              fileMentions={mentions}
              labels={markdownLabels}
              textInteractionSource={textInteractionSource}
            />
          )
        }
        if (part.kind === 'folds') {
          return (
            <Fragment key={`fold:${partIndex}`}>
              {part.folds.map((fold, foldIndex) => (
                <PlainDetailsFoldView
                  key={`plain-fold:${partIndex}:${foldIndex}`}
                  block={fold}
                  defaultSummary={defaultSummary}
                  labels={markdownLabels}
                  fileMentions={mentions}
                  textInteractionSource={textInteractionSource}
                />
              ))}
            </Fragment>
          )
        }
        return (
          <MarkdownText
            key={`html:${partIndex}`}
            text={part.text}
            streaming={false}
            fileMentions={mentions}
            labels={markdownLabels}
            textInteractionSource={textInteractionSource}
          />
        )
      })
      if (item.pendingHtml) {
        partNodes.push(
          <div key="incomplete" className="dsh-tavern-muted" role="status">{t('speech.cardIncomplete')}</div>,
        )
      }
      if (item.emptyFallback) {
        partNodes.push(
          <MarkdownText
            key="md:empty"
            text=""
            streaming={false}
            fileMentions={mentions}
            labels={markdownLabels}
            textInteractionSource={textInteractionSource}
          />,
        )
      }
      rendered.push(<Fragment key={item.index}>{partNodes}</Fragment>)
    } else if (item.kind === 'reasoning') {
      rendered.push(groupPart === 'reasoning'
        ? <MarkdownText key={item.index} text={item.text} streaming={streaming} labels={markdownLabels} /> : (
        <details key={item.index} className="dsh-tavern-reason">
          <summary>{streaming ? t('assistant.thinking') : t('assistant.thought')}</summary>
          <pre>{item.text}</pre>
        </details>
      ))
    } else if (item.kind === 'images') {
      const imageNodes = renderAssistantImages(
        item.attachments,
        renderFactorySlot,
        loadImage,
        renderMessageImages,
      )
      if (imageNodes) {
        rendered.push(<Fragment key={item.index}>{imageNodes}</Fragment>)
      }
    } else {
      rendered.push(<JsonBlock key={item.index} label={t('assistant.unknownBlock')} truncatedLabel={(total) => t('assistant.truncated', { total })} payload={item.block} />)
    }
  }
  return (
    <div className="dsh-tavern-displayProjection">
      {stripMeta && groupPart === undefined ? <ReasoningFold text={reasoningText} streaming={streaming} /> : null}
      {rendered}
      {interrupted && groupPart !== 'reasoning' ? <span>{t('assistant.stopped')}</span> : null}
    </div>
  )
}
