/**
 * 纯文本/Markdown `<details>` 折叠块识别与解析：
 * 无脚本、无样式、无内嵌 HTML 元素（仅允许嵌套纯 `<details>`、`<br>` 与 `<hr>`）的折叠块
 * 由客户端原生 `<details>` + `MarkdownText` 渲染，避免拆进白色/突兀的沙箱 `<iframe>`。
 * 与 `plainDetailsSyntax` 共用分片净化与同层自定义伪标签共享口径，保证与 `isPlainDetailsStructure` 零漂移；
 * 只要结构或标签存在任何越界或疑似 HTML/脚本片段，立即返回 `null` 回退原有 `<iframe>` 隔离沙箱。
 */
import { markdownCodeScanner } from './markdownCode.js'
import {
  collectPlainDetailsBodyChildren,
  dedentCommonIndent,
  locatePlainDetailsEnvelope,
  MAX_PLAIN_DETAILS_BLOCKS,
  MAX_PLAIN_DETAILS_CHARS,
  MAX_PLAIN_DETAILS_DEPTH,
  skipIgnorableHtml,
  unwrapBlockquotedDetails,
} from './plainDetailsSyntax.js'

export type PlainDetailsChild =
  | { kind: 'markdown'; text: string }
  | { kind: 'details'; block: PlainDetailsBlock }

export interface PlainDetailsBlock {
  open: boolean
  summary: string | null
  children: PlainDetailsChild[]
}

function parseDetailsBlock(
  text: string,
  start: number,
  code: ReturnType<typeof markdownCodeScanner>,
  state: { count: number },
  depth: number,
): { block: PlainDetailsBlock; nextIndex: number } | null {
  if (depth > MAX_PLAIN_DETAILS_DEPTH) return null
  if (++state.count > MAX_PLAIN_DETAILS_BLOCKS) return null

  const envelope = locatePlainDetailsEnvelope(text, start, code, false)
  if (!envelope) return null

  const skipFirstLine = envelope.bodyStart > 0 && text[envelope.bodyStart - 1] !== '\n' && text[envelope.bodyStart - 1] !== '\r'
  const body = dedentCommonIndent(text.slice(envelope.bodyStart, envelope.closeStart), skipFirstLine)
  const rawChildren = collectPlainDetailsBodyChildren<PlainDetailsBlock>(
    body,
    (nestedText, nestedStart, nestedCode) => {
      const nested = parseDetailsBlock(nestedText, nestedStart, nestedCode, state, depth + 1)
      return nested ? { value: nested.block, nextIndex: nested.nextIndex } : null
    },
  )
  if (!rawChildren) return null

  const children: PlainDetailsChild[] = rawChildren.map(child =>
    child.kind === 'markdown' ? child : { kind: 'details', block: child.value },
  )

  return {
    block: { open: envelope.open, summary: envelope.summary, children },
    nextIndex: envelope.closeEnd,
  }
}

/**
 * 解析由一个或多个纯文本/Markdown `<details>` 组成的 HTML 片段。
 * 只要出现任意属性（除 `open`）、样式、脚本或非允许的 HTML 元素即返回 `null`。
 */
export function parsePlainDetailsBlocks(html: string): PlainDetailsBlock[] | null {
  if (!html || html.length > MAX_PLAIN_DETAILS_CHARS || !html.includes('<')) return null
  const source = unwrapBlockquotedDetails(html)
  const code = markdownCodeScanner(source)
  const state = { count: 0 }
  const blocks: PlainDetailsBlock[] = []
  let cursor = skipIgnorableHtml(source, 0)
  if (cursor === null) return null

  while (cursor < source.length) {
    const parsed = parseDetailsBlock(source, cursor, code, state, 1)
    if (!parsed) return null
    blocks.push(parsed.block)
    const next = skipIgnorableHtml(source, parsed.nextIndex)
    if (next === null) return null
    cursor = next
  }

  return blocks.length > 0 ? blocks : null
}

/** 快速判定 HTML 片段是否可完全交由原生折叠组件安全渲染。 */
export function isPlainDetailsHtml(html: string): boolean {
  return parsePlainDetailsBlocks(html) !== null
}

/** 将已解析的纯折叠块展开为可读纯文本，供只含折叠块的气泡复制正文；同时剥离 CommonMark 两空格硬换行与归一化 CRLF。 */
export function formatPlainDetailsText(blocks: readonly PlainDetailsBlock[]): string {
  const parts: string[] = []
  for (const block of blocks) {
    const lines: string[] = []
    const rawSummary = block.summary?.trim()
    const summary = rawSummary && rawSummary.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').trim() ? rawSummary : ''
    if (summary) lines.push(summary)
    for (const child of block.children) {
      const piece = child.kind === 'markdown'
        ? child.text.replace(/\r\n?/g, '\n').replace(/  (?=\n)/g, '').trim()
        : formatPlainDetailsText([child.block])
      if (piece) lines.push(piece)
    }
    if (lines.length > 0) parts.push(lines.join('\n'))
  }
  return parts.join('\n\n')
}
