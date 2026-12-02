/**
 * 开场白入模净化纯函数引擎：将带大段 HTML/CSS/JS/SVG 视觉代码的开场白压缩为干净的入模文本，
 * 同时保持 O(n) 线性扫描、保护普通代码块与非 HTML 尖括号、保留块级段落/列表/表格可读性。
 *
 * 三种模式：
 * - `off`：关闭净化，原文入模；
 * - `strip-code`：剥离 `<style>`/`<script>`/`<svg>`/`<head>`/`<noscript>`/`<template>`/媒体/嵌入、
 *   HTML 注释、DOCTYPE、机读元数据块及内联 `style`/`on*`/超大 `data:` 属性，保留语义 HTML 骨架与正文；
 * - `plain-text`：在 `strip-code` 基础上进一步按 HTML5 词法剥离所有标准 HTML/SVG/MathML 与自定义短横线元素，
 *   转换块级换行/列表/表格分隔并安全解码 HTML 实体，输出紧凑纯文本剧情。
 */
import { isUntypedHtmlFenceContent } from './htmlFence.js';
import { findHtmlOpaqueEnd } from './htmlFragment.js';
import { markdownCodeScanner } from './markdownCode.js';
import { createHtmlTagEndScanner, CUSTOM_ELEMENT_NAME_RE, findHtmlCommentEnd, isDisplayMetaTagName, isHtml5SelfClosingTag, isKnownHtmlElementName, } from './plainDetailsSyntax.js';
import { estimateTokens } from './tokenize.js';
export const GREETING_HTML_MODES = ['off', 'strip-code', 'plain-text'];
export function isGreetingHtmlMode(value) {
    return value === 'off' || value === 'strip-code' || value === 'plain-text';
}
const isHtmlSpace = (ch) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
/** 整段移除（标签及内部全部内容）的纯原始文本块，按首个同名闭标签终止。 */
const DROP_RAW_OPAQUE_TAGS = new Set(['style', 'script', 'noscript', 'xmp']);
/** 整段移除且可能嵌套的结构化视觉/媒体/不可见容器。 */
const DROP_NESTED_BLOCK_TAGS = new Set([
    'svg', 'head', 'template', 'iframe', 'object', 'canvas', 'audio', 'video', 'applet',
]);
/** 整段移除的酒馆机读元数据块（前端展示原稿保留供 MVU `<initvar>` 等使用，模型历史无需接收）。 */
const DROP_META_BLOCK_TAGS = new Set([
    'initvar', 'updatevariable', 'jsonpatch', 'statusplaceholderimpl',
]);
/** 空标签直接丢弃的不可见/嵌入元素。 */
const DROP_VOID_TAGS = new Set(['meta', 'link', 'base', 'embed', 'param', 'source', 'track', 'area', 'col', 'wbr']);
/** `plain-text` 模式下代表块级换行的 HTML 元素。 */
const BLOCK_BREAK_TAGS = new Set([
    'address', 'article', 'aside', 'blockquote', 'body', 'caption', 'center', 'dd', 'details',
    'dialog', 'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'html', 'legend', 'listing',
    'main', 'marquee', 'menu', 'nav', 'ol', 'optgroup', 'option', 'p', 'pre', 'search',
    'section', 'summary', 'table', 'tbody', 'tfoot', 'thead', 'tr', 'ul',
]);
/** 常见 HTML 命名实体映射（单趟解码，绝不二次解码）。 */
const NAMED_ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ensp: ' ',
    emsp: ' ',
    thinsp: ' ',
    mdash: '—',
    ndash: '–',
    hellip: '…',
    ldquo: '“',
    rdquo: '”',
    lsquo: '‘',
    rsquo: '’',
    bull: '•',
    middot: '·',
    copy: '©',
    reg: '®',
    trade: '™',
    times: '×',
    divide: '÷',
    plusmn: '±',
    larr: '←',
    rarr: '→',
    uarr: '↑',
    darr: '↓',
    laquo: '«',
    raquo: '»',
    hearts: '♥',
    spades: '♠',
    clubs: '♣',
    diams: '♦',
    starf: '★',
    star: '☆',
    check: '✓',
    cross: '✗',
};
const ENTITY_RE = /&(?:#x([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([A-Za-z][A-Za-z0-9]{1,15}));/g;
const TAG_HEAD_Y_RE = /<(\/?)([A-Za-z][A-Za-z0-9:-]*)/y;
const URI_AUTOLINK_RE = /^<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]+>$/;
const EMAIL_AUTOLINK_RE = /^<[A-Za-z0-9.!#$%&'*+?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*>$/;
/** 单趟解码常见命名与数字 HTML 实体；拒绝控制字符与孤立代理项。 */
export function decodeHtmlEntities(text) {
    if (!text.includes('&'))
        return text;
    return text.replace(ENTITY_RE, (full, hex, dec, named) => {
        if (hex !== undefined || dec !== undefined) {
            const code = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10);
            if (!Number.isSafeInteger(code) || code < 0x09 || code > 0x10ffff)
                return full;
            if (code >= 0xd800 && code <= 0xdfff)
                return full;
            if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
                return full;
            if (code >= 0x7f && code <= 0x9f)
                return full;
            return code === 0xa0 ? ' ' : String.fromCodePoint(code);
        }
        if (named !== undefined) {
            if (Object.hasOwn(NAMED_ENTITIES, named))
                return NAMED_ENTITIES[named];
            const lower = named.toLowerCase();
            return Object.hasOwn(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : full;
        }
        return full;
    });
}
/** 扫描 `<!DOCTYPE ...>` / `<?xml ...?>` 等声明末尾（支持引号内 `>`）。 */
function findDeclarationEnd(text, start, limit) {
    let quote = null;
    for (let i = start + 2; i < limit; i++) {
        const ch = text[i];
        if (quote) {
            if (ch === quote)
                quote = null;
            continue;
        }
        if (ch === '"' || ch === "'")
            quote = ch;
        else if (ch === '>')
            return i + 1;
    }
    return -1;
}
/** 扫描可嵌套容器块的闭合位置（如 `<svg>...</svg>`、`<head>...</head>`、`<template>...</template>`）。 */
function findNestedBlockEnd(text, contentStart, limit, tagName, unclosedOpaque, findTagEnd, onHeadTitle) {
    let cursor = contentStart;
    let depth = 1;
    while (cursor < limit) {
        const open = text.indexOf('<', cursor);
        if (open < 0 || open >= limit)
            return limit;
        if (text.startsWith('<!--', open)) {
            const commentEnd = findHtmlCommentEnd(text, open, limit);
            if (commentEnd < 0)
                return limit;
            cursor = commentEnd;
            continue;
        }
        if (text.startsWith('<![CDATA[', open)) {
            const cdataEnd = text.indexOf(']]>', open + 9);
            if (cdataEnd < 0 || cdataEnd + 3 > limit)
                return limit;
            cursor = cdataEnd + 3;
            continue;
        }
        TAG_HEAD_Y_RE.lastIndex = open;
        const match = TAG_HEAD_Y_RE.exec(text);
        if (!match) {
            cursor = open + 1;
            continue;
        }
        const closing = match[1] === '/';
        const name = match[2].toLowerCase();
        const headEnd = TAG_HEAD_Y_RE.lastIndex;
        if (headEnd < limit && !isHtmlSpace(text[headEnd]) && text[headEnd] !== '/' && text[headEnd] !== '>') {
            cursor = open + 1;
            continue;
        }
        const tagEnd = findTagEnd(headEnd);
        if (tagEnd < 0)
            return limit;
        if (!closing && tagName === 'head' && name === 'title' && onHeadTitle && !isHtml5SelfClosingTag(text, headEnd, tagEnd)) {
            const titleEnd = findHtmlOpaqueEnd(text, tagEnd, 'title', unclosedOpaque);
            if (titleEnd !== null && titleEnd <= limit) {
                const closeAt = text.lastIndexOf('</', titleEnd);
                const rawTitle = closeAt >= tagEnd ? text.slice(tagEnd, closeAt) : '';
                const cleaned = decodeHtmlEntities(rawTitle).replace(/\s+/g, ' ').trim();
                if (cleaned)
                    onHeadTitle(cleaned);
                cursor = titleEnd;
                continue;
            }
        }
        if (!closing && DROP_RAW_OPAQUE_TAGS.has(name) && !isHtml5SelfClosingTag(text, headEnd, tagEnd)) {
            const opaqueEnd = findHtmlOpaqueEnd(text, tagEnd, name, unclosedOpaque);
            if (opaqueEnd === null || opaqueEnd > limit)
                return limit;
            cursor = opaqueEnd;
            continue;
        }
        if (name === tagName) {
            if (closing) {
                depth--;
                if (depth === 0)
                    return tagEnd;
            }
            else if (!isHtml5SelfClosingTag(text, headEnd, tagEnd)) {
                depth++;
            }
        }
        cursor = tagEnd;
    }
    return limit;
}
/** 剥离 `strip-code` 保留标签上的纯视觉/事件/超大 `data:` 属性，保留语义结构属性。 */
function stripVisualAttributes(rawTag, nameEndOffset) {
    const selfClosing = rawTag.endsWith('/>');
    const innerEnd = rawTag.length - (selfClosing ? 2 : 1);
    const attrSlice = rawTag.slice(nameEndOffset, innerEnd);
    if (!attrSlice.trim())
        return rawTag;
    let i = 0;
    const len = attrSlice.length;
    const kept = [];
    let removedAny = false;
    while (i < len) {
        while (i < len && (isHtmlSpace(attrSlice[i]) || attrSlice[i] === '/'))
            i++;
        if (i >= len)
            break;
        const attrStart = i;
        while (i < len && !isHtmlSpace(attrSlice[i]) && attrSlice[i] !== '=' && attrSlice[i] !== '/')
            i++;
        const name = attrSlice.slice(attrStart, i).toLowerCase();
        while (i < len && isHtmlSpace(attrSlice[i]))
            i++;
        let value = '';
        let hasValue = false;
        if (i < len && attrSlice[i] === '=') {
            hasValue = true;
            i++;
            while (i < len && isHtmlSpace(attrSlice[i]))
                i++;
            if (i < len) {
                const q = attrSlice[i];
                if (q === '"' || q === "'") {
                    i++;
                    const valStart = i;
                    const close = attrSlice.indexOf(q, i);
                    if (close >= 0) {
                        value = attrSlice.slice(valStart, close);
                        i = close + 1;
                    }
                    else {
                        value = attrSlice.slice(valStart);
                        i = len;
                    }
                }
                else {
                    const valStart = i;
                    while (i < len && !isHtmlSpace(attrSlice[i]))
                        i++;
                    value = attrSlice.slice(valStart, i);
                }
            }
        }
        const rawAttr = attrSlice.slice(attrStart, i).trim();
        const isDropAttr = name === 'style'
            || /^on[a-z]{2,}$/.test(name)
            || (hasValue && /^\s*data:/i.test(value) && value.length > 96);
        if (isDropAttr) {
            removedAny = true;
            continue;
        }
        if (rawAttr)
            kept.push(rawAttr);
    }
    if (!removedAny)
        return rawTag;
    const head = rawTag.slice(0, nameEndOffset);
    const suffix = selfClosing ? ' />' : '>';
    return kept.length > 0 ? `${head} ${kept.join(' ')}${suffix}` : `${head}${suffix}`;
}
/** 匹配超长内联 Markdown `![alt](data:...)` 图片（>96 字符 URI），线性扫描且不跨换行。 */
function matchLongMarkdownDataImage(text, start, limit) {
    if (text[start] !== '!' || text[start + 1] !== '[')
        return null;
    const altLimit = Math.min(limit, start + 512);
    let altEnd = -1;
    for (let i = start + 2; i < altLimit; i++) {
        const ch = text[i];
        if (ch === '\n' || ch === '\r')
            return null;
        if (ch === '\\') {
            i++;
            continue;
        }
        if (ch === ']') {
            altEnd = i;
            break;
        }
    }
    if (altEnd < 0 || text[altEnd + 1] !== '(')
        return null;
    let uriStart = altEnd + 2;
    while (uriStart < limit && (text[uriStart] === ' ' || text[uriStart] === '\t'))
        uriStart++;
    if (!/^data:/i.test(text.slice(uriStart, Math.min(limit, uriStart + 5))))
        return null;
    let i = uriStart;
    while (i < limit) {
        const ch = text[i];
        if (ch === ')') {
            const uriLen = i - uriStart;
            return uriLen > 96 ? { end: i + 1 } : null;
        }
        if (ch === '\n' || ch === '\r' || ch === ' ' || ch === '\t') {
            // 允许可选 Markdown title（如 `data:... "title"`）
            const uriLen = i - uriStart;
            if (uriLen <= 96)
                return null;
            const close = text.indexOf(')', i);
            if (close < 0 || close >= limit)
                return null;
            const between = text.slice(i, close);
            if (between.includes('\n') || between.includes('\r'))
                return null;
            return { end: close + 1 };
        }
        i++;
    }
    return null;
}
/** 判定单个标签是否属于应被 `plain-text` 剥离的真实 HTML 标签（绝不误伤 `<微笑>` / `<OOC>` / 自动链接）。 */
function isStrippableHtmlTag(rawTag, tagName) {
    if (URI_AUTOLINK_RE.test(rawTag) || EMAIL_AUTOLINK_RE.test(rawTag))
        return false;
    if (isKnownHtmlElementName(tagName))
        return true;
    if (CUSTOM_ELEMENT_NAME_RE.test(tagName))
        return true;
    if (isDisplayMetaTagName(tagName))
        return true;
    return false;
}
/** 对一段 HTML/混合正文执行单趟 O(n) 净化。 */
function sanitizeHtmlSlice(text, start, end, mode, state, protectMarkdownCode) {
    const scanner = protectMarkdownCode ? markdownCodeScanner(text) : null;
    const findTagEnd = createHtmlTagEndScanner(text, end, false, start);
    const unclosedOpaque = new Map();
    // 记录每段输出是否允许在确认存在真实 HTML 剥离后做单趟实体解码：
    // 既能解码出现在首个 HTML 标签之前的实体（如 `&ldquo;欢迎&rdquo;<br>`），又绝不误伤普通纯文本或代码区。
    const chunks = [];
    let cursor = start;
    let textRunStart = start;
    let preDepth = 0;
    let rowHasCell = false;
    let justClosedTightItem = false;
    // 单调未闭合哨兵：任一多字符结束符在剩余文本中已不存在时不再重复线性扫描，保证最坏情况严格 O(n)。
    let unclosedStComment = false;
    let unclosedEjs = false;
    let unclosedCdata = false;
    let unclosedCloseParen = false;
    let unclosedDecl = false;
    const pushRaw = (piece, decode = false) => {
        if (!piece)
            return;
        chunks.push({ text: piece, decode });
    };
    const flushPlain = (upTo) => {
        if (upTo <= textRunStart)
            return;
        const piece = text.slice(textRunStart, upTo);
        if (piece.trim().length > 0)
            justClosedTightItem = false;
        pushRaw(piece, mode === 'plain-text' && preDepth === 0);
        textRunStart = upTo;
    };
    const pushBreak = (seq) => {
        const tail = chunks.at(-1)?.text ?? '';
        if (seq === '\n' && tail.endsWith('\n\n'))
            return;
        pushRaw(seq, false);
    };
    const pushTightItemBreak = (prefix = '') => {
        if (justClosedTightItem) {
            while (chunks.length > 0 && /^[ \t\n\r]*$/.test(chunks[chunks.length - 1].text)) {
                chunks.pop();
            }
            justClosedTightItem = false;
            if (chunks.length > 0)
                pushRaw(`\n${prefix}`, false);
            else if (prefix)
                pushRaw(prefix, false);
            return;
        }
        pushBreak('\n');
        if (prefix)
            pushRaw(prefix, false);
    };
    while (cursor < end) {
        const ch = text[cursor];
        if (protectMarkdownCode && scanner && (ch === '`' || ch === '~')) {
            const fence = scanner.fence(cursor);
            if (fence && fence.end <= end) {
                const info = fence.info.trim().split(/\s+/)[0].toLowerCase();
                const inner = text.slice(fence.contentStart, fence.contentEnd);
                const trimmed = inner.trim();
                const isHtmlCardFence = fence.closed && fence.standalone && Boolean(trimmed) && (['html', 'htm', 'xhtml', 'xml'].includes(info)
                    || ((info === '' || info === 'text') && isUntypedHtmlFenceContent(trimmed)));
                if (isHtmlCardFence) {
                    flushPlain(cursor);
                    state.stripped = true;
                    const innerCleaned = sanitizeHtmlSlice(text, fence.contentStart, fence.contentEnd, mode, state, false);
                    if (innerCleaned.trim()) {
                        pushBreak('\n');
                        pushRaw(innerCleaned.trim(), false);
                        pushBreak('\n');
                    }
                    cursor = fence.end;
                    textRunStart = cursor;
                    continue;
                }
                // 普通代码围栏（如 json/python/ts）：原样保留，绝不破坏代码内容
                flushPlain(cursor);
                pushRaw(text.slice(cursor, fence.end), false);
                cursor = fence.end;
                textRunStart = cursor;
                continue;
            }
            if (ch === '`') {
                const inlineEnd = scanner.inlineEnd(cursor);
                if (inlineEnd !== null && inlineEnd <= end) {
                    // 行内代码原样保留
                    flushPlain(cursor);
                    pushRaw(text.slice(cursor, inlineEnd), false);
                    cursor = inlineEnd;
                    textRunStart = cursor;
                    continue;
                }
            }
            cursor++;
            continue;
        }
        // SillyTavern 注释宏 `{{// ... }}`：与 HTML 注释同类，剥离以免装饰说明进入入模历史
        if (!unclosedStComment && ch === '{' && text.startsWith('{{//', cursor)) {
            const closeAt = text.indexOf('}}', cursor + 4);
            if (closeAt >= 0 && closeAt + 2 <= end) {
                flushPlain(cursor);
                state.stripped = true;
                cursor = closeAt + 2;
                textRunStart = cursor;
                continue;
            }
            if (closeAt < 0)
                unclosedStComment = true;
        }
        // Markdown 内联超长 Base64 图片 `![alt](data:...)`：剥离巨型 URI，避免非 HTML 卡片同样发生首轮 Token 爆炸
        if (!unclosedCloseParen && ch === '!' && text[cursor + 1] === '[') {
            const mdImg = matchLongMarkdownDataImage(text, cursor, end);
            if (mdImg) {
                flushPlain(cursor);
                state.stripped = true;
                cursor = mdImg.end;
                textRunStart = cursor;
                continue;
            }
            if (text.indexOf(')', cursor + 2) < 0)
                unclosedCloseParen = true;
        }
        if (ch !== '<') {
            cursor++;
            continue;
        }
        // EJS 非输出脚本块（`<% ... %>` / `<%_ ... _%>` / `<%# ... %>`）：仅剥离纯逻辑/注释代码，保留 `<%=` / `<%-` / `<%%`
        if (!unclosedEjs && text.startsWith('<%', cursor)) {
            const marker = text[cursor + 2];
            if (marker !== '=' && marker !== '-' && marker !== '%') {
                const ejsEnd = text.indexOf('%>', cursor + 2);
                if (ejsEnd >= 0 && ejsEnd + 2 <= end) {
                    flushPlain(cursor);
                    state.stripped = true;
                    cursor = ejsEnd + 2;
                    textRunStart = cursor;
                    continue;
                }
                if (ejsEnd < 0)
                    unclosedEjs = true;
            }
        }
        // HTML 注释 `<!-- ... -->`
        if (text.startsWith('<!--', cursor)) {
            const commentEnd = findHtmlCommentEnd(text, cursor, end);
            flushPlain(cursor);
            state.stripped = true;
            cursor = commentEnd > 0 ? commentEnd : end;
            textRunStart = cursor;
            continue;
        }
        // XML/HTML `<![CDATA[...]]>`：解包保留纯文本或丢弃壳
        if (!unclosedCdata && text.startsWith('<![CDATA[', cursor)) {
            const cdataEnd = text.indexOf(']]>', cursor + 9);
            if (cdataEnd >= 0 && cdataEnd + 3 <= end) {
                flushPlain(cursor);
                state.stripped = true;
                if (mode === 'plain-text') {
                    pushRaw(text.slice(cursor + 9, cdataEnd), false);
                }
                cursor = cdataEnd + 3;
                textRunStart = cursor;
                continue;
            }
            if (cdataEnd < 0)
                unclosedCdata = true;
        }
        // `<!DOCTYPE ...>` / `<?xml ...?>`
        if (!unclosedDecl && text.startsWith('<!', cursor) && /^<!doctype\b/i.test(text.slice(cursor, Math.min(end, cursor + 16)))) {
            const declEnd = findDeclarationEnd(text, cursor, end);
            if (declEnd > 0) {
                flushPlain(cursor);
                state.stripped = true;
                cursor = declEnd;
                textRunStart = cursor;
                continue;
            }
            unclosedDecl = true;
        }
        if (!unclosedDecl && text.startsWith('<?', cursor) && /^<\?xml\b/i.test(text.slice(cursor, Math.min(end, cursor + 8)))) {
            const declEnd = findDeclarationEnd(text, cursor, end);
            if (declEnd > 0) {
                flushPlain(cursor);
                state.stripped = true;
                cursor = declEnd;
                textRunStart = cursor;
                continue;
            }
            unclosedDecl = true;
        }
        // 检查潜在 HTML 标签
        TAG_HEAD_Y_RE.lastIndex = cursor;
        const head = TAG_HEAD_Y_RE.exec(text);
        if (!head) {
            cursor++;
            continue;
        }
        const closing = head[1] === '/';
        const name = head[2].toLowerCase();
        const headEnd = TAG_HEAD_Y_RE.lastIndex;
        if (headEnd < end && !isHtmlSpace(text[headEnd]) && text[headEnd] !== '/' && text[headEnd] !== '>') {
            cursor++;
            continue;
        }
        const tagEnd = findTagEnd(headEnd);
        if (tagEnd < 0) {
            cursor++;
            continue;
        }
        const rawTag = text.slice(cursor, tagEnd);
        const selfClosing = !closing && isHtml5SelfClosingTag(text, headEnd, tagEnd);
        // 1. 不可见 raw-text 块（style / script / noscript / xmp）
        if (DROP_RAW_OPAQUE_TAGS.has(name)) {
            flushPlain(cursor);
            state.stripped = true;
            if (closing || selfClosing) {
                cursor = tagEnd;
            }
            else {
                const opaqueEnd = findHtmlOpaqueEnd(text, tagEnd, name, unclosedOpaque);
                cursor = opaqueEnd !== null && opaqueEnd <= end ? opaqueEnd : end;
            }
            textRunStart = cursor;
            continue;
        }
        // 2. 嵌套视觉/媒体/文档头块（svg / head / template / iframe / canvas / audio / video / object）
        if (DROP_NESTED_BLOCK_TAGS.has(name)) {
            flushPlain(cursor);
            state.stripped = true;
            if (closing || selfClosing) {
                cursor = tagEnd;
            }
            else {
                cursor = findNestedBlockEnd(text, tagEnd, end, name, unclosedOpaque, findTagEnd, (title) => {
                    if (!state.firstTitle)
                        state.firstTitle = title;
                });
            }
            textRunStart = cursor;
            continue;
        }
        // 3. 酒馆机读元数据块（<initvar> / <UpdateVariable> / <JsonPatch> / <StatusPlaceHolderImpl/>）
        if (DROP_META_BLOCK_TAGS.has(name)) {
            flushPlain(cursor);
            state.stripped = true;
            if (closing || selfClosing || name === 'statusplaceholderimpl') {
                cursor = tagEnd;
            }
            else {
                const opaqueEnd = findHtmlOpaqueEnd(text, tagEnd, name, unclosedOpaque);
                cursor = opaqueEnd !== null && opaqueEnd <= end ? opaqueEnd : tagEnd;
            }
            textRunStart = cursor;
            continue;
        }
        // 4. 空不可见/头部标签（meta / link / base / embed / param / source / track）
        if (DROP_VOID_TAGS.has(name)) {
            flushPlain(cursor);
            state.stripped = true;
            cursor = tagEnd;
            textRunStart = cursor;
            continue;
        }
        // 5. `strip-code` 模式：保留语义 HTML 标签，但剥离内联 style/on*/超大 data: 属性
        if (mode === 'strip-code') {
            if (!closing && isStrippableHtmlTag(rawTag, name)) {
                const cleanedTag = stripVisualAttributes(rawTag, headEnd - cursor);
                if (cleanedTag !== rawTag) {
                    flushPlain(cursor);
                    state.stripped = true;
                    pushRaw(cleanedTag, false);
                    cursor = tagEnd;
                    textRunStart = cursor;
                    continue;
                }
            }
            cursor = tagEnd;
            continue;
        }
        // 6. `plain-text` 模式：按 HTML5 词法剥离标准 HTML/SVG/MathML 及自定义短横线元素
        if (!isStrippableHtmlTag(rawTag, name)) {
            // 非标准标签（例如 <OOC>、<世界观>、数学不等式等）：保持原样
            cursor = tagEnd;
            continue;
        }
        flushPlain(cursor);
        state.stripped = true;
        if (name === 'pre') {
            justClosedTightItem = false;
            if (closing) {
                if (preDepth > 0)
                    preDepth--;
                pushBreak('\n');
            }
            else if (!selfClosing) {
                pushBreak('\n');
                preDepth++;
            }
        }
        else if (name === 'br') {
            justClosedTightItem = false;
            pushRaw('\n', false);
        }
        else if (name === 'hr') {
            justClosedTightItem = false;
            pushBreak('\n---\n');
        }
        else if (name === 'li') {
            if (!closing) {
                pushTightItemBreak('- ');
            }
            else {
                justClosedTightItem = true;
                pushBreak('\n');
            }
        }
        else if (name === 'tr') {
            rowHasCell = false;
            if (!closing) {
                pushTightItemBreak();
            }
            else {
                justClosedTightItem = true;
                pushBreak('\n');
            }
        }
        else if (name === 'td' || name === 'th') {
            justClosedTightItem = false;
            if (!closing) {
                if (rowHasCell)
                    pushRaw(' | ', false);
                rowHasCell = true;
            }
        }
        else if (name === 'title' && !closing && !selfClosing) {
            justClosedTightItem = false;
            const titleEnd = findHtmlOpaqueEnd(text, tagEnd, 'title', unclosedOpaque);
            if (titleEnd !== null && titleEnd <= end) {
                const closeAt = text.lastIndexOf('</', titleEnd);
                const rawTitle = closeAt >= tagEnd ? text.slice(tagEnd, closeAt) : '';
                const cleaned = decodeHtmlEntities(rawTitle).replace(/\s+/g, ' ').trim();
                if (cleaned && !state.firstTitle)
                    state.firstTitle = cleaned;
                cursor = titleEnd;
                textRunStart = cursor;
                continue;
            }
        }
        else if (BLOCK_BREAK_TAGS.has(name)) {
            justClosedTightItem = false;
            pushBreak('\n');
        }
        else if (name === 'button' || name === 'label') {
            justClosedTightItem = false;
            if (closing)
                pushRaw(' ', false);
        }
        else {
            justClosedTightItem = false;
        }
        cursor = tagEnd;
        textRunStart = cursor;
    }
    flushPlain(end);
    const shouldDecode = mode === 'plain-text' && state.stripped;
    return chunks.map((chunk) => (shouldDecode && chunk.decode ? decodeHtmlEntities(chunk.text) : chunk.text)).join('');
}
/** 清理剥离标签后产生的多余缩进与连续空行，保持段落层次干净可读。 */
function normalizeSanitizedText(text, mode) {
    const unified = text.replace(/\r\n?/g, '\n');
    if (mode === 'strip-code') {
        return unified
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }
    const lines = unified.split('\n');
    const normalized = [];
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    for (const line of lines) {
        const trimmed = line.trim();
        const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
        if (fenceMatch) {
            const marker = fenceMatch[1];
            if (!inFence) {
                inFence = true;
                fenceChar = marker[0];
                fenceLen = marker.length;
            }
            else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed === marker) {
                inFence = false;
            }
            normalized.push(line.replace(/[ \t]+$/g, ''));
            continue;
        }
        if (inFence) {
            normalized.push(line.replace(/[ \t]+$/g, ''));
            continue;
        }
        if (!trimmed) {
            if (normalized.length > 0 && normalized[normalized.length - 1] !== '') {
                normalized.push('');
            }
            continue;
        }
        // 折叠 HTML 缩进留下的行首/行内冗余空格，同时保留 Markdown 列表、引用、表格分隔可读性
        const cleanedLine = trimmed.replace(/[ \t]{2,}/g, ' ');
        normalized.push(cleanedLine);
    }
    while (normalized.length > 0 && normalized[normalized.length - 1] === '')
        normalized.pop();
    return normalized.join('\n');
}
/**
 * 净化开场白用于入模与宿主历史持久化。
 * 绝不执行第三方脚本，全程线性时间复杂度 O(n)。
 */
export function sanitizeGreetingForPrompt(text, mode) {
    const rawChars = text.length;
    const rawTokensEst = estimateTokens(text);
    if (mode === 'off' || !text || (!text.includes('<') && !text.includes('{{//') && !text.includes('!['))) {
        return {
            mode,
            rawText: text,
            promptText: text,
            stripped: false,
            rawChars,
            promptChars: rawChars,
            rawTokensEst,
            promptTokensEst: rawTokensEst,
            placeholderFallback: false,
        };
    }
    const state = { stripped: false, firstTitle: '' };
    const cleaned = sanitizeHtmlSlice(text, 0, text.length, mode, state, true);
    if (!state.stripped) {
        return {
            mode,
            rawText: text,
            promptText: text,
            stripped: false,
            rawChars,
            promptChars: rawChars,
            rawTokensEst,
            promptTokensEst: rawTokensEst,
            placeholderFallback: false,
        };
    }
    let promptText = normalizeSanitizedText(cleaned, mode);
    let placeholderFallback = false;
    if (!promptText) {
        placeholderFallback = true;
        promptText = state.firstTitle
            ? `[交互式开场白界面：${state.firstTitle.slice(0, 120)}]`
            : '[交互式开场白界面]';
    }
    const promptChars = promptText.length;
    const promptTokensEst = estimateTokens(promptText);
    return {
        mode,
        rawText: text,
        promptText,
        stripped: promptText !== text,
        rawChars,
        promptChars,
        rawTokensEst,
        promptTokensEst,
        placeholderFallback,
    };
}
