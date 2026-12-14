import { sessionModelRoute } from '../modelRoute.js';
import { PRESET_ADAPTER_SOURCE_PROVIDER } from '../presetAdapter.js';
import { measureStaleTurnContext } from '../turnContextDiagnostics.js';
import { FloorError } from '../floors.js';
import { runTavernPipeline } from '../pipeline.js';
import { sessionCacheUsage } from '../requestDiagnostics.js';
export async function previewPrompt(ctx, state, request) {
    const agent = ctx.agents.get(request.sessionId);
    if (!agent)
        throw new FloorError('session-not-live', `会话 ${request.sessionId} 不在线，无法预览（请先打开该会话）`);
    const llm = ctx.get('llm');
    const result = await runTavernPipeline({ state: state, sessionId: request.sessionId, agent, llm, mode: 'preview' });
    if (!result)
        throw new FloorError('no-binding', '当前会话未绑定 Tavern 角色卡');
    return {
        actualRequest: state.requestDiagnostics.get(request.sessionId) ?? null,
        cacheUsage: sessionCacheUsage(agent.session),
        standing: result.standing,
        turnContext: result.turnContext,
        system: result.system,
        messages: result.messages,
        logLines: result.logLines,
        worldInfoBudget: result.wiBudget,
        assembleBudget: result.assembled.stats,
    };
}
/**
 * 上下文占用（宿主 rc.2 起 sessionProjections.stateOf 只读 token-meter 投影）。
 * 会话不在线、宿主未挂投影或尚无数据时 usage=null，调用方按未知处理。
 */
export function getContextUsage(ctx, state, request) {
    const session = ctx.sessions.get(request.sessionId);
    if (!session)
        return { usage: null, staleTurnContext: null };
    // 旧 tavern:turn 快照只在非 DeepSeek 投影通道真正发给模型；投影通道仍报告数量，标记为已剔除。
    const agent = ctx.agents?.get(request.sessionId);
    const projected = Boolean(state.presetAdapter) && agent !== undefined
        && sessionModelRoute(agent).provider === PRESET_ADAPTER_SOURCE_PROVIDER;
    // 辅助诊断不能拖垮用量本身：读取会话历史失败时只是不报告累积。
    let staleTurnContext = null;
    try {
        staleTurnContext = { ...measureStaleTurnContext(session), projected };
    }
    catch {
        staleTurnContext = null;
    }
    const projections = ctx.get('sessionProjections');
    const pressure = projections?.stateOf?.(session, 'contextPressure');
    if (!pressure || typeof pressure.surfaceTokens !== 'number')
        return { usage: null, staleTurnContext };
    // token-meter 的状态是 { nodes, breakdown: {...} }；此前按扁平对象读取，三项恒为 null。
    const breakdown = projections?.stateOf?.(session, 'contextBreakdown')?.breakdown;
    const percent = typeof pressure.pressureTokens === 'number' && typeof pressure.contextWindow === 'number' && pressure.contextWindow > 0
        ? Math.round((pressure.pressureTokens / pressure.contextWindow) * 100)
        : null;
    return {
        usage: {
            surfaceTokens: pressure.surfaceTokens,
            pressureTokens: pressure.pressureTokens ?? null,
            contextWindow: pressure.contextWindow ?? null,
            percent,
            systemTokens: breakdown?.systemTokens ?? null,
            toolsTokens: breakdown?.toolsTokens ?? null,
            messageTokens: breakdown?.messageTokens ?? null,
        },
        staleTurnContext,
    };
}
