/** 识别没有文档外壳的卡面片段：闭合容器与相邻样式/脚本共用沙箱，保留原字节并跳过代码示例。 */
import { markdownCodeScanner } from './markdownCode.js';
import { collectLowercaseMultiWordPairs, countPlainDetailsBlocks, cssTargetsPlainDetails, CUSTOM_ELEMENT_NAME_RE, DETAILS_OPEN_RE, findHtmlCommentEnd, findPlainDetailsCloseEnd, isHtml5SelfClosingTag, isKnownHtmlElementName, isMultiWordPseudoTagToken, isRawTextMultiWordPseudoTagToken, MAX_PLAIN_DETAILS_BLOCKS, MAX_PLAIN_DETAILS_CHARS, } from './plainDetailsSyntax.js';
export const HTML_CARD_CONTAINERS = new Set([
    'div', 'section', 'article', 'main', 'aside', 'header', 'footer', 'nav',
    'figure', 'table', 'ul', 'ol', 'form', 'fieldset', 'details',
    'audio', 'video', 'svg', 'canvas', 'dialog',
]);
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'pre', 'code']);
const INERT_CONTENT = new Set(['noscript']);
/**
 * code/pre 只是代码示例的启发式边界，浏览器里仍是普通元素：正文提到未闭合的 `<code>`
 * 时只忽略这个开标签，不能让后续真实卡面全部失去识别。
 */
export const LENIENT_OPAQUE = new Set(['code', 'pre']);
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const HEAD_PRELUDE_ELEMENTS = new Set(['link', 'meta']);
const STYLED_HTML_TAG_NAMES = new Set([
    ...HTML_CARD_CONTAINERS,
    'style', 'script', 'template', 'noscript', 'iframe', 'object', 'embed',
    'p', 'span', 'a', 'img', 'button', 'input', 'select', 'textarea', 'label',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'code', 'font', 'center',
    'b', 'strong', 'i', 'em', 'u', 's', 'del', 'strike', 'mark', 'small', 'sub', 'sup',
    'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'li', 'dl', 'dt', 'dd', 'source', 'track',
]);
const HTML_TAGS = /<!--[\s\S]*?(?:-->|$)|<\/?([A-Za-z][A-Za-z0-9:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
const HTML_DOCUMENT_CANDIDATE = /<(?:!doctype\s+html|html|body)(?=[\s/>]|$)/i;
const CLOSE_TAG_CACHE = new Map();
const WS_Y_RE = /\s*/y;
const SCRIPT_OR_STYLE_OPEN_Y_RE = /<(script|style)(?=[\s/>])/iy;
const DOC_SHELL_OPEN_Y_RE = /<(?:html|body|head)(?=[\s/>])/iy;
const OPT_HTML_CLOSE_Y_RE = /\s*<\/html\s*>/iy;
const ONLY_WS_TO_END_Y_RE = /\s*$/y;
const MULTI_WORD_WS_RE = /[ \t\u3000]+/;
const INDENT_ATX_HEADING_RE = /^#{1,6}(?:[ \t]|$)/;
const INDENT_THEMATIC_BREAK_RE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const INDENT_SETEXT_RE = /^(?:=+|-+)[ \t]*$/;
const INDENT_LIST_INTERRUPT_RE = /^(?:[-+*]|1[.)])[ \t]+\S/;
const INDENT_LIST_MARKER_RE = /^([-+*]|\d{1,9}[.)])(?:([ \t]+)|$)/;
const INDENT_FENCE_HEAD_RE = /^(?:`{3,}|~{3,})/;
// 活跃卡片后紧跟的非容器 HTML 元素中，与 Ruling B 白名单重叠且无 `=` 属性的多词标签（如 `<time status>`）
// 若尾部并非标准 HTML 布尔属性或 `data-*`/`aria-*`，则按自定义伪标签断开活跃卡片，防止吞入后续代码块。
const ACTIVE_CARD_BOOLEAN_ATTRS = new Set([
    'allowfullscreen', 'async', 'autofocus', 'autoplay', 'checked', 'controls',
    'default', 'defer', 'disabled', 'formnovalidate', 'hidden', 'inert', 'ismap',
    'itemscope', 'loop', 'multiple', 'muted', 'nomodule', 'novalidate', 'open',
    'playsinline', 'readonly', 'required', 'reversed', 'scoped', 'seamless',
    'selected', 'shadowrootclonable', 'shadowrootdelegatesfocus', 'shadowrootserializable',
    'truespeed', 'typemustmatch', 'popover', 'contenteditable',
]);
const ACTIVE_MULTI_WORD_NON_CONTAINER_ALLOWLIST = new Set([
    'time', 'body', 'data', 'output', 'menu', 'search',
    'text', 'line', 'view', 'map', 'mark', 'caption', 'legend', 'label',
    'area', 'progress', 'center', 'html', 'base', 'code', 'var', 'sub',
    'small', 'big', 'track', 'source', 'slot', 'meter', 'filter', 'path',
    'mask', 'stop', 'use', 'select', 'meta', 'link', 'object', 'span', 'p',
]);
const isHtmlSpace = (ch) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
function isPlainDetailsOpenTag(rawOpen) {
    DETAILS_OPEN_RE.lastIndex = 0;
    return DETAILS_OPEN_RE.exec(rawOpen) !== null && DETAILS_OPEN_RE.lastIndex === rawOpen.length;
}
/** 合法 HTML 闭标签 `</tag\s*>` 除标签名外仅允许空白，拦截 `</time status>` 等多词伪闭标签。 */
function isSimpleCloseTag(raw, tagLen) {
    for (let i = 2 + tagLen; i < raw.length - 1; i++) {
        if (!isHtmlSpace(raw[i]))
            return false;
    }
    return true;
}
/** 提取无 `=`、首词全小写的多词标签归一化键，供按需核对 `collectLowercaseMultiWordPairs`。 */
function lowercaseMultiWordLabel(raw) {
    if (raw.includes('=') || raw.includes('\n') || raw.includes('\r'))
        return null;
    const closing = raw[1] === '/';
    const inner = raw.slice(closing ? 2 : 1, -1).trim();
    if (!inner || inner.endsWith('/') || (!inner.includes(' ') && !inner.includes('\t') && !inner.includes('\u3000')))
        return null;
    const words = inner.split(MULTI_WORD_WS_RE);
    if (words.length < 2)
        return null;
    const first = words[0];
    if (first !== first.toLowerCase())
        return null;
    return words.join(' ').toLowerCase();
}
function isNonEqMultiWordAllowlistedPseudo(raw, tag) {
    if (!ACTIVE_MULTI_WORD_NON_CONTAINER_ALLOWLIST.has(tag))
        return false;
    if (raw.includes('=') || raw.includes('\n') || raw.includes('\r'))
        return false;
    const tail = raw.slice(1 + tag.length, raw.length - (isTagSelfClosing(raw) ? 2 : 1)).trim();
    if (!tail)
        return false;
    const words = tail.split(MULTI_WORD_WS_RE);
    if (words.every(w => ACTIVE_CARD_BOOLEAN_ATTRS.has(w.toLowerCase())))
        return false;
    if (words.some(w => /^(?:data|aria)-/i.test(w)))
        return false;
    return true;
}
/** 按 HTML5 属性状态判定标签是否真正自闭合，防止 `data-url=https://a.test/>` 被误判。 */
function isTagSelfClosing(raw) {
    if (!raw.endsWith('/>') || raw.startsWith('</'))
        return false;
    const slash = raw.length - 2;
    let headEnd = 1;
    while (headEnd < slash && !isHtmlSpace(raw[headEnd]) && raw[headEnd] !== '/')
        headEnd++;
    return isHtml5SelfClosingTag(raw, headEnd, raw.length);
}
/** 跳过空白与严格闭合的 HTML5 注释（`findHtmlCommentEnd` 拒绝 `<!-->` / `<!--->` / `--!>` 与未闭合注释）。 */
export function skipWsAndComments(text, start) {
    let cursor = start;
    while (cursor < text.length) {
        WS_Y_RE.lastIndex = cursor;
        WS_Y_RE.exec(text);
        cursor = WS_Y_RE.lastIndex;
        if (text.startsWith('<!--', cursor)) {
            const end = findHtmlCommentEnd(text, cursor);
            if (end < 0)
                break;
            cursor = end;
            continue;
        }
        break;
    }
    return cursor;
}
function hasNonWhitespaceBetween(text, from, to) {
    if (from >= to)
        return false;
    WS_Y_RE.lastIndex = from;
    WS_Y_RE.exec(text);
    return WS_Y_RE.lastIndex < to;
}
function scanLineQuoteAndIndent(text, start, end) {
    let index = start;
    let col = 0;
    let quoteDepth = 0;
    let pendingSpaces = 0;
    while (index < end) {
        let probe = index;
        let probeCol = col;
        let spaces = pendingSpaces;
        while (probe < end && spaces < 4) {
            const ch = text[probe];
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
            else
                break;
        }
        if (spaces >= 4 || probe >= end || text[probe] !== '>')
            break;
        quoteDepth++;
        probe++;
        probeCol++;
        pendingSpaces = 0;
        if (probe < end) {
            if (text[probe] === ' ') {
                probe++;
                probeCol++;
            }
            else if (text[probe] === '\t') {
                const width = 4 - (probeCol % 4);
                probe++;
                probeCol += width;
                pendingSpaces = width - 1;
            }
        }
        index = probe;
        col = probeCol;
    }
    let indentCols = pendingSpaces;
    let contentStart = index;
    let contentCol = col;
    while (contentStart < end) {
        const ch = text[contentStart];
        if (ch === ' ') {
            indentCols++;
            contentCol++;
            contentStart++;
        }
        else if (ch === '\t') {
            const width = 4 - (contentCol % 4);
            indentCols += width;
            contentCol += width;
            contentStart++;
        }
        else
            break;
    }
    return { quoteDepth, indentCols, contentStart, contentCol };
}
/**
 * 单调前移的行首缩进检测器（兼容 CommonMark 引用块、4 列制表位、嵌套列表缩进栈与围栏跳过），
 * 确保列表 4 空格续行（如 `- 列表项\n\n    <details>...</details>`）不被误判为缩进代码块，同时保持全程 O(n)。
 */
export function createLineIndentChecker(text, scanner) {
    const listIndents = [];
    let activeListQuoteDepth = -1;
    let prevQuoteDepth = 0;
    let prevWasBlank = true;
    let prevWasAtx = false;
    let prevWasSetext = false;
    let inParagraph = false;
    let lineIndex = 0;
    let curStart = 0;
    let curEnd = -1;
    let curNext = 0;
    let curIndented = false;
    let fenceSkipUntil = 0;
    const advanceLine = () => {
        const s = curNext;
        const nl = text.indexOf('\n', s);
        const rawEnd = nl >= 0 ? nl : text.length;
        const e = rawEnd > s && text[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd;
        const next = nl >= 0 ? nl + 1 : text.length;
        curStart = s;
        curEnd = rawEnd;
        curNext = next;
        const idx = lineIndex++;
        if (s < fenceSkipUntil) {
            curIndented = false;
            prevWasBlank = false;
            prevWasAtx = false;
            prevWasSetext = false;
            inParagraph = false;
            return;
        }
        const layout = scanLineQuoteAndIndent(text, s, e);
        const isBlank = layout.contentStart === e;
        const wasInList = listIndents.length > 0 && layout.quoteDepth === activeListQuoteDepth;
        if (!isBlank) {
            if (layout.quoteDepth !== activeListQuoteDepth) {
                listIndents.length = 0;
                activeListQuoteDepth = -1;
            }
            else {
                while (listIndents.length > 0 && layout.indentCols < listIndents[listIndents.length - 1]) {
                    listIndents.pop();
                }
                if (listIndents.length === 0)
                    activeListQuoteDepth = -1;
            }
        }
        const activeListIndent = listIndents.length > 0 ? listIndents[listIndents.length - 1] : 0;
        const relIndent = layout.indentCols - activeListIndent;
        if (isBlank) {
            curIndented = false;
            prevQuoteDepth = layout.quoteDepth;
            prevWasBlank = true;
            prevWasAtx = false;
            prevWasSetext = false;
            inParagraph = false;
            return;
        }
        if (relIndent >= 4) {
            curIndented = true;
            prevQuoteDepth = layout.quoteDepth;
            prevWasBlank = false;
            prevWasAtx = false;
            prevWasSetext = false;
            inParagraph = false;
            return;
        }
        curIndented = false;
        const first = text[layout.contentStart];
        const maybeStructural = first === '#' || first === '-' || first === '*' || first === '_'
            || first === '=' || first === '+' || (first >= '0' && first <= '9');
        const rest = maybeStructural ? text.slice(layout.contentStart, e) : '';
        let isAtx = false;
        let isThematic = false;
        let isSetext = false;
        if (maybeStructural) {
            if (first === '#' && INDENT_ATX_HEADING_RE.test(rest)) {
                isAtx = true;
            }
            else if ((first === '-' || first === '*' || first === '_') && INDENT_THEMATIC_BREAK_RE.test(rest)) {
                isThematic = true;
            }
            else if (idx > 0 && !prevWasBlank && !prevWasAtx && !prevWasSetext && inParagraph
                && layout.quoteDepth === prevQuoteDepth
                && (first === '=' || first === '-') && INDENT_SETEXT_RE.test(rest)) {
                isSetext = true;
            }
        }
        let pos = layout.contentStart;
        let curCol = layout.contentCol;
        let curIndent = layout.indentCols;
        let matchedList = false;
        let canOpenFence = true;
        if (maybeStructural && !isAtx && !isThematic && !isSetext) {
            const canStartList = !inParagraph || wasInList || INDENT_LIST_INTERRUPT_RE.test(rest);
            if (canStartList) {
                while (pos < e) {
                    const slice = pos === layout.contentStart ? rest : text.slice(pos, e);
                    const listMatch = INDENT_LIST_MARKER_RE.exec(slice);
                    if (!listMatch)
                        break;
                    const markerStr = listMatch[1];
                    const wsStr = listMatch[2] ?? '';
                    const emptyAfterMarker = pos + listMatch[0].length === e;
                    let wsCol = curCol + markerStr.length;
                    let afterSpaces = 0;
                    if (emptyAfterMarker) {
                        afterSpaces = 1;
                        wsCol += 1;
                    }
                    else {
                        for (let k = 0; k < wsStr.length; k++) {
                            if (wsStr[k] === '\t') {
                                const w = 4 - (wsCol % 4);
                                afterSpaces += w;
                                wsCol += w;
                            }
                            else {
                                afterSpaces++;
                                wsCol++;
                            }
                        }
                    }
                    const newListIndent = curIndent + markerStr.length + (afterSpaces <= 4 ? afterSpaces : 1);
                    listIndents.push(newListIndent);
                    activeListQuoteDepth = layout.quoteDepth;
                    matchedList = true;
                    if (afterSpaces > 4) {
                        canOpenFence = false;
                        break;
                    }
                    pos += listMatch[0].length;
                    curCol = wsCol;
                    curIndent = newListIndent;
                }
            }
        }
        let openedFence = false;
        if (canOpenFence && scanner && pos < e) {
            const ch = text[pos];
            if ((ch === '`' || ch === '~') && INDENT_FENCE_HEAD_RE.test(text.slice(pos, Math.min(pos + 3, e)))) {
                const fence = scanner.fence(pos);
                if (fence) {
                    fenceSkipUntil = fence.end;
                    openedFence = true;
                }
            }
        }
        prevQuoteDepth = layout.quoteDepth;
        prevWasBlank = false;
        prevWasAtx = isAtx;
        prevWasSetext = isSetext;
        inParagraph = !isAtx && !isThematic && !isSetext && !openedFence && (!matchedList || pos < e);
    };
    return (at) => {
        while (curEnd < at && curNext < text.length) {
            advanceLine();
        }
        if (curEnd < 0)
            advanceLine();
        return at >= curStart && curIndented;
    };
}
const PLAIN_CENTER_LINK_ATTRS = new Set(['href', 'title', 'target', 'rel', 'dir', 'lang']);
/** 判定 `<center>` 内的 `<a>` 是否为无样式/事件的纯 http(s) 链接（留给宿主 Markdown 归一化后可正常点击）。 */
function isPlainSafeLinkAttrs(attrSlice) {
    let i = 0;
    const len = attrSlice.length;
    let href = null;
    while (i < len) {
        while (i < len && (isHtmlSpace(attrSlice[i]) || attrSlice[i] === '/'))
            i++;
        if (i >= len)
            break;
        const nameStart = i;
        while (i < len && !isHtmlSpace(attrSlice[i]) && attrSlice[i] !== '=' && attrSlice[i] !== '/')
            i++;
        const name = attrSlice.slice(nameStart, i).toLowerCase();
        if (!name || !PLAIN_CENTER_LINK_ATTRS.has(name))
            return false;
        while (i < len && isHtmlSpace(attrSlice[i]))
            i++;
        let value = '';
        if (i < len && attrSlice[i] === '=') {
            i++;
            while (i < len && isHtmlSpace(attrSlice[i]))
                i++;
            if (i >= len)
                return false;
            const q = attrSlice[i];
            if (q === '"' || q === "'") {
                i++;
                const valStart = i;
                const close = attrSlice.indexOf(q, i);
                if (close < 0)
                    return false;
                value = attrSlice.slice(valStart, close);
                i = close + 1;
            }
            else {
                const valStart = i;
                while (i < len && !isHtmlSpace(attrSlice[i]))
                    i++;
                value = attrSlice.slice(valStart, i);
            }
        }
        if (name === 'href')
            href = value.trim();
    }
    return href !== null && /^https?:\/\/[^\s/<>]+/i.test(href) && !/[\r\n\t\u0000-\u001f\u007f<>]/.test(href);
}
const STYLE_FOLLOW_TAGS_RE = new RegExp(HTML_TAGS.source, HTML_TAGS.flags);
/**
 * 判定紧跟纯 `<details>` 之后的 `<style>` 是否与该折叠块无关：
 * 全部连续 `<style>` 均闭合且不含面向 `details`/`summary`/`body`/`html`/`:root`/通配符 `*`/`@import` 的选择器，
 * 且后续不紧跟 `<script>`、`<link>` 或通向它们的 `<meta>`；
 * 其后既可以是独立非 `<details>` 卡面，也可以是文末、普通正文或另一段折叠块（由下游合并/收起）。
 */
function isNonDetailsFollowingStyle(text, styleStart, unclosedOpaque) {
    let cursor = styleStart;
    let sawStyle = false;
    for (let steps = 0; steps < 8 && cursor < text.length; steps++) {
        cursor = skipWsAndComments(text, cursor);
        if (cursor >= text.length)
            return sawStyle;
        STYLE_FOLLOW_TAGS_RE.lastIndex = cursor;
        const m = STYLE_FOLLOW_TAGS_RE.exec(text);
        if (!m || m.index !== cursor)
            return sawStyle;
        const raw = m[0];
        if (raw.startsWith('<!--'))
            return false;
        const tag = m[1]?.toLowerCase();
        const closing = raw.startsWith('</');
        if (!tag || closing || isMultiWordPseudoTagToken(raw) || isRawTextMultiWordPseudoTagToken(raw))
            return sawStyle;
        if (tag === 'style') {
            const contentStart = STYLE_FOLLOW_TAGS_RE.lastIndex;
            const styleEnd = findHtmlOpaqueEnd(text, contentStart, 'style', unclosedOpaque);
            if (styleEnd === null)
                return false;
            const cssEnd = text.lastIndexOf('</', styleEnd);
            const css = text.slice(contentStart, cssEnd >= contentStart ? cssEnd : styleEnd);
            if (cssTargetsPlainDetails(css, false))
                return false;
            sawStyle = true;
            cursor = styleEnd;
            continue;
        }
        if (tag === 'script' || tag === 'link')
            return false;
        if (tag === 'meta') {
            cursor = STYLE_FOLLOW_TAGS_RE.lastIndex;
            continue;
        }
        return sawStyle;
    }
    return cursor >= text.length && sawStyle;
}
/**
 * 判定 `<center>` 是否包裹 HTML 卡面：
 * 带属性的 `<center style=...>` 或内含真实 HTML 容器/样式元素时返回 `'card'` 交给沙箱 iframe；
 * 无属性且仅包纯 Markdown（如 `<center>### 标题</center>`）返回 `'plain'`，
 * 无属性且仅包纯 Markdown + 已验证纯 `<details>`（含 #28/#31）返回 `'plain-details'`，均留给宿主/原生折叠处理。
 * 缓存未闭合 `<center>` 栈与已确认不含卡面内容的闭合 `<center>` 子树，保证嵌套/重复 `<center>` 输入维持 O(n)。
 */
function classifyHtmlCenter(text, openStart, openEnd, rawOpen, nonCardCenterStarts, unclosedOpaque, code) {
    const cached = nonCardCenterStarts.get(openStart);
    if (cached)
        return cached;
    const selfClosing = isTagSelfClosing(rawOpen);
    if (selfClosing)
        return 'plain';
    const innerAttrs = rawOpen.slice('<center'.length, rawOpen.length - 1).trim();
    const tokens = new RegExp(HTML_TAGS.source, HTML_TAGS.flags);
    tokens.lastIndex = openEnd;
    const openStack = [{ start: openStart, sawPlainDetails: false }];
    const closedCenters = [];
    let hasHtmlCardContent = innerAttrs.length > 0;
    const commitOpenUnclosed = () => {
        let saw = false;
        for (let i = openStack.length - 1; i >= 0; i--) {
            const frame = openStack[i];
            if (frame.sawPlainDetails)
                saw = true;
            nonCardCenterStarts.set(frame.start, saw ? 'plain-details' : 'plain');
        }
        return saw ? 'plain-details' : 'plain';
    };
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        const raw = token[0];
        if (raw.startsWith('<!--'))
            continue;
        if (isMultiWordPseudoTagToken(raw))
            continue;
        const nested = token[1]?.toLowerCase();
        const closing = raw.startsWith('</');
        if (!nested)
            continue;
        if (!closing && (RAW_TEXT.has(nested) || INERT_CONTENT.has(nested) || nested === 'template')) {
            const end = findHtmlOpaqueEnd(text, tokens.lastIndex, nested, unclosedOpaque);
            if (end === null) {
                if (LENIENT_OPAQUE.has(nested) || isRawTextMultiWordPseudoTagToken(raw))
                    continue;
                commitOpenUnclosed();
                return 'plain';
            }
            if (nested === 'style' || nested === 'script')
                hasHtmlCardContent = true;
            tokens.lastIndex = end;
            continue;
        }
        if (nested === 'center') {
            if (closing) {
                if (!isSimpleCloseTag(raw, nested.length))
                    continue;
                const frame = openStack.pop();
                const frameKind = frame.sawPlainDetails ? 'plain-details' : 'plain';
                closedCenters.push({ start: frame.start, kind: frameKind });
                if (openStack.length === 0) {
                    if (!hasHtmlCardContent) {
                        for (const entry of closedCenters)
                            nonCardCenterStarts.set(entry.start, entry.kind);
                        return frameKind;
                    }
                    return 'card';
                }
                if (frame.sawPlainDetails)
                    openStack[openStack.length - 1].sawPlainDetails = true;
            }
            else if (!isTagSelfClosing(raw)) {
                if (raw.slice('<center'.length, raw.length - 1).trim().length > 0)
                    hasHtmlCardContent = true;
                openStack.push({ start: token.index, sawPlainDetails: false });
            }
            continue;
        }
        if (!closing && !hasHtmlCardContent) {
            if (nested === 'details') {
                const plain = plainDetailsCandidate(text, token.index, raw, false, code, unclosedOpaque);
                if (plain !== null) {
                    openStack[openStack.length - 1].sawPlainDetails = true;
                    tokens.lastIndex = plain.closeEnd;
                    continue;
                }
                hasHtmlCardContent = true;
            }
            else if (HTML_CARD_CONTAINERS.has(nested) || nested === 'iframe' || nested === 'object' || nested === 'embed') {
                hasHtmlCardContent = true;
            }
            else if (STYLED_HTML_TAG_NAMES.has(nested)) {
                const attrSlice = raw.slice(1 + nested.length, raw.length - (isTagSelfClosing(raw) ? 2 : 1)).trim();
                // 带布局/样式属性的子元素（如 `<img width="200">`/`<h2 style=...>`）保留给 iframe 还原排版；
                // 纯 `http(s)` 图片与纯 `http(s)` 链接留给宿主 Markdown 归一化，避免链接困在无 allow-popups 沙箱内无法点击。
                if (nested === 'img') {
                    if (/\b(?:width|height|style|class|align|border|hspace|vspace)\s*=/i.test(attrSlice))
                        hasHtmlCardContent = true;
                }
                else if (nested === 'a') {
                    if (attrSlice.length > 0 && !isPlainSafeLinkAttrs(attrSlice))
                        hasHtmlCardContent = true;
                }
                else if (attrSlice.length > 0) {
                    hasHtmlCardContent = true;
                }
            }
        }
    }
    return commitOpenUnclosed();
}
/** 前瞻单块 `<details>` 边界，并与 `plainDetails` 同口径校验是否可安全走原生折叠；命中返回闭合下标与块计数。 */
function plainDetailsCandidate(text, openStart, rawOpen, hasPrecedingHtml, code, unclosedOpaque) {
    if (!isPlainDetailsOpenTag(rawOpen))
        return null;
    const closeEnd = findPlainDetailsCloseEnd(text, openStart, code);
    if (closeEnd === null)
        return null;
    // 若紧跟（可跨 HTML 注释）<script> 或面向折叠块/前置卡片的 <style>，默认留在同一 HTML 片段里共享样式与脚本；
    // 但前无其它卡面且后置 <style> 与纯折叠块无关（面向后续独立卡片或仅作用于宿主 DOM）时允许拆分。
    const tailStart = skipWsAndComments(text, closeEnd);
    SCRIPT_OR_STYLE_OPEN_Y_RE.lastIndex = tailStart;
    const tailHead = SCRIPT_OR_STYLE_OPEN_Y_RE.exec(text);
    if (tailHead) {
        STYLE_FOLLOW_TAGS_RE.lastIndex = tailStart;
        const fullTag = STYLE_FOLLOW_TAGS_RE.exec(text);
        if (!fullTag || fullTag.index !== tailStart || (!isMultiWordPseudoTagToken(fullTag[0]) && !isRawTextMultiWordPseudoTagToken(fullTag[0]))) {
            const tailTag = tailHead[1].toLowerCase();
            if (tailTag === 'script')
                return null;
            if (hasPrecedingHtml || !isNonDetailsFollowingStyle(text, tailStart, unclosedOpaque))
                return null;
        }
    }
    const blocks = countPlainDetailsBlocks(text.slice(openStart, closeEnd));
    return blocks !== null ? { closeEnd, blocks } : null;
}
function closeTagPattern(normalized) {
    let cached = CLOSE_TAG_CACHE.get(normalized);
    if (!cached) {
        cached = new RegExp('</' + normalized + '\\s*>', 'gi');
        if (CLOSE_TAG_CACHE.size < 64)
            CLOSE_TAG_CACHE.set(normalized, cached);
    }
    return cached;
}
/**
 * 跳过不会在当前脚本环境中成为活动 DOM 的内容区。template 允许合理嵌套；其中的
 * script/style/noscript 字节也不能伪造 template 闭标签。其它既有 RAW_TEXT 仍沿用
 * 浏览器遇到首个同名闭标签即结束的边界。
 */
export function findHtmlOpaqueEnd(text, contentStart, tag, unclosedOpaque) {
    const normalized = tag.toLowerCase();
    if (normalized !== 'template') {
        const failedFrom = unclosedOpaque?.get(normalized);
        if (failedFrom !== undefined && contentStart >= failedFrom)
            return null;
        const close = closeTagPattern(normalized);
        close.lastIndex = contentStart;
        const found = close.exec(text);
        if (!found) {
            if (unclosedOpaque && (failedFrom === undefined || contentStart < failedFrom))
                unclosedOpaque.set(normalized, contentStart);
            return null;
        }
        return close.lastIndex;
    }
    const tokens = new RegExp(HTML_TAGS.source, HTML_TAGS.flags);
    tokens.lastIndex = contentStart;
    let depth = 1;
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        const raw = token[0];
        if (raw.startsWith('<!--'))
            continue;
        const nested = token[1]?.toLowerCase(), closing = raw.startsWith('</');
        if (!nested)
            continue;
        if (!closing && (RAW_TEXT.has(nested) || INERT_CONTENT.has(nested))) {
            const end = findHtmlOpaqueEnd(text, tokens.lastIndex, nested, unclosedOpaque);
            if (end === null) {
                if (LENIENT_OPAQUE.has(nested))
                    continue;
                return null;
            }
            tokens.lastIndex = end;
            continue;
        }
        if (nested !== 'template')
            continue;
        if (closing) {
            if (--depth === 0)
                return tokens.lastIndex;
        }
        else
            depth++;
    }
    return null;
}
/** 完整文档也按标签扫描；注释、代码示例与 script/style 字符串不参与文档边界判断。 */
export function findHtmlDocument(text, code, maxStart = Number.POSITIVE_INFINITY) {
    if (maxStart < 0 || !text.includes('<') || !HTML_DOCUMENT_CANDIDATE.test(text))
        return null;
    const scanner = code ?? markdownCodeScanner(text);
    const isIndented = createLineIndentChecker(text, scanner);
    const unclosedOpaque = new Map();
    let pairedLowerLabels;
    const isPairedLowerPseudo = (raw) => {
        const label = lowercaseMultiWordLabel(raw);
        if (!label)
            return false;
        if (pairedLowerLabels === undefined)
            pairedLowerLabels = collectLowercaseMultiWordPairs([text]);
        return pairedLowerLabels?.has(label) === true;
    };
    const tokens = /<!--[\s\S]*?(?:-->|$)|<!doctype\s+html\b(?:[^"'<>]|"[^"]*"|'[^']*')*>|<\/?([A-Za-z][A-Za-z0-9:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>|`+|~{3,}/gi;
    let start = -1, root = '', sawHtml = false;
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        const raw = token[0], at = token.index;
        if (start < 0 && at > maxStart)
            return null;
        if (raw.startsWith('<!--'))
            continue;
        if (raw.startsWith('`') || raw.startsWith('~')) {
            if (start < 0) {
                const end = scanner.fence(at)?.end ?? scanner.inlineEnd(at);
                if (end !== null)
                    tokens.lastIndex = end;
            }
            continue;
        }
        if (start < 0 && isIndented(at))
            continue;
        if (isMultiWordPseudoTagToken(raw) || (start < 0 && (isRawTextMultiWordPseudoTagToken(raw) || isPairedLowerPseudo(raw))))
            continue;
        const tag = token[1]?.toLowerCase(), closing = raw.startsWith('</');
        if (start < 0 && (/^<!doctype/i.test(raw) || !closing && (tag === 'html' || tag === 'body'))) {
            start = at;
            root = tag === 'body' ? 'body' : 'html';
            if (tag === 'html')
                sawHtml = true;
        }
        else if (start >= 0 && !closing && tag === 'html') {
            sawHtml = true;
        }
        if (tag && !closing && (RAW_TEXT.has(tag) || INERT_CONTENT.has(tag) || tag === 'template')) {
            const end = findHtmlOpaqueEnd(text, tokens.lastIndex, tag, unclosedOpaque);
            if (end === null) {
                if (LENIENT_OPAQUE.has(tag) || (start >= 0 && isRawTextMultiWordPseudoTagToken(raw)))
                    continue;
                break;
            }
            tokens.lastIndex = end;
        }
        else if (start >= 0 && closing && tag === root && isSimpleCloseTag(raw, tag.length)) {
            // 旧卡偶尔只写 body 起点却仍以 html 收尾；把紧跟的外壳闭标签一并保留。
            let tailLen = 0;
            if (root === 'body') {
                OPT_HTML_CLOSE_Y_RE.lastIndex = tokens.lastIndex;
                const tail = OPT_HTML_CLOSE_Y_RE.exec(text);
                if (tail)
                    tailLen = tail[0].length;
            }
            return { start, end: tokens.lastIndex + tailLen };
        }
        else if (start >= 0 && root === 'html' && closing && tag === 'body' && isSimpleCloseTag(raw, tag.length)) {
            if (!sawHtml) {
                // <!DOCTYPE html> 后直接写 <head>/<body> 而省略 <html> 时，</body> 即构成完整文档边界。
                OPT_HTML_CLOSE_Y_RE.lastIndex = tokens.lastIndex;
                const tail = OPT_HTML_CLOSE_Y_RE.exec(text);
                return { start, end: tokens.lastIndex + (tail?.[0].length ?? 0) };
            }
            ONLY_WS_TO_END_Y_RE.lastIndex = tokens.lastIndex;
            if (ONLY_WS_TO_END_Y_RE.test(text)) {
                // HTML 的 </html> 可合法省略；只在 </body> 已完整闭合且后面全为空白时接受，
                // 仍拒绝双闭标签都缺失的流式半卡，也不吞掉文档后的普通台词。
                return { start, end: tokens.lastIndex };
            }
        }
    }
    return null;
}
/** 是否包含真实完整文档边界；扫描会跳过注释、Markdown 代码及 script/style 字符串。 */
export function isFullHtmlDocument(text) {
    return findHtmlDocument(text) !== null;
}
export function findHtmlFragment(text, code, maxStart = Number.POSITIVE_INFINITY) {
    const hit = findHtmlFragmentWithMeta(text, code, maxStart);
    return hit ? { start: hit.start, end: hit.end } : null;
}
export function findHtmlFragmentWithMeta(text, code, maxStart = Number.POSITIVE_INFINITY) {
    if (maxStart < 0 || !text.includes('<'))
        return null;
    const scanner = code ?? markdownCodeScanner(text);
    const isIndented = createLineIndentChecker(text, scanner);
    const unclosedOpaque = new Map();
    const nonCardCenterStarts = new Map();
    let pairedLowerLabels;
    const isPairedLowerPseudo = (raw) => {
        const label = lowercaseMultiWordLabel(raw);
        if (!label)
            return false;
        if (pairedLowerLabels === undefined)
            pairedLowerLabels = collectLowercaseMultiWordPairs([text]);
        return pairedLowerLabels?.has(label) === true;
    };
    // 属性引号内的 > 或 </div> 不参与闭合计数；各分支首字符互斥，避免嵌套回溯。
    const tokens = /<!--[\s\S]*?(?:-->|$)|<!doctype\s+html\b(?:[^"'<>]|"[^"]*"|'[^']*')*>|<\/?([A-Za-z][A-Za-z0-9:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>|`+|~{3,}/gi;
    let root = '', depth = 0, start = -1, end = -1, inertStart = -1, inertEnd = -1;
    let hasPrelude = false, preludeTargetsDetails = false, onlyPlainDetails = false, hasBody = false;
    let plainBlockCount = 0;
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        const raw = token[0], at = token.index;
        if (!depth && end >= 0 && hasNonWhitespaceBetween(text, end, at))
            break;
        if (!depth && end < 0 && inertEnd >= 0 && hasNonWhitespaceBetween(text, inertEnd, at)) {
            inertStart = -1;
            inertEnd = -1;
        }
        if (!depth && start < 0 && inertStart < 0 && at > maxStart)
            return null;
        if (raw.startsWith('`') || raw.startsWith('~')) {
            if (!depth) {
                const codeEnd = scanner.fence(at)?.end ?? scanner.inlineEnd(at);
                if (codeEnd !== null)
                    tokens.lastIndex = codeEnd;
            }
            continue;
        }
        if (raw.startsWith('<!--')) {
            if (!raw.endsWith('-->')) {
                if (!depth && end >= 0)
                    break;
                if (!depth)
                    inertStart = inertEnd = -1;
                continue;
            }
            if (!depth && end >= 0) {
                if (onlyPlainDetails && (tokens.lastIndex - start > MAX_PLAIN_DETAILS_CHARS
                    || findHtmlCommentEnd(text, at, tokens.lastIndex) !== tokens.lastIndex)) {
                    break;
                }
                end = tokens.lastIndex;
            }
            else if (!depth && inertEnd >= 0) {
                inertEnd = tokens.lastIndex;
            }
            continue;
        }
        if (/^<!doctype/i.test(raw)) {
            if (depth || end >= 0)
                break;
            if (isIndented(at))
                continue;
            // 紧跟 html/body/head 属于完整文档外壳，留给 findHtmlDocument 处理；
            // 仅写 <!DOCTYPE html> 后直接跟 <style>/<div> 的片段卡则作为前导并入当前卡面。
            const afterDoctypeStart = skipWsAndComments(text, tokens.lastIndex);
            DOC_SHELL_OPEN_Y_RE.lastIndex = afterDoctypeStart;
            if (DOC_SHELL_OPEN_Y_RE.test(text))
                break;
            if (inertStart < 0)
                inertStart = at;
            inertEnd = tokens.lastIndex;
            continue;
        }
        if (isMultiWordPseudoTagToken(raw) || (!depth && (isRawTextMultiWordPseudoTagToken(raw) || isPairedLowerPseudo(raw)))) {
            if (!depth) {
                if (end >= 0)
                    break;
                inertStart = inertEnd = -1;
            }
            continue;
        }
        const tag = token[1].toLowerCase(), closing = raw.startsWith('</');
        const indented = !depth && isIndented(at);
        // 四空格/制表符缩进（含引用块内 4 列缩进，且扣除列表续行缩进）的顶层标签属于 Markdown 代码；容器内部缩进不受影响。
        if (indented) {
            if (end >= 0)
                break;
            inertStart = inertEnd = -1;
            continue;
        }
        if (!depth && !closing && (tag === 'html' || tag === 'body')) {
            break;
        }
        if (!closing && (RAW_TEXT.has(tag) || INERT_CONTENT.has(tag) || tag === 'template')) {
            const contentStart = tokens.lastIndex;
            const opaqueEnd = findHtmlOpaqueEnd(text, contentStart, tag, unclosedOpaque);
            if (opaqueEnd === null) {
                if (LENIENT_OPAQUE.has(tag) || (depth > 0 && isRawTextMultiWordPseudoTagToken(raw)))
                    continue;
                break;
            }
            tokens.lastIndex = opaqueEnd;
            if (!depth) {
                if (tag === 'template' || INERT_CONTENT.has(tag)) {
                    if (inertStart < 0)
                        inertStart = at;
                    inertEnd = tokens.lastIndex;
                    continue;
                }
                if (tag !== 'style' && tag !== 'script') {
                    if (end >= 0)
                        break;
                }
                else {
                    if (end >= 0 && onlyPlainDetails && tag === 'style' && isNonDetailsFollowingStyle(text, at, unclosedOpaque))
                        break;
                    if (start < 0)
                        start = inertStart >= 0 ? inertStart : at;
                    end = tokens.lastIndex;
                    hasPrelude = true;
                    if (tag === 'script' || inertStart >= 0) {
                        preludeTargetsDetails = true;
                    }
                    else {
                        const cssEnd = text.lastIndexOf('</', opaqueEnd);
                        const css = text.slice(contentStart, cssEnd >= contentStart ? cssEnd : opaqueEnd);
                        if (cssTargetsPlainDetails(css, false))
                            preludeTargetsDetails = true;
                    }
                    onlyPlainDetails = false;
                    plainBlockCount = 0;
                    inertStart = inertEnd = -1;
                }
            }
            continue;
        }
        if (!depth) {
            // 紧邻卡面的前导 <link>/<meta>（如 Google Fonts 样式表）纳入该卡面沙箱；
            // 独立出现在纯文本中且无后续卡面时会自动丢弃。
            if (!closing && HEAD_PRELUDE_ELEMENTS.has(tag)) {
                if (end >= 0 && onlyPlainDetails)
                    break;
                if (start < 0 && end < 0) {
                    if (inertStart < 0)
                        inertStart = at;
                    inertEnd = tokens.lastIndex;
                    continue;
                }
            }
            // style/script 或已有容器已开启卡面时，仅允许紧邻的标准 HTML 元素或合法自定义元素并入同一沙箱；
            // 非 HTML/非自定义元素的自定义伪标签（如 `<status1>`、`<Adventurer Profile>`）以及无 `=` 的多词白名单伪标签（如 `<time status>`）
            // 立即断开边界，防止已完成卡片吞入后续 JSON 围栏或剧情标签。仅有前导 inert 壳时不得将 `<p>`/`<br>`/`<hr>` 升级为 iframe。
            const hasActiveCard = start >= 0 && end >= 0;
            const adjacentVoid = hasActiveCard && VOID_ELEMENTS.has(tag);
            const selfClosing = isTagSelfClosing(raw);
            const centerKind = tag === 'center' && !closing
                ? classifyHtmlCenter(text, at, tokens.lastIndex, raw, nonCardCenterStarts, unclosedOpaque, scanner)
                : null;
            const isCardContainer = HTML_CARD_CONTAINERS.has(tag) || centerKind === 'card';
            const isPlainDetailsCenterSplit = centerKind === 'plain-details' && (!hasPrelude || !preludeTargetsDetails);
            const isValidActiveElement = (isKnownHtmlElementName(tag) || CUSTOM_ELEMENT_NAME_RE.test(tag))
                && !isNonEqMultiWordAllowlistedPseudo(raw, tag)
                && !isPlainDetailsCenterSplit;
            if (closing || (!isCardContainer && !(hasActiveCard && isValidActiveElement)) || selfClosing && !adjacentVoid) {
                if (end >= 0)
                    break;
                inertStart = inertEnd = -1;
                continue;
            }
            if (adjacentVoid) {
                if (end >= 0 && onlyPlainDetails)
                    break;
                end = tokens.lastIndex;
                hasBody = true;
                inertStart = inertEnd = -1;
                continue;
            }
            // 独立的纯文本/Markdown <details> 与相邻非 <details> 卡片或无关 <style> 拆分，
            // 并在确认安全纯折叠块后整体跳过其 Markdown 正文（防止代码示例里的 `<script>`/`<style>` 截断闭合）；
            // 连续合并时同步守住 MAX_PLAIN_DETAILS_BLOCKS 与 MAX_PLAIN_DETAILS_CHARS，超限时自动拆批避免整组退化进 iframe。
            if (end >= 0) {
                if (onlyPlainDetails) {
                    if (tag !== 'details')
                        break;
                    const plain = plainDetailsCandidate(text, at, raw, false, scanner, unclosedOpaque);
                    if (plain === null)
                        break;
                    if (plainBlockCount + plain.blocks > MAX_PLAIN_DETAILS_BLOCKS
                        || plain.closeEnd - start > MAX_PLAIN_DETAILS_CHARS) {
                        break;
                    }
                    end = plain.closeEnd;
                    hasBody = true;
                    plainBlockCount += plain.blocks;
                    tokens.lastIndex = plain.closeEnd;
                    continue;
                }
                else if ((!hasPrelude || !preludeTargetsDetails) && tag === 'details'
                    && plainDetailsCandidate(text, at, raw, hasBody, scanner, unclosedOpaque) !== null) {
                    break;
                }
            }
            else if (inertStart < 0 && !hasPrelude && tag === 'details') {
                const plain = plainDetailsCandidate(text, at, raw, false, scanner, unclosedOpaque);
                if (plain !== null) {
                    start = at;
                    end = plain.closeEnd;
                    hasBody = true;
                    onlyPlainDetails = true;
                    plainBlockCount = plain.blocks;
                    inertStart = inertEnd = -1;
                    tokens.lastIndex = plain.closeEnd;
                    continue;
                }
            }
            root = tag;
            depth = 1;
            if (start < 0) {
                if (inertStart >= 0) {
                    start = inertStart;
                    hasPrelude = true;
                    preludeTargetsDetails = true;
                }
                else
                    start = at;
            }
            inertStart = inertEnd = -1;
        }
        else if (tag === root) {
            if (closing) {
                if (!isSimpleCloseTag(raw, tag.length))
                    continue;
                if (--depth === 0) {
                    end = tokens.lastIndex;
                    hasBody = true;
                }
            }
            else if (!isTagSelfClosing(raw))
                depth++;
        }
    }
    return end < 0 || (depth > 0 && !hasBody) ? null : (onlyPlainDetails ? { start, end, onlyPlainDetails: true } : { start, end });
}
