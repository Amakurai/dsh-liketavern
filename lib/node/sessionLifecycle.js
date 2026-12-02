import { completeTemplateOutput, TemplateOutputCommitError } from './templateOutput.js';
import { inspectTemplateMetadata, loadTemplateGenerationIdentity, loadTemplateState, saveTemplateState } from '../state/template.js';
import { closeTemplateGenerationState } from '../state/templateContinuation.js';
import { withWorkspaceLock } from '../state/workspaceLock.js';
import { helperMvuPending, queueHelperMvuTurn } from './helperMvu.js';
import { helperMvuInitAnchorTurn } from './helperMvuLifecycle.js';
import { hasNormalAssistantStop } from '../core/assistantStream.js';
import { assertActiveTemplateRuntime, TemplateRuntimeCompatibilityError } from './templateRuntimeGuard.js';
import { findLastEvent } from './sessionEvents.js';
function isFloorMissingError(error, floor) {
    return error instanceof Error && error.message === `WAL 楼层缺失或已回滚：${floor}`;
}
export function isTurnDeferred(state, sessionId, turn) {
    return state.deferredTurns.get(sessionId) === turn;
}
export async function onTurnStart(state, sessionId, turn, session) {
    if (session && session.id !== sessionId)
        throw new Error('模板开始事件与目标会话不一致');
    if (session)
        await recoverTemplateCommit(state, sessionId, turn, session);
    // 收口提交失败保留的句柄仍属于旧楼层；新宿主事件不能覆盖它或把旧 WAL 当作新轮写入目标。
    const floor = `${sessionId}#t${turn}`;
    const open = state.openFloors.get(sessionId);
    if (open && open.floor === floor) {
        state.currentTurns.set(sessionId, turn);
        return;
    }
    if (open && open.floor !== floor) {
        // 收口前置校验失败可能仍保留旧轮号；新宿主轮已到来，旧句柄只能重试收口、不能再写。
        state.currentTurns.delete(sessionId);
        state.currentSteps.delete(sessionId);
        throw new Error('上一楼层尚未完成，请先重试结束事件恢复提交，再开启新轮次');
    }
    state.currentTurns.set(sessionId, turn);
    state.currentSteps.set(sessionId, 1);
    state.deferredTurns.set(sessionId, turn);
    const anchorTurn = session ? helperMvuInitAnchorTurn(session) : undefined;
    if (await helperMvuPending(state, sessionId, !session || anchorTurn !== null, anchorTurn))
        return;
    state.deferredTurns.delete(sessionId);
    const binding = await state.loadStoryBinding(sessionId);
    if (!binding)
        return;
    const ws = await state.storyWorkspace(binding.cardId, binding.storyId);
    await withWorkspaceLock(ws.fs.root, async () => {
        const generation = await inspectTemplateMetadata(ws.fs, async (stored) => {
            await assertActiveTemplateRuntime(stored, sessionId);
            const g = stored.generation;
            return g ? { status: g.status, sessionId: g.sessionId, cardId: g.cardId, storyId: g.storyId, turn: g.turn, floor: g.floor } : undefined;
        });
        if (generation?.sessionId === sessionId) {
            if (generation.cardId !== binding.cardId || generation.storyId !== binding.storyId)
                throw new Error('模板轮次恢复的剧情归属不一致');
            if (generation.turn > turn)
                throw new Error('宿主轮次早于已保存的模板计划，请先回滚剧情');
            if (generation.turn === turn) {
                const original = await ws.wal.validateFloor(floor);
                if (generation.status !== 'prepared' || original.committed)
                    throw new Error('该模板楼层已经结束或缺失，不能重复开始');
                state.openFloors.set(sessionId, { cardId: binding.cardId, storyId: binding.storyId, floor });
                return;
            }
            if (generation.status === 'prepared') {
                const previous = await ws.wal.validateFloor(generation.floor);
                const events = session?.snapshotEvents();
                const ending = events?.find(event => event.type === 'turn/end' && event.data.turn === generation.turn);
                if (!previous.committed && (!ending || ending.type === 'turn/end' && ending.data.reason.kind === 'completed'
                    && events?.some(event => event.type === 'assistant/message' && event.data.turn === generation.turn && hasNormalAssistantStop(event)))) {
                    throw new Error('上一楼层回复尚未保存，请重试原结束事件或回退剧情，不能终止待提交回复');
                }
                if (previous.committed)
                    await ws.wal.reopenFloor(generation.floor);
                // 只有确实要改写整份状态时才取历史输出，不能把只读投影作为持久化正文。
                const complete = await loadTemplateState(ws.fs);
                closeTemplateGenerationState(complete, 'terminated');
                await saveTemplateState(ws.fs.withFloor(generation.floor), complete);
                await ws.wal.commitFloor(generation.floor);
            }
        }
        // 普通楼层崩溃自愈：若当前楼层未提交且本轮尚未结束、非待恢复收口楼层，校验该层完整性并复用
        const turnEnded = state.helperTurnClosures.has(floor)
            || (session?.snapshotEvents().some(event => event.type === 'turn/end' && event.data.turn === turn) ?? false);
        if (!turnEnded) {
            try {
                const existing = await ws.wal.validateFloor(floor);
                if (!existing.committed) {
                    state.openFloors.set(sessionId, { cardId: binding.cardId, storyId: binding.storyId, floor });
                    return;
                }
            }
            catch (error) {
                if (!isFloorMissingError(error, floor))
                    throw error;
            }
        }
        await ws.wal.beginFloor(floor);
        state.openFloors.set(sessionId, { cardId: binding.cardId, storyId: binding.storyId, floor });
    });
}
/** 新轮开始前用旧正常结束帧恢复提交；冻结计划与消息原文仍来自原楼层，不重新请求模型。 */
async function recoverTemplateCommit(state, sessionId, turn, session) {
    const binding = await state.loadStoryBinding(sessionId);
    if (!binding)
        return;
    const ws = await state.storyWorkspace(binding.cardId, binding.storyId);
    const generation = await loadTemplateGenerationIdentity(ws.fs);
    if (!generation || generation.sessionId !== sessionId || generation.turn >= turn)
        return;
    if (generation.cardId !== binding.cardId || generation.storyId !== binding.storyId)
        throw new Error('模板轮次恢复的剧情归属不一致');
    const floor = await ws.wal.validateFloor(generation.floor);
    if (floor.committed)
        return;
    const events = session.snapshotEvents();
    const boundary = events.findIndex(event => event.type === 'turn/end' && event.data.turn === generation.turn);
    const ending = events[boundary];
    if (ending?.type !== 'turn/end' || ending.data.reason.kind !== 'completed')
        return;
    const previous = { id: session.id, snapshotEvents: () => events.slice(0, boundary + 1) };
    await onTurnEnd(state, sessionId, previous);
}
export async function onTurnEnd(state, sessionId, session) {
    if (session && session.id !== sessionId)
        throw new Error('模板结束事件与目标会话不一致');
    try {
        const ending = findLastEvent(session?.snapshotEvents() ?? [], event => event.type === 'turn/start' || event.type === 'turn/end');
        const key = ending?.type === 'turn/end' ? sessionId + '#t' + ending.data.turn : undefined;
        if (ending?.type === 'turn/end' && state.deferredTurns.get(sessionId) === ending.data.turn) {
            state.deferredTurns.delete(sessionId);
            state.stepNoticeMarks.delete(sessionId);
            state.turnPlans.delete(sessionId);
            state.pendingTurnPlans.delete(sessionId);
            state.appliedStanding.delete(sessionId);
            state.appliedTurnContext.delete(sessionId);
            state.currentTurns.delete(sessionId);
            state.currentSteps.delete(sessionId);
            // 门控已把未进入模型的原输入放回宿主队列；下次 claim 会按新轮重新发布。
            state.pendingInputs.delete(sessionId);
            state.pendingTemplateInputs.delete(sessionId);
            if (key) {
                const openEntry = state.openFloors.get(sessionId);
                const deferredStoryId = openEntry ? openEntry.storyId : (await state.loadStoryBinding(sessionId).catch(() => null))?.storyId;
                state.helperTurnClosures.delete(key);
                state.helperTurnClosures.set(key, { seq: ending.seq, storyId: deferredStoryId, deferred: true });
                while (state.helperTurnClosures.size > 256)
                    state.helperTurnClosures.delete(state.helperTurnClosures.keys().next().value);
            }
            return;
        }
        if (!key)
            return await finishTurn(state, sessionId, session);
        // 重复投递的旧结束帧不能借当前 openFloors 收口后来的轮次，也不能覆写旧成功回执。
        const active = state.openFloors.get(sessionId);
        if (active && active.floor !== key)
            throw new Error('宿主结束帧与当前楼层不一致');
        const storyId = active ? active.storyId : (await state.loadStoryBinding(sessionId).catch(() => null))?.storyId;
        const record = (error) => {
            if (!key || ending?.type !== 'turn/end')
                return;
            state.helperTurnClosures.delete(key);
            state.helperTurnClosures.set(key, { seq: ending.seq, storyId, ...(error === undefined ? {} : { error: String(error instanceof Error ? error.message : error).slice(0, 2000) }) });
            while (state.helperTurnClosures.size > 256)
                state.helperTurnClosures.delete(state.helperTurnClosures.keys().next().value);
        };
        try {
            await finishTurn(state, sessionId, session);
            record();
        }
        catch (error) {
            record(error);
            const open = state.openFloors.get(sessionId);
            if (open)
                open.endedWithError = true;
            throw error;
        }
    }
    finally {
        if (!state.openFloors.has(sessionId) && state.pendingRuntimeClear.delete(sessionId)) {
            state.clearSessionRuntime(sessionId);
        }
    }
}
async function finishTurn(state, sessionId, session) {
    if (session && session.id !== sessionId)
        throw new Error('模板结束事件与目标会话不一致');
    const events = session?.snapshotEvents() ?? [];
    const ending = findLastEvent(events, event => event.type === 'turn/start' || event.type === 'turn/end');
    // 只有宿主结束帧可能处理持久回复；无事件清理不新增绑定 I/O。已有开层仍由最终提交锁内预检保护。
    if (ending?.type === 'turn/end') {
        // 换绑取消仍在结束原楼层；新剧情的坏模板不能阻止旧 WAL 收口，下一轮会独立校验新剧情。
        const binding = state.openFloors.get(sessionId) ?? await state.loadStoryBinding(sessionId);
        if (binding) {
            const ws = await state.storyWorkspace(binding.cardId, binding.storyId);
            await inspectTemplateMetadata(ws.fs, (metadata) => assertActiveTemplateRuntime(metadata, sessionId));
        }
    }
    let templateError, helperQueueError;
    if (session) {
        try {
            await completeTemplateOutput(state, session);
        }
        catch (error) {
            // 缓存日志也可能在首检后才被选中；兼容性失败保留缓存和原 WAL，修复安装或回滚后才能重试。
            if (error instanceof TemplateRuntimeCompatibilityError)
                throw error;
            templateError = error;
        }
        if (!templateError)
            try {
                await queueHelperMvuTurn(state, sessionId, session);
            }
            catch (error) {
                templateError = error;
                helperQueueError = error;
            }
        if (templateError)
            state.recordTriggerLog(sessionId, [...(state.turnPlans.get(sessionId)?.result.logLines ?? []), `[template:error] ${String(templateError)}`]);
    }
    // 优先原开层归属；进程重启后只接受当前剧情内同会话同结束帧的持久回执。
    let entry = state.openFloors.get(sessionId);
    if (!entry && session?.id === sessionId && ending?.type === 'turn/end') {
        const binding = await state.loadStoryBinding(sessionId);
        if (binding) {
            const ws = await state.storyWorkspace(binding.cardId, binding.storyId);
            const generation = await loadTemplateGenerationIdentity(ws.fs);
            if (generation?.sessionId === sessionId && generation.turn === ending.data.turn) {
                if (generation.cardId !== binding.cardId || generation.storyId !== binding.storyId)
                    throw new Error('模板结束恢复的剧情归属不一致');
                await ws.wal.validateFloor(generation.floor);
                entry = { cardId: generation.cardId, storyId: generation.storyId, floor: generation.floor };
            }
            else if (!generation || (generation.status !== 'prepared' && (generation.sessionId !== sessionId || generation.turn < ending.data.turn))) {
                const floor = `${sessionId}#t${ending.data.turn}`;
                try {
                    const original = await ws.wal.validateFloor(floor);
                    if (!original.committed) {
                        entry = { cardId: binding.cardId, storyId: binding.storyId, floor };
                    }
                }
                catch (error) {
                    if (!isFloorMissingError(error, floor))
                        throw error;
                }
            }
        }
    }
    const clearTurn = () => {
        state.currentTurns.delete(sessionId);
        state.currentSteps.delete(sessionId);
        state.stepNoticeMarks.delete(sessionId);
        state.turnPlans.delete(sessionId);
        state.pendingTurnPlans.delete(sessionId);
        state.pendingInputs.delete(sessionId);
        state.pendingTemplateInputs.delete(sessionId);
        state.appliedStanding.delete(sessionId);
        state.appliedTurnContext.delete(sessionId);
    };
    if (entry) {
        const ws = await state.storyWorkspace(entry.cardId, entry.storyId);
        await withWorkspaceLock(ws.fs.root, async () => {
            // 开始预检与最终提交分属两次持锁；复核最新状态，不能将间隙恢复的旧日志按通用错误路径收口。
            const generation = await inspectTemplateMetadata(ws.fs, async (metadata) => {
                await assertActiveTemplateRuntime(metadata, sessionId);
                const g = metadata.generation;
                return g ? { status: g.status, sessionId: g.sessionId, cardId: g.cardId, storyId: g.storyId, turn: g.turn, floor: g.floor } : undefined;
            });
            await ws.wal.validateFloor(entry.floor);
            if (!(templateError instanceof TemplateOutputCommitError) && !helperQueueError) {
                try {
                    if (generation?.status === 'prepared' && generation.sessionId === sessionId && generation.cardId === entry.cardId
                        && generation.storyId === entry.storyId && generation.floor === entry.floor) {
                        const completed = !templateError && ending?.type === 'turn/end' && ending.data.turn === generation.turn && ending.data.reason.kind === 'completed'
                            && events.some(event => {
                                if (event.type !== 'assistant/message' || event.data.turn !== generation.turn || event.data.interrupted || event.seq >= ending.seq)
                                    return false;
                                return hasNormalAssistantStop(event);
                            });
                        const stored = await loadTemplateState(ws.fs);
                        closeTemplateGenerationState(stored, completed ? 'completed' : 'terminated');
                        await saveTemplateState(ws.fs.withFloor(entry.floor), stored);
                    }
                }
                catch (error) {
                    templateError = new TemplateOutputCommitError(error);
                }
            }
            // 模板回复未提交：保留原楼层归属，由同一结束事件重试真正收口。
            if (templateError instanceof TemplateOutputCommitError)
                throw templateError;
            // MVU 登记失败时必须保留未提交楼层，后台可从正常 stop 原文重建任务；提交会把故障伪装成成功并放行下一轮。
            // 开层句柄照常释放：helperMvu.unregisteredFloor 正是按「未提交、未登记、不在 openFloors」识别待恢复楼层。
            if (!helperQueueError)
                await ws.wal.commitFloor(entry.floor);
            // 回复结束后的维护恢复也可能改变兼容性；最后一次预检与提交均完成后才清除本轮缓存和待发布计划。
            clearTurn();
            state.notifyMvuChanged(sessionId);
        });
    }
    else
        clearTurn();
    // 最终校验或提交失败时保留原楼层归属，供同一结束事件重试。没有模板 generation
    // 的普通楼层无法从模板恢复；提前清掉句柄会让重试虚报成功却漏掉 WAL 提交。
    state.openFloors.delete(sessionId);
    if (templateError)
        throw templateError;
}
