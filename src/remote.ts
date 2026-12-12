/**
 * typert 远端契约（手写，模仿 dsh-typert-generator 产物形态）。
 * host 侧经 ctx.typert.register(TYPERT_HOST) 注册；client 侧经 ctx.remote.$mount(TYPERT_REMOTE) 挂载。
 * 结果 schema 描述裸业务值；{ ok, value | error } 信封是 gateway 传输层约定，
 * 由 host invokeRpc / client invoke 自动生成，这里不能再包。
 * 复杂资产（卡片/预设/世界书 JSON）用宽松 schema，由存储层归一化时严格校验。
 *
 * 刻意用 `zod/mini` 而不是经典 `zod`：本模块被 client 入口导入（TYPERT_REMOTE），
 * 经典 API 会往浏览器 bundle 里塞 ~530 KiB（占产物 59%），mini 只有 ~32 KiB。
 * gateway 经 `codec.create()` 取得当前进程的 schema，再调用 `.parse()`；mini 保留相同校验边界。
 * 代价是链式方法要写成顶层函数式：`.min(1)` → `check(minLength(1))`、`.optional()` → `optional(...)`。
 */
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry'
import type { infer as Infer } from 'zod/mini'
import { array, boolean, enum as enum_, int, literal, maxLength, maximum, minimum, minLength, nullable, number, object, optional, regex, string, union, unknown } from 'zod/mini'
import type { ZodMiniType } from 'zod/mini'
import type { AssembledPrompt } from './core/assemble.js'
import { MAX_CARD_PNG_BASE64_CHARS } from './core/cardLimits.js'
import { MAX_CARD_CUSTOM_CSS_BYTES } from './core/cardCss.js'
import { FLOOR_ACTION_BATCH_MAX, RENDER_OUTPUT_BATCH_MAX } from './core/remoteLimits.js'
import type { CharacterCompatibilityReport } from './core/characterCompatibility.js'
import type { SessionBinding } from './core/binding.js'
import type { GreetingFloorState } from './core/greetingLog.js'
import type { TemplateDisplayPart } from './core/templateDisplay.js'
import type {HelperMessageEditResult} from './core/helperChatEdits.js'
import type { HelperDisplayContext, HelperSnapshot, HelperSnapshotBase } from './core/helperRuntime.js'
import type {HelperMvuWork} from './core/helperMvu.js'
import type {HelperWorldbookContext,HelperWorldbookResult} from './core/helperWorldbook.js'
import type { HelperScriptBundle,HelperScriptLibrary,HelperScriptAsset,HelperScriptContext,HelperScriptView } from './core/helperScripts.js'
import type { Persona } from './core/persona.js'
import type { SiblingSwipe } from './core/siblings.js'
import type { CharacterCard, ChatMessage, MemoryEntry, PromptPreset, RegexRule, WIEngineResult, WorldDelta } from './core/types.js'
import type { CacheUsageSummary } from './core/cacheUsage.js'
import type { TavernConfigRaw } from './node/config.js'
import type { ForkResult } from './node/floors.js'
import type { PluginAbout, PluginUpdate } from './node/pluginAbout.js'
import type { ArchivedCharacterSummary, CharacterSummary } from './state/workspace.js'

/**
 * Tavern 资产生命周期的稳定远程错误词汇。details 只携带可公开的计数，
 * 会话 ID、story 元数据和损坏文件名只留在 host 内部诊断，不穿过 typert 边界。
 */
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'tavern/character-not-archived': Record<string, never>
    'tavern/character-archived': Record<string, never>
    'tavern/character-in-use': {
      readonly sessionCount: number
      readonly storyCount: number
      readonly corruptBindingCount: number
    }
  }
}

export { FLOOR_ACTION_BATCH_MAX, RENDER_OUTPUT_BATCH_MAX }
/** 非空字符串（原 `z.string().min(1)`）。 */
const nonEmpty = () => string().check(minLength(1))
/** 楼层 turn 号：正整数（原 `z.number().int().min(1)`）。 */
const turnNumber = () => int().check(minimum(1))
const helperScriptTarget=()=>union([object({type:literal('global')}),object({type:literal('preset'),presetId:nonEmpty()}),object({type:literal('character'),cardId:nonEmpty()})])
const helperFrameId=()=>string().check(minLength(8),maxLength(96))
/**
 * 卡面自报的运行时身份：长度只受可表示范围约束（1..96），与客户端 helperEventRouter 的
 * connect 校验一致。安全边界由宿主签发的 frameId（≥8）、epoch 与服务端 token 承担，
 * runtimeId 只是同一卡面文档内的重建标识，收紧下限只会让短 id 卡面在 connect 之后
 * 每一步都被裸 schema 拒绝。
 */
const helperRuntimeId=()=>string().check(minLength(1),maxLength(96))
const helperFrameEpoch=()=>int().check(minimum(1),maximum(2147483647))
const helperFrameLease=()=>object({frameId:helperFrameId(),runtimeId:helperRuntimeId(),epoch:helperFrameEpoch(),token:helperFrameId()})
const helperFrameFields={frameLease:optional(helperFrameLease())}

/**
 * 会话绑定（setSessionBinding）。字段全集与 node/bindings.ts 的 parseSessionBinding 一致：
 * service 落盘前会再过一次 parseSessionBinding，两边校验规则必须同步改。
 */
const sessionBinding = () =>
  object({
    sessionId: nonEmpty(),
    cardId: nonEmpty(),
    cardName: optional(string()),
    storyId: optional(nonEmpty()),
    presetId: nullable(string()),
    personaId: nullable(string()),
    lorebookIds: array(string()),
    characterLorebookId: nullable(string()),
    useEmbeddedLorebook:optional(boolean()),
    characterLorebookIds:optional(array(nonEmpty())),
    worldInfo:optional(object({scanDepth:optional(number()),minActivations:optional(number()),maxScanDepth:optional(number()),contextPercent:optional(number()),tokenBudget:optional(number()),recursiveScan:optional(boolean()),maxRecursionSteps:optional(number()),caseSensitive:optional(boolean()),matchWholeWords:optional(boolean()),includeNames:optional(boolean()),overflowWarning:optional(boolean()),characterStrategy:optional(union([literal(0),literal(1),literal(2)])),useGroupScoring:optional(boolean())})),
    interactiveCards: nullable(boolean()),
    helperMvu:optional(boolean()),
    greetingIndex: int().check(minimum(0)),
    authorNote: optional(string()),
    injectJournal: optional(boolean()),
    walLineage: optional(array(object({ sessionId: nonEmpty(), throughTurn: int().check(minimum(0)) }))),
    createdAt: nonEmpty(),
  })

/** 人设（savePersona）：纯数据形状，字段全集见 core/persona.ts 的 Persona。 */
const persona = () =>
  object({
    id: nonEmpty(),
    name: string(),
    description: string(),
    avatar: nullable(string()),
    lorebookId: optional(nullable(string())),
  })

/** 全局正则规则（saveRegexRules）：纯数据形状，字段全集见 core/types.ts 的 RegexRule。 */
const regexRule = () =>
  object({
    id: nonEmpty(),
    name: string(),
    find: string(),
    replace: string(),
    enabled: boolean(),
    scopes: array(enum_(['input', 'output', 'prompt'])),
    timing: array(enum_(['assemble', 'send', 'render'])),
    minDepth: nullable(number()),
    maxDepth: nullable(number()),
    substituteRegex: union([literal(0), literal(1), literal(2)]),
    source: enum_(['user', 'card', 'preset']),
    roles: optional(array(enum_(['system', 'user', 'assistant']))),
    trimStrings: optional(array(string())),
    trimStringsRegex: optional(array(string())),
  })

const anyValue = unknown()
const sessionIdField = { sessionId: nonEmpty() }
const cardIdField = { cardId: nonEmpty() }
const storyScope = { ...cardIdField, storyId: optional(nonEmpty()) }
const messageIdField = { messageId: nonEmpty() }
const editorDraftScope = {
  owner: string().check(regex(/^[A-Za-z0-9_-]{8,80}$/)),
  key: string().check(minLength(1), maxLength(300)),
}

/** method → [request shape, value schema, 简介] */
export const METHODS = {
  listSessionImportWorkspaces: { req: object({}), value: anyValue, summary: '列出可导入会话的工作区' },
  exportSessionArchive: { req: object({ sessionId: string().check(minLength(1), maxLength(256)) }), value: anyValue, summary: '导出会话及其独立剧情' },
  importSessionArchive: { req: object({ workspaceId: string().check(minLength(1), maxLength(256)), archiveJson: string().check(maxLength(192 * 1024 * 1024)) }), value: anyValue, summary: '校验并导入会话及其独立剧情' },
  abandonHelperMvu:{req:object({sessionId:string().check(minLength(1),maxLength(256)),storyId:string().check(minLength(1),maxLength(256))}),value:anyValue,summary:'显式放弃待处理 MVU 任务并关闭本会话自动更新'},
  enableHelperMvu:{req:object({sessionId:string().check(minLength(1),maxLength(256)),storyId:string().check(minLength(1),maxLength(256)),mode:enum_(['follow','explicit'])}),value:anyValue,summary:'开启本会话原生 MVU：follow 仅在未表态且脚本含官方入口时开启，explicit 为用户点选'},
  prepareHelperMvuJob:{req:object({...sessionIdField,storyId:nonEmpty(),runtimeId:helperRuntimeId()}),value:anyValue,summary:'准备当前剧情的原生 MVU 任务'},
  commitHelperMvuJob:{req:object({...sessionIdField,storyId:nonEmpty(),runtimeId:helperRuntimeId(),jobId:nonEmpty(),token:nonEmpty(),data:anyValue}),value:anyValue,summary:'原子提交 MVU 变量与完成回执'},
  // 未提交的编辑器草稿独立保存，不改动业务资产。
  getEditorDraft: { req: object(editorDraftScope), value: anyValue, summary: '读取当前浏览器的编辑器草稿' },
  saveEditorDraft: { req: object({ ...editorDraftScope, value: anyValue }), value: anyValue, summary: '保存当前浏览器的编辑器草稿' },
  deleteEditorDraft: { req: object(editorDraftScope), value: anyValue, summary: '删除当前浏览器的编辑器草稿' },
  listStories: { req: object(cardIdField), value: anyValue, summary: '列出角色的独立剧情状态' },
  // 角色
  listCharacters: { req: object({}), value: anyValue, summary: '列出全部角色卡' },
  listArchivedCharacters: { req: object({}), value: anyValue, summary: '列出收纳箱中的角色卡' },
  archiveCharacter: { req: object({ ...cardIdField }), value: anyValue, summary: '将角色卡移入收纳箱' },
  restoreCharacter: { req: object({ ...cardIdField }), value: anyValue, summary: '从收纳箱恢复角色卡' },
  inspectCharacter: {
    // dataBase64：卡文件字节（PNG/JSON），传输层限制最大编码体积；V1/V2/V3 结构由 state/card 的 PNG/JSON 解析入口归一化校验。
    req: object({ name: nonEmpty(), dataBase64: string().check(minLength(1), maxLength(MAX_CARD_PNG_BASE64_CHARS)) }),
    value: anyValue,
    summary: '解析角色卡但不落盘（导入前预览内嵌世界书）',
  },
  importCharacter: {
    // dataBase64：同 inspectCharacter，传输层限制最大编码体积，卡结构由 state/card 归一化校验。
    req: object({
      name: nonEmpty(),
      dataBase64: string().check(minLength(1), maxLength(MAX_CARD_PNG_BASE64_CHARS)),
      importWorldBook: optional(boolean()),
    }),
    value: anyValue,
    summary: '导入角色卡（PNG/JSON，base64）',
  },
  getCharacterDeletePlan: { req: object({ ...cardIdField }), value: anyValue, summary: '永久删除前列出角色剧情及其绑定状态' },
  deleteCharacter: { req: object({ ...cardIdField, discardStoryIds: optional(array(nonEmpty())), force: optional(boolean()) }), value: anyValue, summary: '永久删除收纳箱中的角色卡工作区（force=true 时同步清理该卡的会话绑定与剧情）' },
  getCharacterDetail: { req: object({ ...cardIdField }), value: anyValue, summary: '角色卡详情（归一化卡 + 开场白列表）' },
  saveCharacter: {
    req: object({
      ...cardIdField,
      // 兼容旧 RPC 调用；新版编辑器始终携带读取时的版本，缺失旧草稿不会自动获得新版本。
      expectedRevision: optional(string().check(regex(/^[a-f0-9]{64}$/))),
      name: optional(string()),
      description: optional(string()),
      personality: optional(string()),
      scenario: optional(string()),
      firstMes: optional(string()),
      alternateGreetings: optional(array(string())),
      mesExample: optional(string()),
      systemPrompt: optional(string()),
      postHistoryInstructions: optional(string()),
      creatorNotes: optional(string()),
      creator: optional(string()),
      characterVersion: optional(string()),
      tags: optional(array(string())),
      boundLorebookIds: optional(array(nonEmpty())),
      customCss: optional(string().check(maxLength(MAX_CARD_CUSTOM_CSS_BYTES))),
      depthPrompt: optional(
        nullable(
          object({
            prompt: string(),
            depth: int().check(minimum(0)),
            role: enum_(['system', 'user', 'assistant']),
          }),
        ),
      ),
    }),
    value: anyValue,
    summary: '保存角色卡正文（不改 cardId）',
  },
  createCharacter: { req: object({ name: nonEmpty() }), value: anyValue, summary: '新建空白角色卡' },
  exportCharacter: { req: object({ ...cardIdField }), value: anyValue, summary: '导出角色卡 JSON 与 PNG' },
  // 预设
  listPresets: { req: object({}), value: anyValue, summary: '列出提示词预设' },
  importPreset: {
    // json：ST 预设 JSON，字段随 ST 版本演进，宽松传输，由 state/presetStore 归一化时严格校验。
    req: object({ name: nonEmpty(), json: anyValue }),
    value: anyValue,
    summary: '导入 SillyTavern 预设 JSON',
  },
  // preset：同上，宽松传输，state/presetStore 归一化时严格校验。
  savePreset: { req: object({ preset: anyValue, id: optional(nonEmpty()), expectedRevision: optional(nullable(nonEmpty())) }), value: anyValue, summary: '保存预设' },
  deletePreset: { req: object({ id: nonEmpty() }), value: anyValue, summary: '删除预设' },
  getPreset: { req: object({ id: nonEmpty() }), value: anyValue, summary: '读取预设' },
  // 世界书库
  listLorebooks: { req: object({}), value: anyValue, summary: '列出世界书' },
  getLorebook: { req: object({ name: nonEmpty() }), value: anyValue, summary: '读取世界书原始 JSON' },
  // json：世界书原始 JSON（ST 导出形态多样），宽松传输，由 state/lorebook 归一化时严格校验。
  importLorebook: { req: object({ name: nonEmpty(), json: anyValue }), value: anyValue, summary: '导入世界书 JSON' },
  saveLorebook: { req: object({ name: nonEmpty(), json: anyValue, expectedRevision: optional(nullable(nonEmpty())) }), value: anyValue, summary: '保存世界书 JSON' },
  deleteLorebook: { req: object({ name: nonEmpty() }), value: anyValue, summary: '删除世界书' },
  setLorebookCharacters: { req: object({ name: nonEmpty(), cardIds: array(nonEmpty()) }), value: anyValue, summary: '批量设置指定世界书默认绑定的活跃角色卡列表' },
  getCharacterLorebook: { req: object({ ...cardIdField }), value: anyValue, summary: '读取角色卡内嵌世界书' },
  saveCharacterLorebook: {
    // json：卡内嵌世界书，宽松传输，state/card 的 normalizeBook 归一化时严格校验。
    req: object({ ...cardIdField, json: anyValue, expectedRevision: optional(nullable(nonEmpty())) }),
    value: anyValue,
    summary: '保存角色卡内嵌世界书',
  },
  deleteEmbeddedLorebook: { req: object({ ...cardIdField }), value: anyValue, summary: '删除角色卡内嵌世界书（保留角色卡）' },
  getChatLorebook: { req: object({ ...storyScope }), value: anyValue, summary: '读取会话世界书' },
  // json：会话世界书，宽松传输，state/lorebook 归一化时严格校验。
  saveChatLorebook: { req: object({ ...storyScope, json: anyValue, expectedRevision: optional(nonEmpty()) }), value: anyValue, summary: '保存会话世界书' },
  getJournal: { req: object({ ...storyScope }), value: anyValue, summary: '读取角色笔记 journal.md' },
  saveJournal: { req: object({ ...storyScope, text: string(), expectedRevision: optional(nonEmpty()) }), value: anyValue, summary: '按读取版本保存角色笔记 journal.md' },
  // 人设
  listPersonas: { req: object({}), value: anyValue, summary: '列出人设' },
  savePersona: { req: object({ persona: persona(), expectedRevision: optional(nullable(nonEmpty())) }), value: anyValue, summary: '保存人设' },
  deletePersona: { req: object({ id: nonEmpty() }), value: anyValue, summary: '删除人设' },
  // 正则
  listRegexRules: { req: object({}), value: anyValue, summary: '列出全局正则规则' },
  saveRegexRules: { req: object({ rules: array(regexRule()), expectedRevision: optional(nonEmpty()) }), value: anyValue, summary: '保存全局正则规则' },
  // 会话绑定
  getSessionBinding: { req: object({ ...sessionIdField }), value: anyValue, summary: '读取会话绑定' },
  setSessionBinding: { req: object({ binding: sessionBinding() }), value: anyValue, summary: '保存会话绑定' },
  clearSessionBinding: { req: object({ ...sessionIdField, onlyIfBlank: optional(boolean()) }), value: anyValue, summary: '清除会话角色卡绑定（可限于尚未开始的会话）' },
  // 开场白
  ensureGreeting: { req: object({ ...sessionIdField }), value: anyValue, summary: '确保会话有开场白' },
  getGreetingSwipe: {
    req: object({ ...sessionIdField, ...messageIdField }),
    value: anyValue,
    summary: '开场白楼层的 swipe 下标（非开场白返回 null）',
  },
  renderOutputText: {
    req: object({ ...sessionIdField, text: string(), messageId: optional(int().check(minimum(0))) }),
    value: anyValue,
    summary: '对展示文本应用 output/render 正则并抽出 HTML',
  },
  renderOutputTexts: {
    req: object({ ...sessionIdField, items: array(object({ text: string(), messageId: optional(int().check(minimum(0))) })).check(minLength(1), maxLength(RENDER_OUTPUT_BATCH_MAX)) }),
    value: anyValue,
    summary: '批量渲染同一会话的展示文本；卡面快照、脚本库与世界书在批次内只传一份',
  },
  getHelperEventState: {
    req: object({...sessionIdField,storyId:optional(nonEmpty()),closedSeq:optional(int().check(minimum(0)))}),value:anyValue,
    summary:'读取当前剧情可见消息编号，核验实时轮次的模板与 WAL 收口',
  },
  getHelperSnapshot: {
    req: object({ ...sessionIdField, messageId: int().check(minimum(0)) }), value: anyValue,
    summary: '读取当前剧情的酒馆助手历史与变量快照',
  },
  getHelperScriptBundle: {
    req: object({...sessionIdField}),value:anyValue,summary:'读取角色脚本树及当前剧情的沙箱启动快照',
  },
  getCharacterHelperScripts:{req:object({cardId:nonEmpty()}),value:anyValue,summary:'读取角色卡脚本资产与修订号'},
  openHelperFrame:{req:object({...sessionIdField,messageId:int().check(minimum(0)),storyId:nonEmpty(),frameId:helperFrameId(),runtimeId:helperRuntimeId(),epoch:helperFrameEpoch(),readOnly:boolean()}),value:anyValue,summary:'连接可信宿主卡面的私有运行时租约'},
  closeHelperFrame:{req:object({...sessionIdField,messageId:int().check(minimum(0)),frameId:helperFrameId(),runtimeId:helperRuntimeId(),epoch:helperFrameEpoch(),token:optional(helperFrameId())}),value:unknown(),summary:'立即撤销对应卡面的运行时租约'},
  editHelperMessages:{req:object({...sessionIdField,...helperFrameFields,messageId:int().check(minimum(0)),storyId:nonEmpty(),historyRevision:nonEmpty(),edits:anyValue,before:optional(anyValue)}),value:anyValue,summary:'在独立剧情分支批量编辑可见聊天正文，撤销相关派生事实'},
  rebindHelperWorldbooks:{req:object({...sessionIdField,...helperFrameFields,messageId:int().check(minimum(0)),storyId:nonEmpty(),bindingRevision:nonEmpty(),kind:enum_(['global','character','chat','ensure-chat','settings']),selection:anyValue}),value:anyValue,summary:'修改固定会话世界书绑定，聊天切换保留剧情副本并经过 WAL'},
  getHelperWorldbookContext:{req:object({...sessionIdField,storyId:nonEmpty()}),value:anyValue,summary:'读取固定剧情的世界书目录和绑定'},
  helperWorldbookOperation:{req:object({...sessionIdField,...helperFrameFields,messageId:int().check(minimum(0)),storyId:nonEmpty(),bindingRevision:nonEmpty(),name:nonEmpty(),operation:enum_(['get','replace','create','upsert','delete']),revision:optional(nonEmpty()),entries:optional(anyValue),label:optional(nonEmpty())}),value:anyValue,summary:'世界书资产 CRUD，聊天书写入经过当前剧情 WAL'},
  getSessionHelperScripts:{req:object({...sessionIdField,storyId:nonEmpty()}),value:anyValue,summary:'读取固定会话的三类脚本库快照'},
  commitSessionHelperScripts:{req:object({...sessionIdField,...helperFrameFields,storyId:nonEmpty(),bindingRevision:nonEmpty(),type:enum_(['global','preset','character']),revision:nonEmpty(),trees:anyValue}),value:anyValue,summary:'校验固定会话绑定与资产修订后保存脚本库'},
  getHelperScriptLibrary:{req:object({target:helperScriptTarget()}),value:anyValue,summary:'读取全局、预设或角色脚本库及修订'},
  saveHelperScriptLibrary:{req:object({target:helperScriptTarget(),revision:nonEmpty(),trees:anyValue}),value:anyValue,summary:'按修订保存指定脚本库'},
  saveCharacterHelperScripts:{req:object({cardId:nonEmpty(),revision:nonEmpty(),trees:anyValue}),value:anyValue,summary:'按修订号保存角色脚本，保留其它角色资产字段'},
  commitHelperVariables: {
    req: object({ ...sessionIdField, ...helperFrameFields, messageId: int().check(minimum(0)), storyId: nonEmpty(), historyRevision: nonEmpty(), changes: anyValue }), value: anyValue,
    summary: '校验剧情与历史修订后，通过楼层 WAL 提交变量表差异',
  },
  swipeGreeting: {
    req: object({ ...sessionIdField, ...helperFrameFields, index: int().check(minimum(0)) }),
    value: anyValue,
    summary: '切换开场白变体（产生子会话）',
  },
  // 楼层（按 assistant 消息 id 定位楼层；被中断的楼层没有 finalized 消息、宿主 slot 不挂，
  // 操作条由 chat.node 渲染侧补挂并以 turn 定位，故 regenerate/rollbackToFloor/getFloorSiblings
  // 额外接受 turn 号；操作产生分支子会话，client 负责打开）
  regenerate: {
    req: object({ ...sessionIdField, messageId: optional(nonEmpty()), turn: optional(turnNumber()) }),
    value: anyValue,
    summary: '重新生成指定楼层（缺省最后一轮），分支会话自动续跑',
  },
  recoverFailedTurn: {
    req: object({ ...sessionIdField, turn: turnNumber(), endSeq: int().check(minimum(0)), action: union([literal('retry'), literal('discard')]) }),
    value: anyValue,
    summary: '核对失败结束帧后，从该轮之前创建分支，可选择重放原输入',
  },
  rollbackToFloor: {
    req: object({ ...sessionIdField, messageId: optional(nonEmpty()), turn: optional(turnNumber()) }),
    value: anyValue,
    summary: '回退到指定楼层（保留该层，丢弃其后），不自动续跑；messageId 与 turn 至少给其一',
  },
  getFloorUserMessage: {
    req: object({ ...sessionIdField, ...messageIdField }),
    value: anyValue,
    summary: '读取指定楼层的首条用户消息（编辑预填用）',
  },
  editUserMessage: {
    req: object({ ...sessionIdField, ...messageIdField, text: nonEmpty() }),
    value: anyValue,
    summary: '编辑指定楼层的用户消息并重跑（产生子会话）',
  },
  getFloorAssistantMessage: {
    req: object({ ...sessionIdField, ...messageIdField }),
    value: anyValue,
    summary: '读取指定楼层的 assistant 正文（编辑预填用）',
  },
  editAssistantMessage: {
    req: object({ ...sessionIdField, ...messageIdField, text: nonEmpty() }),
    value: anyValue,
    summary: '编辑指定楼层的 assistant 正文（产生子会话，停在编辑后状态）',
  },
  continueFloor: {
    req: object({ ...sessionIdField, ...messageIdField }),
    value: anyValue,
    summary: '续写最后一层（被截断的）回复：不 fork，直接驱动画前会话',
  },
  getFloorSiblings: {
    req: object({ ...sessionIdField, messageId: optional(nonEmpty()), turn: optional(turnNumber()) }),
    value: object({
      swipe: nullable(
        object({
          turn: int(),
          index: int(),
          total: int(),
          siblings: array(string()),
        }),
      ),
    }),
    summary: '同一楼层分支会话的兄弟导航（‹ n/m ›；无兄弟时 swipe=null）',
  },
  getFloorActionStates: {
    req: object({
      ...sessionIdField,
      messageIds: array(nonEmpty()).check(minLength(1), maxLength(FLOOR_ACTION_BATCH_MAX)),
    }),
    value: anyValue,
    summary: '批量读取同一会话多条消息的开场白、分支兄弟与可续写状态',
  },
  impersonate: {
    req: object({ ...sessionIdField, hint: optional(string().check(maxLength(2000))) }),
    value: anyValue,
    summary: '以用户身份代写一句台词（不入会话日志，由前端填入输入）',
  },
  // 记忆
  getMemories: { req: object({ ...storyScope }), value: anyValue, summary: '列出角色记忆' },
  saveMemory: {
    req: object({
      ...storyScope,
      id: optional(nonEmpty()),
      body: nonEmpty(),
      tags: optional(array(string())),
      keys: optional(array(string())),
    }),
    value: anyValue,
    summary: '新增或更新记忆',
  },
  deleteMemory: { req: object({ ...storyScope, id: nonEmpty() }), value: anyValue, summary: '删除记忆' },
  compressMemories: { req: object({ ...storyScope }), value: anyValue, summary: '无损归并最旧一批记忆（减少条目数）' },
  getStoryRecovery: { req: object({ ...storyScope }), value: anyValue, summary: '列出剧情中未完成回滚恢复的楼层' },
  resetStoryRecovery: { req: object({ ...storyScope }), value: anyValue, summary: '重置未完成回滚的恢复游标并解除写屏障' },
  // 世界状态
  getWorldDeltas: { req: object({ ...storyScope }), value: anyValue, summary: '列出世界状态变化层' },
  revokeWorldDelta: { req: object({ ...storyScope, id: nonEmpty() }), value: anyValue, summary: '撤销一条变化' },
  addWorldDelta: {
    req: object({
      ...storyScope,
      type: enum_(['add', 'update', 'invalidate']),
      content: nonEmpty(),
      ref: optional(nullable(string())),
      keys: optional(array(string())),
      order: optional(number()),
    }),
    value: anyValue,
    summary: '手动新增一条世界状态',
  },
  exportMergedLorebook: { req: object({ ...storyScope }), value: anyValue, summary: '导出合并变化层后的世界书' },
  // 调试
  getTriggerLog: { req: object({ ...sessionIdField }), value: anyValue, summary: '最近一次组装的触发日志' },
  previewPrompt: { req: object({ ...sessionIdField }), value: anyValue, summary: '预览完整提示词序列' },
  getContextUsage: {
    req: object({ ...sessionIdField }),
    value: anyValue,
    summary: '读取会话上下文占用（token-meter 投影；宿主未挂投影时 usage=null）',
  },
  getDataInfo: { req: object({}), value: anyValue, summary: 'Tavern 数据目录路径' },
  getPluginAbout: { req: object({}), value: anyValue, summary: '读取插件版本与项目地址' },
  checkPluginUpdate: { req: object({}), value: anyValue, summary: '检查 GitHub 正式发布与宿主兼容性，不安装更新' },
  getAvatar: { req: object({ ...cardIdField }), value: anyValue, summary: '角色头像 dataURL' },
  // 设置（采样参数与世界书全局设置等，落 dsh 设置命名空间 dsh-tavern）
  getSettings: { req: object({}), value: anyValue, summary: '读取 Tavern 设置' },
  // patch：设置深补丁（嵌套 Partial，难用 zod 精确刻画），宽松传输，由 schemastery（node/config）校验合并。
  updateSettings: { req: object({ patch: anyValue }), value: anyValue, summary: '合并更新 Tavern 设置' },
} satisfies Record<keyof TavernMethodResults, { req: ZodMiniType; value: ZodMiniType; summary: string }>

export type TavernServiceContract = { [K in keyof TavernMethodResults]: (request: TavernMethodRequests[K]) => TavernMethodResults[K] | Promise<TavernMethodResults[K]> }
export type TavernMethodRequests = { [K in keyof typeof METHODS]: Infer<typeof METHODS[K]['req']> }

// ---------------------------------------------------------------------------
// 结果类型（裸业务值）的单一来源
// ---------------------------------------------------------------------------
// service.ts 每个方法的返回注解与 client/types.ts 的 TavernRemote 镜像都索引
// TavernMethodResults：改任何一面的返回形状，另一面立即编译报错。
// 上面全是 type-only 引用（core/state/node 的实现类型），不进 client bundle；
// 形状以 service.ts 的实际 return 为准，这里只写契约不包信封。

/** inspectCharacter 的导入前预览（不落盘）。 */
export interface CharacterInspect {
  name: string
  hasAvatar: boolean
  hasCharacterBook: boolean
  characterBookName: string | null
  entryCount: number
  compatibility: CharacterCompatibilityReport
}

/** getCharacterDetail 的角色卡详情（归一化卡的扁平字段 + 世界书/头像元信息）。 */
export interface CharacterDetail {
  cardId: string
  revision: string
  name: string
  description: string
  personality: string
  scenario: string
  firstMes: string
  alternateGreetings: string[]
  mesExample: string
  systemPrompt: string
  postHistoryInstructions: string
  creatorNotes: string
  creator: string
  characterVersion: string
  tags: string[]
  spec: CharacterCard['spec']
  hasCharacterBook: boolean
  characterBookName: string | null
  characterBookEntryCount: number
  hasAvatar: boolean
  depthPrompt: CharacterCard['depthPrompt']
  extensions: CharacterCard['extensions']
  /** 角色卡默认绑定的公共库世界书 ID 列表（可选以兼容旧宿主响应）。 */
  boundLorebookIds?: string[]
  /** 角色卡前端自定义 CSS（仅注入前端沙箱 iframe，绝不进入模型上下文）。 */
  customCss?: string
  /** CCv3 nickname 生效后的提示词身份；列表、标题与头像仍使用 name。 */
  characterName?: string
}

/** listPresets 的预设摘要。 */
export interface PresetSummary {
  id: string
  name: string
  regexCount: number
}

/** 展示正则的去重诊断；仅传前 64 条，total 保留实际去重条数以标明截断。 */
export interface DisplayRegexDiagnostics {
  errors: Array<{ ruleId: string; ruleName: string; message: string }>
  total: number
}

/** 开场白入模净化后的展示统计（支持新会话宿主日志分离与旧会话请求副本兜底两种口径）。 */
export interface GreetingOptimizationInfo {
  mode: 'strip-code' | 'plain-text'
  /** 'host-history'：写入宿主日志前已分离，全供应商与宿主上下文计量均受益；'request-copy'：旧会话在发信副本与扫描中剥离。 */
  scope?: 'host-history' | 'request-copy'
  rawChars: number
  promptChars: number
  rawTokensEst: number
  promptTokensEst: number
  placeholderFallback?: boolean
  /** 旧会话仅在请求副本中净化时附带的有界预览文本（最多 128 KiB），供前端检视弹窗对照实际入模内容。 */
  promptPreview?: string
}

/** renderOutputText：展示文本经 output/render 正则与 HTML 抽取后的形态。 */
export interface RenderedOutput {
  /** 原文包含未闭合卡面；显示待续写提示，保持源码在原始消息中。 */
  pendingHtml?:true
  /** 当前消息是否为本插件写入的开场白。 */
  isGreeting?: boolean
  /** 若开场白写入时已与入模纯文本分离，标明净化模式与体积压缩对比。 */
  greetingOptimization?: GreetingOptimizationInfo
  /** iframe 卡面需要的完整历史与变量快照；纯文本不携带。 */
  helper?: HelperSnapshot
  /** 纯文本匹配脚本选项和展示事件所需的有界只读身份。 */
  helperContext?: HelperDisplayContext
  helperScripts?: HelperScriptContext
  helperWorldbooks?:HelperWorldbookContext
  userName?: string
  /** 交互卡 {{char}} 宏使用的有效角色身份；气泡标题与 name2 仍使用资产 name。 */
  characterName?: string
  /** 角色卡前端自定义 CSS（仅在允许 HTML 渲染时附带；绝不进入提示词）。 */
  cardCss?: string
  parts?: TemplateDisplayPart[]
  regexDiagnostics?: DisplayRegexDiagnostics
  text: string
  html: string | null
  htmls: string[]
  interactiveCards: boolean
  whitelist: string[]
  greetings: string[]
  greetingIndex: number
  canSwipeGreeting: boolean
}

/** renderOutputTexts 的单项：卡面快照、脚本库、世界书、角色卡 CSS 与开场白列表改为引用批次共享部分。 */
export type RenderedOutputBatchItem = Omit<RenderedOutput, 'helper' | 'helperScripts' | 'helperWorldbooks' | 'cardCss' | 'greetings'> & {
  /** 存在时该项带卡面快照：批次 helperBase 加上这个 currentMessageId。 */
  helperMessageId?: number
  /** 存在时该项带批次共享的 helperScripts 与 helperWorldbooks。 */
  helperExtras?: true
  /** 存在时该项使用批次共享的 cardCss。 */
  cardCssRef?: true
  /** 存在时该项使用批次共享的 greetings。 */
  greetingsRef?: true
  /** 旧宿主或单批内不同开场白列表时的兼容直出字段。 */
  greetings?: string[]
}

/** renderOutputTexts：同一会话一批气泡的展示结果；单项失败只携带该项错误。 */
export interface RenderedOutputBatch {
  items: Array<{ ok: true; value: RenderedOutputBatchItem } | { ok: false; error: string }>
  helperBase?: HelperSnapshotBase
  helperScripts?: HelperScriptContext
  helperWorldbooks?: HelperWorldbookContext
  cardCss?: string
  greetings?: string[]
}

/** previewPrompt 的完整提示词预览（仅预览通道，live 插不进会话日志中间）。 */
export interface PromptPreview {
  actualRequest: { text: string; truncated: boolean } | null
  /** 本会话自有步骤的宿主 usage 汇总（不含分支继承的父会话步骤）。 */
  cacheUsage: CacheUsageSummary
  standing: string
  turnContext: string
  system: string
  messages: ChatMessage[]
  logLines: string[]
  worldInfoBudget: WIEngineResult['budget']
  assembleBudget: AssembledPrompt['stats']
}

/** getContextUsage 的 token-meter 投影快照；宿主未挂投影时整体为 null。 */
export interface ContextUsage {
  surfaceTokens: number
  pressureTokens: number | null
  contextWindow: number | null
  percent: number | null
  systemTokens: number | null
  toolsTokens: number | null
  messageTokens: number | null
}

/**
 * 历史里仍在模型可见面上的旧 tavern:turn 快照（token 为本地估算）。projected=true 表示本会话走
 * DeepSeek 预设投影，这些旧快照在发信前已被剔除，不占实际请求。
 */
export interface StaleTurnContextUsage {
  snapshots: number
  tokens: number
  projected: boolean
}

/** 单条消息操作栏的聚合只读状态（开场白 swipe、同层分支兄弟导航与是否可续写）。 */
export interface FloorActionStateItem {
  greeting: GreetingFloorState
  siblings: { swipe: (SiblingSwipe & { turn: number }) | null }
  canContinue: boolean
  failedTurn?: { turn: number; endSeq: number }
}

/** 方法名 → 裸业务结果类型。加/改 remote 方法时必须与 METHODS、service 实现、client 镜像同步。 */
export interface TavernMethodResults {
  listSessionImportWorkspaces: { items: Array<{ id: string; title: string }> }
  exportSessionArchive: { archive: unknown }
  importSessionArchive: { sessionId: string }
  getPluginAbout: PluginAbout
  checkPluginUpdate: PluginUpdate
  abandonHelperMvu:{disabled:true;abandoned:number}
  enableHelperMvu:{enabled:boolean;changed:boolean}
  prepareHelperMvuJob:HelperMvuWork
  commitHelperMvuJob:HelperMvuWork
  getEditorDraft: { draft: { value: unknown; updatedAt: string } | null }
  saveEditorDraft: { saved: true }
  deleteEditorDraft: { deleted: true }
  listStories: { items: import('./state/story.js').StorySummary[] }
  // 角色
  listCharacters: { items: CharacterSummary[] }
  listArchivedCharacters: { items: ArchivedCharacterSummary[] }
  archiveCharacter: { archived: boolean }
  restoreCharacter: { restored: boolean }
  inspectCharacter: CharacterInspect
  importCharacter: { cardId: string; name: string }
  getCharacterDeletePlan: import('./node/state.js').CharacterDeletePlan
  deleteCharacter: { deleted: boolean; salvagedLorebook: string | null; clearedBindingCount?: number }
  getCharacterDetail: CharacterDetail
  saveCharacter: { cardId: string; name: string; revision: string }
  createCharacter: { cardId: string; name: string }
  exportCharacter: { json: unknown; pngBase64: string; name: string }
  getAvatar: { dataUrl: string | null }
  // 预设
  listPresets: { items: PresetSummary[] }
  importPreset: { id: string; warnings: string[] }
  savePreset: { id: string; revision: string }
  deletePreset: { deleted: boolean }
  getPreset: { preset: PromptPreset; revision: string }
  // 世界书库
  listLorebooks: { items: string[] }
  getLorebook: { json: unknown; revision: string }
  importLorebook: { name: string; entryCount: number }
  saveLorebook: { name: string; revision: string }
  deleteLorebook: { deleted: boolean }
  setLorebookCharacters: { updated: number; affectedCardIds: string[] }
  getCharacterLorebook: { name: string; json: unknown; entryCount: number; revision: string }
  saveCharacterLorebook: { name: string; entryCount: number; revision: string }
  deleteEmbeddedLorebook: { deleted: boolean }
  getChatLorebook: { json: unknown; revision: string }
  saveChatLorebook: { saved: boolean; revision: string }
  getJournal: { text: string; revision: string }
  saveJournal: { saved: boolean; revision: string }
  // 人设
  listPersonas: { items: Array<Persona & { revision: string }> }
  savePersona: { id: string; revision: string; defaultWarning?: string }
  deletePersona: { deleted: boolean }
  // 正则
  listRegexRules: { rules: RegexRule[]; revision: string }
  saveRegexRules: { count: number; revision: string }
  // 会话绑定
  getSessionBinding: { binding: SessionBinding | null; userName: string; canSwipeGreeting: boolean; conversationStarted: boolean }
  setSessionBinding: { saved: boolean }
  clearSessionBinding: { cleared: boolean }
  // 开场白
  ensureGreeting: { created: boolean; conversationStarted: boolean }
  getGreetingSwipe: GreetingFloorState
  renderOutputText: RenderedOutput
  renderOutputTexts: RenderedOutputBatch
  getHelperEventState: {storyId:string;historyRevision:string;messages:{seq:number;message_id:number;role:'user'|'assistant'}[];writable:boolean;closedThrough:number}
  getHelperSnapshot: HelperSnapshot
  openHelperFrame:{token:string}
  closeHelperFrame:void
  getHelperScriptBundle: HelperScriptBundle
  getCharacterHelperScripts:HelperScriptLibrary
  editHelperMessages:HelperMessageEditResult
  rebindHelperWorldbooks:HelperWorldbookContext
  getHelperWorldbookContext:HelperWorldbookContext
  helperWorldbookOperation:HelperWorldbookResult
  getSessionHelperScripts:HelperScriptContext
  commitSessionHelperScripts:HelperScriptView
  getHelperScriptLibrary:HelperScriptAsset
  saveHelperScriptLibrary:HelperScriptAsset
  saveCharacterHelperScripts:HelperScriptLibrary
  commitHelperVariables: HelperSnapshot
  swipeGreeting: { childSessionId: string; index: number; title: string }
  // 楼层
  regenerate: ForkResult
  recoverFailedTurn: ForkResult
  rollbackToFloor: ForkResult
  getFloorUserMessage: { turn: number; text: string }
  editUserMessage: ForkResult
  getFloorAssistantMessage: { turn: number; text: string }
  editAssistantMessage: ForkResult
  continueFloor: { continued: boolean }
  getFloorSiblings: { swipe: (SiblingSwipe & { turn: number }) | null }
  getFloorActionStates: { items: FloorActionStateItem[] }
  impersonate: { text: string }
  // 记忆
  getMemories: { items: MemoryEntry[] }
  saveMemory: { id: string }
  deleteMemory: { deleted: boolean }
  compressMemories: { merged: number }
  getStoryRecovery: { floors: string[] }
  resetStoryRecovery: { reset: string[] }
  // 世界状态
  getWorldDeltas: { items: WorldDelta[] }
  revokeWorldDelta: { revoked: boolean }
  addWorldDelta: { id: string }
  exportMergedLorebook: { json: unknown }
  // 调试
  getTriggerLog: { log: { at: string; lines: string[] } | null }
  previewPrompt: PromptPreview
  getContextUsage: { usage: ContextUsage | null; staleTurnContext: StaleTurnContextUsage | null }
  getDataInfo: { dataHome: string }
  // 设置
  getSettings: { settings: TavernConfigRaw }
  updateSettings: { settings: TavernConfigRaw }
}

function descriptor(method: string, def: (typeof METHODS)[keyof typeof METHODS]) {
  return {
    id: `dsh-liketavern#tavern/${method}`,
    service: 'tavern',
    namespace: 'tavern',
    method,
    invocation: { kind: 'direct' as const },
    parameters: [
      {
        name: 'request',
        wire: 'request',
        source: 'json' as const,
        codec: { mode: 'strict' as const, typeSymbol: `dsh-liketavern/types#${method}Request`, create: () => def.req },
      },
    ],
    result: { mode: 'strict' as const, typeSymbol: `dsh-liketavern/types#${method}Result`, create: () => def.value },
  }
}

const descriptors = Object.entries(METHODS).map(([method, def]) => descriptor(method, def))

/** host 侧贡献：注册进 ctx.typert（gateway 以 strict codec 校验出入参）。 */
export const TYPERT_HOST = {
  package: 'dsh-liketavern',
  face: 'host' as const,
  schemas: [],
  invocations: descriptors,
  model: {
    services: [
      {
        description: 'Tavern 角色扮演服务：角色卡、世界书、预设、记忆、世界状态、楼层操作与提示词预览。',
        summary: 'SillyTavern 兼容角色扮演服务。',
        tags: [],
        jsDoc: '/** Tavern service: cards, lorebooks, presets, memories, world deltas, floor ops. */',
        key: 'tavern',
        exportName: 'TavernService',
        members: Object.entries(METHODS).map(([method, def]) => ({
          kind: 'method' as const,
          name: method,
          signature: `async ${method}(request): Promise<Envelope>`,
          summary: def.summary,
          jsDoc: `/** ${def.summary} */`,
        })),
        types: [],
      },
    ],
    events: [],
    objects: [],
  },
} satisfies TypertContribution

/** client 侧贡献：ctx.remote.$mount(TYPERT_REMOTE) 后以 ctx.remote.tavern.<method>(request) 调用。 */
export const TYPERT_REMOTE = {
  package: 'dsh-liketavern',
  descriptors,
}
