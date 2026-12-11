/** 会话迁移导入：预检冲突并准备独立剧情，持久化可重试标记后发布，绝不覆盖已有会话或共享资产。 */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { SessionLogOffset } from '@deepseek-ai/dsh-session';
import { WorkspaceFs } from '../state/workspaceFs.js';
import { Wal } from '../state/wal.js';
import { storyRoot } from '../state/story.js';
import { CHARACTER_ARCHIVE_FILE, loadCharacter } from '../state/workspace.js';
import { withWorkspaceLock } from '../state/workspaceLock.js';
import { atomicWrite, sweepOrphanTemps } from '../state/atomicWrite.js';
import { renameWithRetry } from '../state/rename.js';
import { closeLedger } from '../state/writeLedger.js';
import { assertBindingFileIdentity, loadBinding, saveBinding } from './bindings.js';
import { sessionFile } from './paths.js';
import { assertDirectory, BackupError, boundedBytes, boundedJson } from './backupFiles.js';
import { sessionArchiveMarkerPath } from './sessionArchiveMarker.js';
import { assertArchiveWalComplete, assertWalLineageComplete } from './sessionArchiveWal.js';
import { isOsJunkPath, parseSessionArchive, SESSION_ARCHIVE_MAX_BYTES } from './sessionArchiveFormat.js';
import { CharacterArchivedError, TavernState } from './state.js';
import { validateArchiveLog } from './detachedSession.js';
const GLOBAL_COLLECTION_PATHS = new Set(['regex/rules.json', 'library/helper-scripts.json']);
async function present(path) {
    try {
        await lstat(path);
        return true;
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return false;
        throw error;
    }
}
function bytes(file) { return Buffer.from(file.data, 'base64'); }
function assetCategoryLabel(path) {
    const lower = path.toLowerCase();
    if (lower.startsWith('library/presets/'))
        return '预设';
    if (lower.startsWith('library/lorebooks/'))
        return '世界书';
    if (lower.startsWith('personas/'))
        return '用户人设';
    if (lower === 'regex/rules.json')
        return '全局正则规则';
    if (lower === 'library/helper-scripts.json')
        return '全局脚本库';
    return '共享资产';
}
function assetCategorySummary(paths) {
    return [...new Set(paths.map(assetCategoryLabel))].join('、');
}
function isEmptyGlobalCollectionFile(file) {
    if (!GLOBAL_COLLECTION_PATHS.has(file.path))
        return false;
    try {
        const parsed = JSON.parse(bytes(file).toString('utf8'));
        return Array.isArray(parsed) && parsed.length === 0;
    }
    catch {
        return false;
    }
}
/** 脱敏提取底层中断原因：折叠换行、剥离带引号及无引号（含空格）的绝对路径与句柄细节，并限制长度。 */
function summarizeImportError(error) {
    const err = error instanceof Error ? error : null;
    const code = err && typeof err.code === 'string'
        ? err.code
        : null;
    const raw = err ? err.message : typeof error === 'string' ? error : '';
    const replaceUnquotedPath = (match) => {
        const trimmed = match.replace(/\s+$/, '');
        return `<path>${match.slice(trimmed.length)}`;
    };
    const cleaned = raw
        .replace(/(['"`])(?:[A-Za-z]:[\\/]|\\\\|\/(?:[^'"`\r\n/]+\/))[^'"`\r\n]*\1/g, '$1<path>$1')
        .replace(/[A-Za-z]:[\\/](?:(?! -> )[^\r\n'"`,;()[\]{}:\u3000-\u9fff\uff00-\uffef])*/g, replaceUnquotedPath)
        .replace(/\\\\(?:(?! -> )[^\r\n'"`,;()[\]{}:\u3000-\u9fff\uff00-\uffef])+/g, replaceUnquotedPath)
        .replace(/(^|[\s'"`(,:])(\/(?:[^\r\n'"`,;()[\]{}:/\u3000-\u9fff\uff00-\uffef]+\/)+(?:(?! -> )[^\r\n'"`,;()[\]{}:\u3000-\u9fff\uff00-\uffef])*)/g, (_, lead, path) => `${lead}${replaceUnquotedPath(path)}`)
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const prefix = code && !cleaned.includes(code) ? `${code}: ` : '';
    const combined = `${prefix}${cleaned}`.trim();
    if (!combined)
        return code ?? '';
    return combined.length > 160 ? `${combined.slice(0, 159)}…` : combined;
}
async function sameFile(root, file, dirCheck) {
    try {
        return (await boundedBytes(join(root, ...file.path.split('/')), SESSION_ARCHIVE_MAX_BYTES, dirCheck)).equals(bytes(file));
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return false;
        if (error instanceof BackupError && error.code === 'SIZE_LIMIT')
            return false;
        throw error;
    }
}
async function writeFiles(root, files) {
    const fs = new WorkspaceFs(root, null);
    for (const file of files) {
        const slash = file.path.lastIndexOf('/');
        if (slash !== -1)
            await fs.ensureDir(file.path.slice(0, slash));
        await fs.writeBytes(file.path, bytes(file));
    }
}
async function cardFiles(root) {
    const fs = new WorkspaceFs(root, null);
    return ['card.json', ...(await fs.exists('card.png') ? ['card.png'] : []),
        ...(await fs.list('assets', { rejectLinks: true })).map(path => `assets/${path}`)
            .filter(path => path.toLowerCase() !== 'assets/chat-lorebook.json' && !isOsJunkPath(path))].sort();
}
async function sameFiles(root, files, actualPaths, dirCheck) {
    const expected = files.map(file => file.path).sort();
    if (JSON.stringify(expected) !== JSON.stringify([...actualPaths].sort()))
        return false;
    for (const file of files)
        if (!(await sameFile(root, file, dirCheck)))
            return false;
    return true;
}
/** 清理仅限本次生成的点号草稿；正式剧情和角色始终不在失败清理范围。 */
async function cleanupStage(stage, parent) {
    if (!resolve(stage).startsWith(resolve(parent) + sep) || dirname(resolve(stage)) !== resolve(parent))
        throw new Error('迁移草稿路径越界');
    const info = await lstat(stage).catch((error) => { if (error.code === 'ENOENT')
        return null; throw error; });
    if (info) {
        if (!info.isDirectory() || info.isSymbolicLink())
            throw new Error('迁移草稿身份无效');
        await rm(stage, { recursive: true, force: true });
    }
}
/** 在专用草稿核对全部共享文件均由绑定引用；不能通过归档注入与该会话无关的库资产。 */
async function validateSharedAssets(parent, state, archive) {
    const stage = join(parent, `.validating-${randomUUID()}`);
    await mkdir(stage, { mode: 0o700 });
    try {
        const cardRoot = join(stage, 'characters', archive.binding.cardId);
        await writeFiles(cardRoot, archive.files.filter(file => file.area === 'card'));
        if (!(await loadCharacter(join(stage, 'characters'), archive.binding.cardId)))
            throw new Error('迁移文件中的角色卡无效');
        const globals = archive.files.filter(file => file.area === 'global');
        await writeFiles(stage, globals);
        const paths = { root: stage, characters: join(stage, 'characters'), lorebooks: join(stage, 'library/lorebooks'),
            presets: join(stage, 'library/presets'), personas: join(stage, 'personas'), regexDir: join(stage, 'regex'), sessions: join(stage, 'sessions') };
        const probe = new TavernState(paths, () => state.config);
        const expected = await probe.sessionArchiveAssetPaths(archive.binding);
        const actual = globals.filter(file => !isEmptyGlobalCollectionFile(file)).map(file => file.path).sort();
        if (JSON.stringify(expected) !== JSON.stringify(actual)) {
            const missing = expected.filter(path => !actual.includes(path));
            const extra = actual.filter(path => !expected.includes(path));
            const detail = missing.length > 0 && extra.length > 0
                ? `缺少引用的${assetCategorySummary(missing)}，且包含无关的${assetCategorySummary(extra)}`
                : missing.length > 0
                    ? `缺少引用的${assetCategorySummary(missing)}`
                    : `包含无关的${assetCategorySummary(extra)}`;
            throw new Error(`迁移文件包含无关或缺失的共享资产（${detail}）`);
        }
        if (archive.binding.presetId && !(await probe.loadPreset(archive.binding.presetId, true)))
            throw new Error('迁移文件中的预设无效');
        if (archive.binding.personaId && !(await probe.loadPersona(archive.binding.personaId, true)))
            throw new Error('迁移文件中的人设无效');
        for (const path of expected) {
            if (path.startsWith('library/lorebooks/') && path.endsWith('.json')) {
                await probe.loadLorebookEntries(path.slice('library/lorebooks/'.length, -'.json'.length), 'global');
            }
        }
        if (expected.includes('regex/rules.json'))
            await probe.getRegexRulesSnapshot();
        if (expected.includes('library/helper-scripts.json'))
            await probe.getHelperScriptLibrary({ type: 'global' });
    }
    finally {
        closeLedger(join(stage, 'characters', archive.binding.cardId));
        closeLedger(stage);
        await cleanupStage(stage, parent);
    }
}
/** 导入失败后保留绑定到归档摘要的回执；相同文件可重试，不能借回执覆盖其它会话。 */
export async function importSessionArchive(ctx, state, input, workspaceId) {
    const archive = parseSessionArchive(input), binding = archive.binding, storyId = binding.storyId;
    const persistence = ctx.get('sessionPersistence');
    const registry = ctx.get('workspaceRegistry');
    const workspace = registry?.list().find(item => item.id === workspaceId);
    if (!persistence || !workspace)
        throw new Error('目标工作区或会话持久化服务不可用');
    const targetHeader = { ...archive.session.header, cwd: workspace.path, delegationDepth: archive.session.header.delegationDepth ?? 0 };
    // 宿主自身在任何文件发布前复核 surface、seed 标记与注册的消息投影；光靠 JSON schema 不足以证明历史可恢复。
    validateArchiveLog(targetHeader, archive.session.events, SessionLogOffset(archive.session.inheritedEventCount), ctx.sessions.messageProjections);
    const digest = createHash('sha256').update(JSON.stringify(archive)).digest('hex');
    const cardRoot = join(state.paths.characters, binding.cardId), story = storyRoot(cardRoot, storyId);
    const markers = join(state.paths.root, 'session-imports');
    const markerPath = sessionArchiveMarkerPath(state.paths, binding.sessionId);
    const marker = { version: 1, sessionId: binding.sessionId, cardId: binding.cardId, storyId,
        workspaceId: workspace.id, workspacePath: workspace.path, digest };
    const card = archive.files.filter(file => file.area === 'card'), storyFiles = archive.files.filter(file => file.area === 'story');
    const globals = archive.files.filter(file => file.area === 'global');
    // 与已有剧情写路径保持相同锁序，即使导入最终因剧情冲突而拒绝也不能造成互锁。
    return withWorkspaceLock(story, () => withWorkspaceLock(state.paths.sessions, () => withWorkspaceLock(cardRoot, () => withWorkspaceLock(state.paths.root, async () => {
        const dirCheck = { boundary: state.paths.root, verified: new Set() };
        await mkdir(markers, { recursive: true });
        await assertDirectory(markers, dirCheck);
        await sweepOrphanTemps(markers, { draftPrefixes: ['.validating-'], recursive: false });
        await validateSharedAssets(markers, state, archive);
        const previous = await present(markerPath) ? await boundedJson(markerPath, 64 * 1024, dirCheck) : null;
        if (previous !== null && JSON.stringify(previous) !== JSON.stringify(marker))
            throw new Error('已有不同的会话迁移任务，不能覆盖');
        const retry = previous !== null;
        await assertBindingFileIdentity(state.paths, binding.sessionId);
        const existingBinding = await loadBinding(state.paths, binding.sessionId, true);
        if (await present(sessionFile(state.paths, binding.sessionId)) && (!retry || JSON.stringify(existingBinding) !== JSON.stringify(binding)))
            throw new Error('目标会话绑定已存在，不能覆盖');
        const existingSession = await persistence.stat(binding.sessionId);
        if ((ctx.sessions.get(binding.sessionId) || existingSession) && !retry)
            throw new Error('目标会话已存在，不能覆盖');
        if (ctx.sessions.get(binding.sessionId))
            throw new Error('目标会话正在运行，不能导入');
        const cardExists = await present(cardRoot);
        if (cardExists && await new WorkspaceFs(cardRoot, null).exists(CHARACTER_ARCHIVE_FILE)) {
            throw new CharacterArchivedError('角色已在收纳箱，请先恢复后再导入会话');
        }
        if (cardExists && !(await sameFiles(cardRoot, card, await cardFiles(cardRoot), dirCheck)))
            throw new Error('同 ID 的角色资产不同，不能覆盖');
        if (await present(story)) {
            const actualStoryPaths = (await new WorkspaceFs(story, null).list('', { rejectLinks: true })).filter(path => !isOsJunkPath(path));
            if (!retry || !(await sameFiles(story, storyFiles, actualStoryPaths, dirCheck)))
                throw new Error('目标剧情已存在，不能覆盖');
        }
        const rootFs = new WorkspaceFs(state.paths.root, null), missingGlobals = [];
        for (const file of globals) {
            // 兼容旧版归档中空的全局正则/脚本文件（[]）：等价于无全局条目，不触发共享设置冲突或覆写。
            if (isEmptyGlobalCollectionFile(file))
                continue;
            if (await rootFs.exists(file.path)) {
                if (!(await sameFile(state.paths.root, file, dirCheck))) {
                    throw new Error(`同名共享资产内容不同，不能覆盖（${assetCategoryLabel(file.path)}）`);
                }
            }
            else
                missingGlobals.push(file);
        }
        if (missingGlobals.some(file => GLOBAL_COLLECTION_PATHS.has(file.path))) {
            const entries = await readdir(state.paths.sessions).catch((error) => {
                if (error.code === 'ENOENT')
                    return [];
                throw error;
            });
            const others = entries.filter(name => /\.json$/i.test(name));
            if (others.length && !(retry && others.length === 1 && existingBinding))
                throw new Error('导入全局正则或脚本会影响已有会话，请先处理共享设置冲突');
        }
        const store = ctx.get('attachments');
        if (archive.attachments.length && !store)
            throw new Error('宿主附件服务不可用');
        for (const attachment of archive.attachments)
            if (attachment.kind === 'image') {
                await store.validateImage({ data: Buffer.from(attachment.data, 'base64'), mediaType: attachment.ref.mediaType, name: attachment.ref.name });
            }
        const stageParent = cardExists ? join(cardRoot, 'stories') : state.paths.characters;
        await mkdir(stageParent, { recursive: true });
        await assertDirectory(stageParent, dirCheck);
        // 发布前核对所有剧情 JSON 文件语法合法，防止受损 JSON 迁入后毒化 doctor 与整库备份。
        for (const file of storyFiles) {
            if (!file.path.toLowerCase().endsWith('.json'))
                continue;
            try {
                JSON.parse(bytes(file).toString('utf8'));
            }
            catch {
                throw new Error(`迁移文件中的剧情 JSON 无效：${file.path}`);
            }
        }
        const stage = join(stageParent, `.preparing-${randomUUID()}`);
        try {
            await mkdir(stage, { mode: 0o700 });
            const stagedStory = cardExists ? stage : storyRoot(stage, storyId);
            if (!cardExists)
                await writeFiles(stage, card);
            await writeFiles(stagedStory, storyFiles);
            const wal = new Wal(join(stagedStory, 'state', 'wal'));
            await assertArchiveWalComplete(wal);
            const activeFloors = (await wal.listFloors()).filter(floor => !floor.rolledBack).map(floor => floor.floor);
            assertWalLineageComplete(activeFloors, binding, binding.sessionId);
            // 附件服务保存的是不可变内容寻址对象；先核对实际保存身份，再发布剧情或恢复标记。
            // 目标策略可能把校验通过的图片缩小或重编码，若现在才发现即可拒绝，避免留下无法完成的导入。
            for (const attachment of archive.attachments) {
                const data = Buffer.from(attachment.data, 'base64');
                const saved = attachment.kind === 'image'
                    ? await store.saveImage({ data, mediaType: attachment.ref.mediaType, name: attachment.ref.name })
                    : await store.saveFile({ data, name: attachment.ref.name });
                if (saved.attachmentId !== attachment.ref.attachmentId || saved.bytes !== attachment.ref.bytes
                    || (attachment.kind === 'file' && saved.name !== attachment.ref.name)) {
                    throw new Error('附件恢复后的身份与原会话不一致，请检查目标宿主的附件策略后重试');
                }
                if (attachment.kind === 'image')
                    await store.readImage(attachment.ref);
            }
            if (!retry)
                await atomicWrite(markerPath, JSON.stringify(marker) + '\n');
            // 若共享文件写到一半失败，已落盘的条目同样不能继续命中旧的缺失缓存。
            try {
                await writeFiles(state.paths.root, missingGlobals);
            }
            finally {
                state.invalidateSessionArchiveAssets(missingGlobals.map(file => file.path));
            }
            if (!(await present(story)))
                await renameWithRetry(stage, cardExists ? story : cardRoot);
            state.invalidateSessionArchiveCard(binding.cardId);
            if (!existingBinding)
                await saveBinding(state.paths, binding);
            const handle = existingSession ? await persistence.open(binding.sessionId, 'write')
                : await persistence.create(targetHeader, targetHeader.isSeeded
                    ? { inheritedEventCount: SessionLogOffset(archive.session.inheritedEventCount) } : undefined);
            try {
                const prior = (await handle.read()).events;
                if (!isDeepStrictEqual(handle.header, targetHeader) || handle.inheritedEventCount !== archive.session.inheritedEventCount
                    || prior.length > archive.session.events.length
                    || !isDeepStrictEqual(prior, archive.session.events.slice(0, prior.length)))
                    throw new Error('已有会话与恢复任务不一致');
                if (prior.length < archive.session.events.length)
                    await handle.append(archive.session.events.slice(prior.length));
                await handle.flush();
            }
            finally {
                await handle.close();
            }
            await workspace.attachSession(binding.sessionId);
            await rm(markerPath);
            return { sessionId: binding.sessionId };
        }
        catch (error) {
            if (await present(markerPath)) {
                const detail = summarizeImportError(error);
                throw new Error(detail
                    ? `会话导入尚未完成，请使用同一文件和工作区重试（原因：${detail}）`
                    : '会话导入尚未完成，请使用同一文件和工作区重试', { cause: error });
            }
            throw error;
        }
        finally {
            if (!cardExists)
                closeLedger(storyRoot(stage, storyId));
            closeLedger(stage);
            await cleanupStage(stage, stageParent);
        }
    }))));
}
