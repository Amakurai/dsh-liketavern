const knownDeeplyFrozen = new WeakSet();
function isDeeplyFrozen(value, active = new Set()) {
    if (value === null || typeof value !== 'object')
        return true;
    if (knownDeeplyFrozen.has(value))
        return true;
    if (!Object.isFrozen(value) || active.has(value))
        return false;
    active.add(value);
    try {
        if (Array.isArray(value)) {
            for (let i = 0; i < value.length; i++) {
                if (!isDeeplyFrozen(value[i], active))
                    return false;
            }
        }
        else {
            for (const child of Object.values(value)) {
                if (!isDeeplyFrozen(child, active))
                    return false;
            }
        }
        knownDeeplyFrozen.add(value);
        return true;
    }
    finally {
        active.delete(value);
    }
}
export class TemplateReplayArrayPrefixes {
    prefixes = new Map();
    frozenFingerprints = new WeakMap();
    fingerprint;
    /** 指纹必须反映实际 JSON 字节，包括对象键顺序；只对已确认深度冻结的入参缓存指纹。 */
    constructor(fingerprint) {
        this.fingerprint = fingerprint;
    }
    elementFingerprint(value) {
        if (value !== null && typeof value === 'object' && isDeeplyFrozen(value)) {
            const hit = this.frozenFingerprints.get(value);
            if (hit !== undefined)
                return hit;
            const computed = this.fingerprint(value);
            this.frozenFingerprints.set(value, computed);
            return computed;
        }
        return this.fingerprint(value);
    }
    /** 检查点已包含旧入参，后续日志重新建立仅覆盖尾部的共享索引。 */
    clear() { this.prefixes.clear(); }
    has(key) { return this.prefixes.has(key); }
    /** 首次登记时的前缀基线长度；未登记时返回 Infinity。 */
    baseLength(key) { return this.prefixes.get(key)?.baseLength ?? Number.POSITIVE_INFINITY; }
    remember(key, index, values, frozenSource) {
        const fingerprints = values.map(value => this.elementFingerprint(value));
        const lastFrozenArray = frozenSource && isDeeplyFrozen(frozenSource) ? frozenSource : undefined;
        this.prefixes.set(key, { index, baseLength: values.length, fingerprints, lastFrozenArray });
    }
    match(key, values) {
        const current = this.prefixes.get(key);
        if (!current)
            return undefined;
        if (current.lastFrozenArray !== undefined && current.lastFrozenArray === values) {
            return { index: current.index, length: values.length, suffix: [] };
        }
        const fingerprints = [];
        for (let index = 0; index < values.length; index++) {
            const fingerprint = this.elementFingerprint(values[index]);
            if (index < current.fingerprints.length && current.fingerprints[index] !== fingerprint)
                return undefined;
            fingerprints.push(fingerprint);
        }
        const suffix = values.slice(current.fingerprints.length);
        // 先完成全部指纹计算再更新；短前缀保留最长序列，异常或分叉不改变后续匹配结果。
        if (fingerprints.length > current.fingerprints.length) {
            current.fingerprints = fingerprints;
            current.lastFrozenArray = isDeeplyFrozen(values) ? values : undefined;
        }
        else if (fingerprints.length === current.fingerprints.length && isDeeplyFrozen(values)) {
            current.lastFrozenArray = values;
        }
        return { index: current.index, length: values.length, suffix };
    }
}
