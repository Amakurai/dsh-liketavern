import { withWorkspaceLock } from '../state/workspaceLock.js';
import { loadTemplateGenerationIdentity } from '../state/template.js';
import { loadGreetingDisplaySafe } from '../state/greetingDisplay.js';
import { cachedHelperHistory } from './helperRuntime.js';
import { readDisplaySessionEvents } from './sessionEvents.js';
export async function getHelperEventState(ctx, state, request) {
    const initial = await state.loadStoryBinding(request.sessionId);
    if (!initial?.storyId)
        throw new Error('会话未绑定可用剧情');
    const ws = await state.storyWorkspace(initial.cardId, initial.storyId);
    return withWorkspaceLock(ws.fs.root, () => withWorkspaceLock(state.paths.sessions, async () => {
        const binding = await state.loadStoryBinding(request.sessionId, { waitForAdoption: false });
        if (!binding || binding.cardId !== initial.cardId || binding.storyId !== initial.storyId || request.storyId !== undefined && request.storyId !== binding.storyId)
            throw new Error('事件剧情绑定已经改变');
        if (!state.config.interactiveCards || binding.interactiveCards === false)
            throw new Error('当前剧情未启用交互卡');
        const [events, greetingDisplay] = await Promise.all([readDisplaySessionEvents(ctx, request.sessionId), loadGreetingDisplaySafe(ws.fs)]);
        const cached = cachedHelperHistory(state, request.sessionId, events, `${binding.cardId}\0${binding.storyId}`, { char: 'Assistant', user: 'User' }, greetingDisplay);
        const history = cached.history;
        if (request.closedSeq !== undefined) {
            const ending = events.find(event => event.seq === request.closedSeq);
            if (ending?.type !== 'turn/end')
                throw new Error('事件目标不是已结束的宿主轮次');
            const floor = request.sessionId + '#t' + ending.data.turn, receipt = state.helperTurnClosures.get(floor);
            if (!receipt || receipt.seq !== ending.seq || receipt.storyId !== binding.storyId)
                throw new Error('事件轮次尚无可用的剧情收口回执');
            if (receipt.error !== undefined)
                throw new Error('剧情收口失败：' + receipt.error);
            if (!receipt.deferred) {
                const meta = await ws.wal.validateFloor(floor);
                if (!meta.committed)
                    throw new Error('事件楼层尚未完成 WAL 提交');
            }
            const generation = await loadTemplateGenerationIdentity(ws.fs);
            if (generation?.sessionId === request.sessionId && generation.turn === ending.data.turn && generation.status === 'prepared')
                throw new Error('事件轮次模板尚未收口');
        }
        let lastBoundary;
        let lastEnd;
        for (let i = events.length - 1; i >= 0; i--) {
            const event = events[i];
            if (!lastBoundary && (event.type === 'turn/start' || event.type === 'turn/end'))
                lastBoundary = event;
            if (!lastEnd && event.type === 'turn/end')
                lastEnd = event;
            if (lastBoundary && lastEnd)
                break;
        }
        return { storyId: binding.storyId, historyRevision: cached.historyRevision,
            messages: history.map(({ seq, role }, message_id) => ({ seq, role, message_id })),
            writable: !state.openFloors.has(request.sessionId) && lastBoundary?.type !== 'turn/start', closedThrough: lastEnd?.seq ?? -1 };
    }));
}
