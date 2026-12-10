/**
 * 事务层（WAL）：楼层级写入快照与回滚。
 * agent 每次写入先经 recordChange() 持久化前后镜像，再原子替换正文。
 * 回退逆序撤销本层修改，保留后续手动编辑；世界状态按条目合并撤销。
 * 旧版 record()/recordAfter() 后补快照协议已删除；读取侧仍兼容其留下的 before-only 记录与二进制前缀。
 *
 * 磁盘布局（rootDir 为工作区的 state/wal/ 目录）：
 *   <root>/<floor>/meta.json      楼层事务元数据（committed/时间戳）
 *   <root>/<floor>/records.jsonl  每次修改的 before/after 及其显式编码
 * 回滚后楼层目录改名为 <floor>.rolled-back-<timestamp>，保留供调试（UI 不展示）。
 */
import { Buffer } from 'node:buffer';
import { lstat, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { atomicWrite } from './atomicWrite.js';
import { caseIdentity, rootIdentity } from './pathIdentity.js';
import { renameWithRetry } from './rename.js';
import { withWorkspaceLock } from './workspaceLock.js';
import { applyExpandAffectedMemories, applyMemoryFileToOverlay, cloneMemoryRollbackOverlay, loadMemoryRollbackOverlay, planExpandAffectedMemories, planMemoryExpansionFromOverlay, readMemoryFileFromOverlay, simulateMemoryExpansionOnOverlay, } from './memoryRollback.js';
import { mapBounded, WAL_RECOVERY_PATH, withRecoveryWriteAccess, WorkspaceFs, WORKSPACE_RECOVERING_MESSAGE } from './workspaceFs.js';
import { rebuildIndex } from './workspace.js';
import { estimateTokens } from '../core/tokenize.js';
import { readTemplateDocument, TEMPLATE_DATA_PATH } from './templateStorage.js';
import { baseFloorDir, checkRollbackProgress, hashWalRecords, isFloorMetaShape, isRolledBackDir, isValidWalFloorDir, MAX_WAL_COVERAGE_BYTES, parseRecoveryMarker, parseWalCoverage, recordLineIssue, recordPathIdentity, rollbackTarget, ROLLED_BACK_MARK, sanitizeFloor, snapshotBytes, WAL_BINARY_MARK, } from './walFormat.js';
// 既有调用方从本模块取用这两个格式符号；规则本体在 walFormat，与 doctor 共用。
export { rollbackTarget, WAL_BINARY_MARK } from './walFormat.js';
// ---------------------------------------------------------------------------
// 磁盘格式
// ---------------------------------------------------------------------------
/** 记录行各类问题对应的既有错误前缀（后接楼层目录）。 */
const RECORD_ISSUE_MESSAGE = {
    shape: 'WAL 记录形状损坏',
    seq: 'WAL 记录序号损坏',
    path: 'WAL 记录形状或路径损坏',
    encoding: 'WAL 快照编码损坏',
};
/** 恢复游标各类问题对应的既有错误前缀（后接楼层目录）。 */
const PROGRESS_ISSUE_MESSAGE = {
    cursor: 'WAL 回滚恢复游标损坏',
    paths: 'WAL 回滚恢复游标路径与处理进度不符',
    pending: 'WAL 回滚恢复记录损坏',
    target: 'WAL 回滚恢复目标与原记录不符',
};
// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------
/**
 * 楼层目录中表明楼层已开始的文件。建目录后、写 meta 前崩溃会留下这些文件都不存在的目录：
 * 记录只在元数据存在后追加，回滚也先写游标再改正文，这种目录不可能关联任何正文修改，
 * 按未开始处理；缺元数据但有记录或回滚游标仍是损坏，照常拒绝。doctor 共用同一判定。
 */
export const WAL_FLOOR_MARKERS = ['meta.json', 'records.jsonl', 'rollback-progress.json'];
/** 独立于 WAL 目录保存已知楼层，删除日志不能被误认为剧情从未写入。 */
export const WAL_COVERAGE_PATH = 'state/wal-coverage.json';
async function isUnstartedDir(dir) {
    for (const name of WAL_FLOOR_MARKERS) {
        const present = await stat(join(dir, name)).then(() => true, (error) => {
            if (error.code === 'ENOENT')
                return false;
            throw error;
        });
        if (present)
            return false;
    }
    return true;
}
let lastWalTimeMs = 0;
function nextWalIsoTime() {
    const now = Date.now();
    lastWalTimeMs = now > lastWalTimeMs ? now : lastWalTimeMs + 1;
    return new Date(lastWalTimeMs).toISOString();
}
/** 目录改名用时间戳：纯数字（毫秒精度），避开 Windows 文件名非法字符。 */
function timestamp() {
    return nextWalIsoTime().replace(/[^0-9]/g, '');
}
async function isDir(p) {
    try {
        return (await stat(p)).isDirectory();
    }
    catch {
        return false;
    }
}
const deltaSnapshotCache = new WeakMap();
function deltaSnapshotsOf(rec) {
    const cached = deltaSnapshotCache.get(rec);
    if (cached)
        return cached;
    const rows = (text) => new Map((text ?? '').split('\n').filter((line) => line.trim()).flatMap((line) => {
        let id;
        try {
            id = JSON.parse(line)?.id;
        }
        catch {
            return [];
        }
        return typeof id === 'string' ? [[id, line]] : [];
    }));
    const text = (side) => {
        const bytes = snapshotBytes(rec, side);
        return bytes === null ? null : Buffer.from(bytes, 'base64').toString('utf8');
    };
    const before = rows(text('before')), after = rows(text('after'));
    const snapshot = {
        before,
        after,
        changed: new Set([...before.keys(), ...after.keys()].filter((id) => before.get(id) !== after.get(id))),
    };
    deltaSnapshotCache.set(rec, snapshot);
    return snapshot;
}
/**
 * 后继世界状态快照是否依赖先前修改的 id。快照来自正文原样镜像，而正文读写（WorldDeltaStore、undoWorldDelta）
 * 都刻意保留无法解析的行；这里同样只按能解析出字符串 id 的行比较，坏行不能让预检抛出原始解析错误。
 */
function deltaChangesDependOn(previous, next) {
    const a = deltaSnapshotsOf(previous), b = deltaSnapshotsOf(next);
    // 中间插入其它 id 或保留坏行会改变整文件镜像，但不会消除同一条目的前后依赖。
    // 人工修改过同一 id 的情况则必须保留，不能只因 id 重叠就拒绝撤销。
    return [...b.changed].some((id) => a.changed.has(id) && a.after.get(id) === b.before.get(id));
}
/** before 与 after 字节相同的记录：恢复时不改文件，既不会被复活，也不能作为别的楼层的依赖锚点。 */
function isNoopRecord(rec) {
    if (!('after' in rec))
        return false;
    const before = rec.before;
    const after = rec.after ?? null;
    if (before === null || after === null)
        return before === after;
    if (rec.beforeEncoding !== 'base64' &&
        rec.afterEncoding !== 'base64' &&
        !(rec.beforeEncoding === undefined && before.startsWith(WAL_BINARY_MARK))) {
        if (before === after)
            return true;
        if (Buffer.byteLength(before) !== Buffer.byteLength(after))
            return false;
    }
    return snapshotBytes(rec, 'before') === snapshotBytes(rec, 'after');
}
const MAX_SHARED_WAL_ROOTS = 256;
const MAX_SHARED_WAL_DIRS = 2048;
const sharedWalStates = new Map();
let nextSharedWalEpoch = 1;
let nextSharedWalCoverageEpoch = 1;
function getSharedWalState(rootDir) {
    const key = rootIdentity(rootDir);
    let state = sharedWalStates.get(key);
    if (state) {
        sharedWalStates.delete(key);
    }
    else {
        state = { epoch: nextSharedWalEpoch++, counter: 0, coverageEpoch: nextSharedWalCoverageEpoch++, dirs: new Map() };
    }
    sharedWalStates.set(key, state);
    if (sharedWalStates.size > MAX_SHARED_WAL_ROOTS) {
        sharedWalStates.delete(sharedWalStates.keys().next().value);
    }
    return state;
}
function noteWalDirMutation(rootDir, dir) {
    const state = getSharedWalState(rootDir);
    if (state.dirs.size >= MAX_SHARED_WAL_DIRS) {
        state.epoch = nextSharedWalEpoch++;
        state.dirs.clear();
    }
    state.dirs.set(rootIdentity(dir), ++state.counter);
    return state;
}
/** recordsCache 单条与总字节预算，防止大快照楼层在多个 Wal 实例中常驻过量堆内存。 */
const MAX_RECORDS_CACHE_ENTRIES = 64;
const MAX_RECORDS_CACHE_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_RECORDS_CACHE_BYTES = 16 * 1024 * 1024;
export class Wal {
    rootDir;
    logFs;
    hasCoverage;
    /** 最近一次确认已登记的楼层身份（绑定共享 coverageEpoch，跨实例修改清单后自动重验）。 */
    covered;
    /** 楼层元数据缓存（含归档回滚副本与已提交活跃楼层），按 meta.json 的磁盘指纹与跨实例写入序号复核。 */
    metaCache = new Map();
    /** 同层 records.jsonl 原文绑定缓存：命中前提必须是磁盘读出的全文完全相等，并受总字节预算约束。 */
    recordsCache = new Map();
    recordsCacheBytes = 0;
    /** rootDir 为工作区的 state/wal/ 目录；不存在则在首次操作时创建。 */
    constructor(rootDir) {
        this.rootDir = resolve(rootDir);
        const state = dirname(this.rootDir);
        // 宿主日志的边界是所属工作区，state 父路径也不能改成兄弟剧情的链接；安装祖先挂载不受影响。
        // 独立日志根继续采用调用方显式给定的边界，不要求正文目录与日志目录是同一个根。
        const anchor = basename(state).toLowerCase() === 'state' && basename(this.rootDir).toLowerCase() === 'wal'
            ? dirname(state) : this.rootDir;
        this.logFs = new WorkspaceFs(anchor, null);
        this.hasCoverage = anchor !== this.rootDir;
    }
    async readCoverageWithRaw() {
        if (!this.hasCoverage)
            return { raw: null, floors: null };
        const info = await this.logFs.stat(WAL_COVERAGE_PATH);
        if (info && info.size > MAX_WAL_COVERAGE_BYTES)
            throw new Error('WAL 楼层清单超过上限');
        const raw = await this.logFs.readText(WAL_COVERAGE_PATH);
        if (raw === null)
            return { raw: null, floors: null };
        const floors = parseWalCoverage(JSON.parse(raw));
        if (!floors)
            throw new Error('WAL 楼层清单损坏');
        return { raw, floors };
    }
    async readCoverage() {
        return (await this.readCoverageWithRaw()).floors;
    }
    async writeCoverage(floors) {
        await this.writeCoverageFloors(floors.filter(floor => !floor.rolledBack).map(({ floor, startedAt }) => ({ floor, startedAt })));
    }
    async writeCoverageFloors(floors, knownRaw) {
        if (!this.hasCoverage)
            return;
        this.covered = undefined;
        getSharedWalState(this.rootDir).coverageEpoch = nextSharedWalCoverageEpoch++;
        const raw = JSON.stringify({ version: 1, floors: [...floors].sort((a, b) => a.floor.localeCompare(b.floor)) });
        if (Buffer.byteLength(raw) > MAX_WAL_COVERAGE_BYTES)
            throw new Error('WAL 楼层清单超过上限');
        const path = join(this.logFs.root, WAL_COVERAGE_PATH);
        await this.assertLogPath(path);
        // 由 WAL 队列串行化；这里不能反向认领工作区锁，否则会与正文写入形成锁序倒置。
        const existingRaw = knownRaw !== undefined ? knownRaw : await this.logFs.readText(WAL_COVERAGE_PATH);
        if (raw !== existingRaw)
            await atomicWrite(path, raw);
    }
    async recordCoverage(meta, knownCoverage, knownRaw) {
        if (!this.hasCoverage)
            return;
        // 同一楼层连续写入只核对一次；楼层身份含开始时间，重生成的同名楼层会重新登记。
        const identity = JSON.stringify([meta.floor, meta.startedAt]);
        const shared = getSharedWalState(this.rootDir);
        if (this.covered?.epoch === shared.coverageEpoch && this.covered.identity === identity)
            return;
        let coverage;
        let currentRaw = knownRaw;
        if (knownCoverage !== undefined) {
            coverage = knownCoverage;
        }
        else {
            const read = await this.readCoverageWithRaw();
            coverage = read.floors;
            currentRaw = read.raw;
        }
        if (!coverage?.some(floor => floor.floor === meta.floor && floor.startedAt === meta.startedAt)) {
            // 旧剧情首次登记才完整列举。已有清单只追加或替换本层，其它楼层的登记原样保留：
            // 每次开层都重新列举既随楼层数变慢，也不该由磁盘现状重建已有的登记。
            if (coverage === null)
                await this.writeCoverage(await this.doListFloors());
            else
                await this.writeCoverageFloors([...coverage.filter(floor => floor.floor !== meta.floor), { floor: meta.floor, startedAt: meta.startedAt }], currentRaw);
        }
        this.covered = { epoch: getSharedWalState(this.rootDir).coverageEpoch, identity };
    }
    /**
     * 开层前核对已登记楼层的日志目录仍在（回滚副本同样算数），被清理后不能继续开新层。
     * 普通新层只比目录名；重用已登记 id 时只核对该身份的回滚完成证明，不能用新开始时间洗掉丢日志的证据。
     * 其它楼层的元数据与开始时间完整检查仍留给列举、回退与分支。
     */
    async assertCoveredFloorDirs(targetFloor, preloaded) {
        const coverage = preloaded?.coverage !== undefined ? preloaded.coverage : await this.readCoverage();
        if (!coverage?.length)
            return;
        const allEntries = preloaded?.entries ?? await readdir(this.rootDir, { withFileTypes: true }).catch((error) => {
            if (error.code === 'ENOENT')
                return [];
            throw error;
        });
        const directories = allEntries.filter(entry => entry.isDirectory());
        // 活跃目录按目录名直接核对；回滚副本只能作为清单里旧楼层的身份证明。
        // 不能只按 baseFloorDir 名称集合判断：旧副本会掩盖同名活跃楼层被删除的事实。
        const activeNames = new Set();
        const rolledBackByBase = new Map();
        for (const entry of directories) {
            if (!isRolledBackDir(entry.name)) {
                activeNames.add(caseIdentity(entry.name));
            }
            else {
                const baseKey = caseIdentity(baseFloorDir(entry.name));
                let bucket = rolledBackByBase.get(baseKey);
                if (!bucket) {
                    bucket = [];
                    rolledBackByBase.set(baseKey, bucket);
                }
                bucket.push(entry);
            }
        }
        const targetDirKey = caseIdentity(sanitizeFloor(targetFloor));
        const matchingCovered = coverage.filter(floor => caseIdentity(sanitizeFloor(floor.floor)) === targetDirKey);
        // 提前一次性校验所有需读盘核对的回滚副本目录与标记路径，避免逐层重复祖先 lstat。
        const dirsToVerify = new Set();
        for (const floor of coverage) {
            const dirKey = caseIdentity(sanitizeFloor(floor.floor));
            if (activeNames.has(dirKey))
                continue;
            for (const entry of rolledBackByBase.get(dirKey) ?? [])
                dirsToVerify.add(join(this.rootDir, entry.name));
        }
        if (matchingCovered.length) {
            for (const entry of rolledBackByBase.get(targetDirKey) ?? [])
                dirsToVerify.add(join(this.rootDir, entry.name));
        }
        if (dirsToVerify.size) {
            const logTargets = [];
            for (const dir of dirsToVerify) {
                logTargets.push(dir);
                for (const marker of WAL_FLOOR_MARKERS)
                    logTargets.push(join(dir, marker));
            }
            await this.assertLogPaths(logTargets);
        }
        for (const floor of coverage) {
            const dirKey = caseIdentity(sanitizeFloor(floor.floor));
            if (activeNames.has(dirKey))
                continue;
            let proven = false;
            for (const entry of rolledBackByBase.get(dirKey) ?? []) {
                const meta = await this.readMeta(join(this.rootDir, entry.name), { verified: true, cacheRolledBack: true });
                if (meta?.floor === floor.floor && meta.startedAt === floor.startedAt) {
                    proven = true;
                    break;
                }
            }
            if (!proven)
                throw new Error(`WAL 楼层缺失：${floor.floor}；请恢复完整日志，不能继续回退或分支`);
        }
        if (!matchingCovered.length)
            return;
        // 空目录可能是首次开层前的崩溃遗留，也可能是已有层的日志被清空；不同楼层 ID 净化或大小写折叠到同一目录时同样适用。
        // 清单已登记的身份只有完成回滚后才能替换；更早一次同名层的副本不能充当当前层的证明。
        for (const previous of matchingCovered) {
            let completed = false;
            for (const entry of rolledBackByBase.get(targetDirKey) ?? []) {
                const dir = join(this.rootDir, entry.name);
                const meta = await this.readMeta(dir, { verified: true, cacheRolledBack: true });
                if (meta?.floor !== previous.floor || meta.startedAt !== previous.startedAt)
                    continue;
                const records = await this.readRecords(dir, { verified: true });
                const progress = await this.readRollbackProgress(dir, records, { verified: true });
                if (typeof meta.rolledBackAt === 'string' && Number.isFinite(Date.parse(meta.rolledBackAt))
                    && progress.next === -1 && !progress.pending) {
                    completed = true;
                    break;
                }
            }
            if (!completed)
                throw new Error(`WAL 已登记楼层缺失或未完成回滚：${previous.floor}；请恢复完整日志，不能重新开始`);
        }
    }
    assertWithinRoot(target) {
        const resolvedTarget = resolve(target);
        const resolvedRoot = resolve(this.rootDir);
        if (resolvedTarget === resolvedRoot)
            return;
        const check = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
        const targetKey = check(resolvedTarget);
        if (this.hasCoverage && targetKey === check(resolve(join(this.logFs.root, WAL_COVERAGE_PATH))))
            return;
        if (targetKey === check(resolve(this.recoveryMarkerPath())))
            return;
        const rootPrefix = resolvedRoot.endsWith(sep) ? resolvedRoot : resolvedRoot + sep;
        if (!targetKey.startsWith(check(rootPrefix))) {
            throw new Error(`WAL 路径越界：${target}`);
        }
    }
    floorDir(floor) {
        if (!floor)
            throw new Error(`WAL 楼层 ID 无效：${floor}`);
        const dirName = sanitizeFloor(floor);
        if (!isValidWalFloorDir(dirName))
            throw new Error(`WAL 楼层目录名非法：${floor}`);
        return { dirName, dir: join(this.rootDir, dirName) };
    }
    async assertLogPath(target = this.rootDir) {
        this.assertWithinRoot(target);
        await this.logFs.assertSafePath(relative(this.logFs.root, target));
    }
    async assertLogPaths(targets) {
        const rels = [];
        for (const target of targets) {
            this.assertWithinRoot(target);
            rels.push(relative(this.logFs.root, target));
        }
        await this.logFs.assertSafePaths(rels);
    }
    /** 开始新的楼层事务；已有楼层必须显式 reopen 或先回滚，不能覆盖原始镜像。 */
    beginFloor(floor) {
        return this.enqueue(() => this.doBeginFloor(floor));
    }
    /** 每次修改独立记录 before/after，必须在正文原子替换之前持久化。 */
    recordChange(floor, path, before, after, beforeEncoding, afterEncoding) {
        return this.recordChanges(floor, [{ path, before, after, beforeEncoding, afterEncoding }]);
    }
    /**
     * 一批修改一次追加，序号按入参顺序连续；全部记录持久化后调用方才能替换其中任何正文。
     * 追加要重读并原子重写整份日志，逐条记录的代价随同层记录数平方增长。
     */
    recordChanges(floor, changes) {
        return this.enqueue(async () => {
            if (!changes.length)
                return;
            const { dir } = this.floorDir(floor);
            await this.assertLogPaths([dir, ...WAL_FLOOR_MARKERS.map((marker) => join(dir, marker))]);
            if (!(await isDir(dir)))
                throw new Error(`楼层 "${floor}" 未开始（或已回滚），无法记录写入快照`);
            await this.assertNotRecovering(dir, { verified: true });
            await this.assertWorkspaceReady();
            const meta = await this.readFloorMeta(dir, floor, { verified: true });
            await this.recordCoverage(meta);
            const { text, records } = await this.readRecordsWithText(dir, { verified: true });
            let maxSeq = 0;
            for (const rec of records)
                if (rec.seq > maxSeq)
                    maxSeq = rec.seq;
            const file = join(dir, 'records.jsonl');
            const appended = changes.map((change, index) => ({
                seq: maxSeq + 1 + index,
                path: change.path.replace(/\\/g, '/'),
                before: change.before,
                after: change.after,
                beforeEncoding: change.beforeEncoding,
                afterEncoding: change.afterEncoding,
            }));
            for (const rec of appended) {
                const issue = recordLineIssue(rec, rec.seq);
                if (issue)
                    throw new Error(`${RECORD_ISSUE_MESSAGE[issue]}：${dir}`);
            }
            const lines = appended.map((rec) => JSON.stringify(rec));
            const nextText = text + (text && !text.endsWith('\n') ? '\n' : '') + lines.join('\n') + '\n';
            this.evictRecordsCache(rootIdentity(dir));
            await atomicWrite(file, nextText);
            this.rememberRecordsCache(dir, nextText, [...records, ...appended]);
        });
    }
    /** 提交楼层：meta.committed=true 并记录 committedAt。 */
    commitFloor(floor) {
        return this.enqueue(() => this.doCommitFloor(floor));
    }
    /** 已完成楼层追加受控事务前重新标记未收口；保留全部快照和时间，先验证整层，不能用旧 committed 掩盖新写入失败。 */
    reopenFloor(floor) {
        return this.enqueue(async () => {
            const { dir } = this.floorDir(floor);
            await this.assertLogPaths([dir, ...WAL_FLOOR_MARKERS.map((marker) => join(dir, marker))]);
            if (!(await isDir(dir)))
                throw new Error(`WAL 楼层缺失或已回滚：${floor}`);
            await this.assertNotRecovering(dir, { verified: true });
            await this.assertWorkspaceReady();
            const meta = await this.readFloorMeta(dir, floor, { verified: true });
            await this.readRecords(dir, { verified: true });
            if (!meta.committed)
                return;
            meta.committed = false;
            meta.reopened = true;
            delete meta.committedAt;
            await this.writeMeta(dir, meta);
        });
    }
    /** 逆序回放本楼层快照：before 为字符串写回（先确保父目录存在），为 null 删除文件；随后目录改名保留。 */
    rollbackFloor(floor, workspaceRoot) {
        return withWorkspaceLock(workspaceRoot, () => this.enqueue(async () => {
            const { targetLoaded } = await this.preflightRollback([floor], workspaceRoot);
            return this.doRollbackFloor(floor, workspaceRoot, targetLoaded.get(floor));
        }));
    }
    /**
     * 只读推算指定正文在完整撤销本层后的最终字节，用于回收根不再需要的生成恢复正文。
     * 调用方须持有工作区锁，使传入的当前正文与日志一致；按正式回滚相同规则保留楼层外修订。
     * 这里只处理给定路径，不执行模板块保留、记忆展开或索引重建，不能代替实际回滚。
     */
    rollbackSnapshot(floor, path, current) {
        const identity = recordPathIdentity(path.replace(/\\/g, '/'));
        let snapshot = current === null ? null : Buffer.from(current).toString('base64');
        return this.enqueue(async () => {
            const { dir } = this.floorDir(floor);
            await this.assertLogPaths([dir, ...WAL_FLOOR_MARKERS.map((marker) => join(dir, marker))]);
            await this.readFloorMeta(dir, floor, { verified: true });
            await this.assertNotRecovering(dir, { verified: true });
            const records = await this.readRecords(dir, { verified: true });
            for (let index = records.length - 1; index >= 0; index--) {
                const record = records[index];
                if (recordPathIdentity(record.path) !== identity)
                    continue;
                const target = rollbackTarget(record, snapshot);
                if (target.restore)
                    snapshot = target.value;
            }
            return snapshot === null ? null : Buffer.from(snapshot, 'base64');
        });
    }
    /** 按传入顺序的逆序逐个回滚（「回退到第 N 楼」= 撤销其后所有楼层）；不存在的楼层记入 skipped。 */
    rollbackAfter(floors, workspaceRoot) {
        return withWorkspaceLock(workspaceRoot, () => this.enqueue(() => this.doRollbackAfter(floors, workspaceRoot)));
    }
    /** 列出全部楼层（含已回滚，rolledBack: true），按 startedAt 升序。 */
    listFloors() {
        return this.enqueue(() => this.doListFloors());
    }
    /** 只读检查可用楼层：元数据、序号、路径与快照必须有效；回滚中的旧 committed 不能作为完成证明。 */
    validateFloor(floor) {
        return this.enqueue(async () => {
            const { dir } = this.floorDir(floor);
            await this.assertLogPaths([dir, ...WAL_FLOOR_MARKERS.map((marker) => join(dir, marker))]);
            if (!(await isDir(dir)) || (await isUnstartedDir(dir))) {
                await this.assertWorkspaceReady();
                await this.assertCoveredFloorDirs(floor);
                throw new Error(`WAL 楼层缺失或已回滚：${floor}`);
            }
            const meta = await this.readFloorMeta(dir, floor, { verified: true });
            await this.assertNotRecovering(dir, { verified: true });
            await this.assertWorkspaceReady();
            await this.readRecords(dir, { verified: true });
            return { floor, committed: meta.committed, startedAt: meta.startedAt, rolledBack: false, ...(meta.reopened ? { reopened: true } : {}) };
        });
    }
    /**
     * 原子开启或恢复未提交楼层：普通新轮次单趟完成目录与清单校验，避免每轮先 validateFloor 抛错再 beginFloor 重复扫描。
     * allowResume=true 且目标目录已存在且未提交时执行与 validateFloor 同口径校验并复用该层；已提交或损坏仍明确拒绝。
     */
    beginOrResumeFloor(floor, options) {
        return this.enqueue(() => this.doBeginOrResumeFloor(floor, options.allowResume));
    }
    /** 删除已回滚且早于 keepRolledBackDays（默认 7）的楼层目录，返回删除数。 */
    prune(options) {
        return this.enqueue(() => this.doPrune(options));
    }
    // -------------------------------------------------------------------------
    // 队列与读写原语
    // -------------------------------------------------------------------------
    enqueue(task) {
        // 同一日志目录的所有句柄共享队列，路径别名也由工作区锁规范化。
        return withWorkspaceLock(this.rootDir, async () => {
            await this.assertLogPath();
            return task();
        });
    }
    cloneMeta(meta) {
        return { ...meta, ...(meta.preservedPaths ? { preservedPaths: [...meta.preservedPaths] } : {}) };
    }
    evictRecordsCache(key) {
        const prev = this.recordsCache.get(key);
        if (!prev)
            return;
        this.recordsCache.delete(key);
        this.recordsCacheBytes = Math.max(0, this.recordsCacheBytes - prev.bytes);
    }
    rememberRecordsCache(dir, rawText, records) {
        const key = rootIdentity(dir);
        this.evictRecordsCache(key);
        const bytes = Buffer.byteLength(rawText);
        if (bytes > MAX_RECORDS_CACHE_ENTRY_BYTES)
            return;
        while (this.recordsCache.size >= MAX_RECORDS_CACHE_ENTRIES
            || (this.recordsCache.size > 0 && this.recordsCacheBytes + bytes > MAX_RECORDS_CACHE_BYTES)) {
            this.evictRecordsCache(this.recordsCache.keys().next().value);
        }
        this.recordsCache.set(key, { rawText, bytes, records });
        this.recordsCacheBytes += bytes;
    }
    async readMeta(dir, options) {
        const metaFile = join(dir, 'meta.json');
        if (!options?.verified)
            await this.assertLogPath(metaFile);
        const dirKey = rootIdentity(dir);
        const shared = getSharedWalState(this.rootDir);
        const epoch = shared.epoch;
        const revision = shared.counter;
        const s = await stat(metaFile).catch((error) => {
            if (error.code === 'ENOENT')
                return null;
            throw error;
        });
        if (s === null) {
            this.metaCache.delete(dirKey);
            return null;
        }
        const cached = this.metaCache.get(dirKey);
        if (cached &&
            cached.epoch === epoch &&
            (shared.dirs.get(dirKey) ?? 0) <= cached.revision &&
            cached.mtimeMs === s.mtimeMs &&
            cached.ctimeMs === s.ctimeMs &&
            cached.size === s.size &&
            cached.ino === s.ino) {
            this.metaCache.delete(dirKey);
            this.metaCache.set(dirKey, cached);
            return this.cloneMeta(cached.meta);
        }
        const raw = await readFile(metaFile, 'utf8').catch((error) => {
            if (error.code === 'ENOENT')
                return null;
            throw error;
        });
        if (raw === null)
            return null;
        let meta;
        try {
            meta = JSON.parse(raw);
        }
        catch {
            throw new Error(`WAL 元数据损坏：${dir}`);
        }
        if (!isFloorMetaShape(meta))
            throw new Error(`WAL 元数据形状损坏：${dir}`);
        const parsed = meta;
        if ((options?.cacheRolledBack || parsed.committed) && shared.epoch === epoch && (shared.dirs.get(dirKey) ?? 0) <= revision) {
            this.metaCache.delete(dirKey);
            this.metaCache.set(dirKey, {
                epoch,
                revision,
                mtimeMs: s.mtimeMs,
                ctimeMs: s.ctimeMs,
                size: s.size,
                ino: s.ino,
                meta: this.cloneMeta(parsed),
            });
            if (this.metaCache.size > 512) {
                this.metaCache.delete(this.metaCache.keys().next().value);
            }
        }
        return parsed;
    }
    async writeMeta(dir, meta) {
        const metaFile = join(dir, 'meta.json');
        await this.assertLogPath(metaFile);
        const dirKey = rootIdentity(dir);
        this.metaCache.delete(dirKey);
        await atomicWrite(metaFile, JSON.stringify(meta, null, 2) + '\n');
        const shared = noteWalDirMutation(this.rootDir, dir);
        const epoch = shared.epoch;
        const revision = shared.counter;
        const s = await stat(metaFile).catch(() => null);
        if (s && meta.committed && shared.epoch === epoch && (shared.dirs.get(dirKey) ?? 0) <= revision) {
            this.metaCache.set(dirKey, {
                epoch,
                revision,
                mtimeMs: s.mtimeMs,
                ctimeMs: s.ctimeMs,
                size: s.size,
                ino: s.ino,
                meta: this.cloneMeta(meta),
            });
            if (this.metaCache.size > 512)
                this.metaCache.delete(this.metaCache.keys().next().value);
        }
    }
    /** 目录存在不代表楼层可写；元数据必须完整且属于请求的原始楼层，不能只比净化后的目录名。 */
    async readFloorMeta(dir, floor, options) {
        const meta = await this.readMeta(dir, options);
        if (!meta || meta.floor !== floor)
            throw new Error(`WAL 楼层元数据不存在或不匹配：${floor}`);
        return meta;
    }
    /** 恢复游标绑定原始记录集合；中断后只能继续回滚，追加或提交会使游标失效或误报已完成。 */
    async assertNotRecovering(dir, options) {
        if (!options?.verified)
            await this.assertLogPath(join(dir, 'rollback-progress.json'));
        const progress = await stat(join(dir, 'rollback-progress.json')).catch((error) => {
            if (error.code === 'ENOENT')
                return null;
            throw error;
        });
        if (progress)
            throw new Error(`WAL 楼层正在回滚恢复，完成恢复前不能追加或提交：${dir}`);
    }
    /** 工作区级恢复标记的绝对路径；非标准日志根（无 state/wal 布局）退回日志目录内。 */
    recoveryMarkerPath() {
        return this.hasCoverage ? join(this.logFs.root, WAL_RECOVERY_PATH) : join(this.rootDir, 'wal-recovery.json');
    }
    /** 探测当前 WAL 实际使用的恢复标记路径（兼容非标准日志根）。 */
    async hasRecoveryMarkerFile() {
        try {
            await lstat(this.recoveryMarkerPath());
            return true;
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return false;
            throw error;
        }
    }
    /** 读恢复标记中的楼层清单及形状有效性；缺失返回 null，损坏返回 valid: false 以便对账重写或删除。 */
    async readRecoveryMarker() {
        const path = this.recoveryMarkerPath();
        await this.assertLogPath(path);
        const raw = await readFile(path, 'utf8').catch((error) => {
            if (error.code === 'ENOENT')
                return null;
            throw error;
        });
        if (raw === null)
            return null;
        let value;
        try {
            value = JSON.parse(raw);
        }
        catch {
            return { floors: [], valid: false };
        }
        return parseRecoveryMarker(value);
    }
    /**
     * 标记同时记下日志目录与各层净化后的目录名，WorkspaceFs 据此只凭标记即可判断游标是否仍在，
     * 失效标记（回滚已归档、未注销）不会挡住正文写入。非标准日志根时正文工作区另写一份副本，
     * 否则 WorkspaceFs（只看 <root>/state/wal-recovery.json）看不到屏障。
     */
    async writeRecoveryFloors(floors, bodyRoot) {
        const path = this.recoveryMarkerPath();
        await this.assertLogPath(path);
        const unique = [...new Set(floors)];
        const resolvedBody = !this.hasCoverage && bodyRoot ? resolve(bodyRoot) : undefined;
        const bodyMarker = resolvedBody ? join(resolvedBody, WAL_RECOVERY_PATH) : null;
        if (!unique.length) {
            await rm(path, { force: true });
            if (bodyMarker)
                await rm(bodyMarker, { force: true });
            return;
        }
        const text = JSON.stringify({
            version: 1,
            floors: unique,
            dirs: unique.map(sanitizeFloor),
            walDir: this.rootDir,
            ...(resolvedBody ? { bodyRoot: resolvedBody } : {}),
        }) + '\n';
        await atomicWrite(path, text);
        if (bodyMarker)
            await atomicWrite(bodyMarker, text);
    }
    /** 回滚开始前登记本层：先写标记再写恢复游标，任何游标存在期间工作区都有写屏障。 */
    async markRecovering(floor, bodyRoot) {
        const marker = await this.readRecoveryMarker();
        await this.writeRecoveryFloors([...(marker?.floors ?? []), floor], bodyRoot || marker?.bodyRoot);
    }
    /** 回滚完成后注销本层；没有其它恢复中楼层时删除标记。顺手丢掉已随归档消失的陈旧条目。 */
    async clearRecovering(floor, bodyRoot) {
        const marker = await this.readRecoveryMarker();
        const remaining = (marker?.floors ?? []).filter((item) => item !== floor);
        await this.writeRecoveryFloors(await this.activeRecoveryFloors(remaining), bodyRoot ?? marker?.bodyRoot);
    }
    /** 标记里仍“活着”的恢复楼层：活动目录存在且游标还在；已改名归档/被删除的条目算失效。 */
    async activeRecoveryFloors(floors) {
        const active = [];
        for (const floor of floors) {
            const dirName = sanitizeFloor(floor);
            if (!isValidWalFloorDir(dirName))
                continue;
            const dir = join(this.rootDir, dirName);
            if (!(await isDir(dir)))
                continue;
            const progress = await stat(join(dir, 'rollback-progress.json')).catch((error) => {
                if (error.code === 'ENOENT')
                    return null;
                throw error;
            });
            if (progress)
                active.push(floor);
        }
        return active;
    }
    /**
     * 清理崩溃窗口留下的失效标记条目（回滚已改名归档、但还没来得及注销标记）。
     * 只保留活动目录里仍有游标的楼层；没有剩余时删除标记文件。
     */
    async reconcileRecoveryMarker() {
        const marker = await this.readRecoveryMarker();
        if (!marker)
            return [];
        const candidates = new Set(marker.floors);
        if (!marker.valid) {
            const entries = await readdir(this.rootDir, { withFileTypes: true }).catch((error) => {
                if (error.code === 'ENOENT')
                    return [];
                throw error;
            });
            for (const entry of entries) {
                if (!entry.isDirectory() || isRolledBackDir(entry.name))
                    continue;
                const progress = await stat(join(this.rootDir, entry.name, 'rollback-progress.json')).catch((error) => {
                    if (error.code === 'ENOENT')
                        return null;
                    throw error;
                });
                if (progress) {
                    const meta = await this.readMeta(join(this.rootDir, entry.name));
                    if (!meta)
                        throw new Error(`WAL 楼层元数据缺失但存在回滚恢复游标：${entry.name}`);
                    candidates.add(meta.floor);
                }
            }
        }
        if (!candidates.size) {
            await this.writeRecoveryFloors([], marker.bodyRoot);
            return [];
        }
        const active = await this.activeRecoveryFloors([...candidates]);
        if (!marker.valid || active.length !== marker.floors.length)
            await this.writeRecoveryFloors(active, marker.bodyRoot);
        return active;
    }
    /**
     * 普通写入只查标记文件（一次 stat），标记存在时顺带清掉失效条目再判断。
     * `scanCursors` 供开层/分支快照等低频入口使用，兜底识别旧版本崩溃遗留、还没有标记文件的恢复游标；
     * 已改名归档的回滚副本不算恢复中（它的游标只是完成回滚后的历史记录，`ROLLED_BACK_MARK` 目录一律跳过）。
     */
    async assertWorkspaceReady(options) {
        if (await this.hasRecoveryMarkerFile()) {
            if ((await this.reconcileRecoveryMarker()).length)
                throw new Error(WORKSPACE_RECOVERING_MESSAGE);
        }
        if (!options?.scanCursors)
            return;
        const entries = options.entries ?? await readdir(this.rootDir, { withFileTypes: true }).catch((error) => {
            if (error.code === 'ENOENT')
                return [];
            throw error;
        });
        const activeDirs = entries.filter((entry) => entry.isDirectory() && !isRolledBackDir(entry.name));
        if (!activeDirs.length)
            return;
        const found = await mapBounded(activeDirs, (entry) => stat(join(this.rootDir, entry.name, 'rollback-progress.json')).then(() => true, (error) => {
            if (error.code === 'ENOENT')
                return false;
            throw error;
        }));
        if (found.some(Boolean))
            throw new Error(WORKSPACE_RECOVERING_MESSAGE);
    }
    /** 供分支快照等外部入口复用：有未完成恢复（或旧版遗留游标）时明确拒绝，并清理失效标记。 */
    assertWorkspaceWritable() {
        return this.enqueue(() => this.assertWorkspaceReady({ scanCursors: true }));
    }
    /** 列出当前处于回滚恢复中的楼层（标记清单 + 磁盘游标），供面板/诊断决定是否提示重置。 */
    async recoveringFloors() {
        return this.enqueue(async () => {
            const marker = await this.readRecoveryMarker();
            const reconciled = await this.reconcileRecoveryMarker();
            const floors = new Set(reconciled);
            const entries = await readdir(this.rootDir, { withFileTypes: true }).catch((error) => {
                if (error.code === 'ENOENT')
                    return [];
                throw error;
            });
            for (const entry of entries) {
                if (!entry.isDirectory() || isRolledBackDir(entry.name))
                    continue;
                const progress = await stat(join(this.rootDir, entry.name, 'rollback-progress.json')).catch((error) => {
                    if (error.code === 'ENOENT')
                        return null;
                    throw error;
                });
                if (progress) {
                    const meta = await this.readMeta(join(this.rootDir, entry.name));
                    if (!meta)
                        throw new Error(`WAL 楼层元数据缺失但存在回滚恢复游标：${entry.name}`);
                    floors.add(meta.floor);
                }
            }
            if (floors.size !== reconciled.length)
                await this.writeRecoveryFloors([...floors], marker?.bodyRoot);
            return [...floors];
        });
    }
    /**
     * 受控重置：删除本层恢复游标并注销标记，让冲突/损坏的恢复不再是永久死锁。
     * 下一次回滚会从当前磁盘状态重新回放（已还原的正文按既有「保留人工修订」语义处理），
     * 因此这不是“跳过回滚”，调用方仍必须重新执行回滚才能撤销本层。
     */
    resetRollbackCursor(floor) {
        return this.enqueue(async () => {
            const { dir } = this.floorDir(floor);
            await this.assertLogPath(dir);
            if (!(await isDir(dir)))
                throw new Error(`楼层 "${floor}" 不存在或已回滚，无法重置回滚游标`);
            await this.readFloorMeta(dir, floor);
            await this.assertLogPath(join(dir, 'rollback-progress.json'));
            await rm(join(dir, 'rollback-progress.json'), { force: true });
            await this.clearRecovering(floor);
        });
    }
    async readRecordsWithText(dir, options) {
        if (!options?.verified)
            await this.assertLogPath(join(dir, 'records.jsonl'));
        const dirKey = rootIdentity(dir);
        let text;
        try {
            text = await readFile(join(dir, 'records.jsonl'), 'utf8');
        }
        catch (err) {
            if (err.code === 'ENOENT') {
                this.evictRecordsCache(dirKey);
                return { text: '', records: [] };
            }
            throw err;
        }
        const cached = this.recordsCache.get(dirKey);
        if (cached && cached.rawText === text) {
            this.recordsCache.delete(dirKey);
            this.recordsCache.set(dirKey, cached);
            return { text, records: [...cached.records] };
        }
        const records = [];
        for (const line of text.split('\n')) {
            if (!line.trim())
                continue;
            let rec;
            try {
                rec = JSON.parse(line);
            }
            catch {
                throw new Error(`WAL 记录损坏：${dir}`);
            }
            // 序号必须从 1 连续，路径与快照编码须可原样回放；规则与 doctor 共用（walFormat）。
            const issue = recordLineIssue(rec, records.length + 1);
            if (issue)
                throw new Error(`${RECORD_ISSUE_MESSAGE[issue]}：${dir}`);
            records.push(rec);
        }
        this.rememberRecordsCache(dir, text, records);
        return { text, records: [...records] };
    }
    async readRecords(dir, options) {
        return (await this.readRecordsWithText(dir, options)).records;
    }
    /** 预检与执行共用同一套只读校验，任何坏游标都必须在修改批次中首个文件前被发现。 */
    async readRollbackProgress(dir, records, options) {
        if (!options?.verified)
            await this.assertLogPath(join(dir, 'rollback-progress.json'));
        const hash = hashWalRecords(records);
        const saved = await readFile(join(dir, 'rollback-progress.json'), 'utf8').catch((error) => {
            if (error.code === 'ENOENT')
                return null;
            throw error;
        });
        if (saved === null)
            return { hash, next: records.length - 1, restored: [], preserved: [] };
        let value;
        try {
            value = JSON.parse(saved);
        }
        catch {
            throw new Error(`WAL 回滚恢复游标损坏：${dir}`);
        }
        const checked = checkRollbackProgress(value, records, hash);
        if (!checked.ok)
            throw new Error(`${PROGRESS_ISSUE_MESSAGE[checked.reason]}：${dir}`);
        return checked.progress;
    }
    async hasRolledBackDir(dirName) {
        try {
            const names = await readdir(this.rootDir);
            return names.some((n) => isRolledBackDir(n) && baseFloorDir(n) === dirName);
        }
        catch {
            return false;
        }
    }
    // -------------------------------------------------------------------------
    // 公共方法的实际实现（均在队列内串行执行）
    // -------------------------------------------------------------------------
    async doBeginFloor(floor) {
        await this.doBeginOrResumeFloor(floor, false);
    }
    async doBeginOrResumeFloor(floor, allowResume) {
        await mkdir(this.rootDir, { recursive: true });
        const { dir } = this.floorDir(floor);
        await this.assertLogPaths([dir, ...WAL_FLOOR_MARKERS.map((marker) => join(dir, marker))]);
        if (await isDir(dir) && !(await isUnstartedDir(dir))) {
            if (allowResume) {
                const meta = await this.readFloorMeta(dir, floor, { verified: true });
                await this.assertNotRecovering(dir, { verified: true });
                await this.assertWorkspaceReady();
                await this.readRecords(dir, { verified: true });
                if (!meta.committed)
                    return 'resumed';
                throw new Error(`楼层 "${floor}" 已存在，拒绝重复开始；追加写入请显式重新打开，重新生成请先回滚`);
            }
            const meta = await this.readMeta(dir, { verified: true });
            if (meta && !meta.committed) {
                throw new Error(`楼层 "${floor}" 已存在且未提交，拒绝重复开始（防止跨会话串层）`);
            }
            // records 与 meta 两次原子替换仍有崩溃窗口；重复楼层不得清空旧镜像。
            // 已完成层的受控追加使用 reopenFloor；重生成先回滚再开层。
            throw new Error(`楼层 "${floor}" 已存在，拒绝重复开始；追加写入请显式重新打开，重新生成请先回滚`);
        }
        const [coverageRead, entries] = await Promise.all([
            this.readCoverageWithRaw(),
            readdir(this.rootDir, { withFileTypes: true }).catch((error) => {
                if (error.code === 'ENOENT')
                    return [];
                throw error;
            }),
        ]);
        const coverage = coverageRead.floors;
        // 先核对旧清单，不能在日志被清理后继续开新层。
        await this.assertCoveredFloorDirs(floor, { coverage, entries });
        // 恢复游标存在期间禁止开新层：部分撤销的正文不能被新楼层当作基线写入。
        // 这里同时兜底扫描旧版本崩溃遗留、还没有标记文件的游标（只在开层这种低频入口做）。
        await this.assertWorkspaceReady({ scanCursors: true, entries });
        await mkdir(dir, { recursive: true });
        const meta = { floor, startedAt: nextWalIsoTime(), committed: false };
        await this.writeMeta(dir, meta);
        await this.recordCoverage(meta, coverage, coverageRead.raw);
        return 'begun';
    }
    async doCommitFloor(floor) {
        await mkdir(this.rootDir, { recursive: true });
        const { dir } = this.floorDir(floor);
        await this.assertLogPaths([dir, ...WAL_FLOOR_MARKERS.map((marker) => join(dir, marker))]);
        const meta = await this.readFloorMeta(dir, floor, { verified: true });
        await this.assertNotRecovering(dir, { verified: true });
        await this.assertWorkspaceReady();
        // 提交是完成证明，不能让读取/回滚均拒绝的日志得到 committed=true。
        await this.readRecords(dir, { verified: true });
        meta.committed = true;
        meta.committedAt = nextWalIsoTime();
        delete meta.reopened;
        await this.writeMeta(dir, meta);
        // 已提交楼层不再追加记录，及时释放 records.jsonl 原文缓存。
        this.evictRecordsCache(rootIdentity(dir));
    }
    async doRollbackFloor(floor, workspaceRoot, preloaded, batchState) {
        await mkdir(this.rootDir, { recursive: true });
        const { dirName, dir } = this.floorDir(floor);
        if (!preloaded)
            await this.assertLogPath(dir);
        if (!(preloaded ? preloaded.dirExists : await isDir(dir))) {
            throw new Error((await this.hasRolledBackDir(dirName))
                ? `楼层 "${floor}" 已回滚，无法重复回滚`
                : `楼层 "${floor}" 不存在，无法回滚`);
        }
        const records = preloaded ? preloaded.records : await this.readRecords(dir);
        const bodyFs = new WorkspaceFs(workspaceRoot, null);
        const progressFile = join(dir, 'rollback-progress.json');
        const progress = preloaded
            ? {
                hash: preloaded.progress.hash,
                next: preloaded.progress.next,
                restored: [...preloaded.progress.restored],
                preserved: [...preloaded.progress.preserved],
                ...(preloaded.progress.pending ? { pending: { ...preloaded.progress.pending } } : {}),
            }
            : await this.readRollbackProgress(dir, records);
        const isFreshRollback = progress.next === records.length - 1
            && !progress.pending
            && progress.restored.length === 0
            && progress.preserved.length === 0;
        if (!isFreshRollback && batchState)
            batchState.liveOverlay = undefined;
        const nonNoopPaths = records.filter((record) => !isNoopRecord(record)).map((record) => record.path);
        const memoryPlan = preloaded && preloaded.memoryPlan !== undefined
            ? preloaded.memoryPlan
            : batchState?.liveOverlay
                ? planMemoryExpansionFromOverlay(batchState.liveOverlay, nonNoopPaths)
                : await planExpandAffectedMemories(workspaceRoot, nonNoopPaths);
        // 先登记工作区级恢复标记，再写恢复游标：标记存在期间所有外部/面板/其它楼层写入都被拒绝，
        // 恢复自身的正文替换与摘要展开经 withRecoveryWriteAccess 放行。崩溃遗留的标记会在下一次
        // 回滚重试时继续生效，完成后才注销；受控重置用 resetRollbackCursor。
        await this.markRecovering(floor, workspaceRoot);
        return await withRecoveryWriteAccess(workspaceRoot, async () => {
            // progressFile 链接已在 readRollbackProgress（及 preflightRollback）核对，此处持同一工作区锁无需逐条重验。
            let progressDirty = false;
            const checkpoint = async () => {
                await atomicWrite(progressFile, JSON.stringify(progress) + '\n');
                progressDirty = false;
            };
            // 摘要展开本身也会恢复/删除正文；先固定恢复状态，展开中断后不能再把旧 committed
            // 当成完成证明，也不能允许迟到的写入改变原日志使后续恢复游标失效。
            await checkpoint();
            // 同值快照没有撤销事实；不能仅因路径出现过就拆掉后来生成的摘要与归档来源。
            // 沿用字节级判定，兼容文本、base64 以及旧版补写 after 的日志。
            await applyExpandAffectedMemories(workspaceRoot, memoryPlan);
            if (batchState?.liveOverlay)
                simulateMemoryExpansionOnOverlay(batchState.liveOverlay, memoryPlan);
            const currentBytes = async (path) => {
                const bytes = await bodyFs.readBytes(path);
                return bytes === null ? null : Buffer.from(bytes).toString('base64');
            };
            const applyPending = async (knownCurrent) => {
                const pending = progress.pending;
                const current = knownCurrent !== undefined ? knownCurrent : await currentBytes(pending.path);
                // 崩溃可能发生在文件替换后、游标推进前。已到目标值则直接推进，避免重放较新的 before。
                if (current !== pending.to) {
                    if (current !== pending.from)
                        throw new Error(`WAL 恢复期间文件又被修改：${pending.path}`);
                    if (pending.to === null)
                        await bodyFs.delete(pending.path);
                    else
                        await bodyFs.writeBytes(pending.path, Buffer.from(pending.to, 'base64'));
                }
                if (batchState?.liveOverlay && recordPathIdentity(pending.path).startsWith('memory/')) {
                    applyMemoryFileToOverlay(batchState.liveOverlay, pending.path, pending.to === null ? null : Buffer.from(pending.to, 'base64').toString('utf8'));
                }
                progress.restored.push(pending.path);
                delete progress.pending;
                progress.next--;
                progressDirty = true;
            };
            // 恢复中断前已持久化的 pending：先完成该次替换，进度合并到下一次写入前或循环尾的 checkpoint。
            if (progress.pending)
                await applyPending();
            let templateBlocks;
            for (let i = progress.next; i >= 0; i--) {
                const rec = records[i];
                const current = await currentBytes(rec.path);
                const path = recordPathIdentity(rec.path);
                if (path === 'state/template.json')
                    templateBlocks = undefined;
                if (path.startsWith(TEMPLATE_DATA_PATH + '/') && !templateBlocks) {
                    // 手动维护可能发布新根并复用旧块；保留根时不能随后删掉它仍引用的内容。
                    // 若楼层外把根改坏导致无法解析，保守保留数据块，不在回滚中途抛错锁死工作区。
                    const references = new Set();
                    try {
                        await readTemplateDocument(bodyFs, 'state/template.json', references);
                        templateBlocks = new Set([...references].map(recordPathIdentity));
                    }
                    catch {
                        templateBlocks = 'all';
                    }
                }
                const preserveBlock = templateBlocks === 'all' ? path.startsWith(TEMPLATE_DATA_PATH + '/') : Boolean(templateBlocks?.has(path));
                const target = preserveBlock ? { restore: false } : rollbackTarget(rec, current);
                if (!target.restore) {
                    // preserved 不改动任何磁盘文件，无需逐条 fsync 游标；合并到下一次真实写前或循环尾落盘。
                    progress.preserved.push(rec.path);
                    progress.next = i - 1;
                    progressDirty = true;
                    continue;
                }
                // 严格保持「恢复游标先于正文替换持久化」：连同此前已恢复与跳过项一并落盘后再替换正文。
                progress.pending = { path: rec.path, from: current, to: target.value };
                await checkpoint();
                await applyPending(current);
            }
            // 所有记录处理完毕后落盘完成态游标（next = -1、无 pending），再进入索引重建与目录归档。
            if (progressDirty)
                await checkpoint();
            const restored = progress.restored;
            const preserved = new Set(progress.preserved);
            if (records.some((record) => recordPathIdentity(record.path).startsWith('memory/') || recordPathIdentity(record.path) === 'state/world-delta.jsonl')) {
                if (batchState?.deferIndexRebuild)
                    batchState.needsIndexRebuild = true;
                else
                    await rebuildIndex(new WorkspaceFs(workspaceRoot, null), estimateTokens);
            }
            const meta = (preloaded?.meta ? { ...preloaded.meta } : await this.readMeta(dir)) ?? { floor, startedAt: nextWalIsoTime(), committed: false };
            meta.rolledBackAt = nextWalIsoTime();
            meta.preservedPaths = [...preserved];
            await this.writeMeta(dir, meta);
            const archived = join(this.rootDir, `${dirName}${ROLLED_BACK_MARK}${timestamp()}`);
            await this.assertLogPath(dir);
            await this.assertLogPath(archived);
            const dirKey = rootIdentity(dir);
            this.metaCache.delete(dirKey);
            this.evictRecordsCache(dirKey);
            await renameWithRetry(dir, archived);
            noteWalDirMutation(this.rootDir, dir);
            noteWalDirMutation(this.rootDir, archived);
            // 只有整层改名归档后才注销恢复标记；中途失败保留标记，重试仍受同一屏障保护。
            await this.clearRecovering(floor, workspaceRoot);
            return restored;
        });
    }
    /** 整批先校验；不能在撤销较新楼层后才发现较旧日志损坏。 */
    async preflightRollback(floors, workspaceRoot) {
        const bodyFs = new WorkspaceFs(workspaceRoot, null);
        const logRelative = relative(workspaceRoot, this.rootDir);
        // 正常剧情日志在工作区内，要连同内部父路径一起检查；独立日志根仍遵守自己的显式边界。
        if (!isAbsolute(logRelative) && !logRelative.split(/[/\\]/).includes('..'))
            await bodyFs.assertSafePath(logRelative);
        await this.assertLogPath();
        const directories = await readdir(this.rootDir, { withFileTypes: true }).catch((error) => {
            if (error.code === 'ENOENT')
                return [];
            throw error;
        });
        // 后继依赖预检也会读未选中日志，所有可见楼层标记都必须在第一次日志读取前拒绝链接。
        const logTargets = [];
        for (const directory of directories) {
            if (!directory.isDirectory() && !directory.isSymbolicLink())
                continue;
            const floorDir = join(this.rootDir, directory.name);
            logTargets.push(floorDir);
            for (const marker of WAL_FLOOR_MARKERS)
                logTargets.push(join(floorDir, marker));
        }
        if (logTargets.length)
            await this.assertLogPaths(logTargets);
        const verifiedFloorDirs = new Set(directories.filter((d) => d.isDirectory()).map((d) => rootIdentity(join(this.rootDir, d.name))));
        const lastStep = new Map(floors.map((floor, index) => [floor, index]));
        const changesByPath = new Map();
        const targetLoaded = new Map();
        const knownMetasByDir = new Map();
        const uncheckedBodyPaths = new Set();
        let hasNullStartedAt = false;
        let minStartedAt = Infinity;
        let maxStep = -1;
        let expandsMemory = false;
        let rebuildsIndex = false;
        const stepMinStartedAt = new Array(floors.length);
        for (let index = 0; index < floors.length; index++) {
            const floor = floors[index];
            if (lastStep.get(floor) !== index)
                continue;
            const { dir } = this.floorDir(floor);
            const dirKey = rootIdentity(dir);
            const verified = verifiedFloorDirs.has(dirKey);
            // 净化目录名不是楼层身份：不同原始 id 可能共用同一目录名。
            // 必须在整批开始前核对元数据，不能撤销到另一个楼层或等较新楼层已恢复才发现冲突。
            const dirExists = verified || await isDir(dir);
            let meta = null;
            if (dirExists) {
                const probeMeta = await this.readMeta(dir, { verified });
                if (probeMeta !== null) {
                    if (probeMeta.floor !== floor)
                        throw new Error(`WAL 楼层元数据不存在或不匹配：${floor}`);
                    meta = probeMeta;
                    knownMetasByDir.set(dirKey, meta);
                }
                else if (!(await isUnstartedDir(dir))) {
                    throw new Error(`WAL 楼层元数据不存在或不匹配：${floor}`);
                }
            }
            const records = await this.readRecords(dir, { verified });
            const progress = await this.readRollbackProgress(dir, records, { verified });
            targetLoaded.set(floor, { dirExists, meta, records, progress });
            const startedAt = meta ? Date.parse(meta.startedAt) : null;
            const step = index;
            for (const rec of records) {
                uncheckedBodyPaths.add(rec.path);
                const path = recordPathIdentity(rec.path);
                expandsMemory ||= path.startsWith('memory/');
                rebuildsIndex ||= path.startsWith('memory/') || path === 'state/world-delta.jsonl';
                if (!isNoopRecord(rec) && 'after' in rec) {
                    if (startedAt === null || !Number.isFinite(startedAt)) {
                        hasNullStartedAt = true;
                        stepMinStartedAt[step] = null;
                    }
                    else {
                        if (startedAt < minStartedAt)
                            minStartedAt = startedAt;
                        const cur = stepMinStartedAt[step];
                        if (cur === undefined || (cur !== null && startedAt < cur))
                            stepMinStartedAt[step] = startedAt;
                    }
                    if (step > maxStep)
                        maxStep = step;
                    const bucket = changesByPath.get(path) ?? [];
                    bucket.push({ rec, startedAt, step, afterBytes: path === 'state/world-delta.jsonl' ? null : snapshotBytes(rec, 'after') });
                    changesByPath.set(path, bucket);
                }
            }
        }
        const suffixMinStartedAt = new Array(floors.length).fill(Infinity);
        let runningMin = Infinity;
        for (let s = floors.length - 1; s >= 0; s--) {
            suffixMinStartedAt[s] = runningMin;
            const v = stepMinStartedAt[s];
            if (v === null)
                runningMin = null;
            else if (v !== undefined && runningMin !== null && v < runningMin)
                runningMin = v;
        }
        if (uncheckedBodyPaths.size)
            await bodyFs.assertSafePaths(uncheckedBodyPaths);
        // 摘要展开与索引重建读写记录外的路径；整批准备时检查，不能等较新楼层已恢复才失败。
        if (rebuildsIndex) {
            await bodyFs.list('memory', { recursive: expandsMemory, rejectLinks: true });
            await bodyFs.assertSafePaths(['state/world-delta.jsonl', 'journal.md', 'index.json']);
        }
        const listedFloors = await this.doListFloors({ markersVerified: true, knownMetasByDir });
        if (changesByPath.size > 0) {
            // 后继写入以被撤销记录的写后内容为写前快照；null 也代表删除后的状态，重建文件同样依赖它。
            // 只有已在目标楼层开始前完成的旧楼层才能排除。
            // 旧共享工作区的会话可能交错：较早开始的楼层仍会较晚写入，重新打开的完成楼层也会追加写入。
            // 不能单凭 startedAt 排除它们，否则之后撤销该楼层时会复活已经撤销的事实。
            // 已更早完成楼层的同值 before 不是依赖：轮到它时恢复的正是它自己的 before。
            // 每轮重写相同定时器、标志位来回切换的普通剧情都会让旧楼层出现同值 before，若不分先后，
            // 第三层起就再也无法只重生成最新楼层。
            for (const floor of listedFloors) {
                if (floor.rolledBack)
                    continue;
                const otherStep = lastStep.get(floor.floor);
                if (otherStep !== undefined && otherStep >= maxStep)
                    continue;
                const cachedTarget = targetLoaded.get(floor.floor);
                const dir = join(this.rootDir, sanitizeFloor(floor.floor));
                const dirKey = rootIdentity(dir);
                const verified = verifiedFloorDirs.has(dirKey);
                const meta = cachedTarget ? cachedTarget.meta : (knownMetasByDir.get(dirKey) ?? await this.readMeta(dir, { verified }));
                const completedAt = meta?.committed && meta.committedAt ? Date.parse(meta.committedAt) : NaN;
                if (otherStep === undefined) {
                    if (!hasNullStartedAt && Number.isFinite(completedAt) && completedAt < minStartedAt)
                        continue;
                }
                else if (Number.isFinite(completedAt)) {
                    const afterMin = suffixMinStartedAt[otherStep];
                    if (afterMin !== null && afterMin !== undefined && completedAt < afterMin)
                        continue;
                }
                const otherStartedAt = meta ? Date.parse(meta.startedAt) : NaN;
                const records = cachedTarget ? cachedTarget.records : await this.readRecords(dir, { verified });
                for (const rec of records) {
                    if (isNoopRecord(rec))
                        continue;
                    const recPath = recordPathIdentity(rec.path);
                    const candidates = changesByPath.get(recPath);
                    if (!candidates)
                        continue;
                    const isWorldDelta = recPath === 'state/world-delta.jsonl';
                    const recBeforeBytes = isWorldDelta ? null : snapshotBytes(rec, 'before');
                    if (candidates.some(({ rec: change, startedAt, step, afterBytes }) => (otherStep === undefined || otherStep < step)
                        && (startedAt === null
                            || (Number.isFinite(completedAt)
                                ? completedAt >= startedAt
                                : otherStep === undefined || !Number.isFinite(otherStartedAt) || otherStartedAt >= startedAt))
                        && (isWorldDelta ? deltaChangesDependOn(change, rec) : recBeforeBytes === afterBytes))) {
                        throw new Error(`WAL 存在未撤销的后继依赖：${floor.floor}（${rec.path}）；请从最新楼层依次回退`);
                    }
                }
            }
        }
        // 整批所有触及记忆目录的楼层都必须在第一次磁盘修改前完成归并谱系预检（含跨楼层推演），
        // 防止较新楼层触及 memory/* 后跳过旧楼层检验，导致半批不可逆回滚。
        const anyTouchesMemory = floors.some((floor) => {
            const entry = targetLoaded.get(floor);
            return Boolean(entry?.dirExists && entry.records.some((record) => !isNoopRecord(record) && recordPathIdentity(record.path).startsWith('memory/')));
        });
        let liveOverlay;
        if (anyTouchesMemory) {
            const overlay = await loadMemoryRollbackOverlay(workspaceRoot);
            liveOverlay = cloneMemoryRollbackOverlay(overlay);
            let newerTouchedMemory = false;
            for (let i = floors.length - 1; i >= 0; i--) {
                const floor = floors[i];
                if (lastStep.get(floor) !== i)
                    continue;
                const entry = targetLoaded.get(floor);
                if (!entry || !entry.dirExists)
                    continue;
                const nonNoop = entry.records.filter((record) => !isNoopRecord(record));
                const touchesMemory = nonNoop.some((record) => recordPathIdentity(record.path).startsWith('memory/'));
                const plan = planMemoryExpansionFromOverlay(overlay, nonNoop.map((record) => record.path));
                if (!newerTouchedMemory)
                    entry.memoryPlan = plan;
                simulateMemoryExpansionOnOverlay(overlay, plan);
                for (let j = nonNoop.length - 1; j >= 0; j--) {
                    const rec = nonNoop[j];
                    if (!recordPathIdentity(rec.path).startsWith('memory/'))
                        continue;
                    const currentText = readMemoryFileFromOverlay(overlay, rec.path);
                    // rollbackTarget 比较与返回的是 base64 编码字节；overlay 保存 UTF-8 原文，推演前后须双向转换。
                    const currentBase64 = currentText === null ? null : Buffer.from(currentText, 'utf8').toString('base64');
                    const outcome = rollbackTarget(rec, currentBase64);
                    if (outcome.restore) {
                        applyMemoryFileToOverlay(overlay, rec.path, outcome.value === null ? null : Buffer.from(outcome.value, 'base64').toString('utf8'));
                    }
                }
                if (touchesMemory)
                    newerTouchedMemory = true;
            }
        }
        return { targetLoaded, liveOverlay };
    }
    /** 校验全部已回滚 WAL 目录的元数据、记录行与完成态游标，防止导入或导出受损历史污染 doctor/backup。 */
    validateRolledBackFloors() {
        return this.enqueue(async () => {
            const entries = await readdir(this.rootDir, { withFileTypes: true }).catch((error) => {
                if (error.code === 'ENOENT')
                    return [];
                throw error;
            });
            const rolledBack = entries.filter((entry) => entry.isDirectory() && isRolledBackDir(entry.name));
            if (rolledBack.length) {
                const logTargets = [];
                for (const entry of rolledBack) {
                    const dir = join(this.rootDir, entry.name);
                    logTargets.push(dir);
                    for (const marker of WAL_FLOOR_MARKERS)
                        logTargets.push(join(dir, marker));
                }
                await this.assertLogPaths(logTargets);
            }
            for (const entry of rolledBack) {
                const dir = join(this.rootDir, entry.name);
                const baseName = baseFloorDir(entry.name);
                const meta = await this.readMeta(dir, { verified: true });
                if (!meta || !isValidWalFloorDir(baseName) || sanitizeFloor(meta.floor) !== baseName
                    || typeof meta.rolledBackAt !== 'string' || !Number.isFinite(Date.parse(meta.rolledBackAt))) {
                    throw new Error(`已回滚 WAL 楼层元数据损坏：${entry.name}`);
                }
                const records = await this.readRecords(dir, { verified: true });
                const progressPath = join(dir, 'rollback-progress.json');
                let rawProgress = null;
                try {
                    rawProgress = await readFile(progressPath, 'utf8');
                }
                catch (error) {
                    if (error.code !== 'ENOENT')
                        throw error;
                }
                if (rawProgress === null) {
                    if (records.length > 0)
                        throw new Error(`已回滚 WAL 缺少完成游标：${entry.name}`);
                    continue;
                }
                let parsed;
                try {
                    parsed = JSON.parse(rawProgress);
                }
                catch {
                    throw new Error(`已回滚 WAL 恢复游标损坏：${entry.name}`);
                }
                const hash = hashWalRecords(records);
                const checked = checkRollbackProgress(parsed, records, hash);
                if (!checked.ok || checked.progress.next !== -1 || checked.progress.pending) {
                    throw new Error(`已回滚 WAL 恢复游标未完成或损坏：${entry.name}`);
                }
            }
        });
    }
    async doRollbackAfter(floors, workspaceRoot) {
        const { targetLoaded: preloaded, liveOverlay } = await this.preflightRollback(floors, workspaceRoot);
        await mkdir(this.rootDir, { recursive: true });
        const restored = [];
        const skipped = [];
        const seen = new Set();
        const batchState = {
            liveOverlay,
            deferIndexRebuild: true,
            needsIndexRebuild: false,
        };
        try {
            for (let i = floors.length - 1; i >= 0; i--) {
                const floor = floors[i];
                const cached = !seen.has(floor) ? preloaded.get(floor) : undefined;
                seen.add(floor);
                if (!(cached ? cached.dirExists : await isDir(join(this.rootDir, sanitizeFloor(floor))))) {
                    skipped.push(floor); // 已不存在（含已回滚）的楼层跳过
                    continue;
                }
                restored.push(...(await this.doRollbackFloor(floor, workspaceRoot, cached, batchState)));
            }
        }
        finally {
            if (batchState.needsIndexRebuild) {
                await withRecoveryWriteAccess(workspaceRoot, () => rebuildIndex(new WorkspaceFs(workspaceRoot, null), estimateTokens));
            }
        }
        return { restored, skipped };
    }
    async doListFloors(options) {
        await mkdir(this.rootDir, { recursive: true });
        // 崩溃可能落在「回滚已改名归档、标记还没注销」之间；列举是恢复流程的固定入口，顺手清掉失效标记，
        // 否则残留的标记会一直挡住后续写入与分支。
        if (await this.hasRecoveryMarkerFile())
            await this.reconcileRecoveryMarker();
        const entries = await readdir(this.rootDir, { withFileTypes: true });
        if (!options?.markersVerified) {
            const logTargets = [];
            for (const entry of entries) {
                if (!entry.isDirectory() && !entry.isSymbolicLink())
                    continue;
                const dir = join(this.rootDir, entry.name);
                logTargets.push(dir);
                if (entry.isDirectory())
                    for (const marker of WAL_FLOOR_MARKERS)
                        logTargets.push(join(dir, marker));
            }
            if (logTargets.length)
                await this.assertLogPaths(logTargets);
        }
        const floorEntries = entries.filter((entry) => entry.isDirectory());
        const floorRows = await mapBounded(floorEntries, async (entry) => {
            const dir = join(this.rootDir, entry.name);
            const dirKey = rootIdentity(dir);
            const rolledBack = isRolledBackDir(entry.name);
            let meta = options?.knownMetasByDir?.get(dirKey) ?? null;
            if (!meta) {
                meta = await this.readMeta(dir, { verified: true, cacheRolledBack: rolledBack });
                if (!meta && (await isUnstartedDir(dir)))
                    return null;
            }
            if (meta)
                options?.knownMetasByDir?.set(dirKey, meta);
            if (!meta || sanitizeFloor(meta.floor) !== baseFloorDir(entry.name))
                throw new Error(`WAL 元数据缺失或目录不匹配：${entry.name}`);
            return {
                floor: meta.floor,
                committed: meta.committed,
                startedAt: meta.startedAt,
                rolledBack,
                ...(meta.reopened ? { reopened: true } : {}),
            };
        });
        const floors = floorRows.filter((row) => row !== null);
        floors.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
        // 同一 id 重生成后仍可能有旧回滚副本；清单还须匹配开始时间，不能拿旧副本充当当前日志。
        const identity = (floor) => JSON.stringify([floor.floor, floor.startedAt]);
        const present = new Set(floors.map(identity));
        for (const floor of await this.readCoverage() ?? [])
            if (!present.has(identity(floor)))
                throw new Error(`WAL 楼层缺失：${floor.floor}；请恢复完整日志，不能继续回退或分支`);
        return floors;
    }
    async doPrune(options) {
        const keepDays = options.keepRolledBackDays ?? 7;
        let entries;
        try {
            entries = await readdir(this.rootDir, { withFileTypes: true });
        }
        catch (err) {
            if (err.code === 'ENOENT')
                return 0;
            throw err;
        }
        const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
        const rolledBack = entries.filter((entry) => entry.isDirectory() && isRolledBackDir(entry.name));
        if (rolledBack.length) {
            const logTargets = [];
            for (const entry of rolledBack) {
                const dir = join(this.rootDir, entry.name);
                logTargets.push(dir, join(dir, 'meta.json'));
            }
            await this.assertLogPaths(logTargets);
        }
        const expired = [];
        for (const entry of rolledBack) {
            const dir = join(this.rootDir, entry.name);
            const meta = await this.readMeta(dir, { verified: true, cacheRolledBack: true });
            let rolledBackAt = meta?.rolledBackAt ? Date.parse(meta.rolledBackAt) : Number.NaN;
            if (Number.isNaN(rolledBackAt))
                rolledBackAt = (await stat(dir)).mtimeMs; // 元数据缺失时退回目录 mtime
            if (rolledBackAt < cutoff)
                expired.push(dir);
        }
        if (expired.length === 0)
            return 0;
        // 先从已有清单移除已完成回滚的楼层，再清理调试副本；中断也不会留下假缺失，无过期项时不扫描或创建清单。
        if (this.hasCoverage && await this.readCoverage() !== null) {
            await this.writeCoverage(await this.doListFloors());
        }
        for (const dir of expired) {
            const dirKey = rootIdentity(dir);
            this.metaCache.delete(dirKey);
            this.evictRecordsCache(dirKey);
            await rm(dir, { recursive: true, force: true });
            noteWalDirMutation(this.rootDir, dir);
        }
        return expired.length;
    }
}
