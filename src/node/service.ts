/**
 * Tavern 的 Typert 入口。显式保留原型方法，按调用传入当前宿主上下文，业务规则由各模块负责。
 * 请求类型由 remote.ts 的 schema 推导，结果由 TavernServiceContract 约束。
 * 只返回业务值或抛错，响应信封由 gateway 生成。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { TavernSettingsScope } from './config.js'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { FloorError, continueFloor, editAssistantMessage, editUserMessage, getFloorActionStates, getFloorAssistantMessage, getFloorSiblings, getFloorUserMessage, getGreetingSwipe, recoverFailedTurn, regenerate, rollbackToFloor, swipeGreeting } from './floors.js'
import { impersonate } from './impersonate.js'
import { getHelperWorldbookContext, helperWorldbookOperation, rebindHelperWorldbooks } from './helperWorldbook.js'
import { editHelperMessages } from './helperChatEdits.js'
import { getHelperSnapshot, commitHelperVariables, getHelperScriptBundle } from './helperRuntime.js'
import { prepareHelperMvuJob, commitHelperMvuJob } from './helperMvu.js'
import { abandonHelperMvu } from './helperMvuAbandon.js'
import { enableHelperMvu } from './helperMvuEnable.js'
import { getHelperEventState } from './helperEventState.js'
import { openHelperFrame, closeHelperFrame, helperFrameWriteGuard } from './helperFrameLease.js'
import type { TavernState } from './state.js'
import type { TavernServiceContract, TavernMethodResults as Results, TavernMethodRequests as Requests } from '../remote.js'
import { deleteEditorDraft, getEditorDraft, saveEditorDraft } from './editorDrafts.js'
import { createPluginAboutReader, type PluginAboutReader } from './pluginAbout.js'
import { snapshotSessionArchive } from './sessionArchiveSnapshot.js'
import { importSessionArchive } from './sessionArchiveImport.js'
import * as characters from './service/characters.js'
import * as library from './service/library.js'
import * as sessionBinding from './service/sessionBinding.js'
import * as story from './service/story.js'
import * as diagnostics from './service/diagnostics.js'
import { renderOutputText, renderOutputTexts } from './display/render.js'

export class TavernService extends TypertRemoteService implements TavernServiceContract {
  constructor(
    ctx: Context,
    /** 运行时中枢（agent 面插件经 ctx.tavern 访问）。 */
    readonly state: TavernState,
    private readonly settingsScope: TavernSettingsScope,
  ) {
    super(ctx, 'tavern')
  }

  private readonly avatarCache: characters.AvatarCache = new Map()

  // 会话迁移
  async listSessionImportWorkspaces(_request: Requests['listSessionImportWorkspaces']): Promise<Results['listSessionImportWorkspaces']> {
    const registry = this.ctx.get('workspaceRegistry') as { list(): Array<{ id: string; title: string }> } | undefined
    if (!registry) throw new Error('宿主工作区服务不可用')
    return { items: registry.list().map(({ id, title }) => ({ id, title })) }
  }

  async exportSessionArchive(request: Requests['exportSessionArchive']): Promise<Results['exportSessionArchive']> {
    return { archive: await snapshotSessionArchive(this.ctx, this.state, request.sessionId) }
  }

  async importSessionArchive(request: Requests['importSessionArchive']): Promise<Results['importSessionArchive']> {
    let input: unknown
    try { input = JSON.parse(request.archiveJson) as unknown } catch { throw new Error('会话迁移文件不是有效的 JSON') }
    return importSessionArchive(this.ctx, this.state, input, request.workspaceId)
  }

  // 未提交的编辑器草稿
  async getEditorDraft(request: Requests['getEditorDraft']): Promise<Results['getEditorDraft']> {
    return { draft: await getEditorDraft(this.state.paths.root, request.owner, request.key) }
  }

  async saveEditorDraft(request: Requests['saveEditorDraft']): Promise<Results['saveEditorDraft']> {
    await saveEditorDraft(this.state.paths.root, request.owner, request.key, request.value)
    return { saved: true }
  }

  async deleteEditorDraft(request: Requests['deleteEditorDraft']): Promise<Results['deleteEditorDraft']> {
    await deleteEditorDraft(this.state.paths.root, request.owner, request.key)
    return { deleted: true }
  }

  // 设置
  getSettings(_request: Requests['getSettings']): Results['getSettings'] {
    return { settings: this.settingsScope.get() }
  }

  async updateSettings(request: Requests['updateSettings']): Promise<Results['updateSettings']> {
    if (!request.patch || typeof request.patch !== 'object' || Array.isArray(request.patch)) throw new FloorError('invalid-settings', '设置补丁必须是对象')
    await this.settingsScope.update(request.patch)
    return { settings: this.settingsScope.get() }
  }

  // 角色卡
  listCharacters(_request: Requests['listCharacters']): Promise<Results['listCharacters']> {
    return characters.listCharacters(this.state)
  }

  listArchivedCharacters(_request: Requests['listArchivedCharacters']): Promise<Results['listArchivedCharacters']> {
    return characters.listArchivedCharacters(this.state)
  }

  archiveCharacter(request: Requests['archiveCharacter']): Promise<Results['archiveCharacter']> {
    return characters.archiveCharacter(this.state, request)
  }

  restoreCharacter(request: Requests['restoreCharacter']): Promise<Results['restoreCharacter']> {
    return characters.restoreCharacter(this.state, request)
  }

  inspectCharacter(request: Requests['inspectCharacter']): Promise<Results['inspectCharacter']> {
    return characters.inspectCharacter(request)
  }

  importCharacter(request: Requests['importCharacter']): Promise<Results['importCharacter']> {
    return characters.importCharacter(this.state, request)
  }

  getCharacterDeletePlan(request: Requests['getCharacterDeletePlan']): Promise<Results['getCharacterDeletePlan']> {
    return characters.getCharacterDeletePlan(this.ctx, this.state, request)
  }

  deleteCharacter(request: Requests['deleteCharacter']): Promise<Results['deleteCharacter']> {
    return characters.deleteCharacter(this.state, this.avatarCache, request)
  }

  getCharacterDetail(request: Requests['getCharacterDetail']): Promise<Results['getCharacterDetail']> {
    return characters.getCharacterDetail(this.state, request)
  }

  saveCharacter(request: Requests['saveCharacter']): Promise<Results['saveCharacter']> {
    return characters.saveCharacter(this.state, request)
  }

  createCharacter(request: Requests['createCharacter']): Promise<Results['createCharacter']> {
    return characters.createCharacter(this.state, request)
  }

  exportCharacter(request: Requests['exportCharacter']): Promise<Results['exportCharacter']> {
    return characters.exportCharacter(this.state, request)
  }

  getAvatar(request: Requests['getAvatar']): Promise<Results['getAvatar']> {
    return characters.getAvatar(this.state, this.avatarCache, request)
  }

  // 共享资产
  listPresets(_request: Requests['listPresets']): Promise<Results['listPresets']> {
    return library.listPresets(this.state)
  }

  importPreset(request: Requests['importPreset']): Promise<Results['importPreset']> {
    return library.importPreset(this.state, request)
  }

  savePreset(request: Requests['savePreset']): Promise<Results['savePreset']> {
    return library.savePreset(this.state, request)
  }

  deletePreset(request: Requests['deletePreset']): Promise<Results['deletePreset']> {
    return library.deletePreset(this.state, request)
  }

  getPreset(request: Requests['getPreset']): Promise<Results['getPreset']> {
    return library.getPreset(this.state, request)
  }

  listLorebooks(_request: Requests['listLorebooks']): Promise<Results['listLorebooks']> {
    return library.listLorebooks(this.state)
  }

  getLorebook(request: Requests['getLorebook']): Promise<Results['getLorebook']> {
    return library.getLorebook(this.state, request)
  }

  importLorebook(request: Requests['importLorebook']): Promise<Results['importLorebook']> {
    return library.importLorebook(this.state, request)
  }

  saveLorebook(request: Requests['saveLorebook']): Promise<Results['saveLorebook']> {
    return library.saveLorebook(this.state, request)
  }

  deleteLorebook(request: Requests['deleteLorebook']): Promise<Results['deleteLorebook']> {
    return library.deleteLorebook(this.state, request)
  }

  setLorebookCharacters(request: Requests['setLorebookCharacters']): Promise<Results['setLorebookCharacters']> {
    return library.setLorebookCharacters(this.state, request)
  }

  getCharacterLorebook(request: Requests['getCharacterLorebook']): Promise<Results['getCharacterLorebook']> {
    return library.getCharacterLorebook(this.state, request)
  }

  saveCharacterLorebook(request: Requests['saveCharacterLorebook']): Promise<Results['saveCharacterLorebook']> {
    return library.saveCharacterLorebook(this.state, request)
  }

  deleteEmbeddedLorebook(request: Requests['deleteEmbeddedLorebook']): Promise<Results['deleteEmbeddedLorebook']> {
    return library.deleteEmbeddedLorebook(this.state, request)
  }

  listPersonas(_request: Requests['listPersonas']): Promise<Results['listPersonas']> {
    return library.listPersonas(this.state)
  }

  savePersona(request: Requests['savePersona']): Promise<Results['savePersona']> {
    return library.savePersona(this.state, this.settingsScope, request)
  }

  deletePersona(request: Requests['deletePersona']): Promise<Results['deletePersona']> {
    return library.deletePersona(this.state, this.settingsScope, request)
  }

  listRegexRules(_request: Requests['listRegexRules']): Promise<Results['listRegexRules']> {
    return library.listRegexRules(this.state)
  }

  saveRegexRules(request: Requests['saveRegexRules']): Promise<Results['saveRegexRules']> {
    return library.saveRegexRules(this.state, request)
  }

  // 会话归属与开场白
  getSessionBinding(request: Requests['getSessionBinding']): Promise<Results['getSessionBinding']> {
    return sessionBinding.getSessionBinding(this.ctx, this.state, request)
  }

  setSessionBinding(request: Requests['setSessionBinding']): Promise<Results['setSessionBinding']> {
    return sessionBinding.setSessionBinding(this.ctx, this.state, request)
  }

  clearSessionBinding(request: Requests['clearSessionBinding']): Promise<Results['clearSessionBinding']> {
    return sessionBinding.clearSessionBinding(this.ctx, this.state, request)
  }

  ensureGreeting(request: Requests['ensureGreeting']): Promise<Results['ensureGreeting']> {
    return sessionBinding.ensureGreeting(this.ctx, this.state, request)
  }

  async swipeGreeting(request: Requests['swipeGreeting']): Promise<Results['swipeGreeting']> {
    return this.state.enqueueSessionTask(request.sessionId, () =>
      swipeGreeting(this.floorDeps(), request.sessionId, request.index, helperFrameWriteGuard(this.state, request, request.frameLease)),
    )
  }

  async getGreetingSwipe(request: Requests['getGreetingSwipe']): Promise<Results['getGreetingSwipe']> {
    await this.state.waitForSessionCommits(request.sessionId)
    return getGreetingSwipe(this.floorDeps(), request.sessionId, request.messageId)
  }

  /** 分支兄弟导航是只读查询：等排队中的楼层任务落定即可，不进串行队列，也不等空闲记忆维护。 */
  async getFloorSiblings(request: Requests['getFloorSiblings']): Promise<Results['getFloorSiblings']> {
    await this.state.waitForSessionCommits(request.sessionId)
    return getFloorSiblings(this.floorDeps(), request.sessionId, request.messageId, request.turn)
  }

  /** 长历史首屏批量读取消息操作栏状态：共享一次提交等待、事件快照与兄弟索引检查。 */
  async getFloorActionStates(request: Requests['getFloorActionStates']): Promise<Results['getFloorActionStates']> {
    await this.state.waitForSessionCommits(request.sessionId)
    return getFloorActionStates(this.floorDeps(), request.sessionId, request.messageIds)
  }

  regenerate(request: Requests['regenerate']): Promise<Results['regenerate']> {
    return this.state.enqueueSessionTask(request.sessionId, () =>
      regenerate(this.floorDeps(), request.sessionId, request.messageId, request.turn),
    )
  }

  recoverFailedTurn(request: Requests['recoverFailedTurn']): Promise<Results['recoverFailedTurn']> {
    return this.state.enqueueSessionTask(request.sessionId, () =>
      recoverFailedTurn(this.floorDeps(), request),
    )
  }

  rollbackToFloor(request: Requests['rollbackToFloor']): Promise<Results['rollbackToFloor']> {
    return this.state.enqueueSessionTask(request.sessionId, () =>
      rollbackToFloor(this.floorDeps(), request.sessionId, request.messageId, request.turn),
    )
  }

  async getFloorUserMessage(request: Requests['getFloorUserMessage']): Promise<Results['getFloorUserMessage']> {
    await this.state.waitForSessionCommits(request.sessionId)
    return getFloorUserMessage(this.floorDeps(), request.sessionId, request.messageId)
  }

  editUserMessage(request: Requests['editUserMessage']): Promise<Results['editUserMessage']> {
    return this.state.enqueueSessionTask(request.sessionId, () =>
      editUserMessage(this.floorDeps(), request.sessionId, request.messageId, request.text),
    )
  }

  async getFloorAssistantMessage(request: Requests['getFloorAssistantMessage']): Promise<Results['getFloorAssistantMessage']> {
    await this.state.waitForSessionCommits(request.sessionId)
    return getFloorAssistantMessage(this.floorDeps(), request.sessionId, request.messageId)
  }

  editAssistantMessage(request: Requests['editAssistantMessage']): Promise<Results['editAssistantMessage']> {
    return this.state.enqueueSessionTask(request.sessionId, () =>
      editAssistantMessage(this.floorDeps(), request.sessionId, request.messageId, request.text),
    )
  }

  continueFloor(request: Requests['continueFloor']): Promise<Results['continueFloor']> {
    return this.state.enqueueSessionTask(request.sessionId, () =>
      continueFloor(this.floorDeps(), request.sessionId, request.messageId),
    )
  }

  /** impersonate 是带外一次性调用，不进会话串行队列（不改会话状态）。 */
  impersonate(request: Requests['impersonate']): Promise<Results['impersonate']> {
    return impersonate({ ctx: this.ctx, state: this.state }, request.sessionId, request.hint)
  }

  // 只读展示
  renderOutputText(request: Requests['renderOutputText']): Promise<Results['renderOutputText']> {
    return renderOutputText(this.ctx, this.state, this.settingsScope, request)
  }

  renderOutputTexts(request: Requests['renderOutputTexts']): Promise<Results['renderOutputTexts']> {
    return renderOutputTexts(this.ctx, this.state, this.settingsScope, request)
  }

  // 酒馆助手与卡面写入许可
  async getHelperEventState(request: Requests['getHelperEventState']): Promise<Results['getHelperEventState']> {
    await this.state.waitForSessionCommits(request.sessionId)
    return getHelperEventState(this.ctx, this.state, request)
  }

  openHelperFrame(request: Requests['openHelperFrame']): Promise<Results['openHelperFrame']> {
    return openHelperFrame(this.ctx, this.state, request)
  }

  async closeHelperFrame(request: Requests['closeHelperFrame']): Promise<void> {
    closeHelperFrame(this.state, request)
  }

  async getHelperSnapshot(request: Requests['getHelperSnapshot']): Promise<Results['getHelperSnapshot']> {
    await this.state.waitForSessionCommits(request.sessionId)
    return getHelperSnapshot(this.ctx, this.state, request.sessionId, request.messageId)
  }

  // MVU 准备与提交在剧情锁内经楼层 WAL 写入，只需等楼层提交；不等空闲记忆维护的辅助请求，
  // 否则客户端 20 秒请求超时会把正常排队误报为失败，状态栏也要等维护结束才更新。
  async prepareHelperMvuJob(request: Requests['prepareHelperMvuJob']): Promise<Results['prepareHelperMvuJob']> {
    await this.state.waitForSessionCommits(request.sessionId)
    return prepareHelperMvuJob(this.ctx, this.state, request)
  }

  async enableHelperMvu(request: Requests['enableHelperMvu']): Promise<Results['enableHelperMvu']> {
    await this.state.waitForSessionTasks(request.sessionId)
    return enableHelperMvu(this.ctx, this.state, request)
  }

  async abandonHelperMvu(request: Requests['abandonHelperMvu']): Promise<Results['abandonHelperMvu']> {
    await this.state.waitForSessionTasks(request.sessionId)
    return abandonHelperMvu(this.state, request)
  }

  async commitHelperMvuJob(request: Requests['commitHelperMvuJob']): Promise<Results['commitHelperMvuJob']> {
    await this.state.waitForSessionCommits(request.sessionId)
    return commitHelperMvuJob(this.ctx, this.state, request)
  }

  async getHelperScriptBundle(request: Requests['getHelperScriptBundle']): Promise<Results['getHelperScriptBundle']> {
    await this.state.waitForSessionCommits(request.sessionId)
    const result = await getHelperScriptBundle(this.ctx, this.state, request.sessionId)
    return result.snapshot
      ? { ...result, worldbooks: await getHelperWorldbookContext(this.state, request.sessionId, result.storyId) }
      : result
  }

  getCharacterHelperScripts(request: Requests['getCharacterHelperScripts']): Promise<Results['getCharacterHelperScripts']> {
    return this.state.getCharacterHelperScripts(request.cardId)
  }

  editHelperMessages(request: Requests['editHelperMessages']): Promise<Results['editHelperMessages']> {
    return this.state.enqueueSessionTask(request.sessionId, () =>
      editHelperMessages(this.ctx, this.state, request.sessionId, request.messageId, request, helperFrameWriteGuard(this.state, request, request.frameLease)),
    )
  }

  rebindHelperWorldbooks(request: Requests['rebindHelperWorldbooks']): Promise<Results['rebindHelperWorldbooks']> {
    return this.state.enqueueSessionTask(request.sessionId, () =>
      rebindHelperWorldbooks(this.ctx, this.state, request.sessionId, request.messageId, request, helperFrameWriteGuard(this.state, request, request.frameLease)),
    )
  }

  async getHelperWorldbookContext(request: Requests['getHelperWorldbookContext']): Promise<Results['getHelperWorldbookContext']> {
    await this.state.waitForSessionCommits(request.sessionId)
    return getHelperWorldbookContext(this.state, request.sessionId, request.storyId)
  }

  async helperWorldbookOperation(request: Requests['helperWorldbookOperation']): Promise<Results['helperWorldbookOperation']> {
    const guard = helperFrameWriteGuard(this.state, request, request.frameLease)
    if (request.operation === 'get') {
      await this.state.waitForSessionCommits(request.sessionId)
      return helperWorldbookOperation(this.ctx, this.state, request.sessionId, request.messageId, request, guard)
    }
    return this.state.enqueueSessionTask(request.sessionId, () =>
      helperWorldbookOperation(this.ctx, this.state, request.sessionId, request.messageId, request, guard),
    )
  }

  async getSessionHelperScripts(request: Requests['getSessionHelperScripts']): Promise<Results['getSessionHelperScripts']> {
    await this.state.waitForSessionCommits(request.sessionId)
    return this.state.getSessionHelperScripts(request.sessionId, request.storyId)
  }

  commitSessionHelperScripts(request: Requests['commitSessionHelperScripts']): Promise<Results['commitSessionHelperScripts']> {
    return this.state.enqueueSessionTask(request.sessionId, () =>
      this.state.commitSessionHelperScripts(request.sessionId, request, helperFrameWriteGuard(this.state, request, request.frameLease)),
    )
  }

  getHelperScriptLibrary(request: Requests['getHelperScriptLibrary']): Promise<Results['getHelperScriptLibrary']> {
    return this.state.getHelperScriptLibrary(request.target)
  }

  saveHelperScriptLibrary(request: Requests['saveHelperScriptLibrary']): Promise<Results['saveHelperScriptLibrary']> {
    return this.state.saveHelperScriptLibrary(request.target, request.revision, request.trees)
  }

  saveCharacterHelperScripts(request: Requests['saveCharacterHelperScripts']): Promise<Results['saveCharacterHelperScripts']> {
    return this.state.saveCharacterHelperScripts(request.cardId, request.revision, request.trees)
  }

  commitHelperVariables(request: Requests['commitHelperVariables']): Promise<Results['commitHelperVariables']> {
    return this.state.enqueueSessionTask(request.sessionId, () =>
      commitHelperVariables(this.ctx, this.state, request, helperFrameWriteGuard(this.state, request, request.frameLease)),
    )
  }

  // 剧情面板
  getChatLorebook(request: Requests['getChatLorebook']): Promise<Results['getChatLorebook']> {
    return story.getChatLorebook(this.state, request)
  }

  saveChatLorebook(request: Requests['saveChatLorebook']): Promise<Results['saveChatLorebook']> {
    return story.saveChatLorebook(this.state, request)
  }

  getJournal(request: Requests['getJournal']): Promise<Results['getJournal']> {
    return story.getJournal(this.state, request)
  }

  saveJournal(request: Requests['saveJournal']): Promise<Results['saveJournal']> {
    return story.saveJournal(this.state, request)
  }

  listStories(request: Requests['listStories']): Promise<Results['listStories']> {
    return story.listStories(this.state, request)
  }

  getMemories(request: Requests['getMemories']): Promise<Results['getMemories']> {
    return story.getMemories(this.state, request)
  }

  saveMemory(request: Requests['saveMemory']): Promise<Results['saveMemory']> {
    return story.saveMemory(this.state, request)
  }

  deleteMemory(request: Requests['deleteMemory']): Promise<Results['deleteMemory']> {
    return story.deleteMemory(this.state, request)
  }

  getStoryRecovery(request: Requests['getStoryRecovery']): Promise<Results['getStoryRecovery']> {
    return story.getStoryRecovery(this.state, request)
  }

  resetStoryRecovery(request: Requests['resetStoryRecovery']): Promise<Results['resetStoryRecovery']> {
    return story.resetStoryRecovery(this.state, request)
  }

  compressMemories(request: Requests['compressMemories']): Promise<Results['compressMemories']> {
    return story.compressMemories(this.state, request)
  }

  getWorldDeltas(request: Requests['getWorldDeltas']): Promise<Results['getWorldDeltas']> {
    return story.getWorldDeltas(this.state, request)
  }

  revokeWorldDelta(request: Requests['revokeWorldDelta']): Promise<Results['revokeWorldDelta']> {
    return story.revokeWorldDelta(this.state, request)
  }

  addWorldDelta(request: Requests['addWorldDelta']): Promise<Results['addWorldDelta']> {
    return story.addWorldDelta(this.state, request)
  }

  exportMergedLorebook(request: Requests['exportMergedLorebook']): Promise<Results['exportMergedLorebook']> {
    return story.exportMergedLorebook(this.state, request)
  }

  // 调试
  getTriggerLog(request: Requests['getTriggerLog']): Results['getTriggerLog'] {
    return { log: this.state.triggerLogs.get(request.sessionId) ?? null }
  }

  previewPrompt(request: Requests['previewPrompt']): Promise<Results['previewPrompt']> {
    return diagnostics.previewPrompt(this.ctx, this.state, request)
  }

  getContextUsage(request: Requests['getContextUsage']): Results['getContextUsage'] {
    return diagnostics.getContextUsage(this.ctx, this.state, request)
  }

  /** 关于页只读取本机版本；版本检查按需联网，不提供安装执行入口。 */
  private pluginAboutReader?: PluginAboutReader
  private get aboutReader(): PluginAboutReader {
    return this.pluginAboutReader ??= createPluginAboutReader({ hostProfile: this.ctx.get('profileContext') })
  }

  getPluginAbout(_request: Requests['getPluginAbout']): Promise<Results['getPluginAbout']> {
    return this.aboutReader.getPluginAbout()
  }

  checkPluginUpdate(_request: Requests['checkPluginUpdate']): Promise<Results['checkPluginUpdate']> {
    return this.aboutReader.checkPluginUpdate()
  }

  /** Tavern 数据目录（$DSH_HOME/dsh-tavern），设置面板展示用。 */
  getDataInfo(_request: Requests['getDataInfo']): Results['getDataInfo'] {
    return { dataHome: this.state.paths.root }
  }

  private floorDeps() {
    return { ctx: this.ctx, state: this.state }
  }
}

export function createTavernService(ctx: Context, state: TavernState, settingsScope: TavernSettingsScope): TavernService {
  return new TavernService(ctx, state, settingsScope)
}
