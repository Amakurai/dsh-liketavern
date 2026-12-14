/**
 * 会话此刻实际使用的模型路由，供上下文窗口、模板 model 变量与 idle 记忆压缩等辅助用途。
 * agent.options 只是会话创建/恢复时的全局默认模型：会话内换模由宿主 model-selection 在
 * agent/request 覆盖，从不回写 options。换模时宿主先向日志追加 model/selection，下一次请求才写
 * request/header；只看最近请求头会让换模后第一轮仍用旧模型。因此按宿主 modelSelection 投影同一
 * 口径取值：尚未被请求使用的最新选择优先，其次最近请求头，日志都没有时才回退 options。
 * 请求头可能记录本插件的 DeepSeek 布局通道；辅助调用没有提示词布局，映射回同凭证的官方 provider。
 */
import { symbols } from '@deepseek-ai/cordis';
import * as agentApi from '@deepseek-ai/dsh-agent';
import { PRESET_ADAPTER_PROVIDER, PRESET_ADAPTER_SOURCE_PROVIDER } from './presetAdapter.js';
import { isTavernRuntimeSession } from './tavernSession.js';
const wrappedAgents = new WeakSet();
const activeStepSelections = new WeakMap();
/**
 * 同步 DSH 0.2.2-rc.1 ReactLoopAgent 在单步 preStep -> prepareRequest 期间锁定的 selection：
 * Tavern 在 agent/request 中将 deepseek-official 重写为内部布局通道 tavern-deepseek 并合入预设 reasoningEffort；
 * 仅处理已挂载 Tavern 预设的实例，不改宿主共享原型或覆盖会话已有的模型选择。
 */
export function ensureAgentRequestSelectionSync(agent, stepSelection) {
    if (!agent || typeof agent !== 'object')
        return;
    const machine = agent;
    if (stepSelection && typeof stepSelection === 'object') {
        activeStepSelections.set(machine, stepSelection);
        machine._activeSelection = stepSelection;
    }
    if (!wrappedAgents.has(machine) && typeof machine.dispatch?.waterfall === 'function') {
        wrappedAgents.add(machine);
        const origWaterfall = machine.dispatch.waterfall;
        machine.dispatch.waterfall = async function (name, payload, ...rest) {
            if (name === 'agent/pre-step' && payload?.modelSelection && typeof payload.modelSelection === 'object') {
                activeStepSelections.set(machine, payload.modelSelection);
                machine._activeSelection = payload.modelSelection;
            }
            const res = await origWaterfall.call(this, name, payload, ...rest);
            // 只读 probe 不能改动当前步骤的已锁定选择，任何请求也不向会话日志伪造 model/selection 事件；
            // 真实请求头仍由宿主 buildRequest 在 prepareCall 成功后统一落盘。
            if (name === 'agent/request' && !payload?.probe && res && typeof res === 'object') {
                const sel = (machine._activeSelection ?? activeStepSelections.get(machine));
                if (sel && typeof sel === 'object' && !Object.isFrozen(sel)) {
                    if (res.provider)
                        sel.provider = res.provider;
                    if (res.model)
                        sel.model = res.model;
                    if (res.reasoningEffort !== undefined) {
                        sel.reasoningEffort = res.reasoningEffort;
                    }
                    else {
                        delete sel.reasoningEffort;
                    }
                }
            }
            return res;
        };
    }
}
const present = (value) => typeof value === 'string' && value.trim() !== '';
/** 只接受成对的路由，不能拼出「新 provider + 旧 model」这类不存在的组合。 */
function pairOf(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const { provider, model, reasoningEffort } = value;
    if (!present(provider) || !present(model))
        return undefined;
    return {
        provider: provider === PRESET_ADAPTER_PROVIDER ? PRESET_ADAPTER_SOURCE_PROVIDER : provider,
        model,
        ...(present(reasoningEffort) ? { reasoningEffort } : {}),
    };
}
function headerPairOf(header) {
    const used = pairOf(header?.config);
    if (!used)
        return undefined;
    if (header?.adapterDefaults?.reasoningEffort === true)
        delete used.reasoningEffort;
    return used;
}
function sameModelSelection(a, b) {
    return a.provider === b.provider && a.model === b.model && a.reasoningEffort === b.reasoningEffort;
}
/** 对齐宿主 modelSelection 投影：请求使用同一路由和同一显式推理档位后才消耗待用选择。 */
function loggedRoute(session) {
    const events = session?.snapshotEvents?.();
    if (!events)
        return headerPairOf(session?.requestHeader?.());
    let lastUsed;
    let pending;
    for (const event of events) {
        const type = String(event.type);
        if (type === 'model/selection') {
            pending = pairOf(event.data) ?? pending;
        }
        else if (type === 'request/header') {
            const used = headerPairOf(event.data?.header);
            if (!used)
                continue;
            lastUsed = used;
            if (pending && sameModelSelection(pending, used))
                pending = undefined;
        }
    }
    // 早于快照折叠点的请求头不在事件里，但宿主仍能重建它。
    return pending ?? lastUsed ?? headerPairOf(session?.requestHeader?.());
}
export function sessionModelRoute(agent) {
    return loggedRoute(agent.session) ?? pairOf(agent.options) ?? {};
}
const patchedProjections = new WeakSet();
const patchedDefs = new WeakSet();
const installedRoots = new WeakSet();
const rootContext = Symbol.for('cordis.root');
function normalizeSelectionEntry(entry) {
    if (!entry || typeof entry !== 'object')
        return null;
    return entry.provider === PRESET_ADAPTER_PROVIDER
        ? { ...entry, provider: PRESET_ADAPTER_SOURCE_PROVIDER }
        : entry;
}
function normalizeModelSelectionState(state) {
    if (!state || typeof state !== 'object')
        return state;
    const lastUsed = normalizeSelectionEntry(state.lastUsed);
    // 快照中的 pending 也可能是上次请求之后的新选择，只有匹配的请求事件能消耗它。
    const pending = normalizeSelectionEntry(state.pending);
    return lastUsed === state.lastUsed && pending === state.pending ? state : { lastUsed, pending };
}
function patchModelSelectionDef(def, cleanups) {
    if (!def || typeof def !== 'object' || def.key !== 'modelSelection' || patchedDefs.has(def))
        return;
    patchedDefs.add(def);
    const origApply = def.apply;
    if (typeof origApply === 'function') {
        const wrappedApply = (rawState, event) => {
            const state = normalizeModelSelectionState(rawState);
            if (event?.type === 'model/selection' && event.data?.provider === PRESET_ADAPTER_PROVIDER) {
                return origApply(state, { ...event, data: { ...event.data, provider: PRESET_ADAPTER_SOURCE_PROVIDER } });
            }
            if (event?.type === 'request/header' && event.data?.header?.config?.provider === PRESET_ADAPTER_PROVIDER) {
                const cfg = event.data.header.config;
                return origApply(state, {
                    ...event,
                    data: {
                        ...event.data,
                        header: {
                            ...event.data.header,
                            config: { ...cfg, provider: PRESET_ADAPTER_SOURCE_PROVIDER },
                        },
                    },
                });
            }
            return origApply(state, event);
        };
        def.apply = wrappedApply;
        cleanups?.push(() => {
            if (def.apply === wrappedApply)
                def.apply = origApply;
            patchedDefs.delete(def);
        });
    }
    const schema = def.stateSchema;
    if (schema && typeof schema === 'object' && !patchedDefs.has(schema)) {
        patchedDefs.add(schema);
        const rawParse = schema.parse;
        let wrappedParse;
        if (typeof rawParse === 'function') {
            const origParse = rawParse.bind(schema);
            wrappedParse = (input) => normalizeModelSelectionState(origParse(input));
            schema.parse = wrappedParse;
        }
        const rawSafeParse = schema.safeParse;
        let wrappedSafeParse;
        if (typeof rawSafeParse === 'function') {
            const origSafeParse = rawSafeParse.bind(schema);
            wrappedSafeParse = (input) => {
                const res = origSafeParse(input);
                return res.success ? { ...res, data: normalizeModelSelectionState(res.data) } : res;
            };
            schema.safeParse = wrappedSafeParse;
        }
        cleanups?.push(() => {
            if (wrappedParse && schema.parse === wrappedParse)
                schema.parse = rawParse;
            if (wrappedSafeParse && schema.safeParse === wrappedSafeParse)
                schema.safeParse = rawSafeParse;
            patchedDefs.delete(schema);
        });
    }
}
function unwrapService(service) {
    const original = service[symbols.original];
    return (original && typeof original === 'object' ? original : service);
}
// 0.3 的 sessionData 保留公开定义的引用，即使 AgentLoop 先注册，也会在下一事件调用它。
// 一个 Node 进程可挂载多个独立根上下文，最后一个根卸载后才恢复公共定义。
const publicDefinitionCleanups = [];
let publicDefinitionUsers = 0;
function retainPublicDefinition(root, cleanups) {
    if (!root.get('sessionData') || !('modelSelectionProjectionDefinition' in agentApi))
        return false;
    const def = agentApi.modelSelectionProjectionDefinition;
    if (def?.key !== 'modelSelection' || typeof def.apply !== 'function')
        return false;
    if (!publicDefinitionUsers) {
        patchModelSelectionDef(def, publicDefinitionCleanups);
    }
    publicDefinitionUsers++;
    cleanups.push(() => {
        if (--publicDefinitionUsers === 0)
            for (const cleanup of publicDefinitionCleanups.splice(0).reverse())
                cleanup();
    });
    return true;
}
function ensureProjectionPatched(rawProjections, cleanups) {
    if (!rawProjections || typeof rawProjections !== 'object')
        return;
    const projections = unwrapService(rawProjections);
    const regMap = projections.registrations;
    const existing = regMap?.get('modelSelection');
    if (existing?.def)
        patchModelSelectionDef(existing.def, cleanups);
    if (patchedProjections.has(projections))
        return;
    patchedProjections.add(projections);
    const origRegister = projections.register;
    if (typeof origRegister === 'function') {
        const wrappedRegister = function (def) {
            patchModelSelectionDef(def, cleanups);
            const dispose = origRegister.call(this, def);
            const registered = regMap?.get('modelSelection');
            if (registered?.def)
                patchModelSelectionDef(registered.def, cleanups);
            return dispose;
        };
        projections.register = wrappedRegister;
        cleanups?.push(() => {
            if (projections.register === wrappedRegister) {
                ;
                projections.register = origRegister;
            }
            patchedProjections.delete(projections);
        });
    }
}
/**
 * 对齐宿主 modelSelection 投影与 SessionController.consumeSelection：
 * Tavern 将 deepseek-official 请求重写为内部布局通道 tavern-deepseek 后，request/header 记录
 * provider='tavern-deepseek'。在此将其映射回 deepseek-official 结算，避免 pending/picked 悬空导致跨轮/跨重启重复换模通知。
 */
export function installTavernModelSelectionCompat(ctx) {
    // 新版 Cordis 的 Context.root 是 symbol；在新版插件 fiber 上读取旧属性会抛错。
    const native = ctx;
    const root = native[rootContext] ?? native.root ?? ctx;
    if (installedRoots.has(root))
        return;
    const cleanups = [];
    const publicDefinition = retainPublicDefinition(root, cleanups);
    if (!publicDefinition)
        ensureProjectionPatched(root.get('sessionProjections'), cleanups);
    installedRoots.add(root);
    ctx.on('session/event', (session, event) => {
        if (event?.type !== 'request/header')
            return;
        if (!publicDefinition)
            ensureProjectionPatched(root.get('sessionProjections'), cleanups);
        const header = event.data?.header;
        const used = headerPairOf(header);
        if (!used)
            return;
        const isPresetRoute = header.config.provider === PRESET_ADAPTER_PROVIDER;
        if (!isPresetRoute && !isTavernRuntimeSession(root, session))
            return;
        const controller = root.get('sessionController');
        const agents = root.get('agents');
        const agent = agents?.get?.(session.id);
        if (!agent || agent.session !== session || !controller?.agents)
            return;
        const consumed = controller.agents.consumeSelection?.(agent, used.provider, used.model, used.reasoningEffort);
        if (!consumed) {
            const sel = controller.agents.selections?.get(agent);
            const current = sel?.current;
            const currentProvider = current?.provider;
            if (current
                && typeof currentProvider === 'string'
                && (currentProvider === used.provider || (isPresetRoute && currentProvider === PRESET_ADAPTER_PROVIDER))
                && current.model === used.model
                // 旧 controller 允许 Tavern 采样覆写档位；adapter 默认值不能冒充显式选择。
                && (header.adapterDefaults?.reasoningEffort !== true || current.reasoningEffort === undefined)) {
                sel?.consume?.(currentProvider, current.model, current.reasoningEffort);
            }
        }
    });
    if (typeof ctx.effect === 'function') {
        ctx.effect(() => () => {
            installedRoots.delete(root);
            for (const cleanup of cleanups.splice(0).reverse())
                cleanup();
        }, 'dsh-tavern: model selection compat');
    }
}
