/** 活沙箱缓存只接受完整日志及会话身份完全相同的下一次恢复；命中即移交所有权，任何重试仍从持久日志冷恢复。 */
import { createHash } from 'node:crypto';
/** 流式写入与 JSON.stringify 逐字节等价的哈希输入，避免为大型重放日志在主线程分配数十 MiB 整串 JSON。 */
function updateJsonHash(hash, value) {
    if (value === null) {
        hash.update('null');
        return;
    }
    const kind = typeof value;
    if (kind === 'string') {
        hash.update(JSON.stringify(value));
        return;
    }
    if (kind === 'number') {
        hash.update(Number.isFinite(value) ? String(value) : 'null');
        return;
    }
    if (kind === 'boolean') {
        hash.update(value ? 'true' : 'false');
        return;
    }
    if (Array.isArray(value)) {
        hash.update('[');
        for (let i = 0; i < value.length; i++) {
            if (i > 0)
                hash.update(',');
            const item = value[i];
            if (item === undefined || typeof item === 'function' || typeof item === 'symbol')
                hash.update('null');
            else
                updateJsonHash(hash, item);
        }
        hash.update(']');
        return;
    }
    if (kind === 'object') {
        if (typeof value.toJSON === 'function') {
            const converted = value.toJSON();
            updateJsonHash(hash, converted === undefined ? null : converted);
            return;
        }
        hash.update('{');
        let first = true;
        for (const key of Object.keys(value)) {
            const child = value[key];
            if (child === undefined || typeof child === 'function' || typeof child === 'symbol')
                continue;
            if (!first)
                hash.update(',');
            first = false;
            hash.update(JSON.stringify(key));
            hash.update(':');
            updateJsonHash(hash, child);
        }
        hash.update('}');
        return;
    }
    hash.update('null');
}
export function templateReplayDigest(replay) {
    const hash = createHash('sha256');
    updateJsonHash(hash, replay);
    return hash.digest('hex');
}
export function templateWorkerCacheKey(replay, context) {
    if (!replay || !context)
        return undefined;
    const hash = createHash('sha256');
    updateJsonHash(hash, [context.sessionId ?? null, context.cardId ?? null, replay]);
    return hash.digest('hex');
}
export class TemplateWorkerCache {
    current;
    get key() { return this.current?.key; }
    take(key, replay, resourceChars) {
        const current = this.current;
        this.current = undefined;
        if (!current)
            return undefined;
        if (!key || current.key !== key) {
            try {
                current.sandbox.dispose();
            }
            catch { }
            return undefined;
        }
        try {
            current.sandbox.restartBudget(resourceChars);
            current.sandbox.verifyReplayState(replay);
            return current.sandbox;
        }
        catch (error) {
            try {
                current.sandbox.dispose();
            }
            catch { }
            throw error;
        }
    }
    keep(sandbox, replay, context) {
        this.clear();
        const key = templateWorkerCacheKey(replay, context);
        this.current = { key, sandbox };
        return key;
    }
    clear() {
        const current = this.current;
        this.current = undefined;
        try {
            current?.sandbox.dispose();
        }
        catch { }
    }
}
