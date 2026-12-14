import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { FloorError, continueFloor, editAssistantMessage, editUserMessage, getFloorActionStates, getFloorAssistantMessage, getFloorSiblings, getFloorUserMessage, getGreetingSwipe, recoverFailedTurn, regenerate, rollbackToFloor, swipeGreeting } from './floors.js';
import { impersonate } from './impersonate.js';
import { getHelperWorldbookContext, helperWorldbookOperation, rebindHelperWorldbooks } from './helperWorldbook.js';
import { editHelperMessages } from './helperChatEdits.js';
import { getHelperSnapshot, commitHelperVariables, getHelperScriptBundle } from './helperRuntime.js';
import { prepareHelperMvuJob, commitHelperMvuJob } from './helperMvu.js';
import { abandonHelperMvu } from './helperMvuAbandon.js';
import { enableHelperMvu } from './helperMvuEnable.js';
import { getHelperEventState } from './helperEventState.js';
import { openHelperFrame, closeHelperFrame, helperFrameWriteGuard } from './helperFrameLease.js';
import { deleteEditorDraft, getEditorDraft, saveEditorDraft } from './editorDrafts.js';
import { createPluginAboutReader } from './pluginAbout.js';
import { snapshotSessionArchive } from './sessionArchiveSnapshot.js';
import { importSessionArchive } from './sessionArchiveImport.js';
import * as characters from './service/characters.js';
import * as library from './service/library.js';
import * as sessionBinding from './service/sessionBinding.js';
import * as story from './service/story.js';
import * as diagnostics from './service/diagnostics.js';
import { renderOutputText, renderOutputTexts } from './display/render.js';
export class TavernService extends TypertRemoteService {
    state;
    settingsScope;
    constructor(ctx, 
    /** 运行时中枢（agent 面插件经 ctx.tavern 访问）。 */
    state, settingsScope) {
        super(ctx, 'tavern');
        this.state = state;
        this.settingsScope = settingsScope;
    }
    avatarCache = new Map();
    // 会话迁移
    async listSessionImportWorkspaces(_request) {
        const registry = this.ctx.get('workspaceRegistry');
        if (!registry)
            throw new Error('宿主工作区服务不可用');
        return { items: registry.list().map(({ id, title }) => ({ id, title })) };
    }
    async exportSessionArchive(request) {
        return { archive: await snapshotSessionArchive(this.ctx, this.state, request.sessionId) };
    }
    async importSessionArchive(request) {
        let input;
        try {
            input = JSON.parse(request.archiveJson);
        }
        catch {
            throw new Error('会话迁移文件不是有效的 JSON');
        }
        return importSessionArchive(this.ctx, this.state, input, request.workspaceId);
    }
    // 未提交的编辑器草稿
    async getEditorDraft(request) {
        return { draft: await getEditorDraft(this.state.paths.root, request.owner, request.key) };
    }
    async saveEditorDraft(request) {
        await saveEditorDraft(this.state.paths.root, request.owner, request.key, request.value);
        return { saved: true };
    }
    async deleteEditorDraft(request) {
        await deleteEditorDraft(this.state.paths.root, request.owner, request.key);
        return { deleted: true };
    }
    // 设置
    getSettings(_request) {
        return { settings: this.settingsScope.get() };
    }
    async updateSettings(request) {
        if (!request.patch || typeof request.patch !== 'object' || Array.isArray(request.patch))
            throw new FloorError('invalid-settings', '设置补丁必须是对象');
        await this.settingsScope.update(request.patch);
        return { settings: this.settingsScope.get() };
    }
    // 角色卡
    listCharacters(_request) {
        return characters.listCharacters(this.state);
    }
    listArchivedCharacters(_request) {
        return characters.listArchivedCharacters(this.state);
    }
    archiveCharacter(request) {
        return characters.archiveCharacter(this.state, request);
    }
    restoreCharacter(request) {
        return characters.restoreCharacter(this.state, request);
    }
    inspectCharacter(request) {
        return characters.inspectCharacter(request);
    }
    importCharacter(request) {
        return characters.importCharacter(this.state, request);
    }
    getCharacterDeletePlan(request) {
        return characters.getCharacterDeletePlan(this.ctx, this.state, request);
    }
    deleteCharacter(request) {
        return characters.deleteCharacter(this.state, this.avatarCache, request);
    }
    getCharacterDetail(request) {
        return characters.getCharacterDetail(this.state, request);
    }
    saveCharacter(request) {
        return characters.saveCharacter(this.state, request);
    }
    createCharacter(request) {
        return characters.createCharacter(this.state, request);
    }
    exportCharacter(request) {
        return characters.exportCharacter(this.state, request);
    }
    getAvatar(request) {
        return characters.getAvatar(this.state, this.avatarCache, request);
    }
    // 共享资产
    listPresets(_request) {
        return library.listPresets(this.state);
    }
    importPreset(request) {
        return library.importPreset(this.state, request);
    }
    savePreset(request) {
        return library.savePreset(this.state, request);
    }
    deletePreset(request) {
        return library.deletePreset(this.state, request);
    }
    getPreset(request) {
        return library.getPreset(this.state, request);
    }
    listLorebooks(_request) {
        return library.listLorebooks(this.state);
    }
    getLorebook(request) {
        return library.getLorebook(this.state, request);
    }
    importLorebook(request) {
        return library.importLorebook(this.state, request);
    }
    saveLorebook(request) {
        return library.saveLorebook(this.state, request);
    }
    deleteLorebook(request) {
        return library.deleteLorebook(this.state, request);
    }
    setLorebookCharacters(request) {
        return library.setLorebookCharacters(this.state, request);
    }
    getCharacterLorebook(request) {
        return library.getCharacterLorebook(this.state, request);
    }
    saveCharacterLorebook(request) {
        return library.saveCharacterLorebook(this.state, request);
    }
    deleteEmbeddedLorebook(request) {
        return library.deleteEmbeddedLorebook(this.state, request);
    }
    listPersonas(_request) {
        return library.listPersonas(this.state);
    }
    savePersona(request) {
        return library.savePersona(this.state, this.settingsScope, request);
    }
    deletePersona(request) {
        return library.deletePersona(this.state, this.settingsScope, request);
    }
    listRegexRules(_request) {
        return library.listRegexRules(this.state);
    }
    saveRegexRules(request) {
        return library.saveRegexRules(this.state, request);
    }
    // 会话归属与开场白
    getSessionBinding(request) {
        return sessionBinding.getSessionBinding(this.ctx, this.state, request);
    }
    setSessionBinding(request) {
        return sessionBinding.setSessionBinding(this.ctx, this.state, request);
    }
    clearSessionBinding(request) {
        return sessionBinding.clearSessionBinding(this.ctx, this.state, request);
    }
    ensureGreeting(request) {
        return sessionBinding.ensureGreeting(this.ctx, this.state, request);
    }
    async swipeGreeting(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => swipeGreeting(this.floorDeps(), request.sessionId, request.index, helperFrameWriteGuard(this.state, request, request.frameLease)));
    }
    async getGreetingSwipe(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getGreetingSwipe(this.floorDeps(), request.sessionId, request.messageId);
    }
    /** 分支兄弟导航是只读查询：等排队中的楼层任务落定即可，不进串行队列，也不等空闲记忆维护。 */
    async getFloorSiblings(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getFloorSiblings(this.floorDeps(), request.sessionId, request.messageId, request.turn);
    }
    /** 长历史首屏批量读取消息操作栏状态：共享一次提交等待、事件快照与兄弟索引检查。 */
    async getFloorActionStates(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getFloorActionStates(this.floorDeps(), request.sessionId, request.messageIds);
    }
    regenerate(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => regenerate(this.floorDeps(), request.sessionId, request.messageId, request.turn));
    }
    recoverFailedTurn(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => recoverFailedTurn(this.floorDeps(), request));
    }
    rollbackToFloor(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => rollbackToFloor(this.floorDeps(), request.sessionId, request.messageId, request.turn));
    }
    async getFloorUserMessage(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getFloorUserMessage(this.floorDeps(), request.sessionId, request.messageId);
    }
    editUserMessage(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => editUserMessage(this.floorDeps(), request.sessionId, request.messageId, request.text));
    }
    async getFloorAssistantMessage(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getFloorAssistantMessage(this.floorDeps(), request.sessionId, request.messageId);
    }
    editAssistantMessage(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => editAssistantMessage(this.floorDeps(), request.sessionId, request.messageId, request.text));
    }
    continueFloor(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => continueFloor(this.floorDeps(), request.sessionId, request.messageId));
    }
    /** impersonate 是带外一次性调用，不进会话串行队列（不改会话状态）。 */
    impersonate(request) {
        return impersonate({ ctx: this.ctx, state: this.state }, request.sessionId, request.hint);
    }
    // 只读展示
    renderOutputText(request) {
        return renderOutputText(this.ctx, this.state, this.settingsScope, request);
    }
    renderOutputTexts(request) {
        return renderOutputTexts(this.ctx, this.state, this.settingsScope, request);
    }
    // 酒馆助手与卡面写入许可
    async getHelperEventState(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getHelperEventState(this.ctx, this.state, request);
    }
    openHelperFrame(request) {
        return openHelperFrame(this.ctx, this.state, request);
    }
    async closeHelperFrame(request) {
        closeHelperFrame(this.state, request);
    }
    async getHelperSnapshot(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getHelperSnapshot(this.ctx, this.state, request.sessionId, request.messageId);
    }
    // MVU 准备与提交在剧情锁内经楼层 WAL 写入，只需等楼层提交；不等空闲记忆维护的辅助请求，
    // 否则客户端 20 秒请求超时会把正常排队误报为失败，状态栏也要等维护结束才更新。
    async prepareHelperMvuJob(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return prepareHelperMvuJob(this.ctx, this.state, request);
    }
    async enableHelperMvu(request) {
        await this.state.waitForSessionTasks(request.sessionId);
        return enableHelperMvu(this.ctx, this.state, request);
    }
    async abandonHelperMvu(request) {
        await this.state.waitForSessionTasks(request.sessionId);
        return abandonHelperMvu(this.state, request);
    }
    async commitHelperMvuJob(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return commitHelperMvuJob(this.ctx, this.state, request);
    }
    async getHelperScriptBundle(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        const result = await getHelperScriptBundle(this.ctx, this.state, request.sessionId);
        return result.snapshot
            ? { ...result, worldbooks: await getHelperWorldbookContext(this.state, request.sessionId, result.storyId) }
            : result;
    }
    getCharacterHelperScripts(request) {
        return this.state.getCharacterHelperScripts(request.cardId);
    }
    editHelperMessages(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => editHelperMessages(this.ctx, this.state, request.sessionId, request.messageId, request, helperFrameWriteGuard(this.state, request, request.frameLease)));
    }
    rebindHelperWorldbooks(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => rebindHelperWorldbooks(this.ctx, this.state, request.sessionId, request.messageId, request, helperFrameWriteGuard(this.state, request, request.frameLease)));
    }
    async getHelperWorldbookContext(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getHelperWorldbookContext(this.state, request.sessionId, request.storyId);
    }
    async helperWorldbookOperation(request) {
        const guard = helperFrameWriteGuard(this.state, request, request.frameLease);
        if (request.operation === 'get') {
            await this.state.waitForSessionCommits(request.sessionId);
            return helperWorldbookOperation(this.ctx, this.state, request.sessionId, request.messageId, request, guard);
        }
        return this.state.enqueueSessionTask(request.sessionId, () => helperWorldbookOperation(this.ctx, this.state, request.sessionId, request.messageId, request, guard));
    }
    async getSessionHelperScripts(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return this.state.getSessionHelperScripts(request.sessionId, request.storyId);
    }
    commitSessionHelperScripts(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => this.state.commitSessionHelperScripts(request.sessionId, request, helperFrameWriteGuard(this.state, request, request.frameLease)));
    }
    getHelperScriptLibrary(request) {
        return this.state.getHelperScriptLibrary(request.target);
    }
    saveHelperScriptLibrary(request) {
        return this.state.saveHelperScriptLibrary(request.target, request.revision, request.trees);
    }
    saveCharacterHelperScripts(request) {
        return this.state.saveCharacterHelperScripts(request.cardId, request.revision, request.trees);
    }
    commitHelperVariables(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => commitHelperVariables(this.ctx, this.state, request, helperFrameWriteGuard(this.state, request, request.frameLease)));
    }
    // 剧情面板
    getChatLorebook(request) {
        return story.getChatLorebook(this.state, request);
    }
    saveChatLorebook(request) {
        return story.saveChatLorebook(this.state, request);
    }
    getJournal(request) {
        return story.getJournal(this.state, request);
    }
    saveJournal(request) {
        return story.saveJournal(this.state, request);
    }
    listStories(request) {
        return story.listStories(this.state, request);
    }
    getMemories(request) {
        return story.getMemories(this.state, request);
    }
    saveMemory(request) {
        return story.saveMemory(this.state, request);
    }
    deleteMemory(request) {
        return story.deleteMemory(this.state, request);
    }
    getStoryRecovery(request) {
        return story.getStoryRecovery(this.state, request);
    }
    resetStoryRecovery(request) {
        return story.resetStoryRecovery(this.state, request);
    }
    compressMemories(request) {
        return story.compressMemories(this.state, request);
    }
    getWorldDeltas(request) {
        return story.getWorldDeltas(this.state, request);
    }
    revokeWorldDelta(request) {
        return story.revokeWorldDelta(this.state, request);
    }
    addWorldDelta(request) {
        return story.addWorldDelta(this.state, request);
    }
    exportMergedLorebook(request) {
        return story.exportMergedLorebook(this.state, request);
    }
    // 调试
    getTriggerLog(request) {
        return { log: this.state.triggerLogs.get(request.sessionId) ?? null };
    }
    previewPrompt(request) {
        return diagnostics.previewPrompt(this.ctx, this.state, request);
    }
    getContextUsage(request) {
        return diagnostics.getContextUsage(this.ctx, this.state, request);
    }
    /** 关于页只读取本机版本；版本检查按需联网，不提供安装执行入口。 */
    pluginAboutReader;
    get aboutReader() {
        return this.pluginAboutReader ??= createPluginAboutReader({ hostProfile: this.ctx.get('profileContext') });
    }
    getPluginAbout(_request) {
        return this.aboutReader.getPluginAbout();
    }
    checkPluginUpdate(_request) {
        return this.aboutReader.checkPluginUpdate();
    }
    /** Tavern 数据目录（$DSH_HOME/dsh-tavern），设置面板展示用。 */
    getDataInfo(_request) {
        return { dataHome: this.state.paths.root };
    }
    floorDeps() {
        return { ctx: this.ctx, state: this.state };
    }
}
export function createTavernService(ctx, state, settingsScope) {
    return new TavernService(ctx, state, settingsScope);
}
