/** 第三方正则/WI/提示词在有内存和时间上限的 worker 内执行；最多保留两个空闲 worker，活沙箱仅供精确日志的单次续接。 */
import { Worker } from 'node:worker_threads';
import { measureTemplateJson, templateExecutionBudget } from '../core/templateBudget.js';
import { measureTemplateReplayWork } from '../core/templateReplay.js';
import { templateWorkerCacheKey } from './templateWorkerCache.js';
let active = 0, requestSerial = 0, workersStarted = 0, cacheHits = 0;
const waiting = [];
// 冷启动 worker 并装载 QuickJS 约需半秒，空闲实例常驻约 30–60 MiB；扮演两轮之间常隔数分钟，空闲期按此取舍。
const IDLE_MS = 10 * 60_000;
const CACHED_IDLE_MS = 15 * 60_000;
// 等待项只是唤醒回调，输入仍由调用方持有；长历史首屏会为每个气泡各发一次只读展示，上限须容下整屏突发。
const MAX_WAITING = 256;
const pool = new Set();
/** 只报告缓存数量，不暴露剧情内容；也供隔离与故障回归确认是否走过冷恢复。 */
export function isolatedWorkerStats() {
    return { workersStarted, cacheHits, idle: [...pool].filter(slot => !slot.busy).length, active };
}
async function retire(slot) {
    if (slot.retired)
        return;
    slot.retired = true;
    clearTimeout(slot.idleTimer);
    pool.delete(slot);
    await slot.worker.terminate();
}
/** 可显式释放空闲计算资源；正在运行的任务仍由各自期限管理。 */
export async function disposeIdleComputeWorkers() {
    await Promise.all([...pool].filter(slot => !slot.busy).map(retire));
}
function startWorker(memoryMb) {
    const sourceMode = import.meta.url.endsWith('.ts');
    const entry = new URL(sourceMode ? './computeWorker.ts' : './computeWorker.js', import.meta.url).href;
    // 源码测试仅映射本源码树相对导入；交付 worker 只加载 lib。
    const bootstrap = sourceMode ? `
    const { registerHooks } = process.getBuiltinModule('node:module');
    const { workerData } = process.getBuiltinModule('node:worker_threads');
    registerHooks({ resolve(specifier, context, next) {
      if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith(workerData.sourceRoot)) {
        return next(specifier.slice(0, -3) + '.ts', context);
      }
      return next(specifier, context);
    }});
    import(workerData.entry);
  ` : `import(process.getBuiltinModule('node:worker_threads').workerData.entry);`;
    const execArgv = process.execArgv.filter((arg, index, list) => !arg.startsWith('--input-type') && list[index - 1] !== '--input-type');
    const worker = new Worker(bootstrap, { eval: true, execArgv, workerData: { entry, sourceRoot: new URL('../', import.meta.url).href },
        resourceLimits: { maxOldGenerationSizeMb: memoryMb, stackSizeMb: 4 } });
    const slot = { worker, memoryMb, busy: true, retired: false, lastUsed: performance.now() };
    // 空闲期间意外退出也要失效；任务期间的监听器负责向调用者返回错误。
    const invalid = () => { slot.retired = true; clearTimeout(slot.idleTimer); pool.delete(slot); };
    worker.on('error', invalid);
    worker.on('exit', invalid);
    pool.add(slot);
    workersStarted++;
    return slot;
}
async function acquireWorker(memoryMb, key) {
    const idle = [...pool].filter(slot => !slot.busy && !slot.retired).sort((a, b) => a.lastUsed - b.lastUsed);
    let slot = idle.find(item => item.memoryMb >= memoryMb && key !== undefined && item.cacheKey === key)
        ?? idle.find(item => item.memoryMb >= memoryMb && !item.cacheKey)
        ?? idle.find(item => item.memoryMb >= memoryMb);
    if (!slot) {
        const victim = idle.find(item => !item.cacheKey) ?? idle[0];
        if (victim)
            await retire(victim);
        // V8 配额采用固定档位，避免历史每增长几个字节就丢掉缓存；单任务 QuickJS/输入/时间预算保持原值。
        slot = startWorker([128, 256, 512, 1024, 1536].find(value => value >= memoryMb) ?? memoryMb);
    }
    clearTimeout(slot.idleTimer);
    slot.busy = true;
    slot.worker.ref();
    return slot;
}
function releaseWorker(slot) {
    if (slot.retired)
        return;
    slot.busy = false;
    slot.lastUsed = performance.now();
    // 长思考回复与阅读常超过数分钟；可续接 VM 的 worker 多留一些时间，仍受两个实例的总数限制。
    slot.idleTimer = setTimeout(() => { void retire(slot); }, slot.cacheKey ? CACHED_IDLE_MS : IDLE_MS);
    slot.idleTimer.unref();
    slot.worker.unref();
}
function compute(slot, kind, input, budget, incomingKey) {
    const id = ++requestSerial;
    return new Promise((resolve, reject) => {
        const worker = slot.worker;
        let settled = false;
        const remaining = { loading: 10_000, computing: budget.computingMs };
        let phase = 'loading', phaseStarted = performance.now();
        let timer;
        const finish = (error, value) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            worker.off('message', onMessage);
            worker.off('error', onError);
            worker.off('exit', onExit);
            if (error)
                void retire(slot).then(() => reject(error), reject);
            else
                resolve(value);
        };
        const expired = () => finish(new Error(phase === 'loading' ? '提示词 worker 启动或装载超时' : '第三方正则或提示词计算超时，已终止 worker'));
        const onError = (error) => finish(error);
        const onExit = (code) => finish(new Error(`提示词 worker 提前退出：${code}`));
        const onMessage = (message) => {
            if (settled || message.id !== id)
                return;
            if (message.loading || message.computing) {
                const next = message.computing ? 'computing' : 'loading';
                if (next === phase)
                    return;
                const now = performance.now();
                remaining[phase] -= now - phaseStarted;
                clearTimeout(timer);
                if (remaining[phase] <= 0) {
                    expired();
                    return;
                }
                phase = next;
                phaseStarted = now;
                timer = setTimeout(expired, remaining[phase]);
            }
            else if (message.error !== undefined && message.error !== null)
                finish(new Error(String(message.error) || '提示词 worker 返回失败但未提供原因'));
            else if (message.value === undefined)
                finish(new Error('提示词 worker 返回了空结果，拒绝按成功收口'));
            else {
                slot.cacheKey = message.cacheKey;
                if (message.cacheHit)
                    cacheHits++;
                finish(undefined, message.value);
            }
        };
        timer = setTimeout(expired, remaining.loading);
        worker.on('message', onMessage);
        worker.on('error', onError);
        worker.on('exit', onExit);
        try {
            worker.postMessage({ id, kind, input, budget, incomingKey });
        }
        catch (error) {
            finish(error instanceof Error ? error : new Error(String(error)));
        }
    });
}
export async function isolated(kind, input, timeoutMs) {
    const inputReplay = 'replay' in input ? input.replay : undefined;
    const continuationReplay = 'templateContinuation' in input ? input.templateContinuation?.replay : undefined;
    const subtrees = (inputReplay || continuationReplay) ? new Map() : undefined;
    if (inputReplay)
        subtrees.set(inputReplay, 0);
    if (continuationReplay)
        subtrees.set(continuationReplay, 0);
    const inputChars = measureTemplateJson(input, undefined, subtrees);
    const replayWork = inputReplay ? measureTemplateReplayWork(inputReplay, subtrees.get(inputReplay)) : 0;
    const continuationWork = continuationReplay ? measureTemplateReplayWork(continuationReplay, subtrees.get(continuationReplay)) : 0;
    const budget = templateExecutionBudget(Math.max(inputChars, replayWork, continuationWork), timeoutMs, kind === 'render' || kind === 'display' || kind === 'renderBatch' ? 'display' : 'template');
    const replay = inputReplay ?? continuationReplay;
    const context = 'context' in input ? input.context : 'templates' in input ? input.templates : undefined;
    if (active >= 2) {
        if (waiting.length >= MAX_WAITING)
            throw new Error('提示词计算队列已满，请稍后重试');
        await new Promise((resolve) => waiting.push(resolve));
    }
    else
        active++;
    let slot;
    try {
        let hasCachedIdleWorker = false;
        for (const item of pool) {
            if (!item.busy && !item.retired && item.cacheKey !== undefined) {
                hasCachedIdleWorker = true;
                break;
            }
        }
        const key = hasCachedIdleWorker ? templateWorkerCacheKey(replay, context) : undefined;
        slot = await acquireWorker(budget.workerMemoryMb, key);
        return await compute(slot, kind, input, budget, key);
    }
    finally {
        if (slot)
            releaseWorker(slot);
        const next = waiting.shift();
        if (next)
            next();
        else
            active--;
    }
}
