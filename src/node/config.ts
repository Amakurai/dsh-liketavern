/**
 * 插件设置（settings namespace `dsh-tavern`）。
 * 用户层覆盖经 dsh-settings 的 volatile Config 持久化到当前 profile，UI 设置面板读写。
 */
import z from '@deepseek-ai/schemastery'
import type { GreetingHtmlMode } from '../core/greetingSanitize.js'
import { DEFAULT_SAMPLING, DEFAULT_WI_SETTINGS, type SamplingSettings, type WorldInfoGlobalSettings } from '../core/types.js'

export const TAVERN_NS = 'dsh-tavern'

export type GreetingDisplayMode = 'inline' | 'sidebar'

/** 对齐 ST power_user 的全局提示词偏好；不属于单份提示词预设。 */
const PromptsSchema = z.object({
  preferCharacterPrompt: z.boolean().default(true),
  preferCharacterInstructions: z.boolean().default(true),
  /**
   * DeepSeek 官方布局通道。默认关闭 = 按 ST 原位置投影（深度注入、历史前条目各就各位），
   * 扮演效果优先，代价是这些条目每轮变化或随历史漂移，其后的历史几乎每轮重新计费；
   * 开启则把它们移到请求尾部，换历史前缀缓存命中率，代价是位置语义改变。两种模式都只改请求副本。
   */
  cacheFirstLayout: z.boolean().default(false),
  /** 投影副本里删掉宿主身份句（`You are an AI agent powered by DeepSeek Harness.`），让预设独占扮演框架。 */
  hideHarnessIdentity: z.boolean().default(true),
  /** 投影副本里剔除宿主注入的工作区指令（AGENTS.md 基线），Tavern 会话不需要它每轮抢解释权。 */
  dropWorkspaceInstructions: z.boolean().default(true),
  /**
   * 开场白入模净化（渲染与历史分离）：
   * - off：保留原始开场白文本入模；
   * - strip-code：移除 <style>/<script>/<svg>/<head>/注释与内联样式脚本，保留语义 HTML 结构；
   * - plain-text：进一步剥离所有 HTML 排版标签，仅将纯剧情文本写入宿主历史，前端仍完整渲染原卡面。
   */
  greetingHtmlMode: z.union([z.const('off'), z.const('strip-code'), z.const('plain-text')]).default('off'),
}).default({ preferCharacterPrompt: true, preferCharacterInstructions: true, cacheFirstLayout: false,
  hideHarnessIdentity: true, dropWorkspaceInstructions: true, greetingHtmlMode: 'off' })

const SamplingSchema = z.object({
  /** 0–2，默认 1（DeepSeek 官方）。thinking 模式下不生效。 */
  temperature: z.number().min(0).max(2).default(DEFAULT_SAMPLING.temperature),
  /** 0–1，默认 1。当前 dsh 模型服务不透传（受平台限制项，见 README）。 */
  topP: z.number().min(0).max(1).default(DEFAULT_SAMPLING.topP),
  /** 单次生成最大 token；0 = 不设置（沿用 dsh 模型默认）。 */
  maxTokens: z.number().min(0).default(0),
  /** 停止序列（DeepSeek 最多 16 个）。 */
  stop: z.array(String).default(DEFAULT_SAMPLING.stop),
  /** DeepSeek 官方已废弃（传入无效），仅作记录。 */
  presencePenalty: z.number().min(-2).max(2).default(DEFAULT_SAMPLING.presencePenalty),
  frequencyPenalty: z.number().min(-2).max(2).default(DEFAULT_SAMPLING.frequencyPenalty),
  /** thinking 档位；绑定会话时按模型公布的 reasoning 档写入 reasoningEffort（disabled→off，low/high/max→公布才显式指定）。 */
  thinking: z.union([z.const('enabled'), z.const('disabled'), z.const('low'), z.const('high'), z.const('max')]).default(DEFAULT_SAMPLING.thinking),
}).default({
  temperature: DEFAULT_SAMPLING.temperature,
  topP: DEFAULT_SAMPLING.topP,
  maxTokens: 0,
  stop: [],
  presencePenalty: DEFAULT_SAMPLING.presencePenalty,
  frequencyPenalty: DEFAULT_SAMPLING.frequencyPenalty,
  thinking: DEFAULT_SAMPLING.thinking,
})

const WorldInfoSchema = z.object({
  scanDepth: z.number().min(0).default(DEFAULT_WI_SETTINGS.scanDepth),
  minActivations:z.number().min(0).max(2000).default(0),
  maxScanDepth:z.number().min(0).max(1000).default(0),
  contextPercent: z.number().min(0).max(100).default(DEFAULT_WI_SETTINGS.contextPercent),
  tokenBudget: z.number().min(0).default(DEFAULT_WI_SETTINGS.tokenBudget),
  recursiveScan: z.boolean().default(DEFAULT_WI_SETTINGS.recursiveScan),
  maxRecursionSteps: z.number().min(0).default(DEFAULT_WI_SETTINGS.maxRecursionSteps),
  caseSensitive: z.boolean().default(DEFAULT_WI_SETTINGS.caseSensitive),
  /** 整词匹配只约束以空格分词的文字；汉字、假名等相邻不算粘连（与 ST 以 \W 为边界一致）。默认关。 */
  matchWholeWords: z.boolean().default(DEFAULT_WI_SETTINGS.matchWholeWords),
  includeNames: z.boolean().default(DEFAULT_WI_SETTINGS.includeNames),
  overflowWarning: z.boolean().default(DEFAULT_WI_SETTINGS.overflowWarning),
    characterStrategy: z.union([z.const(0), z.const(1), z.const(2)]).default(DEFAULT_WI_SETTINGS.characterStrategy),
    useGroupScoring: z.boolean().default(DEFAULT_WI_SETTINGS.useGroupScoring),
}).default({ ...DEFAULT_WI_SETTINGS })

const SessionDefaultsSchema = z.object({
  /** 点选角色时套用的备选角色卡；空串 = 不预填。新对话不会自动绑定。 */
  cardId: z.string().default(''),
  /** 默认提示词预设 identifier；空串 = 内建默认预设。 */
  presetId: z.string().default(''),
  personaId: z.string().default(''),
  lorebookIds: z.array(String).default([]),
  /** 主世界书；空串 = 用卡内嵌书（若有）。 */
  characterLorebookId: z.string().default(''),
}).default({
  cardId: '',
  presetId: '',
  personaId: '',
  lorebookIds: [],
  characterLorebookId: '',
})

const MemorySchema = z.object({
  /** 每角色记忆条数上限，超出触发压缩。 */
  maxEntries: z.number().min(1).default(200),
  /** 每角色记忆 token 上限（估算），超出触发压缩。 */
  maxTokens: z.number().min(0).default(20000),
  /** 每轮检索注入的条数。 */
  retrievalTopK: z.number().min(0).default(5),
  /** 每轮检索注入的 token 预算。 */
  retrievalTokenBudget: z.number().min(0).default(1200),
  /** 时间衰减半衰期（天）；0 = 不衰减。 */
  halfLifeDays: z.number().min(0).default(30),
  /** 写入去重相似度阈值（0–1，IDF 加权的双向覆盖率）；0 = 不去重。 */
  dedupSimilarity: z.number().min(0).max(1).default(0.75),
  /** 每次压缩合并的最旧条数。 */
  compressBatch: z.number().min(2).default(20),
  /** 检索 query 取最近 N 条消息。 */
  queryMessages: z.number().min(1).default(4),
  /** 空闲时用当前会话模型为新写入的记忆补检索别名（同义说法、类别、名字）；关闭后不发这类辅助请求。 */
  aliasExpansion: z.boolean().default(true),
}).default({
  maxEntries: 200,
  maxTokens: 20000,
  retrievalTopK: 5,
  retrievalTokenBudget: 1200,
  halfLifeDays: 30,
  dedupSimilarity: 0.75,
  compressBatch: 20,
  queryMessages: 4,
  aliasExpansion: true,
})

export const TavernConfigSchema = z.object({
  /** 前端界面语言（面板/芯片/英雄区/操作条等本插件 UI 文案）；auto（默认）跟随宿主界面语言，设置页可锁定中/英。 */
  locale: z.union([z.const('auto'), z.const('en'), z.const('zh')]).default('auto'),
  prompts: PromptsSchema,
  sampling: SamplingSchema,
  worldInfo: WorldInfoSchema,
  memory: MemorySchema,
  defaults: SessionDefaultsSchema,
  /** 交互卡全局开关（关闭则一律纯文本渲染）。 */
  interactiveCards: z.boolean().default(true),
  /** 角色消息上方显示头像与卡名；默认关闭，按宿主原生回复样式只画正文（仍套 output/render 与交互卡）。 */
  speakerHeader: z.boolean().default(false),
  /** HTML 开场白展示方式：inline（对话内直接显示）或 sidebar（收起为按钮，点击在 DSH 右侧边栏打开）。 */
  greetingDisplayMode: z.union([z.const('inline'), z.const('sidebar')]).default('inline'),
  /** 删除角色卡时连同其内嵌世界书一起删除；关闭则删卡前把内嵌书抢救到世界书库。 */
  cascadeDeleteEmbeddedBook: z.boolean().default(true),
  /** 交互卡脚本信任的主机（放宽 connect-src 与 script-src；`*` = 全部放行。img/font 默认已放行 https）。 */
  cardNetworkWhitelist: z.array(String).default([]),
  /** 触发日志保留的最大条数（每会话最近一次组装的明细）。 */
  triggerLogMax: z.number().min(10).default(200),
})

export type TavernConfigRaw = ReturnType<typeof TavernConfigSchema>

/** 宿主 0.1.7 的配置表单读取 volatile 字段，保存到当前 profile 并即时更新。 */
export const Config = z.object({
  locale: TavernConfigSchema.dict!.locale!.volatile(),
  prompts: PromptsSchema.volatile(),
  sampling: SamplingSchema.volatile(),
  worldInfo: WorldInfoSchema.volatile(),
  memory: MemorySchema.volatile(),
  defaults: SessionDefaultsSchema.volatile(),
  interactiveCards: z.boolean().default(true).volatile(),
  speakerHeader: z.boolean().default(false).volatile(),
  greetingDisplayMode: TavernConfigSchema.dict!.greetingDisplayMode!.volatile(),
  cascadeDeleteEmbeddedBook: z.boolean().default(true).volatile(),
  cardNetworkWhitelist: z.array(String).default([]).volatile(),
  triggerLogMax: z.number().min(10).default(200).volatile(),
})

/** 业务服务只读当前值并通过宿主表单写入，不保留失效的旧 SettingsScope。 */
export interface TavernSettingsScope {
  get(): TavernConfigRaw
  revision(): number
  update(patch: object, expectedRevision?: number): Promise<void>
}

/** 全局卡级覆盖偏好；当前轮冻结计划不因设置保存而重算。 */
export interface TavernPromptPreferences {
  preferCharacterPrompt: boolean
  preferCharacterInstructions: boolean
  cacheFirstLayout: boolean
  hideHarnessIdentity: boolean
  dropWorkspaceInstructions: boolean
  greetingHtmlMode: GreetingHtmlMode
}

export interface TavernSessionDefaults {
  cardId: string
  presetId: string
  personaId: string
  lorebookIds: string[]
  characterLorebookId: string
}

export interface TavernConfig {
  locale: 'auto' | 'en' | 'zh'
  prompts: TavernPromptPreferences
  sampling: SamplingSettings
  worldInfo: WorldInfoGlobalSettings
  memory: {
    maxEntries: number
    maxTokens: number
    retrievalTopK: number
    retrievalTokenBudget: number
    halfLifeDays: number
    dedupSimilarity: number
    compressBatch: number
    queryMessages: number
    aliasExpansion: boolean
  }
  defaults: TavernSessionDefaults
  interactiveCards: boolean
  speakerHeader: boolean
  greetingDisplayMode: GreetingDisplayMode
  cascadeDeleteEmbeddedBook: boolean
  cardNetworkWhitelist: string[]
  triggerLogMax: number
}

/** schemastery 解析结果 → 运行时配置（maxTokens 0 → null）。 */
export function resolveConfig(raw: unknown): TavernConfig {
  const value = (TavernConfigSchema as (input: unknown) => TavernConfigRaw)(raw)
  return {
    locale: value.locale,
    prompts: { ...value.prompts },
    sampling: {
      ...value.sampling,
      maxTokens: value.sampling.maxTokens > 0 ? value.sampling.maxTokens : null,
    },
    worldInfo: { ...value.worldInfo },
    memory: { ...value.memory },
    defaults: {
      cardId: value.defaults.cardId,
      presetId: value.defaults.presetId,
      personaId: value.defaults.personaId,
      lorebookIds: [...value.defaults.lorebookIds],
      characterLorebookId: value.defaults.characterLorebookId,
    },
    interactiveCards: value.interactiveCards,
    speakerHeader: value.speakerHeader,
    greetingDisplayMode: value.greetingDisplayMode,
    cascadeDeleteEmbeddedBook: value.cascadeDeleteEmbeddedBook,
    cardNetworkWhitelist: [...value.cardNetworkWhitelist],
    triggerLogMax: value.triggerLogMax,
  }
}
