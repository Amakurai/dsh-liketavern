/** 剧情状态快照：角色资产共享，记忆/变化层/笔记/聊天世界书/WAL 按剧情隔离；先准备再原子发布。 */
import { randomUUID, createHash } from 'node:crypto';
import { lstat, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { evictIndexCache, rebuildIndex } from './workspace.js';
import { isRecord } from '../core/guards.js';
import { estimateTokens } from '../core/tokenize.js';
import { mapBounded, WorkspaceFs, WorkspaceLinkError } from './workspaceFs.js';
import { Wal } from './wal.js';
import { withWorkspaceLock } from './workspaceLock.js';
import { renameWithRetry } from './rename.js';
import { closeLedger } from './writeLedger.js';
import { evictHelperStateCache } from './helper.js';
import { evictGreetingDisplayCache } from './greetingDisplay.js';
import { evictTemplateCaches } from './template.js';
import { evictWorldDeltaCache } from './worlddelta.js';
export function newStoryId() { return `story-${randomUUID()}`; }
export function legacyStoryId(sessionId) {
    return `legacy-${createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}`;
}
export function storyRoot(cardRoot, id) {
    if (!/^(?:story-[a-f0-9-]{36}|legacy-[a-f0-9]{32})$/.test(id))
        throw new Error('非法的剧情状态 ID');
    return join(cardRoot, 'stories', id);
}
/** 剧情的可变路径；其它资产由角色工作区提供。 */
export function isStoryPath(path) {
    // Windows 文件系统的大小写别名也必须留在剧情内；保留实际读取路径的拼写，
    // 避免把 MEMORY/foo.md 等别名错误路由到角色共享的初始状态。
    const lower = path.toLowerCase();
    return lower === 'journal.md' || lower === 'index.json' || lower === 'assets/chat-lorebook.json'
        || lower.startsWith('memory/') || lower.startsWith('state/');
}
export async function readStory(cardRoot, id) {
    const root = storyRoot(cardRoot, id);
    for (const path of [join(cardRoot, 'stories'), root]) {
        const info = await lstat(path);
        if (info.isSymbolicLink())
            throw new Error('剧情状态目录不能是链接');
    }
    // 目录层级已在上方核对过，直接检查 story.json 本身并读盘，避免重复 lstat(root) 与构造临时 WorkspaceFs。
    const file = join(root, 'story.json');
    let raw = null;
    try {
        const info = await lstat(file);
        if (info.isSymbolicLink())
            throw new WorkspaceLinkError(`工作区资产路径不能经过链接: ${file}`);
        raw = await readFile(file, 'utf8');
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
    }
    if (raw === null)
        throw new Error('剧情状态不存在，已停止操作以免写入错误工作区');
    let value;
    try {
        value = JSON.parse(raw);
    }
    catch {
        throw new Error('剧情状态元数据损坏');
    }
    if (!isRecord(value) || value.version !== 1 || value.id !== id || typeof value.sessionId !== 'string'
        || typeof value.createdAt !== 'string' || typeof value.migrated !== 'boolean')
        throw new Error('剧情状态元数据损坏');
    return { id, sessionId: value.sessionId, createdAt: value.createdAt, migrated: value.migrated };
}
export async function listStories(cardRoot) {
    const entries = await readdir(join(cardRoot, 'stories'), { withFileTypes: true }).catch((error) => {
        if (error.code === 'ENOENT')
            return [];
        throw error;
    });
    // 已发布状态损坏必须报告；.preparing-* 是未发布草稿，不会列为可选剧情。
    const items = await mapBounded(entries.filter((entry) => entry.isDirectory() && /^(story-|legacy-)/.test(entry.name)), (entry) => readStory(cardRoot, entry.name));
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
/** 只复制剧情状态，不复制卡片、图片或其它剧情。锁住来源，保证多文件快照一致。 */
export async function snapshotStory(options) {
    const target = storyRoot(options.cardRoot, options.id);
    await withWorkspaceLock(options.sourceRoot, async () => {
        // 来源剧情正在回滚恢复时正文是部分撤销的中间态：复制出去的分支会带着混合事实发布。
        // 明确拒绝；Wal 会顺手清掉「回滚已归档、标记未注销」的失效标记，避免卡死分支。
        const sourceWal = new Wal(join(options.sourceRoot, 'state', 'wal'));
        await sourceWal.assertWorkspaceWritable();
        const parent = await lstat(join(options.cardRoot, 'stories')).catch((error) => {
            if (error.code === 'ENOENT')
                return null;
            throw error;
        });
        if (parent?.isSymbolicLink())
            throw new Error('剧情状态父目录不能是链接');
        if (await new WorkspaceFs(target, null).exists('story.json'))
            return;
        const staging = join(options.cardRoot, 'stories', `.preparing-${randomUUID()}`);
        const source = new WorkspaceFs(options.sourceRoot, null);
        const dest = new WorkspaceFs(staging, null);
        try {
            // 先检查所有可遍历的父目录，不能只检查末级文件：目录 junction 也会越界。
            for (const directory of ['', 'memory', 'assets', 'state', 'state/wi-timers', 'state/template-data', 'state/template-generation', 'state/wal']) {
                const info = await lstat(join(options.sourceRoot, directory)).catch((error) => {
                    if (error.code === 'ENOENT')
                        return null;
                    throw error;
                });
                if (info?.isSymbolicLink())
                    throw new Error(`剧情快照不支持链接目录：${directory}`);
            }
            await dest.ensureDir();
            const paths = ['journal.md', 'assets/chat-lorebook.json', 'state/world-delta.jsonl', 'state/template.json', 'state/helper.json', 'state/greeting-display.json',
                // 放弃 MVU 的恢复标记也是 WAL 管理的剧情正文。继承日志却漏掉它会让子剧情
                // 下一次写入记录错误的 before 镜像，之后无法完整还原祖先恢复状态。
                ...(options.includeWal ? ['state/helper-mvu-abandon.json', 'state/wal-coverage.json'] : [])];
            // 根引用的生成恢复正文与根一起继承；根仍指向它时子剧情才能在回退后读回该状态。
            const listDirs = ['memory', 'state/wi-timers', 'state/template-data', 'state/template-generation', ...(options.includeWal ? ['state/wal'] : [])];
            const listed = await Promise.all(listDirs.map((directory) => source.list(directory, { rejectLinks: true })));
            for (let i = 0; i < listDirs.length; i++) {
                const directory = listDirs[i];
                // 资产目录可忽略链接，但剧情快照必须明确拒绝，避免静默发布丢失文件的分支。
                for (const file of listed[i])
                    paths.push(`${directory}/${file}`);
            }
            // 外部链接不属于快照；避免本机手改的 junction/symlink 把其它目录带进分支。
            await dest.copyFrom(source, paths, (path) => new Error(`剧情快照不支持链接或目录文件：${path}`));
            await options.prepare?.(dest);
            await rebuildIndex(dest, estimateTokens);
            await dest.writeText('story.json', JSON.stringify({ version: 1, id: options.id,
                sessionId: options.sessionId, createdAt: new Date().toISOString(), migrated: options.migrated ?? false }) + '\n');
            options.beforePublish?.();
            await renameWithRetry(staging, target);
        }
        finally {
            // 只清理本次生成且确认位于 stories 内的草稿，已发布状态从不在失败清理中删除。
            const base = resolve(options.cardRoot, 'stories') + sep;
            if (!resolve(staging).startsWith(base))
                throw new Error('剧情草稿清理路径越界');
            const evictStaging = () => {
                evictTemplateCaches(staging);
                evictHelperStateCache(staging);
                evictGreetingDisplayCache(staging);
                evictWorldDeltaCache(staging);
                evictIndexCache(staging);
                closeLedger(staging);
            };
            evictStaging();
            try {
                await rm(staging, { recursive: true, force: true });
            }
            finally {
                evictStaging();
            }
        }
    });
}
/** 仅供创建分支失败时清理刚创建、尚未绑定的副本，调用方负责复核绑定。 */
export async function discardStory(cardRoot, id, sessionId) {
    const metadata = await readStory(cardRoot, id);
    if (metadata.sessionId !== sessionId || metadata.migrated)
        throw new Error('拒绝清理不属于本次分支的剧情');
    const target = resolve(storyRoot(cardRoot, id));
    if (!target.startsWith(resolve(cardRoot, 'stories') + sep))
        throw new Error('剧情清理路径越界');
    const evictTarget = () => {
        evictTemplateCaches(target);
        evictHelperStateCache(target);
        evictGreetingDisplayCache(target);
        evictWorldDeltaCache(target);
        evictIndexCache(target);
        closeLedger(target);
    };
    evictTarget();
    try {
        await rm(target, { recursive: true, force: true });
    }
    finally {
        evictTarget();
    }
}
