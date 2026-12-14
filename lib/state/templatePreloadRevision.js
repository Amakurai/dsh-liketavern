/** 预加载资产的稳定指纹。新模板和重放校验共用同一算法，计算指纹不依赖存档解析器。 */
import { createHash } from 'node:crypto';
import { templatePreloadAssets } from '../core/templateContinuation.js';
const canonicalCache = new WeakMap();
function canonicalValue(value) {
    if (value === null || typeof value !== 'object')
        return value;
    const frozen = Object.isFrozen(value);
    if (frozen) {
        const cached = canonicalCache.get(value);
        if (cached !== undefined)
            return cached;
    }
    const result = Array.isArray(value)
        ? value.map(canonicalValue)
        : Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalValue(value[key])]));
    if (frozen)
        canonicalCache.set(value, result);
    return result;
}
export function templatePreloadRevision(context) {
    return createHash('sha256').update(JSON.stringify(canonicalValue(templatePreloadAssets(context)))).digest('hex');
}
