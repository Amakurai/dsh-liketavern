/** 同页面剧情事件路由：固定会话/剧情分组，串行调用监听并回传 JSON 修改；第三方函数始终留在各自 iframe。 */
import { describeError } from '../core/guards.js';
import { helperJson, helperRecord } from '../core/helperRuntime.js';
import { randomUuid } from '../core/secureRandom.js';
const groups = new Map();
const EVENT_MAX_BYTES = 256 * 1024;
const MVU_EVENT_MAX_BYTES = 4 * 1024 * 1024;
/** 内置 MVU 生命周期事件允许承载完整 1 MiB 状态的前后副本与正文，普通跨卡面事件保持 256 KiB 上限。 */
const MVU_EVENTS = new Set([
    'mag_variable_updated', 'mag_variable_initialized', 'mag_variable_update_started',
    'mag_command_parsed', 'mag_command_parsed_for_zod', 'mag_command_parsed_ended_for_zod',
    'mag_variable_update_ended', 'mag_variable_update_ended_for_zod', 'mag_before_message_update',
]);
const eventMaxBytes = (event) => MVU_EVENTS.has(event) ? MVU_EVENT_MAX_BYTES : EVENT_MAX_BYTES;
function args(value, maxBytes = EVENT_MAX_BYTES) {
    const parsed = helperJson(value, maxBytes);
    if (!Array.isArray(parsed) || parsed.length > 64)
        throw new Error('事件参数必须是至多 64 项的 JSON 数组');
    return parsed;
}
class Endpoint {
    group;
    send;
    nativeMvu;
    retiredRuntimes;
    runtimeId = '';
    active = true;
    hostEventsEnabled = true;
    serial = 0;
    inflight = 0;
    pending = new Map();
    entries = new Map();
    constructor(group, send, nativeMvu, retiredRuntimes = new Set()) {
        this.group = group;
        this.send = send;
        this.nativeMvu = nativeMvu;
        this.retiredRuntimes = retiredRuntimes;
    }
    post(message) { if (this.active)
        this.send({ source: 'dsh-tavern-card', runtimeId: this.runtimeId, ...message }); }
    reset(reason) {
        if (this.entries.size) {
            for (const entry of this.entries.values())
                entry.active = false;
            this.entries.clear();
            this.group.listeners = this.group.listeners.filter(entry => entry.endpoint !== this);
        }
        for (const [deliveryId, delivery] of this.pending) {
            clearTimeout(delivery.timer);
            if (delivery.host)
                this.post({ action: 'helperEventCancel', deliveryId });
            delivery.reject(new Error(reason));
        }
        this.pending.clear();
    }
    async invoke(entry, data, emissionId, remaining, maxBytes, host, mvuSnapshot) {
        if (!this.active)
            throw new Error('事件监听卡面已关闭');
        if (this.pending.size >= 64)
            throw new Error('事件监听处理超过并发预算');
        const deliveryId = `${this.runtimeId}:${++this.serial}`;
        return new Promise((resolve, reject) => {
            const timeoutMs = Math.min(15000, remaining);
            const timer = setTimeout(() => { this.pending.delete(deliveryId); if (host)
                this.post({ action: 'helperEventCancel', deliveryId }); reject(new Error('事件监听处理超时')); }, timeoutMs);
            this.pending.set(deliveryId, { resolve, reject, timer, maxBytes, ...(host ? { host: { entry, current: host, phase: 'preparing' } } : {}) });
            try {
                this.post({ action: 'helperEventDeliver', deliveryId, listenerId: entry.id, emissionId, args: data, ...(host ? { host: true, timeoutMs } : {}), ...(mvuSnapshot ? { mvuSnapshot } : {}) });
            }
            catch (error) {
                clearTimeout(timer);
                this.pending.delete(deliveryId);
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }
    receive(value) {
        if (!this.active)
            return;
        const action = value.action;
        if (action === 'helperEventConnect') {
            if (typeof value.runtimeId !== 'string' || !value.runtimeId || value.runtimeId.length > 96)
                return;
            if (value.runtimeId === this.runtimeId || this.retiredRuntimes.has(value.runtimeId))
                return;
            if (this.retiredRuntimes.size >= 1024) {
                if (this.runtimeId)
                    this.retiredRuntimes.add(this.runtimeId);
                this.reset('卡面重建超过运行时预算');
                this.runtimeId = '';
                this.send({ source: 'dsh-tavern-card', runtimeId: value.runtimeId, action: 'helperEventResult', ok: false, args: [], error: '卡面重建超过运行时预算，请重新打开卡面' });
                return;
            }
            if (this.runtimeId)
                this.retiredRuntimes.add(this.runtimeId);
            this.reset('卡面事件运行时已重建');
            this.runtimeId = value.runtimeId;
            return;
        }
        if (!this.active || !this.runtimeId || value.runtimeId !== this.runtimeId)
            return;
        if (action === 'helperEventDisconnect') {
            this.retiredRuntimes.add(this.runtimeId);
            this.reset('卡面事件运行时已关闭');
            this.runtimeId = '';
            return;
        }
        if (action === 'helperEventPrepared') {
            if (typeof value.deliveryId !== 'string')
                return;
            const deliveryId = value.deliveryId, delivery = this.pending.get(deliveryId), host = delivery?.host;
            if (!delivery || !host || host.phase !== 'preparing')
                return;
            // 准备可以等待变量保存与远端读取；执行许可必须在等待之后由宿主再次核验。
            try {
                if (!host.current())
                    throw new Error('宿主事件来源已改变');
                const data = args(value.args, delivery.maxBytes);
                if (!host.entry.active) {
                    this.pending.delete(deliveryId);
                    clearTimeout(delivery.timer);
                    this.post({ action: 'helperEventCancel', deliveryId });
                    delivery.resolve({ ok: true, args: data, invoked: false, canceled: true });
                    return;
                }
                if (host.entry.once) {
                    host.entry.active = false;
                    host.entry.endpoint.entries.delete(host.entry.id);
                    this.group.listeners = this.group.listeners.filter(entry => entry !== host.entry);
                }
                host.phase = 'executing';
                this.post({ action: 'helperEventExecute', deliveryId });
            }
            catch (error) {
                this.pending.delete(deliveryId);
                clearTimeout(delivery.timer);
                this.post({ action: 'helperEventCancel', deliveryId });
                delivery.reject(error instanceof Error ? error : new Error(String(error)));
            }
            return;
        }
        if (action === 'helperEventReply') {
            if (typeof value.deliveryId !== 'string')
                return;
            const delivery = this.pending.get(value.deliveryId);
            if (!delivery)
                return;
            this.pending.delete(value.deliveryId);
            clearTimeout(delivery.timer);
            try {
                if (delivery.host?.phase === 'preparing' && value.ok === true && value.canceled !== true)
                    throw new Error('宿主事件尚未确认执行');
                delivery.resolve({ ...value, args: args(value.args, delivery.maxBytes) });
            }
            catch (error) {
                delivery.reject(error instanceof Error ? error : new Error(String(error)));
            }
            return;
        }
        try {
            if (action === 'helperEventSubscribe') {
                if (typeof value.listenerId !== 'string' || value.listenerId.length > 128 || typeof value.event !== 'string' || !value.event || value.event.length > 256)
                    throw new Error('事件监听信息无效');
                if (typeof value.once !== 'boolean' || !['normal', 'first', 'last'].includes(String(value.position)))
                    throw new Error('事件监听选项无效');
                const existing = this.entries.get(value.listenerId);
                if (existing && existing.event !== value.event)
                    throw new Error('事件监听身份冲突');
                if (!existing && (this.group.listeners.length >= 4096 || this.entries.size >= 1024))
                    throw new Error('剧情事件监听超过预算');
                // 重绑同步 once，但 normal 保持原有顺序和在途交付的条目身份。
                if (existing)
                    existing.once = value.once;
                if (existing && value.position === 'normal')
                    return;
                if (existing)
                    this.group.listeners = this.group.listeners.filter(entry => entry !== existing);
                const entry = existing ?? { endpoint: this, id: value.listenerId, event: value.event, once: value.once, active: true };
                entry.active = true;
                this.entries.set(entry.id, entry);
                if (value.position === 'first')
                    this.group.listeners.unshift(entry);
                else
                    this.group.listeners.push(entry);
            }
            else if (action === 'helperEventUnsubscribe') {
                if (typeof value.listenerId === 'string') {
                    const removed = this.entries.get(value.listenerId);
                    if (removed) {
                        removed.active = false;
                        this.entries.delete(value.listenerId);
                        this.group.listeners = this.group.listeners.filter(entry => entry !== removed);
                    }
                }
            }
            else if (action === 'helperEventEmit') {
                if (typeof value.requestId !== 'string' || !value.requestId || value.requestId.length > 128 || typeof value.event !== 'string' || !value.event || value.event.length > 256)
                    throw new Error('事件发送信息无效');
                if (this.inflight >= 16 || this.group.inflight >= 64)
                    throw new Error('事件发送超过并发预算');
                const maxBytes = eventMaxBytes(value.event);
                const data = args(value.args, maxBytes), runtimeId = this.runtimeId;
                this.inflight++;
                this.group.inflight++;
                void this.emit(value.requestId, value.event, data, value.excludeSelf === true, maxBytes).then(result => {
                    if (this.runtimeId === runtimeId)
                        this.post(result);
                }).catch(() => { }).finally(() => { this.inflight--; this.group.inflight--; });
            }
        }
        catch (error) {
            this.post({ action: 'helperEventResult', requestId: value.requestId, ok: false, error: describeError(error), args: [] });
        }
    }
    async emit(requestId, event, data, excludeSelf, maxBytes) {
        const runtimeId = this.runtimeId;
        const deadline = Date.now() + 45000;
        let delivered = false;
        try {
            const current = () => this.active && this.runtimeId === runtimeId && (!this.nativeMvu || this.nativeMvu.current());
            if (!current())
                throw new Error('事件发送卡面或 MVU 任务已改变');
            const mvuSnapshot = this.nativeMvu?.snapshot();
            if (this.nativeMvu && !mvuSnapshot)
                throw new Error('MVU 事件缺少固定剧情快照');
            for (const entry of [...this.group.listeners]) {
                if (!this.active || this.runtimeId !== runtimeId)
                    throw new Error('事件发送卡面已关闭');
                if (Date.now() >= deadline)
                    throw new Error('事件处理超过总时间预算');
                if (entry.event !== event || excludeSelf && entry.endpoint === this || !entry.active)
                    continue;
                if (this.nativeMvu && !this.nativeMvu.current())
                    throw new Error('MVU 任务或脚本就绪状态已改变');
                if (entry.once && !this.nativeMvu) {
                    entry.active = false;
                    entry.endpoint.entries.delete(entry.id);
                    this.group.listeners = this.group.listeners.filter(item => item !== entry);
                }
                delivered = true;
                const result = await entry.endpoint.invoke(entry, data, requestId, deadline - Date.now(), maxBytes, this.nativeMvu ? current : undefined, mvuSnapshot);
                data = args(result.args, maxBytes);
                if (result.ok !== true)
                    throw new Error(typeof result.error === 'string' ? result.error : '事件监听失败');
            }
            if (!current())
                throw new Error('事件发送卡面或 MVU 任务已改变');
            // 无监听命中时省略回传 args，避免大 MVU 状态在零监听场景做无意义的跨帧复制与 reconcile。
            return delivered ? { action: 'helperEventResult', requestId, ok: true, args: data } : { action: 'helperEventResult', requestId, ok: true };
        }
        catch (error) {
            return { action: 'helperEventResult', requestId, ok: false, error: describeError(error), args: data };
        }
    }
}
/** 预览帧不支持的事件操作：必须回明确失败，不能静默丢弃让卡面 Promise 永久 pending。 */
const PREVIEW_REJECTED_EVENT_ACTIONS = new Set(['helperEventEmit', 'helperEventSubscribe', 'helperEventUnsubscribe']);
/** 预览只建立本帧身份租约；没有剧情分组，不接收跨卡监听、发送或业务授权。 */
export function attachCardBridgeRuntime(send, retiredRuntimes) {
    const endpoint = new Endpoint({ sessionId: '', endpoints: new Set(), listeners: [], inflight: 0 }, send, undefined, retiredRuntimes);
    return {
        matchesRuntime: (id) => endpoint.active && typeof id === 'string' && id !== '' && endpoint.runtimeId === id,
        runtimeId: () => endpoint.runtimeId,
        post: (message) => endpoint.post(message),
        setHostEventsEnabled: (enabled) => { endpoint.hostEventsEnabled = enabled; },
        receive: (value) => {
            if (!helperRecord(value) || value.source !== 'dsh-tavern-card')
                return;
            if (value.action === 'helperEventConnect' || value.action === 'helperEventDisconnect') {
                endpoint.receive(value);
                return;
            }
            // 独立预览不接入剧情业务租约或共享事件；但仍要回执，否则卡面 await 事件调用会永久挂起。
            if (typeof value.action === 'string' && PREVIEW_REJECTED_EVENT_ACTIONS.has(value.action)) {
                endpoint.post({ ...(typeof value.requestId === 'string' ? { requestId: value.requestId } : {}), action: 'helperEventResult', ok: false, args: [],
                    error: '独立预览不接入剧情事件桥：事件发送与监听仅在真实会话卡面可用' });
            }
        },
        dispose: () => { if (endpoint.runtimeId)
            endpoint.retiredRuntimes.add(endpoint.runtimeId); endpoint.active = false; endpoint.reset('卡面运行时已卸载'); },
    };
}
export function attachHelperEvents(sessionId, storyId, send, nativeMvu, retiredRuntimes) {
    const key = JSON.stringify([sessionId, storyId]);
    let group = groups.get(key);
    if (!group) {
        group = { sessionId, endpoints: new Set(), listeners: [], inflight: 0 };
        groups.set(key, group);
    }
    const endpoint = new Endpoint(group, send, nativeMvu, retiredRuntimes);
    group.endpoints.add(endpoint);
    return {
        matchesRuntime: (id) => endpoint.active && typeof id === 'string' && id !== '' && endpoint.runtimeId === id,
        /** 仅可信 UI 使用：业务桥与宿主事件共用当前沙箱身份，避免回执跨 document.write 运行时。 */
        runtimeId: () => endpoint.runtimeId,
        post: (message) => endpoint.post(message),
        /** 重绘锁定旧卡时只暂停宿主生命周期事件；普通卡间事件和监听注册仍保持原运行时。 */
        setHostEventsEnabled: (enabled) => { endpoint.hostEventsEnabled = enabled; },
        receive: (value) => { if (helperRecord(value) && value.source === 'dsh-tavern-card')
            endpoint.receive(value); },
        dispose: () => { if (endpoint.runtimeId)
            endpoint.retiredRuntimes.add(endpoint.runtimeId); endpoint.active = false; endpoint.reset('事件监听卡面已卸载'); group.endpoints.delete(endpoint); if (!group.endpoints.size)
            groups.delete(key); },
    };
}
/** 仅宿主代码调用此入口；事件来自实际显示生命周期，不接受 iframe 指定会话或历史位置。 */
export async function emitHelperHostEvent(sessionId, storyId, event, data, current = () => true) {
    const key = JSON.stringify([sessionId, storyId]), group = groups.get(key);
    if (!group)
        return;
    if (group.inflight >= 64)
        throw new Error('事件发送超过并发预算');
    // 无任何活跃监听订阅该事件时跳过 payload 往返序列化、UUID 生成与监听数组复制。
    if (!group.listeners.some(entry => entry.event === event && entry.endpoint.hostEventsEnabled && entry.active)) {
        if (!current())
            throw new Error('宿主事件来源已改变');
        return;
    }
    let payload = args(data);
    const id = 'host:' + randomUuid(), deadline = Date.now() + 45000;
    group.inflight++;
    try {
        for (const entry of [...group.listeners]) {
            if (!current() || groups.get(key) !== group)
                throw new Error('宿主事件来源已改变');
            if (entry.event !== event || !entry.endpoint.hostEventsEnabled || !entry.active)
                continue;
            if (Date.now() >= deadline)
                throw new Error('事件处理超过总时间预算');
            const result = await entry.endpoint.invoke(entry, payload, id, deadline - Date.now(), EVENT_MAX_BYTES, () => current() && groups.get(key) === group);
            payload = args(result.args, EVENT_MAX_BYTES);
            if (result.ok !== true)
                throw new Error(typeof result.error === 'string' ? result.error : '宿主事件监听失败');
        }
        if (!current())
            throw new Error('宿主事件来源已改变');
    }
    finally {
        group.inflight--;
    }
}
export function reportHelperHostEventError(sessionId, storyId, error) {
    for (const endpoint of [...(groups.get(JSON.stringify([sessionId, storyId]))?.endpoints ?? [])])
        endpoint.post({ action: 'helperEventResult', ok: false, args: [], error: describeError(error).slice(0, 2000) });
}
export function hasHelperEventAudience(sessionId) {
    for (const group of groups.values())
        if (group.sessionId === sessionId && group.endpoints.size > 0)
            return true;
    return false;
}
/** 检查指定会话（及可选剧情）是否存在活跃且启用宿主事件的指定事件监听。 */
export function hasHelperEventListener(sessionId, event, storyId) {
    if (storyId !== undefined) {
        const group = groups.get(JSON.stringify([sessionId, storyId]));
        return Boolean(group && group.listeners.some(entry => entry.event === event && entry.endpoint.hostEventsEnabled && entry.active));
    }
    for (const group of groups.values()) {
        if (group.sessionId === sessionId && group.listeners.some(entry => entry.event === event && entry.endpoint.hostEventsEnabled && entry.active))
            return true;
    }
    return false;
}
