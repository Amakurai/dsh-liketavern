import { isTavernNotice } from './messageSources.js';
/** 自动 MVU 的宿主事务：正常 stop 登记任务，短期沙箱租约冻结读取，数据和幂等回执同文件经楼层 WAL 提交。 */
import { createHash, randomUUID } from 'node:crypto';
import { helperMvuData, parseHelperMvuState } from '../core/helperMvu.js';
import { helperJson, helperRecord } from '../core/helperRuntime.js';
import { enabledHelperLibraries } from '../core/helperScripts.js';
import { isTavernGreetingEvent } from '../core/greetingLog.js';
import { CONTINUE_INSTRUCTION_PREFIX, isContinueInstruction } from '../core/dshPrompt.js';
import { parseSessionBinding } from './bindings.js';
import { loadHelperState, saveHelperState, serializeHelperState } from '../state/helper.js';
import { loadGreetingDisplaySafe, matchesGreetingDisplay } from '../state/greetingDisplay.js';
import { withWorkspaceLock } from '../state/workspaceLock.js';
import { getHelperSnapshot, helperHistoryOf, helperHistoryRevision } from './helperRuntime.js';
import { findLastEvent, readDisplaySessionEvents } from './sessionEvents.js';
import { hasNormalAssistantStop } from '../core/assistantStream.js';
const leases = new WeakMap();
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const stateHash = (value) => hash(helperJson({ scopes: value.scopes, extras: value.extras, swipes: value.swipes ?? {}, mvu: parseHelperMvuState(value.mvu) }, 4 * 1024 * 1024));
const scope = (identity) => JSON.stringify(['message', identity]);
const enabled = (state, binding) => !!binding?.storyId && binding.helperMvu === true && state.config.interactiveCards && binding.interactiveCards !== false;
const leaseKey = (request) => JSON.stringify([request.sessionId, request.storyId]);
function leaseMap(state) { let map = leases.get(state); if (!map) {
    map = new Map();
    leases.set(state, map);
} for (const [key, value] of map)
    if (value.expires < Date.now())
        map.delete(key); return map; }
export function revokeHelperMvuLease(state, sessionId, storyId) { leases.get(state)?.delete(leaseKey({ sessionId, storyId })); }
function requestIdentity(request) {
    if (!request.sessionId || !request.storyId || !request.runtimeId || request.runtimeId.length > 96)
        throw new Error('自动 MVU 运行时身份无效');
}
/** 开场白或遗留 Turn 0 回复均可作为无 finish 帧的 MVU 初始锚点，门控与任务准备/校验共用同一口径。 */
function isMvuGreetingAnchor(event) {
    return event.type === 'assistant/message' && (isTavernGreetingEvent(event) || event.data.turn === 0);
}
function candidates(events, turn, through = Infinity) {
    return events.filter((event) => {
        if (event.type !== 'assistant/message' || event.data.turn !== turn || event.data.interrupted || event.seq >= through || event.surfaceOp !== undefined && event.surfaceOp !== 'append')
            return false;
        if (!event.data.message.content.some(block => block.type === 'text' && block.text.trim()))
            return false;
        if (isMvuGreetingAnchor(event))
            return true;
        return hasNormalAssistantStop(event);
    });
}
function makeJob(event, kind, floor) {
    const identity = String(event.data.message.id);
    return { id: hash([kind, identity]), kind, seq: event.seq, identity, text: event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'), turn: event.data.turn, floor };
}
/**
 * 宿主续写是独立消息；按真实 notice 追溯未提交前文，已提交/已排队消息只提供基线。
 * 只补全明确的长度截断或手动中断；正常结束的旧正文不追补，错误流和损坏结束帧仍拒绝。
 * 返回按原顺序排列的原始消息，命令跨 token 边界时不得擅自插入换行。
 */
function verifyContinuation(events, job, mvu, scopes) {
    let target = job;
    const prefix = [];
    let bytes = Buffer.byteLength(job.text);
    const done = () => prefix.reverse();
    if (bytes > 256 * 1024)
        throw new Error('自动 MVU 回复正文超过 256 KiB');
    for (let depth = 0;; depth++) {
        const start = events.find(event => event.type === 'turn/start' && event.data.turn === target.turn && event.seq < target.seq);
        if (!start)
            return done();
        // 一轮有多步正常回复时，前文只随首个正常 stop 应用一次。
        if (candidates(events, target.turn, target.seq).length)
            return done();
        const continued = events.some(event => event.type === 'user/message' && event.seq > start.seq && event.seq < target.seq
            && (event.surfaceOp === undefined || event.surfaceOp === 'append') && isTavernNotice(event.data.source)
            && isContinueInstruction(event.data.content.filter(block => block.type === 'text').map(block => block.text).join('\n')));
        if (!continued)
            return done();
        const previous = findLastEvent(events, (event) => event.type === 'assistant/message' && event.seq < start.seq
            && (event.surfaceOp === undefined || event.surfaceOp === 'append') && event.data.message.content.some(block => block.type === 'text' && block.text.trim()));
        if (!previous)
            throw new Error('自动 MVU 无法核对续写来源，请重新生成完整回复');
        const identity = String(previous.data.message.id);
        if (isMvuGreetingAnchor(previous) || mvu.completed.some(receipt => receipt.identity === identity)
            || mvu.pending.some(pending => pending.identity === identity) || helperRecord(scopes[scope(identity)]?.stat_data))
            return done();
        const end = events.find(event => event.type === 'turn/end' && event.data.turn === previous.data.turn && event.seq > previous.seq && event.seq < start.seq);
        // 停用期间或用户明确放弃的完整回复不能借后续续写被重新执行。
        if (end?.type === 'turn/end' && end.data.reason.kind === 'completed' && hasNormalAssistantStop(previous))
            return done();
        if (depth >= 64)
            throw new Error('自动 MVU 续写来源超过 64 层核对预算，请重新生成完整回复');
        const stream = previous.data.stream, finishes = Array.isArray(stream) ? stream.filter(record => record.type === 'chunk' && record.chunk.type === 'finish') : [];
        const last = Array.isArray(stream) ? stream.at(-1) : undefined;
        const truncated = !previous.data.interrupted && finishes.length === 1 && last?.type === 'chunk' && last.chunk.type === 'finish' && last.chunk.reason.kind === 'max-tokens';
        const stopped = previous.data.interrupted === true && end?.type === 'turn/end' && end.data.reason.kind === 'aborted'
            && finishes.length <= 1 && (!finishes.length || last?.type === 'chunk' && last.chunk.type === 'finish' && ['stop', 'max-tokens'].includes(last.chunk.reason.kind));
        if (end?.type !== 'turn/end' || !((end.data.reason.kind === 'completed' || end.data.reason.kind === 'max-tokens') && truncated || stopped))
            throw new Error('自动 MVU 续写来源没有可恢复的正常、截断或停止回复，请重新生成完整回复');
        const text = previous.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
        bytes += Buffer.byteLength(text);
        if (bytes > 256 * 1024)
            throw new Error('自动 MVU 续写合并正文超过 256 KiB，请重新生成较短回复');
        prefix.push(previous);
        target = { seq: previous.seq, turn: previous.data.turn, text };
    }
}
/** 新卡面只读取默认值；首次脚本作用域与任务同一原子 WAL 写入，避免 active turn 的 bootstrap flush 穿过写入禁令。 */
async function seedScripts(state, sessionId, storyId, saved) {
    // 调用方已持剧情与 sessions 锁：禁止反向等待绑定接管，避免与 adoptHostFork 形成 AB/BA 死锁。
    const context = await state.getSessionHelperScripts(sessionId, storyId, { waitForAdoption: false });
    for (const script of enabledHelperLibraries(context.libraries)) {
        const key = JSON.stringify(['script', script.id]);
        if (!Object.hasOwn(saved.scopes, key))
            saved.scopes[key] = helperJson(script.data);
    }
}
function ownedFloorOrder(floor, binding, sessionId) {
    const match = /^(.*)#t([0-9]+)$/.exec(floor);
    if (!match)
        return null;
    const turn = Number(match[2]);
    if (!Number.isSafeInteger(turn))
        return null;
    const lineage = binding.walLineage ?? [];
    if (match[1] === sessionId)
        return { turn, owner: lineage.length };
    const owner = lineage.findIndex(entry => entry.sessionId === match[1] && entry.throughTurn >= turn);
    return owner < 0 ? null : { turn, owner };
}
function hasNewerOwnedFloor(floors, binding, sessionId, turn) {
    return floors.some(item => {
        if (item.rolledBack)
            return false;
        const order = ownedFloorOrder(item.floor, binding, sessionId);
        return order !== null && order.turn > turn;
    });
}
function latestOwnedActiveFloor(floors, binding, sessionId) {
    let best = null;
    for (const item of floors) {
        if (item.rolledBack)
            continue;
        const order = ownedFloorOrder(item.floor, binding, sessionId);
        if (!order)
            continue;
        if (!best || order.turn > best.turn || (order.turn === best.turn && order.owner > best.owner)) {
            best = { floor: item.floor, turn: order.turn, owner: order.owner, committed: item.committed };
        }
    }
    return best ? { floor: best.floor, turn: best.turn, committed: best.committed } : null;
}
function floorOwner(binding, sessionId, job) {
    const suffix = '#t' + job.turn;
    if (!job.floor.endsWith(suffix))
        throw new Error('自动 MVU 楼层与消息轮次不一致');
    const owner = job.floor.slice(0, -suffix.length);
    if (owner !== sessionId && !(binding.walLineage ?? []).some(entry => entry.sessionId === owner && entry.throughTurn >= job.turn))
        throw new Error('自动 MVU 楼层不属于当前剧情或继承世系');
}
async function floorReady(state, binding, sessionId, job, allowBegin = false, knownFloors) {
    floorOwner(binding, sessionId, job);
    const ws = await state.storyWorkspace(binding.cardId, binding.storyId);
    const floors = knownFloors ?? await ws.wal.listFloors(), active = floors.filter(item => !item.rolledBack);
    const known = active.find(item => item.floor === job.floor) ?? floors.find(item => item.floor === job.floor);
    if (known?.rolledBack)
        throw new Error('自动 MVU 目标楼层已回滚');
    const open = state.openFloors.get(sessionId);
    if (open && (open.floor !== job.floor || open.cardId !== binding.cardId || open.storyId !== binding.storyId))
        throw new Error('自动 MVU 不能写入已经开启的新楼层');
    if (active.some(item => {
        const match = /^(.*)#t([0-9]+)$/.exec(item.floor);
        return match && Number(match[2]) > job.turn && (match[1] === sessionId || (binding.walLineage ?? []).some(entry => entry.sessionId === match[1] && entry.throughTurn >= Number(match[2])));
    }))
        throw new Error('自动 MVU 目标之后已有新的 WAL 楼层');
    if (known)
        await ws.wal.validateFloor(job.floor);
    else if (allowBegin && job.floor === sessionId + '#t' + job.turn)
        await ws.wal.beginFloor(job.floor);
    else
        throw new Error('自动 MVU 目标 WAL 楼层缺失');
    return { ws, open: !!open };
}
function receiptFloor(floor) { return { floor, turn: Number(floor.slice(floor.lastIndexOf('#t') + 2)) }; }
/** 数据回执必须有可验证 WAL；活动楼层交回 turn/end，已关闭但未提交的楼层继续阻止新轮次。 */
async function unfinalizedReceipt(state, binding, sessionId, mvu) {
    const receipt = mvu.completed.at(-1);
    if (!receipt)
        return false;
    const job = receiptFloor(receipt.floor);
    floorOwner(binding, sessionId, job);
    const ws = await state.storyWorkspace(binding.cardId, binding.storyId), floor = await ws.wal.validateFloor(job.floor);
    if (floor.rolledBack)
        throw new Error('自动 MVU 完成回执楼层已回滚');
    if (floor.committed)
        return false;
    const open = state.openFloors.get(sessionId);
    return !(open?.floor === job.floor && open.cardId === binding.cardId && open.storyId === binding.storyId);
}
/** turn/end 登记失败会留下未提交楼层；只有没有任务/回执认领的关闭楼层才属于待恢复登记。 */
async function findUnregisteredFloor(state, binding, sessionId, mvu, knownFloors) {
    const ws = await state.storyWorkspace(binding.cardId, binding.storyId), open = state.openFloors.get(sessionId);
    const linked = new Set([...mvu.pending.map(job => job.floor), ...mvu.completed.map(receipt => receipt.floor)]);
    for (const floor of knownFloors ?? await ws.wal.listFloors()) {
        if (floor.rolledBack || floor.committed || linked.has(floor.floor) || open?.floor === floor.floor && open.cardId === binding.cardId && open.storyId === binding.storyId)
            continue;
        const match = /^(.*)#t([0-9]+)$/.exec(floor.floor);
        if (!match)
            continue;
        const turn = Number(match[2]), owner = match[1];
        if (owner !== sessionId && !(binding.walLineage ?? []).some(entry => entry.sessionId === owner && entry.throughTurn >= turn))
            continue;
        await ws.wal.validateFloor(floor.floor);
        return { floor: floor.floor, turn };
    }
    return null;
}
async function unregisteredFloor(state, binding, sessionId, mvu, knownFloors) {
    return (await findUnregisteredFloor(state, binding, sessionId, mvu, knownFloors)) !== null;
}
async function resolveTurnFloor(ws, binding, sessionId, turn, knownFloors) {
    const suffix = '#t' + turn, active = (knownFloors ?? await ws.wal.listFloors()).filter(item => !item.rolledBack && item.floor.endsWith(suffix));
    const direct = active.find(item => item.floor === sessionId + suffix);
    if (direct)
        return direct.floor;
    const inherited = active.find(item => { const owner = item.floor.slice(0, -suffix.length); return (binding.walLineage ?? []).some(entry => entry.sessionId === owner && entry.throughTurn >= turn); });
    return inherited?.floor ?? sessionId + suffix;
}
async function queue(state, sessionId, session, live, recovery, options) {
    if (session.id !== sessionId)
        throw new Error('自动 MVU 结束来源与会话不一致');
    const binding = await state.loadStoryBinding(sessionId, options);
    if (!enabled(state, binding))
        return;
    const events = session.snapshotEvents(), boundary = findLastEvent(events, (event) => recovery ? event.type === 'turn/end' && event.data.turn === recovery.turn : event.type === 'turn/start' || event.type === 'turn/end');
    if (!boundary || !live && (boundary.type !== 'turn/end' || boundary.data.reason.kind !== 'completed'))
        return;
    if (live && boundary.type === 'turn/end')
        return queue(state, sessionId, session, false, recovery, options);
    const turn = boundary.data.turn, open = state.openFloors.get(sessionId);
    if (live && (!open || open.cardId !== binding.cardId || open.storyId !== binding.storyId))
        throw new Error('自动 MVU stop 缺少当前楼层');
    const items = candidates(events, turn, boundary.type === 'turn/end' ? boundary.seq : Infinity);
    if (!items.length)
        return;
    const ws = await state.storyWorkspace(binding.cardId, binding.storyId);
    await withWorkspaceLock(ws.fs.root, () => withWorkspaceLock(state.paths.sessions, async () => {
        const current = await state.loadStoryBinding(sessionId, { waitForAdoption: false });
        if (!enabled(state, current) || hash(current) !== hash(binding))
            throw new Error('自动 MVU 登记期间剧情绑定已改变');
        const saved = await loadHelperState(ws.fs), mvu = parseHelperMvuState(saved.mvu), floor = recovery?.floor ?? open?.floor ?? sessionId + '#t' + turn;
        const selected = mvu.initialized ? items : items.slice(-1);
        let added = false;
        for (const item of selected) {
            const job = makeJob(item, mvu.initialized ? 'update' : 'initialize', floor);
            if (mvu.pending.some(row => row.identity === job.identity) || mvu.completed.some(row => row.identity === job.identity))
                continue;
            if (!mvu.initialized && mvu.pending.length)
                continue;
            if (mvu.pending.length >= 64)
                throw new Error('自动 MVU 待处理任务超过 64 项');
            verifyContinuation(events, job, mvu, saved.scopes);
            await floorReady(state, current, sessionId, job);
            if (!added) {
                await seedScripts(state, sessionId, current.storyId, saved);
                added = true;
            }
            mvu.pending.push(job);
        }
        if (!added)
            return;
        const nextState = { ...saved, mvu: parseHelperMvuState(mvu) };
        serializeHelperState(nextState);
        await ws.wal.reopenFloor(floor);
        await saveHelperState(ws.fs.withFloor(floor), nextState);
    }));
}
export const queueHelperMvuTurn = (state, sessionId, session) => queue(state, sessionId, session, false);
export const queueHelperMvuStop = (state, sessionId, session) => queue(state, sessionId, session, true);
export async function helperMvuPending(state, sessionId, includeInitialization = true, initAnchorTurn) {
    const binding = await state.loadStoryBinding(sessionId);
    if (!enabled(state, binding))
        return false;
    const ws = await state.storyWorkspace(binding.cardId, binding.storyId);
    return withWorkspaceLock(ws.fs.root, async () => {
        const mvu = parseHelperMvuState((await loadHelperState(ws.fs)).mvu);
        let needsInit = includeInitialization && !mvu.initialized;
        let floors;
        if (needsInit && initAnchorTurn !== undefined) {
            if (initAnchorTurn === null)
                needsInit = false;
            else {
                floors = await ws.wal.listFloors();
                needsInit = !hasNewerOwnedFloor(floors, binding, sessionId, initAnchorTurn);
            }
        }
        return needsInit || mvu.pending.length > 0 || await unfinalizedReceipt(state, binding, sessionId, mvu) || await unregisteredFloor(state, binding, sessionId, mvu, floors);
    });
}
/** 续写前预检：原生 MVU 开启时核对来源回复能否被续写链路恢复，避免开启注定无法收口的续写轮。 */
export async function assertHelperMvuContinuable(state, sessionId, events, bindingOverride) {
    const binding = bindingOverride === undefined ? await state.loadStoryBinding(sessionId) : bindingOverride;
    if (!enabled(state, binding))
        return;
    const ws = await state.storyWorkspace(binding.cardId, binding.storyId);
    await withWorkspaceLock(ws.fs.root, async () => {
        const saved = await loadHelperState(ws.fs), mvu = parseHelperMvuState(saved.mvu);
        const lastBoundary = findLastEvent(events, event => event.type === 'turn/start' || event.type === 'turn/end');
        const nextTurn = (lastBoundary?.data.turn ?? 0) + 1;
        const lastSeq = events.at(-1)?.seq ?? 0;
        const syntheticEvents = [
            ...events,
            { seq: lastSeq + 1, type: 'turn/start', data: { turn: nextTurn } },
            {
                seq: lastSeq + 2,
                type: 'user/message',
                data: {
                    id: 'mvu-continue-preflight',
                    role: 'user',
                    content: [{ type: 'text', text: CONTINUE_INSTRUCTION_PREFIX }],
                    source: { kind: 'dsh-tavern', form: 'notice', summary: '续写指令' },
                },
            },
        ];
        verifyContinuation(syntheticEvents, { seq: lastSeq + 3, turn: nextTurn, text: '' }, mvu, saved.scopes);
    });
}
/** 脚本加载阶段允许先播种数据；任务一经登记，普通变量/消息/世界书写必须等待本批事务完成。 */
export async function assertHelperMvuWritable(state, sessionId, options) {
    const binding = await state.loadStoryBinding(sessionId, options);
    if (!enabled(state, binding))
        return;
    const ws = await state.storyWorkspace(binding.cardId, binding.storyId);
    await withWorkspaceLock(ws.fs.root, async () => { const mvu = parseHelperMvuState((await loadHelperState(ws.fs)).mvu); if (mvu.pending.length || await unfinalizedReceipt(state, binding, sessionId, mvu) || await unregisteredFloor(state, binding, sessionId, mvu))
        throw new Error('自动 MVU 正在更新当前剧情，请等待事务完成'); });
}
async function sources(state, binding) {
    const seen = new Set();
    const tasks = [];
    const requested = [];
    for (const id of binding.lorebookIds)
        requested.push({ kind: 'shared', id, role: 'global' });
    if (binding.characterLorebookId)
        requested.push({ kind: 'shared', id: binding.characterLorebookId, role: 'character' });
    else if (binding.useEmbeddedLorebook !== false)
        requested.push({ kind: 'embedded' });
    for (const id of binding.characterLorebookIds ?? [])
        requested.push({ kind: 'shared', id, role: 'character' });
    for (const item of requested) {
        if (item.kind === 'embedded') {
            tasks.push(async () => {
                const [embedded, entries] = await Promise.all([state.loadCharacterLorebookRaw(binding.cardId), state.loadCharacterLorebookEntries(binding.cardId)]);
                return embedded ? { name: embedded.name, role: 'character', entries: entries.map(({ uid, comment, content }) => ({ uid, comment, content })) } : null;
            });
            continue;
        }
        const { id, role } = item;
        const resolved = await state.resolveLorebookFileId(id);
        if (!resolved)
            throw new Error('自动 MVU 初始化世界书不存在：' + id);
        const dedupeKey = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (seen.has(dedupeKey))
            continue;
        seen.add(dedupeKey);
        tasks.push(async () => ({ name: resolved, role, entries: (await state.loadLorebookEntries(resolved, role)).map(({ uid, comment, content }) => ({ uid, comment, content })) }));
    }
    const loaded = await Promise.all(tasks.map(task => task()));
    const result = loaded.filter((item) => item !== null);
    helperJson(result, 2 * 1024 * 1024);
    return result;
}
/** 统一判定可作为 MVU 初始化/锚点的最新完成角色回复，供门控与任务准备共用，避免判定漂移。 */
export function latestCompletedMvuAssistant(events) {
    const completed = new Set(events.filter(event => event.type === 'turn/end' && event.data.reason.kind === 'completed').map(event => event.type === 'turn/end' ? event.data.turn : -1));
    return findLastEvent(events, (event) => event.type === 'assistant/message' && !event.data.interrupted && (event.surfaceOp === undefined || event.surfaceOp === 'append')
        && event.data.message.content.some(block => block.type === 'text' && block.text.trim()) && (isMvuGreetingAnchor(event) || completed.has(event.data.turn) && hasNormalAssistantStop(event)));
}
const latestCompleted = latestCompletedMvuAssistant;
async function locked(state, request, run) {
    requestIdentity(request);
    const first = await state.loadStoryBinding(request.sessionId);
    if (!first?.storyId || first.storyId !== request.storyId)
        throw new Error('自动 MVU 剧情绑定已改变');
    const ws = await state.storyWorkspace(first.cardId, first.storyId);
    return withWorkspaceLock(ws.fs.root, () => withWorkspaceLock(state.paths.sessions, async () => {
        const binding = await state.loadStoryBinding(request.sessionId, { waitForAdoption: false });
        if (!binding || binding.storyId !== request.storyId || binding.cardId !== first.cardId)
            throw new Error('自动 MVU 剧情绑定已改变');
        return run(binding);
    }));
}
async function scriptRevision(state, request) { const scripts = await state.getSessionHelperScripts(request.sessionId, request.storyId, { waitForAdoption: false }); return hash([scripts.bindingRevision, scripts.libraries.map(({ type, revision }) => [type, revision])]); }
function verifyTarget(events, job) {
    const target = events.find(event => event.seq === job.seq);
    if (target?.type !== 'assistant/message' || String(target.data.message.id) !== job.identity || target.data.turn !== job.turn || target.data.interrupted || target.surfaceOp !== undefined && target.surfaceOp !== 'append'
        || target.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n') !== job.text)
        throw new Error('自动 MVU 目标消息身份或原文已改变');
    const hasNonEmptyText = target.data.message.content.some(block => block.type === 'text' && block.text.trim());
    if (!isMvuGreetingAnchor(target) && (!hasNonEmptyText || !hasNormalAssistantStop(target)))
        throw new Error('自动 MVU 目标没有真实正常 stop');
}
/** 后台脚本在任何沙箱挂载前取得安全锚点并播种静态 data；不会领取执行租约或执行第三方代码。 */
export async function ensureHelperMvuScriptAnchor(ctx, state, sessionId, storyId) {
    return locked(state, { sessionId, storyId, runtimeId: 'script-bootstrap' }, async (binding) => {
        if (!enabled(state, binding))
            return null;
        const ws = await state.storyWorkspace(binding.cardId, storyId), saved = await loadHelperState(ws.fs), mvu = parseHelperMvuState(saved.mvu);
        const events = await readDisplaySessionEvents(ctx, sessionId);
        let cachedFloors;
        const getFloors = async () => (cachedFloors ??= await ws.wal.listFloors());
        let job = mvu.pending[0], register = false;
        if (!job) {
            let latest = latestCompleted(events);
            if (!mvu.initialized) {
                const boundary = findLastEvent(events, event => event.type === 'turn/start' || event.type === 'turn/end'), open = state.openFloors.get(sessionId);
                if (boundary?.type === 'turn/start' && open?.floor === sessionId + '#t' + boundary.data.turn && open.cardId === binding.cardId && open.storyId === storyId) {
                    const stop = candidates(events, boundary.data.turn).at(-1);
                    if (stop && (!latest || stop.seq > latest.seq))
                        latest = stop;
                }
            }
            if (!latest)
                return null;
            const open = state.openFloors.get(sessionId);
            const floors = await getFloors();
            // 尚未初始化且最新完成回复之后已有更新的 WAL 楼层（例如中断/超长/错误轮）时，不能向旧楼层补写，延后到下一次正常 stop。
            if (!mvu.initialized && hasNewerOwnedFloor(floors, binding, sessionId, latest.data.turn))
                return null;
            const targetFloor = await resolveTurnFloor(ws, binding, sessionId, latest.data.turn, floors);
            if (open && open.floor !== targetFloor)
                return null;
            job = makeJob(latest, mvu.initialized ? 'update' : 'initialize', targetFloor);
            register = !mvu.initialized;
        }
        verifyTarget(events, job);
        verifyContinuation(events, job, mvu, saved.scopes);
        const before = stateHash(saved);
        await seedScripts(state, sessionId, storyId, saved);
        if (register) {
            mvu.pending.push(job);
            saved.mvu = mvu;
        }
        if (stateHash(saved) !== before) {
            serializeHelperState(saved);
            if (!register && !mvu.pending.length) {
                const floors = await getFloors();
                const latestFloor = latestOwnedActiveFloor(floors, binding, sessionId);
                const open = state.openFloors.get(sessionId);
                const seedTarget = latestFloor && latestFloor.turn > job.turn ? { floor: latestFloor.floor, turn: latestFloor.turn } : job;
                if (latestFloor && latestFloor.floor === seedTarget.floor && !latestFloor.committed && open?.floor !== seedTarget.floor) {
                    throw new Error('最新楼层存在未收口的宿主事务，请先恢复后再写入');
                }
                const ready = await floorReady(state, binding, sessionId, seedTarget, false, floors);
                await ws.wal.reopenFloor(seedTarget.floor);
                await saveHelperState(ws.fs.withFloor(seedTarget.floor), saved);
                if (!ready.open)
                    await ws.wal.commitFloor(seedTarget.floor);
            }
            else {
                const ready = await floorReady(state, binding, sessionId, job, register, await getFloors());
                await ws.wal.reopenFloor(job.floor);
                await saveHelperState(ws.fs.withFloor(job.floor), saved);
                if (!ready.open)
                    await ws.wal.commitFloor(job.floor);
            }
        }
        else if (mvu.pending.length)
            await floorReady(state, binding, sessionId, job, false, await getFloors());
        return job.seq;
    });
}
export async function prepareHelperMvuJob(ctx, state, request) {
    return locked(state, request, async (binding) => {
        const baseWork = { storyId: request.storyId, enabled: enabled(state, binding), status: 'idle' };
        if (!baseWork.enabled) {
            leaseMap(state).delete(leaseKey(request));
            return baseWork;
        }
        const ws = await state.storyWorkspace(binding.cardId, binding.storyId);
        let saved = await loadHelperState(ws.fs), mvu = parseHelperMvuState(saved.mvu);
        let cachedFloors;
        const getFloors = async () => (cachedFloors ??= await ws.wal.listFloors());
        if (await unfinalizedReceipt(state, binding, request.sessionId, mvu)) {
            const job = receiptFloor(mvu.completed.at(-1).floor), ready = await floorReady(state, binding, request.sessionId, job, false, await getFloors());
            if (!ready.open) {
                await ready.ws.wal.commitFloor(job.floor);
                cachedFloors = undefined;
            }
        }
        const unregistered = !mvu.pending.length ? await findUnregisteredFloor(state, binding, request.sessionId, mvu, await getFloors()) : null;
        if (unregistered) {
            const session = ctx.sessions.get(request.sessionId);
            if (!session)
                throw new Error('自动 MVU 登记恢复缺少当前宿主会话');
            await queue(state, request.sessionId, session, false, unregistered, { waitForAdoption: false });
            cachedFloors = undefined;
            saved = await loadHelperState(ws.fs);
            mvu = parseHelperMvuState(saved.mvu);
            if (!mvu.pending.length)
                throw new Error('自动 MVU 登记恢复未找到正常完成回复');
        }
        baseWork.completed = mvu.completed.map(({ id, digest }) => ({ id, digest }));
        const [events, greetingDisplay] = await Promise.all([readDisplaySessionEvents(ctx, request.sessionId), loadGreetingDisplaySafe(ws.fs)]);
        const history = helperHistoryOf(events, { char: '', user: '' }, greetingDisplay);
        if (!mvu.pending.length && !mvu.initialized) {
            const latest = latestCompleted(events);
            if (!latest)
                return { ...baseWork, status: 'waiting' };
            const floors = await getFloors();
            if (hasNewerOwnedFloor(floors, binding, request.sessionId, latest.data.turn))
                return { ...baseWork, status: 'waiting' };
            const open = state.openFloors.get(request.sessionId);
            const targetFloor = await resolveTurnFloor(ws, binding, request.sessionId, latest.data.turn, floors);
            if (open && open.floor !== targetFloor)
                return { ...baseWork, status: 'waiting' };
            const job = makeJob(latest, 'initialize', targetFloor);
            verifyContinuation(events, job, mvu, saved.scopes);
            const ready = await floorReady(state, binding, request.sessionId, job, true, floors);
            cachedFloors = undefined;
            await seedScripts(state, request.sessionId, request.storyId, saved);
            mvu.pending.push(job);
            saved.mvu = mvu;
            serializeHelperState(saved);
            await ws.wal.reopenFloor(job.floor);
            await saveHelperState(ws.fs.withFloor(job.floor), saved);
            if (!ready.open)
                await ws.wal.commitFloor(job.floor);
        }
        const job = mvu.pending[0];
        if (!job)
            return { ...baseWork, awaitingTurnEnd: state.openFloors.has(request.sessionId) };
        verifyTarget(events, job);
        const continuation = verifyContinuation(events, job, mvu, saved.scopes);
        const continuationMessageIds = continuation.map(event => history.findIndex(item => item.seq === event.seq && item.identity === String(event.data.message.id)));
        if (continuationMessageIds.some(index => index < 0))
            throw new Error('自动 MVU 续写来源不在当前剧情快照中');
        await floorReady(state, binding, request.sessionId, job, false, await getFloors());
        const key = leaseKey(request), map = leaseMap(state), old = map.get(key);
        const { cardName: _cardName, ...semanticBinding } = parseSessionBinding(binding);
        const bindingDigest = hash(semanticBinding), historyDigest = helperHistoryRevision(history), beforeDigest = stateHash(saved);
        let cachedScriptsRev;
        const getScriptsRev = async () => (cachedScriptsRev ??= await scriptRevision(state, request));
        if (old && old.job.id === job.id && !old.committed) {
            // 提交会拒绝过期的冻结内容；准备阶段也必须撤销，否则续租会让失败任务永久无法重试。
            const current = old.binding === bindingDigest && old.scripts === await getScriptsRev()
                && old.history === historyDigest && old.before === beforeDigest
                && JSON.stringify(old.work.continuationMessageIds ?? []) === JSON.stringify(continuationMessageIds);
            if (current) {
                if (old.runtimeId !== request.runtimeId)
                    return { ...baseWork, status: 'waiting' };
                old.expires = Date.now() + 90000;
                return helperJson(old.work, 4 * 1024 * 1024);
            }
            map.delete(key);
        }
        const index = history.findIndex(item => item.identity === job.identity), target = saved.scopes[scope(job.identity)] ?? {};
        let base = target;
        if (job.kind === 'update') {
            base = {};
            for (let at = index - 1; at >= 0; at--) {
                const item = saved.scopes[scope(history[at].identity)];
                if (item && helperRecord(item.stat_data)) {
                    base = helperMvuData(item);
                    break;
                }
            }
            if (!helperRecord(base.stat_data))
                throw new Error('自动 MVU 更新缺少前一条有效消息状态');
        }
        const initialSources = job.kind === 'initialize' ? await sources(state, binding) : undefined;
        const greeting = events.find((event) => event.type === 'assistant/message' && isMvuGreetingAnchor(event) && (event.surfaceOp === undefined || event.surfaceOp === 'append'));
        const rawGreetingText = greeting?.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n') ?? '';
        const greetingText = greeting && greetingDisplay && matchesGreetingDisplay(greetingDisplay, String(greeting.data.message.id), rawGreetingText)
            ? greetingDisplay.displayText : rawGreetingText;
        const isGreeting = isMvuGreetingAnchor(events.find(event => event.seq === job.seq));
        const token = randomUUID(), snapshot = { ...await getHelperSnapshot(ctx, state, request.sessionId, job.seq, { waitForAdoption: false }), writable: false }, work = { ...baseWork, status: 'pending', job, token, base: helperJson(base), snapshot, applyText: job.kind === 'update' || !isGreeting && !helperRecord(target.stat_data),
            ...(continuationMessageIds.length ? { continuationMessageIds } : {}),
            ...(initialSources ? { initialSources, greeting: greetingText, swipeId: isGreeting ? snapshot.messages[index]?.swipe?.active ?? 0 : saved.swipes?.[job.identity]?.active ?? 0 } : {}) };
        if (map.size >= 128)
            throw new Error('自动 MVU 活动运行时超过预算');
        map.set(key, { runtimeId: request.runtimeId, token, expires: Date.now() + 90000, job, binding: bindingDigest, scripts: await getScriptsRev(), history: historyDigest, before: beforeDigest, work });
        return helperJson(work, 4 * 1024 * 1024);
    });
}
export async function commitHelperMvuJob(ctx, state, request) {
    const data = helperMvuData(request.data), digest = hash(data);
    return locked(state, request, async (binding) => {
        if (!enabled(state, binding))
            throw new Error('自动 MVU 已关闭');
        const key = leaseKey(request), lease = leaseMap(state).get(key);
        if (!lease || lease.runtimeId !== request.runtimeId || lease.token !== request.token || lease.job.id !== request.jobId)
            throw new Error('自动 MVU 执行租约已失效，请重新准备');
        const { cardName: _cardName, ...semanticBinding } = parseSessionBinding(binding);
        if (hash(semanticBinding) !== lease.binding || await scriptRevision(state, request) !== lease.scripts)
            throw new Error('自动 MVU 绑定或脚本库已改变');
        const events = await readDisplaySessionEvents(ctx, request.sessionId);
        verifyTarget(events, lease.job);
        const { ws, open } = await floorReady(state, binding, request.sessionId, lease.job);
        const greetingDisplay = await loadGreetingDisplaySafe(ws.fs);
        const history = helperHistoryOf(events, { char: '', user: '' }, greetingDisplay);
        if (helperHistoryRevision(history) !== lease.history)
            throw new Error('自动 MVU 执行期间聊天历史已改变');
        const saved = await loadHelperState(ws.fs), mvu = parseHelperMvuState(saved.mvu), receipt = mvu.completed.find(item => item.id === request.jobId);
        const continuation = verifyContinuation(events, lease.job, mvu, saved.scopes);
        if (JSON.stringify(continuation.map(event => history.findIndex(item => item.seq === event.seq && item.identity === String(event.data.message.id)))) !== JSON.stringify(lease.work.continuationMessageIds ?? []))
            throw new Error('自动 MVU 续写来源已改变，请重新准备');
        if (receipt) {
            if (receipt.digest !== digest || receipt.identity !== lease.job.identity)
                throw new Error('自动 MVU 重试结果与完成回执不一致');
            if (hash(saved.scopes[scope(lease.job.identity)]) !== receipt.valueDigest)
                throw new Error('自动 MVU 完成后的消息状态已被修改');
            if (!open)
                await ws.wal.commitFloor(lease.job.floor);
            lease.committed = digest;
            state.notifyMvuChanged(request.sessionId);
            return { storyId: request.storyId, enabled: true, status: mvu.pending.length ? 'waiting' : 'idle', awaitingTurnEnd: open, completed: mvu.completed.map(({ id, digest }) => ({ id, digest })) };
        }
        if (stateHash(saved) !== lease.before || mvu.pending[0]?.id !== request.jobId)
            throw new Error('自动 MVU 变量或待处理队列已被另一运行时修改');
        saved.scopes[scope(lease.job.identity)] = helperMvuData({ ...(saved.scopes[scope(lease.job.identity)] ?? {}), ...data });
        mvu.pending.shift();
        mvu.completed.push({ id: lease.job.id, identity: lease.job.identity, kind: lease.job.kind, digest, valueDigest: hash(saved.scopes[scope(lease.job.identity)]), floor: lease.job.floor });
        mvu.completed = mvu.completed.slice(-256);
        mvu.initialized = true;
        mvu.lastIdentity = lease.job.identity;
        saved.mvu = mvu;
        serializeHelperState(saved);
        await ws.wal.reopenFloor(lease.job.floor);
        await saveHelperState(ws.fs.withFloor(lease.job.floor), saved);
        if (!open)
            await ws.wal.commitFloor(lease.job.floor);
        lease.committed = digest;
        state.notifyMvuChanged(request.sessionId);
        return { storyId: request.storyId, enabled: true, status: mvu.pending.length ? 'waiting' : 'idle', awaitingTurnEnd: open, completed: mvu.completed.map(({ id, digest }) => ({ id, digest })) };
    });
}
