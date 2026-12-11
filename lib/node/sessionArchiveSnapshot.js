/** 会话迁移快照：锁住绑定、共享资产和剧情，读取宿主持久历史及其附件，并复核历史未变化。 */
import { join } from 'node:path';
import { SessionId } from '@deepseek-ai/dsh-session';
import { materializeCreateHeader } from '@deepseek-ai/dsh-session-persistence';
import { WorkspaceFs } from '../state/workspaceFs.js';
import { readStory, storyRoot } from '../state/story.js';
import { withWorkspaceLock } from '../state/workspaceLock.js';
import { BackupError, boundedBytes } from './backupFiles.js';
import { sessionAttachmentReferences } from './sessionArchiveAttachments.js';
import { archiveFile, isOsJunkPath, sealSessionArchive, SESSION_ARCHIVE_MAX_BYTES, SESSION_ARCHIVE_MAX_FILES, SESSION_ARCHIVE_MAX_JSON_BYTES, validArchiveFilePath } from './sessionArchiveFormat.js';
import { assertArchiveWalComplete, assertWalLineageComplete } from './sessionArchiveWal.js';
import { readHostForkIdentity } from './hostForkIdentity.js';
import { legacySessionStore } from './detachedSession.js';
export class BoundedSessionParentMap extends Map {
    maxEntries;
    constructor(maxEntries = 1024) {
        super();
        this.maxEntries = maxEntries;
    }
    set(key, value) {
        if (this.size >= this.maxEntries && !this.has(key)) {
            const firstKey = this.keys().next().value;
            if (firstKey !== undefined)
                this.delete(firstKey);
        }
        return super.set(key, value);
    }
}
export const forkedSessionParents = new BoundedSessionParentMap(1024);
let installedForkTracking = false;
export function installSessionForkTracking() {
    if (installedForkTracking)
        return;
    installedForkTracking = true;
    const prototype = legacySessionStore?.prototype;
    if (typeof prototype?.fork === 'function') {
        const origFork = prototype.fork;
        prototype.fork = function (source, boundary, childSessionId) {
            let rawParentId;
            try {
                const liveSource = this._resolveForkSource?.(source);
                rawParentId = liveSource?.id ?? (typeof source === 'string' ? source : source?.id);
            }
            catch {
                rawParentId = typeof source === 'string' ? source : source?.id;
            }
            const parentId = rawParentId ? SessionId(rawParentId) : undefined;
            const child = origFork.call(this, source, boundary, childSessionId);
            if (child && parentId)
                forkedSessionParents.set(child.id, parentId);
            return child;
        };
    }
}
installSessionForkTracking();
function hasOpenTurn(events) {
    const open = new Set();
    for (const event of events) {
        if (event.type === 'turn/start')
            open.add(event.data.turn);
        else if (event.type === 'turn/end')
            open.delete(event.data.turn);
    }
    return open.size > 0;
}
/** 合并会话头、同进程追踪和已校验的插件来源；明确解绑后的记录不能再次推断继承。 */
export async function resolveLegacyForkParent(paths, child) {
    const saved = paths ? await readHostForkIdentity(paths, child) : null;
    if (saved?.skipped)
        return undefined;
    const header = child.header.parentSession, tracked = forkedSessionParents.get(child.id);
    if ((header && tracked && header !== tracked) || (saved?.parentId && (header ?? tracked) && saved.parentId !== (header ?? tracked))) {
        throw new Error('分支来源身份不一致，无法恢复 WAL 继承关系');
    }
    return header ?? tracked ?? saved?.parentId ?? undefined;
}
/** seed 中最大的 turn/start（或开场白 turn 0）；空前缀表示没有继承源会话楼层。 */
export function inheritedThroughTurn(seed) {
    let max = null;
    for (const event of seed) {
        if (event.type !== 'turn/start' && !(event.type === 'assistant/message' && event.data.turn === 0))
            continue;
        const turn = event.data.turn;
        if (typeof turn === 'number' && Number.isSafeInteger(turn) && turn >= 0)
            max = Math.max(max ?? turn, turn);
    }
    return max;
}
/** 旧分支未保存 WAL 世系时，从真实祖先的持久化继承边界重建；缺失祖先不能猜测。 */
export async function deriveLegacyLineage(persistence, root, paths) {
    const reverse = [], seen = new Set([root.header.id]);
    let child = root, maxTurn = Number.POSITIVE_INFINITY;
    while (true) {
        const parentId = await resolveLegacyForkParent(paths, { id: child.header.id, header: child.header,
            inheritedEventCount: child.inheritedEventCount, snapshotEvents: () => child.events });
        if (!parentId)
            break;
        if (seen.has(parentId))
            throw new Error('会话祖先关系循环，不能导出');
        seen.add(parentId);
        const inheritedTurn = inheritedThroughTurn(child.events.slice(0, child.inheritedEventCount));
        if (inheritedTurn === null)
            break;
        maxTurn = Math.min(maxTurn, inheritedTurn);
        reverse.push({ sessionId: parentId, throughTurn: maxTurn });
        const handle = await persistence.open(parentId, 'read');
        try {
            const read = await handle.read();
            child = { header: handle.header, inheritedEventCount: handle.inheritedEventCount, events: [...read.events] };
        }
        finally {
            await handle.close();
        }
    }
    return reverse.reverse();
}
/** 导出期间拒绝正在生成或未完成的轮次；返回的是校验过的、无兄弟剧情的完整快照。 */
export async function snapshotSessionArchive(ctx, state, sessionId) {
    if (!sessionId || sessionId.length > 256)
        throw new Error('会话 ID 无效');
    await state.waitForSessionTasks(sessionId);
    const initial = await state.loadBinding(sessionId, true);
    if (!initial?.storyId)
        throw new Error('会话尚未绑定剧情');
    const cardRoot = join(state.paths.characters, initial.cardId);
    const story = storyRoot(cardRoot, initial.storyId);
    // 与剧情编辑、工具写入一致，先锁剧情再锁绑定；反序会与持剧情锁的写入互相等待。
    return withWorkspaceLock(story, () => withWorkspaceLock(state.paths.sessions, () => withWorkspaceLock(cardRoot, () => withWorkspaceLock(state.paths.root, async () => {
        const binding = await state.loadBindingUnwaited(sessionId, true);
        if (!binding?.storyId || binding.cardId !== initial.cardId || binding.storyId !== initial.storyId)
            throw new Error('导出期间剧情绑定已变化');
        if ((await readStory(cardRoot, binding.storyId)).sessionId !== sessionId)
            throw new Error('剧情不属于此会话');
        const workspace = await state.storyWorkspace(binding.cardId, binding.storyId);
        await assertArchiveWalComplete(workspace.wal);
        if (state.openFloors.has(sessionId))
            throw new Error('生成进行中，不能导出会话');
        const persistence = ctx.get('sessionPersistence');
        if (!persistence)
            throw new Error('宿主未提供会话持久化服务');
        const live = ctx.sessions.get(sessionId);
        if (live)
            await ctx.sessions.flush(live);
        const handle = await persistence.open(sessionId, 'read');
        let session;
        try {
            const read = await handle.read();
            session = { header: handle.header, inheritedEventCount: handle.inheritedEventCount, events: [...read.events] };
        }
        finally {
            await handle.close();
        }
        const history = JSON.stringify(session.events);
        if (session.header.id !== sessionId || hasOpenTurn(session.events) || state.openFloors.has(sessionId)
            || (live && JSON.stringify(live.snapshotEvents()) !== history))
            throw new Error('会话正在生成或历史尚未稳定，请稍后重试');
        // 先核对可迁移数量与路径合法性，再读取正文和附件；跳过常见 OS 杂项文件，不能在全部编码完之后把超限误报为文件损坏。
        const cardFs = new WorkspaceFs(cardRoot, null);
        const cardPaths = ['card.json', ...(await cardFs.exists('card.png') ? ['card.png'] : []),
            ...(await cardFs.list('assets', { rejectLinks: true })).map(path => `assets/${path}`)
                .filter(path => path.toLowerCase() !== 'assets/chat-lorebook.json' && !isOsJunkPath(path))];
        const storyFs = new WorkspaceFs(story, null);
        const storyPaths = (await storyFs.list('', { rejectLinks: true })).filter(path => !isOsJunkPath(path));
        const invalidCardPath = cardPaths.find(path => !validArchiveFilePath('card', path));
        if (invalidCardPath)
            throw new Error(`角色目录包含无法迁移的非标准文件：${invalidCardPath}`);
        const invalidStoryPath = storyPaths.find(path => !validArchiveFilePath('story', path));
        if (invalidStoryPath)
            throw new Error(`剧情目录包含无法迁移的非标准文件：${invalidStoryPath}`);
        const globalPaths = await state.sessionArchiveAssetPaths(binding);
        if (cardPaths.length + storyPaths.length + globalPaths.length > SESSION_ARCHIVE_MAX_FILES) {
            throw new Error(`会话迁移文件数量超过 ${SESSION_ARCHIVE_MAX_FILES} 个上限，请使用全量备份`);
        }
        if (binding.presetId && !(await state.loadPreset(binding.presetId, true)))
            throw new Error('会话引用的预设无效，无法导出');
        for (const path of globalPaths) {
            if (path.startsWith('library/lorebooks/') && path.endsWith('.json')) {
                await state.loadLorebookEntries(path.slice('library/lorebooks/'.length, -'.json'.length), 'global');
            }
        }
        if (globalPaths.includes('regex/rules.json'))
            await state.getRegexRulesSnapshot();
        if (globalPaths.includes('library/helper-scripts.json'))
            await state.getHelperScriptLibrary({ type: 'global' });
        const refs = sessionAttachmentReferences(session.events);
        if (refs.images.size + refs.files.size > SESSION_ARCHIVE_MAX_FILES) {
            throw new Error(`会话迁移附件数量超过 ${SESSION_ARCHIVE_MAX_FILES} 个上限，请使用全量备份`);
        }
        const initialEnvelopeBytes = Buffer.byteLength(JSON.stringify({ binding, session }));
        let remaining = SESSION_ARCHIVE_MAX_BYTES - initialEnvelopeBytes;
        if (remaining < 0)
            throw new Error('会话迁移文件超过大小上限（128 MiB），请使用全量备份');
        const files = [];
        const dirCheck = { boundary: state.paths.root, verified: new Set() };
        const add = async (area, root, path) => {
            if (remaining < 0)
                throw new Error('会话迁移文件超过大小上限（128 MiB），请使用全量备份');
            let bytes;
            try {
                bytes = await boundedBytes(join(root, ...path.split('/')), remaining, dirCheck);
            }
            catch (error) {
                if (error instanceof BackupError) {
                    if (error.code === 'SIZE_LIMIT')
                        throw new Error('会话迁移文件超过大小上限（128 MiB），请使用全量备份', { cause: error });
                    if (error.code === 'LINK_NOT_ALLOWED')
                        throw new Error('会话迁移不支持链接文件，请先清理链接后重试', { cause: error });
                    if (error.code === 'SOURCE_CHANGED')
                        throw new Error('导出期间会话文件发生变化，请稍后重试', { cause: error });
                }
                throw error;
            }
            remaining -= bytes.length;
            files.push(archiveFile(area, path, bytes));
        };
        for (const path of cardPaths)
            await add('card', cardRoot, path);
        for (const path of storyPaths)
            await add('story', story, path);
        for (const path of globalPaths)
            await add('global', state.paths.root, path);
        const attachments = [];
        const store = ctx.get('attachments');
        if ((refs.images.size || refs.files.size) && !store)
            throw new Error('宿主附件服务不可用');
        for (const ref of refs.images.values()) {
            if (ref.bytes > remaining)
                throw new Error('会话迁移文件超过大小上限（128 MiB），请使用全量备份');
            const image = await store.readImage(ref);
            if (image.data.byteLength > remaining)
                throw new Error('会话迁移文件超过大小上限（128 MiB），请使用全量备份');
            remaining -= image.data.byteLength;
            attachments.push({ kind: 'image', ref, data: Buffer.from(image.data).toString('base64') });
        }
        for (const ref of refs.files.values()) {
            if (ref.bytes > remaining)
                throw new Error('会话迁移文件超过大小上限（128 MiB），请使用全量备份');
            const chunks = [];
            let bytes = 0;
            for await (const chunk of store.readFileStream(ref)) {
                bytes += chunk.byteLength;
                if (bytes > remaining || bytes > ref.bytes)
                    throw new Error('附件超过迁移大小上限（128 MiB），请使用全量备份');
                chunks.push(chunk);
            }
            remaining -= bytes;
            attachments.push({ kind: 'file', ref, data: Buffer.concat(chunks, bytes).toString('base64') });
        }
        const derived = binding.walLineage === undefined && (session.header.parentSession || session.header.isSeeded || forkedSessionParents.has(session.header.id))
            ? await deriveLegacyLineage(persistence, session, state.paths) : undefined;
        // undefined 表示“尚未确认世系”，空数组表示“确认没有祖先”；不能把推导失败固化成空世系，
        // 否则后续 inferLiveWalLineage 会跳过 header.parentSession / host identity 的恢复。
        const preservedBinding = derived && derived.length > 0 ? { ...binding, walLineage: derived } : binding;
        const activeFloors = (await workspace.wal.listFloors()).filter(floor => !floor.rolledBack).map(floor => floor.floor);
        assertWalLineageComplete(activeFloors, preservedBinding, sessionId);
        const finalEnvelopeBytes = Buffer.byteLength(JSON.stringify({
            binding: preservedBinding,
            session: { header: materializeCreateHeader(session.header), inheritedEventCount: session.inheritedEventCount, events: session.events },
        }));
        if (remaining - (finalEnvelopeBytes - initialEnvelopeBytes) < 0) {
            throw new Error('会话迁移文件超过大小上限（128 MiB），请使用全量备份');
        }
        const archive = sealSessionArchive({ format: 'dsh-tavern-session', version: 1, binding: preservedBinding, session, files, attachments });
        if (Buffer.byteLength(JSON.stringify(archive)) > SESSION_ARCHIVE_MAX_JSON_BYTES)
            throw new Error('会话迁移文件超过 JSON 大小上限（192 MiB），请使用全量备份');
        if (!live) {
            const fresh = await persistence.open(sessionId, 'read');
            try {
                if (JSON.stringify((await fresh.read()).events) !== history)
                    throw new Error('导出期间会话历史已变化');
            }
            finally {
                await fresh.close();
            }
        }
        // 祖先读取也可能等待磁盘；所有异步工作结束后再复核，避免最后阶段悄悄导出陈旧历史。
        const current = ctx.sessions.get(sessionId);
        if (state.openFloors.has(sessionId) || current !== live || (live && JSON.stringify(live.snapshotEvents()) !== history))
            throw new Error('导出期间会话历史已变化');
        return archive;
    }))));
}
