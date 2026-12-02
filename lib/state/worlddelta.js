/**
 * 世界状态变化层存储（WorldDeltaStore，plan 3.12.4）。
 * state/world-delta.jsonl，每行一个 WorldDelta JSON；文件小，整体读改写（经 WorkspaceFs 事务层）。
 * 「单条撤销」为行内 revoked 标记，不物理删除；toEngineEntries 把变化层归一化为世界书引擎的
 * 额外条目源（source='delta'），update/invalidate 紧随原条目之后并显式标注「当前状态」。
 *
 * 读改写与回退共用工作区锁：所有实例串行执行，防止工具与设置面板并发修改丢行。
 * id 用毫秒时间戳 + 随机后缀而不按行数推导：WAL 回滚把 jsonl 恢复到更短状态后，
 * 行数推导会让新 append 复用旧 id，revoke 可能误撤。
 */
import { randomBytes } from 'node:crypto';
import { sep } from 'node:path';
import { array, boolean, enum as enum_, looseObject, minLength, nullable, number, optional, safeParse, string } from 'zod/mini';
import { rootIdentity, sameFileStat } from './pathIdentity.js';
import { withWorkspaceLock } from './workspaceLock.js';
import { openLedger, writtenSince } from './writeLedger.js';
const DELTA_FILE = 'state/world-delta.jsonl';
const MAX_DELTA_CACHE_ROOTS = 64;
const worldDeltaCache = new Map();
function rememberWorldDeltas(key, entry) {
    worldDeltaCache.delete(key);
    worldDeltaCache.set(key, entry);
    if (worldDeltaCache.size > MAX_DELTA_CACHE_ROOTS) {
        worldDeltaCache.delete(worldDeltaCache.keys().next().value);
    }
}
export function evictWorldDeltaCache(root, options) {
    const target = rootIdentity(root);
    worldDeltaCache.delete(target);
    if (!options?.prefix)
        return;
    const boundary = target.endsWith(sep) ? target : `${target}${sep}`;
    for (const key of worldDeltaCache.keys()) {
        if (key.startsWith(boundary))
            worldDeltaCache.delete(key);
    }
}
/** 磁盘 JSON 必须满足实际业务形状，不能仅凭 id 就把错型字段送入引擎或编辑器。 */
const deltaSchema = looseObject({
    id: string().check(minLength(1)), ts: string(), type: enum_(['add', 'update', 'invalidate']),
    ref: nullable(string()), content: string(), keys: array(string()), order: number(),
    sourceRange: string(), expires: nullable(string()), revoked: optional(boolean()),
});
/**
 * 同一角色工作区可能同时存在共享句柄、楼层派生句柄和多个 plainWorkspace 实例。
 * 队列必须按工作区根共享；放在实例字段里会让两个「读全部行 → 全量重写」互相覆盖。
 */
const BASE_DELTA_KEYS = new Set(['id', 'ts', 'type', 'ref', 'content', 'keys', 'order', 'sourceRange', 'expires', 'revoked']);
function cloneWorldDelta(delta) {
    for (const key of Object.keys(delta)) {
        if (!BASE_DELTA_KEYS.has(key))
            return structuredClone(delta);
    }
    return { ...delta, keys: [...delta.keys] };
}
export class WorldDeltaStore {
    fs;
    cacheKey;
    constructor(fs) {
        this.fs = fs;
        openLedger(fs.root);
        this.cacheKey = rootIdentity(fs.root);
    }
    enqueue(task) {
        return withWorkspaceLock(this.fs.root, task);
    }
    /** 读出全部非空原始行与对应 stat（保留原文，重写时不丢无法解析的行）。 */
    async readRawLinesWithStat() {
        const read = await this.fs.readTextWithStat(DELTA_FILE);
        if (!read)
            return { lines: [], stat: null };
        const lines = read.text ? read.text.split('\n').filter((line) => line.trim()) : [];
        return { lines, stat: read.stat };
    }
    static parseLine(line) {
        try {
            const result = safeParse(deltaSchema, JSON.parse(line));
            return result.success ? result.data : null;
        }
        catch {
            return null;
        }
    }
    async readParsedDeltas() {
        const ledger = openLedger(this.fs.root);
        const revision = ledger.counter;
        const epoch = ledger.epoch;
        const stat = await this.fs.stat(DELTA_FILE);
        const cached = worldDeltaCache.get(this.cacheKey);
        if (cached &&
            cached.epoch === epoch &&
            !writtenSince(ledger, DELTA_FILE, cached.revision) &&
            sameFileStat(cached.stat, stat)) {
            rememberWorldDeltas(this.cacheKey, cached);
            return cached.parsed;
        }
        if (stat === null) {
            if (!writtenSince(ledger, DELTA_FILE, revision) && ledger.epoch === epoch) {
                rememberWorldDeltas(this.cacheKey, { stat: null, revision, epoch, parsed: [] });
            }
            return [];
        }
        const read = await this.readRawLinesWithStat();
        const parsed = [];
        for (const line of read.lines) {
            const delta = WorldDeltaStore.parseLine(line);
            if (delta)
                parsed.push(delta);
        }
        if (sameFileStat(stat, read.stat) && !writtenSince(ledger, DELTA_FILE, revision) && ledger.epoch === epoch) {
            rememberWorldDeltas(this.cacheKey, { stat: read.stat, revision, epoch, parsed });
        }
        return parsed;
    }
    /** 追加一条变化：id = `d-<36 进制毫秒>-<随机 6 hex>`（不依赖行数，回滚后不复用旧 id）；ts 默认当前 ISO。 */
    async append(input) {
        return this.enqueue(async () => {
            const beforeLedger = openLedger(this.fs.root);
            const beforeEpoch = beforeLedger.epoch;
            const { lines, stat: beforeStat } = await this.readRawLinesWithStat();
            const cached = worldDeltaCache.get(this.cacheKey);
            const reusableExisting = cached
                && cached.epoch === beforeEpoch
                && !writtenSince(beforeLedger, DELTA_FILE, cached.revision)
                && sameFileStat(cached.stat, beforeStat)
                ? cached.parsed
                : null;
            const delta = {
                ...input,
                keys: [...input.keys],
                id: `d-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
                ts: input.ts ?? new Date().toISOString(),
            };
            deltaSchema.parse(delta);
            const serialized = JSON.stringify(delta);
            const nextLines = [...lines, serialized];
            await this.fs.writeText(DELTA_FILE, `${nextLines.join('\n')}\n`);
            const ledger = openLedger(this.fs.root);
            const revision = ledger.counter;
            const epoch = ledger.epoch;
            const afterStat = await this.fs.stat(DELTA_FILE);
            if (afterStat !== null && ledger.epoch === epoch && !writtenSince(ledger, DELTA_FILE, revision)) {
                const added = WorldDeltaStore.parseLine(serialized);
                let parsed;
                if (reusableExisting) {
                    parsed = added ? [...reusableExisting, added] : [...reusableExisting];
                }
                else {
                    parsed = [];
                    for (const line of lines) {
                        const item = WorldDeltaStore.parseLine(line);
                        if (item)
                            parsed.push(item);
                    }
                    if (added)
                        parsed.push(added);
                }
                rememberWorldDeltas(this.cacheKey, { stat: afterStat, revision, epoch, parsed });
            }
            return cloneWorldDelta(delta);
        });
    }
    /** 列出变化；默认过滤 revoked 与 expires 已过期（expires ISO <= now），坏行跳过。 */
    async list(options) {
        // 读也排进同一工作区队列，避免读到另一个实例正在覆盖写入时的半截文件。
        return this.enqueue(() => this.listNow(options));
    }
    async listNow(options) {
        const now = options?.now ?? new Date();
        const out = [];
        for (const delta of await this.readParsedDeltas()) {
            if (!options?.includeRevoked && delta.revoked)
                continue;
            if (delta.expires) {
                const expires = Date.parse(delta.expires);
                if (!Number.isNaN(expires) && expires <= now.getTime())
                    continue;
            }
            out.push(cloneWorldDelta(delta));
        }
        return out;
    }
    /** 单条撤销：重写该行为 revoked: true（不物理删除）；未找到返回 false。同样在互斥队列内。 */
    async revoke(id) {
        return this.enqueue(async () => {
            const { lines } = await this.readRawLinesWithStat();
            let found = false;
            const parsedAfter = [];
            const next = lines.map((line) => {
                const delta = WorldDeltaStore.parseLine(line);
                if (!delta)
                    return line;
                if (delta.id !== id || delta.revoked) {
                    parsedAfter.push(delta);
                    return line;
                }
                found = true;
                const revoked = { ...delta, revoked: true };
                parsedAfter.push(revoked);
                return JSON.stringify(revoked);
            });
            if (!found)
                return false;
            await this.fs.writeText(DELTA_FILE, `${next.join('\n')}\n`);
            const ledger = openLedger(this.fs.root);
            const revision = ledger.counter;
            const epoch = ledger.epoch;
            const afterStat = await this.fs.stat(DELTA_FILE);
            if (afterStat !== null && ledger.epoch === epoch && !writtenSince(ledger, DELTA_FILE, revision)) {
                rememberWorldDeltas(this.cacheKey, { stat: afterStat, revision, epoch, parsed: parsedAfter });
            }
            return true;
        });
    }
    /**
     * 变化层 → 世界书引擎条目（plan 3.12.4）：
     * ref 命中时 order = resolveRefOrder(ref) + 0.5（紧随原条目之后），否则用 delta.order；
     * update/invalidate 的 content 显式标注「当前状态」。空 keys 且 constant=false → 永不命中。
     */
    toEngineEntries(deltas, resolveRefOrder) {
        return deltas.map((delta) => {
            const refOrder = delta.ref === null ? null : resolveRefOrder(delta.ref);
            let content = delta.content;
            if (delta.type === 'update')
                content = `【当前状态·更新】${delta.content}`;
            else if (delta.type === 'invalidate')
                content = `【当前状态·已失效】${delta.content}`;
            return {
                key: `delta:world-delta:${delta.id}`,
                uid: delta.id,
                source: 'delta',
                sourceRef: 'world-delta',
                keys: [...delta.keys],
                secondaryKeys: [],
                selective: false,
                selectiveLogic: 0,
                comment: `变化层 ${delta.type}`,
                content,
                constant: false,
                enabled: true,
                order: refOrder === null ? delta.order : refOrder + 0.5,
                position: 1, // afterCharDefs
                depth: 4,
                role: 0, // system
                outletName: '',
                probability: 100,
                useProbability: false,
                caseSensitive: null,
                matchWholeWords: null,
                scanDepth: null,
                excludeRecursion: false,
                preventRecursion: false,
                delayUntilRecursion: 0,
                sticky: null,
                cooldown: null,
                delay: null,
                ignoreBudget: false,
                group: '',
                groupWeight: 100,
                groupOverride: false,
                automationId: '',
                deltaType: delta.type,
                deltaRef: delta.ref,
            };
        });
    }
}
