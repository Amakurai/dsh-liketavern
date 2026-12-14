import { z } from 'zod';
import { BOUND_DISCIPLINE } from '../core/dshPrompt.js';
const index = z.number().int().nonnegative();
const attribution = z.object({
    reset: z.literal(true).optional(),
    complete: z.literal(true).optional(),
    sections: z.array(z.object({
        name: z.string().min(1),
        noticeIndex: z.array(index).optional(),
        state: z.enum(['active', 'retired']),
        order: z.number().optional(),
        contentIndex: index.optional(),
    })),
});
const mismatch = 'Tavern standing 与冻结布局不匹配，不能安全移除旧段；请开启下一轮';
// replaceSystemPrompt 在第一个正文块前加的整条通知没有 noticeIndex。
const resetNotices = new Set([
    'From this point onward, none of the earlier system-prompt sections apply.',
    'From this point onward, the following system-prompt sections replace all earlier system-prompt sections.',
]);
/** 与宿主的整段渲染口径一致，分配结果前检查字节总量。 */
function joinSystem(parts, separator) {
    let bytes = 0;
    for (const [i, part] of parts.entries()) {
        bytes += Buffer.byteLength(part) + (i ? separator.length : 0);
        if (bytes > 16 * 1024 * 1024)
            throw new Error('Tavern 完整系统提示超过 16 MiB');
    }
    return parts.join(separator);
}
export function effectiveHostSystem(messages, standing) {
    const active = new Map();
    let latest;
    let legacy;
    for (const message of messages) {
        if (message.role !== 'system' || message.source.kind !== 'system-prompt')
            continue;
        const blocks = message.content.map(block => {
            if (block.type !== 'text')
                throw new Error('宿主提示词包含非文本块，不能安全替换 Tavern 段');
            return block.text;
        });
        if (!('sections' in message.source)) {
            if ('reset' in message.source || 'complete' in message.source)
                throw new Error('宿主系统提示缺少段归属');
            // 回切首条时的空占位不覆盖此前有效的快照。
            if (!blocks.some(Boolean))
                continue;
            active.clear();
            legacy = joinSystem(blocks, '\n');
            latest = message;
            continue;
        }
        const parsed = attribution.safeParse(message.source);
        if (!parsed.success)
            throw new Error('宿主系统提示段归属无效，不能安全投影预设');
        const { sections, reset } = parsed.data;
        if (reset) {
            active.clear();
            legacy = undefined;
        }
        else if (!sections.length && !blocks.length)
            continue;
        if (parsed.data.complete) {
            if (!reset)
                throw new Error('宿主独占提示缺少 reset');
            // 仅后续显式 reset 才能恢复分段模式，不能把已经被替换的独占提示拼进首条。
            legacy = '';
            latest = message;
            continue;
        }
        if (legacy !== undefined)
            throw new Error('宿主旧版提示快照后缺少 reset，不能合并增量段');
        const names = new Set(), used = new Set();
        const take = (i) => {
            if (i >= blocks.length || used.has(i))
                throw new Error('宿主系统提示段索引越界或重复');
            used.add(i);
            return blocks[i];
        };
        for (const section of sections) {
            const { name, order, contentIndex } = section;
            if (names.has(name))
                throw new Error('宿主系统提示段名称重复');
            names.add(name);
            // 替换和撤销通知只用于增量历史，重建的完整首条不能再附带旧通知。
            for (const i of section.noticeIndex ?? [])
                take(i);
            if (section.state === 'retired') {
                if (contentIndex !== undefined)
                    throw new Error('宿主已撤销的系统提示段仍指向正文');
                active.delete(name);
            }
            else {
                if (order === undefined || contentIndex === undefined)
                    throw new Error('宿主系统提示段缺少顺序或正文');
                active.set(name, { name, order, text: take(contentIndex) });
            }
        }
        // 模式切换时宿主会在第一个块加整条替换通知，其余未归属块都不能静默丢弃。
        if (reset && blocks.length && !used.has(0) && resetNotices.has(blocks[0]))
            used.add(0);
        if (used.size !== blocks.length)
            throw new Error('宿主系统提示包含无归属的正文');
        latest = message;
    }
    if (!latest)
        throw new Error('Tavern 请求缺少宿主完整 system 消息，不能安全投影预设');
    if (!standing.includes(BOUND_DISCIPLINE))
        throw new Error(mismatch);
    if (legacy !== undefined) {
        const at = legacy.indexOf(standing);
        if (at < 0 || at !== legacy.lastIndexOf(standing))
            throw new Error(mismatch);
        return { message: latest, text: legacy.slice(0, at) + BOUND_DISCIPLINE + legacy.slice(at + standing.length) };
    }
    // 分段宿主在确定正文块索引前逐段 trim，旧版整条快照保留原有首尾空白。
    if (active.get('tavern:standing')?.text !== standing.trim())
        throw new Error(mismatch);
    const parts = [...active.values()]
        .sort((a, b) => a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map(section => section.name === 'tavern:standing' ? BOUND_DISCIPLINE : section.text)
        .filter(Boolean);
    // 原内容块索引在拼为一条后已失效。只在请求副本上去掉增量标记，保留持久消息 ID。
    return { message: { ...latest, source: { kind: 'system-prompt' } }, text: joinSystem(parts, '\n\n') };
}
