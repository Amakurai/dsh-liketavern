/**
 * Tavern 的 Typert 入口。显式保留原型方法，按调用传入当前宿主上下文，业务规则由各模块负责。
 * 请求类型由 remote.ts 的 schema 推导，结果由 TavernServiceContract 约束。
 * 只返回业务值或抛错，响应信封由 gateway 生成。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { TavernSettingsScope } from './config.js';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { TavernState } from './state.js';
import type { TavernServiceContract, TavernMethodResults as Results, TavernMethodRequests as Requests } from '../remote.js';
export declare class TavernService extends TypertRemoteService implements TavernServiceContract {
    /** 运行时中枢（agent 面插件经 ctx.tavern 访问）。 */
    readonly state: TavernState;
    private readonly settingsScope;
    constructor(ctx: Context, 
    /** 运行时中枢（agent 面插件经 ctx.tavern 访问）。 */
    state: TavernState, settingsScope: TavernSettingsScope);
    private readonly avatarCache;
    listSessionImportWorkspaces(_request: Requests['listSessionImportWorkspaces']): Promise<Results['listSessionImportWorkspaces']>;
    exportSessionArchive(request: Requests['exportSessionArchive']): Promise<Results['exportSessionArchive']>;
    importSessionArchive(request: Requests['importSessionArchive']): Promise<Results['importSessionArchive']>;
    getEditorDraft(request: Requests['getEditorDraft']): Promise<Results['getEditorDraft']>;
    saveEditorDraft(request: Requests['saveEditorDraft']): Promise<Results['saveEditorDraft']>;
    deleteEditorDraft(request: Requests['deleteEditorDraft']): Promise<Results['deleteEditorDraft']>;
    getSettings(_request: Requests['getSettings']): Results['getSettings'];
    updateSettings(request: Requests['updateSettings']): Promise<Results['updateSettings']>;
    listCharacters(_request: Requests['listCharacters']): Promise<Results['listCharacters']>;
    listArchivedCharacters(_request: Requests['listArchivedCharacters']): Promise<Results['listArchivedCharacters']>;
    archiveCharacter(request: Requests['archiveCharacter']): Promise<Results['archiveCharacter']>;
    restoreCharacter(request: Requests['restoreCharacter']): Promise<Results['restoreCharacter']>;
    inspectCharacter(request: Requests['inspectCharacter']): Promise<Results['inspectCharacter']>;
    importCharacter(request: Requests['importCharacter']): Promise<Results['importCharacter']>;
    getCharacterDeletePlan(request: Requests['getCharacterDeletePlan']): Promise<Results['getCharacterDeletePlan']>;
    deleteCharacter(request: Requests['deleteCharacter']): Promise<Results['deleteCharacter']>;
    getCharacterDetail(request: Requests['getCharacterDetail']): Promise<Results['getCharacterDetail']>;
    saveCharacter(request: Requests['saveCharacter']): Promise<Results['saveCharacter']>;
    createCharacter(request: Requests['createCharacter']): Promise<Results['createCharacter']>;
    exportCharacter(request: Requests['exportCharacter']): Promise<Results['exportCharacter']>;
    getAvatar(request: Requests['getAvatar']): Promise<Results['getAvatar']>;
    listPresets(_request: Requests['listPresets']): Promise<Results['listPresets']>;
    importPreset(request: Requests['importPreset']): Promise<Results['importPreset']>;
    savePreset(request: Requests['savePreset']): Promise<Results['savePreset']>;
    deletePreset(request: Requests['deletePreset']): Promise<Results['deletePreset']>;
    getPreset(request: Requests['getPreset']): Promise<Results['getPreset']>;
    listLorebooks(_request: Requests['listLorebooks']): Promise<Results['listLorebooks']>;
    getLorebook(request: Requests['getLorebook']): Promise<Results['getLorebook']>;
    importLorebook(request: Requests['importLorebook']): Promise<Results['importLorebook']>;
    saveLorebook(request: Requests['saveLorebook']): Promise<Results['saveLorebook']>;
    deleteLorebook(request: Requests['deleteLorebook']): Promise<Results['deleteLorebook']>;
    setLorebookCharacters(request: Requests['setLorebookCharacters']): Promise<Results['setLorebookCharacters']>;
    getCharacterLorebook(request: Requests['getCharacterLorebook']): Promise<Results['getCharacterLorebook']>;
    saveCharacterLorebook(request: Requests['saveCharacterLorebook']): Promise<Results['saveCharacterLorebook']>;
    deleteEmbeddedLorebook(request: Requests['deleteEmbeddedLorebook']): Promise<Results['deleteEmbeddedLorebook']>;
    listPersonas(_request: Requests['listPersonas']): Promise<Results['listPersonas']>;
    savePersona(request: Requests['savePersona']): Promise<Results['savePersona']>;
    deletePersona(request: Requests['deletePersona']): Promise<Results['deletePersona']>;
    listRegexRules(_request: Requests['listRegexRules']): Promise<Results['listRegexRules']>;
    saveRegexRules(request: Requests['saveRegexRules']): Promise<Results['saveRegexRules']>;
    getSessionBinding(request: Requests['getSessionBinding']): Promise<Results['getSessionBinding']>;
    setSessionBinding(request: Requests['setSessionBinding']): Promise<Results['setSessionBinding']>;
    clearSessionBinding(request: Requests['clearSessionBinding']): Promise<Results['clearSessionBinding']>;
    ensureGreeting(request: Requests['ensureGreeting']): Promise<Results['ensureGreeting']>;
    swipeGreeting(request: Requests['swipeGreeting']): Promise<Results['swipeGreeting']>;
    getGreetingSwipe(request: Requests['getGreetingSwipe']): Promise<Results['getGreetingSwipe']>;
    /** 分支兄弟导航是只读查询：等排队中的楼层任务落定即可，不进串行队列，也不等空闲记忆维护。 */
    getFloorSiblings(request: Requests['getFloorSiblings']): Promise<Results['getFloorSiblings']>;
    /** 长历史首屏批量读取消息操作栏状态：共享一次提交等待、事件快照与兄弟索引检查。 */
    getFloorActionStates(request: Requests['getFloorActionStates']): Promise<Results['getFloorActionStates']>;
    regenerate(request: Requests['regenerate']): Promise<Results['regenerate']>;
    recoverFailedTurn(request: Requests['recoverFailedTurn']): Promise<Results['recoverFailedTurn']>;
    rollbackToFloor(request: Requests['rollbackToFloor']): Promise<Results['rollbackToFloor']>;
    getFloorUserMessage(request: Requests['getFloorUserMessage']): Promise<Results['getFloorUserMessage']>;
    editUserMessage(request: Requests['editUserMessage']): Promise<Results['editUserMessage']>;
    getFloorAssistantMessage(request: Requests['getFloorAssistantMessage']): Promise<Results['getFloorAssistantMessage']>;
    editAssistantMessage(request: Requests['editAssistantMessage']): Promise<Results['editAssistantMessage']>;
    continueFloor(request: Requests['continueFloor']): Promise<Results['continueFloor']>;
    /** impersonate 是带外一次性调用，不进会话串行队列（不改会话状态）。 */
    impersonate(request: Requests['impersonate']): Promise<Results['impersonate']>;
    renderOutputText(request: Requests['renderOutputText']): Promise<Results['renderOutputText']>;
    renderOutputTexts(request: Requests['renderOutputTexts']): Promise<Results['renderOutputTexts']>;
    getHelperEventState(request: Requests['getHelperEventState']): Promise<Results['getHelperEventState']>;
    openHelperFrame(request: Requests['openHelperFrame']): Promise<Results['openHelperFrame']>;
    closeHelperFrame(request: Requests['closeHelperFrame']): Promise<void>;
    getHelperSnapshot(request: Requests['getHelperSnapshot']): Promise<Results['getHelperSnapshot']>;
    prepareHelperMvuJob(request: Requests['prepareHelperMvuJob']): Promise<Results['prepareHelperMvuJob']>;
    enableHelperMvu(request: Requests['enableHelperMvu']): Promise<Results['enableHelperMvu']>;
    abandonHelperMvu(request: Requests['abandonHelperMvu']): Promise<Results['abandonHelperMvu']>;
    commitHelperMvuJob(request: Requests['commitHelperMvuJob']): Promise<Results['commitHelperMvuJob']>;
    getHelperScriptBundle(request: Requests['getHelperScriptBundle']): Promise<Results['getHelperScriptBundle']>;
    getCharacterHelperScripts(request: Requests['getCharacterHelperScripts']): Promise<Results['getCharacterHelperScripts']>;
    editHelperMessages(request: Requests['editHelperMessages']): Promise<Results['editHelperMessages']>;
    rebindHelperWorldbooks(request: Requests['rebindHelperWorldbooks']): Promise<Results['rebindHelperWorldbooks']>;
    getHelperWorldbookContext(request: Requests['getHelperWorldbookContext']): Promise<Results['getHelperWorldbookContext']>;
    helperWorldbookOperation(request: Requests['helperWorldbookOperation']): Promise<Results['helperWorldbookOperation']>;
    getSessionHelperScripts(request: Requests['getSessionHelperScripts']): Promise<Results['getSessionHelperScripts']>;
    commitSessionHelperScripts(request: Requests['commitSessionHelperScripts']): Promise<Results['commitSessionHelperScripts']>;
    getHelperScriptLibrary(request: Requests['getHelperScriptLibrary']): Promise<Results['getHelperScriptLibrary']>;
    saveHelperScriptLibrary(request: Requests['saveHelperScriptLibrary']): Promise<Results['saveHelperScriptLibrary']>;
    saveCharacterHelperScripts(request: Requests['saveCharacterHelperScripts']): Promise<Results['saveCharacterHelperScripts']>;
    commitHelperVariables(request: Requests['commitHelperVariables']): Promise<Results['commitHelperVariables']>;
    getChatLorebook(request: Requests['getChatLorebook']): Promise<Results['getChatLorebook']>;
    saveChatLorebook(request: Requests['saveChatLorebook']): Promise<Results['saveChatLorebook']>;
    getJournal(request: Requests['getJournal']): Promise<Results['getJournal']>;
    saveJournal(request: Requests['saveJournal']): Promise<Results['saveJournal']>;
    listStories(request: Requests['listStories']): Promise<Results['listStories']>;
    getMemories(request: Requests['getMemories']): Promise<Results['getMemories']>;
    saveMemory(request: Requests['saveMemory']): Promise<Results['saveMemory']>;
    deleteMemory(request: Requests['deleteMemory']): Promise<Results['deleteMemory']>;
    getStoryRecovery(request: Requests['getStoryRecovery']): Promise<Results['getStoryRecovery']>;
    resetStoryRecovery(request: Requests['resetStoryRecovery']): Promise<Results['resetStoryRecovery']>;
    compressMemories(request: Requests['compressMemories']): Promise<Results['compressMemories']>;
    getWorldDeltas(request: Requests['getWorldDeltas']): Promise<Results['getWorldDeltas']>;
    revokeWorldDelta(request: Requests['revokeWorldDelta']): Promise<Results['revokeWorldDelta']>;
    addWorldDelta(request: Requests['addWorldDelta']): Promise<Results['addWorldDelta']>;
    exportMergedLorebook(request: Requests['exportMergedLorebook']): Promise<Results['exportMergedLorebook']>;
    getTriggerLog(request: Requests['getTriggerLog']): Results['getTriggerLog'];
    previewPrompt(request: Requests['previewPrompt']): Promise<Results['previewPrompt']>;
    getContextUsage(request: Requests['getContextUsage']): Results['getContextUsage'];
    /** 关于页只读取本机版本；版本检查按需联网，不提供安装执行入口。 */
    private pluginAboutReader?;
    private get aboutReader();
    getPluginAbout(_request: Requests['getPluginAbout']): Promise<Results['getPluginAbout']>;
    checkPluginUpdate(_request: Requests['checkPluginUpdate']): Promise<Results['checkPluginUpdate']>;
    /** Tavern 数据目录（$DSH_HOME/dsh-tavern），设置面板展示用。 */
    getDataInfo(_request: Requests['getDataInfo']): Results['getDataInfo'];
    private floorDeps;
}
export declare function createTavernService(ctx: Context, state: TavernState, settingsScope: TavernSettingsScope): TavernService;
