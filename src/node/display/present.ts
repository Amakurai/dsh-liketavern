/** 把已计算的文本或模板片段整理成只读展示草稿，区分原生折叠和需要助手快照的卡面。 */
import { hideIncompleteHtml, presentRenderedOutput, stripDisplayOpaqueMeta } from '../../core/displaySanitize.js'
import { isPlainDetailsHtml } from '../../core/plainDetails.js'
import { cardCssAffectsPlainDetails, enhancePartsForCardCss } from '../../core/cardCss.js'
import { disableInteractiveParts, sanitizeTemplateDisplayParts, splitTemplateDisplay, type TemplateDisplayPart } from '../../core/templateDisplay.js'
import { CHAT_BOOK_CORRUPT_MESSAGE } from '../pipeline.js'
import type { RenderedOutput } from '../../remote.js'

/** 单个气泡的展示结果；卡面快照与脚本库、世界书只标记需要，由调用方按单条或批次统一读取并组装。 */
export interface DisplayDraft {
  output: Omit<RenderedOutput, 'helper' | 'helperScripts' | 'helperWorldbooks'>
  helperLookup?: { messageId: number; hasIframeHtml: boolean; storyId: string }
}

export interface DisplayMetadata {
  allowHtml: boolean
  effectiveCardCss: string
  messageId?: number
  storyId?: string
  chatBookCorrupt: boolean
  base: Pick<RenderedOutput,
    'interactiveCards' | 'whitelist' | 'greetings' | 'greetingIndex' | 'canSwipeGreeting' |
    'isGreeting' | 'greetingOptimization' | 'userName' | 'characterName'>
}

type Presentation = Pick<RenderedOutput, 'htmls' | 'text' | 'pendingHtml'> & { parts?: TemplateDisplayPart[] }

function presentText(text: string, allowHtml: boolean, css: string): Presentation {
  const presented = presentRenderedOutput(text, allowHtml)
  if (!css && !presented.htmls.length) return presented
  // 展示正则产生的状态栏必须保留在原位置。只有 CSS 确实令正文升级为卡片时才替换纯文本结果。
  const visible = hideIncompleteHtml(stripDisplayOpaqueMeta(text))
  const parts = presented.htmls.length ? splitTemplateDisplay(visible.text) : undefined
  if (css) {
    const base: TemplateDisplayPart[] = parts ?? (visible.text.trim() ? [{ kind: 'markdown', text: visible.text }] : [])
    const enhanced = enhancePartsForCardCss(base, css)
    const changed = parts
      ? enhanced.length !== parts.length || enhanced.some((part, i) => part !== parts[i])
      : enhanced.some(part => part.kind === 'html')
    if (changed) {
      const safe = sanitizeTemplateDisplayParts(enhanced)
      const pending = parts ? presented.pendingHtml : visible.pendingHtml
      return {
        parts: safe,
        htmls: safe.filter(part => part.kind === 'html').map(part => part.text),
        text: safe.filter(part => part.kind === 'markdown' && Boolean(part.text.trim())).map(part => part.text).join('\n'),
        ...(pending ? { pendingHtml: true } : {}),
      }
    }
  }
  return { ...presented, ...(parts ? { parts } : {}) }
}

function presentParts(input: TemplateDisplayPart[], allowHtml: boolean, css: string): Presentation {
  let parts = allowHtml ? input : disableInteractiveParts(input)
  let pendingHtml = false
  if (allowHtml) {
    const visibleParts: TemplateDisplayPart[] = []
    for (const part of parts) {
      if (part.kind !== 'markdown') {
        visibleParts.push(part)
        continue
      }
      const visible = hideIncompleteHtml(part.text)
      if (visible.pendingHtml) {
        pendingHtml = true
        const previous = visibleParts.at(-1)
        if (!visible.text.trim() && /^\s*<(?:script|style|template)(?=[\s/>]|$)/i.test(part.text)
          && previous?.kind === 'html' && previous.title === undefined) {
          visibleParts.pop()
        }
      }
      if (visible.text.trim()) visibleParts.push({ ...part, text: visible.text })
    }
    parts = css ? enhancePartsForCardCss(visibleParts, css) : visibleParts
  }
  const partHtmls = allowHtml ? parts.filter(part => part.kind === 'html').map(part => part.text) : []
  const markdownText = parts.filter(part => part.kind === 'markdown' && Boolean(part.text.trim())).map(part => part.text).join('\n')
  // 纯 `<%= ... %>` / `@@message_formatting` 生成的无标题内联段落片段虽以 HTML 沙箱交付，
  // 仍需经 `presentRenderedOutput(..., true)` 为纯文本读取方保留正文；真卡面容器与 `<details>` 仍返回空串而非围栏源码。
  const untitledHtmlFallback = !markdownText && !pendingHtml && allowHtml
    ? parts.filter(part => part.kind === 'html' && part.title === undefined).map(part => part.text).join('\n')
    : ''
  return {
    parts,
    htmls: partHtmls,
    text: markdownText || (untitledHtmlFallback ? presentRenderedOutput(untitledHtmlFallback, true).text : ''),
    ...(pendingHtml ? { pendingHtml: true } : {}),
  }
}

export function presentDisplay(
  meta: DisplayMetadata,
  content: { text: string } | { parts: TemplateDisplayPart[] },
  regexDiagnostics?: RenderedOutput['regexDiagnostics'],
): DisplayDraft {
  const { allowHtml, effectiveCardCss, storyId, messageId, chatBookCorrupt } = meta
  const presented = 'parts' in content
    ? presentParts(content.parts, allowHtml, effectiveCardCss)
    : presentText(content.text, allowHtml, effectiveCardCss)
  const { parts, htmls } = presented
  const cssTargetsDetails = cardCssAffectsPlainDetails(effectiveCardCss)
  const hasIframeHtml = allowHtml && (parts !== undefined
    ? parts.some(part => part.kind === 'html' && (part.title !== undefined || cssTargetsDetails || !isPlainDetailsHtml(part.text)))
    : htmls.some(html => cssTargetsDetails || !isPlainDetailsHtml(html)))
  // 纯文本及原生折叠 `<details>` 消息也承载后台脚本发布的选项，但不应为历史中的每个气泡
  // 重复传输完整消息与变量快照。整批渲染收敛后只按需读取一次同一份剧情快照与脚本/世界书。
  const helperLookup = allowHtml && messageId !== undefined && storyId
    ? { messageId, hasIframeHtml, storyId }
    : undefined
  const corruptNotice = `[Tavern] ${CHAT_BOOK_CORRUPT_MESSAGE}`
  const outputParts = chatBookCorrupt && parts !== undefined
    ? [...parts, { kind: 'markdown' as const, text: corruptNotice }]
    : parts
  return { ...(helperLookup ? { helperLookup } : {}), output: {
    ...(outputParts === undefined ? {} : { parts: outputParts }),
    ...(regexDiagnostics ? { regexDiagnostics } : {}),
    ...(effectiveCardCss ? { cardCss: effectiveCardCss } : {}),
    html: htmls[0] ?? null,
    htmls,
    // 坏聊天书时在展示正文尾部追加可见降级标记（不写日志、不改历史，修好后自动消失）。
    text: chatBookCorrupt ? `${presented.text}${presented.text ? '\n\n' : ''}${corruptNotice}` : presented.text,
    ...(presented.pendingHtml?{pendingHtml:true as const}:{}),
    ...meta.base,
  } }
}
