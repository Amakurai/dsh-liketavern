import { hasNormalAssistantStop } from '../core/assistantStream.js';
import { hasEjs } from '../core/template.js';
import { normalizeTemplateLore } from '../core/templateLore.js';
import { loadTemplateState, saveTemplateState, templateTextHash } from '../state/template.js';
import { templateGenerationContext } from '../state/templateGeneration.js';
import { closeTemplateGenerationState } from '../state/templateContinuation.js';
import { withWorkspaceLock } from '../state/workspaceLock.js';
import { isolated } from './isolated.js';
import { mergeTemplateMessageVariables, visibleTemplateMessageVariables } from '../core/templateMessageVariables.js';
import { TEMPLATE_DISPLAY_PARTS_VERSION } from '../core/templateDisplay.js';
import { assertActiveTemplateRuntime, TemplateRuntimeCompatibilityError } from './templateRuntimeGuard.js';
import { findLastEvent } from './sessionEvents.js';
/** 计算已成功但提交未确认：保留原 prepared 与 WAL，不能按模板脚本异常放弃回复。 */
export class TemplateOutputCommitError extends Error {
    constructor(cause) {
        super(`模板回复尚未保存，将保留原楼层供重试或回退：${cause instanceof Error ? cause.message : String(cause)}`, { cause });
        this.name = 'TemplateOutputCommitError';
    }
}
const DETERMINISTIC_TEMPLATE_SCRIPT_ERROR_PREFIXES = [
    'EJS 模板失败',
    'EJS 异步任务未完成',
    'EJS 异步任务失败',
    'EJS 输出无效或净增超过',
    '@@if 条件必须只读',
    '@@if 条件状态',
    '模板变量超过',
    '模板变量嵌套超过',
    '模板变量必须是',
    '模板变量含禁止',
    '模板变量状态损坏',
    '模板变量作用域损坏',
    '模板消息格式化输出超过',
    '模板展示片段',
    '模板展示标题无效',
    '消息变量导出无效',
    '单条消息变量快照超过',
    '消息变量快照',
    '临时正则返回值无效',
    '正则来源结果无效',
    '模板注入出口返回无效',
    'sticky 导出无效',
    'sticky 状态',
];
/** 隔离器的启动/计算/容量故障属于可重试的提交失败；确定性的第三方脚本、变量/输出超限或只读守卫异常仍按模板降级。 */
function isTemplateComputeFailure(error) {
    const message = error instanceof Error ? error.message : String(error);
    // TemplateSandbox 对第三方脚本/表达式错误、未完成异步任务、非超时中断的异步拒绝、确定性导出/变量超限
    // 及 @@if 只读违规均属于确定性模板异常（展示回退原文）；其余 isolated 异常与超时中断视为计算资源/桥接故障，可重试。
    if (message === '模板回复结果与宿主消息数量不一致')
        return true;
    if (message.includes('（执行期间触发计算超时中断）'))
        return true;
    return !DETERMINISTIC_TEMPLATE_SCRIPT_ERROR_PREFIXES.some(prefix => message.startsWith(prefix));
}
export async function completeTemplateOutput(state, session) {
    const events = session.snapshotEvents();
    const ending = findLastEvent(events, event => event.type === 'turn/start' || event.type === 'turn/end');
    if (ending?.type !== 'turn/end' || ending.data.reason.kind !== 'completed')
        return;
    const turn = ending.data.turn;
    const binding = await state.loadStoryBinding(session.id);
    if (!binding)
        return;
    const ws = await state.storyWorkspace(binding.cardId, binding.storyId);
    await withWorkspaceLock(ws.fs.root, async () => {
        const stored = await loadTemplateState(ws.fs);
        const generation = stored.generation;
        const open = state.openFloors.get(session.id);
        const plan = state.turnPlans.get(session.id);
        if (state.currentTurns.has(session.id) && state.currentTurns.get(session.id) !== turn)
            return;
        if (open && (open.cardId !== binding.cardId || open.storyId !== binding.storyId))
            return;
        if (plan && (plan.turn !== turn || plan.cardId !== binding.cardId || plan.storyId !== binding.storyId))
            return;
        const ownGeneration = generation?.sessionId === session.id && generation.turn === turn;
        if (ownGeneration && (generation.cardId !== binding.cardId || generation.storyId !== binding.storyId))
            throw new Error('模板回复恢复的剧情归属不一致');
        if (ownGeneration && generation.status !== 'prepared')
            return;
        const context = plan?.result.templateContext ?? (ownGeneration && generation.status === 'prepared' ? templateGenerationContext(generation) : undefined);
        const replay = plan?.result.templateReplay ?? (ownGeneration && generation.status === 'prepared' ? generation.replay : undefined);
        const floor = open?.floor ?? (ownGeneration ? generation.floor : undefined);
        // 生命周期首检和回复计算分属两次持锁；维护恢复的新根不能被旧缓存执行后覆盖。
        await assertActiveTemplateRuntime(stored, session.id, replay);
        if (!context || !floor)
            return;
        if (floor !== `${session.id}#t${turn}`)
            throw new Error('模板回复恢复楼层与宿主结束帧不一致');
        await ws.wal.validateFloor(floor);
        const history = context.history.map(message => ({ ...message }));
        const historyIdentities = context.historyIdentities?.map(identity => ({ ...identity }));
        const candidates = [];
        for (const event of events) {
            if (event.type !== 'assistant/message' || event.data.turn !== turn || event.data.interrupted || event.seq >= ending.seq)
                continue;
            const text = event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
            if (!text.trim())
                continue;
            const metadata = { index: history.length, role: 'assistant', name: context.char, swipeId: 0, hostMessageId: event.seq };
            history.push({ role: 'assistant', content: text, name: context.char });
            historyIdentities?.push({ messageId: event.data.message.id, hostMessageId: event.seq, swipeId: 0 });
            candidates.push({ id: String(event.seq), text, metadata, step: event.data.step, seq: event.seq, normalStop: hasNormalAssistantStop(event) });
        }
        const normalizedEntries = context.entries.map(normalizeTemplateLore);
        const before = normalizedEntries.filter(entry => entry.enabled && !entry.templateOnlyPreload && /^\[RENDER:BEFORE\]/i.test(entry.comment));
        const after = normalizedEntries.filter(entry => entry.enabled && !entry.templateOnlyPreload && /^\[RENDER:AFTER\]/i.test(entry.comment));
        const hasPersistedTemplateState = Boolean(context.helperMvu !== undefined
            || Object.keys(stored.variables.global).length
            || Object.keys(stored.variables.local).length
            || Object.keys(stored.variables.message).length
            || Object.keys(stored.messageVariables?.snapshots ?? {}).length
            || stored.continuation !== undefined
            || replay !== undefined);
        const pending = [];
        for (const candidate of candidates) {
            if (!candidate.normalStop)
                continue;
            if (!hasPersistedTemplateState && !hasEjs(candidate.text) && !before.length && !after.length && !context.regexRules?.length && !context.hasMessageRegex)
                continue;
            if (stored.outputs[candidate.id]?.hash === templateTextHash(candidate.text))
                continue;
            if (stored.outputs[candidate.id])
                throw new Error('已处理的模板回复发生改写，请回滚该楼层后继续');
            pending.push(candidate);
        }
        if (!pending.length)
            return;
        let result;
        try {
            result = await isolated('template', { texts: pending.map(candidate => candidate.text), decorateOutput: true, replay, templateContinuation: stored.continuation,
                context: { ...context, history, historyIdentities, messageVariables: historyIdentities ? visibleTemplateMessageVariables(stored.messageVariables, historyIdentities) : undefined,
                    renderMessages: pending.map(candidate => candidate.metadata), variables: stored.variables, phase: 'render' } });
            if (result.texts.length !== pending.length || result.parts.length !== pending.length)
                throw new Error('模板回复结果与宿主消息数量不一致');
        }
        catch (error) {
            // 隔离器启动/计算/输出容量故障与结果数量不一致属于“回复尚未收口”，保留 prepared 记录和 WAL
            // 供同一结束帧重试；运行时兼容性错误与普通 EJS 脚本异常保持原有语义，不降级成无限重试。
            if (error instanceof TemplateRuntimeCompatibilityError)
                throw error;
            if (isTemplateComputeFailure(error))
                throw new TemplateOutputCommitError(error);
            // 无模板组装走快路径时不会预写 prepared；若回复自身触发确定性模板失败，补记 terminated 回执，
            // 既保持变量/输出零污染，又防止重启后对同一失败回复重复执行。
            if (!ownGeneration && binding.storyId) {
                try {
                    const latest = await state.loadStoryBinding(session.id);
                    if (latest?.cardId === binding.cardId && latest.storyId === binding.storyId) {
                        stored.generation = { version: 1, status: 'terminated', sessionId: session.id, cardId: binding.cardId, storyId: binding.storyId, turn, floor };
                        await saveTemplateState(ws.fs.withFloor(floor), stored);
                    }
                }
                catch (commitError) {
                    throw new TemplateOutputCommitError(commitError);
                }
            }
            throw error;
        }
        try {
            stored.variables = result.variables;
            if (result.templateContinuation)
                stored.continuation = result.templateContinuation;
            if (historyIdentities)
                stored.messageVariables = mergeTemplateMessageVariables(stored.messageVariables, result.messageVariables, historyIdentities);
            pending.forEach((candidate, index) => {
                const bodySlice = result.bodySlices?.[index];
                stored.outputs[candidate.id] = {
                    hash: templateTextHash(candidate.text),
                    text: result.texts[index],
                    parts: result.parts[index],
                    partsVersion: TEMPLATE_DISPLAY_PARTS_VERSION,
                    ...(bodySlice ? { bodySlice } : {}),
                };
            });
            if (ownGeneration)
                closeTemplateGenerationState(stored, 'completed');
            const latest = await state.loadStoryBinding(session.id);
            if (latest?.cardId !== binding.cardId || latest.storyId !== binding.storyId)
                throw new Error('模板回复提交前剧情绑定已变化');
            await saveTemplateState(ws.fs.withFloor(floor), stored);
        }
        catch (error) {
            throw new TemplateOutputCommitError(error);
        }
    });
}
