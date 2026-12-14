import { isContinueInstruction } from './dshPrompt.js';
import { collectCrossPartCustomTags, collectStandaloneCustomTagNames, findIncompleteHtmlStart, stripContinuedDisplayMetaParts, } from './displaySanitize.js';
import { hasNormalAssistantStop } from './assistantStream.js';
import { findHtmlOpaqueEnd } from './htmlFragment.js';
import { markdownCodeScanner } from './markdownCode.js';
import { isTavernNotice } from './messageSources.js';
import { collectLowercaseMultiWordPairs, collectRawTextMultiWordPairs, createCustomTagTokenEndScanner, createHtmlTagEndScanner, customTagName, extractStandaloneCustomTagLine, findHtmlCommentEnd, isHtml5SelfClosingTag, isRawTextMultiWordPseudoTagToken, scanBlockquoteAndIndent, } from './plainDetailsSyntax.js';
import { locateRenderedBlock } from './regex.js';
import { continuedMarkdown } from './continuationMarkdown.js';
const indexes = new WeakMap();
const UTF8_ENCODER = new TextEncoder();
const body = (event) => event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
/** 一份宿主快照只索引一次，打开长聊天不会为每个气泡再次遍历全部消息。 */
function indexOf(events) {
    const known = indexes.get(events), last = events.at(-1);
    if (known?.length === events.length && known.last === last)
        return known;
    const index = { length: events.length, last, turns: new Map(), messages: new Map() };
    let previous, turn;
    for (const event of events) {
        if (event.type === 'turn/start') {
            turn = { previous };
            index.turns.set(event.data.turn, turn);
        }
        else if (event.type === 'user/message' && turn && (event.surfaceOp === undefined || event.surfaceOp === 'append')) {
            if (isTavernNotice(event.data.source) && isContinueInstruction(event.data.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))) {
                turn.notice ??= event.seq;
            }
            if (turn.firstStop !== undefined && event.seq > turn.firstStop)
                turn.afterFirstStop = true;
        }
        else if (event.type === 'assistant/message' && (event.surfaceOp === undefined || event.surfaceOp === 'append') && body(event).trim()) {
            index.messages.set(event.seq, event);
            previous = event;
            const owner = index.turns.get(event.data.turn);
            if (owner) {
                if (owner.firstStop !== undefined && event.seq > owner.firstStop)
                    owner.afterFirstStop = true;
                else if (hasNormalAssistantStop(event))
                    owner.firstStop ??= event.seq;
            }
        }
        else if (turn && turn.firstStop !== undefined && event.seq > turn.firstStop
            && (event.type === 'step/start' || event.type.startsWith('tool/'))) {
            turn.afterFirstStop = true;
        }
    }
    indexes.set(events, index);
    return index;
}
const RAW_OPAQUE_OPEN_HEAD_RE = /<(script|style)(?=[\t\n\f\r />])/iy;
const CUSTOM_OPEN_HEAD_RE = /^<([A-Za-z][\w.-]*(?::[A-Za-z0-9_][\w.-]*)?)(?=[\t\n\f\r\u3000 />])/;
const RAW_TEXT_CLOSE_CANDIDATE_RE = /<\/(?:Style|Script|Title|Textarea|Template|Summary|Image)[ \t\u3000]/;
function normalizeMultiWordToken(rawToken) {
    if (rawToken.includes('=') || rawToken.includes('\n') || rawToken.includes('\r'))
        return null;
    const closing = rawToken[1] === '/';
    let inner = rawToken.slice(closing ? 2 : 1, -1).trim();
    let selfClosing = false;
    if (inner.endsWith('/')) {
        if (closing)
            return null;
        selfClosing = true;
        inner = inner.slice(0, -1).trim();
    }
    if (!inner || (!inner.includes(' ') && !inner.includes('\t') && !inner.includes('\u3000')))
        return null;
    const words = inner.split(/[ \t\u3000]+/);
    if (words.length < 2)
        return null;
    const firstWord = words[0];
    return {
        closing,
        label: words.join(' ').toLowerCase(),
        firstLower: firstWord === firstWord.toLowerCase(),
        selfClosing,
    };
}
function isPairedRawTextWrapperToken(token, pairedRaw) {
    if (!pairedRaw || pairedRaw.size === 0 || !isRawTextMultiWordPseudoTagToken(token))
        return false;
    const multi = normalizeMultiWordToken(token);
    return multi !== null && pairedRaw.has(multi.label);
}
function augmentCrossTurnInlineRawPairs(previous, current, pairedRaw) {
    if (!previous.includes('<'))
        return;
    const scan = (sourcePrev, target) => {
        if (!RAW_TEXT_CLOSE_CANDIDATE_RE.test(target))
            return;
        const re = /<\/(?:Style|Script|Title|Textarea|Template|Summary|Image)[ \t\u3000][^<>\r\n=]+>/g;
        const seen = new Set();
        const candidates = [];
        for (let m = re.exec(target); m; m = re.exec(target)) {
            const token = m[0];
            if (!isRawTextMultiWordPseudoTagToken(token))
                continue;
            const multi = normalizeMultiWordToken(token);
            if (!multi || !multi.closing || pairedRaw.has(multi.label) || seen.has(multi.label))
                continue;
            seen.add(multi.label);
            candidates.push(token);
        }
        if (candidates.length === 0)
            return;
        const matched = collectCrossPartCustomTags([sourcePrev, candidates.join('\n')]).extraRawPaired;
        if (matched) {
            for (const label of matched)
                pairedRaw.add(label);
        }
    };
    scan(previous, current);
    if (current && !previous.endsWith('\n') && !(previous.endsWith('\r') && current.startsWith('\n'))) {
        const lineStart = previous.lastIndexOf('\n') + 1;
        const prefixSlice = previous.slice(lineStart);
        if (prefixSlice.includes('</')) {
            const cr = current.indexOf('\r'), lf = current.indexOf('\n');
            const relLineEnd = cr >= 0 && (lf < 0 || cr < lf) ? cr : lf >= 0 ? lf : current.length;
            if (relLineEnd > 0)
                scan(previous.slice(0, lineStart), prefixSlice + current.slice(0, relLineEnd));
        }
    }
}
/** 判定前文在 `limit` 处是否仍处于未闭合围栏/行内代码、HTML 注释、`<script>` 或 `<style>` 内。 */
function unclosedOpaqueContextBefore(text, limit, pairedRaw) {
    if (limit <= 0 || (!text.includes('<') && !text.includes('`') && !text.includes('~')))
        return null;
    const code = markdownCodeScanner(text);
    const scanHtmlTagEnd = createHtmlTagEndScanner(text, limit);
    let lineStart = 0, lineEnd = -1, lineNext = 0, indentedCode = false;
    const syncLine = (pos) => {
        if (pos >= lineStart && pos <= lineEnd)
            return;
        lineStart = text.lastIndexOf('\n', pos - 1) + 1;
        const lf = text.indexOf('\n', lineStart);
        if (lf < 0) {
            lineEnd = text.length;
            lineNext = text.length;
        }
        else {
            lineEnd = lf > lineStart && text[lf - 1] === '\r' ? lf - 1 : lf;
            lineNext = lf + 1;
        }
        indentedCode = scanBlockquoteAndIndent(text.slice(lineStart, lineEnd)).indentedCode;
    };
    const tokens = /<|`+|~{3,}/g;
    for (let token = tokens.exec(text); token && token.index < limit; token = tokens.exec(text)) {
        const at = token.index;
        if (token[0] !== '<') {
            const fence = code.fence(at);
            if (fence) {
                if (fence.end > limit || (!fence.closed && fence.end === limit))
                    return { kind: 'fence', start: at };
                tokens.lastIndex = fence.end;
                continue;
            }
            const inlineEnd = code.inlineEnd(at);
            if (inlineEnd !== null) {
                if (inlineEnd > limit)
                    return { kind: 'fence', start: at };
                tokens.lastIndex = inlineEnd;
            }
            continue;
        }
        syncLine(at);
        if (indentedCode) {
            tokens.lastIndex = lineNext;
            continue;
        }
        if (text.startsWith('<!--', at)) {
            const close = findHtmlCommentEnd(text, at);
            if (close < 0 || close > limit)
                return { kind: 'comment', open: at };
            tokens.lastIndex = close;
            continue;
        }
        RAW_OPAQUE_OPEN_HEAD_RE.lastIndex = at;
        const rawTag = RAW_OPAQUE_OPEN_HEAD_RE.exec(text);
        if (rawTag && RAW_OPAQUE_OPEN_HEAD_RE.lastIndex <= limit) {
            const kind = rawTag[1].toLowerCase();
            const headEnd = RAW_OPAQUE_OPEN_HEAD_RE.lastIndex;
            const tagEnd = scanHtmlTagEnd(headEnd);
            if (tagEnd > 0) {
                if (isPairedRawTextWrapperToken(text.slice(at, tagEnd), pairedRaw)) {
                    tokens.lastIndex = tagEnd;
                    continue;
                }
                if (kind === 'style' && isHtml5SelfClosingTag(text, headEnd, tagEnd)) {
                    tokens.lastIndex = tagEnd;
                    continue;
                }
                const closeEnd = findHtmlOpaqueEnd(text, tagEnd, kind);
                if (closeEnd === null || closeEnd > limit)
                    return { kind, contentStart: tagEnd };
                tokens.lastIndex = closeEnd;
            }
        }
    }
    return null;
}
/** 计算前文遗留的不透明上下文在续写 `current` 中的闭合位置；若仍未闭合则返回 `null`。 */
function carryOverOpaqueEndInCurrent(previous, current, carry) {
    const joined = previous + current, boundary = previous.length;
    if (carry.kind === 'comment') {
        const close = findHtmlCommentEnd(joined, carry.open);
        return close < 0 || close <= boundary ? null : close - boundary;
    }
    if (carry.kind === 'fence') {
        const joinedCode = markdownCodeScanner(joined);
        const fence = joinedCode.fence(carry.start);
        if (fence)
            return !fence.closed || fence.end <= boundary ? null : fence.end - boundary;
        const inlineEnd = joinedCode.inlineEnd(carry.start);
        return inlineEnd === null || inlineEnd <= boundary ? null : inlineEnd - boundary;
    }
    const closeEnd = findHtmlOpaqueEnd(joined, carry.contentStart, carry.kind);
    return closeEnd === null || closeEnd <= boundary ? null : closeEnd - boundary;
}
/**
 * 跳过跨消息边界被拦腰截断的独占行自定义伪标签尾段（如 `<Adventurer` | ` Profile>\n...`），
 * 以及跨越边界的孤立自定义闭标签残片（如 `</Adventurer` | ` Profile> 正文`）。
 * 调用方须已确认前文末尾不处于未闭合代码/注释/`<script>`/`<style>` 内。
 */
function stripSplitCustomTagTail(previous, current, previousNames, pairedLower, pairedRaw, preservedCustom) {
    if (!previous || !current)
        return current;
    if (previous.endsWith('\n') || (previous.endsWith('\r') && current.startsWith('\n')))
        return current;
    const lineStart = previous.lastIndexOf('\n') + 1;
    const prefixSlice = previous.slice(lineStart);
    if (!prefixSlice.includes('<'))
        return current;
    const cr = current.indexOf('\r'), lf = current.indexOf('\n');
    const relLineEnd = cr >= 0 && (lf < 0 || cr < lf) ? cr : lf >= 0 ? lf : current.length;
    if (relLineEnd === 0)
        return current;
    const relLineNext = relLineEnd < current.length
        ? (current[relLineEnd] === '\r' && current[relLineEnd + 1] === '\n' ? relLineEnd + 2 : relLineEnd + 1)
        : current.length;
    const fullLine = prefixSlice + current.slice(0, relLineEnd);
    const standalone = extractStandaloneCustomTagLine(fullLine);
    if (standalone) {
        if (preservedCustom && standalone.names.some(name => preservedCustom.has(name)))
            return current;
        for (const name of standalone.names)
            previousNames.add(name);
        return current.slice(relLineNext);
    }
    const layout = scanBlockquoteAndIndent(fullLine);
    if (layout.indentedCode)
        return current;
    const prevBeforeLine = previous.slice(0, lineStart);
    const restAfterLine = current.slice(relLineNext);
    const trimmedFull = fullLine.slice(layout.contentStart).trimEnd();
    if (trimmedFull.startsWith('<') && trimmedFull.endsWith('>') && trimmedFull.indexOf('>') === trimmedFull.length - 1) {
        const multi = normalizeMultiWordToken(trimmedFull);
        if (multi && !multi.selfClosing) {
            if (!multi.closing) {
                if (isRawTextMultiWordPseudoTagToken(trimmedFull)) {
                    if (collectRawTextMultiWordPairs([fullLine, restAfterLine])?.has(multi.label)) {
                        pairedRaw.add(multi.label);
                        return restAfterLine;
                    }
                    augmentCrossTurnInlineRawPairs(fullLine, restAfterLine, pairedRaw);
                    if (pairedRaw.has(multi.label))
                        return restAfterLine;
                }
                else if (multi.firstLower
                    && collectLowercaseMultiWordPairs([trimmedFull, '</' + trimmedFull.slice(1)])?.has(multi.label)
                    && collectCrossPartCustomTags([fullLine, restAfterLine]).extraLowerPaired?.has(multi.label)) {
                    pairedLower.add(multi.label);
                    return restAfterLine;
                }
            }
            else if (isRawTextMultiWordPseudoTagToken(trimmedFull)) {
                if (pairedRaw.has(multi.label) || collectCrossPartCustomTags([prevBeforeLine, trimmedFull]).extraRawPaired?.has(multi.label)) {
                    pairedRaw.add(multi.label);
                    return restAfterLine;
                }
            }
            else if (multi.firstLower
                && (pairedLower.has(multi.label) || collectCrossPartCustomTags([prevBeforeLine, trimmedFull]).extraLowerPaired?.has(multi.label))) {
                pairedLower.add(multi.label);
                return restAfterLine;
            }
        }
    }
    if (previousNames.size === 0 && pairedLower.size === 0 && pairedRaw.size === 0 && !prefixSlice.includes('</'))
        return current;
    const scanEnd = createCustomTagTokenEndScanner(fullLine);
    const splitCol = prefixSlice.length;
    let pos = layout.contentStart;
    while (pos < splitCol) {
        const open = fullLine.indexOf('<', pos);
        if (open < 0 || open >= splitCol)
            break;
        const end = scanEnd(open);
        if (end >= splitCol) {
            const token = fullLine.slice(open, end + 1);
            if (token.startsWith('</')) {
                let matched = false;
                const name = customTagName(token);
                if (name !== null && previousNames.has(name) && !preservedCustom?.has(name)) {
                    matched = true;
                }
                else {
                    const multi = normalizeMultiWordToken(token);
                    if (multi && multi.closing) {
                        if (isRawTextMultiWordPseudoTagToken(token)
                            && (pairedRaw.has(multi.label) || collectCrossPartCustomTags([prevBeforeLine, token]).extraRawPaired?.has(multi.label))) {
                            pairedRaw.add(multi.label);
                            matched = true;
                        }
                        else if (multi.firstLower
                            && (pairedLower.has(multi.label) || collectCrossPartCustomTags([prevBeforeLine, token]).extraLowerPaired?.has(multi.label))) {
                            pairedLower.add(multi.label);
                            matched = true;
                        }
                    }
                }
                if (matched) {
                    let skip = end + 1 - splitCol;
                    if (open === layout.contentStart) {
                        while (skip < relLineEnd && (current[skip] === ' ' || current[skip] === '\t'))
                            skip++;
                    }
                    return current.slice(skip);
                }
            }
            break;
        }
        pos = end > open ? end + 1 : open + 1;
    }
    return current;
}
/**
 * 清理前文已出现过独占行自定义伪标签、续写中却以非独占形式闭合的孤立闭标签（如 `</Adventurer Profile> 正文`）。
 * 严格跳过 Markdown 围栏/行内/四空格缩进代码、注释、`<script>`/`<style>`，以及本段内新开且成对的同名标签（含带属性自定义元素）。
 */
function stripUnpairedClosingCustomTags(text, previousNames, startOffset = 0, pairedLower, pairedRaw) {
    const hasLower = Boolean(pairedLower && pairedLower.size > 0);
    const hasRaw = Boolean(pairedRaw && pairedRaw.size > 0);
    if ((previousNames.size === 0 && !hasLower && !hasRaw) || startOffset >= text.length || !text.includes('</', startOffset))
        return text;
    const codeText = startOffset > 0 ? text.slice(startOffset) : text;
    const code = markdownCodeScanner(codeText);
    const scanHtmlTagEnd = createHtmlTagEndScanner(text, text.length, false, startOffset);
    const ranges = [];
    const localDepth = new Map();
    let lineStart = 0, lineEnd = -1, lineNext = 0, lineText = '', lineLeadCleared = 0;
    let lineLayout = { quotePrefixEnd: 0, contentStart: 0, indentedCode: false };
    let lineScanEnd = null;
    const syncLine = (pos) => {
        if (pos >= lineStart && pos <= lineEnd)
            return;
        lineStart = text.lastIndexOf('\n', pos - 1) + 1;
        const lf = text.indexOf('\n', lineStart);
        if (lf < 0) {
            lineEnd = text.length;
            lineNext = text.length;
        }
        else {
            lineEnd = lf > lineStart && text[lf - 1] === '\r' ? lf - 1 : lf;
            lineNext = lf + 1;
        }
        lineText = text.slice(lineStart, lineEnd);
        lineLayout = scanBlockquoteAndIndent(lineText);
        lineLeadCleared = lineStart + lineLayout.contentStart;
        lineScanEnd = null;
    };
    const tokens = /<|`+|~{3,}/g;
    tokens.lastIndex = startOffset;
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        const at = token.index;
        if (token[0] !== '<') {
            const relCode = at - startOffset;
            const end = code.fence(relCode)?.end ?? code.inlineEnd(relCode);
            if (end !== null)
                tokens.lastIndex = startOffset + end;
            continue;
        }
        if (text.startsWith('<!--', at)) {
            const close = findHtmlCommentEnd(text, at);
            if (close < 0)
                break;
            tokens.lastIndex = close;
            continue;
        }
        syncLine(at);
        if (lineLayout.indentedCode) {
            tokens.lastIndex = lineNext;
            continue;
        }
        RAW_OPAQUE_OPEN_HEAD_RE.lastIndex = at;
        const rawTag = RAW_OPAQUE_OPEN_HEAD_RE.exec(text);
        if (rawTag) {
            const kind = rawTag[1].toLowerCase();
            const headEnd = RAW_OPAQUE_OPEN_HEAD_RE.lastIndex;
            const tagEnd = scanHtmlTagEnd(headEnd);
            if (tagEnd > 0 && !isPairedRawTextWrapperToken(text.slice(at, tagEnd), pairedRaw)
                && (kind !== 'style' || !isHtml5SelfClosingTag(text, headEnd, tagEnd))) {
                const closeEnd = findHtmlOpaqueEnd(text, tagEnd, kind);
                if (closeEnd === null)
                    break;
                tokens.lastIndex = closeEnd;
                continue;
            }
        }
        const rel = at - lineStart;
        lineScanEnd ??= createCustomTagTokenEndScanner(lineText);
        const relEnd = lineScanEnd(rel);
        if (relEnd <= rel)
            continue;
        const rawToken = lineText.slice(rel, relEnd + 1);
        const name = customTagName(rawToken);
        tokens.lastIndex = lineStart + relEnd + 1;
        let matchedName = name;
        let isClosing = rawToken.startsWith('</');
        let isSelfClosing = false;
        if (matchedName !== null) {
            if (!previousNames.has(matchedName)) {
                matchedName = null;
            }
            else if (!isClosing) {
                const head = CUSTOM_OPEN_HEAD_RE.exec(rawToken);
                isSelfClosing = Boolean(head && isHtml5SelfClosingTag(rawToken, 1 + head[1].length, rawToken.length));
            }
        }
        else if (hasLower || hasRaw) {
            const multi = normalizeMultiWordToken(rawToken);
            if (multi) {
                if (hasLower && multi.firstLower && !multi.selfClosing && pairedLower.has(multi.label)) {
                    matchedName = multi.label;
                    isClosing = multi.closing;
                }
                else if (hasRaw && pairedRaw.has(multi.label) && isRawTextMultiWordPseudoTagToken(rawToken)) {
                    matchedName = multi.label;
                    isClosing = multi.closing;
                    isSelfClosing = multi.selfClosing;
                }
            }
        }
        if (matchedName === null) {
            if (!isClosing) {
                const head = CUSTOM_OPEN_HEAD_RE.exec(rawToken);
                const fallbackName = head?.[1]?.toLowerCase();
                if (fallbackName !== undefined && previousNames.has(fallbackName)
                    && !isHtml5SelfClosingTag(rawToken, 1 + head[1].length, rawToken.length)) {
                    localDepth.set(fallbackName, (localDepth.get(fallbackName) ?? 0) + 1);
                }
            }
            continue;
        }
        if (!isClosing) {
            if (!isSelfClosing)
                localDepth.set(matchedName, (localDepth.get(matchedName) ?? 0) + 1);
            continue;
        }
        const depth = localDepth.get(matchedName) ?? 0;
        if (depth > 0) {
            localDepth.set(matchedName, depth - 1);
            continue;
        }
        const absEnd = lineStart + relEnd + 1;
        let wsAfter = relEnd + 1;
        while (wsAfter < lineText.length && (lineText[wsAfter] === ' ' || lineText[wsAfter] === '\t'))
            wsAfter++;
        const restBlank = wsAfter === lineText.length;
        const atLineLead = at === lineLeadCleared;
        if (atLineLead && restBlank) {
            if (lineLayout.quotePrefixEnd === 0)
                ranges.push({ start: lineStart, end: lineNext });
            else
                ranges.push({ start: lineStart + lineLayout.quotePrefixEnd, end: lineEnd });
            lineLeadCleared = lineNext;
        }
        else if (atLineLead) {
            const cutEnd = lineStart + wsAfter;
            ranges.push({ start: at, end: cutEnd });
            lineLeadCleared = cutEnd;
        }
        else {
            ranges.push({ start: at, end: absEnd });
        }
    }
    if (ranges.length === 0)
        return text;
    const out = [];
    let cursor = 0;
    for (const range of ranges) {
        if (range.start > cursor)
            out.push(text.slice(cursor, range.start));
        cursor = Math.max(cursor, range.end);
    }
    if (cursor < text.length)
        out.push(text.slice(cursor));
    return out.join('');
}
/**
 * 单个 < 或围栏前两个反引号没有足够信息判断为卡面；新文本到达后按完整 Markdown
 * 边界确认跨消息单元。完整的旧卡面不复制，只收起其后补写的可省略文档闭标签。
 */
function continuedHtml(previous, current, codeStart) {
    const pending = findIncompleteHtmlStart(previous);
    if (pending !== null && (codeStart === undefined || pending < codeStart))
        return { start: pending };
    if (!current)
        return undefined;
    const joined = previous + current, boundary = previous.length;
    let offset = 0;
    for (let count = 0; count < 128; count++) {
        const located = locateRenderedBlock(joined.slice(offset));
        if (!located)
            break;
        const start = offset + (located.fence?.start ?? located.start);
        const end = offset + (located.fence?.end ?? located.start + located.html.length);
        if (start >= boundary)
            break;
        if (end > boundary) {
            const old = locateRenderedBlock(previous.slice(start));
            if (!old || (old.fence?.start ?? old.start) > 0)
                return { start };
            const closing = /^\s*<\/html\s*>/i.exec(current);
            if (!old.fence && /<\/body\s*>\s*$/i.test(old.html) && closing
                && !previous.slice(start + old.start + old.html.length).trim())
                return { skip: closing[0].length };
            return undefined;
        }
        offset = end;
    }
    const start = findIncompleteHtmlStart(joined);
    if (start === null || start >= boundary)
        return undefined;
    const old = locateRenderedBlock(previous.slice(start));
    return !old || (old.fence?.start ?? old.start) > 0 ? { start } : undefined;
}
export function continuationDisplayText(events, seq, raw, rendered, sourceText, options) {
    const index = indexOf(events);
    const target = index.messages.get(seq);
    // 独立预览或不匹配的文本不能借用真实消息的展示边界。
    if (!target || body(target) !== raw)
        return rendered;
    return continuationStreamText(events, target.data.turn, seq, rendered, sourceText, options);
}
/** 先列出实际续写来源，存储层即可只读这些消息的物化快照，无需装载整份回复表。 */
export function continuationDisplaySources(events, seq, raw) {
    const index = indexOf(events), target = index.messages.get(seq);
    return !target || body(target) !== raw ? [] : continuationSources(index, { turn: target.data.turn, seq });
}
function continuationSources(index, target) {
    const sources = [];
    for (;;) {
        const turn = index.turns.get(target.turn);
        if (turn?.notice === undefined || turn.notice >= target.seq || turn.firstStop !== undefined && turn.firstStop < target.seq || !turn.previous)
            break;
        if (sources.length >= 64)
            throw new Error('续写展示来源超过 64 层预算');
        sources.push(turn.previous);
        // 正常 stop 是旧续写链的收口；仍检查该条回复自身的 opener。
        if (hasNormalAssistantStop(turn.previous))
            break;
        target = { turn: turn.previous.data.turn, seq: turn.previous.seq };
    }
    return sources;
}
/** 流式正文还没有持久 seq；只读公开事件快照中的真实续写 notice 和此前消息。 */
export function continuationStreamText(events, turnNumber, seq, rendered, sourceText, options) {
    const index = indexOf(events);
    let targetSeq = seq ?? Infinity;
    // 事件源先推送本条 stop 消息、父组件尚未同步 finalNode.seq 时，识别为同一条流式消息，避免一帧闪现原文。
    if (seq === undefined && rendered.length > 0) {
        const currentTurn = index.turns.get(turnNumber);
        if (currentTurn && currentTurn.firstStop !== undefined && !currentTurn.afterFirstStop) {
            const firstStopEvent = index.messages.get(currentTurn.firstStop);
            if (firstStopEvent && body(firstStopEvent).startsWith(rendered))
                targetSeq = currentTurn.firstStop;
        }
    }
    const sources = continuationSources(index, { turn: turnNumber, seq: targetSeq });
    if (!sources.length)
        return rendered;
    const prefix = [];
    let bytes = UTF8_ENCODER.encode(rendered).length;
    for (const previous of sources) {
        const raw = body(previous), materialized = sourceText ? sourceText(previous) : raw, text = materialized ?? raw;
        bytes += UTF8_ENCODER.encode(text).length;
        if (bytes > 256 * 1024)
            throw new Error('续写展示正文超过 256 KiB');
        prefix.push({ text, unavailable: materialized === undefined });
    }
    const parts = stripContinuedDisplayMetaParts([...prefix.reverse(), { text: rendered, unavailable: false }]);
    const before = parts.slice(0, -1), previous = before.map(part => part.text).join(''), current = parts.at(-1).text;
    const allowHtml = options?.allowHtml !== false;
    const code = continuedMarkdown(previous, current);
    const html = allowHtml ? continuedHtml(previous, current, code?.start) : undefined;
    const crossTarget = html && 'start' in html
        ? previous.slice(html.start) + current
        : html && 'skip' in html
            ? current.slice(html.skip)
            : code
                ? code.text
                : current;
    const cross = collectCrossPartCustomTags([previous, crossTarget]);
    const preservedCustom = cross.preservedCustomElements;
    const previousCustomNames = collectStandaloneCustomTagNames(previous);
    if (preservedCustom) {
        for (const name of preservedCustom)
            previousCustomNames.delete(name);
    }
    const pairedLower = new Set(cross.extraLowerPaired);
    const pairedRaw = new Set(cross.extraRawPaired);
    augmentCrossTurnInlineRawPairs(previous, crossTarget, pairedRaw);
    if (!html) {
        if (code)
            return stripUnpairedClosingCustomTags(code.text, previousCustomNames, 0, pairedLower, pairedRaw);
        const carry = unclosedOpaqueContextBefore(previous, previous.length, pairedRaw);
        if (carry) {
            const afterOpaque = carryOverOpaqueEndInCurrent(previous, current, carry);
            return afterOpaque === null ? current : stripUnpairedClosingCustomTags(current, previousCustomNames, afterOpaque, pairedLower, pairedRaw);
        }
        const resolved = stripSplitCustomTagTail(previous, current, previousCustomNames, pairedLower, pairedRaw, preservedCustom);
        return stripUnpairedClosingCustomTags(resolved, previousCustomNames, 0, pairedLower, pairedRaw);
    }
    if ('skip' in html)
        return stripUnpairedClosingCustomTags(current.slice(html.skip), previousCustomNames, 0, pairedLower, pairedRaw);
    const pending = html.start;
    let offset = 0;
    for (const part of before) {
        offset += part.text.length;
        if (offset > pending && part.unavailable)
            throw new Error('续写卡面前文中的模板尚未提交，不能在显示刷新时重新执行');
    }
    return stripUnpairedClosingCustomTags(previous.slice(pending) + current, previousCustomNames, 0, pairedLower, pairedRaw);
}
