/**
 * 预设采样的数据边界与 ST 字段映射。
 * 只解析明确支持的字段；停止序列有界，非法值明确拒绝；不把任意预设字段透传给模型。
 * top_p 与惩罚值保留供展示/导出，是否透传仍由 callConfig 的宿主契约决定。
 */
import type { PresetSamplingSettings, SamplingSettings } from './types.js'

export const MAX_PRESET_STOP_SEQUENCES = 16
export const MAX_PRESET_STOP_CHARS = 1024
const MAX_PRESET_OUTPUT_TOKENS = 2_000_000
const SAMPLING_KEYS = new Set(['temperature', 'topP', 'maxTokens', 'stop', 'presencePenalty', 'frequencyPenalty'])

function boundedNumber(raw: unknown, field: string, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    throw new Error(`预设采样参数无效：${field} 必须是 ${min}..${max} 之间的有限数字`)
  }
  return raw
}

/** 导入、存储、导出共用严格校验；不靠 TypeScript 类型信任外部 JSON。 */
export function parsePresetSampling(value: unknown): PresetSamplingSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('预设采样参数无效：必须是对象')
  }
  const raw = value as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (!SAMPLING_KEYS.has(key)) {
      throw new Error(`预设采样参数无效：存在未声明字段 ${key}`)
    }
  }
  const sampling: PresetSamplingSettings = {}
  if (raw.temperature !== undefined) sampling.temperature = boundedNumber(raw.temperature, 'temperature', 0, 2)
  if (raw.topP !== undefined) sampling.topP = boundedNumber(raw.topP, 'topP', 0, 1)
  if (raw.maxTokens !== undefined) {
    if (raw.maxTokens === null) {
      sampling.maxTokens = null
    } else {
      const n = boundedNumber(raw.maxTokens, 'maxTokens', 1, MAX_PRESET_OUTPUT_TOKENS)
      if (!Number.isSafeInteger(n)) throw new Error('预设采样 maxTokens 必须是整数')
      sampling.maxTokens = n
    }
  }
  if (raw.stop !== undefined) {
    if (!Array.isArray(raw.stop) || raw.stop.length > MAX_PRESET_STOP_SEQUENCES) {
      throw new Error(`预设采样参数无效：stop 必须是长度不超过 ${MAX_PRESET_STOP_SEQUENCES} 的字符串数组`)
    }
    const stops: string[] = []
    for (const item of raw.stop) {
      if (typeof item !== 'string' || item.length > MAX_PRESET_STOP_CHARS) {
        throw new Error(`预设采样参数无效：stop 元素必须是长度不超过 ${MAX_PRESET_STOP_CHARS} 的字符串`)
      }
      if (item.length === 0) throw new Error('预设采样 stop 不能包含空字符串')
      stops.push(item)
    }
    sampling.stop = stops
  }
  if (raw.presencePenalty !== undefined) sampling.presencePenalty = boundedNumber(raw.presencePenalty, 'presencePenalty', -2, 2)
  if (raw.frequencyPenalty !== undefined) sampling.frequencyPenalty = boundedNumber(raw.frequencyPenalty, 'frequencyPenalty', -2, 2)
  return sampling
}

const ST_NUMBER_FIELDS = [
  ['temperature', 'temperature'], ['top_p', 'topP'], ['openai_max_tokens', 'maxTokens'],
  ['presence_penalty', 'presencePenalty'], ['frequency_penalty', 'frequencyPenalty'],
] as const

/** ST 数值历史上也可能序列化为数字字符串；错型仍交给严格校验拒绝。 */
function importedNumber(value: unknown): unknown {
  if (typeof value === 'string' && value.trim() !== '') return Number(value)
  return value
}

/** 顶层 stop 是兼容扩展；也接收随文件附带的 ST custom_stopping_strings JSON 数组字符串。 */
export function importStPresetSampling(raw: Record<string, unknown>, warnings: string[]): PresetSamplingSettings | undefined {
  const candidate: Record<string, unknown> = {}
  if (raw.reasoning_effort !== undefined) {
    warnings.push('未应用预设 reasoning_effort；ST 的模型专用映射不通用，思考档位仍由插件与宿主模型设置决定')
  }
  for (const [source, target] of ST_NUMBER_FIELDS) {
    if (raw[source] !== undefined) candidate[target] = importedNumber(raw[source])
  }
  if (raw.stop !== undefined) {
    candidate.stop = typeof raw.stop === 'string' ? [raw.stop] : raw.stop
  } else if (raw.custom_stopping_strings !== undefined) {
    const encoded = raw.custom_stopping_strings
    if (typeof encoded !== 'string' || encoded.length > MAX_PRESET_STOP_SEQUENCES * (MAX_PRESET_STOP_CHARS * 6 + 4) + 2) {
      throw new Error('预设采样 custom_stopping_strings 必须是有界 JSON 数组字符串')
    }
    try { candidate.stop = encoded === '' ? [] : JSON.parse(encoded) }
    catch { throw new Error('预设采样 custom_stopping_strings 不是有效的 JSON 数组') }
  }
  if (Object.keys(candidate).length === 0) return undefined
  const sampling = parsePresetSampling(candidate)
  const retained = ST_NUMBER_FIELDS.filter(([source, target]) =>
    (target === 'topP' || target === 'presencePenalty' || target === 'frequencyPenalty') && raw[source] !== undefined)
    .map(([source]) => source)
  if (retained.length > 0) warnings.push(`已保留 ${retained.join('、')}；当前宿主不透传这些采样参数`)
  if (raw.custom_stopping_strings_macro && sampling.stop?.some(stop => stop.includes('{{'))) {
    warnings.push('停止序列中的 ST 宏按字面保留，当前预设采样不展开宏')
  }
  return sampling
}

/** 导出只包含实际定义的字段，避免给旧预设补上默认值从而意外覆盖全局配置。 */
export function exportStPresetSampling(value: PresetSamplingSettings | undefined): Record<string, unknown> {
  if (value === undefined) return {}
  const sampling = parsePresetSampling(value)
  const result: Record<string, unknown> = {}
  for (const [target, source] of ST_NUMBER_FIELDS) {
    if (sampling[source] !== undefined) result[target] = sampling[source]
  }
  if (sampling.stop !== undefined) result.stop = [...sampling.stop]
  return result
}

/** 每轮首次组装合并并复制一次；冻结计划之后沿用这份采样快照。 */
export function resolvePresetSampling(global: SamplingSettings, preset: PresetSamplingSettings | undefined): SamplingSettings {
  const overrides = preset === undefined ? {} : parsePresetSampling(preset)
  // 显式 undefined 等同于未提供；空 stop 和 null maxTokens 是有意清除全局预设值。
  const defined = Object.fromEntries(Object.entries(overrides).filter(([, value]) => value !== undefined))
  return { ...global, ...defined, stop: [...(overrides.stop ?? global.stop)] }
}
