/** 有序展示片段契约：HTML 永远交给隔离卡面，Markdown 与 HTML 的前后位置、折叠标题独立保存。 */
import { locateRenderedBlock, type RenderedHtmlBlock } from './regex.js'
import { TEMPLATE_REPLAY_MAX_CHARS } from './templateBudget.js'
import { stripLeadingHtmlQuote } from './plainDetailsSyntax.js'
import {
  hideIncompleteHtml,
  htmlSourceFallback,
  mergeDetachedCardStyles,
  presentRenderedOutput,
  sanitizeMarkdownParts,
  scanInteractiveOutput,
  stripDisplayOpaqueMeta,
  stripDisplayOpaqueMetaParts,
} from './displaySanitize.js'

export type TemplateDisplayPart = {kind:'markdown';text:string} | {kind:'html';text:string;title?:string}
export interface TemplateDisplayBodySlice {
  beforeParts: number
  afterParts: number
  bodyStart: number
  bodyEnd: number
}
export const TEMPLATE_DISPLAY_PARTS_VERSION=1 as const
const MAX_HTML_PARTS=128
const MAX_PARTS=MAX_HTML_PARTS*2+1
// 单条已存在的回复可以超过旧 1 MiB；脚本扩张在隔离器控制，存储解析只守住文档资源边界。
const MAX_TEXT=TEMPLATE_REPLAY_MAX_CHARS

export function parseTemplateDisplayParts(value:unknown):TemplateDisplayPart[] {
  if(!Array.isArray(value) || value.length>MAX_PARTS) throw new Error('模板展示片段必须是最多 257 项的数组')
  let size=0
  return value.map((part):TemplateDisplayPart=>{
    if(!part || typeof part!=='object' || !('kind' in part) || !('text' in part) || typeof part.text!=='string'
      || !['markdown','html'].includes(String(part.kind)) || Object.keys(part).some(key=>!['kind','text','title'].includes(key))) throw new Error('模板展示片段损坏')
    size+=part.text.length
    if(size>MAX_TEXT) throw new Error('模板展示片段超过资源容量')
    if('title' in part && (part.kind!=='html' || typeof part.title!=='string' || part.title.length>4096)) throw new Error('模板展示标题无效')
    return part.kind==='html' ? {kind:'html',text:part.text,...('title' in part ? {title:part.title as string} : {})} : {kind:'markdown',text:part.text}
  })
}

/** 利用已有 HTML 识别规则迭代定位原始子串，避免聚合 htmls 时将尾部卡面移到前面，并对齐 128 卡面 / 257 片段上限。 */
export function splitTemplateDisplay(text:string,preserveMeta=false):TemplateDisplayPart[] {
  if(text.length>MAX_TEXT) throw new Error('模板展示片段超过资源容量')
  // 机读块必须在首次 HTML 定位前按完整字符串收起，不能让拆分切断其开闭标签。
  return splitVisibleParts(stripDisplayOpaqueMeta(text), preserveMeta)
}

/** 同时生成兼容的聚合正文和按原位置排列的卡面，仅在本次扫描的文本上复用位置。 */
export function presentOrderedOutput(
  text: string, allowHtml: boolean,
): ReturnType<typeof presentRenderedOutput> & { parts?: TemplateDisplayPart[] } {
  if (!allowHtml) return presentRenderedOutput(text, false)
  const { output, visibleSource, blocks } = scanInteractiveOutput(text)
  if (!output.htmls.length) return output
  // 截断或再次清理可能改变围栏、引用和跨段机读标签边界，不能沿用原位置。
  if (output.pendingHtml) return { ...output, parts: splitTemplateDisplay(hideIncompleteHtml(visibleSource).text) }
  if (visibleSource.length > MAX_TEXT) throw new Error('模板展示片段超过资源容量')
  const visible = visibleSource === text ? visibleSource : stripDisplayOpaqueMeta(visibleSource)
  return { ...output, parts: splitVisibleParts(visible, false, visible === visibleSource ? blocks : undefined) }
}

function splitVisibleParts(remaining:string,preserveMeta:boolean,blocks?:readonly RenderedHtmlBlock[]):TemplateDisplayPart[] {
  const parts:TemplateDisplayPart[]=[]
  const pushPart=(part:TemplateDisplayPart):void=>{
    if(parts.length>=MAX_PARTS) throw new Error('模板展示片段过多')
    parts.push(part)
  }
  let htmlCount=0
  while(remaining.trim()) {
    const split=blocks ? blocks[htmlCount] : locateRenderedBlock(remaining)
    if(!split) {
      pushPart({kind:'markdown',text:remaining})
      break
    }
    if(++htmlCount>MAX_HTML_PARTS) throw new Error('模板展示片段过多')
    const cutStart=split.fence?.start??split.start
    const cutEnd=split.fence?.end??split.start+split.html.length
    const rawBefore=remaining.slice(0,cutStart)
    // 引用块整块包裹 `<details>`/`<div>` 时，开标签同行的连续孤立 `>` 前缀只属于被抽出的 HTML。
    const before=split.fence ? rawBefore : stripLeadingHtmlQuote(rawBefore)
    if(before.trim()) pushPart({kind:'markdown',text:before})
    pushPart({kind:'html',text:split.html})
    remaining=remaining.slice(cutEnd)
  }
  // preserveMeta=true 留待完整片段集合就绪后在 sanitizeTemplateDisplayParts 统一合并分离样式，
  // 防止跨来源的前置 `<style>` 在单段内被提前当作无目标宿主 CSS 丢弃。
  return preserveMeta ? parseTemplateDisplayParts(parts) : sanitizeTemplateDisplayParts(parts)
}

/**
 * 对有序展示片段做一次跨片段机读清理；HTML 类型与折叠标题保持不变。
 * 模板首次生成和展示正则之后都调用，避免标签跨 markdown/html 边界时丢失状态。
 */
export function sanitizeTemplateDisplayParts(parts: readonly TemplateDisplayPart[]): TemplateDisplayPart[] {
  const visible = stripDisplayOpaqueMetaParts(parseTemplateDisplayParts(parts))
  const { cleaned } = sanitizeMarkdownParts(
    visible.filter((part): part is { kind: 'markdown'; text: string } => part.kind === 'markdown').map(part => part.text),
  )
  let mdIdx = 0
  const output: TemplateDisplayPart[] = []
  for (const part of visible) {
    if (part.kind === 'html') {
      if (part.text.trim()) output.push(part)
      continue
    }
    const text = cleaned[mdIdx++] ?? ''
    if (text) output.push({ kind: 'markdown', text })
  }
  return parseTemplateDisplayParts(mergeDetachedCardStyles(output))
}

/** 会话/全局关闭交互卡时跨片段清理，再逐 HTML 段安全降级并保持顺序。 */
export function disableInteractiveParts(parts: readonly TemplateDisplayPart[]): TemplateDisplayPart[] {
  const visible = stripDisplayOpaqueMetaParts(parseTemplateDisplayParts(parts), true)
  const { cleaned } = sanitizeMarkdownParts(
    visible.filter((part): part is { kind: 'markdown'; text: string } => part.kind === 'markdown').map(part => part.text),
  )
  let mdIdx = 0
  const output: TemplateDisplayPart[] = []
  for (const part of visible) {
    if (part.kind === 'html') {
      if (part.text.trim()) output.push({ kind: 'markdown', text: htmlSourceFallback(part.text) })
      continue
    }
    const text = cleaned[mdIdx++] ?? ''
    if (text) output.push({ kind: 'markdown', text })
  }
  return output
}
