/**
 * 宿主 `MarkdownText` 展示归一化：
 * `@deepseek-ai/dsh-client-ui-primitives` 的 `MarkdownText` 会把所有原始 HTML 节点按字面文本
 * 输出，且行首 HTML 标签会触发 CommonMark Type 6/7 HTML 块、吞掉后续代码围栏与标题。
 *
 * 本模块仅在客户端渲染 `kind: 'markdown'` 文本前调用，不修改会话存储与入模上下文：
 * - 严格保护围栏代码块（含流式未闭合围栏）、行内代码与四空格缩进代码块；
 * - 将酒馆角色卡/展示正则常见的安全格式化标签（`<br>`、`<hr>`、`http(s)` `<img>`/`<a>`、
 *   `<pre>`/`<code>`/`<kbd>`、`<ruby>` 注音、无属性 `<center>`、安全 `<p>`/`<h1>`-`<h6>`/`<blockquote>`、
 *   纯样式 `<font>`/`<span>`/`<small>`/`<big>`/`<mark>`/`<u>`/`<ins>`、
 *   满足 CommonMark 边界的纯样式 `<b>`/`<strong>`/`<i>`/`<em>`/`<s>`/`<del>`/`<strike>`）
 *   转为宿主 `MarkdownText` 可直接渲染的纯净 Markdown，并清理会吞掉代码围栏的孤立闭合块标签。
 */
import { findGfmTableLines, markdownCodeScanner } from './markdownCode.js';
import { collectAttributedCustomElementNames, createCustomTagTokenEndScanner, customTagName, isAutolinkToken, isRawTextMultiWordPseudoTagToken, scanCustomTagTokenEnd, } from './plainDetailsSyntax.js';
const FONT_SAFE_ATTRS = new Set(['color', 'size', 'face', 'style', 'class', 'title', 'dir', 'lang']);
const SPAN_SAFE_ATTRS = new Set(['style', 'class', 'title', 'dir', 'lang']);
const ANCHOR_SAFE_ATTRS = new Set(['href', 'title', 'target', 'rel', 'class', 'style', 'dir', 'lang']);
const BLOCK_SAFE_ATTRS = new Set(['style', 'class', 'align', 'dir', 'lang']);
const QUOTE_SAFE_ATTRS = new Set(['style', 'class', 'dir', 'lang', 'cite']);
const HR_SAFE_ATTRS = new Set(['style', 'class', 'width', 'size', 'color', 'align', 'noshade']);
const BR_SAFE_ATTRS = new Set(['style', 'class', 'clear']);
const PRESENTATIONAL_WRAPPER_NAMES = new Set(['font', 'span', 'small', 'big', 'mark', 'u', 'ins']);
const BASIC_ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
};
const isSpace = (ch) => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f';
const isUnicodeWhitespace = (ch) => !ch || /\s/.test(ch);
const isUnicodePunctuation = (ch) => Boolean(ch) && /[\p{P}\p{S}]/u.test(ch);
const isCjkChar = (ch) => Boolean(ch)
    && /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u.test(ch);
function isWhitespaceSpan(value, start, end) {
    for (let i = start; i < end; i++) {
        if (!/\s/.test(value[i]))
            return false;
    }
    return true;
}
function hasOddBackslashesBefore(value, endIndex) {
    let count = 0;
    for (let i = endIndex - 1; i >= 0 && value[i] === '\\'; i--)
        count++;
    return count % 2 === 1;
}
function decodeBasicEntities(value) {
    if (!value.includes('&'))
        return value;
    return value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (raw, dec, hex, named) => {
        if (named !== undefined) {
            const key = named.toLowerCase();
            return Object.hasOwn(BASIC_ENTITIES, key) ? BASIC_ENTITIES[key] : raw;
        }
        const cp = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
        if (!Number.isSafeInteger(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff))
            return raw;
        if ((cp <= 0x1f && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) || (cp >= 0x7f && cp <= 0x9f))
            return raw;
        return String.fromCodePoint(cp);
    });
}
// HTML 标签属性扫描 8 状态自动机：0=before-name, 1=name, 2=after-name, 3=before-value, 4=unquoted, 5=quoted-", 6=quoted-', 7=after-value
function stepHtmlTagState(state, ch) {
    if (state === 5)
        return ch === '"' ? 7 : 5;
    if (state === 6)
        return ch === "'" ? 7 : 6;
    if (state === 0)
        return isSpace(ch) || ch === '/' ? 0 : 1;
    if (state === 1) {
        if (isSpace(ch))
            return 2;
        if (ch === '=')
            return 3;
        if (ch === '/')
            return 0;
        return 1;
    }
    if (state === 2) {
        if (isSpace(ch))
            return 2;
        if (ch === '=')
            return 3;
        if (ch === '/')
            return 0;
        return 1;
    }
    if (state === 3) {
        if (isSpace(ch))
            return 3;
        if (ch === '"')
            return 5;
        if (ch === "'")
            return 6;
        return 4;
    }
    if (state === 4)
        return isSpace(ch) ? 0 : 4;
    return isSpace(ch) || ch === '/' ? 0 : 1;
}
function parseTagHeadAt(text, start, limit) {
    if (start >= limit || text[start] !== '<')
        return null;
    let pos = start + 1;
    if (pos >= limit)
        return null;
    let closing = false;
    if (text[pos] === '/') {
        closing = true;
        pos++;
    }
    const nameStart = pos;
    if (pos >= limit || !/[A-Za-z]/.test(text[pos]))
        return null;
    while (pos < limit && /[A-Za-z0-9:-]/.test(text[pos]))
        pos++;
    if (pos >= limit)
        return null;
    if (text[pos] !== '>' && text[pos] !== '/' && !isSpace(text[pos]))
        return null;
    return { closing, name: text.slice(nameStart, pos).toLowerCase(), attrsStart: pos };
}
/**
 * 线性 HTML 标签扫描器：普通输入零额外分配；遇到振荡引号（如 `<span a="x"b="...`）
 * 超过步数阈值时惰性分配 8 状态 `Uint8Array` 失败记忆表，确保最坏情况严格 O(N)。
 */
function createHtmlTagParser(text, limit = text.length) {
    const lastGt = limit > 0 ? text.lastIndexOf('>', limit - 1) : -1;
    const memoThreshold = Math.max(4096, limit * 2);
    let totalSteps = 0;
    let failedStates = null;
    const markFailed = (start, stop) => {
        const table = failedStates;
        if (!table)
            return;
        let state = 0;
        for (let i = start; i < stop; i++) {
            const bit = 1 << state;
            if ((table[i] & bit) !== 0)
                break;
            table[i] |= bit;
            state = stepHtmlTagState(state, text[i]);
        }
    };
    return (start) => {
        if (start >= lastGt)
            return null;
        const head = parseTagHeadAt(text, start, limit);
        if (!head)
            return null;
        if (head.closing) {
            let pos = head.attrsStart;
            while (pos < limit && isSpace(text[pos]))
                pos++;
            if (pos < limit && text[pos] === '>') {
                return {
                    start,
                    end: pos + 1,
                    closing: true,
                    name: head.name,
                    rawAttrs: text.slice(head.attrsStart, pos),
                    selfClosing: false,
                };
            }
            return null;
        }
        let state = 0;
        let i = head.attrsStart;
        for (; i < limit; i++) {
            if (failedStates !== null && (failedStates[i] & (1 << state)) !== 0) {
                markFailed(head.attrsStart, i);
                return null;
            }
            const ch = text[i];
            if (state !== 5 && state !== 6) {
                if (ch === '<') {
                    totalSteps += i - head.attrsStart + 1;
                    if (failedStates === null && totalSteps > memoThreshold)
                        failedStates = new Uint8Array(limit);
                    if (failedStates !== null)
                        markFailed(head.attrsStart, i + 1);
                    return null;
                }
                if (ch === '>') {
                    let selfClosing = false;
                    let attrsEnd = i;
                    if (i > head.attrsStart && text[i - 1] === '/'
                        && (state === 0 || state === 1 || state === 2 || state === 7)) {
                        // 确认尾部 `/` 不属于未引号属性值。
                        selfClosing = true;
                        attrsEnd = i - 1;
                    }
                    return {
                        start,
                        end: i + 1,
                        closing: false,
                        name: head.name,
                        rawAttrs: text.slice(head.attrsStart, attrsEnd),
                        selfClosing,
                    };
                }
            }
            state = stepHtmlTagState(state, ch);
        }
        totalSteps += i - head.attrsStart;
        if (failedStates === null && totalSteps > memoThreshold)
            failedStates = new Uint8Array(limit);
        if (failedStates !== null)
            markFailed(head.attrsStart, i);
        return null;
    };
}
/** 扫描单个 HTML 标签，正确跳过属性引号内的 `>` 与 `<`。 */
function parseHtmlTagAt(text, start, limit = text.length) {
    const head = parseTagHeadAt(text, start, limit);
    if (!head)
        return null;
    if (head.closing) {
        let pos = head.attrsStart;
        while (pos < limit && isSpace(text[pos]))
            pos++;
        if (pos < limit && text[pos] === '>') {
            return {
                start,
                end: pos + 1,
                closing: true,
                name: head.name,
                rawAttrs: text.slice(head.attrsStart, pos),
                selfClosing: false,
            };
        }
        return null;
    }
    let state = 0;
    for (let i = head.attrsStart; i < limit; i++) {
        const ch = text[i];
        if (state !== 5 && state !== 6) {
            if (ch === '<')
                return null;
            if (ch === '>') {
                let selfClosing = false;
                let attrsEnd = i;
                if (i > head.attrsStart && text[i - 1] === '/'
                    && (state === 0 || state === 1 || state === 2 || state === 7)) {
                    selfClosing = true;
                    attrsEnd = i - 1;
                }
                return {
                    start,
                    end: i + 1,
                    closing: false,
                    name: head.name,
                    rawAttrs: text.slice(head.attrsStart, attrsEnd),
                    selfClosing,
                };
            }
        }
        state = stepHtmlTagState(state, ch);
    }
    return null;
}
/** 解析标签属性；出现任何 `on*` 事件属性或畸形引号时返回 `null`。 */
function parseSafeTagAttrs(rawAttrs) {
    const attrs = new Map();
    let i = 0;
    const len = rawAttrs.length;
    while (i < len) {
        while (i < len && (isSpace(rawAttrs[i]) || rawAttrs[i] === '/'))
            i++;
        if (i >= len)
            break;
        const nameStart = i;
        while (i < len && !isSpace(rawAttrs[i]) && rawAttrs[i] !== '=' && rawAttrs[i] !== '/')
            i++;
        const name = rawAttrs.slice(nameStart, i).toLowerCase();
        if (!name || !/^[a-z_:][a-z0-9_.:-]*$/i.test(name))
            return null;
        if (name.startsWith('on'))
            return null;
        while (i < len && isSpace(rawAttrs[i]))
            i++;
        let value = '';
        if (i < len && rawAttrs[i] === '=') {
            i++;
            while (i < len && isSpace(rawAttrs[i]))
                i++;
            if (i >= len)
                return null;
            const q = rawAttrs[i];
            if (q === '"' || q === "'") {
                i++;
                const valStart = i;
                const close = rawAttrs.indexOf(q, i);
                if (close < 0)
                    return null;
                value = rawAttrs.slice(valStart, close);
                i = close + 1;
            }
            else {
                const valStart = i;
                while (i < len && !isSpace(rawAttrs[i]))
                    i++;
                value = rawAttrs.slice(valStart, i);
            }
        }
        attrs.set(name, value);
    }
    return attrs;
}
function hasOnlyAttrs(attrs, allowed) {
    for (const key of attrs.keys()) {
        if (!allowed.has(key))
            return false;
    }
    return true;
}
/** 按 CommonMark §2.2/§5.1 四列制表位拆出引用块前缀与后续内容缩进列数。 */
function lineLayout(line) {
    let index = 0;
    let col = 0;
    let quotePrefixEnd = 0;
    let carryIndent = 0;
    while (index < line.length) {
        let probe = index;
        let probeCol = col;
        let spaces = carryIndent;
        while (probe < line.length && spaces < 4) {
            const ch = line[probe];
            if (ch === ' ') {
                spaces++;
                probeCol++;
                probe++;
            }
            else if (ch === '\t') {
                const width = 4 - (probeCol % 4);
                if (spaces + width >= 4)
                    break;
                spaces += width;
                probeCol += width;
                probe++;
            }
            else {
                break;
            }
        }
        if (spaces >= 4 || line[probe] !== '>')
            break;
        probe++;
        probeCol++;
        carryIndent = 0;
        if (probe < line.length) {
            if (line[probe] === ' ') {
                probe++;
                probeCol++;
            }
            else if (line[probe] === '\t') {
                const width = 4 - (probeCol % 4);
                probe++;
                quotePrefixEnd = probe;
                index = probe;
                col = probeCol + width;
                carryIndent = width - 1;
                continue;
            }
        }
        index = probe;
        col = probeCol;
        quotePrefixEnd = probe;
    }
    let indentCols = carryIndent;
    while (index < line.length) {
        const ch = line[index];
        if (ch === ' ') {
            indentCols++;
            col++;
            index++;
        }
        else if (ch === '\t') {
            const width = 4 - (col % 4);
            indentCols += width;
            col += width;
            index++;
        }
        else {
            break;
        }
    }
    return {
        quotePrefix: line.slice(0, quotePrefixEnd),
        contentStart: index,
        indentCols,
        contentCol: col,
    };
}
const SINGLE_LIST_MARKER_RE = /^(?:[-+*]|\d{1,9}[.)])[ \t]+/;
const LIST_MARKER_HEAD_Y_RE = /(?:[-+*]|\d{1,9}[.)])(?=[ \t])/y;
function quoteDepthOf(quotePrefix) {
    let depth = 0;
    for (let i = 0; i < quotePrefix.length; i++) {
        if (quotePrefix[i] === '>')
            depth++;
    }
    return depth;
}
/** 扫描列表标记前缀并按 CommonMark 列表项缩进规则判定标记后额外缩进是否达到 4 列缩进代码。 */
function scanListMarkersAt(content, startCol) {
    let pos = 0;
    let col = startCol;
    for (let depth = 0; depth < 8 && pos < content.length; depth++) {
        LIST_MARKER_HEAD_Y_RE.lastIndex = pos;
        const m = LIST_MARKER_HEAD_Y_RE.exec(content);
        if (!m)
            break;
        pos += m[0].length;
        col += m[0].length;
        let extraCols = 0;
        if (content[pos] === ' ') {
            pos++;
            col++;
        }
        else if (content[pos] === '\t') {
            const tabWidth = 4 - (col % 4);
            pos++;
            col += tabWidth;
            extraCols = tabWidth - 1;
            if (extraCols >= 4)
                return { prefixLen: pos, indentedCode: true };
        }
        while (pos < content.length && (content[pos] === ' ' || content[pos] === '\t')) {
            const w = content[pos] === '\t' ? 4 - (col % 4) : 1;
            extraCols += w;
            col += w;
            if (extraCols >= 4)
                return { prefixLen: pos, indentedCode: true };
            pos++;
        }
    }
    return { prefixLen: pos, indentedCode: false };
}
/** 拆出列表项行首的标记前缀（仅当标记后不构成 4 列列表缩进代码且紧跟 `<` 时返回）。 */
function splitListMarkerBeforeTag(content, startCol = 0) {
    const scanned = scanListMarkersAt(content, startCol);
    if (scanned.indentedCode || scanned.prefixLen === 0 || content[scanned.prefixLen] !== '<')
        return null;
    return { listPrefix: content.slice(0, scanned.prefixLen), rest: content.slice(scanned.prefixLen) };
}
function isListIndentedCodeLine(line, layout) {
    if (layout.contentStart >= line.length)
        return false;
    return scanListMarkersAt(line.slice(layout.contentStart), layout.contentCol).indentedCode;
}
/** 判定一行（含可选列表项前缀）是否为单个围栏/多行代码占位符行。 */
function isFenceLine(trimmed, mask) {
    if (isSingleFencePlaceholderLine(trimmed, mask))
        return true;
    if (!mask.prefix || !trimmed.includes(mask.prefix))
        return false;
    let pos = 0;
    for (let depth = 0; depth < 8 && pos < trimmed.length; depth++) {
        const m = SINGLE_LIST_MARKER_RE.exec(trimmed.slice(pos));
        if (!m)
            break;
        pos += m[0].length;
    }
    return pos > 0 && isSingleFencePlaceholderLine(trimmed.slice(pos), mask);
}
/** 计算每一行是否处于 CommonMark 缩进代码块内（不误判列表续行与段落续行，围栏占位符后允许缩进代码）。 */
function findIndentedCodeLines(lines, mask) {
    const result = new Set();
    let canStartIndented = true;
    let prevQuoteDepth = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const layout = lineLayout(line);
        const quoteDepth = quoteDepthOf(layout.quotePrefix);
        if (quoteDepth !== prevQuoteDepth) {
            canStartIndented = true;
            prevQuoteDepth = quoteDepth;
        }
        const content = line.slice(layout.contentStart);
        if (!content) {
            canStartIndented = true;
            continue;
        }
        if (mask && isSingleFencePlaceholderLine(content.trim(), mask)) {
            canStartIndented = true;
            continue;
        }
        if (layout.indentCols >= 4 && canStartIndented) {
            result.add(i);
            canStartIndented = true;
            continue;
        }
        // 标题或分割线后可开启缩进代码块，段落与列表项后不可中断。
        canStartIndented = /^(?:#{1,6}(?:[ \t]|$)|(?:[-*_][ \t]*){3,}$)/.test(content);
    }
    return result;
}
function getHostLineCache(text, mask) {
    if (mask.lineCache && mask.lineCache.text === text)
        return mask.lineCache;
    const { lines, breaks } = splitLinesWithBreaks(text);
    const entry = { text, lines, breaks };
    mask.lineCache = entry;
    return entry;
}
function getReadonlyLinesAndIndented(text, mask) {
    const entry = getHostLineCache(text, mask);
    const indented = (entry.indented ??= findIndentedCodeLines(entry.lines, mask));
    return { lines: entry.lines, breaks: entry.breaks, indented };
}
function getLinesAndIndented(text, mask) {
    const entry = getHostLineCache(text, mask);
    const indented = (entry.indented ??= findIndentedCodeLines(entry.lines, mask));
    return { lines: entry.lines.slice(), breaks: entry.breaks.slice(), indented };
}
function getLinesIndentedTables(text, mask) {
    const entry = getHostLineCache(text, mask);
    const indented = (entry.indented ??= findIndentedCodeLines(entry.lines, mask));
    const tableLines = (entry.tableLines ??= findGfmTableLines(text));
    return { lines: entry.lines.slice(), breaks: entry.breaks.slice(), indented, tableLines };
}
function getCachedGfmTableLines(text, mask) {
    if (mask.lineCache && mask.lineCache.text === text) {
        return (mask.lineCache.tableLines ??= findGfmTableLines(text));
    }
    return findGfmTableLines(text);
}
/** 用唯一占位符保护 Markdown 围栏代码（含流式未闭合围栏）与行内代码，并支持后续 pass 动态登记新生成的代码块。 */
function maskMarkdownCode(text) {
    const ranges = [];
    if (text.includes('`') || text.includes('~~~')) {
        const scanner = markdownCodeScanner(text);
        const tokens = /`+|~{3,}/g;
        for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
            const at = token.index;
            const fence = scanner.fence(at);
            if (fence) {
                let end = fence.end;
                while (end > at && (text[end - 1] === '\n' || text[end - 1] === '\r'))
                    end--;
                ranges.push({ start: at, end });
                tokens.lastIndex = Math.max(fence.end, at + 1);
                continue;
            }
            const inlineEnd = scanner.inlineEnd(at);
            if (inlineEnd !== null) {
                ranges.push({ start: at, end: inlineEnd });
                tokens.lastIndex = inlineEnd;
            }
        }
    }
    const saved = [];
    const mask = {
        masked: text,
        prefix: '',
        suffix: '',
        saved,
        protect(original) {
            if (!mask.prefix) {
                let candidate = '\uE000tavernHm';
                while (text.includes(candidate))
                    candidate += 'X';
                mask.prefix = candidate;
                mask.suffix = '\uE001';
            }
            const index = saved.length;
            saved.push(original);
            return `${mask.prefix}${index}${mask.suffix}`;
        },
        restore(value) {
            if (!mask.prefix || saved.length === 0 || !value.includes(mask.prefix))
                return value;
            const pattern = new RegExp(`${mask.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)${mask.suffix}`, 'g');
            return value.replace(pattern, (_raw, index) => saved[Number(index)] ?? '');
        },
    };
    if (ranges.length === 0)
        return mask;
    let masked = '';
    let cursor = 0;
    for (const range of ranges) {
        masked += text.slice(cursor, range.start) + mask.protect(text.slice(range.start, range.end));
        cursor = range.end;
    }
    masked += text.slice(cursor);
    mask.masked = masked;
    return mask;
}
function codePointAtStart(value, index) {
    if (index < 0 || index >= value.length)
        return '';
    const first = value.charCodeAt(index);
    if (first >= 0xd800 && first <= 0xdbff && index + 1 < value.length) {
        const second = value.charCodeAt(index + 1);
        if (second >= 0xdc00 && second <= 0xdfff)
            return value.slice(index, index + 2);
    }
    return value[index];
}
function codePointAtEnd(value, index) {
    if (index < 0 || index >= value.length)
        return '';
    const last = value.charCodeAt(index);
    if (last >= 0xdc00 && last <= 0xdfff && index > 0) {
        const prev = value.charCodeAt(index - 1);
        if (prev >= 0xd800 && prev <= 0xdbff)
            return value.slice(index - 1, index + 1);
    }
    return value[index];
}
/** 将行内占位符边界字符还原为真实源码完整码点（含 emoji/扩展汉字代理对），确保 CommonMark 左右贴合判断准确。 */
function boundaryChar(text, index, side, mask) {
    if (index < 0 || index >= text.length)
        return '';
    const ch = text[index];
    if (!mask.prefix)
        return side === 'start' ? codePointAtStart(text, index) : codePointAtEnd(text, index);
    if (side === 'start' && ch === mask.prefix[0] && text.startsWith(mask.prefix, index)) {
        const close = text.indexOf(mask.suffix, index + mask.prefix.length);
        if (close > 0) {
            const original = mask.saved[Number(text.slice(index + mask.prefix.length, close))];
            if (original)
                return codePointAtStart(original, 0);
        }
    }
    if (side === 'end' && ch === mask.suffix) {
        const open = text.lastIndexOf(mask.prefix, index);
        if (open >= 0) {
            const idxStr = text.slice(open + mask.prefix.length, index);
            if (/^\d+$/.test(idxStr)) {
                const original = mask.saved[Number(idxStr)];
                if (original)
                    return codePointAtEnd(original, original.length - 1);
            }
        }
    }
    return side === 'start' ? codePointAtStart(text, index) : codePointAtEnd(text, index);
}
function splitLinesWithBreaks(text) {
    const lines = [];
    const breaks = [];
    const re = /\r?\n/g;
    let start = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
        lines.push(text.slice(start, m.index));
        breaks.push(m[0]);
        start = re.lastIndex;
    }
    lines.push(text.slice(start));
    return { lines, breaks };
}
function joinLinesWithBreaks(lines, breaks) {
    let out = '';
    for (let i = 0; i < lines.length; i++) {
        out += lines[i];
        if (i < breaks.length)
            out += breaks[i];
    }
    return out;
}
/** 判断裁剪后的整行内容是否仅由单个围栏/多行代码占位符构成（行内代码或多段占位符行返回 false）。 */
function isSingleFencePlaceholderLine(content, mask) {
    if (!mask.prefix || !content.startsWith(mask.prefix) || !content.endsWith(mask.suffix))
        return false;
    const body = content.slice(mask.prefix.length, content.length - mask.suffix.length);
    if (!/^\d+$/.test(body))
        return false;
    const original = mask.saved[Number(body)];
    return original !== undefined && (original.includes('\n') || /^(`{3,}|~{3,})/.test(original));
}
function hasTrailingOddBackslashes(value) {
    let count = 0;
    for (let i = value.length - 1; i >= 0 && value[i] === '\\'; i--)
        count++;
    return count % 2 === 1;
}
function isSafeHttpUrl(url) {
    return /^https?:\/\/[^\s/<>]+/i.test(url) && !/[\r\n\t\u0000-\u001f\u007f<>]/.test(url);
}
function encodeMarkdownUrl(url, inTable) {
    return url
        .replace(/[ ()<>\\]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
        .replace(/\|/g, inTable ? '%7C' : '|');
}
const CLOSE_PRE_RE = /<\/pre\s*>/gi;
const CLOSE_CODE_RE = /<\/code\s*>/gi;
const CLOSE_KBD_RE = /<\/kbd\s*>/gi;
const CLOSE_RUBY_RE = /<\/ruby\s*>/gi;
const CLOSE_RUBY_INNER_RE = {
    rt: /<\/rt\s*>/gi,
    rb: /<\/rb\s*>/gi,
    rp: /<\/rp\s*>/gi,
};
const CLOSE_A_RE = /<\/a\s*>/gi;
/** Pass 0：将安全 `<pre>` / `<pre><code>` 转为围栏代码块并立即受 mask 保护，避免后续 pass 改写内部文本。 */
function convertSafePreBlocks(text, mask) {
    if (!/<pre(?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented, tableLines } = getLinesIndentedTables(text, mask);
    const lineStarts = [];
    let off = 0;
    for (let i = 0; i < lines.length; i++) {
        lineStarts.push(off);
        off += lines[i].length + (i < breaks.length ? breaks[i].length : 0);
    }
    const lineOf = (pos) => {
        let lo = 0, hi = lineStarts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (lineStarts[mid] <= pos)
                lo = mid;
            else
                hi = mid - 1;
        }
        return lo;
    };
    const parseTag = createHtmlTagParser(text);
    let out = '';
    let cursor = 0;
    let pos = 0;
    let changed = false;
    while (pos < text.length) {
        const open = text.indexOf('<', pos);
        if (open < 0)
            break;
        const tag = parseTag(open);
        if (!tag || tag.closing || tag.selfClosing || tag.name !== 'pre') {
            pos = tag ? tag.end : open + 1;
            continue;
        }
        const openLineIdx = lineOf(tag.start);
        if (indented.has(openLineIdx) || tableLines.has(openLineIdx)) {
            pos = tag.end;
            continue;
        }
        const preAttrs = parseSafeTagAttrs(tag.rawAttrs);
        if (!preAttrs || !hasOnlyAttrs(preAttrs, BLOCK_SAFE_ATTRS)) {
            pos = tag.end;
            continue;
        }
        CLOSE_PRE_RE.lastIndex = tag.end;
        const closeMatch = CLOSE_PRE_RE.exec(text);
        if (!closeMatch)
            break;
        const closeEnd = CLOSE_PRE_RE.lastIndex;
        if (tableLines.has(lineOf(closeMatch.index))) {
            pos = closeEnd;
            continue;
        }
        let rawBody = text.slice(tag.end, closeMatch.index);
        let lang = '';
        const trimmedBody = rawBody.trim();
        const maybeCode = parseHtmlTagAt(trimmedBody, 0);
        if (maybeCode && !maybeCode.closing && !maybeCode.selfClosing && maybeCode.name === 'code') {
            const codeAttrs = parseSafeTagAttrs(maybeCode.rawAttrs);
            const closeCode = /<\/code\s*>$/i.exec(trimmedBody.slice(maybeCode.end));
            if (codeAttrs && hasOnlyAttrs(codeAttrs, SPAN_SAFE_ATTRS) && closeCode) {
                const cls = codeAttrs.get('class') ?? '';
                const langMatch = /\b(?:language|lang)-([a-z0-9_+-]+)\b/i.exec(cls);
                if (langMatch)
                    lang = langMatch[1];
                rawBody = trimmedBody.slice(maybeCode.end, maybeCode.end + closeCode.index);
            }
        }
        const restoredBody = mask.restore(rawBody);
        if (restoredBody.includes('<') || restoredBody.includes('>')) {
            pos = closeEnd;
            continue;
        }
        const decoded = decodeBasicEntities(restoredBody.replace(/^\r?\n/, '').replace(/\r?\n$/, ''));
        let maxRun = 2;
        for (const m of decoded.matchAll(/`+/g))
            if (m[0].length > maxRun)
                maxRun = m[0].length;
        const fence = '`'.repeat(maxRun + 1);
        const outerPrefix = lineLayout(lines[openLineIdx]).quotePrefix;
        const bodyLines = decoded.split(/\r?\n/).map(l => {
            const clean = outerPrefix && l.startsWith(outerPrefix) ? l.slice(outerPrefix.length) : l;
            return `${outerPrefix}${clean}`;
        }).join('\n');
        const fenced = `${outerPrefix}${fence}${lang}\n${bodyLines}\n${outerPrefix}${fence}`;
        const placeholder = mask.protect(fenced);
        const beforeOnLine = text.slice(lineStarts[openLineIdx], tag.start).slice(outerPrefix.length);
        let afterPos = closeEnd;
        while (afterPos < text.length && (text[afterPos] === ' ' || text[afterPos] === '\t'))
            afterPos++;
        const needLead = beforeOnLine.trim() !== '' ? `\n${outerPrefix.trimEnd()}\n` : '';
        const needTrail = closeEnd < text.length && afterPos < text.length && text[afterPos] !== '\n' && text[afterPos] !== '\r'
            ? `\n${outerPrefix.trimEnd()}\n${outerPrefix}`
            : '';
        if (needLead) {
            out += text.slice(cursor, tag.start).replace(/[ \t]+$/, '') + needLead + placeholder + needTrail;
        }
        else {
            const cutTo = Math.max(cursor, lineStarts[openLineIdx]);
            out += text.slice(cursor, cutTo) + placeholder + needTrail;
        }
        cursor = closeEnd;
        pos = closeEnd;
        changed = true;
    }
    if (!changed)
        return text;
    out += text.slice(cursor);
    return out;
}
/** Pass 0b：将单行安全 `<code>` / `<kbd>` 转为 Markdown 行内代码并立即受 mask 保护。 */
function convertSafeInlineCode(text, mask) {
    if (!/<(?:code|kbd)(?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented, tableLines } = getLinesIndentedTables(text, mask);
    let changed = false;
    for (let i = 0; i < lines.length; i++) {
        if (indented.has(i))
            continue;
        const line = lines[i];
        if (!/<(?:code|kbd)(?=[\s/>])/i.test(line))
            continue;
        const inTable = tableLines.has(i);
        const parseTag = createHtmlTagParser(line);
        let noCloseCode = false;
        let noCloseKbd = false;
        let out = '';
        let cursor = 0;
        let pos = 0;
        let lineChanged = false;
        while (pos < line.length) {
            if (noCloseCode && noCloseKbd)
                break;
            const open = line.indexOf('<', pos);
            if (open < 0)
                break;
            const tag = parseTag(open);
            if (!tag || tag.closing || tag.selfClosing || (tag.name !== 'code' && tag.name !== 'kbd')) {
                pos = tag ? tag.end : open + 1;
                continue;
            }
            if ((tag.name === 'code' && noCloseCode) || (tag.name === 'kbd' && noCloseKbd)) {
                pos = tag.end;
                continue;
            }
            const attrs = parseSafeTagAttrs(tag.rawAttrs);
            if (!attrs || !hasOnlyAttrs(attrs, SPAN_SAFE_ATTRS)) {
                pos = tag.end;
                continue;
            }
            const closeRe = tag.name === 'code' ? CLOSE_CODE_RE : CLOSE_KBD_RE;
            closeRe.lastIndex = tag.end;
            const closeMatch = closeRe.exec(line);
            if (!closeMatch) {
                if (tag.name === 'code')
                    noCloseCode = true;
                else
                    noCloseKbd = true;
                pos = tag.end;
                continue;
            }
            const closeEnd = closeRe.lastIndex;
            const inner = mask.restore(line.slice(tag.end, closeMatch.index));
            if (!inner || inner.includes('<') || inner.includes('>')) {
                pos = closeEnd;
                continue;
            }
            let decoded = decodeBasicEntities(inner);
            if (inTable)
                decoded = decoded.replace(/\|/g, '\\|');
            let maxRun = 0;
            for (const m of decoded.matchAll(/`+/g))
                if (m[0].length > maxRun)
                    maxRun = m[0].length;
            const fence = '`'.repeat(maxRun + 1);
            const needsPad = decoded.startsWith('`') || decoded.endsWith('`')
                || (decoded.startsWith(' ') && decoded.endsWith(' ') && /[^ ]/.test(decoded));
            const span = needsPad ? `${fence} ${decoded} ${fence}` : `${fence}${decoded}${fence}`;
            out += line.slice(cursor, tag.start) + mask.protect(span);
            cursor = closeEnd;
            pos = closeEnd;
            lineChanged = true;
        }
        if (lineChanged) {
            out += line.slice(cursor);
            lines[i] = out;
            changed = true;
        }
    }
    return changed ? joinLinesWithBreaks(lines, breaks) : text;
}
/** Pass 1：将安全 `http(s)` `<img>` 转为标准 Markdown 图片语法 `![alt](src)`。 */
function convertSafeImages(text, mask) {
    if (!/<img(?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented, tableLines } = getLinesIndentedTables(text, mask);
    let changed = false;
    for (let i = 0; i < lines.length; i++) {
        if (indented.has(i))
            continue;
        const line = lines[i];
        if (!/<img(?=[\s/>])/i.test(line))
            continue;
        const inTable = tableLines.has(i);
        const parseTag = createHtmlTagParser(line);
        let out = '';
        let cursor = 0;
        let pos = 0;
        let lineChanged = false;
        while (pos < line.length) {
            const open = line.indexOf('<', pos);
            if (open < 0)
                break;
            const tag = parseTag(open);
            if (!tag || tag.closing || tag.name !== 'img') {
                pos = tag ? tag.end : open + 1;
                continue;
            }
            const attrs = parseSafeTagAttrs(tag.rawAttrs);
            const rawSrc = attrs?.get('src');
            if (!attrs || rawSrc === undefined) {
                pos = tag.end;
                continue;
            }
            const src = decodeBasicEntities(rawSrc).trim();
            if (!isSafeHttpUrl(src)) {
                pos = tag.end;
                continue;
            }
            const safeUrl = encodeMarkdownUrl(src, inTable);
            const rawAlt = decodeBasicEntities(attrs.get('alt') ?? '').replace(/[\r\n]+/g, ' ').trim();
            const safeAlt = rawAlt.replace(/([\\[\]])/g, '\\$1').replace(/\|/g, inTable ? '\\|' : '|');
            out += line.slice(cursor, tag.start) + `![${safeAlt}](${safeUrl})`;
            cursor = tag.end;
            pos = tag.end;
            lineChanged = true;
        }
        if (lineChanged) {
            out += line.slice(cursor);
            lines[i] = out;
            changed = true;
        }
    }
    return changed ? joinLinesWithBreaks(lines, breaks) : text;
}
/** Pass 1b：将日系/轻小说角色卡常用的 `<ruby>基字<rt>注音</rt></ruby>` 转为 `基字(注音)`。 */
function convertSafeRuby(text, mask) {
    if (!/<ruby(?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented } = getLinesAndIndented(text, mask);
    let changed = false;
    for (let i = 0; i < lines.length; i++) {
        if (indented.has(i))
            continue;
        const line = lines[i];
        if (!/<ruby(?=[\s/>])/i.test(line))
            continue;
        const parseTag = createHtmlTagParser(line);
        let out = '';
        let cursor = 0;
        let pos = 0;
        let lineChanged = false;
        while (pos < line.length) {
            const open = line.indexOf('<', pos);
            if (open < 0)
                break;
            const tag = parseTag(open);
            if (!tag || tag.closing || tag.selfClosing || tag.name !== 'ruby') {
                pos = tag ? tag.end : open + 1;
                continue;
            }
            const attrs = parseSafeTagAttrs(tag.rawAttrs);
            if (!attrs || !hasOnlyAttrs(attrs, SPAN_SAFE_ATTRS)) {
                pos = tag.end;
                continue;
            }
            CLOSE_RUBY_RE.lastIndex = tag.end;
            const closeMatch = CLOSE_RUBY_RE.exec(line);
            if (!closeMatch)
                break;
            const closeEnd = CLOSE_RUBY_RE.lastIndex;
            const inner = line.slice(tag.end, closeMatch.index);
            const parseInnerTag = createHtmlTagParser(inner);
            let rubyOut = '';
            let rubyPos = 0;
            let valid = true;
            let sawRt = false;
            while (rubyPos < inner.length) {
                const lt = inner.indexOf('<', rubyPos);
                if (lt < 0) {
                    rubyOut += inner.slice(rubyPos);
                    break;
                }
                rubyOut += inner.slice(rubyPos, lt);
                const innerTag = parseInnerTag(lt);
                if (!innerTag || innerTag.closing || innerTag.selfClosing
                    || (innerTag.name !== 'rt' && innerTag.name !== 'rb' && innerTag.name !== 'rp')) {
                    valid = false;
                    break;
                }
                const innerAttrs = parseSafeTagAttrs(innerTag.rawAttrs);
                if (!innerAttrs || !hasOnlyAttrs(innerAttrs, SPAN_SAFE_ATTRS)) {
                    valid = false;
                    break;
                }
                const endInnerRe = CLOSE_RUBY_INNER_RE[innerTag.name];
                endInnerRe.lastIndex = innerTag.end;
                const endInner = endInnerRe.exec(inner);
                if (!endInner) {
                    valid = false;
                    break;
                }
                const piece = inner.slice(innerTag.end, endInner.index);
                if (piece.includes('<') || piece.includes('>')) {
                    valid = false;
                    break;
                }
                if (innerTag.name === 'rt') {
                    const reading = piece.trim();
                    if (reading) {
                        rubyOut += `(${reading})`;
                        sawRt = true;
                    }
                }
                else if (innerTag.name === 'rb') {
                    rubyOut += piece;
                }
                rubyPos = endInnerRe.lastIndex;
            }
            if (!valid || !sawRt || !rubyOut.trim()) {
                pos = closeEnd;
                continue;
            }
            out += line.slice(cursor, tag.start) + rubyOut;
            cursor = closeEnd;
            pos = closeEnd;
            lineChanged = true;
        }
        if (lineChanged) {
            out += line.slice(cursor);
            lines[i] = out;
            changed = true;
        }
    }
    return changed ? joinLinesWithBreaks(lines, breaks) : text;
}
/** Pass 2：剥离纯样式 `<font>`/`<span>`/`<small>`/`<big>`/`<mark>`/`<u>`/`<ins>` 外壳。 */
function unwrapSafePresentational(text, mask) {
    if (!/<\/?(?:font|span|small|big|mark|u|ins)(?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented } = getLinesAndIndented(text, mask);
    // 记录每个字符偏移所在行号，确保缩进代码块不被触碰。
    const lineStarts = [];
    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
        lineStarts.push(offset);
        offset += lines[i].length + (i < breaks.length ? breaks[i].length : 0);
    }
    const lineOfOffset = (pos) => {
        let lo = 0;
        let hi = lineStarts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (lineStarts[mid] <= pos)
                lo = mid;
            else
                hi = mid - 1;
        }
        return lo;
    };
    const parseTag = createHtmlTagParser(text);
    const removeRanges = [];
    const stacks = new Map();
    const stackOf = (name) => {
        let list = stacks.get(name);
        if (!list) {
            list = [];
            stacks.set(name, list);
        }
        return list;
    };
    let pos = 0;
    while (pos < text.length) {
        const open = text.indexOf('<', pos);
        if (open < 0)
            break;
        const tag = parseTag(open);
        if (!tag) {
            pos = open + 1;
            continue;
        }
        if (!PRESENTATIONAL_WRAPPER_NAMES.has(tag.name)) {
            pos = tag.end;
            continue;
        }
        const lineIdx = lineOfOffset(tag.start);
        if (indented.has(lineIdx)) {
            pos = tag.end;
            continue;
        }
        const stack = stackOf(tag.name);
        if (!tag.closing) {
            const attrs = parseSafeTagAttrs(tag.rawAttrs);
            const allowed = tag.name === 'font' ? FONT_SAFE_ATTRS : SPAN_SAFE_ATTRS;
            const safe = attrs !== null && hasOnlyAttrs(attrs, allowed);
            if (tag.selfClosing) {
                if (safe)
                    removeRanges.push({ start: tag.start, end: tag.end });
            }
            else {
                stack.push({ start: tag.start, end: tag.end, safe });
            }
        }
        else if (stack.length > 0) {
            const opened = stack.pop();
            if (opened.safe) {
                removeRanges.push({ start: opened.start, end: opened.end });
                removeRanges.push({ start: tag.start, end: tag.end });
            }
        }
        else {
            // 真正无对应开标签的孤立闭标签直接剥离（含不安全开标签的配对闭标签已在 stack 分支消费），
            // 既消除行内残留也避免独占行触发 CommonMark Type 7 HTML 块。
            removeRanges.push({ start: tag.start, end: tag.end });
        }
        pos = tag.end;
    }
    // 跨 HTML 卡片拆分、作者漏写闭标签或流式输出留下的未闭合安全样式开标签同样剥离。
    for (const list of stacks.values()) {
        for (const opened of list) {
            if (!opened.safe)
                continue;
            removeRanges.push({ start: opened.start, end: opened.end });
        }
    }
    if (removeRanges.length === 0)
        return text;
    removeRanges.sort((a, b) => a.start - b.start);
    // 按行应用删除：整行原本只含被删标签时连同该行一并删去，避免凭空插入多余空行。
    const perLine = new Map();
    for (const range of removeRanges) {
        const startLine = lineOfOffset(range.start);
        const endLine = lineOfOffset(Math.max(range.start, range.end - 1));
        if (startLine !== endLine) {
            // 罕见跨行属性标签直接按字符范围剔除。
            let out = '';
            let cursor = 0;
            for (const item of removeRanges) {
                if (item.start > cursor)
                    out += text.slice(cursor, item.start);
                cursor = Math.max(cursor, item.end);
            }
            out += text.slice(cursor);
            return out;
        }
        const base = lineStarts[startLine];
        const list = perLine.get(startLine) ?? [];
        list.push({ start: range.start - base, end: range.end - base });
        perLine.set(startLine, list);
    }
    const nextLines = [];
    const nextBreaks = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const cuts = perLine.get(i);
        if (!cuts) {
            nextLines.push(line);
            if (i < breaks.length)
                nextBreaks.push(breaks[i]);
            continue;
        }
        const layout = lineLayout(line);
        let stripped = '';
        let cursor = 0;
        for (const cut of cuts) {
            if (cut.start > cursor)
                stripped += line.slice(cursor, cut.start);
            cursor = Math.max(cursor, cut.end);
        }
        stripped += line.slice(cursor);
        if (stripped.slice(layout.quotePrefix.length).trim() === '') {
            // 整行仅由被剥离的样式标签构成：丢弃该行本身。
            continue;
        }
        nextLines.push(stripped);
        if (i < breaks.length)
            nextBreaks.push(breaks[i]);
    }
    // 去掉末行多余的尾换行（如果原末行被丢弃）。
    while (nextBreaks.length >= nextLines.length && nextBreaks.length > 0)
        nextBreaks.pop();
    return joinLinesWithBreaks(nextLines, nextBreaks);
}
/** Pass 2b：将安全的 `http(s)` `<a href="...">文本</a>` 转为标准 Markdown 链接。 */
function convertSafeLinks(text, mask) {
    if (!/<a(?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented, tableLines } = getLinesIndentedTables(text, mask);
    let changed = false;
    for (let i = 0; i < lines.length; i++) {
        if (indented.has(i))
            continue;
        const line = lines[i];
        if (!/<a(?=[\s/>])/i.test(line))
            continue;
        const inTable = tableLines.has(i);
        const parseTag = createHtmlTagParser(line);
        let out = '';
        let cursor = 0;
        let pos = 0;
        let lineChanged = false;
        while (pos < line.length) {
            const open = line.indexOf('<', pos);
            if (open < 0)
                break;
            const tag = parseTag(open);
            if (!tag || tag.closing || tag.selfClosing || tag.name !== 'a') {
                pos = tag ? tag.end : open + 1;
                continue;
            }
            const attrs = parseSafeTagAttrs(tag.rawAttrs);
            const rawHref = attrs?.get('href');
            if (!attrs || rawHref === undefined || !hasOnlyAttrs(attrs, ANCHOR_SAFE_ATTRS)) {
                pos = tag.end;
                continue;
            }
            const href = decodeBasicEntities(rawHref).trim();
            if (!isSafeHttpUrl(href)) {
                pos = tag.end;
                continue;
            }
            CLOSE_A_RE.lastIndex = tag.end;
            const closeMatch = CLOSE_A_RE.exec(line);
            if (!closeMatch)
                break;
            const closeEnd = CLOSE_A_RE.lastIndex;
            const inner = line.slice(tag.end, closeMatch.index).trim();
            const isSingleMdImage = /^!\[(?:\\.|[^\[\]\\])*\]\([^()\s]+\)$/.test(inner);
            if (!inner || inner.includes('<') || inner.includes('>') || (!isSingleMdImage && (inner.includes('[') || inner.includes(']')))) {
                pos = closeEnd;
                continue;
            }
            const safeUrl = encodeMarkdownUrl(href, inTable);
            let safeLabel = inTable && !isSingleMdImage ? inner.replace(/\|/g, '\\|') : inner;
            if (!isSingleMdImage && hasTrailingOddBackslashes(safeLabel))
                safeLabel += '\\';
            out += line.slice(cursor, tag.start) + `[${safeLabel}](${safeUrl})`;
            cursor = closeEnd;
            pos = closeEnd;
            lineChanged = true;
        }
        if (lineChanged) {
            out += line.slice(cursor);
            lines[i] = out;
            changed = true;
        }
    }
    return changed ? joinLinesWithBreaks(lines, breaks) : text;
}
function hasFencePlaceholder(text, mask) {
    if (!mask.prefix || !text.includes(mask.prefix))
        return false;
    let pos = 0;
    while (pos < text.length) {
        const at = text.indexOf(mask.prefix, pos);
        if (at < 0)
            break;
        const close = text.indexOf(mask.suffix, at + mask.prefix.length);
        if (close < 0)
            break;
        const idxStr = text.slice(at + mask.prefix.length, close);
        if (/^\d+$/.test(idxStr)) {
            const original = mask.saved[Number(idxStr)];
            if (original && (original.includes('\n') || /^(`{3,}|~{3,})/.test(original)))
                return true;
        }
        pos = close + mask.suffix.length;
    }
    return false;
}
const BLOCKQUOTE_STOP_RE = /^(?:#{1,6}(?:[ \t]|$)|(?:[-*_][ \t]*){3,}$|[-+*][ \t]+|\d{1,9}[.)][ \t]+|<)/;
/** 处理配对消除后剩余的孤立 `</blockquote>` 与未闭合安全 `<blockquote>`，避免 Type 6 HTML 块吞掉代码围栏。 */
function normalizeUnmatchedBlockquotes(text, mask) {
    if (!/<\/?blockquote(?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented, tableLines } = getLinesIndentedTables(text, mask);
    const lineStarts = [];
    let off = 0;
    for (let i = 0; i < lines.length; i++) {
        lineStarts.push(off);
        off += lines[i].length + (i < breaks.length ? breaks[i].length : 0);
    }
    const lineOf = (pos) => {
        let lo = 0, hi = lineStarts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (lineStarts[mid] <= pos)
                lo = mid;
            else
                hi = mid - 1;
        }
        return lo;
    };
    const parseTag = createHtmlTagParser(text);
    const stack = [];
    const orphanCloses = new Map();
    let pos = 0;
    while (pos < text.length) {
        const open = text.indexOf('<', pos);
        if (open < 0)
            break;
        const tag = parseTag(open);
        if (!tag) {
            pos = open + 1;
            continue;
        }
        if (tag.name !== 'blockquote') {
            pos = tag.end;
            continue;
        }
        const lineIdx = lineOf(tag.start);
        if (indented.has(lineIdx) || tableLines.has(lineIdx)) {
            pos = tag.end;
            continue;
        }
        if (!tag.closing && !tag.selfClosing) {
            const attrs = parseSafeTagAttrs(tag.rawAttrs);
            stack.push({ tag, lineIdx, safe: attrs !== null && hasOnlyAttrs(attrs, QUOTE_SAFE_ATTRS) });
        }
        else if (tag.closing) {
            if (stack.length > 0) {
                stack.pop();
            }
            else {
                const endLine = lineOf(Math.max(tag.start, tag.end - 1));
                if (endLine === lineIdx) {
                    const base = lineStarts[lineIdx];
                    const list = orphanCloses.get(lineIdx) ?? [];
                    list.push({ start: tag.start - base, end: tag.end - base });
                    orphanCloses.set(lineIdx, list);
                }
            }
        }
        pos = tag.end;
    }
    const unclosedSafe = new Map();
    for (const entry of stack) {
        if (!entry.safe || tableLines.has(entry.lineIdx))
            continue;
        const endLine = lineOf(Math.max(entry.tag.start, entry.tag.end - 1));
        if (endLine === entry.lineIdx && !unclosedSafe.has(entry.lineIdx)) {
            unclosedSafe.set(entry.lineIdx, entry.tag);
        }
    }
    if (orphanCloses.size === 0 && unclosedSafe.size === 0)
        return text;
    const nextLines = [];
    const nextBreaks = [];
    const pushLine = (line, br) => {
        nextLines.push(line);
        if (br !== undefined)
            nextBreaks.push(br);
    };
    const isPlainContinuation = (idx, outerPrefix) => {
        if (idx >= lines.length || indented.has(idx) || tableLines.has(idx))
            return false;
        if (unclosedSafe.has(idx) || orphanCloses.has(idx))
            return false;
        const l = lines[idx];
        const lay = lineLayout(l);
        if (lay.quotePrefix !== outerPrefix)
            return false;
        const body = l.slice(lay.contentStart);
        if (!body.trim())
            return false;
        if (hasFencePlaceholder(body, mask) || isSingleFencePlaceholderLine(body.trim(), mask))
            return false;
        if (BLOCKQUOTE_STOP_RE.test(body))
            return false;
        return true;
    };
    for (let i = 0; i < lines.length; i++) {
        let line = lines[i];
        const br = i < breaks.length ? breaks[i] : undefined;
        const closeCuts = orphanCloses.get(i);
        const openTag = unclosedSafe.get(i);
        if (openTag) {
            const base = lineStarts[i];
            const localStart = openTag.start - base;
            const localEnd = openTag.end - base;
            const layout = lineLayout(line);
            const outerPrefix = layout.quotePrefix;
            const before = line.slice(outerPrefix.length, localStart);
            let after = line.slice(localEnd);
            // 同一行开标签之后若还残留孤立闭标签一并裁掉。
            if (closeCuts) {
                const afterCuts = closeCuts.filter(cut => cut.start >= localEnd);
                if (afterCuts.length > 0) {
                    let rebuilt = '';
                    let cursor = localEnd;
                    for (const cut of afterCuts) {
                        if (cut.start > cursor)
                            rebuilt += line.slice(cursor, cut.start);
                        cursor = Math.max(cursor, cut.end);
                    }
                    rebuilt += line.slice(cursor);
                    after = rebuilt;
                }
            }
            let emittedQuote = false;
            if (before.trim() !== '') {
                pushLine(line.slice(0, localStart).replace(/[ \t]+$/, ''), '\n');
                if (after.trim() !== '' || isPlainContinuation(i + 1, outerPrefix)) {
                    pushLine(outerPrefix.trimEnd(), '\n');
                }
            }
            let lastIdx = i;
            if (after.trim() !== '') {
                pushLine(`${outerPrefix}> ${after.trimStart()}`, br);
                emittedQuote = true;
            }
            // 顺带引用紧随的连续普通续行，遇空行、代码围栏或块标记即止。
            let j = i + 1;
            while (isPlainContinuation(j, outerPrefix)) {
                const jLine = lines[j];
                const jBr = j < breaks.length ? breaks[j] : undefined;
                const clean = jLine.slice(outerPrefix.length).trimStart();
                pushLine(`${outerPrefix}> ${clean}`, jBr);
                emittedQuote = true;
                lastIdx = j;
                j++;
            }
            if (emittedQuote && j < lines.length) {
                const stopLine = lines[j];
                const stopLayout = lineLayout(stopLine);
                if (stopLine.slice(stopLayout.quotePrefix.length).trim() !== '') {
                    // 如果最后一条引用行原本没有尾换行（不可能在 j < lines.length 时发生，但防御性确保），补齐空行防懒延续。
                    if (nextBreaks.length < nextLines.length)
                        nextBreaks.push('\n');
                    pushLine(outerPrefix.trimEnd(), '\n');
                }
            }
            i = lastIdx;
            continue;
        }
        if (closeCuts) {
            const layout = lineLayout(line);
            let stripped = '';
            let cursor = 0;
            for (const cut of closeCuts) {
                if (cut.start > cursor)
                    stripped += line.slice(cursor, cut.start);
                cursor = Math.max(cursor, cut.end);
            }
            stripped += line.slice(cursor);
            if (stripped.slice(layout.quotePrefix.length).trim() === '')
                continue;
            line = stripped;
        }
        pushLine(line, br);
    }
    while (nextBreaks.length >= nextLines.length && nextBreaks.length > 0)
        nextBreaks.pop();
    return joinLinesWithBreaks(nextLines, nextBreaks);
}
/** 栈式剥离无属性 `<center>`/`</center>`（含行内混排、未闭合与孤立闭标签），保留带属性 `<center style=...>`。 */
function unwrapSafeCenters(text, mask) {
    if (!/<\/?center(?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented } = getLinesAndIndented(text, mask);
    const lineStarts = [];
    let off = 0;
    for (let i = 0; i < lines.length; i++) {
        lineStarts.push(off);
        off += lines[i].length + (i < breaks.length ? breaks[i].length : 0);
    }
    const lineOf = (pos) => {
        let lo = 0, hi = lineStarts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (lineStarts[mid] <= pos)
                lo = mid;
            else
                hi = mid - 1;
        }
        return lo;
    };
    const parseTag = createHtmlTagParser(text);
    const removeRanges = [];
    const stack = [];
    let pos = 0;
    while (pos < text.length) {
        const open = text.indexOf('<', pos);
        if (open < 0)
            break;
        const tag = parseTag(open);
        if (!tag) {
            pos = open + 1;
            continue;
        }
        if (tag.name !== 'center') {
            pos = tag.end;
            continue;
        }
        if (indented.has(lineOf(tag.start))) {
            pos = tag.end;
            continue;
        }
        if (!tag.closing) {
            const attrs = parseSafeTagAttrs(tag.rawAttrs);
            const safe = attrs !== null && attrs.size === 0;
            if (tag.selfClosing) {
                if (safe)
                    removeRanges.push({ start: tag.start, end: tag.end });
            }
            else {
                stack.push({ start: tag.start, end: tag.end, safe });
            }
        }
        else if (stack.length > 0) {
            const opened = stack.pop();
            if (opened.safe) {
                removeRanges.push({ start: opened.start, end: opened.end });
                removeRanges.push({ start: tag.start, end: tag.end });
            }
        }
        else {
            removeRanges.push({ start: tag.start, end: tag.end });
        }
        pos = tag.end;
    }
    for (const opened of stack) {
        if (opened.safe)
            removeRanges.push({ start: opened.start, end: opened.end });
    }
    if (removeRanges.length === 0)
        return text;
    removeRanges.sort((a, b) => a.start - b.start);
    const perLine = new Map();
    for (const range of removeRanges) {
        const startLine = lineOf(range.start);
        const endLine = lineOf(Math.max(range.start, range.end - 1));
        if (startLine !== endLine) {
            let out = '';
            let cursor = 0;
            for (const item of removeRanges) {
                if (item.start > cursor)
                    out += text.slice(cursor, item.start);
                cursor = Math.max(cursor, item.end);
            }
            out += text.slice(cursor);
            return out;
        }
        const base = lineStarts[startLine];
        const list = perLine.get(startLine) ?? [];
        list.push({ start: range.start - base, end: range.end - base });
        perLine.set(startLine, list);
    }
    const nextLines = [];
    const nextBreaks = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const cuts = perLine.get(i);
        if (!cuts) {
            nextLines.push(line);
            if (i < breaks.length)
                nextBreaks.push(breaks[i]);
            continue;
        }
        const layout = lineLayout(line);
        const trimmedEnd = line.trimEnd().length;
        const cutAtStart = cuts[0].start === layout.contentStart;
        const cutAtEnd = cuts[cuts.length - 1].end >= trimmedEnd;
        let stripped = '';
        let cursor = 0;
        for (const cut of cuts) {
            if (cut.start > cursor)
                stripped += line.slice(cursor, cut.start);
            cursor = Math.max(cursor, cut.end);
        }
        stripped += line.slice(cursor);
        if (stripped.slice(layout.quotePrefix.length).trim() === '')
            continue;
        if (cutAtStart) {
            const prefix = line.slice(0, layout.contentStart);
            stripped = prefix + stripped.slice(prefix.length).replace(/^[ \t]+/, '');
        }
        if (cutAtEnd)
            stripped = stripped.replace(/[ \t]+$/, '');
        nextLines.push(stripped);
        if (i < breaks.length)
            nextBreaks.push(breaks[i]);
    }
    while (nextBreaks.length >= nextLines.length && nextBreaks.length > 0)
        nextBreaks.pop();
    return joinLinesWithBreaks(nextLines, nextBreaks);
}
const HEADING_FORBIDDEN_INNER_RE = /<\/?(?:div|table|section|article|details|script|style|iframe|h[1-6]|blockquote|p|hr)\b/i;
const HEADING_TAG_NAMES = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
/**
 * 单趟 O(N) LIFO 栈预扫描：记录在后续行（`closeLine > openLine`）拥有匹配闭合标签的开标签位置。
 * 同行配对（如 `<b></b>`）在栈内就地消去，既不记入结果也不错配外层开标签。
 */
function collectLaterMatchedOpens(lines, indented, tagNames) {
    const matched = new Map();
    const stacks = new Map();
    for (let k = 0; k < lines.length; k++) {
        if (indented.has(k))
            continue;
        const kLine = lines[k];
        if (!kLine.includes('<'))
            continue;
        const parseTag = createHtmlTagParser(kLine);
        let kPos = 0;
        while (kPos < kLine.length) {
            const lt = kLine.indexOf('<', kPos);
            if (lt < 0)
                break;
            const t = parseTag(lt);
            if (!t) {
                kPos = lt + 1;
                continue;
            }
            if (!t.selfClosing && tagNames.has(t.name)) {
                let stack = stacks.get(t.name);
                if (!t.closing) {
                    if (!stack) {
                        stack = [];
                        stacks.set(t.name, stack);
                    }
                    stack.push({ lineIdx: k, start: t.start });
                }
                else if (stack && stack.length > 0) {
                    const opened = stack.pop();
                    if (k > opened.lineIdx) {
                        let lineSet = matched.get(opened.lineIdx);
                        if (!lineSet) {
                            lineSet = new Set();
                            matched.set(opened.lineIdx, lineSet);
                        }
                        lineSet.add(opened.start);
                    }
                }
            }
            kPos = t.end;
        }
    }
    return matched;
}
/** 转换安全的 `<h1>`-`<h6>` 标题：支持列表项内、同行尾随正文/标签、多行标题、空标题与未闭合/包围栏标题。 */
function convertSafeHeadings(text, mask) {
    if (!/<h[1-6](?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented } = getLinesAndIndented(text, mask);
    const nextLines = [];
    const nextBreaks = [];
    let changed = false;
    let matchedLater = null;
    const hasLaterHeadingClose = (lineIdx, startOffset) => {
        matchedLater ??= collectLaterMatchedOpens(lines, indented, HEADING_TAG_NAMES);
        return matchedLater.get(lineIdx)?.has(startOffset) === true;
    };
    /** 判定独占行开标签是否仅包裹紧随的单个代码围栏与独立闭合标签（如 `<h3>\n```json...\n</h3>`）。 */
    const wrapsOnlyFenceBlock = (fromLine, quoteDepth, tagName) => {
        let j = fromLine + 1;
        let sawFence = false;
        while (j < lines.length) {
            const l = lines[j];
            const lay = lineLayout(l);
            if (quoteDepthOf(lay.quotePrefix) !== quoteDepth)
                return false;
            const body = l.slice(lay.contentStart).trim();
            if (!body) {
                j++;
                continue;
            }
            if (!isSingleFencePlaceholderLine(body, mask))
                return false;
            sawFence = true;
            j++;
            break;
        }
        if (!sawFence)
            return false;
        while (j < lines.length) {
            const l = lines[j];
            const lay = lineLayout(l);
            if (quoteDepthOf(lay.quotePrefix) !== quoteDepth)
                return false;
            const body = l.slice(lay.contentStart).trim();
            if (!body) {
                j++;
                continue;
            }
            const closeTag = parseHtmlTagAt(body, 0);
            return Boolean(closeTag && closeTag.closing && closeTag.name === tagName && closeTag.end === body.length);
        }
        return false;
    };
    const emitHeadingChain = (firstPrefix, contPrefix, rawContent, br) => {
        let working = rawContent;
        let emittedAny = false;
        let droppedEmpty = false;
        const linePrefix = () => (emittedAny ? contPrefix : firstPrefix);
        for (let iter = 0; iter < 32 && working; iter++) {
            const openTag = parseHtmlTagAt(working, 0);
            if (!openTag || openTag.closing || openTag.selfClosing || !/^h[1-6]$/.test(openTag.name))
                break;
            const attrs = parseSafeTagAttrs(openTag.rawAttrs);
            if (!attrs || !hasOnlyAttrs(attrs, BLOCK_SAFE_ATTRS))
                break;
            const level = Number(openTag.name[1]);
            const closeRe = new RegExp(`</${openTag.name}\\s*>`, 'i');
            const afterOpen = working.slice(openTag.end);
            const closeMatch = closeRe.exec(afterOpen);
            if (!closeMatch) {
                if (!emittedAny && !droppedEmpty)
                    break;
                const trailing = afterOpen.trim();
                if (!trailing || HEADING_FORBIDDEN_INNER_RE.test(trailing) || hasFencePlaceholder(trailing, mask))
                    break;
                nextLines.push(`${linePrefix()}${'#'.repeat(level)} ${trailing}`);
                if (br !== undefined)
                    nextBreaks.push(br);
                emittedAny = true;
                working = '';
                break;
            }
            const inner = afterOpen.slice(0, closeMatch.index).trim();
            const afterClose = afterOpen.slice(closeMatch.index + closeMatch[0].length).trimStart();
            if (!inner) {
                // 空安全标题（如 `<h3></h3>`）：丢弃以免触发 Type 6 HTML 块吞掉后文围栏。
                droppedEmpty = true;
                working = afterClose;
                continue;
            }
            if (HEADING_FORBIDDEN_INNER_RE.test(inner) || hasFencePlaceholder(inner, mask))
                break;
            nextLines.push(`${linePrefix()}${'#'.repeat(level)} ${inner}`);
            emittedAny = true;
            if (afterClose) {
                nextBreaks.push('\n');
                working = afterClose;
            }
            else {
                if (br !== undefined)
                    nextBreaks.push(br);
                working = '';
            }
        }
        if (!emittedAny && !droppedEmpty)
            return 'none';
        if (working) {
            nextLines.push(`${linePrefix()}${working}`);
            if (br !== undefined)
                nextBreaks.push(br);
            return 'emitted';
        }
        return emittedAny ? 'emitted' : 'dropped';
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const br = i < breaks.length ? breaks[i] : undefined;
        if (indented.has(i) || !/<h[1-6](?=[\s/>])/i.test(line)) {
            nextLines.push(line);
            if (br !== undefined)
                nextBreaks.push(br);
            continue;
        }
        const layout = lineLayout(line);
        const trimmed = line.slice(layout.contentStart).trimEnd();
        const list = !trimmed.startsWith('<') ? splitListMarkerBeforeTag(trimmed, layout.contentCol) : null;
        const target = list ? list.rest : trimmed;
        const firstPrefix = list ? `${line.slice(0, layout.contentStart)}${list.listPrefix}` : layout.quotePrefix;
        const contPrefix = list ? `${line.slice(0, layout.contentStart)}${' '.repeat(list.listPrefix.length)}` : layout.quotePrefix;
        const chainResult = emitHeadingChain(firstPrefix, contPrefix, target, br);
        if (chainResult !== 'none') {
            if (chainResult === 'dropped' && list) {
                nextLines.push(`${line.slice(0, layout.contentStart)}${list.listPrefix.trimEnd()}`);
                if (br !== undefined)
                    nextBreaks.push(br);
            }
            changed = true;
            continue;
        }
        const openTag = parseHtmlTagAt(target, 0);
        if (!openTag || openTag.closing || openTag.selfClosing || !/^h[1-6]$/.test(openTag.name)) {
            nextLines.push(line);
            if (br !== undefined)
                nextBreaks.push(br);
            continue;
        }
        const attrs = parseSafeTagAttrs(openTag.rawAttrs);
        if (!attrs || !hasOnlyAttrs(attrs, BLOCK_SAFE_ATTRS)) {
            nextLines.push(line);
            if (br !== undefined)
                nextBreaks.push(br);
            continue;
        }
        const level = Number(openTag.name[1]);
        const closeRe = new RegExp(`</${openTag.name}\\s*>`, 'i');
        const afterOpen = target.slice(openTag.end);
        // 同行已出现闭合标签却未通过 emitHeadingChain（例如含禁止内层）：保守原样保留。
        if (closeRe.test(afterOpen)) {
            nextLines.push(line);
            if (br !== undefined)
                nextBreaks.push(br);
            continue;
        }
        // 多行标题：如 <h2 align="center">\n  序章：星港\n</h2>
        const firstPart = afterOpen.trim();
        if (!HEADING_FORBIDDEN_INNER_RE.test(firstPart) && !hasFencePlaceholder(firstPart, mask)) {
            const parts = firstPart ? [firstPart] : [];
            let matchedEnd = -1;
            let trailingAfterClose = '';
            const maxScan = Math.min(lines.length - 1, i + 6);
            for (let j = i + 1; j <= maxScan; j++) {
                if (indented.has(j))
                    break;
                const jLine = lines[j];
                const jLayout = lineLayout(jLine);
                if (jLayout.quotePrefix !== layout.quotePrefix)
                    break;
                const jTrimmed = jLine.slice(jLayout.contentStart).trimEnd();
                if (!jTrimmed || hasFencePlaceholder(jTrimmed, mask))
                    break;
                const jClose = closeRe.exec(jTrimmed);
                if (jClose) {
                    const beforeClose = jTrimmed.slice(0, jClose.index).trim();
                    if (beforeClose)
                        parts.push(beforeClose);
                    const combined = parts.join(' ').trim();
                    if (combined && !HEADING_FORBIDDEN_INNER_RE.test(combined)) {
                        matchedEnd = j;
                        trailingAfterClose = jTrimmed.slice(jClose.index + jClose[0].length).trimStart();
                    }
                    break;
                }
                if (HEADING_FORBIDDEN_INNER_RE.test(jTrimmed))
                    break;
                parts.push(jTrimmed);
            }
            if (matchedEnd >= 0) {
                nextLines.push(`${firstPrefix}${'#'.repeat(level)} ${parts.join(' ').trim()}`);
                const endBr = matchedEnd < breaks.length ? breaks[matchedEnd] : undefined;
                if (trailingAfterClose) {
                    nextBreaks.push('\n');
                    const tailResult = emitHeadingChain(contPrefix, contPrefix, trailingAfterClose, endBr);
                    if (tailResult === 'none') {
                        nextLines.push(`${contPrefix}${trailingAfterClose}`);
                        if (endBr !== undefined)
                            nextBreaks.push(endBr);
                    }
                    else if (tailResult === 'dropped' && endBr !== undefined) {
                        nextBreaks[nextBreaks.length - 1] = endBr;
                    }
                }
                else if (endBr !== undefined) {
                    nextBreaks.push(endBr);
                }
                i = matchedEnd;
                changed = true;
                continue;
            }
            // 未闭合的单行安全标题（如 <h3>角色档案\n```json...）：转为 ATX 标题避免 Type 6 块吞掉后文围栏。
            if (firstPart) {
                nextLines.push(`${firstPrefix}${'#'.repeat(level)} ${firstPart}`);
                if (br !== undefined)
                    nextBreaks.push(br);
                changed = true;
                continue;
            }
            // 独占行的空安全开标题（如 <h3>\n```json... 或 <h3>\n```json...\n</h3>）：
            // 无后续闭标签或仅包裹单个代码围栏时剥离，以免开启 Type 6 块吞掉围栏。
            if (!list && wrapsOnlyFenceBlock(i, quoteDepthOf(layout.quotePrefix), openTag.name)) {
                changed = true;
                continue;
            }
            const openLineOffset = layout.contentStart + (list ? list.listPrefix.length : 0) + openTag.start;
            if (!hasLaterHeadingClose(i, openLineOffset)) {
                if (list) {
                    nextLines.push(`${line.slice(0, layout.contentStart)}${list.listPrefix.trimEnd()}`);
                    if (br !== undefined)
                        nextBreaks.push(br);
                }
                changed = true;
                continue;
            }
        }
        nextLines.push(line);
        if (br !== undefined)
            nextBreaks.push(br);
    }
    if (!changed)
        return text;
    while (nextBreaks.length >= nextLines.length && nextBreaks.length > 0)
        nextBreaks.pop();
    return joinLinesWithBreaks(nextLines, nextBreaks);
}
const LIST_ITEM_FORBIDDEN_INNER_RE = /<\/?(?:div|table|section|article|details|script|style|iframe|ul|ol|li|blockquote|h[1-6]|hr)\b/i;
/** 转换不在 `<ul>`/`<ol>` 容器内的孤立安全 `<li>` 条目为 Markdown 列表项，避免裸露标签或 Type 6 块吞掉后文围栏。 */
function convertSafeBareListItems(text, mask) {
    if (!/<li(?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented } = getLinesAndIndented(text, mask);
    const nextLines = [];
    const nextBreaks = [];
    let listContainerDepth = 0;
    let changed = false;
    const updateListDepth = (line, from) => {
        const parseTag = createHtmlTagParser(line);
        let pos = from;
        while (pos < line.length) {
            const lt = line.indexOf('<', pos);
            if (lt < 0)
                break;
            const tag = parseTag(lt);
            if (!tag) {
                pos = lt + 1;
                continue;
            }
            if ((tag.name === 'ul' || tag.name === 'ol') && !tag.selfClosing) {
                if (!tag.closing)
                    listContainerDepth++;
                else if (listContainerDepth > 0)
                    listContainerDepth--;
            }
            pos = tag.end;
        }
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const br = i < breaks.length ? breaks[i] : undefined;
        if (indented.has(i)) {
            nextLines.push(line);
            if (br !== undefined)
                nextBreaks.push(br);
            continue;
        }
        const layout = lineLayout(line);
        if (listContainerDepth > 0 || !/<li(?=[\s/>])/i.test(line)) {
            if (line.includes('<'))
                updateListDepth(line, layout.contentStart);
            nextLines.push(line);
            if (br !== undefined)
                nextBreaks.push(br);
            continue;
        }
        const trimmed = line.slice(layout.contentStart).trimEnd();
        let working = trimmed;
        let emittedAny = false;
        let droppedEmpty = false;
        for (let iter = 0; iter < 32 && working; iter++) {
            const openTag = parseHtmlTagAt(working, 0);
            if (!openTag || openTag.closing || openTag.selfClosing || openTag.name !== 'li')
                break;
            const attrs = parseSafeTagAttrs(openTag.rawAttrs);
            if (!attrs || !hasOnlyAttrs(attrs, BLOCK_SAFE_ATTRS))
                break;
            const afterOpen = working.slice(openTag.end);
            const closeMatch = /<\/li\s*>/i.exec(afterOpen);
            if (closeMatch) {
                const inner = afterOpen.slice(0, closeMatch.index).trim();
                const afterClose = afterOpen.slice(closeMatch.index + closeMatch[0].length).trimStart();
                if (!inner) {
                    droppedEmpty = true;
                    working = afterClose;
                    continue;
                }
                if (LIST_ITEM_FORBIDDEN_INNER_RE.test(inner) || hasFencePlaceholder(inner, mask))
                    break;
                nextLines.push(`${layout.quotePrefix}- ${inner}`);
                emittedAny = true;
                if (afterClose) {
                    nextBreaks.push('\n');
                    working = afterClose;
                }
                else {
                    if (br !== undefined)
                        nextBreaks.push(br);
                    working = '';
                }
                continue;
            }
            const single = afterOpen.trim();
            if (!single || LIST_ITEM_FORBIDDEN_INNER_RE.test(single) || hasFencePlaceholder(single, mask))
                break;
            nextLines.push(`${layout.quotePrefix}- ${single}`);
            if (br !== undefined)
                nextBreaks.push(br);
            emittedAny = true;
            working = '';
        }
        if (emittedAny || droppedEmpty) {
            if (working) {
                updateListDepth(working, 0);
                nextLines.push(`${layout.quotePrefix}${working}`);
                if (br !== undefined)
                    nextBreaks.push(br);
            }
            changed = true;
            continue;
        }
        updateListDepth(line, layout.contentStart);
        nextLines.push(line);
        if (br !== undefined)
            nextBreaks.push(br);
    }
    if (!changed)
        return text;
    while (nextBreaks.length >= nextLines.length && nextBreaks.length > 0)
        nextBreaks.pop();
    return joinLinesWithBreaks(nextLines, nextBreaks);
}
/** 为被 `<blockquote>` 包裹的多行代码占位符（围栏代码块、`<pre>` 转换结果或跨行行内代码）逐行补齐引用前缀。 */
function quoteMaskedBlock(inner, outerPrefix, mask) {
    if (!mask.prefix || !inner.includes(mask.prefix))
        return inner;
    const pattern = new RegExp(`${mask.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)${mask.suffix}`, 'g');
    const outerTrim = outerPrefix.trimEnd();
    return inner.replace(pattern, (raw, idxStr) => {
        const original = mask.saved[Number(idxStr)];
        if (original === undefined || !/[\r\n]/.test(original))
            return raw;
        const blockLines = original.split(/\r?\n/);
        const rebuilt = blockLines.map((line, index) => {
            let clean = line;
            if (outerPrefix) {
                if (clean.startsWith(outerPrefix))
                    clean = clean.slice(outerPrefix.length);
                else if (outerTrim && clean === outerTrim)
                    clean = '';
            }
            if (index === 0)
                return clean;
            return clean === '' ? `${outerPrefix}>` : `${outerPrefix}> ${clean}`;
        });
        return mask.protect(rebuilt.join('\n'));
    });
}
function classifyBlockTrailState(chunk) {
    if (!chunk)
        return 'empty';
    let i = 0;
    const len = chunk.length;
    while (i < len && (chunk[i] === ' ' || chunk[i] === '\t'))
        i++;
    if (i >= len)
        return 'hws';
    if (chunk[i] === '\r' && chunk[i + 1] === '\n')
        i += 2;
    else if (chunk[i] === '\n')
        i += 1;
    else
        return 'text';
    while (i < len && (chunk[i] === ' ' || chunk[i] === '\t'))
        i++;
    if (i >= len)
        return 'nl_end';
    if (chunk[i] === '\n' || (chunk[i] === '\r' && chunk[i + 1] === '\n'))
        return 'nl_blank';
    return 'nl_text';
}
function combineBlockTrailState(head, tail) {
    if (head === 'empty')
        return tail;
    if (head === 'text' || head === 'nl_blank' || head === 'nl_text')
        return head;
    if (head === 'hws')
        return tail === 'empty' || tail === 'hws' ? 'hws' : tail;
    if (tail === 'empty' || tail === 'hws')
        return 'nl_end';
    if (tail === 'text')
        return 'nl_text';
    return 'nl_blank';
}
/** Pass 3：处理块级包装标签（`<blockquote>`、`<center>`、`<h1>`-`<h6>`、`<p>`、`<hr>`）。 */
function normalizeBlockHtml(text, mask) {
    if (!/<\/?(?:center|p|h[1-6]|blockquote|hr|li)(?=[\s/>])/i.test(text))
        return text;
    let current = text;
    // 3a: 配对 <blockquote>...</blockquote>（由内向外，最多 4 层），随后兜底处理孤立/未闭合安全引用。
    for (let pass = 0; pass < 4; pass++) {
        if (!/<blockquote(?=[\s/>])/i.test(current))
            break;
        const { lines, breaks, indented, tableLines } = getLinesIndentedTables(current, mask);
        const lineStarts = [];
        let off = 0;
        for (let i = 0; i < lines.length; i++) {
            lineStarts.push(off);
            off += lines[i].length + (i < breaks.length ? breaks[i].length : 0);
        }
        const lineOf = (pos) => {
            let lo = 0, hi = lineStarts.length - 1;
            while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                if (lineStarts[mid] <= pos)
                    lo = mid;
                else
                    hi = mid - 1;
            }
            return lo;
        };
        const parseTag = createHtmlTagParser(current);
        let pos = 0;
        const stack = [];
        const targets = [];
        while (pos < current.length) {
            const open = current.indexOf('<', pos);
            if (open < 0)
                break;
            const tag = parseTag(open);
            if (!tag) {
                pos = open + 1;
                continue;
            }
            if (tag.name !== 'blockquote') {
                pos = tag.end;
                continue;
            }
            if (indented.has(lineOf(tag.start)) || tableLines.has(lineOf(tag.start))) {
                pos = tag.end;
                continue;
            }
            if (!tag.closing && !tag.selfClosing) {
                const attrs = parseSafeTagAttrs(tag.rawAttrs);
                stack.push({ tag, safe: attrs !== null && hasOnlyAttrs(attrs, QUOTE_SAFE_ATTRS), hasSafeChild: false });
            }
            else if (tag.closing && stack.length > 0) {
                const opened = stack.pop();
                if (opened.safe && !opened.hasSafeChild) {
                    targets.push({ open: opened.tag, close: tag });
                    if (stack.length > 0)
                        stack[stack.length - 1].hasSafeChild = true;
                }
                else if (opened.hasSafeChild && stack.length > 0) {
                    stack[stack.length - 1].hasSafeChild = true;
                }
            }
            pos = tag.end;
        }
        if (targets.length === 0)
            break;
        // 同一趟 O(N) 反向收集片段并单次 join，避免重复整串拼接退化为 O(N^2)。
        const revChunks = [];
        let tailStart = current.length;
        let afterState = 'empty';
        const prependChunk = (chunk) => {
            if (!chunk)
                return afterState;
            revChunks.push(chunk);
            return combineBlockTrailState(classifyBlockTrailState(chunk), afterState);
        };
        for (let t = targets.length - 1; t >= 0; t--) {
            const target = targets[t];
            afterState = prependChunk(current.slice(target.close.end, tailStart));
            const openLineIdx = lineOf(target.open.start);
            const outerPrefix = lineLayout(lines[openLineIdx]).quotePrefix;
            const outerTrim = outerPrefix.trimEnd();
            const rawLines = current.slice(target.open.end, target.close.start).split(/\r?\n/);
            const isBlankQuoteLine = (line) => {
                const trimmed = line.trim();
                return trimmed === '' || (outerTrim !== '' && trimmed === outerTrim);
            };
            let firstRaw = 0;
            let lastRaw = rawLines.length;
            while (firstRaw < lastRaw && isBlankQuoteLine(rawLines[firstRaw]))
                firstRaw++;
            while (lastRaw > firstRaw && isBlankQuoteLine(rawLines[lastRaw - 1]))
                lastRaw--;
            const rawInner = firstRaw < lastRaw ? rawLines.slice(firstRaw, lastRaw).join('\n').trim() : '';
            const inner = rawInner ? quoteMaskedBlock(rawInner, outerPrefix, mask) : '';
            const quotedInner = inner
                ? inner.split(/\r?\n/).map(l => {
                    const clean = outerPrefix && l.startsWith(outerPrefix)
                        ? l.slice(outerPrefix.length)
                        : (outerTrim && l.trim() === outerTrim ? '' : l);
                    return clean.trim() ? `${outerPrefix}> ${clean.trimStart()}` : `${outerPrefix}>`;
                }).join('\n')
                : '';
            const beforeOnLineStart = lineStarts[openLineIdx] + outerPrefix.length;
            const needLead = !isWhitespaceSpan(current, beforeOnLineStart, target.open.start) ? '\n\n' : '';
            let trail = '';
            if (afterState === 'hws' || afterState === 'text') {
                trail = `\n\n${outerPrefix}`;
            }
            else if (afterState === 'nl_text') {
                // CommonMark 的引用块懒延续会把紧跟的非空行吸入 blockquote，需补一个空行分隔。
                trail = `\n${outerTrim}`;
            }
            afterState = prependChunk(trail);
            afterState = prependChunk(quotedInner);
            afterState = prependChunk(needLead);
            if (needLead) {
                let cut = target.open.start;
                while (cut > 0 && /\s/.test(current[cut - 1]))
                    cut--;
                tailStart = cut;
            }
            else {
                tailStart = lineStarts[openLineIdx];
            }
        }
        if (tailStart > 0)
            revChunks.push(current.slice(0, tailStart));
        revChunks.reverse();
        current = revChunks.join('');
    }
    current = normalizeUnmatchedBlockquotes(current, mask);
    // 3b: 无属性 <center> 外壳（先于 h1-h6 剥离，使 <center><h2>标题</h2></center> 能继续转为 ## 标题）
    current = unwrapSafeCenters(current, mask);
    // 3c: 安全 <h1>..<h6> 标题（支持同行尾随、多行与未闭合单行标题）
    current = convertSafeHeadings(current, mask);
    // 3d: <p>（成对同行与独占行）及 <hr>
    let changed3d = false;
    if (/<\/?(?:p|hr)(?=[\s/>])/i.test(current)) {
        const { lines, breaks, indented, tableLines } = getLinesIndentedTables(current, mask);
        const nextLines = [];
        const nextBreaks = [];
        const pStack = [];
        const pushLine = (line, br) => {
            nextLines.push(line);
            if (br !== undefined)
                nextBreaks.push(br);
        };
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const br = i < breaks.length ? breaks[i] : undefined;
            if (indented.has(i) || tableLines.has(i) || !/<\/?(?:p|hr)(?=[\s/>])/i.test(line)) {
                pushLine(line, br);
                continue;
            }
            const layout = lineLayout(line);
            const content = line.slice(layout.contentStart).trimEnd();
            // 独占行的 <hr> / <hr/> → ---，并确保前后有空行（防止前一行被 CommonMark 误判为 Setext H2！）
            const singleTag = parseHtmlTagAt(content, 0);
            if (singleTag && singleTag.end === content.length) {
                if (singleTag.name === 'hr' && !singleTag.closing) {
                    const attrs = parseSafeTagAttrs(singleTag.rawAttrs);
                    if (attrs && hasOnlyAttrs(attrs, HR_SAFE_ATTRS)) {
                        changed3d = true;
                        const prevLine = nextLines[nextLines.length - 1];
                        if (prevLine !== undefined && prevLine.slice(lineLayout(prevLine).quotePrefix.length).trim() !== '') {
                            pushLine(layout.quotePrefix.trimEnd(), '\n');
                        }
                        pushLine(`${layout.quotePrefix}---`, br ?? undefined);
                        const nextOrig = lines[i + 1];
                        if (nextOrig !== undefined && nextOrig.slice(lineLayout(nextOrig).quotePrefix.length).trim() !== '') {
                            pushLine(layout.quotePrefix.trimEnd(), '\n');
                        }
                        continue;
                    }
                }
                if (singleTag.name === 'p') {
                    if (!singleTag.closing) {
                        const attrs = parseSafeTagAttrs(singleTag.rawAttrs);
                        const safe = attrs !== null && hasOnlyAttrs(attrs, BLOCK_SAFE_ATTRS);
                        if (!singleTag.selfClosing)
                            pStack.push(safe);
                        if (safe) {
                            changed3d = true;
                            const prevLine = nextLines[nextLines.length - 1];
                            if (prevLine !== undefined && prevLine.slice(lineLayout(prevLine).quotePrefix.length).trim() !== '') {
                                pushLine(layout.quotePrefix.trimEnd(), '\n');
                            }
                            continue;
                        }
                    }
                    else {
                        const matchedSafe = pStack.length > 0 ? pStack.pop() : true;
                        if (matchedSafe) {
                            changed3d = true;
                            const nextOrig = lines[i + 1];
                            if (nextOrig !== undefined && nextOrig.slice(lineLayout(nextOrig).quotePrefix.length).trim() !== '') {
                                pushLine(layout.quotePrefix.trimEnd(), '\n');
                            }
                            continue;
                        }
                    }
                }
            }
            // 行内出现 <p>...</p> 或行内 <hr>
            let working = content;
            let lineChanged = false;
            let startsWithBlockBreak = false;
            let endsWithBlockBreak = false;
            let startsWithQuotePrefix = false;
            if (/<\/?(?:p|hr)(?=[\s/>])/i.test(working)) {
                const parseTag = createHtmlTagParser(working);
                const chunks = [];
                let outEmpty = true;
                let hasOutContent = false;
                let outEndsWithDoubleNl = false;
                let lastOutChar = '';
                const appendOut = (piece) => {
                    if (!piece)
                        return;
                    chunks.push(piece);
                    outEmpty = false;
                    if (!hasOutContent && !isWhitespaceSpan(piece, 0, piece.length))
                        hasOutContent = true;
                    if (piece.length >= 2) {
                        outEndsWithDoubleNl = piece.endsWith('\n\n');
                    }
                    else {
                        outEndsWithDoubleNl = piece === '\n' && lastOutChar === '\n';
                    }
                    lastOutChar = piece[piece.length - 1];
                };
                const trimBeforeEnd = (from, to) => {
                    let end = to;
                    while (end > from && /\s/.test(working[end - 1]))
                        end--;
                    return end;
                };
                const skipLeadingWs = (from) => {
                    let p = from;
                    while (p < working.length && /\s/.test(working[p]))
                        p++;
                    return p;
                };
                let cursor = 0;
                let pos = 0;
                while (pos < working.length) {
                    const open = working.indexOf('<', pos);
                    if (open < 0)
                        break;
                    const tag = parseTag(open);
                    if (!tag) {
                        pos = open + 1;
                        continue;
                    }
                    if (tag.name === 'hr' && !tag.closing) {
                        const attrs = parseSafeTagAttrs(tag.rawAttrs);
                        if (attrs && hasOnlyAttrs(attrs, HR_SAFE_ATTRS)) {
                            const beforeBlank = isWhitespaceSpan(working, cursor, tag.start);
                            if (outEmpty && beforeBlank)
                                startsWithBlockBreak = true;
                            appendOut(working.slice(cursor, trimBeforeEnd(cursor, tag.start)));
                            if (hasOutContent) {
                                appendOut(`\n${layout.quotePrefix.trimEnd()}\n`);
                            }
                            else if (layout.quotePrefix !== '') {
                                startsWithQuotePrefix = true;
                            }
                            appendOut(`${layout.quotePrefix}---`);
                            const afterPos = skipLeadingWs(tag.end);
                            if (afterPos < working.length) {
                                appendOut(`\n${layout.quotePrefix.trimEnd()}\n${layout.quotePrefix}`);
                            }
                            else {
                                endsWithBlockBreak = true;
                            }
                            cursor = afterPos;
                            pos = afterPos;
                            lineChanged = true;
                            continue;
                        }
                    }
                    if (tag.name === 'p') {
                        if (!tag.closing && tag.selfClosing) {
                            const attrs = parseSafeTagAttrs(tag.rawAttrs);
                            if (attrs && hasOnlyAttrs(attrs, BLOCK_SAFE_ATTRS)) {
                                const beforeBlank = isWhitespaceSpan(working, cursor, tag.start);
                                if (outEmpty && beforeBlank) {
                                    startsWithBlockBreak = true;
                                }
                                else {
                                    appendOut(working.slice(cursor, trimBeforeEnd(cursor, tag.start)));
                                }
                                const afterPos = skipLeadingWs(tag.end);
                                if (afterPos < working.length) {
                                    if (hasOutContent)
                                        appendOut(`\n${layout.quotePrefix.trimEnd()}\n${layout.quotePrefix}`);
                                }
                                else {
                                    endsWithBlockBreak = true;
                                }
                                cursor = afterPos;
                                pos = afterPos;
                                lineChanged = true;
                                continue;
                            }
                        }
                        else if (!tag.closing && !tag.selfClosing) {
                            const attrs = parseSafeTagAttrs(tag.rawAttrs);
                            const safe = attrs !== null && hasOnlyAttrs(attrs, BLOCK_SAFE_ATTRS);
                            pStack.push(safe);
                            if (safe) {
                                const beforeBlank = isWhitespaceSpan(working, cursor, tag.start);
                                if (outEmpty && beforeBlank) {
                                    startsWithBlockBreak = true;
                                    appendOut(working.slice(cursor, tag.start));
                                }
                                else if (!outEndsWithDoubleNl && !beforeBlank) {
                                    appendOut(working.slice(cursor, trimBeforeEnd(cursor, tag.start)));
                                    appendOut(`\n${layout.quotePrefix.trimEnd()}\n${layout.quotePrefix}`);
                                }
                                else {
                                    appendOut(working.slice(cursor, tag.start));
                                }
                                cursor = tag.end;
                                pos = tag.end;
                                lineChanged = true;
                                continue;
                            }
                        }
                        else if (tag.closing) {
                            const matchedSafe = pStack.length > 0 ? pStack.pop() : true;
                            if (matchedSafe) {
                                appendOut(working.slice(cursor, trimBeforeEnd(cursor, tag.start)));
                                const afterPos = skipLeadingWs(tag.end);
                                if (afterPos < working.length) {
                                    appendOut(`\n${layout.quotePrefix.trimEnd()}\n${layout.quotePrefix}`);
                                }
                                else {
                                    endsWithBlockBreak = true;
                                }
                                cursor = afterPos;
                                pos = afterPos;
                                lineChanged = true;
                                continue;
                            }
                        }
                    }
                    pos = tag.end;
                }
                if (lineChanged) {
                    if (cursor < working.length)
                        chunks.push(working.slice(cursor));
                    working = chunks.join('');
                }
            }
            if (lineChanged) {
                changed3d = true;
                if (startsWithBlockBreak) {
                    const prevLine = nextLines[nextLines.length - 1];
                    if (prevLine !== undefined) {
                        const prevLayout = lineLayout(prevLine);
                        if (prevLine.slice(prevLayout.quotePrefix.length).trim() !== '') {
                            pushLine(prevLayout.quotePrefix === layout.quotePrefix ? layout.quotePrefix.trimEnd() : '', '\n');
                        }
                    }
                }
                const prefix = line.slice(0, layout.contentStart);
                const emitted = startsWithQuotePrefix ? working : prefix + working;
                pushLine(emitted, br);
                // 行尾闭合 </p> 或行尾 <hr> 后紧跟另一段落时确保空行分隔。
                if (endsWithBlockBreak) {
                    const nextOrig = lines[i + 1];
                    if (nextOrig !== undefined) {
                        const nextLayout = lineLayout(nextOrig);
                        if (nextOrig.slice(nextLayout.quotePrefix.length).trim() !== '') {
                            pushLine(nextLayout.quotePrefix === layout.quotePrefix ? layout.quotePrefix.trimEnd() : '', '\n');
                        }
                    }
                }
            }
            else {
                pushLine(line, br);
            }
        }
        if (changed3d) {
            while (nextBreaks.length >= nextLines.length && nextBreaks.length > 0)
                nextBreaks.pop();
            current = joinLinesWithBreaks(nextLines, nextBreaks);
            // 若剥离 `<p>` 外壳后露出 `<p><h3>标题</h3></p>` 这类标题，再跑一次标题转换。
            if (/<h[1-6](?=[\s/>])/i.test(current)) {
                current = convertSafeHeadings(current, mask);
            }
        }
    }
    // 3e: 脱离 `<ul>`/`<ol>` 的孤立安全 `<li>` 条目
    current = convertSafeBareListItems(current, mask);
    return current;
}
const INLINE_FORMAT_MAP = {
    b: { marker: '**', cjkFriendly: true },
    strong: { marker: '**', cjkFriendly: true },
    i: { marker: '*', cjkFriendly: false },
    em: { marker: '*', cjkFriendly: false },
    s: { marker: '~~', cjkFriendly: false },
    del: { marker: '~~', cjkFriendly: false },
    strike: { marker: '~~', cjkFriendly: false },
};
function canFlank(before, first, last, after, marker, cjkFriendly) {
    if (!first || !last || isUnicodeWhitespace(first) || isUnicodeWhitespace(last))
        return false;
    const markerChar = marker[0];
    if (before === markerChar || after === markerChar)
        return false;
    // 宿主 cjkFriendlyStrong 仅放宽闭合侧（_close），开启侧（_open）严格遵循 CommonMark。
    const leftOk = !isUnicodePunctuation(first)
        || isUnicodeWhitespace(before)
        || isUnicodePunctuation(before);
    const rightOk = !isUnicodePunctuation(last)
        || isUnicodeWhitespace(after)
        || isUnicodePunctuation(after)
        || (cjkFriendly && isCjkChar(after));
    return leftOk && rightOk;
}
/** Pass 4：把满足 CommonMark 贴合条件的纯样式行内格式化标签转为 Markdown 强调/删除线。 */
function convertSafeInlineFormatting(text, mask) {
    if (!/<(?:b|strong|i|em|s|del|strike)(?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented } = getLinesAndIndented(text, mask);
    let changed = false;
    const validateNestedStarCore = (core, outerMarker, beforeChar, afterChar) => {
        const innerRe = outerMarker === '**' ? /\*[^*]+\*/g : /\*\*[^*]+\*\*/g;
        const innerWidth = outerMarker === '**' ? 1 : 2;
        const innerMarker = outerMarker === '**' ? '*' : '**';
        if (outerMarker === '**' && core.includes('**'))
            return null;
        const matches = [];
        let cursor = 0;
        for (let m = innerRe.exec(core); m; m = innerRe.exec(core)) {
            if (core.slice(cursor, m.index).includes('*'))
                return null;
            matches.push({ start: m.index, end: innerRe.lastIndex });
            cursor = innerRe.lastIndex;
        }
        if (core.slice(cursor).includes('*') || matches.length === 0)
            return null;
        for (const m of matches) {
            const innerText = core.slice(m.start + innerWidth, m.end - innerWidth);
            if (!innerText)
                return null;
            const inBefore = m.start === 0 ? beforeChar : boundaryChar(core, m.start - 1, 'end', mask);
            const inAfter = m.end === core.length ? afterChar : boundaryChar(core, m.end, 'start', mask);
            const inFirst = boundaryChar(innerText, 0, 'start', mask);
            const inLast = boundaryChar(innerText, innerText.length - 1, 'end', mask);
            if (!canFlank(inBefore, inFirst, inLast, inAfter, innerMarker, false))
                return null;
        }
        const leftTriple = matches[0].start === 0;
        const rightTriple = matches[matches.length - 1].end === core.length;
        const firstSlice = leftTriple ? core.slice(innerWidth, matches[0].end - innerWidth) : core;
        const lastSlice = rightTriple ? core.slice(matches[matches.length - 1].start + innerWidth, core.length - innerWidth) : core;
        return {
            firstChar: boundaryChar(firstSlice, 0, 'start', mask),
            lastChar: boundaryChar(lastSlice, lastSlice.length - 1, 'end', mask),
            leftTriple,
            rightTriple,
        };
    };
    const formatInlineSegment = (seg, prevChar, nextChar, spec) => {
        const leadSpaces = /^[ \t]*/.exec(seg)[0];
        const trailSpaces = /[ \t]*$/.exec(seg)[0];
        const core = seg.slice(leadSpaces.length, seg.length - trailSpaces.length);
        if (!core || hasTrailingOddBackslashes(core))
            return null;
        const beforeChar = leadSpaces.length > 0 ? ' ' : prevChar;
        const afterChar = trailSpaces.length > 0 ? ' ' : nextChar;
        if (spec.marker === '~~') {
            if (core.includes('~'))
                return null;
            const firstChar = boundaryChar(core, 0, 'start', mask);
            const lastChar = boundaryChar(core, core.length - 1, 'end', mask);
            if (!canFlank(beforeChar, firstChar, lastChar, afterChar, spec.marker, spec.cjkFriendly))
                return null;
            return leadSpaces + spec.marker + core + spec.marker + trailSpaces;
        }
        if (!core.includes('*')) {
            const firstChar = boundaryChar(core, 0, 'start', mask);
            const lastChar = boundaryChar(core, core.length - 1, 'end', mask);
            if (!canFlank(beforeChar, firstChar, lastChar, afterChar, spec.marker, spec.cjkFriendly))
                return null;
            return leadSpaces + spec.marker + core + spec.marker + trailSpaces;
        }
        const nested = validateNestedStarCore(core, spec.marker, beforeChar, afterChar);
        if (!nested)
            return null;
        const markerChar = spec.marker[0];
        if (!nested.firstChar || !nested.lastChar || isUnicodeWhitespace(nested.firstChar) || isUnicodeWhitespace(nested.lastChar))
            return null;
        if (beforeChar === markerChar || afterChar === markerChar)
            return null;
        const rightCjk = nested.rightTriple ? false : spec.cjkFriendly;
        const leftOk = !isUnicodePunctuation(nested.firstChar)
            || isUnicodeWhitespace(beforeChar)
            || isUnicodePunctuation(beforeChar);
        const rightOk = !isUnicodePunctuation(nested.lastChar)
            || isUnicodeWhitespace(afterChar)
            || isUnicodePunctuation(afterChar)
            || (rightCjk && isCjkChar(afterChar));
        if (!leftOk || !rightOk)
            return null;
        return leadSpaces + spec.marker + core + spec.marker + trailSpaces;
    };
    const CLOSE_FORMAT_GLOBAL_RE = {
        b: /<\/b\s*>/gi,
        strong: /<\/strong\s*>/gi,
        i: /<\/i\s*>/gi,
        em: /<\/em\s*>/gi,
        s: /<\/s\s*>/gi,
        del: /<\/del\s*>/gi,
        strike: /<\/strike\s*>/gi,
    };
    const CLOSE_FORMAT_SINGLE_RE = {
        b: /<\/b\s*>/i,
        strong: /<\/strong\s*>/i,
        i: /<\/i\s*>/i,
        em: /<\/em\s*>/i,
        s: /<\/s\s*>/i,
        del: /<\/del\s*>/i,
        strike: /<\/strike\s*>/i,
    };
    for (let i = 0; i < lines.length; i++) {
        if (indented.has(i))
            continue;
        let line = lines[i];
        if (!/<(?:b|strong|i|em|s|del|strike)(?=[\s/>])/i.test(line))
            continue;
        let lineChanged = false;
        for (let pass = 0; pass < 3; pass++) {
            const parseTag = createHtmlTagParser(line);
            const nextCloseByTag = new Map();
            let out = '';
            let cursor = 0;
            let pos = 0;
            let passChanged = false;
            while (pos < line.length) {
                const open = line.indexOf('<', pos);
                if (open < 0)
                    break;
                const tag = parseTag(open);
                if (!tag || tag.closing || tag.selfClosing) {
                    pos = tag ? tag.end : open + 1;
                    continue;
                }
                const spec = Object.hasOwn(INLINE_FORMAT_MAP, tag.name) ? INLINE_FORMAT_MAP[tag.name] : undefined;
                if (!spec) {
                    pos = tag.end;
                    continue;
                }
                const attrs = parseSafeTagAttrs(tag.rawAttrs);
                if (!attrs || !hasOnlyAttrs(attrs, SPAN_SAFE_ATTRS)) {
                    pos = tag.end;
                    continue;
                }
                // 前导奇数反斜杠（如 `\<b>a</b>`）在 CommonMark 中会转义首 `*`/`~` 导致裸露标记，跳过转换。
                const escapedBefore = cursor === tag.start && out.length > 0
                    ? hasOddBackslashesBefore(out, out.length)
                    : hasOddBackslashesBefore(line, tag.start);
                if (escapedBefore) {
                    pos = tag.end;
                    continue;
                }
                let cachedClose = nextCloseByTag.get(tag.name);
                if (cachedClose === null) {
                    pos = tag.end;
                    continue;
                }
                if (cachedClose === undefined || cachedClose.index < tag.end) {
                    const closeRe = CLOSE_FORMAT_GLOBAL_RE[tag.name];
                    closeRe.lastIndex = tag.end;
                    const closeMatch = closeRe.exec(line);
                    cachedClose = closeMatch ? { index: closeMatch.index, end: closeRe.lastIndex } : null;
                    nextCloseByTag.set(tag.name, cachedClose);
                }
                if (!cachedClose) {
                    pos = tag.end;
                    continue;
                }
                const closeIndex = cachedClose.index;
                const closeEnd = cachedClose.end;
                const inner = line.slice(tag.end, closeIndex);
                // 相邻转换（如 <i>a</i><i>b</i>）时用已生成的 out 末尾字符检查贴合，避免合并成 *a**b* / **a****b** / ~~a~~~~b~~。
                const outerBefore = cursor === tag.start && out.length > 0
                    ? boundaryChar(out, out.length - 1, 'end', mask)
                    : boundaryChar(line, tag.start - 1, 'end', mask);
                const outerAfter = boundaryChar(line, closeEnd, 'start', mask);
                // 含嵌套标签时仅允许内部存在安全 `<br>`/`</br>`（按断行拆段分别包裹），其它嵌套留给更内层或跳过。
                if (inner.includes('<') || inner.includes('>')) {
                    const parseInnerTag = createHtmlTagParser(inner);
                    const segments = [];
                    let segPos = 0;
                    let brCount = 0;
                    let valid = true;
                    let badAt = tag.end;
                    while (segPos < inner.length) {
                        const lt = inner.indexOf('<', segPos);
                        if (lt < 0) {
                            const gt = inner.indexOf('>', segPos);
                            if (gt >= 0) {
                                valid = false;
                                badAt = tag.end + gt + 1;
                                break;
                            }
                            if (segPos < inner.length)
                                segments.push({ kind: 'text', text: inner.slice(segPos) });
                            break;
                        }
                        const gt = inner.indexOf('>', segPos);
                        if (gt >= 0 && gt < lt) {
                            valid = false;
                            badAt = tag.end + gt + 1;
                            break;
                        }
                        if (lt > segPos)
                            segments.push({ kind: 'text', text: inner.slice(segPos, lt) });
                        const innerTag = parseInnerTag(lt);
                        if (!innerTag || innerTag.name !== 'br') {
                            valid = false;
                            badAt = tag.end + lt;
                            break;
                        }
                        if (!innerTag.closing) {
                            const brAttrs = parseSafeTagAttrs(innerTag.rawAttrs);
                            if (!brAttrs || !hasOnlyAttrs(brAttrs, BR_SAFE_ATTRS)) {
                                valid = false;
                                badAt = tag.end + innerTag.end;
                                break;
                            }
                        }
                        segments.push({ kind: 'br', raw: inner.slice(innerTag.start, innerTag.end) });
                        brCount++;
                        segPos = innerTag.end;
                    }
                    if (!valid || brCount === 0) {
                        pos = Math.max(tag.end, badAt);
                        continue;
                    }
                    let rebuilt = '';
                    let nonEmptyCount = 0;
                    for (let s = 0; s < segments.length; s++) {
                        const seg = segments[s];
                        if (seg.kind === 'br') {
                            rebuilt += seg.raw;
                            continue;
                        }
                        if (!seg.text.trim()) {
                            rebuilt += seg.text;
                            continue;
                        }
                        const segBefore = s === 0 ? outerBefore : ' ';
                        const segAfter = s === segments.length - 1 ? outerAfter : ' ';
                        const formatted = formatInlineSegment(seg.text, segBefore, segAfter, spec);
                        if (formatted === null) {
                            valid = false;
                            break;
                        }
                        rebuilt += formatted;
                        nonEmptyCount++;
                    }
                    if (!valid || nonEmptyCount === 0) {
                        pos = closeEnd;
                        continue;
                    }
                    out += line.slice(cursor, tag.start) + rebuilt;
                    cursor = closeEnd;
                    pos = closeEnd;
                    passChanged = true;
                    continue;
                }
                const formatted = formatInlineSegment(inner, outerBefore, outerAfter, spec);
                if (formatted === null) {
                    pos = closeEnd;
                    continue;
                }
                out += line.slice(cursor, tag.start) + formatted;
                cursor = closeEnd;
                pos = closeEnd;
                passChanged = true;
            }
            if (!passChanged)
                break;
            out += line.slice(cursor);
            line = out;
            lineChanged = true;
        }
        if (lineChanged) {
            lines[i] = line;
            changed = true;
        }
    }
    // 4b: 多行纯样式 <b>/<i>/<s>（如跨行旁白/对白），逐行按 CommonMark 贴合条件包裹。
    const afterSingle = changed ? joinLinesWithBreaks(lines, breaks) : text;
    if (!/<(?:b|strong|i|em|s|del|strike)(?=[\s/>])/i.test(afterSingle))
        return afterSingle;
    const tableLines = getCachedGfmTableLines(afterSingle, mask);
    const blockMarkerRe = /^(?:#{1,6}(?:[ \t]|$)|(?:[-*_][ \t]*){3,}$|[-+*][ \t]+|\d{1,9}[.)][ \t]+|>)/;
    let multiChanged = false;
    for (let multiPass = 0; multiPass < 3; multiPass++) {
        let passMultiChanged = false;
        for (let i = 0; i < lines.length; i++) {
            if (indented.has(i) || tableLines.has(i))
                continue;
            const line = lines[i];
            if (!/<(?:b|strong|i|em|s|del|strike)(?=[\s/>])/i.test(line))
                continue;
            const startLayout = lineLayout(line);
            const parseTag = createHtmlTagParser(line);
            let pos = startLayout.contentStart;
            while (pos < line.length) {
                const open = line.indexOf('<', pos);
                if (open < 0)
                    break;
                const tag = parseTag(open);
                if (!tag || tag.closing || tag.selfClosing) {
                    pos = tag ? tag.end : open + 1;
                    continue;
                }
                const spec = Object.hasOwn(INLINE_FORMAT_MAP, tag.name) ? INLINE_FORMAT_MAP[tag.name] : undefined;
                if (!spec) {
                    pos = tag.end;
                    continue;
                }
                const attrs = parseSafeTagAttrs(tag.rawAttrs);
                if (!attrs || !hasOnlyAttrs(attrs, SPAN_SAFE_ATTRS)) {
                    pos = tag.end;
                    continue;
                }
                if (hasOddBackslashesBefore(line, tag.start)) {
                    pos = tag.end;
                    continue;
                }
                if (line.indexOf('<', tag.end) >= 0 || line.indexOf('>', tag.end) >= 0) {
                    pos = tag.end;
                    continue;
                }
                const firstTail = line.slice(tag.end);
                if (hasFencePlaceholder(firstTail, mask)) {
                    pos = tag.end;
                    continue;
                }
                const closeRe = CLOSE_FORMAT_SINGLE_RE[tag.name];
                let closeLine = -1;
                let closeMatch = null;
                let valid = true;
                const maxScan = Math.min(lines.length - 1, i + 64);
                for (let j = i + 1; j <= maxScan; j++) {
                    if (indented.has(j) || tableLines.has(j)) {
                        valid = false;
                        break;
                    }
                    const jLine = lines[j];
                    const jLayout = lineLayout(jLine);
                    if (jLayout.quotePrefix !== startLayout.quotePrefix) {
                        valid = false;
                        break;
                    }
                    const jContent = jLine.slice(jLayout.quotePrefix.length);
                    if (hasFencePlaceholder(jContent, mask)) {
                        valid = false;
                        break;
                    }
                    const found = closeRe.exec(jLine);
                    if (found) {
                        const beforeClose = jLine.slice(jLayout.quotePrefix.length, found.index);
                        if (beforeClose.includes('<') || beforeClose.includes('>') || blockMarkerRe.test(beforeClose.trimStart())) {
                            valid = false;
                        }
                        else {
                            closeLine = j;
                            closeMatch = found;
                        }
                        break;
                    }
                    if (jContent.includes('<') || jContent.includes('>') || blockMarkerRe.test(jContent.trimStart())) {
                        valid = false;
                        break;
                    }
                }
                if (!valid || closeLine < 0 || !closeMatch) {
                    pos = tag.end;
                    continue;
                }
                // 逐行尝试包裹；全部非空行都满足贴合规则才整体替换。
                const replacements = new Map();
                let nonEmptyCount = 0;
                const outerBefore = boundaryChar(line, tag.start - 1, 'end', mask);
                const closeEnd = closeMatch.index + closeMatch[0].length;
                const outerAfter = boundaryChar(lines[closeLine], closeEnd, 'start', mask);
                if (firstTail.trim()) {
                    const formatted = formatInlineSegment(firstTail, outerBefore, ' ', spec);
                    if (formatted === null) {
                        pos = tag.end;
                        continue;
                    }
                    replacements.set(i, line.slice(0, tag.start) + formatted);
                    nonEmptyCount++;
                }
                else {
                    replacements.set(i, line.slice(0, tag.start) + firstTail);
                }
                for (let j = i + 1; j < closeLine; j++) {
                    const jLine = lines[j];
                    const jBody = jLine.slice(startLayout.quotePrefix.length);
                    if (!jBody.trim())
                        continue;
                    const formatted = formatInlineSegment(jBody, ' ', ' ', spec);
                    if (formatted === null) {
                        valid = false;
                        break;
                    }
                    replacements.set(j, startLayout.quotePrefix + formatted);
                    nonEmptyCount++;
                }
                let endTail = '';
                if (valid) {
                    const endLine = lines[closeLine];
                    const endBody = endLine.slice(startLayout.quotePrefix.length, closeMatch.index);
                    endTail = endLine.slice(closeEnd);
                    if (endBody.trim()) {
                        const formatted = formatInlineSegment(endBody, ' ', outerAfter, spec);
                        if (formatted === null)
                            valid = false;
                        else {
                            replacements.set(closeLine, startLayout.quotePrefix + formatted + endTail);
                            nonEmptyCount++;
                        }
                    }
                    else {
                        replacements.set(closeLine, startLayout.quotePrefix + endBody + endTail);
                    }
                }
                if (!valid || nonEmptyCount === 0) {
                    pos = tag.end;
                    continue;
                }
                for (const [idx, nextLine] of replacements)
                    lines[idx] = nextLine;
                multiChanged = true;
                passMultiChanged = true;
                i = endTail.includes('<') ? closeLine - 1 : closeLine;
                break;
            }
        }
        if (!passMultiChanged)
            break;
    }
    return changed || multiChanged ? joinLinesWithBreaks(lines, breaks) : text;
}
/** CommonMark 0.30/0.31 Type 6 块级 HTML 标签名集合（与宿主 `micromark-util-html-tag-name@2.0.1` 完全一致）。 */
const COMMONMARK_HTML_BLOCK_NAMES = new Set([
    'address', 'article', 'aside', 'base', 'basefont', 'blockquote', 'body', 'caption', 'center',
    'col', 'colgroup', 'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption',
    'figure', 'footer', 'form', 'frame', 'frameset', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head',
    'header', 'hr', 'html', 'iframe', 'legend', 'li', 'link', 'main', 'menu', 'menuitem', 'nav',
    'noframes', 'ol', 'optgroup', 'option', 'p', 'param', 'search', 'section', 'summary', 'table',
    'tbody', 'td', 'tfoot', 'th', 'thead', 'title', 'tr', 'track', 'ul',
]);
const ORPHAN_CLOSE_TAG_NAMES = new Set([
    ...COMMONMARK_HTML_BLOCK_NAMES,
    'b', 'strong', 'i', 'em', 's', 'del', 'strike',
    'pre', 'code', 'kbd', 'a', 'ruby', 'rt', 'rb', 'rp', 'img',
    'cite', 'q', 'sub', 'sup', 'big', 'ins', 'abbr', 'dfn', 'var', 'samp', 'tt', 'label',
    'time', 'data', 'output',
]);
const SAFE_EMPTY_SELF_CLOSING_BLOCKS = new Set([
    'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav',
    'figure', 'figcaption', 'details', 'summary', 'p', 'blockquote', 'center',
]);
const ORPHAN_STANDALONE_INLINE_OPENS = new Set(['b', 'strong', 'i', 'em', 's', 'del', 'strike']);
const ORPHAN_STANDALONE_OPEN_SCAN_NAMES = new Set([...ORPHAN_STANDALONE_INLINE_OPENS, 'pre']);
/**
 * Pass 4c：清理会触发 CommonMark Type 1/6/7 HTML 块并吞掉紧随代码围栏的残余标签：
 * - 无对应开标签的闭合块/格式标签（独占行或位于行首/列表项首且后跟正文，如 `</div> 正文`、`</pre>`、`</code>`）；
 * - 纯样式空自闭合结构容器（如 `<div/>`/`<section class="gap"/>`）；
 * - 后文无匹配闭标签或仅包裹单个代码围栏的纯样式独占行格式化/安全 `<pre>` 开标签（如 `<b>\n```json...\n</b>`、`<pre>\n...`）。
 * 成对出现的不安全/未转换标签、脚本闭标签（`</script>`）与缩进代码块一律原样保留。
 */
function stripOrphanBlockCloseLines(text, mask) {
    if (!text.includes('<'))
        return text;
    const { lines, breaks, indented } = getLinesAndIndented(text, mask);
    const openCounts = new Map();
    const nextLines = [];
    const nextBreaks = [];
    let changed = false;
    // O(N) 惰性 LIFO 栈预扫描，杜绝末尾存在单个闭标签时对前面所有未闭合开标签做 O(N^2) 向后扫描。
    let matchedLater = null;
    const hasMatchingCloseLater = (fromLine, startOffset) => {
        matchedLater ??= collectLaterMatchedOpens(lines, indented, ORPHAN_STANDALONE_OPEN_SCAN_NAMES);
        return matchedLater.get(fromLine)?.has(startOffset) === true;
    };
    /** 判定独占行安全格式化开标签是否仅包裹紧随的单个代码围栏与独立闭合标签（如 `<b>\n```json...\n</b>`）。 */
    const wrapsOnlyFenceBlock = (fromLine, quoteDepth, tagName) => {
        let j = fromLine + 1;
        let sawFence = false;
        while (j < lines.length) {
            const l = lines[j];
            const lay = lineLayout(l);
            if (quoteDepthOf(lay.quotePrefix) !== quoteDepth)
                return false;
            const body = l.slice(lay.contentStart).trim();
            if (!body) {
                j++;
                continue;
            }
            if (!isSingleFencePlaceholderLine(body, mask))
                return false;
            sawFence = true;
            j++;
            break;
        }
        if (!sawFence)
            return false;
        while (j < lines.length) {
            const l = lines[j];
            const lay = lineLayout(l);
            if (quoteDepthOf(lay.quotePrefix) !== quoteDepth)
                return false;
            const body = l.slice(lay.contentStart).trim();
            if (!body) {
                j++;
                continue;
            }
            const closeTag = parseHtmlTagAt(body, 0);
            return Boolean(closeTag && closeTag.closing && closeTag.name === tagName && closeTag.end === body.length);
        }
        return false;
    };
    const recordOpenCounts = (segment) => {
        const parseTag = createHtmlTagParser(segment);
        let pos = 0;
        while (pos < segment.length) {
            const open = segment.indexOf('<', pos);
            if (open < 0)
                break;
            const tag = parseTag(open);
            if (!tag) {
                pos = open + 1;
                continue;
            }
            if (ORPHAN_CLOSE_TAG_NAMES.has(tag.name) && !tag.selfClosing) {
                const cur = openCounts.get(tag.name) ?? 0;
                if (!tag.closing)
                    openCounts.set(tag.name, cur + 1);
                else if (cur > 0)
                    openCounts.set(tag.name, cur - 1);
            }
            pos = tag.end;
        }
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const br = i < breaks.length ? breaks[i] : undefined;
        if (indented.has(i) || !line.includes('<')) {
            nextLines.push(line);
            if (br !== undefined)
                nextBreaks.push(br);
            continue;
        }
        const layout = lineLayout(line);
        const content = line.slice(layout.contentStart).trimEnd();
        const list = !content.startsWith('<') ? splitListMarkerBeforeTag(content, layout.contentCol) : null;
        const target = list ? list.rest : content;
        const targetBase = layout.contentStart + (list ? list.listPrefix.length : 0);
        // 判定该行（或列表项标记后）是否完全由无对应开标签的闭合标签、空自闭合结构容器或真正未闭合/仅包围栏的纯样式开标签组成。
        let allDroppable = false;
        if (target.startsWith('<')) {
            const parseTargetTag = createHtmlTagParser(target);
            let pos = 0;
            let count = 0;
            let ok = true;
            while (pos < target.length) {
                while (pos < target.length && (target[pos] === ' ' || target[pos] === '\t'))
                    pos++;
                if (pos >= target.length)
                    break;
                const tag = parseTargetTag(pos);
                if (!tag) {
                    ok = false;
                    break;
                }
                if (tag.closing) {
                    if (!ORPHAN_CLOSE_TAG_NAMES.has(tag.name) || (openCounts.get(tag.name) ?? 0) > 0) {
                        ok = false;
                        break;
                    }
                }
                else if (tag.selfClosing) {
                    if (!SAFE_EMPTY_SELF_CLOSING_BLOCKS.has(tag.name)) {
                        ok = false;
                        break;
                    }
                    const attrs = parseSafeTagAttrs(tag.rawAttrs);
                    if (!attrs || !hasOnlyAttrs(attrs, BLOCK_SAFE_ATTRS)) {
                        ok = false;
                        break;
                    }
                }
                else if (ORPHAN_STANDALONE_INLINE_OPENS.has(tag.name)) {
                    const attrs = parseSafeTagAttrs(tag.rawAttrs);
                    const droppableOpen = attrs !== null
                        && hasOnlyAttrs(attrs, SPAN_SAFE_ATTRS)
                        && (!hasMatchingCloseLater(i, targetBase + tag.start) || (!list && wrapsOnlyFenceBlock(i, quoteDepthOf(layout.quotePrefix), tag.name)));
                    if (!droppableOpen) {
                        ok = false;
                        break;
                    }
                }
                else if (tag.name === 'pre') {
                    const attrs = parseSafeTagAttrs(tag.rawAttrs);
                    if (!attrs || !hasOnlyAttrs(attrs, BLOCK_SAFE_ATTRS) || hasMatchingCloseLater(i, targetBase + tag.start)) {
                        ok = false;
                        break;
                    }
                }
                else {
                    ok = false;
                    break;
                }
                count++;
                pos = tag.end;
            }
            allDroppable = ok && count > 0;
        }
        if (allDroppable) {
            if (list) {
                nextLines.push(`${line.slice(0, layout.contentStart)}${list.listPrefix.trimEnd()}`);
                if (br !== undefined)
                    nextBreaks.push(br);
            }
            changed = true;
            continue;
        }
        // 行首存在孤立闭合块/格式标签且同行后跟正文（如 `</div> 正文\n```json`）：剥离行首孤立闭标签，保留正文并阻止 Type 6 块。
        if (target.startsWith('</')) {
            const parseTargetTag = createHtmlTagParser(target);
            let pos = 0;
            let strippedCount = 0;
            while (pos < target.length) {
                let ws = pos;
                while (ws < target.length && (target[ws] === ' ' || target[ws] === '\t'))
                    ws++;
                if (ws >= target.length)
                    break;
                const tag = parseTargetTag(ws);
                if (!tag || !tag.closing || !ORPHAN_CLOSE_TAG_NAMES.has(tag.name) || (openCounts.get(tag.name) ?? 0) > 0)
                    break;
                strippedCount++;
                pos = tag.end;
            }
            if (strippedCount > 0) {
                const rest = target.slice(pos).replace(/^[ \t]+/, '');
                if (rest) {
                    recordOpenCounts(rest);
                    const prefix = list ? `${line.slice(0, layout.contentStart)}${list.listPrefix}` : line.slice(0, layout.contentStart);
                    nextLines.push(prefix + rest);
                    if (br !== undefined)
                        nextBreaks.push(br);
                    changed = true;
                    continue;
                }
            }
        }
        // 非可丢弃行：记录本行内所有相关标签的开闭计数，防止误删成对闭标签。
        recordOpenCounts(line.slice(layout.contentStart));
        nextLines.push(line);
        if (br !== undefined)
            nextBreaks.push(br);
    }
    if (!changed)
        return text;
    while (nextBreaks.length >= nextLines.length && nextBreaks.length > 0)
        nextBreaks.pop();
    return joinLinesWithBreaks(nextLines, nextBreaks);
}
/** Pass 5：按上下文把 `<br>` / `</br>` 转为 GFM 表格空格、独立空行或 CommonMark 硬换行。 */
function convertSafeLineBreaks(text, mask) {
    if (!/<\/?br(?=[\s/>])/i.test(text))
        return text;
    const { lines, breaks, indented, tableLines } = getLinesIndentedTables(text, mask);
    let changed = false;
    for (let i = 0; i < lines.length; i++) {
        if (indented.has(i))
            continue;
        const line = lines[i];
        if (!/<\/?br(?=[\s/>])/i.test(line))
            continue;
        const layout = lineLayout(line);
        const content = line.slice(layout.contentStart);
        if (isSingleFencePlaceholderLine(content.trim(), mask))
            continue;
        // 收集本行所有安全 <br> 及无属性 </br> 位置
        const parseTag = createHtmlTagParser(line);
        const brTags = [];
        let pos = layout.contentStart;
        while (pos < line.length) {
            const open = line.indexOf('<', pos);
            if (open < 0)
                break;
            const tag = parseTag(open);
            if (!tag) {
                pos = open + 1;
                continue;
            }
            if (tag.name === 'br') {
                if (tag.closing) {
                    brTags.push(tag);
                }
                else {
                    const attrs = parseSafeTagAttrs(tag.rawAttrs);
                    if (attrs && hasOnlyAttrs(attrs, BR_SAFE_ATTRS)) {
                        brTags.push(tag);
                    }
                }
            }
            pos = tag.end;
        }
        if (brTags.length === 0)
            continue;
        // 表格行绝不能拆成多行，否则整张 GFM 表格失效；用空格替代。
        if (tableLines.has(i)) {
            const chunks = [];
            let cursor = 0;
            let idx = 0;
            while (idx < brTags.length) {
                const start = brTags[idx].start;
                let end = brTags[idx].end;
                while (idx + 1 < brTags.length && isWhitespaceSpan(line, end, brTags[idx + 1].start)) {
                    idx++;
                    end = brTags[idx].end;
                }
                const before = line.slice(cursor, start);
                const afterChar = line[end];
                const needSpace = before.length > 0 && !/[\s|]$/.test(before) && afterChar !== undefined && !/^[\s|]/.test(afterChar);
                chunks.push(before);
                if (needSpace)
                    chunks.push(' ');
                cursor = end;
                idx++;
            }
            if (cursor < line.length)
                chunks.push(line.slice(cursor));
            lines[i] = chunks.join('');
            changed = true;
            continue;
        }
        // 整行仅由 <br>/</br> 与空白构成：转为同引用层级的空行，避免触发 Type 7 HTML 块吞掉后续围栏。
        let onlyBr = true;
        let cursor = layout.contentStart;
        for (const tag of brTags) {
            if (!isWhitespaceSpan(line, cursor, tag.start)) {
                onlyBr = false;
                break;
            }
            cursor = tag.end;
        }
        if (onlyBr && isWhitespaceSpan(line, cursor, line.length)) {
            lines[i] = layout.quotePrefix.trimEnd();
            changed = true;
            continue;
        }
        // 行内 <br>/</br>：区分连续段落断行、行尾硬换行与行中硬换行（全程索引扫描与增量标记，严格 O(N)）。
        const nextLine = lines[i + 1];
        const nextContent = nextLine !== undefined ? nextLine.slice(lineLayout(nextLine).contentStart) : '';
        const nextIsContinuation = nextLine !== undefined
            && nextContent.trim() !== ''
            && !isSingleFencePlaceholderLine(nextContent.trim(), mask)
            && !/^(?:#{1,6}(?:[ \t]|$)|(?:[-*_][ \t]*){3,}$|[-+*][ \t]+|\d{1,9}[.)][ \t]+)/.test(nextContent);
        const chunks = [];
        let outLen = 0;
        let hasContentBefore = false;
        const pushChunk = (piece, checkContent) => {
            if (!piece)
                return;
            if (checkContent && !hasContentBefore) {
                const from = Math.min(piece.length, Math.max(0, layout.quotePrefix.length - outLen));
                if (!isWhitespaceSpan(piece, from, piece.length))
                    hasContentBefore = true;
            }
            chunks.push(piece);
            outLen += piece.length;
        };
        let c = 0;
        let idx = 0;
        while (idx < brTags.length) {
            const start = brTags[idx].start;
            let end = brTags[idx].end;
            let runCount = 1;
            while (idx + 1 < brTags.length && isWhitespaceSpan(line, end, brTags[idx + 1].start)) {
                idx++;
                end = brTags[idx].end;
                runCount++;
            }
            let beforeEnd = start;
            while (beforeEnd > c && (line[beforeEnd - 1] === ' ' || line[beforeEnd - 1] === '\t'))
                beforeEnd--;
            pushChunk(line.slice(c, beforeEnd), true);
            let afterPos = end;
            while (afterPos < line.length && (line[afterPos] === ' ' || line[afterPos] === '\t'))
                afterPos++;
            const atLineEnd = afterPos === line.length;
            if (atLineEnd) {
                if (runCount >= 2 && nextLine !== undefined && nextContent.trim() !== '') {
                    const nextQuote = lineLayout(nextLine).quotePrefix;
                    pushChunk(`\n${nextQuote === layout.quotePrefix ? layout.quotePrefix.trimEnd() : ''}`, false);
                }
                else if (runCount === 1 && nextIsContinuation) {
                    pushChunk('  ', false);
                }
                c = line.length;
            }
            else if (!hasContentBefore) {
                // 行首（或引用前缀后直接）出现 <br>：输出干净的空行而非带两个前导空格的硬换行。
                pushChunk(`\n${layout.quotePrefix}`, false);
                c = afterPos;
            }
            else if (runCount >= 2) {
                pushChunk(`\n${layout.quotePrefix.trimEnd()}\n${layout.quotePrefix}`, false);
                c = afterPos;
            }
            else {
                pushChunk('  ', false);
                pushChunk(`\n${layout.quotePrefix}`, false);
                c = afterPos;
            }
            idx++;
        }
        if (c < line.length)
            chunks.push(line.slice(c));
        lines[i] = chunks.join('');
        changed = true;
    }
    return changed ? joinLinesWithBreaks(lines, breaks) : text;
}
const EXPOSED_CUSTOM_TAG_HEAD_RE = /^<(\/?)([A-Za-z][\w.-]*(?::[A-Za-z0-9_][\w.-]*)?)(?=[ \t\u3000/>])/;
/**
 * 易与角色卡/模型自定义区块标签重名且不在 `HTML_CARD_CONTAINERS` 中的非卡面 HTML/SVG/MathML 元素名：
 * 在普通 Markdown 正文（已剥离真正 `<svg>`/`<math>`/`<details>` 卡面后）独占行出现时按安全伪包装壳清理。
 */
const STANDALONE_COLLIDING_WRAPPER_NAMES = new Set([
    'text', 'data', 'output', 'time', 'menu', 'search', 'summary', 'title',
    'image', 'line', 'view', 'stop', 'mask', 'filter', 'path', 'use', 'symbol',
    'g', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'defs', 'pattern',
    'clippath', 'tspan', 'tref', 'textpath', 'mpath', 'figcaption', 'caption',
]);
function classifyStandaloneExposedTag(token) {
    const custom = customTagName(token);
    if (custom !== null)
        return custom;
    if (!token.startsWith('<') || !token.endsWith('>') || token.includes('\n') || token.includes('\r'))
        return null;
    if (token.startsWith('<!--') || token.startsWith('<!') || token.startsWith('<?'))
        return null;
    if (isAutolinkToken(token))
        return null;
    const head = EXPOSED_CUSTOM_TAG_HEAD_RE.exec(token);
    if (!head)
        return null;
    if (scanCustomTagTokenEnd(token, 0) !== token.length - 1)
        return null;
    const closing = head[1] === '/';
    const name = head[2].toLowerCase();
    if (!STANDALONE_COLLIDING_WRAPPER_NAMES.has(name))
        return null;
    if (closing) {
        return token.slice(2 + head[2].length, -1).trim() === '' ? name : null;
    }
    const parsed = parseHtmlTagAt(token, 0);
    if (!parsed || parsed.end !== token.length)
        return null;
    const attrs = parseSafeTagAttrs(parsed.rawAttrs);
    if (!attrs || !hasOnlyAttrs(attrs, BLOCK_SAFE_ATTRS))
        return null;
    return name;
}
/**
 * Pass 6：清理经前序归一化剥壳或断行后新暴露出来的独占行自定义伪标签（如 `<center><Adventurer Profile></center>`、
 * `<font><status1></font>`、`<center><Body Status></center>`、`<p><status1>`、`<br><status1>`、`<h3>标题</h3><status1>`）、
 * 列表项内的独占行伪标签（`- <status1>`、`1. <status1>`，避开 4 列列表缩进代码）
 * 以及与非卡面 SVG/语义元素重名的安全独占行包装壳（`<text>`、`<data>` 等）；
 * 完整复用 `plainDetailsSyntax.ts` 的 `customTagName` 与带属性自定义元素/泛型/散文保护边界。
 */
function stripExposedCustomTags(text, mask) {
    if (!text.includes('<'))
        return text;
    const preservedCustomElements = collectAttributedCustomElementNames(text);
    const { lines, breaks, indented } = getLinesAndIndented(text, mask);
    const strippedNames = new Set();
    const nextLines = [];
    const nextBreaks = [];
    let changed = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const br = i < breaks.length ? breaks[i] : undefined;
        if (indented.has(i) || !line.includes('<')) {
            nextLines.push(line);
            if (br !== undefined)
                nextBreaks.push(br);
            continue;
        }
        const layout = lineLayout(line);
        const content = line.slice(layout.contentStart).trimEnd();
        const list = !content.startsWith('<') ? splitListMarkerBeforeTag(content, layout.contentCol) : null;
        const target = list ? list.rest : content;
        if (target.startsWith('<')) {
            const scanEnd = createCustomTagTokenEndScanner(target);
            let pos = 0;
            const names = [];
            let ok = true;
            while (pos < target.length) {
                if (target[pos] !== '<') {
                    ok = false;
                    break;
                }
                const end = scanEnd(pos);
                if (end <= pos) {
                    ok = false;
                    break;
                }
                const name = classifyStandaloneExposedTag(target.slice(pos, end + 1));
                if (name === null || (preservedCustomElements && preservedCustomElements.has(name))) {
                    ok = false;
                    break;
                }
                names.push(name);
                pos = end + 1;
                while (pos < target.length && (target[pos] === ' ' || target[pos] === '\t'))
                    pos++;
            }
            if (ok && names.length > 0) {
                for (const name of names)
                    strippedNames.add(name);
                if (list) {
                    nextLines.push(`${line.slice(0, layout.contentStart)}${list.listPrefix.trimEnd()}`);
                    if (br !== undefined)
                        nextBreaks.push(br);
                }
                changed = true;
                continue;
            }
        }
        nextLines.push(line);
        if (br !== undefined)
            nextBreaks.push(br);
    }
    if (!changed)
        return text;
    while (nextBreaks.length >= nextLines.length && nextBreaks.length > 0)
        nextBreaks.pop();
    let out = joinLinesWithBreaks(nextLines, nextBreaks);
    if (strippedNames.size === 0 || !out.includes('<'))
        return out;
    // 第二趟：同步清理与已确认伪标签完整键同名的行内配对残余（跳过缩进代码、列表 4 列缩进代码、泛型位置与带属性自定义元素）。
    const pass2 = getLinesAndIndented(out, mask);
    const indented2 = pass2.indented;
    let p2Changed = false;
    for (let i = 0; i < pass2.lines.length; i++) {
        if (indented2.has(i))
            continue;
        const line = pass2.lines[i];
        if (!line.includes('<'))
            continue;
        const layout = lineLayout(line);
        if (isListIndentedCodeLine(line, layout))
            continue;
        const scanEnd = createCustomTagTokenEndScanner(line);
        const chunks = [];
        let cursor = 0;
        let pos = layout.contentStart;
        let lineChanged = false;
        let strippedAtContentStart = false;
        while (pos < line.length) {
            const open = line.indexOf('<', pos);
            if (open < 0)
                break;
            const end = scanEnd(open);
            if (end > open) {
                const token = line.slice(open, end + 1);
                const closing = token[1] === '/';
                const isGenericPosition = !closing && open > 0 && /[A-Za-z0-9_$\])]/.test(line[open - 1]);
                if (!isGenericPosition) {
                    const name = classifyStandaloneExposedTag(token);
                    if (name !== null && strippedNames.has(name) && !(preservedCustomElements && preservedCustomElements.has(name))) {
                        if (open === layout.contentStart && cursor === 0)
                            strippedAtContentStart = true;
                        if (open > cursor)
                            chunks.push(line.slice(cursor, open));
                        cursor = end + 1;
                        lineChanged = true;
                    }
                }
                pos = end + 1;
                continue;
            }
            pos = open + 1;
        }
        if (lineChanged) {
            if (cursor < line.length)
                chunks.push(line.slice(cursor));
            let joined = chunks.join('');
            if (strippedAtContentStart) {
                const afterLayout = lineLayout(joined);
                if (afterLayout.indentCols >= 4) {
                    joined = afterLayout.quotePrefix + joined.slice(afterLayout.quotePrefix.length).replace(/^[ \t]+/, '');
                }
            }
            pass2.lines[i] = joined;
            p2Changed = true;
        }
    }
    if (p2Changed)
        out = joinLinesWithBreaks(pass2.lines, pass2.breaks);
    return out;
}
const COMMONMARK_RAW_OPEN_RE = /^<(pre|script|style|textarea)(?:[ \t>]|$)/i;
const COMMONMARK_RAW_CLOSE_RE = /<\/(?:pre|script|style|textarea)>/i;
const COMMONMARK_TYPE6_HEAD_RE = /^<\/?([A-Za-z][A-Za-z0-9-]*)(?:[ \t>]|\/(?=>)|$)/;
const HTML_VOID_TAG_NAMES = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);
const NON_FENCE_BLOCK_OPENER_RE = /^(?:#{1,6}(?:[ \t]|$)|(?:[-+*]|\d{1,9}[.)])[ \t]+|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$|\$\$(?:[ \t]|$)|\\\[(?:[ \t]|$))/;
const INLINE_MARKDOWN_SYNTAX_RE = /\*\*[^*\s][^*]*\*\*|~~[^~\s][^~]*~~|(?<![\\\w])\*[^*\s][^*]*\*(?!\w)|!?\[[^\]\n]+\]\([^\s)\n]+\)|(?<!\\)\$[^\s$][^$\n]*\$|\\\([^)\n]+\\\)/;
/** 精确按 `micromark-core-commonmark@2.0.3` `html-flow.js` 规则判定独占行是否构成 CommonMark Type 7 HTML 块。 */
function isCommonMarkType7Line(target) {
    const tag = parseHtmlTagAt(target, 0);
    if (!tag || tag.end !== target.length)
        return false;
    if (!/^[a-z][a-z0-9-]*$/i.test(tag.name))
        return false;
    if (COMMONMARK_HTML_BLOCK_NAMES.has(tag.name))
        return false;
    if (tag.closing)
        return true;
    if (tag.name === 'pre' || tag.name === 'script' || tag.name === 'style' || tag.name === 'textarea')
        return false;
    // 线性校验 CommonMark 属性语法（禁止畸形引号或未引号值内出现 `"'=<>`）
    const raw = tag.rawAttrs;
    let i = 0;
    while (i < raw.length) {
        let ws = 0;
        while (i < raw.length && (raw[i] === ' ' || raw[i] === '\t')) {
            i++;
            ws++;
        }
        if (i >= raw.length)
            break;
        if (ws === 0)
            return false;
        const first = raw[i];
        if (!/[A-Za-z_:]/.test(first))
            return false;
        i++;
        while (i < raw.length && /[A-Za-z0-9_.:-]/.test(raw[i]))
            i++;
        let eqPos = i;
        while (eqPos < raw.length && (raw[eqPos] === ' ' || raw[eqPos] === '\t'))
            eqPos++;
        if (eqPos < raw.length && raw[eqPos] === '=') {
            i = eqPos + 1;
            while (i < raw.length && (raw[i] === ' ' || raw[i] === '\t'))
                i++;
            if (i >= raw.length)
                return false;
            const ch = raw[i];
            if (ch === '"' || ch === "'") {
                const close = raw.indexOf(ch, i + 1);
                if (close < 0)
                    return false;
                i = close + 1;
                if (i < raw.length && raw[i] !== ' ' && raw[i] !== '\t')
                    return false;
            }
            else {
                const start = i;
                while (i < raw.length && raw[i] !== ' ' && raw[i] !== '\t') {
                    const c = raw[i];
                    if (c === '"' || c === "'" || c === '<' || c === '=' || c === '>' || c === '`')
                        return false;
                    i++;
                }
                if (i === start)
                    return false;
            }
        }
    }
    return true;
}
/** 单趟 O(N) LIFO 栈预扫描：记录在同行或后续行存在匹配闭标签的 HTML 开标签位置（忽略空元素与 Tier 2 多词伪标签）。 */
function collectMatchedHtmlOpens(lines, indented) {
    const matched = new Map();
    const stacks = new Map();
    for (let k = 0; k < lines.length; k++) {
        if (indented.has(k))
            continue;
        const kLine = lines[k];
        if (!kLine.includes('<'))
            continue;
        const parseTag = createHtmlTagParser(kLine);
        let kPos = 0;
        while (kPos < kLine.length) {
            const lt = kLine.indexOf('<', kPos);
            if (lt < 0)
                break;
            const t = parseTag(lt);
            if (!t) {
                kPos = lt + 1;
                continue;
            }
            if (!t.selfClosing && !HTML_VOID_TAG_NAMES.has(t.name)) {
                if (!t.closing) {
                    if (!isRawTextMultiWordPseudoTagToken(kLine.slice(t.start, t.end))) {
                        let stack = stacks.get(t.name);
                        if (!stack) {
                            stack = [];
                            stacks.set(t.name, stack);
                        }
                        stack.push({ lineIdx: k, start: t.start });
                    }
                }
                else {
                    const stack = stacks.get(t.name);
                    if (stack && stack.length > 0) {
                        const opened = stack.pop();
                        let lineSet = matched.get(opened.lineIdx);
                        if (!lineSet) {
                            lineSet = new Set();
                            matched.set(opened.lineIdx, lineSet);
                        }
                        lineSet.add(opened.start);
                    }
                }
            }
            kPos = t.end;
        }
    }
    return matched;
}
function hasInlineMarkdownSyntax(trimmed, mask) {
    if (mask.prefix && trimmed.includes(mask.prefix))
        return true;
    return INLINE_MARKDOWN_SYNTAX_RE.test(trimmed);
}
/**
 * Pass 7（兜底安全网）：当保留下来的不安全/带功能属性/未转换 HTML 块标签（Type 6/7）紧贴在围栏代码块、
 * 非围栏 Markdown 块（标题/列表/引用深化/GFM 表格/分割线/公式块/缩进代码）或闭块后含行内 Markdown 正文之前时，
 * 在活跃引用层级插入一个空行终止 HTML 块，避免后续 Markdown 被吞成字面文本（同时保留成对未闭合多行 HTML 容器内部原貌）；
 * 若存在未闭合的 Type 1 (`<pre>`/`<textarea>`)、Tier 2 多词伪标签 (`<Style Guide>`/`<Script Log>`)
 * 或 Type 3/4/5 (`<?`/`<!A`/`<![CDATA[`) 吞掉后续围栏/Markdown 块，对开标签行首 `<` 做 CommonMark 反斜杠转义。
 */
function separateHtmlBlocksBeforeFences(text, mask) {
    if (!text.includes('<'))
        return text;
    const { lines, breaks, indented } = getReadonlyLinesAndIndented(text, mask);
    let tableLines;
    const isTableLine = (idx) => (tableLines ??= getCachedGfmTableLines(text, mask)).has(idx);
    const nextLines = [];
    const nextBreaks = [];
    let changed = false;
    let activeQuoteDepth = 0;
    let activeQuotePrefix = '';
    let activeType67 = false;
    let inParagraph = false;
    let activeRaw = null;
    const openDepthByTag = new Map();
    let totalOpenDepth = 0;
    const resetOpenDepth = () => {
        if (totalOpenDepth > 0 || openDepthByTag.size > 0) {
            openDepthByTag.clear();
            totalOpenDepth = 0;
        }
    };
    let matchedOpens = null;
    const updateOpenDepth = (line, from, lineIdx) => {
        if (!line.includes('<'))
            return;
        matchedOpens ??= collectMatchedHtmlOpens(lines, indented);
        const lineMatched = matchedOpens.get(lineIdx);
        const parseTag = createHtmlTagParser(line);
        let pos = from;
        while (pos < line.length) {
            const lt = line.indexOf('<', pos);
            if (lt < 0)
                break;
            const tag = parseTag(lt);
            if (!tag) {
                pos = lt + 1;
                continue;
            }
            if (!tag.selfClosing && !HTML_VOID_TAG_NAMES.has(tag.name)) {
                if (!tag.closing) {
                    if (lineMatched?.has(tag.start)) {
                        openDepthByTag.set(tag.name, (openDepthByTag.get(tag.name) ?? 0) + 1);
                        totalOpenDepth++;
                    }
                }
                else {
                    const cur = openDepthByTag.get(tag.name) ?? 0;
                    if (cur > 0) {
                        if (cur === 1)
                            openDepthByTag.delete(tag.name);
                        else
                            openDepthByTag.set(tag.name, cur - 1);
                        totalOpenDepth--;
                    }
                }
            }
            pos = tag.end;
        }
    };
    let rawCloseLastLine = null;
    const hasRawCloseAtOrAfter = (kind, fromLine) => {
        if (!rawCloseLastLine) {
            rawCloseLastLine = { 'raw-pre': -1, pi: -1, decl: -1, cdata: -1 };
            for (let k = lines.length - 1; k >= 0; k--) {
                const l = lines[k];
                if (rawCloseLastLine['raw-pre'] < 0 && COMMONMARK_RAW_CLOSE_RE.test(l))
                    rawCloseLastLine['raw-pre'] = k;
                if (rawCloseLastLine.pi < 0 && l.includes('?>'))
                    rawCloseLastLine.pi = k;
                if (rawCloseLastLine.decl < 0 && l.includes('>'))
                    rawCloseLastLine.decl = k;
                if (rawCloseLastLine.cdata < 0 && l.includes(']]>'))
                    rawCloseLastLine.cdata = k;
            }
        }
        return rawCloseLastLine[kind] >= fromLine;
    };
    const closesActiveRaw = (kind, line) => {
        if (kind === 'raw-pre' || kind === 'raw-pseudo' || kind === 'raw-protected')
            return COMMONMARK_RAW_CLOSE_RE.test(line);
        if (kind === 'pi')
            return line.includes('?>');
        if (kind === 'decl')
            return line.includes('>');
        return line.includes(']]>');
    };
    const escapeActiveRaw = () => {
        if (!activeRaw)
            return;
        const openLine = nextLines[activeRaw.outIdx];
        nextLines[activeRaw.outIdx] = openLine.slice(0, activeRaw.ltOffset) + '\\' + openLine.slice(activeRaw.ltOffset);
        activeRaw = null;
        changed = true;
    };
    const insertType67Separator = () => {
        if (nextBreaks.length < nextLines.length)
            nextBreaks.push('\n');
        nextLines.push(activeQuotePrefix.trimEnd());
        nextBreaks.push('\n');
        activeType67 = false;
        resetOpenDepth();
        changed = true;
    };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const br = i < breaks.length ? breaks[i] : undefined;
        const layout = lineLayout(line);
        const quoteDepth = quoteDepthOf(layout.quotePrefix);
        // CommonMark 中只有引用层级减少才会退出外层引用并终止其 HTML 块；引用加深（`quoteDepth > activeQuoteDepth`）不会终止！
        if (quoteDepth < activeQuoteDepth) {
            activeQuoteDepth = quoteDepth;
            activeQuotePrefix = layout.quotePrefix;
            activeType67 = false;
            activeRaw = null;
            resetOpenDepth();
            inParagraph = false;
        }
        else if (!activeType67 && activeRaw === null && quoteDepth > activeQuoteDepth) {
            activeQuoteDepth = quoteDepth;
            activeQuotePrefix = layout.quotePrefix;
            inParagraph = false;
        }
        const content = line.slice(layout.contentStart);
        const trimmed = content.trimEnd();
        if (!trimmed) {
            activeType67 = false;
            resetOpenDepth();
            inParagraph = false;
            activeQuoteDepth = quoteDepth;
            activeQuotePrefix = layout.quotePrefix;
            nextLines.push(line);
            if (br !== undefined)
                nextBreaks.push(br);
            continue;
        }
        const list = !trimmed.startsWith('<') ? splitListMarkerBeforeTag(trimmed, layout.contentCol) : null;
        const target = list ? list.rest : trimmed;
        const ltOffset = layout.contentStart + (list ? list.listPrefix.length : 0);
        if (isFenceLine(trimmed, mask)) {
            if (activeRaw !== null && activeRaw.kind !== 'raw-protected') {
                escapeActiveRaw();
            }
            if (activeType67) {
                insertType67Separator();
            }
            activeQuoteDepth = quoteDepth;
            activeQuotePrefix = layout.quotePrefix;
            inParagraph = false;
            nextLines.push(line);
            if (br !== undefined)
                nextBreaks.push(br);
            continue;
        }
        const quoteDeepened = quoteDepth > activeQuoteDepth;
        const checkBlockOpener = () => quoteDeepened
            || NON_FENCE_BLOCK_OPENER_RE.test(trimmed)
            || layout.indentCols >= 4
            || isTableLine(i);
        if (activeRaw !== null) {
            const shouldEscapeRaw = activeRaw.kind === 'raw-pseudo'
                ? (checkBlockOpener() || hasInlineMarkdownSyntax(trimmed, mask))
                : (activeRaw.kind !== 'raw-protected' && checkBlockOpener() && !hasRawCloseAtOrAfter(activeRaw.kind, i));
            if (shouldEscapeRaw) {
                escapeActiveRaw();
                activeQuoteDepth = quoteDepth;
                activeQuotePrefix = layout.quotePrefix;
                inParagraph = false;
            }
            else {
                if (closesActiveRaw(activeRaw.kind, line))
                    activeRaw = null;
                nextLines.push(line);
                if (br !== undefined)
                    nextBreaks.push(br);
                continue;
            }
        }
        if (activeType67) {
            if (totalOpenDepth === 0 && (checkBlockOpener() || hasInlineMarkdownSyntax(trimmed, mask))) {
                insertType67Separator();
                activeQuoteDepth = quoteDepth;
                activeQuotePrefix = layout.quotePrefix;
                inParagraph = false;
            }
            else {
                updateOpenDepth(line, layout.contentStart, i);
                nextLines.push(line);
                if (br !== undefined)
                    nextBreaks.push(br);
                continue;
            }
        }
        if (!indented.has(i) && !activeType67 && target.startsWith('<')) {
            const rawOpen = COMMONMARK_RAW_OPEN_RE.exec(target);
            if (rawOpen) {
                const rawName = rawOpen[1].toLowerCase();
                const firstEnd = scanCustomTagTokenEnd(target, 0);
                const firstToken = firstEnd > 0 ? target.slice(0, firstEnd + 1) : target;
                const isRawPseudo = isRawTextMultiWordPseudoTagToken(firstToken);
                const kind = isRawPseudo
                    ? 'raw-pseudo'
                    : (rawName === 'script' || rawName === 'style' ? 'raw-protected' : 'raw-pre');
                if (!COMMONMARK_RAW_CLOSE_RE.test(target)) {
                    activeRaw = { kind, outIdx: nextLines.length, ltOffset };
                    activeQuoteDepth = quoteDepth;
                    activeQuotePrefix = layout.quotePrefix;
                }
                inParagraph = false;
            }
            else if (target.startsWith('<?')) {
                if (!target.includes('?>', 2)) {
                    activeRaw = { kind: 'pi', outIdx: nextLines.length, ltOffset };
                    activeQuoteDepth = quoteDepth;
                    activeQuotePrefix = layout.quotePrefix;
                }
                inParagraph = false;
            }
            else if (target.startsWith('<![CDATA[')) {
                if (!target.includes(']]>', 9)) {
                    activeRaw = { kind: 'cdata', outIdx: nextLines.length, ltOffset };
                    activeQuoteDepth = quoteDepth;
                    activeQuotePrefix = layout.quotePrefix;
                }
                inParagraph = false;
            }
            else if (/^<![A-Za-z]/.test(target)) {
                if (!target.includes('>', 2)) {
                    activeRaw = { kind: 'decl', outIdx: nextLines.length, ltOffset };
                    activeQuoteDepth = quoteDepth;
                    activeQuotePrefix = layout.quotePrefix;
                }
                inParagraph = false;
            }
            else {
                const type6 = COMMONMARK_TYPE6_HEAD_RE.exec(target);
                if (type6 && COMMONMARK_HTML_BLOCK_NAMES.has(type6[1].toLowerCase())) {
                    activeType67 = true;
                    activeQuoteDepth = quoteDepth;
                    activeQuotePrefix = layout.quotePrefix;
                    resetOpenDepth();
                    updateOpenDepth(line, layout.contentStart, i);
                    inParagraph = false;
                }
                else if ((!inParagraph || list !== null) && isCommonMarkType7Line(target)) {
                    activeType67 = true;
                    activeQuoteDepth = quoteDepth;
                    activeQuotePrefix = layout.quotePrefix;
                    resetOpenDepth();
                    updateOpenDepth(line, layout.contentStart, i);
                    inParagraph = false;
                }
                else {
                    inParagraph = true;
                }
            }
        }
        else if (!activeType67) {
            inParagraph = !/^(?:#{1,6}(?:[ \t]|$)|(?:[-*_][ \t]*){3,}$)/.test(trimmed);
        }
        nextLines.push(line);
        if (br !== undefined)
            nextBreaks.push(br);
    }
    if (!changed)
        return text;
    while (nextBreaks.length >= nextLines.length && nextBreaks.length > 0)
        nextBreaks.pop();
    return joinLinesWithBreaks(nextLines, nextBreaks);
}
/**
 * 将送入宿主 `MarkdownText` 的普通 Markdown 文本做只读展示归一化，
 * 避免酒馆角色卡内常见安全 HTML 标签原样裸露或触发 CommonMark HTML 块吞掉代码围栏。
 */
export function normalizeHostMarkdown(text) {
    if (!text || !text.includes('<'))
        return text;
    const mask = maskMarkdownCode(text);
    let out = mask.masked;
    if (!out.includes('<'))
        return text;
    out = convertSafePreBlocks(out, mask);
    out = convertSafeInlineCode(out, mask);
    out = convertSafeImages(out, mask);
    out = unwrapSafePresentational(out, mask);
    out = convertSafeRuby(out, mask);
    out = convertSafeLinks(out, mask);
    out = normalizeBlockHtml(out, mask);
    out = convertSafeInlineFormatting(out, mask);
    out = stripOrphanBlockCloseLines(out, mask);
    out = convertSafeLinks(out, mask);
    out = convertSafeLineBreaks(out, mask);
    out = stripExposedCustomTags(out, mask);
    out = separateHtmlBlocksBeforeFences(out, mask);
    if (out === mask.masked)
        return text;
    return mask.restore(out.replace(/(\r?\n)(?:[ \t]*\r?\n){2,}/g, '$1$1'));
}
