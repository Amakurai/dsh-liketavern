/**
 * 入模控制标记检测。
 *
 * 预设、模板与卡片可以把分词器控制标记（`<|im_start|>`、`<｜Assistant｜>`、`[INST]` 等）
 * 当作普通文字塞进提示词。对把 `<｜…｜>` 当特殊词元处理的供应商，这等于伪造轮次边界或
 * 续写前缀；对不这么处理的供应商，它只是无意义的噪声，却也让同一份预设在不同通道上
 * 行为分叉。两种结果都不能接受，因此在**冻结布局**与**请求投影**两处都拒绝。
 *
 * 只认真正的控制标记形状；HTML、Markdown 表格与数学里的 `<`、`>`、`|` 不受影响。
 */
import type { PromptLayout } from './promptLayout.js'

/** 一处控制标记命中。index 是 UTF-16 字符位置，仅用于报错定位。 */
export interface ControlTokenFinding {
  token: string
  index: number
}

/**
 * 受检标记。刻意不收录 `<s>` / `</s>`：它们是合法 HTML 删除线，误伤代价高于收益。
 * 各格式合并后用 `u` 模式扫描，同步扫描入口每次显式归零 lastIndex，避免重复编译正则。
 */
const CONTROL_TOKEN_SOURCES: readonly string[] = [
  '<｜[^<>｜\\n]{0,40}｜>', // DeepSeek / ChatML 全角变体：<｜Assistant｜>、<｜end▁of_sentence｜>
  // ChatML / Llama3：<|im_start|>、<|eot_id|>、<|endoftext|>；首字符须为字母，<|-_-|> 一类颜文字不算
  '<\\|[A-Za-z][A-Za-z0-9_.\\-]{0,31}\\|>',
  '<<SYS>>', // Llama2 系统段
  '\\[/?INST\\]', // Llama2 轮次
  '<\\/?start_of_turn>', // Gemma
  '<end_of_turn>', // Gemma（与上一条重叠时只报一次，靠 token 去重）
]

const CONTROL_TOKEN_PATTERN = new RegExp(CONTROL_TOKEN_SOURCES.map(source => `(?:${source})`).join('|'), 'gu')

/** 便宜的预筛：没有候选开头就不跑正则，热路径上绝大多数条目在第一轮就被排除。 */
export function mayContainControlTokens(text: string): boolean {
  return text.includes('<|') || text.includes('<｜') || text.includes('<<SYS>>')
    || text.includes('[INST]') || text.includes('[/INST]')
    || text.includes('start_of_turn') || text.includes('end_of_turn')
}

/** 找出文本里的控制标记，按出现位置排序；limit 防止恶意长文本制造无界结果。 */
export function findControlTokens(text: string, limit = 4): ControlTokenFinding[] {
  const count = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0
  if (count === 0 || !mayContainControlTokens(text)) return []
  const findings: ControlTokenFinding[] = []
  const seen = new Set<string>()
  // 合并扫描才能在限额内保留正文中最早的命中；按格式分批扫描后再排序，会先丢掉其它格式的早期标记。
  CONTROL_TOKEN_PATTERN.lastIndex = 0
  for (let match = CONTROL_TOKEN_PATTERN.exec(text); match !== null; match = CONTROL_TOKEN_PATTERN.exec(text)) {
    if (seen.has(match[0])) continue
    seen.add(match[0])
    findings.push({ token: match[0], index: match.index ?? 0 })
    if (findings.length >= count) break
  }
  return findings
}

/** 文本里是否含有控制标记；调用方只关心真假时用它，不构造数组。 */
export function hasControlToken(text: string): boolean {
  return findControlTokens(text, 1).length > 0
}

/**
 * 命中即失败。错误文案要能直接指导用户改哪一条：写明位置、标记原文与字符偏移。
 * 这里不提供"静默剥离"选项——改写用户正文后若不出现在轨迹里，比拒绝更难排查。
 */
export function assertNoControlTokens(text: string, where: string): void {
  const finding = findControlTokens(text, 1)[0]
  if (!finding) return
  throw new Error(`${where} 含模型控制标记 ${JSON.stringify(finding.token)}（字符位置 ${finding.index}）：`
    + '它能在提示词里伪造轮次边界或续写前缀。请删除该标记后重试。')
}

/** 初始冻结、定位注入和延迟出口都要复核。只读条目，不为模板展示加载整个布局 schema。 */
export function assertPromptLayoutNoControlTokens(layout: Pick<PromptLayout, 'entries'>): void {
  layout.entries.forEach((entry, index) => {
    assertNoControlTokens(entry.content,
      `提示词布局条目 #${index + 1}（${entry.role}，来源 ${entry.sourceKeys.slice(0, 3).join(' / ') || '未标注'}）`)
  })
}
