/** 展示模板在隔离 worker 内格式化；Markdown 引擎仅在 QuickJS 中运行，产物以有序片段交给安全 iframe。 */
import { parseTemplateDisplayParts, sanitizeTemplateDisplayParts, splitTemplateDisplay, } from '../core/templateDisplay.js';
import { applyRegexRulesBatch } from '../core/regex.js';
import { markdownCodeScanner } from '../core/markdownCode.js';
import { collectCrossPartCustomTags, findIncompleteHtmlStart, mergeDetachedCardStyles, stripDisplayMeta, stripDisplayOpaqueMeta, stripDisplayOpaqueMetaParts, } from '../core/displaySanitize.js';
import { scanBlockquoteAndIndent } from '../core/plainDetailsSyntax.js';
import { MVU_STATUS_PLACEHOLDER } from '../core/mvuStatusDisplay.js';
import { containsTemplateOutlet } from './templateOutlets.js';
import { TEMPLATE_INPUT_MAX_CHARS, TEMPLATE_OUTPUT_MAX_CHARS } from '../core/templateBudget.js';
export const TEMPLATE_DISPLAY = String.raw `
let messageConverter;
function formatTemplateMessage(value) {
  const text=String(value ?? '');
  if(text.length>${TEMPLATE_INPUT_MAX_CHARS}) throw Error('消息格式化输入超过资源容量');
  messageConverter ||= __TavernTemplateLibraries.createMessageFormatter();
  const output=messageConverter(text);
  // HTML 转义和标签是可信格式化器的线性扩张，不占第三方脚本的新增正文额度。
  if(output.length>Math.min(${TEMPLATE_OUTPUT_MAX_CHARS},text.length*16+1024*1024)) throw Error('消息格式化输出超过资源容量');
  return output;
}
globalThis.__formatTemplateMessage=formatTemplateMessage;
__templateEscaper=(value,_locals)=>input.phase==='generate' ? String(value ?? '') : formatTemplateMessage(value);
`;
const FRAGMENT_HTML = /<\/?(?:p|div|span|strong|em|b|i|u|s|del|a|img|br|hr|h[1-6]|table|thead|tbody|tr|th|td|ul|ol|li|blockquote|pre|code|details|summary|section|article|main|button|input|form|svg|canvas|iframe)\b/i;
const FRAGMENT_HTML_TOKENS = /<!--[\s\S]*?(?:-->|$)|<\/?(?:p|div|span|strong|em|b|i|u|s|del|a|img|br|hr|h[1-6]|table|thead|tbody|tr|th|td|ul|ol|li|blockquote|pre|code|details|summary|section|article|main|button|input|form|svg|canvas|iframe)\b|`+|~{3,}/gi;
/** 仅当 Markdown 代码围栏、行内反引号与四列缩进代码之外存在 HTML 片段标签时，才走沙箱消息格式化。 */
export function hasFragmentHtml(text) {
    if (!FRAGMENT_HTML.test(text))
        return false;
    const code = markdownCodeScanner(text);
    const tokens = new RegExp(FRAGMENT_HTML_TOKENS.source, FRAGMENT_HTML_TOKENS.flags);
    let lineStart = 0;
    let nextLine = text.indexOf('\n');
    let cachedStart = -1;
    let cachedIndented = false;
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        const raw = token[0], at = token.index;
        if (raw.startsWith('<!--'))
            continue;
        if (raw[0] === '`' || raw[0] === '~') {
            const end = code.fence(at)?.end ?? code.inlineEnd(at);
            if (end !== null)
                tokens.lastIndex = end;
            continue;
        }
        while (nextLine >= 0 && nextLine < at) {
            lineStart = nextLine + 1;
            nextLine = text.indexOf('\n', lineStart);
        }
        if (cachedStart !== lineStart) {
            cachedStart = lineStart;
            cachedIndented = scanBlockquoteAndIndent(text.slice(lineStart, at)).indentedCode;
        }
        if (cachedIndented)
            continue;
        return true;
    }
    return false;
}
function samePart(a, b) {
    if (a.kind !== b.kind || a.text !== b.text)
        return false;
    return (a.kind === 'html' ? a.title : undefined) === (b.kind === 'html' ? b.title : undefined);
}
export function renderTemplateDisplay(text, entries, sandbox, meta, decorate, options) {
    const preserveCustomTags = Boolean(options?.preserveCustomTags);
    const rawParts = [];
    const rawRoles = [];
    const textPieces = [];
    const resolvedPieces = [];
    const sources = [];
    const append = (value, role, entry) => {
        textPieces.push({ value, role });
        sources.push({ value, role, entry });
    };
    const present = (raw, role, entry) => {
        const value = containsTemplateOutlet(raw) ? sandbox.resolveOutlets(raw) : raw;
        resolvedPieces.push({ value, role });
        if (!value.trim())
            return;
        if (entry?.templateIframe !== undefined) {
            rawParts.push({ kind: 'html', text: entry.templateMessageFormatting ? sandbox.formatMessage(value) : value, ...(entry.templateIframe ? { title: entry.templateIframe } : {}) });
            rawRoles.push(role);
            return;
        }
        if (entry?.templateMessageFormatting) {
            rawParts.push({ kind: 'html', text: sandbox.formatMessage(value) });
            rawRoles.push(role);
            return;
        }
        rawParts.push({ kind: 'markdown', text: value });
        rawRoles.push(role);
    };
    const project = () => {
        // BEFORE/正文/AFTER 是同一逻辑展示流；先跨来源收起机读块，再做任何 HTML 定位。
        const staged = [];
        const visibleSources = stripDisplayOpaqueMetaParts(parseTemplateDisplayParts(rawParts), false, '\n');
        for (let index = 0; index < visibleSources.length; index++) {
            const source = visibleSources[index];
            const role = rawRoles[index];
            if (source.kind === 'html') {
                if (source.text.trim())
                    staged.push({ part: source, role });
                continue;
            }
            const splitParts = splitTemplateDisplay(source.text, true);
            // 保留自定义伪标签供下游 `output/render` 展示正则匹配时，若当前 markdown 来源不需要沙箱 `formatMessage`，
            // 暂不提前切开 `<details>` 等容器，避免跨伪标签的展示正则（如 `<Adventurer Profile>...<details>...</Adventurer Profile>`）断片失效。
            if (preserveCustomTags && !splitParts.some(part => part.kind === 'markdown' && hasFragmentHtml(part.text))) {
                if (source.text.trim())
                    staged.push({ part: { kind: 'markdown', text: source.text }, role, preserveRaw: true });
                continue;
            }
            for (const part of splitParts)
                staged.push({ part, role });
        }
        // 跨 markdown 片段收集共享自定义伪标签与受保护自定义元素，在沙箱 Markdown 格式化前剥离，避免触发 CommonMark Type 7 HTML 块吞掉 JSON 围栏。
        const cross = collectCrossPartCustomTags(staged.filter(item => item.part.kind === 'markdown' && !item.preserveRaw).map(item => item.part.text));
        const formatMetaOptions = {
            keepHtmlWidgets: true,
            ...(cross.extraLowerPaired ? { extraLowerPaired: cross.extraLowerPaired } : {}),
            ...(cross.extraRawPaired ? { extraRawPaired: cross.extraRawPaired } : {}),
            ...(cross.preservedCustomElements ? { preservedCustomElements: cross.preservedCustomElements } : {}),
        };
        const stripForFormat = (chunk) => stripDisplayMeta(chunk, cross.extraCustomTags, formatMetaOptions);
        let formattedAny = false;
        const out = [];
        for (const item of staged) {
            const { part, role } = item;
            if (part.kind === 'html' || item.preserveRaw) {
                out.push({ part, role });
                continue;
            }
            if (hasFragmentHtml(part.text)) {
                const incomplete = findIncompleteHtmlStart(part.text);
                if (incomplete === null) {
                    const cleaned = stripForFormat(part.text);
                    if (hasFragmentHtml(cleaned)) {
                        formattedAny = true;
                        out.push({ part: { kind: 'html', text: sandbox.formatMessage(cleaned) }, role });
                    }
                    else if (cleaned)
                        out.push({ part: { kind: 'markdown', text: cleaned }, role });
                }
                else {
                    const prefix = part.text.slice(0, incomplete);
                    if (hasFragmentHtml(prefix)) {
                        const cleanedPrefix = stripForFormat(prefix);
                        if (hasFragmentHtml(cleanedPrefix)) {
                            formattedAny = true;
                            out.push({ part: { kind: 'html', text: sandbox.formatMessage(cleanedPrefix) }, role }, { part: { kind: 'markdown', text: part.text.slice(incomplete) }, role });
                        }
                        else if (cleanedPrefix) {
                            out.push({ part: { kind: 'markdown', text: cleanedPrefix }, role }, { part: { kind: 'markdown', text: part.text.slice(incomplete) }, role });
                        }
                        else
                            out.push({ part: { kind: 'markdown', text: part.text.slice(incomplete) }, role });
                    }
                    else
                        out.push(item);
                }
            }
            else
                out.push(item);
        }
        // 若前置 markdown 片段已升格为 HTML 且不需保留伪标签给下游正则，剩余 markdown 片段继承伪标签集，防止同行配对残余漏网。
        if (formattedAny && !preserveCustomTags && (cross.extraCustomTags || cross.extraLowerPaired || cross.extraRawPaired)) {
            const projected = [];
            for (const item of out) {
                if (item.part.kind === 'markdown') {
                    const cleaned = stripForFormat(item.part.text);
                    if (cleaned)
                        projected.push({ part: { kind: 'markdown', text: cleaned }, role: item.role });
                }
                else
                    projected.push(item);
            }
            return projected;
        }
        return out;
    };
    const renderEntries = (position) => {
        const role = position === 'BEFORE' ? 'before' : 'after';
        for (const entry of entries.filter(entry => entry.enabled && !entry.templateOnlyPreload && entry.comment.toUpperCase().startsWith(`[RENDER:${position}]`)).sort((a, b) => a.order - b.order)) {
            if (!entry.templateCondition || sandbox.condition(entry.templateCondition))
                append(sandbox.render(entry.content, {}, entry.key), role, entry);
        }
    };
    if (decorate)
        renderEntries('BEFORE');
    append(decorate ? sandbox.transformRegex(sandbox.render(sandbox.transformRegex(text, 'message', meta)), 'after', meta) : sandbox.render(text), 'body');
    if (decorate)
        renderEntries('AFTER');
    for (const source of sources)
        present(source.value, source.role, source.entry);
    const projected = project();
    const joined = textPieces.map(piece => piece.value).join('\n');
    const finalText = containsTemplateOutlet(joined) ? sandbox.resolveOutlets(joined) : joined;
    let finalParts;
    let finalRoleCounts;
    if (preserveCustomTags) {
        const visible = stripDisplayOpaqueMetaParts(parseTemplateDisplayParts(projected.map(item => item.part)));
        const kept = [];
        for (const part of visible) {
            if (part.kind === 'html') {
                if (part.text.trim())
                    kept.push(part);
            }
            else if (part.text.trim())
                kept.push(part);
        }
        finalParts = parseTemplateDisplayParts(mergeDetachedCardStyles(kept));
    }
    else {
        const visible = stripDisplayOpaqueMetaParts(parseTemplateDisplayParts(projected.map(item => item.part)));
        const cross = collectCrossPartCustomTags(visible.filter((part) => part.kind === 'markdown').map(part => part.text));
        const metaOptions = cross.extraLowerPaired || cross.extraRawPaired || cross.preservedCustomElements
            ? {
                extraLowerPaired: cross.extraLowerPaired,
                extraRawPaired: cross.extraRawPaired,
                preservedCustomElements: cross.preservedCustomElements,
            }
            : undefined;
        const cleanedWithRoles = [];
        for (let index = 0; index < visible.length; index++) {
            const part = visible[index];
            const role = projected[index].role;
            if (part.kind === 'html') {
                if (part.text.trim())
                    cleanedWithRoles.push({ part, role });
                continue;
            }
            const cleanedText = stripDisplayMeta(part.text, cross.extraCustomTags, metaOptions);
            if (cleanedText)
                cleanedWithRoles.push({ part: { kind: 'markdown', text: cleanedText }, role });
        }
        finalParts = parseTemplateDisplayParts(mergeDetachedCardStyles(cleanedWithRoles.map(item => item.part)));
        const beforeMerged = mergeDetachedCardStyles(cleanedWithRoles.filter(item => item.role === 'before').map(item => item.part));
        const bodyMerged = mergeDetachedCardStyles(cleanedWithRoles.filter(item => item.role === 'body').map(item => item.part));
        const afterMerged = mergeDetachedCardStyles(cleanedWithRoles.filter(item => item.role === 'after').map(item => item.part));
        const combinedByRole = [...beforeMerged, ...bodyMerged, ...afterMerged];
        if (combinedByRole.length === finalParts.length && combinedByRole.every((part, index) => samePart(part, finalParts[index]))) {
            finalRoleCounts = { before: beforeMerged.length, after: afterMerged.length };
        }
    }
    let bodySlice;
    const hasBeforePiece = resolvedPieces.some(piece => piece.role === 'before');
    const hasAfterPiece = resolvedPieces.some(piece => piece.role === 'after');
    if (decorate && (hasBeforePiece || hasAfterPiece) && finalRoleCounts) {
        const beforeJoined = resolvedPieces.filter(piece => piece.role === 'before').map(piece => piece.value).join('\n');
        const bodyValue = resolvedPieces.find(piece => piece.role === 'body')?.value ?? '';
        const afterJoined = resolvedPieces.filter(piece => piece.role === 'after').map(piece => piece.value).join('\n');
        const bodyStart = hasBeforePiece ? beforeJoined.length + 1 : 0;
        const bodyEnd = bodyStart + bodyValue.length;
        if (resolvedPieces.map(piece => piece.value).join('\n') === finalText && finalText.slice(bodyStart, bodyEnd) === bodyValue) {
            const separateOpaquePieces = [];
            if (hasBeforePiece)
                separateOpaquePieces.push(stripDisplayOpaqueMeta(beforeJoined));
            separateOpaquePieces.push(stripDisplayOpaqueMeta(bodyValue));
            if (hasAfterPiece)
                separateOpaquePieces.push(stripDisplayOpaqueMeta(afterJoined));
            if (stripDisplayOpaqueMeta(finalText) === separateOpaquePieces.join('\n')) {
                bodySlice = {
                    beforeParts: finalRoleCounts.before,
                    afterParts: finalRoleCounts.after,
                    bodyStart,
                    bodyEnd,
                };
            }
        }
    }
    return { text: finalText, parts: finalParts, ...(bodySlice ? { bodySlice } : {}) };
}
/** 同一规则在多个展示片段失败只报告一次；截断展示字段前去重，避免不同错误被截成同一条。 */
function displayRegexDiagnosticCollector(rules) {
    const names = new Map();
    for (const rule of rules) {
        if (rule && typeof rule.id === 'string' && typeof rule.name === 'string' && !names.has(rule.id))
            names.set(rule.id, rule.name);
    }
    const seen = new Map();
    const errors = [];
    let total = 0;
    return {
        add(items) {
            for (const item of items) {
                let messages = seen.get(item.ruleId);
                if (!messages) {
                    messages = new Set();
                    seen.set(item.ruleId, messages);
                }
                if (messages.has(item.message))
                    continue;
                messages.add(item.message);
                total += 1;
                if (errors.length < 64)
                    errors.push({ ruleId: item.ruleId.slice(0, 256),
                        ruleName: (names.get(item.ruleId) || item.ruleId).slice(0, 256), message: item.message.slice(0, 2000) });
            }
        },
        result() { return total ? { errors, total } : undefined; },
    };
}
/** 普通正文的 worker 结果在服务边界使用同一套有界诊断，不重新执行任何展示规则。 */
export function collectDisplayRegexDiagnostics(errors, rules) {
    const diagnostics = displayRegexDiagnosticCollector(rules);
    diagnostics.add(errors);
    return diagnostics.result();
}
/** 已提交片段的展示正则仍在 worker 内运行；逐片段保留位置并返回可读的失败原因。 */
export function presentTemplateDisplayResult(parts, rules, macroCtx, depth, options) {
    const output = [];
    const diagnostics = displayRegexDiagnosticCollector(rules);
    // 旧缓存或外部输入可能把开闭机读标签分在不同 part；先跨片段收起机读块并丢弃清空片段，
    // 同时保留自定义伪标签与分离样式供展示正则匹配，待正则全部完成后再统一净化与合样。
    const sanitized = stripDisplayOpaqueMetaParts(parseTemplateDisplayParts(parts)).filter(part => part.text.trim().length > 0);
    // 原生 MVU 展示补位须在前置机读清理之后、展示正则之前注入；若未命中任何规则，后续机读清理仍会安全收起它。
    if (options?.appendMvuPlaceholder)
        sanitized.push({ kind: 'markdown', text: MVU_STATUS_PLACEHOLDER });
    const batch = applyRegexRulesBatch(sanitized.map(part => part.text), rules, { scope: 'output', timing: 'render', ...(depth !== undefined ? { depth } : {}) }, macroCtx);
    diagnostics.add(batch.errors);
    const rendered = sanitized.map((part, index) => ({ ...part, text: batch.texts[index] }));
    // 展示正则可能在不同既有片段中生成开闭标签；整体清理后才能安全拆分新生成的 HTML。
    for (const part of stripDisplayOpaqueMetaParts(parseTemplateDisplayParts(rendered))) {
        if (part.kind === 'html') {
            if (part.text.trim())
                output.push(part);
        }
        else
            output.push(...splitTemplateDisplay(part.text, true));
    }
    const regexDiagnostics = diagnostics.result();
    return { parts: sanitizeTemplateDisplayParts(output), ...(regexDiagnostics ? { regexDiagnostics } : {}) };
}
