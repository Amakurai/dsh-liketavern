/**
 * 纯文本/Markdown `<details>` 语法与标签词表共享内核：
 * 统一承载标准 HTML/SVG/MathML 元素表、机读标签表、HTML5 标签/注释/自闭合线性扫描、
 * `<summary>`（含未闭合退化）单趟扫描、纯折叠块正文与分片净化、引用块去壳、
 * CSS 目标判定与自定义伪标签/协议标签清理，确保 `htmlFragment`、`displaySanitize`、
 * `hostMarkdown`、`plainDetails` 共享同一零漂移口径且全程 O(n)。
 */
import { findGfmTableLines, markdownCodeScanner } from './markdownCode.js';
export const DISPLAY_META_TAGS = [
    'initvar',
    'UpdateVariable',
    'JSONPatch',
    'Analysis',
    'think',
    'thinking',
    'StatusPlaceHolderImpl',
];
const DISPLAY_META_NAMES = new Set(DISPLAY_META_TAGS.map(tag => tag.toLowerCase()));
/** 是否为展示层应隐藏的机读块标签名（忽略大小写）。 */
export function isDisplayMetaTagName(name) {
    return DISPLAY_META_NAMES.has(name.toLowerCase());
}
// 机读协议常用全大写标签；HTML/SVG/MathML 本身不区分大小写，不能把标准元素当伪标签或协议标签删掉。
const HTML_ELEMENT_NAMES = new Set(('a abbr acronym address applet area article aside audio b base basefont bdi bdo bgsound big blockquote body br button canvas '
    + 'caption center cite code col colgroup data datalist dd del details dfn dialog dir div dl dt em embed '
    + 'fencedframe fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr '
    + 'html i iframe img input ins isindex kbd keygen label legend li link listing main map mark marquee menu menuitem meta meter nav nobr noembed noframes '
    + 'noscript object ol optgroup option output p param picture plaintext portal pre progress q rb rp rt rtc ruby s samp '
    + 'script search section select selectedcontent slot small source span strike strong style sub summary sup svg table tbody td '
    + 'template textarea tfoot th thead time title tr track tt u ul var video wbr xmp '
    + 'animate animatemotion animatetransform circle clippath defs desc discard ellipse feblend fecolormatrix fecomponenttransfer fecomposite feconvolvematrix '
    + 'fediffuselighting fedisplacementmap fedistantlight fedropshadow feflood fefunca fefuncb fefuncg fefuncr fegaussianblur feimage '
    + 'femerge femergenode femorphology feoffset fepointlight fespecularlighting fespotlight fetile feturbulence filter foreignobject g image '
    + 'line lineargradient marker mask metadata mpath path pattern polygon polyline radialgradient rect set stop switch symbol text textpath tref tspan use view '
    + 'annotation annotation-xml maction math menclose merror mfenced mfrac mi mmultiscripts mn mo mover mpadded mphantom mprescripts mroot mrow ms mspace '
    + 'msqrt mstyle msub msubsup msup mtable mtd mtext mtr munder munderover semantics').split(' '));
/** 是否为标准 HTML / SVG / MathML 元素名（忽略大小写）。 */
export function isKnownHtmlElementName(name) {
    return HTML_ELEMENT_NAMES.has(name.toLowerCase());
}
const HTML_BOOLEAN_ATTRS = new Set([
    'allowfullscreen', 'async', 'autofocus', 'autoplay', 'checked', 'contenteditable', 'controls',
    'default', 'defer', 'disabled', 'formnovalidate', 'hidden', 'inert', 'ismap',
    'itemscope', 'loop', 'multiple', 'muted', 'nomodule', 'novalidate', 'open',
    'playsinline', 'popover', 'readonly', 'required', 'reversed', 'scoped', 'seamless',
    'selected', 'shadowrootclonable', 'shadowrootdelegatesfocus', 'shadowrootserializable',
    'truespeed', 'typemustmatch',
]);
export const MAX_PLAIN_DETAILS_CHARS = 256 * 1024;
export const MAX_PLAIN_DETAILS_DEPTH = 8;
export const MAX_PLAIN_DETAILS_BLOCKS = 64;
export const DETAILS_OPEN_RE = /<details(?:\s+(open(?:\s*=\s*(?:""|''|"open"|'open'|open|"true"|'true'|true|"1"|'1'|1))?))?\s*>/iy;
const DETAILS_CLOSE_Y_RE = /<\/details\s*>/iy;
const DETAILS_OPEN_HEAD_Y_RE = /<details(?=[\t\n\f\r />])/iy;
const SUMMARY_HEAD_Y_RE = /<summary(?=[\t\n\f\r />])/iy;
const SUMMARY_OPEN_RE = /<summary\s*>/iy;
const SUMMARY_CLOSE_RE = /<\/summary\s*\/?>/iy;
const SUMMARY_CLOSE_TYPO_Y_RE = /<(?:[ \t]+\/[ \t]*summary|\/(?:summery|sumary|summay))[ \t]*\/?>/iy;
const SUMMARY_SCAN_RE = /<|`+|\r\n|\r|\n/g;
const BR_HEAD_Y_RE = /<\/?br(?=[\t\n\f\r />])/iy;
const BR_PLAIN_RE = /<\/?br\s*\/?>/iy;
const BR_TRAILING_EOL_Y_RE = /(?:[ \t]*<\/?br\s*\/?>)*[ \t]*(?:\r\n|\r|\n)/iy;
const SUMMARY_TYPO_EOL_Y_RE = /[ \t]*(?:\r\n|\r|\n)/y;
const HR_HEAD_Y_RE = /<hr(?=[\t\n\f\r />])/iy;
const HR_PLAIN_RE = /<hr\s*\/?>/iy;
const AUTOLINK_CANDIDATE_RE = /<[^\s<>]+>/y;
export const CUSTOM_ELEMENT_NAME_RE = /^[a-z][\w.]*-[\w.-]*$/i;
const HTML_TAG_HEAD_Y_RE = /<(\/?)([A-Za-z][\w.:-]*)/y;
const TRAILING_BREAK_Y_RE = /[ \t]*(\r?\n)/y;
const QUOTE_PREFIX_Y_RE = /(?: {0,3}>[ \t]?)+/y;
const STANDALONE_BR_LINE_RE = /^(?:<\/?br\s*\/?>[ \t]*)+$/i;
const LEADING_BR_LINE_RE = /^<\/?br\s*\/?>/i;
const FENCE_OPEN_LINE_RE = /^(?:(?:>[ \t]*)*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?)?(?:`{3,}[^`\r\n]*|~{3,}[^\r\n]*)$/;
const HEADING_LINE_RE = /^#{1,6}[ \t]+\S/;
const UNORDERED_LIST_LINE_RE = /^[-*+][ \t]+\S/;
const ORDERED_LIST_LINE_RE = /^\d{1,9}[.)][ \t]+\S/;
const THEMATIC_BREAK_LINE_RE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const DETAILS_OPEN_LINE_RE = /^<details(?:\s+(?:open(?:\s*=\s*(?:""|''|"open"|'open'|open|"true"|'true'|true|"1"|'1'|1))?))?\s*>/i;
const HR_OPEN_LINE_RE = /^<hr\s*\/?>/i;
const TAG_OPEN_HEAD_RE = /^<([A-Za-z][\w:-]*)(?=[\t\n\f\r />])/;
const ST_COMMENT_MACRO_RE = /\{\{\s*\/\/[^{}]*\}\}/g;
const ST_COMMENT_MACRO_Y_RE = /\{\{\s*\/\/[^{}]*\}\}/y;
const ZERO_WIDTH_CHARS_RE = /[\u200B-\u200D\u2060\uFEFF]/g;
const SOFT_BOLD_HEADER_RE = /^\*\*[^*\r\n]+\*\*[：:]?$/;
const SOFT_NOSPACE_HEADING_RE = /^#{1,6}[^\s#]/;
const SOFT_CJK_BRACKET_RE = /^【[^】\r\n]+】[：:]?$/;
const SOFT_UNICODE_DIVIDER_RE = /^(?:[═─━—][ \t]*){3,}$/;
const SOFT_CJK_LIST_RE = /^(?:[•·▪▸►◆◇●○]|[\u2460-\u2473]|[一二三四五六七八九十]+[、.．]|[０-９]+[．.、)])[ \t]*\S/;
// 邮箱自动链接本地部禁止 `/` 与 `=`，防止 HTML5 把 `<img/src=x/onerror=foo@a.b>` 或 `<script/x@a.b>` 解析为标签。
const EMAIL_AUTOLINK_RE = /^<[A-Za-z0-9.!#$%&'*+?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*>$/;
const URI_AUTOLINK_RE = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}):[^\s<>]+>$/;
// 仅放行安全常见 URI 协议；绝不允许 javascript/vbscript/data/blob 或无界 `://` 通配符进入纯文本折叠与自动链接白名单。
const AUTOLINK_SCHEMES = new Set([
    'http', 'https', 'ftp', 'ftps', 'mailto', 'tel', 'urn',
]);
// Ruling B Tier 1：仅放行非 HTML5 raw-text（style/script/xmp/plaintext/iframe/noscript）、
// 非 RCDATA（title/textarea）、非 `template`、非 `<img>`/`<image>` 与非 `<summary>` 的多词标题前缀。
const MULTI_WORD_HTML_PREFIX_ALLOWLIST = new Set([
    'time', 'body', 'main', 'section', 'header', 'footer',
    'nav', 'aside', 'article', 'data', 'output', 'menu', 'search',
    'text', 'line', 'view', 'map', 'mark', 'dialog', 'figure',
    'caption', 'legend', 'label', 'table', 'area', 'progress',
    'details', 'div', 'form', 'fieldset', 'ul', 'ol', 'audio', 'video',
    'canvas', 'svg', 'center', 'html', 'base', 'code', 'var', 'sub',
    'small', 'big', 'track', 'source', 'slot', 'meter', 'filter', 'path',
    'mask', 'stop', 'use', 'select', 'meta', 'link', 'object', 'span', 'p',
]);
// 成对全小写多词安全章节前缀（不含 `div`/`svg`/`details`/`object`/`form` 等结构/容器元素，防止 `<svg View>`/`<div Card>` 绕过 Tier 1 大小写约束）。
const LOWERCASE_MULTI_WORD_HTML_PREFIX_ALLOWLIST = new Set([
    'time', 'body', 'main', 'section', 'header', 'footer',
    'nav', 'aside', 'article', 'data', 'output', 'menu', 'search',
    'text', 'line', 'view', 'map', 'mark', 'dialog', 'figure',
    'caption', 'legend', 'label', 'table', 'area', 'progress',
]);
// Ruling B Tier 2：仅在顶层配对伪标签或闭卡恢复阶段识别的 raw-text/RCDATA/特殊首词，绝不进入 plainDetails。
const RAW_TEXT_MULTI_WORD_PREFIXES = new Set([
    'style', 'script', 'title', 'textarea', 'template', 'summary', 'image',
]);
const BENIGN_SUMMARY_STYLE_PROPS = new Set([
    'cursor', 'user-select', '-webkit-user-select', 'list-style', 'outline', 'font-weight',
]);
const SUMMARY_SAFE_INLINE_TAGS = new Set([
    'b', 'strong', 'i', 'em', 's', 'del', 'strike', 'code', 'u', 'small', 'mark', 'ruby', 'rb', 'rt', 'rp',
]);
const PLAIN_DETAILS_INLINE_FORMAT_TAGS = new Set([
    'b', 'strong', 'i', 'em', 's', 'del', 'strike', 'u', 'small', 'mark', 'code', 'kbd', 'ruby', 'rb', 'rt', 'rp',
]);
const PLAIN_DETAILS_LINK_ATTRS = new Set(['href', 'title', 'target', 'rel', 'dir', 'lang']);
const isHtmlSpace = (ch) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
function trimLeadingHorizontalSpaces(text) {
    let start = 0;
    while (start < text.length && (text[start] === ' ' || text[start] === '\t'))
        start++;
    return start === 0 ? text : text.slice(start);
}
function trimTrailingHorizontalSpaces(text) {
    let end = text.length;
    while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t'))
        end--;
    return end === text.length ? text : text.slice(0, end);
}
function trimLeadingBlankLines(text) {
    let pos = 0;
    while (pos < text.length) {
        let i = pos;
        while (i < text.length && (text[i] === ' ' || text[i] === '\t'))
            i++;
        if (i >= text.length)
            return '';
        if (text[i] === '\r') {
            pos = text[i + 1] === '\n' ? i + 2 : i + 1;
            continue;
        }
        if (text[i] === '\n') {
            pos = i + 1;
            continue;
        }
        break;
    }
    return pos === 0 ? text : text.slice(pos);
}
function trimTrailingBlankLines(text) {
    let end = text.length;
    while (end > 0) {
        let i = end;
        while (i > 0 && (text[i - 1] === ' ' || text[i - 1] === '\t'))
            i--;
        if (i === 0)
            return '';
        if (text[i - 1] === '\n') {
            end = i >= 2 && text[i - 2] === '\r' ? i - 2 : i - 1;
            continue;
        }
        if (text[i - 1] === '\r') {
            end = i - 1;
            continue;
        }
        break;
    }
    return end === text.length ? text : text.slice(0, end);
}
const isTagDelimiter = (ch) => ch === undefined || isHtmlSpace(ch) || ch === '/' || ch === '>';
function parseHtmlTagHead(text, start, limit = text.length) {
    HTML_TAG_HEAD_Y_RE.lastIndex = start;
    const m = HTML_TAG_HEAD_Y_RE.exec(text);
    const headEnd = HTML_TAG_HEAD_Y_RE.lastIndex;
    if (!m?.[2] || headEnd > limit)
        return null;
    if (headEnd < limit && !isTagDelimiter(text[headEnd]))
        return null;
    return { closing: m[1] === '/', name: m[2], headEnd };
}
/** HTML 注释的严格闭合扫描；遇到浏览器会提前 abrupt-close 的 `<!-->` / `<!--->` / `--!>` 或未闭合返回 `-1`。 */
export function findHtmlCommentEnd(text, open, limit = text.length) {
    const content = open + 4;
    if (content < limit && (text[content] === '>' || text.startsWith('->', content)))
        return -1;
    for (let i = content; i < limit; i++) {
        if (text[i] !== '-' || text[i + 1] !== '-')
            continue;
        if (text[i + 2] === '>')
            return i + 3 <= limit ? i + 3 : -1;
        if (text[i + 2] === '!' && text[i + 3] === '>')
            return -1;
    }
    return -1;
}
/**
 * 在 `[baseOffset, limit)` 上按 HTML5 属性状态机定位标签闭合 `>` 后一位下标（未闭合返回 `-1`）。
 * 预扫描 `lastGt` 短路无 `>` 尾部；可选在属性引号外遇 `<` 立即中止；
 * 当跨未闭合/振荡引号重复回扫时按 `(offset, 8-state)` 位图懒记忆失败状态，保证全程 O(n)。
 */
export function createHtmlTagEndScanner(text, limit = text.length, abortOnUnquotedLt = false, baseOffset = 0, precomputedLastGt) {
    const lastGt = precomputedLastGt !== undefined
        ? precomputedLastGt
        : (limit > baseOffset ? text.lastIndexOf('>', limit - 1) : -1);
    const effectiveLastGt = lastGt >= baseOffset ? lastGt : -1;
    const spanLen = Math.max(0, limit - baseOffset);
    const memoThreshold = Math.max(4096, spanLen * 2);
    let totalSteps = 0;
    let failedStates = null;
    // 0: before-name, 1: name, 2: after-name, 3: before-value, 4: unquoted, 5: quoted-", 6: quoted-', 7: after-value
    const stepState = (state, ch) => {
        if (state === 5)
            return ch === '"' ? 7 : 5;
        if (state === 6)
            return ch === "'" ? 7 : 6;
        if (state === 0)
            return isHtmlSpace(ch) || ch === '/' ? 0 : 1;
        if (state === 1) {
            if (isHtmlSpace(ch))
                return 2;
            if (ch === '=')
                return 3;
            if (ch === '/')
                return 0;
            return 1;
        }
        if (state === 2) {
            if (isHtmlSpace(ch))
                return 2;
            if (ch === '=')
                return 3;
            if (ch === '/')
                return 0;
            return 1;
        }
        if (state === 3) {
            if (isHtmlSpace(ch))
                return 3;
            if (ch === '"')
                return 5;
            if (ch === "'")
                return 6;
            return 4;
        }
        if (state === 4)
            return isHtmlSpace(ch) ? 0 : 4;
        return isHtmlSpace(ch) || ch === '/' ? 0 : 1;
    };
    const markFailed = (start, stop) => {
        const table = failedStates;
        if (!table)
            return;
        let state = 0;
        for (let i = start; i < stop; i++) {
            const idx = i - baseOffset;
            const bit = 1 << state;
            if ((table[idx] & bit) !== 0)
                break;
            table[idx] |= bit;
            state = stepState(state, text[i]);
        }
    };
    return (headEnd) => {
        if (headEnd > effectiveLastGt)
            return -1;
        let state = 0;
        let i = headEnd;
        for (; i < limit; i++) {
            if (failedStates !== null && (failedStates[i - baseOffset] & (1 << state)) !== 0) {
                markFailed(headEnd, i);
                return -1;
            }
            const ch = text[i];
            if (state !== 5 && state !== 6) {
                if (ch === '>')
                    return i + 1;
                if (abortOnUnquotedLt && ch === '<') {
                    totalSteps += i - headEnd + 1;
                    if (failedStates === null && totalSteps > memoThreshold) {
                        failedStates = new Uint8Array(spanLen);
                    }
                    if (failedStates !== null)
                        markFailed(headEnd, i + 1);
                    return -1;
                }
            }
            state = stepState(state, ch);
        }
        totalSteps += i - headEnd;
        if (failedStates === null && totalSteps > memoThreshold) {
            failedStates = new Uint8Array(spanLen);
        }
        if (failedStates !== null)
            markFailed(headEnd, i);
        return -1;
    };
}
/** 按 HTML5 属性状态机定位标签闭合 `>` 后一位下标；非标签头返回 `-2`，未闭合返回 `-1`。 */
export function findHtmlTagEnd(text, start, limit = text.length) {
    const head = parseHtmlTagHead(text, start, limit);
    if (!head)
        return -2;
    let state = 'before-name';
    let quote = null;
    for (let i = head.headEnd; i < limit; i++) {
        const ch = text[i];
        if (state === 'quoted') {
            if (ch === quote) {
                quote = null;
                state = 'after-value';
            }
            continue;
        }
        if (ch === '>')
            return i + 1;
        if (state === 'before-name') {
            if (isHtmlSpace(ch) || ch === '/')
                continue;
            state = 'name';
        }
        else if (state === 'name') {
            if (isHtmlSpace(ch))
                state = 'after-name';
            else if (ch === '=')
                state = 'before-value';
            else if (ch === '/')
                state = 'before-name';
        }
        else if (state === 'after-name') {
            if (isHtmlSpace(ch))
                continue;
            if (ch === '=')
                state = 'before-value';
            else if (ch === '/')
                state = 'before-name';
            else
                state = 'name';
        }
        else if (state === 'before-value') {
            if (isHtmlSpace(ch))
                continue;
            if (ch === '"' || ch === "'") {
                quote = ch;
                state = 'quoted';
            }
            else
                state = 'unquoted';
        }
        else if (state === 'unquoted') {
            if (isHtmlSpace(ch))
                state = 'before-name';
        }
        else if (state === 'after-value') {
            if (isHtmlSpace(ch) || ch === '/')
                state = 'before-name';
            else
                state = 'name';
        }
    }
    return -1;
}
/** 严格解析 HTML 标签属性表；出现 `on*` 事件属性、非法属性名、未闭合引号或 `<`/`>` 立即返回 `null`。 */
function parseStrictHtmlAttrs(rawAttrs) {
    const attrs = new Map();
    let i = 0;
    const len = rawAttrs.length;
    while (i < len) {
        while (i < len && (isHtmlSpace(rawAttrs[i]) || rawAttrs[i] === '/'))
            i++;
        if (i >= len)
            break;
        const nameStart = i;
        while (i < len && !isHtmlSpace(rawAttrs[i]) && rawAttrs[i] !== '=' && rawAttrs[i] !== '/')
            i++;
        const name = rawAttrs.slice(nameStart, i).toLowerCase();
        if (!name || !/^[a-z_:][a-z0-9_.:-]*$/.test(name))
            return null;
        if (name.startsWith('on'))
            return null;
        while (i < len && isHtmlSpace(rawAttrs[i]))
            i++;
        let value = '';
        if (i < len && rawAttrs[i] === '=') {
            i++;
            while (i < len && isHtmlSpace(rawAttrs[i]))
                i++;
            if (i >= len)
                return null;
            const q = rawAttrs[i];
            if (q === '"' || q === "'") {
                i++;
                const close = rawAttrs.indexOf(q, i);
                if (close < 0)
                    return null;
                value = rawAttrs.slice(i, close);
                i = close + 1;
            }
            else {
                const valStart = i;
                while (i < len && !isHtmlSpace(rawAttrs[i])) {
                    const ch = rawAttrs[i];
                    if (ch === '"' || ch === "'" || ch === '<' || ch === '>' || ch === '`' || ch === '=')
                        return null;
                    i++;
                }
                if (i === valStart)
                    return null;
                value = rawAttrs.slice(valStart, i);
            }
            if (i < len && !isHtmlSpace(rawAttrs[i]) && rawAttrs[i] !== '/')
                return null;
        }
        attrs.set(name, value);
    }
    return attrs;
}
/** 检测属性尾部是否存在任意 `on*` 事件处理器属性名（忽略引号值内部）。 */
function hasEventHandlerAttr(rawAttrs) {
    let i = 0;
    const len = rawAttrs.length;
    while (i < len) {
        while (i < len && (isHtmlSpace(rawAttrs[i]) || rawAttrs[i] === '/'))
            i++;
        if (i >= len)
            return false;
        const nameStart = i;
        while (i < len && !isHtmlSpace(rawAttrs[i]) && rawAttrs[i] !== '=' && rawAttrs[i] !== '/')
            i++;
        const name = rawAttrs.slice(nameStart, i).toLowerCase();
        if (name.startsWith('on') && name.length >= 3)
            return true;
        while (i < len && isHtmlSpace(rawAttrs[i]))
            i++;
        if (i < len && rawAttrs[i] === '=') {
            i++;
            while (i < len && isHtmlSpace(rawAttrs[i]))
                i++;
            if (i >= len)
                return false;
            const q = rawAttrs[i];
            if (q === '"' || q === "'") {
                const close = rawAttrs.indexOf(q, i + 1);
                if (close < 0)
                    return false;
                i = close + 1;
            }
            else {
                while (i < len && !isHtmlSpace(rawAttrs[i]))
                    i++;
            }
        }
    }
    return false;
}
function isSafeHttpUrl(url) {
    if (!url || /[\s<>\u0000-\u001f\u007f]/.test(url))
        return false;
    if (/&#(?:0*(?:[0-9]|[12][0-9]|3[01]|127)|x0*(?:[01]?[0-9a-f]|7f))(?:;|$|[^0-9a-f])/i.test(url))
        return false;
    return /^https?:\/\/\S+$/i.test(url);
}
function isBenignSummaryStyle(style) {
    for (const part of style.split(';')) {
        const trimmed = part.trim();
        if (!trimmed)
            continue;
        const colon = trimmed.indexOf(':');
        if (colon <= 0)
            return false;
        const prop = trimmed.slice(0, colon).trim().toLowerCase();
        const val = trimmed.slice(colon + 1).trim();
        if (!BENIGN_SUMMARY_STYLE_PROPS.has(prop))
            return false;
        if (!val || /url\s*\(|expression\s*\(|var\s*\(|[\\@{}<>]/i.test(val))
            return false;
        if (!/^[A-Za-z0-9\s._,%+-]+$/.test(val))
            return false;
    }
    return true;
}
/** 匹配纯折叠 `<summary>` 开标签（允许无属性、自闭合 `<summary/>` 与无视觉破坏的良性交互属性）。 */
function matchPlainSummaryOpen(text, start) {
    const head = parseHtmlTagHead(text, start);
    if (!head || head.closing || head.name.toLowerCase() !== 'summary')
        return null;
    const tagEnd = findHtmlTagEnd(text, start);
    if (tagEnd < 0)
        return null;
    const selfClosing = isHtml5SelfClosingTag(text, head.headEnd, tagEnd);
    const rawAttrs = text.slice(head.headEnd, selfClosing ? tagEnd - 2 : tagEnd - 1).trim();
    if (!rawAttrs)
        return { end: tagEnd, selfClosing };
    const attrs = parseStrictHtmlAttrs(rawAttrs);
    if (!attrs)
        return null;
    for (const [key, val] of attrs) {
        if (key === 'title' || key === 'lang' || key === 'dir')
            continue;
        if (key === 'tabindex') {
            if (!/^-?\d{1,6}$/.test(val.trim()))
                return null;
            continue;
        }
        if (key === 'role') {
            if (val.trim().toLowerCase() !== 'button')
                return null;
            continue;
        }
        if (key === 'style') {
            if (!isBenignSummaryStyle(val))
                return null;
            continue;
        }
        return null;
    }
    return { end: tagEnd, selfClosing };
}
/** 按 HTML5 属性状态判定标签是否真正自闭合，防止未引号属性值末尾的 `/` 被误判。 */
export function isHtml5SelfClosingTag(text, headEnd, tokenEnd) {
    const slash = tokenEnd - 2;
    if (slash < headEnd || text[slash] !== '/')
        return false;
    let state = 'before-name';
    let quote = null;
    for (let i = headEnd; i < slash; i++) {
        const ch = text[i];
        if (state === 'quoted') {
            if (ch === quote) {
                quote = null;
                state = 'after-value';
            }
            continue;
        }
        if (state === 'before-name') {
            if (isHtmlSpace(ch) || ch === '/')
                continue;
            state = 'name';
        }
        else if (state === 'name') {
            if (isHtmlSpace(ch))
                state = 'after-name';
            else if (ch === '=')
                state = 'before-value';
            else if (ch === '/')
                state = 'before-name';
        }
        else if (state === 'after-name') {
            if (isHtmlSpace(ch))
                continue;
            if (ch === '=')
                state = 'before-value';
            else if (ch === '/')
                state = 'before-name';
            else
                state = 'name';
        }
        else if (state === 'before-value') {
            if (isHtmlSpace(ch))
                continue;
            if (ch === '"' || ch === "'") {
                quote = ch;
                state = 'quoted';
            }
            else
                state = 'unquoted';
        }
        else if (state === 'unquoted') {
            if (isHtmlSpace(ch))
                state = 'before-name';
        }
        else if (state === 'after-value') {
            if (isHtmlSpace(ch) || ch === '/')
                state = 'before-name';
            else
                state = 'name';
        }
    }
    return state === 'before-name' || state === 'name' || state === 'after-name' || state === 'after-value';
}
/** 线性反向裁剪紧贴提取 HTML 片段之前的纯 `>` 引用前导行，消除 `/(?:(?:^|\r?\n)[ \t]*>+)+$/` 二次回溯。 */
export function stripLeadingHtmlQuote(before) {
    if (!before || !before.includes('>'))
        return before;
    let end = before.length;
    while (end > 0) {
        let lineStart = end;
        while (lineStart > 0 && before[lineStart - 1] !== '\n' && before[lineStart - 1] !== '\r')
            lineStart--;
        let sawGt = false;
        let valid = true;
        for (let i = lineStart; i < end; i++) {
            const ch = before[i];
            if (ch === '>')
                sawGt = true;
            else if (ch !== ' ' && ch !== '\t') {
                valid = false;
                break;
            }
        }
        if (!valid || !sawGt)
            break;
        if (lineStart === 0)
            return '';
        if (before[lineStart - 1] === '\n') {
            end = lineStart >= 2 && before[lineStart - 2] === '\r' ? lineStart - 2 : lineStart - 1;
        }
        else {
            end = lineStart - 1;
        }
    }
    return end === before.length ? before : before.slice(0, end);
}
/** 从 PUA（0xE000–0xF8FF）挑选源文本中绝未出现的单字符占位哨兵，防止被剥离标签拼接伪造占位符。 */
export function pickUnusedSentinel(text, fallbackSeed = 'tavernMask') {
    for (let cp = 0xe000; cp <= 0xe00f; cp++) {
        const ch = String.fromCharCode(cp);
        if (!text.includes(ch))
            return ch;
    }
    const used = new Uint8Array(0xf900 - 0xe000);
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0xe000 && code <= 0xf8ff)
            used[code - 0xe000] = 1;
    }
    for (let i = 0; i < used.length; i++) {
        if (used[i] === 0)
            return String.fromCharCode(0xe000 + i);
    }
    let fallback = `\uE000${fallbackSeed}_`;
    while (text.includes(fallback))
        fallback += 'X';
    return fallback;
}
const NESTED_CSS_AT_RULES = new Set([
    'media', 'supports', 'layer', 'container', 'scope', 'document', 'starting-style',
]);
const DETAILS_CSS_TYPE_SELECTORS = new Set(['details', 'summary', 'body', 'html']);
function cssBodyTargetsPlainDetails(css) {
    const len = css.length;
    const blockStack = [];
    let bracketDepth = 0;
    let parenDepth = 0;
    let pendingAtNested = false;
    let pendingAtRule = '';
    let inAtHeader = false;
    let scopeHasPrelude = false;
    let scopePreludeTargetsRoot = false;
    let selectorScoped = false;
    // 追踪 `:where(...)`/`:is(...)` 等顶层未限定伪类括号深度，允许 `:where(*)` 命中但拒绝 `.card :where(*)`。
    const parenUnscopedStack = [];
    const inDecl = () => blockStack.length > 0 && blockStack[blockStack.length - 1] === 'decl';
    const inScopedAtBlock = () => blockStack.includes('at-scoped');
    let i = 0;
    while (i < len) {
        const ch = css[i];
        if (ch === '/' && css[i + 1] === '*') {
            const close = css.indexOf('*/', i + 2);
            if (close < 0)
                return false;
            i = close + 2;
            continue;
        }
        if (ch === '"' || ch === "'") {
            const q = ch;
            i++;
            while (i < len) {
                if (css[i] === '\\') {
                    i += 2;
                    continue;
                }
                if (css[i] === q) {
                    i++;
                    break;
                }
                i++;
            }
            continue;
        }
        if (ch === '{') {
            if (pendingAtNested) {
                if (pendingAtRule === 'scope' && scopePreludeTargetsRoot)
                    return true;
                blockStack.push(pendingAtRule === 'scope' && scopeHasPrelude ? 'at-scoped' : 'at-nested');
            }
            else {
                blockStack.push('decl');
            }
            pendingAtNested = false;
            pendingAtRule = '';
            inAtHeader = false;
            scopeHasPrelude = false;
            scopePreludeTargetsRoot = false;
            selectorScoped = false;
            bracketDepth = 0;
            parenDepth = 0;
            parenUnscopedStack.length = 0;
            i++;
            continue;
        }
        if (ch === '}') {
            if (blockStack.length > 0)
                blockStack.pop();
            pendingAtNested = false;
            pendingAtRule = '';
            inAtHeader = false;
            scopeHasPrelude = false;
            scopePreludeTargetsRoot = false;
            selectorScoped = false;
            bracketDepth = 0;
            parenDepth = 0;
            parenUnscopedStack.length = 0;
            i++;
            continue;
        }
        if (ch === ';') {
            pendingAtNested = false;
            pendingAtRule = '';
            inAtHeader = false;
            scopeHasPrelude = false;
            scopePreludeTargetsRoot = false;
            selectorScoped = false;
            bracketDepth = 0;
            parenDepth = 0;
            parenUnscopedStack.length = 0;
            i++;
            continue;
        }
        if (inDecl()) {
            i++;
            continue;
        }
        if (ch === '[') {
            // 独立未限定的 `[open]` 属性选择器（如 `[open] { border: ... }`）作用于 `<details open>`；
            // `.modal[open]` / `dialog[open]` 已由前置选择器标记 `selectorScoped = true`，不误劫持。
            if (!inAtHeader && bracketDepth === 0 && !selectorScoped && !inScopedAtBlock()) {
                let k = i + 1;
                while (k < len && isHtmlSpace(css[k]))
                    k++;
                const attrStart = k;
                while (k < len && /[A-Za-z0-9_-]/.test(css[k]))
                    k++;
                const attrName = css.slice(attrStart, k).toLowerCase();
                if (attrName === 'open') {
                    let closeBracket = k;
                    while (closeBracket < len && css[closeBracket] !== ']')
                        closeBracket++;
                    if (closeBracket < len) {
                        const afterBracket = closeBracket + 1 < len ? css[closeBracket + 1] : undefined;
                        if (!afterBracket || (afterBracket !== '.' && afterBracket !== '#'))
                            return true;
                    }
                }
            }
            bracketDepth++;
            i++;
            continue;
        }
        if (ch === ']') {
            if (bracketDepth > 0)
                bracketDepth--;
            i++;
            continue;
        }
        if (ch === '(') {
            if (inAtHeader && pendingAtRule === 'scope')
                scopeHasPrelude = true;
            parenDepth++;
            parenUnscopedStack.push(!selectorScoped && !inScopedAtBlock());
            i++;
            continue;
        }
        if (ch === ')') {
            if (parenDepth > 0)
                parenDepth--;
            if (parenUnscopedStack.length > 0)
                parenUnscopedStack.pop();
            i++;
            continue;
        }
        if (ch === ',' && bracketDepth === 0) {
            if (parenDepth === 0) {
                selectorScoped = false;
            }
            else if (parenUnscopedStack.length > 0) {
                // 顶层 `:where(.a, *)` / `:is(.a, *)` 内逗号分隔的新分支重置局部限定状态。
                if (parenUnscopedStack[parenUnscopedStack.length - 1])
                    selectorScoped = false;
            }
            i++;
            continue;
        }
        if (ch === '@') {
            let j = i + 1;
            while (j < len && /[A-Za-z0-9_-]/.test(css[j]))
                j++;
            const rule = css.slice(i + 1, j).toLowerCase();
            if (rule === 'import')
                return true;
            inAtHeader = true;
            pendingAtRule = rule;
            scopeHasPrelude = false;
            scopePreludeTargetsRoot = false;
            if (NESTED_CSS_AT_RULES.has(rule))
                pendingAtNested = true;
            i = j;
            continue;
        }
        if (inAtHeader) {
            // `@scope (details)` / `@scope (body)` 等根作用域在进入 `{` 前记录目标，其余 `@keyframes details` / `@counter-style summary` 一律跳过。
            if (pendingAtRule === 'scope' && parenDepth > 0 && bracketDepth === 0) {
                if (ch === '*') {
                    scopePreludeTargetsRoot = true;
                    i++;
                    continue;
                }
                if (ch === ':' && css.slice(i + 1, i + 5).toLowerCase() === 'root') {
                    scopePreludeTargetsRoot = true;
                    i += 5;
                    continue;
                }
                if (/[A-Za-z]/.test(ch)) {
                    const prev = i > 0 ? css[i - 1] : undefined;
                    let j = i + 1;
                    while (j < len && /[A-Za-z0-9_-]/.test(css[j]))
                        j++;
                    const word = css.slice(i, j).toLowerCase();
                    const next = j < len ? css[j] : undefined;
                    if (DETAILS_CSS_TYPE_SELECTORS.has(word) && (!prev || !/[.#\w:-]/.test(prev)) && (!next || !/[\w-]/.test(next))) {
                        scopePreludeTargetsRoot = true;
                    }
                    i = j;
                    continue;
                }
            }
            i++;
            continue;
        }
        if (bracketDepth > 0) {
            i++;
            continue;
        }
        if (ch === '.' || ch === '#') {
            let j = i + 1;
            while (j < len && /[A-Za-z0-9_-]/.test(css[j]))
                j++;
            if (j > i + 1)
                selectorScoped = true;
            i = j;
            continue;
        }
        if (ch === ':') {
            const doubleColon = css[i + 1] === ':';
            let j = i + (doubleColon ? 2 : 1);
            const nameStart = j;
            while (j < len && /[A-Za-z0-9_-]/.test(css[j]))
                j++;
            const pseudo = css.slice(nameStart, j).toLowerCase();
            if (pseudo === 'root' || pseudo === 'details-content')
                return true;
            if (pseudo === 'marker' && !selectorScoped && !inScopedAtBlock())
                return true;
            i = j;
            continue;
        }
        if (ch === '*') {
            const unscopedHere = !selectorScoped && !inScopedAtBlock()
                && (parenDepth === 0 || parenUnscopedStack[parenUnscopedStack.length - 1] === true);
            if (unscopedHere)
                return true;
            i++;
            continue;
        }
        if (/[A-Za-z]/.test(ch)) {
            const prev = i > 0 ? css[i - 1] : undefined;
            let j = i + 1;
            while (j < len && /[A-Za-z0-9_-]/.test(css[j]))
                j++;
            const word = css.slice(i, j).toLowerCase();
            const next = j < len ? css[j] : undefined;
            if ((!prev || !/[.#\w:-]/.test(prev)) && (!next || !/[\w-]/.test(next))) {
                if (DETAILS_CSS_TYPE_SELECTORS.has(word))
                    return true;
                selectorScoped = true;
            }
            i = j;
            continue;
        }
        i++;
    }
    return false;
}
/**
 * 线性判定 CSS 文本（裸 CSS 或包含 `<style>`/`<link>`/`<!-- -->` 的样式片段）是否作用于
 * 纯 `<details>`/`<summary>`/全局根节点（`body`/`html`/`:root`/`*`/`@import`，以及可选 `<link>`）。
 * 准确忽略注释、字符串、声明体与 `.card-body`/`.summary-box`/`--body-text` 等类/变量名，避免误劫持纯折叠块。
 */
export function cssTargetsPlainDetails(cssText, includeLink = false) {
    if (!cssText)
        return false;
    if (!cssText.includes('<'))
        return cssBodyTargetsPlainDetails(cssText);
    let sawStyleTag = false;
    let cursor = 0;
    while (cursor < cssText.length) {
        const open = cssText.indexOf('<', cursor);
        if (open < 0)
            break;
        if (cssText.startsWith('<!--', open)) {
            const end = findHtmlCommentEnd(cssText, open);
            if (end < 0)
                break;
            cursor = end;
            continue;
        }
        const head = parseHtmlTagHead(cssText, open);
        if (!head) {
            cursor = open + 1;
            continue;
        }
        const tagEnd = findHtmlTagEnd(cssText, open);
        if (tagEnd < 0)
            break;
        const lower = head.name.toLowerCase();
        if (!head.closing && lower === 'link') {
            if (includeLink)
                return true;
            cursor = tagEnd;
            continue;
        }
        if (!head.closing && lower === 'style') {
            sawStyleTag = true;
            let closePos = tagEnd;
            let closeStart = cssText.length;
            let closeEnd = cssText.length;
            while (closePos < cssText.length) {
                const lt = cssText.indexOf('<', closePos);
                if (lt < 0)
                    break;
                const closeHead = parseHtmlTagHead(cssText, lt);
                if (closeHead?.closing && closeHead.name.toLowerCase() === 'style') {
                    const end = findHtmlTagEnd(cssText, lt);
                    closeStart = lt;
                    closeEnd = end > 0 ? end : cssText.length;
                    break;
                }
                closePos = lt + 1;
            }
            if (cssBodyTargetsPlainDetails(cssText.slice(tagEnd, closeStart)))
                return true;
            cursor = closeEnd;
            continue;
        }
        cursor = tagEnd;
    }
    return sawStyleTag ? false : cssBodyTargetsPlainDetails(cssText);
}
const SUMMARY_NAMED_ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: '\u00a0',
    ensp: '\u2002',
    emsp: '\u2003',
    thinsp: '\u2009',
    mdash: '\u2014',
    ndash: '\u2013',
    hellip: '\u2026',
    bull: '\u2022',
    middot: '\u00b7',
    lsquo: '\u2018',
    rsquo: '\u2019',
    ldquo: '\u201c',
    rdquo: '\u201d',
    laquo: '\u00ab',
    raquo: '\u00bb',
    times: '\u00d7',
    divide: '\u00f7',
    plusmn: '\u00b1',
    minus: '\u2212',
    ne: '\u2260',
    le: '\u2264',
    ge: '\u2265',
    infin: '\u221e',
    deg: '\u00b0',
    yen: '\u00a5',
    euro: '\u20ac',
    pound: '\u00a3',
    cent: '\u00a2',
    sect: '\u00a7',
    para: '\u00b6',
    copy: '\u00a9',
    reg: '\u00ae',
    trade: '\u2122',
    rarr: '\u2192',
    larr: '\u2190',
    uarr: '\u2191',
    darr: '\u2193',
    harr: '\u2194',
    rArr: '\u21d2',
    lArr: '\u21d0',
    uArr: '\u21d1',
    dArr: '\u21d3',
    hArr: '\u21d4',
    hearts: '\u2665',
    spades: '\u2660',
    clubs: '\u2663',
    diams: '\u2666',
    loz: '\u25ca',
    check: '\u2713',
    cross: '\u2717',
    Cross: '\u2a2f',
    starf: '\u2605',
};
const SUMMARY_CASE_INSENSITIVE_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'copy', 'reg', 'trade']);
export function decodeSummaryEntities(text) {
    if (!text.includes('&'))
        return text;
    return text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (raw, dec, hex, named) => {
        if (named !== undefined) {
            if (Object.hasOwn(SUMMARY_NAMED_ENTITIES, named))
                return SUMMARY_NAMED_ENTITIES[named];
            const lower = named.toLowerCase();
            return SUMMARY_CASE_INSENSITIVE_ENTITIES.has(lower) ? SUMMARY_NAMED_ENTITIES[lower] : raw;
        }
        const codePoint = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
        if (!Number.isSafeInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff)
            return raw;
        if (codePoint >= 0xd800 && codePoint <= 0xdfff)
            return raw;
        if ((codePoint <= 0x1f && codePoint !== 0x09 && codePoint !== 0x0a && codePoint !== 0x0d)
            || (codePoint >= 0x7f && codePoint <= 0x9f)) {
            return raw;
        }
        return String.fromCodePoint(codePoint);
    });
}
export function skipIgnorableHtml(text, start) {
    let cursor = start;
    while (cursor < text.length) {
        while (cursor < text.length && /\s/.test(text[cursor]))
            cursor++;
        if (text.startsWith('<!--', cursor)) {
            const end = findHtmlCommentEnd(text, cursor);
            if (end < 0)
                return null;
            cursor = end;
            continue;
        }
        if (text.startsWith('{{', cursor)) {
            ST_COMMENT_MACRO_Y_RE.lastIndex = cursor;
            if (ST_COMMENT_MACRO_Y_RE.exec(text)) {
                cursor = ST_COMMENT_MACRO_Y_RE.lastIndex;
                continue;
            }
        }
        break;
    }
    return cursor;
}
function indentColumns(line) {
    let columns = 0;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === ' ')
            columns += 1;
        else if (ch === '\t')
            columns += 4 - (columns % 4);
        else
            break;
    }
    return columns;
}
function stripIndentColumns(line, target) {
    if (!/\S/.test(line))
        return '';
    let columns = 0;
    let index = 0;
    while (index < line.length && columns < target) {
        const ch = line[index];
        if (ch === ' ') {
            columns += 1;
            index += 1;
        }
        else if (ch === '\t') {
            const next = columns + (4 - (columns % 4));
            if (next > target)
                return ' '.repeat(next - target) + line.slice(index + 1);
            columns = next;
            index += 1;
        }
        else {
            break;
        }
    }
    return line.slice(index);
}
function isPureCommentLine(trimmed) {
    if (!trimmed.startsWith('<!--'))
        return false;
    let pos = 0;
    while (pos < trimmed.length) {
        while (pos < trimmed.length && (trimmed[pos] === ' ' || trimmed[pos] === '\t'))
            pos++;
        if (pos >= trimmed.length)
            return true;
        if (!trimmed.startsWith('<!--', pos))
            return false;
        const end = findHtmlCommentEnd(trimmed, pos);
        if (end < 0)
            return false;
        pos = end;
    }
    return true;
}
/**
 * 分段自闭合计数机读标签栈：按最新非自闭合帧分段追踪上方 `{ slash: true }` 计数，
 * 使未命中闭标签与直接闭合顶层非自闭合帧均为 O(1)，整体闭合扫描严格均摊 O(n)。
 */
function createPlainMetaStack() {
    const stack = [];
    const nonSlashIndices = [];
    const segmentSlashCounts = [new Map()];
    return {
        items: stack,
        get size() {
            return stack.length;
        },
        push(entry) {
            const idx = stack.length;
            stack.push(entry);
            if (!entry.slash) {
                nonSlashIndices.push(idx);
                segmentSlashCounts.push(new Map());
            }
            else {
                const topMap = segmentSlashCounts[segmentSlashCounts.length - 1];
                topMap.set(entry.name, (topMap.get(entry.name) ?? 0) + 1);
            }
        },
        close(name) {
            const nonSlashTop = nonSlashIndices.length > 0 ? nonSlashIndices[nonSlashIndices.length - 1] : -1;
            const topMap = segmentSlashCounts[segmentSlashCounts.length - 1];
            if ((topMap.get(name) ?? 0) > 0) {
                for (let i = stack.length - 1; i > nonSlashTop; i--) {
                    const entry = stack[i];
                    const prev = topMap.get(entry.name) ?? 0;
                    if (prev <= 1)
                        topMap.delete(entry.name);
                    else
                        topMap.set(entry.name, prev - 1);
                    if (entry.name === name) {
                        stack.length = i;
                        return entry;
                    }
                }
            }
            if (nonSlashTop >= 0 && stack[nonSlashTop].name === name) {
                const matched = stack[nonSlashTop];
                stack.length = nonSlashTop;
                nonSlashIndices.pop();
                segmentSlashCounts.pop();
                return matched;
            }
            return null;
        },
    };
}
/** 判定整行（已去首尾空白）是否仅由单行闭合/自闭合的机读块（及可选注释）组成，全程 O(n)。 */
function isPureDisplayMetaLine(trimmed) {
    if (!trimmed.startsWith('<'))
        return false;
    let pos = 0;
    let sawMeta = false;
    while (pos < trimmed.length) {
        while (pos < trimmed.length && (trimmed[pos] === ' ' || trimmed[pos] === '\t'))
            pos++;
        if (pos >= trimmed.length)
            return sawMeta;
        if (trimmed.startsWith('<!--', pos)) {
            const commentEnd = findHtmlCommentEnd(trimmed, pos);
            if (commentEnd < 0)
                return false;
            pos = commentEnd;
            continue;
        }
        const head = parseHtmlTagHead(trimmed, pos);
        if (!head || head.closing || !isDisplayMetaTagName(head.name))
            return false;
        const tagEnd = findHtmlTagEnd(trimmed, pos);
        if (tagEnd < 0)
            return false;
        sawMeta = true;
        if (isHtml5SelfClosingTag(trimmed, head.headEnd, tagEnd)) {
            pos = tagEnd;
            continue;
        }
        const metaStack = createPlainMetaStack();
        metaStack.push({ name: head.name.toLowerCase(), slash: false });
        let probe = tagEnd;
        while (probe < trimmed.length && metaStack.size > 0) {
            const nextLt = trimmed.indexOf('<', probe);
            if (nextLt < 0)
                return false;
            const innerHead = parseHtmlTagHead(trimmed, nextLt);
            if (!innerHead || !isDisplayMetaTagName(innerHead.name)) {
                probe = nextLt + 1;
                continue;
            }
            const innerEnd = findHtmlTagEnd(trimmed, nextLt);
            if (innerEnd < 0)
                return false;
            const innerLower = innerHead.name.toLowerCase();
            const innerSlash = !innerHead.closing && isHtml5SelfClosingTag(trimmed, innerHead.headEnd, innerEnd);
            if (!innerHead.closing)
                metaStack.push({ name: innerLower, slash: innerSlash });
            else
                metaStack.close(innerLower);
            probe = innerEnd;
        }
        if (metaStack.size > 0)
            return false;
        pos = probe;
    }
    return sawMeta;
}
function isDedentIgnorableLine(line) {
    const trimmed = line.trim();
    if (!trimmed)
        return true;
    if (indentColumns(line) >= 4)
        return false;
    if (isPureCommentLine(trimmed))
        return true;
    if (trimmed.startsWith('<') && (extractStandaloneCustomTagLine(line) !== null || isPureDisplayMetaLine(trimmed))) {
        return true;
    }
    return false;
}
/** 剥离 HTML 缩进习惯产生的公共前导空白，避免被 CommonMark 误识别为四空格缩进代码块；支持裁剪行内续接首行前导空白与忽略 0–3 列注释/伪标签/单行机读块。 */
export function dedentCommonIndent(text, skipFirstLine = false) {
    if (!text)
        return text;
    const lines = [];
    const lineBreak = /\r?\n/g;
    let start = 0;
    let minIndent = Number.POSITIVE_INFINITY;
    let lineIndex = 0;
    const considerLine = (line, idx) => {
        if (skipFirstLine && idx === 0)
            return;
        if (!/\S/.test(line) || isDedentIgnorableLine(line))
            return;
        minIndent = Math.min(minIndent, indentColumns(line));
    };
    for (let match = lineBreak.exec(text); match; match = lineBreak.exec(text)) {
        const line = text.slice(start, match.index);
        lines.push({ text: line, breakText: match[0] });
        considerLine(line, lineIndex++);
        start = lineBreak.lastIndex;
    }
    const tail = text.slice(start);
    lines.push({ text: tail, breakText: '' });
    considerLine(tail, lineIndex);
    const stripFirst = skipFirstLine && lines.length > 0 && (lines[0].text[0] === ' ' || lines[0].text[0] === '\t');
    const hasDedent = Number.isFinite(minIndent) && minIndent > 0;
    if (!hasDedent && !stripFirst)
        return text;
    return lines.map((line, idx) => {
        if (skipFirstLine && idx === 0)
            return trimLeadingHorizontalSpaces(line.text) + line.breakText;
        return (hasDedent ? stripIndentColumns(line.text, minIndent) : line.text) + line.breakText;
    }).join('');
}
export function isAutolinkToken(token) {
    if (EMAIL_AUTOLINK_RE.test(token))
        return true;
    if (!/\s/.test(token)) {
        const uri = URI_AUTOLINK_RE.exec(token);
        if (uri && AUTOLINK_SCHEMES.has(uri[1].toLowerCase()))
            return true;
    }
    return false;
}
function splitGfmPipeCells(trimmed) {
    if (!trimmed || !trimmed.includes('|'))
        return null;
    const pipes = [];
    let slashes = 0;
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === '\\') {
            slashes++;
            continue;
        }
        if (ch === '|' && slashes % 2 === 0)
            pipes.push(i);
        slashes = 0;
    }
    if (pipes.length === 0)
        return null;
    const start = pipes[0] === 0 ? 1 : 0;
    const lastPipe = pipes[pipes.length - 1];
    const end = lastPipe === trimmed.length - 1 && lastPipe >= start ? trimmed.length - 1 : trimmed.length;
    const cells = [];
    let cellStart = start;
    for (const pipe of pipes) {
        if (pipe < start || pipe >= end)
            continue;
        cells.push(trimmed.slice(cellStart, pipe).trim());
        cellStart = pipe + 1;
    }
    cells.push(trimmed.slice(cellStart, end).trim());
    return cells;
}
function isGfmTableStart(headerTrimmed, delimTrimmed) {
    if (!headerTrimmed.includes('|') || !delimTrimmed.includes('-'))
        return false;
    const delimCells = splitGfmPipeCells(delimTrimmed);
    if (!delimCells || delimCells.length === 0 || !delimCells.every(cell => /^:?-{1,}:?$/.test(cell)))
        return false;
    const headerCells = splitGfmPipeCells(headerTrimmed);
    return headerCells !== null && headerCells.length === delimCells.length;
}
function lineBoundsAt(text, lineStart) {
    let end = lineStart;
    while (end < text.length) {
        const ch = text[end];
        if (ch === '\r') {
            return { end, next: text[end + 1] === '\n' ? end + 2 : end + 1 };
        }
        if (ch === '\n') {
            return { end, next: end + 1 };
        }
        end++;
    }
    return { end, next: text.length };
}
/**
 * 识别未闭合 `<summary>` 后可无歧义作为正文起点的行边界：
 * 空行、独立 `<br>` 间隔行、代码围栏、标题/列表/引用/分隔线/GFM 表格，
 * 嵌套纯 `<details>`、`<hr>`、机读块、独立行自定义伪标签，
 * 以及仅在已有可见摘要后触发的粗体小标题/中文括号标题/Unicode 分隔线/CJK 列表（`'soft-block'`）。
 * 普通纯文本续行返回 `null`，保持无空行纯文本回退 iframe 的保守契约。
 */
function classifyBodyStartLine(text, lineStart, lineEnd, nextLineStart) {
    const trimmed = text.slice(lineStart, lineEnd).trim();
    if (!trimmed)
        return { kind: 'blank', bodyStart: nextLineStart };
    if (STANDALONE_BR_LINE_RE.test(trimmed))
        return { kind: 'br-line', bodyStart: nextLineStart };
    if (LEADING_BR_LINE_RE.test(trimmed))
        return { kind: 'block', bodyStart: lineStart };
    if (FENCE_OPEN_LINE_RE.test(trimmed))
        return { kind: 'fence', bodyStart: lineStart };
    if (UNORDERED_LIST_LINE_RE.test(trimmed)) {
        // 无摘要文本且无前导空行时，单行装饰短横线标题（如 `- 请选择出生地 -`）延后由调用方结合下一行判断；
        // 紧跟另一列表项则确认为真正无序列表。
        if (nextLineStart < text.length) {
            const nextBounds = lineBoundsAt(text, nextLineStart);
            const nextTrimmed = text.slice(nextLineStart, nextBounds.end).trim();
            if (UNORDERED_LIST_LINE_RE.test(nextTrimmed))
                return { kind: 'block', bodyStart: lineStart };
        }
        return { kind: 'soft-list', bodyStart: lineStart };
    }
    if (HEADING_LINE_RE.test(trimmed)
        || ORDERED_LIST_LINE_RE.test(trimmed)
        || trimmed.startsWith('>')
        || THEMATIC_BREAK_LINE_RE.test(trimmed)
        || DETAILS_OPEN_LINE_RE.test(trimmed)
        || HR_OPEN_LINE_RE.test(trimmed)) {
        return { kind: 'block', bodyStart: lineStart };
    }
    if (trimmed.startsWith('<')) {
        const head = TAG_OPEN_HEAD_RE.exec(trimmed);
        if (head && isDisplayMetaTagName(head[1]))
            return { kind: 'block', bodyStart: lineStart };
        if (!hasEventHandlerAttr(trimmed)) {
            const standalone = extractStandaloneCustomTagLine(trimmed);
            if (standalone && standalone.names.every(name => !CUSTOM_ELEMENT_NAME_RE.test(name))) {
                return { kind: 'block', bodyStart: lineStart };
            }
        }
    }
    if (trimmed.includes('|') && nextLineStart < text.length) {
        const nextBounds = lineBoundsAt(text, nextLineStart);
        const nextTrimmed = text.slice(nextLineStart, nextBounds.end).trim();
        if (isGfmTableStart(trimmed, nextTrimmed))
            return { kind: 'block', bodyStart: lineStart };
    }
    if (SOFT_BOLD_HEADER_RE.test(trimmed)
        || SOFT_NOSPACE_HEADING_RE.test(trimmed)
        || SOFT_CJK_BRACKET_RE.test(trimmed)
        || SOFT_UNICODE_DIVIDER_RE.test(trimmed)
        || SOFT_CJK_LIST_RE.test(trimmed)) {
        return { kind: 'soft-block', bodyStart: lineStart };
    }
    return null;
}
function isLineLeadingHtmlOpen(text, lineStart, lineEnd) {
    let pos = lineStart;
    while (pos < lineEnd && (text[pos] === ' ' || text[pos] === '\t'))
        pos++;
    if (pos >= lineEnd || text[pos] !== '<')
        return false;
    if (text.startsWith('<!--', pos))
        return false;
    if (text.startsWith('<!', pos) || text.startsWith('<?', pos))
        return true;
    AUTOLINK_CANDIDATE_RE.lastIndex = pos;
    const auto = AUTOLINK_CANDIDATE_RE.exec(text);
    if (auto && isAutolinkToken(auto[0]))
        return false;
    const head = parseHtmlTagHead(text, pos, lineEnd);
    if (!head)
        return false;
    if (isKnownHtmlElementName(head.name) || isDisplayMetaTagName(head.name) || CUSTOM_ELEMENT_NAME_RE.test(head.name)) {
        const tagEnd = findHtmlTagEnd(text, pos, lineEnd);
        if (tagEnd > 0 && isMultiWordPseudoTagToken(text.slice(pos, tagEnd)))
            return false;
        return true;
    }
    return false;
}
/** 在单行摘要内按配对反引号保护行内代码，剥离代码外的 ST 注释宏 `{{// ...}}`。 */
function stripSummaryCommentMacros(raw) {
    if (!raw.includes('{{'))
        return raw;
    if (!raw.includes('`'))
        return raw.replace(ST_COMMENT_MACRO_RE, '');
    const code = markdownCodeScanner(raw);
    const out = [];
    let cursor = 0;
    const re = /`+/g;
    for (let m = re.exec(raw); m; m = re.exec(raw)) {
        const end = code.inlineEnd(m.index);
        if (end === null)
            continue;
        if (m.index > cursor)
            out.push(raw.slice(cursor, m.index).replace(ST_COMMENT_MACRO_RE, ''));
        out.push(raw.slice(m.index, end));
        cursor = end;
        re.lastIndex = end;
    }
    if (cursor < raw.length)
        out.push(raw.slice(cursor).replace(ST_COMMENT_MACRO_RE, ''));
    return out.join('');
}
function parseFenceOpenLine(line) {
    const m = /^((?:[ \t]*>[ \t]?)*)[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m)
        return null;
    const prefix = m[1];
    const marker = m[2];
    const info = m[3];
    if (marker[0] === '`' && info.includes('`'))
        return null;
    let quoteDepth = 0;
    for (let i = 0; i < prefix.length; i++)
        if (prefix[i] === '>')
            quoteDepth++;
    return { quoteDepth, markerChar: marker[0], markerLen: marker.length };
}
function wrapMarkdownCodeSpan(content, countSource = content) {
    let maxRun = 0;
    let cur = 0;
    for (let i = 0; i < countSource.length; i++) {
        if (countSource[i] === '`') {
            if (++cur > maxRun)
                maxRun = cur;
        }
        else {
            cur = 0;
        }
    }
    const fence = '`'.repeat(maxRun + 1);
    const needsPad = countSource.startsWith('`') || countSource.endsWith('`')
        || (countSource.startsWith(' ') && countSource.endsWith(' ') && /[^ ]/.test(countSource));
    return needsPad ? `${fence} ${content} ${fence}` : `${fence}${content}${fence}`;
}
function formatSummaryInlineTag(tag, inner) {
    if (tag === 'rp')
        return '';
    if (tag === 'rt') {
        const trimmed = inner.trim();
        return trimmed ? `(${trimmed})` : '';
    }
    if (tag === 'ruby' || tag === 'rb' || tag === 'u' || tag === 'small' || tag === 'mark')
        return inner;
    if (tag === 'code')
        return inner ? wrapMarkdownCodeSpan(inner, decodeSummaryEntities(inner)) : '';
    const trimmed = inner.trim();
    if (!trimmed)
        return inner;
    const leadLen = inner.length - inner.trimStart().length;
    const trailLen = inner.length - inner.trimEnd().length;
    const lead = leadLen > 0 ? inner.slice(0, leadLen) : '';
    const trail = trailLen > 0 ? inner.slice(inner.length - trailLen) : '';
    const core = inner.slice(leadLen, inner.length - trailLen);
    const marker = (tag === 'b' || tag === 'strong') ? '**' : (tag === 'i' || tag === 'em') ? '*' : '~~';
    return lead + marker + core + marker + trail;
}
const isZeroWidthChar = (ch) => ch === '\u200b' || ch === '\u200c' || ch === '\u200d' || ch === '\u2060' || ch === '\ufeff';
/**
 * 扫描 `<summary>` 内容：
 * - 正常闭合 `<summary>…</summary>` 放行闭合注释、自动链接、行内代码、安全泛型与严格无属性平衡内联格式标签，并剥离 `{{// ...}}`；
 * - 未闭合 `<summary>`（#31）在首个空行、独立/行尾 `<br>`、闭合拼写纠错或无歧义正文块起点切分摘要与正文；
 * - 全部行内代码预索引与围栏闭合探测均按段单趟推进，保证 O(n) 且绝不跨 `<details>`/围栏/HTML 块窃取 `</summary>`。
 */
export function scanPlainSummary(text, summaryStart) {
    const re = new RegExp(SUMMARY_SCAN_RE.source, SUMMARY_SCAN_RE.flags);
    re.lastIndex = summaryStart;
    const scanTagEnd = createHtmlTagEndScanner(text, text.length, false, summaryStart);
    const chunks = [];
    let chunkStart = summaryStart;
    const inlineStack = [];
    let fallbackSplit = null;
    let leadingEmptySplit = null;
    let sawCodeSummaryCloseAfterFallback = false;
    // 单调增量追踪 `summaryStart..at` 是否已出现非空白/非零宽/非 `{{// ...}}` 可见摘要字符，杜绝多空行下重复回扫 O(N^2)。
    let summaryHasVisibleText = false;
    let visibleCheckedPos = summaryStart;
    const appendSummarySlice = (slice) => {
        if (!slice)
            return;
        if (inlineStack.length > 0)
            inlineStack[inlineStack.length - 1].parts.push(slice);
        else
            chunks.push(slice);
    };
    const flushSummaryTextBefore = (endPos) => {
        const tail = endPos > chunkStart ? text.slice(chunkStart, endPos) : '';
        return (chunks.length > 0 ? chunks.join('') : '') + tail;
    };
    const hasVisibleSummaryBefore = (endPos) => {
        if (summaryHasVisibleText)
            return true;
        let p = Math.max(visibleCheckedPos, chunkStart);
        while (p < endPos) {
            const ch = text[p];
            if (isHtmlSpace(ch) || isZeroWidthChar(ch)) {
                p++;
                continue;
            }
            if (ch === '{' && text[p + 1] === '{') {
                let q = p + 2;
                while (q < text.length && isHtmlSpace(text[q]))
                    q++;
                if (text[q] === '/' && text[q + 1] === '/') {
                    let r = q + 2;
                    while (r < text.length && text[r] !== '{' && text[r] !== '}')
                        r++;
                    if (r + 1 < text.length && text[r] === '}' && text[r + 1] === '}') {
                        const macroEnd = r + 2;
                        if (macroEnd <= endPos) {
                            p = macroEnd;
                            continue;
                        }
                        // 跨越多行的注释宏尚未到达闭合处：保持 `visibleCheckedPos` 在宏起点，待后续行继续确认。
                        visibleCheckedPos = p;
                        return false;
                    }
                }
            }
            summaryHasVisibleText = true;
            visibleCheckedPos = endPos;
            return true;
        }
        visibleCheckedPos = endPos;
        return false;
    };
    // 按模式惰性单趟建立行内代码结束位置索引（类似 markdownCodeScanner），彻底消除 O(N√N) 按宽度重扫。
    const beforeInlineEnds = new Map();
    let beforeIndexedUntil = summaryStart;
    const afterInlineSpans = new Map();
    let afterIndexedUntil = summaryStart;
    const unclosedFenceCache = new Map();
    const buildResult = (rawSummary, bodyStart) => {
        const consumed = text.slice(summaryStart, bodyStart);
        const macroStripped = stripSummaryCommentMacros(rawSummary);
        const decoded = decodeSummaryEntities(macroStripped).trim();
        const visible = decoded.replace(ZERO_WIDTH_CHARS_RE, '').trim();
        return {
            summary: visible ? decoded : '',
            bodyStart,
            hasCodeSyntax: rawSummary.includes('`') || rawSummary.includes('~~~') || consumed.includes('`') || consumed.includes('~~~'),
        };
    };
    const indexInlineSegment = (startPos, mode) => {
        const waiting = new Map();
        let summaryCloseCount = 0;
        let curLine = 0;
        let lineSawDetailsOpen = false;
        let pos = startPos;
        while (pos < text.length) {
            const ch = text[pos];
            if (ch === '\r' || ch === '\n') {
                const nlEnd = ch === '\r' && text[pos + 1] === '\n' ? pos + 2 : pos + 1;
                if (lineSawDetailsOpen) {
                    waiting.clear();
                    lineSawDetailsOpen = false;
                }
                curLine++;
                const nextBounds = lineBoundsAt(text, nlEnd);
                if (classifyBodyStartLine(text, nlEnd, nextBounds.end, nextBounds.next) !== null
                    || isLineLeadingHtmlOpen(text, nlEnd, nextBounds.end)) {
                    pos = nlEnd;
                    break;
                }
                pos = nlEnd;
                continue;
            }
            if (ch === '<') {
                if (text.startsWith('<!--', pos)) {
                    const commentEnd = findHtmlCommentEnd(text, pos);
                    if (commentEnd < 0) {
                        pos = text.length;
                        break;
                    }
                    pos = commentEnd;
                    continue;
                }
                DETAILS_CLOSE_Y_RE.lastIndex = pos;
                if (DETAILS_CLOSE_Y_RE.exec(text)) {
                    pos = DETAILS_CLOSE_Y_RE.lastIndex;
                    break;
                }
                SUMMARY_HEAD_Y_RE.lastIndex = pos;
                if (SUMMARY_HEAD_Y_RE.exec(text)) {
                    pos = SUMMARY_HEAD_Y_RE.lastIndex;
                    break;
                }
                DETAILS_OPEN_HEAD_Y_RE.lastIndex = pos;
                if (DETAILS_OPEN_HEAD_Y_RE.exec(text)) {
                    // 闭合摘要同行行内代码包含 `<details>`（如 `<summary>用 `<details>` 开头</summary>`）时允许配对至同行反引号，
                    // 但绝不跨行、绝不跨 `<summary>`/`</details>`，且仅当同行后方确有 `</summary>` 时生效。
                    if (mode === 'before' && waiting.size > 0) {
                        const lb = lineBoundsAt(text, DETAILS_OPEN_HEAD_Y_RE.lastIndex);
                        const restOfLine = text.slice(DETAILS_OPEN_HEAD_Y_RE.lastIndex, lb.end);
                        const closeM = /<\/summary\s*\/?>/i.exec(restOfLine);
                        if (closeM && !/<summary(?=[\t\n\f\r />])|<\/details\s*>/i.test(restOfLine.slice(0, closeM.index))) {
                            lineSawDetailsOpen = true;
                            for (const list of waiting.values()) {
                                for (const item of list)
                                    item.crossedDetailsOpen = true;
                            }
                            pos = DETAILS_OPEN_HEAD_Y_RE.lastIndex;
                            continue;
                        }
                    }
                    pos = DETAILS_OPEN_HEAD_Y_RE.lastIndex;
                    break;
                }
                SUMMARY_CLOSE_RE.lastIndex = pos;
                if (SUMMARY_CLOSE_RE.exec(text)) {
                    if (mode === 'before') {
                        pos = SUMMARY_CLOSE_RE.lastIndex;
                        break;
                    }
                    summaryCloseCount++;
                    pos = SUMMARY_CLOSE_RE.lastIndex;
                    continue;
                }
                pos++;
                continue;
            }
            if (ch === '`') {
                let runEnd = pos + 1;
                while (runEnd < text.length && text[runEnd] === '`')
                    runEnd++;
                const runLen = runEnd - pos;
                const pending = waiting.get(runLen);
                if (pending) {
                    for (const opener of pending) {
                        if (mode === 'before') {
                            if (!opener.crossedDetailsOpen || opener.line === curLine) {
                                beforeInlineEnds.set(opener.at, runEnd);
                            }
                        }
                        else {
                            afterInlineSpans.set(opener.at, { end: runEnd, sawSummaryClose: summaryCloseCount > opener.closeCount });
                        }
                    }
                    waiting.delete(runLen);
                }
                let slashes = 0;
                for (let i = pos - 1; i >= summaryStart && text[i] === '\\'; i--)
                    slashes++;
                const width = runLen - (slashes % 2);
                if (width > 0) {
                    const list = waiting.get(width) ?? [];
                    list.push({ at: pos, closeCount: summaryCloseCount, line: curLine, crossedDetailsOpen: false });
                    waiting.set(width, list);
                }
                pos = runEnd;
                continue;
            }
            pos++;
        }
        if (mode === 'before')
            beforeIndexedUntil = Math.max(beforeIndexedUntil, pos);
        else
            afterIndexedUntil = Math.max(afterIndexedUntil, pos);
    };
    const lookupInlineBefore = (at) => {
        if (at >= beforeIndexedUntil)
            indexInlineSegment(at, 'before');
        return beforeInlineEnds.get(at) ?? null;
    };
    const lookupInlineAfter = (at) => {
        if (at >= afterIndexedUntil)
            indexInlineSegment(at, 'after');
        return afterInlineSpans.get(at) ?? null;
    };
    /** 判定 `lineStart..lineEnd` 是否存在在当前 `</details>` 前闭合的匹配围栏，避免把未闭合装饰波浪线（如 `~~~ 妖精契约 ~~~`）误判为代码围栏。 */
    const hasClosingFenceBeforeDetailsEnd = (lineStart, lineEnd, nextLineStart) => {
        const parsed = parseFenceOpenLine(text.slice(lineStart, lineEnd));
        if (!parsed)
            return false;
        const key = `${parsed.quoteDepth}:${parsed.markerChar}`;
        const cached = unclosedFenceCache.get(key);
        if (cached && lineStart >= cached.fromPos && lineStart < cached.untilPos && parsed.markerLen >= cached.minLen) {
            return false;
        }
        let pos = nextLineStart;
        let sawDetailsClose = false;
        while (pos < text.length) {
            const b = lineBoundsAt(text, pos);
            const line = text.slice(pos, b.end);
            let quoteCount = 0;
            let restIdx = 0;
            while (quoteCount < parsed.quoteDepth) {
                const qm = /^ {0,3}>[ \t]?/.exec(line.slice(restIdx));
                if (!qm)
                    break;
                restIdx += qm[0].length;
                quoteCount++;
            }
            if (quoteCount < parsed.quoteDepth) {
                unclosedFenceCache.set(key, { fromPos: lineStart, minLen: parsed.markerLen, untilPos: pos });
                return false;
            }
            const inner = line.slice(restIdx).trim();
            if (inner.length >= parsed.markerLen && inner[0] === parsed.markerChar) {
                let k = 0;
                while (k < inner.length && inner[k] === parsed.markerChar)
                    k++;
                if (k === inner.length)
                    return true;
            }
            // 跨过 `</details>` 且其后出现其它标签属于攻击/越界闭合边界，不能作为合法闭合围栏。
            if (!sawDetailsClose && inner.toLowerCase().includes('</details')) {
                let probe = pos;
                while (probe < b.end) {
                    const lt = text.indexOf('<', probe);
                    if (lt < 0 || lt >= b.end)
                        break;
                    DETAILS_CLOSE_Y_RE.lastIndex = lt;
                    if (DETAILS_CLOSE_Y_RE.exec(text)) {
                        sawDetailsClose = true;
                        // 若该行 `</details>` 后面没有其它标签且紧接闭合围栏，仍允许后续正文安全校验处理；但若有额外标签则直接拒判。
                        const afterClose = text.slice(DETAILS_CLOSE_Y_RE.lastIndex, b.end);
                        if (afterClose.includes('<')) {
                            unclosedFenceCache.set(key, { fromPos: lineStart, minLen: parsed.markerLen, untilPos: b.next });
                            return false;
                        }
                        break;
                    }
                    probe = lt + 1;
                }
            }
            else if (sawDetailsClose && inner.includes('<')) {
                unclosedFenceCache.set(key, { fromPos: lineStart, minLen: parsed.markerLen, untilPos: b.next });
                return false;
            }
            pos = b.next;
        }
        unclosedFenceCache.set(key, { fromPos: lineStart, minLen: parsed.markerLen, untilPos: text.length });
        return false;
    };
    for (let match = re.exec(text); match; match = re.exec(text)) {
        const raw = match[0];
        const at = match.index;
        if (raw[0] === '\r' || raw[0] === '\n') {
            const lineStart = re.lastIndex;
            const bounds = lineBoundsAt(text, lineStart);
            const classified = classifyBodyStartLine(text, lineStart, bounds.end, bounds.next);
            if (!classified)
                continue;
            if (classified.kind === 'fence') {
                // 仅当存在匹配的闭合围栏时才视为真正围栏代码块，避免误伤 `<summary>\n~~~ 装饰标题 ~~~\n</summary>`。
                if (!hasClosingFenceBeforeDetailsEnd(lineStart, bounds.end, bounds.next))
                    continue;
                if (fallbackSplit)
                    return buildResult(fallbackSplit.rawSummary, fallbackSplit.bodyStart);
                if (inlineStack.length > 0)
                    return null;
                const hasSummaryText = hasVisibleSummaryBefore(at);
                const rawBefore = hasSummaryText ? flushSummaryTextBefore(at) : '';
                return buildResult(rawBefore, classified.bodyStart);
            }
            if (fallbackSplit || inlineStack.length > 0)
                continue;
            const hasSummaryText = hasVisibleSummaryBefore(at);
            if (classified.kind === 'blank' || classified.kind === 'br-line') {
                if (hasSummaryText) {
                    fallbackSplit = { rawSummary: flushSummaryTextBefore(at), bodyStart: classified.bodyStart };
                }
                else if (!leadingEmptySplit) {
                    leadingEmptySplit = { rawSummary: '', bodyStart: classified.bodyStart };
                }
                continue;
            }
            if (classified.kind === 'soft-list') {
                if (hasSummaryText) {
                    fallbackSplit = { rawSummary: flushSummaryTextBefore(at), bodyStart: classified.bodyStart };
                }
                else if (leadingEmptySplit) {
                    fallbackSplit = { rawSummary: '', bodyStart: classified.bodyStart };
                }
                continue;
            }
            if (classified.kind === 'soft-block') {
                if (hasSummaryText) {
                    fallbackSplit = { rawSummary: flushSummaryTextBefore(at), bodyStart: classified.bodyStart };
                }
                continue;
            }
            // classified.kind === 'block'（标题、有序列表、连续无序列表、引用、分隔线、嵌套 details、<hr>、表格、伪标签等无歧义正文块起点）
            const rawBefore = hasSummaryText ? flushSummaryTextBefore(at) : '';
            fallbackSplit = { rawSummary: rawBefore, bodyStart: classified.bodyStart };
            continue;
        }
        if (raw[0] === '`') {
            const activeSplit = fallbackSplit ?? leadingEmptySplit;
            if (!activeSplit) {
                const codeEnd = lookupInlineBefore(at);
                if (codeEnd !== null)
                    re.lastIndex = codeEnd;
            }
            else {
                const codeSpan = lookupInlineAfter(at);
                if (codeSpan !== null) {
                    re.lastIndex = codeSpan.end;
                    if (codeSpan.sawSummaryClose)
                        sawCodeSummaryCloseAfterFallback = true;
                }
            }
            continue;
        }
        // raw === '<'
        SUMMARY_CLOSE_RE.lastIndex = at;
        if (SUMMARY_CLOSE_RE.exec(text)) {
            const activeSplit = fallbackSplit ?? leadingEmptySplit;
            // 候选正文行内代码里已出现过 `</summary>`：浏览器实际会提前闭合，不再跨过它认领后续 `</summary>`。
            if (sawCodeSummaryCloseAfterFallback && activeSplit) {
                return buildResult(activeSplit.rawSummary, activeSplit.bodyStart);
            }
            if (inlineStack.length > 0)
                return activeSplit ? buildResult(activeSplit.rawSummary, activeSplit.bodyStart) : null;
            return buildResult(flushSummaryTextBefore(at), SUMMARY_CLOSE_RE.lastIndex);
        }
        if (text.startsWith('<!--', at)) {
            const commentEnd = findHtmlCommentEnd(text, at);
            if (commentEnd < 0)
                return null;
            if (!fallbackSplit)
                hasVisibleSummaryBefore(at);
            if (at > chunkStart)
                appendSummarySlice(text.slice(chunkStart, at));
            chunkStart = commentEnd;
            visibleCheckedPos = Math.max(visibleCheckedPos, commentEnd);
            re.lastIndex = commentEnd;
            continue;
        }
        AUTOLINK_CANDIDATE_RE.lastIndex = at;
        const autolink = AUTOLINK_CANDIDATE_RE.exec(text);
        if (autolink && isAutolinkToken(autolink[0])) {
            re.lastIndex = AUTOLINK_CANDIDATE_RE.lastIndex;
            continue;
        }
        if (!fallbackSplit && inlineStack.length === 0) {
            // 常见手误：`< /summary>` 或 1 字符拼错 `</summery>`/`</sumary>`/`</summay>`（仅在已有可见摘要时认领）。
            SUMMARY_CLOSE_TYPO_Y_RE.lastIndex = at;
            if (SUMMARY_CLOSE_TYPO_Y_RE.exec(text)) {
                if (hasVisibleSummaryBefore(at)) {
                    return buildResult(flushSummaryTextBefore(at), SUMMARY_CLOSE_TYPO_Y_RE.lastIndex);
                }
            }
            // 未闭合摘要行尾直接跟无属性 `<br>`/`<br/>`/`</br>` 后换行时，按摘要与正文的分界处理；
            // 若后文存在真正的 `</summary>`，仍会留给正文阶段拦截并回退 iframe。
            BR_PLAIN_RE.lastIndex = at;
            if (BR_PLAIN_RE.exec(text)) {
                BR_TRAILING_EOL_Y_RE.lastIndex = BR_PLAIN_RE.lastIndex;
                if (BR_TRAILING_EOL_Y_RE.exec(text)) {
                    const hasText = hasVisibleSummaryBefore(at);
                    const rawBefore = hasText ? flushSummaryTextBefore(at) : '';
                    return buildResult(rawBefore, BR_TRAILING_EOL_Y_RE.lastIndex);
                }
            }
            // 常见手误：摘要行尾把 `</summary>` 漏写斜杠写成 `<summary>`（紧跟换行，无属性）；
            // 若后文仍有真实 `</summary>` 或重复 `<summary>`，仍由正文阶段拦截回退 iframe。
            SUMMARY_OPEN_RE.lastIndex = at;
            if (SUMMARY_OPEN_RE.exec(text)) {
                SUMMARY_TYPO_EOL_Y_RE.lastIndex = SUMMARY_OPEN_RE.lastIndex;
                if (SUMMARY_TYPO_EOL_Y_RE.exec(text)) {
                    if (hasVisibleSummaryBefore(at)) {
                        return buildResult(flushSummaryTextBefore(at), SUMMARY_TYPO_EOL_Y_RE.lastIndex);
                    }
                }
            }
        }
        const nextChar = text[at + 1];
        if (!nextChar || !/[!?/A-Za-z]/.test(nextChar))
            continue;
        // Ruling A：严格无属性的平衡内联格式标签（`<b>`/`<strong>`/`<i>`/`<em>`/`<s>`/`<del>`/`<strike>`/`<code>`/`<u>`/`<small>`/`<mark>`/`<ruby>`/`<rb>`/`<rt>`/`<rp>`），
        // 任意属性、自闭合、越界嵌套（>16）或未闭合栈均 fail-closed 回退 `null` / `fallbackSplit`。
        const inlineHead = parseHtmlTagHead(text, at);
        if (inlineHead && SUMMARY_SAFE_INLINE_TAGS.has(inlineHead.name.toLowerCase())) {
            const lowerTag = inlineHead.name.toLowerCase();
            const tagEnd = scanTagEnd(inlineHead.headEnd);
            const isRubyChild = lowerTag === 'rb' || lowerTag === 'rt' || lowerTag === 'rp';
            const inCodeFrame = inlineStack.length > 0 && inlineStack[inlineStack.length - 1].tag === 'code';
            if (tagEnd > 0 && !isHtml5SelfClosingTag(text, inlineHead.headEnd, tagEnd)
                && text.slice(inlineHead.headEnd, tagEnd - 1).trim().length === 0) {
                if (!inlineHead.closing) {
                    const rubyOk = !isRubyChild || inlineStack.some(frame => frame.tag === 'ruby');
                    if (!inCodeFrame && rubyOk && inlineStack.length < 16) {
                        if (!fallbackSplit)
                            hasVisibleSummaryBefore(at);
                        if (at > chunkStart)
                            appendSummarySlice(text.slice(chunkStart, at));
                        inlineStack.push({ tag: lowerTag, parts: [] });
                        chunkStart = tagEnd;
                        visibleCheckedPos = Math.max(visibleCheckedPos, tagEnd);
                        re.lastIndex = tagEnd;
                        continue;
                    }
                }
                else if (inlineStack.length > 0 && inlineStack[inlineStack.length - 1].tag === lowerTag) {
                    if (!fallbackSplit)
                        hasVisibleSummaryBefore(at);
                    if (at > chunkStart)
                        appendSummarySlice(text.slice(chunkStart, at));
                    const frame = inlineStack.pop();
                    const formatted = formatSummaryInlineTag(frame.tag, frame.parts.join(''));
                    if (formatted) {
                        appendSummarySlice(formatted);
                        if (formatted.replace(ZERO_WIDTH_CHARS_RE, '').trim().length > 0)
                            summaryHasVisibleText = true;
                    }
                    chunkStart = tagEnd;
                    visibleCheckedPos = Math.max(visibleCheckedPos, tagEnd);
                    re.lastIndex = tagEnd;
                    continue;
                }
            }
        }
        // 与正文一致：放行紧跟标识符的纯泛型记号（如 `Array<string>`），严禁标准 HTML/机读/自定义/属性/闭合标签；
        // 不再用 `!fallbackSplit` 阻断，避免多行合法闭合 `<summary>` 在空行或列表行后包含 `Array<string>` 时误回退 iframe。
        if (at > summaryStart && /[A-Za-z0-9_$\])]/.test(text[at - 1])) {
            const head = parseHtmlTagHead(text, at);
            if (head && !head.closing && !head.name.includes(':')
                && !isKnownHtmlElementName(head.name) && !isDisplayMetaTagName(head.name)
                && !CUSTOM_ELEMENT_NAME_RE.test(head.name)) {
                const tagEnd = scanTagEnd(head.headEnd);
                if (tagEnd > 0 && text.slice(head.headEnd, tagEnd - 1).trim().length === 0) {
                    re.lastIndex = tagEnd;
                    continue;
                }
            }
        }
        // 命中非允许标签边界：若之前已遇到空行或正文块起点则退化为 #31 未闭合摘要，后续正文仍接受完整安全校验。
        const chosen = fallbackSplit ?? leadingEmptySplit;
        if (chosen)
            return buildResult(chosen.rawSummary, chosen.bodyStart);
        return null;
    }
    return null;
}
function countQuoteDepthStr(line) {
    QUOTE_PREFIX_Y_RE.lastIndex = 0;
    const m = QUOTE_PREFIX_Y_RE.exec(line);
    if (!m)
        return 0;
    let count = 0;
    for (let i = 0; i < m[0].length; i++)
        if (m[0][i] === '>')
            count++;
    return count;
}
function countQuoteDepthAt(text, pos) {
    QUOTE_PREFIX_Y_RE.lastIndex = pos;
    const m = QUOTE_PREFIX_Y_RE.exec(text);
    if (!m)
        return 0;
    let count = 0;
    for (let i = 0; i < m[0].length; i++)
        if (m[0][i] === '>')
            count++;
    return count;
}
function stripQuoteDepthStr(line, depth) {
    let rest = line;
    for (let d = 0; d < depth; d++) {
        const m = /^ {0,3}>[ \t]?/.exec(rest);
        if (!m)
            break;
        rest = rest.slice(m[0].length);
    }
    return rest;
}
/**
 * 剥离包裹整块 `<details>` 的外层引用块前缀（如 `> <details>\n> <summary>...</summary>\n> 正文\n> </details>`）。
 * 支持尾随注释行与行末同层闭合 `> 正文</details>`；绝不误伤正文内部的引用行（如 `#28` 的 `<details>...>契约者: 希尔薇\n</details>`）。
 */
export function unwrapBlockquotedDetails(html) {
    if (!html.includes('>'))
        return html;
    const lines = [];
    const re = /\r?\n/g;
    let start = 0;
    for (let m = re.exec(html); m; m = re.exec(html)) {
        lines.push({ text: html.slice(start, m.index), breakText: m[0] });
        start = re.lastIndex;
    }
    lines.push({ text: html.slice(start), breakText: '' });
    if (lines.length < 2)
        return html;
    let lastNonEmpty = lines.length - 1;
    while (lastNonEmpty >= 0 && !lines[lastNonEmpty].text.trim())
        lastNonEmpty--;
    if (lastNonEmpty < 1)
        return html;
    // 跳过尾随纯 HTML 注释行（如 `> </details>\n> <!-- note -->`），定位实际承载 `</details>` 的闭合行。
    let closeLineIdx = lastNonEmpty;
    while (closeLineIdx >= 1) {
        const raw = lines[closeLineIdx].text;
        const d = countQuoteDepthStr(raw);
        const inner = (d > 0 ? stripQuoteDepthStr(raw, d) : raw).trim();
        if (!inner || isPureCommentLine(inner)) {
            closeLineIdx--;
            continue;
        }
        break;
    }
    if (closeLineIdx < 1)
        return html;
    const closeLine = lines[closeLineIdx].text;
    const depth = countQuoteDepthStr(closeLine);
    if (depth === 0)
        return html;
    // 用单调数值游标跳过闭合行内 `</details>` 后的同层注释，避免反复 `.slice()` 复制，同时精确校验行末 `</details>`。
    const strippedClose = stripQuoteDepthStr(closeLine, depth);
    let closeEnd = strippedClose.length;
    while (closeEnd > 0 && (strippedClose[closeEnd - 1] === ' ' || strippedClose[closeEnd - 1] === '\t'))
        closeEnd--;
    while (closeEnd >= 7 && strippedClose.startsWith('-->', closeEnd - 3)) {
        const open = strippedClose.lastIndexOf('<!--', closeEnd - 3);
        if (open < 0 || findHtmlCommentEnd(strippedClose, open, closeEnd) !== closeEnd)
            break;
        closeEnd = open;
        while (closeEnd > 0 && (strippedClose[closeEnd - 1] === ' ' || strippedClose[closeEnd - 1] === '\t'))
            closeEnd--;
    }
    if (closeEnd === 0 || strippedClose[closeEnd - 1] !== '>')
        return html;
    const lastCloseLt = strippedClose.lastIndexOf('</', closeEnd - 1);
    if (lastCloseLt < 0)
        return html;
    DETAILS_CLOSE_Y_RE.lastIndex = lastCloseLt;
    const closeMatch = DETAILS_CLOSE_Y_RE.exec(strippedClose);
    if (!closeMatch || DETAILS_CLOSE_Y_RE.lastIndex !== closeEnd)
        return html;
    let beforeClose = 0;
    while (beforeClose < lastCloseLt && (strippedClose[beforeClose] === ' ' || strippedClose[beforeClose] === '\t'))
        beforeClose++;
    const isStandaloneClose = beforeClose === lastCloseLt;
    for (let i = 1; i <= lastNonEmpty; i++) {
        const text = lines[i].text;
        if (!text.trim())
            continue;
        if (countQuoteDepthStr(text) < depth)
            return html;
    }
    const firstDepth = countQuoteDepthStr(lines[0].text);
    if (firstDepth > 0 && firstDepth < depth)
        return html;
    // 若闭合行不是独占 `</details>` 且首行未带引用前缀（如 `<details><summary>契约</summary>\n>契约者: 希尔薇</details>`），
    // 仅当内部存在以 `>` 包裹的结构标签行（`<summary`/`<details`/`</details`）时才视为整块引用去壳，绝不误剥正文内引用。
    if (!isStandaloneClose && firstDepth < depth) {
        let hasQuotedStructuralLine = false;
        for (let i = 1; i <= closeLineIdx; i++) {
            const text = lines[i].text;
            if (!text.trim())
                continue;
            const inner = stripQuoteDepthStr(text, depth).trimStart();
            if (/^<(?:summary|\/?details)(?=[\t\n\f\r />])/i.test(inner)) {
                hasQuotedStructuralLine = true;
                break;
            }
        }
        if (!hasQuotedStructuralLine)
            return html;
    }
    return lines.map((line, index) => {
        if (index === 0) {
            return (firstDepth >= depth ? stripQuoteDepthStr(line.text, depth) : line.text) + line.breakText;
        }
        return (line.text.trim() ? stripQuoteDepthStr(line.text, depth) : '') + line.breakText;
    }).join('');
}
/**
 * 检查代码区间是否安全可跳过：
 * - 行内代码要求内部注释闭合且 `<details>`/`</details>` 严格配平且无畸形标签；
 * - 闭合围栏放行内部注释闭合且全部 `<details>`/`</details>` 语法合法的示例（即使含未配对 `<details>` 或 `</details>`），
 *   但一旦出现 `localDepth < 0`（如跨 `</details>` 围栏逃逸攻击），其后禁止出现任何其它 HTML 标签（如 `<script>`/`<details>`）。
 */
function inspectCodeSliceDetailsSafety(text, sliceStart, sliceEnd, isClosedFence) {
    let localDepth = 0;
    let sawUnderflow = false;
    let pos = sliceStart;
    while (pos < sliceEnd) {
        const lt = text.indexOf('<', pos);
        if (lt < 0 || lt >= sliceEnd)
            break;
        if (text.startsWith('<!--', lt)) {
            const commentEnd = findHtmlCommentEnd(text, lt, sliceEnd);
            if (commentEnd < 0)
                return false;
            pos = commentEnd;
            continue;
        }
        const head = parseHtmlTagHead(text, lt, sliceEnd);
        if (!head) {
            if (sawUnderflow && lt + 1 < sliceEnd && /[!?/A-Za-z]/.test(text[lt + 1]))
                return false;
            pos = lt + 1;
            continue;
        }
        const tagEnd = findHtmlTagEnd(text, lt, sliceEnd);
        if (head.name.toLowerCase() === 'details') {
            if (tagEnd < 0)
                return false;
            if (head.closing) {
                DETAILS_CLOSE_Y_RE.lastIndex = lt;
                const closeMatch = DETAILS_CLOSE_Y_RE.exec(text);
                if (!closeMatch || DETAILS_CLOSE_Y_RE.lastIndex !== tagEnd)
                    return false;
                if (--localDepth < 0) {
                    if (!isClosedFence)
                        return false;
                    sawUnderflow = true;
                }
                pos = tagEnd;
                continue;
            }
            if (sawUnderflow)
                return false;
            const selfClosing = isHtml5SelfClosingTag(text, head.headEnd, tagEnd);
            if (selfClosing) {
                if (!isClosedFence)
                    return false;
                pos = tagEnd;
                continue;
            }
            localDepth++;
            pos = tagEnd;
            continue;
        }
        if (sawUnderflow)
            return false;
        pos = tagEnd > 0 ? tagEnd : lt + 1;
    }
    return isClosedFence ? true : localDepth === 0;
}
/**
 * 代码区间仅在不跨越非法未配对 `<details>`/`</details>` HTML 边界且围栏已闭合时才允许跳过，
 * 防止反引号或未闭合围栏跨过 `</details>` 将相邻 `<script>` 或第二个折叠块吞入同一代码块。
 */
function detailsSafeCodeEnd(text, at, code) {
    const fence = code.fence(at);
    let end;
    let isClosedFence = false;
    let contentStart = at;
    let contentEnd;
    if (fence) {
        if (!fence.closed)
            return null;
        end = fence.end;
        isClosedFence = true;
        contentStart = fence.contentStart;
        contentEnd = fence.contentEnd;
    }
    else {
        const inlineEnd = code.inlineEnd(at);
        if (inlineEnd === null)
            return null;
        end = inlineEnd;
        contentEnd = end;
    }
    const hasAngle = text.indexOf('<', contentStart);
    if (hasAngle < 0 || hasAngle >= contentEnd)
        return end;
    return inspectCodeSliceDetailsSafety(text, contentStart, contentEnd, isClosedFence) ? end : null;
}
function findLocalIndentedFence(text, at, lineStart, minBodyIndent, unclosedCache) {
    const bounds = lineBoundsAt(text, lineStart);
    const prefix = text.slice(lineStart, at);
    const quoteDepth = countQuoteDepthStr(prefix);
    const afterQuotes = quoteDepth > 0 ? stripQuoteDepthStr(prefix, quoteDepth) : prefix;
    if (/[^ \t]/.test(afterQuotes))
        return null;
    const indentCols = indentColumns(afterQuotes);
    // 若该行在公共缩进剥离后仍达 4 列（即真正的缩进代码块）则不是围栏；仅放行随 `<details>` 整体缩进的围栏。
    if (indentCols - minBodyIndent > 3)
        return null;
    const markerChar = text[at];
    if (markerChar !== '`' && markerChar !== '~')
        return null;
    let markerEnd = at;
    while (markerEnd < bounds.end && text[markerEnd] === markerChar)
        markerEnd++;
    const markerLen = markerEnd - at;
    if (markerLen < 3)
        return null;
    const info = text.slice(markerEnd, bounds.end);
    if (markerChar === '`' && info.includes('`'))
        return null;
    const cacheKey = `${quoteDepth}:${indentCols}:${markerChar}`;
    const cached = unclosedCache.get(cacheKey);
    if (cached && at >= cached.fromPos && at < cached.untilPos && markerLen >= cached.minLen)
        return null;
    let pos = bounds.next;
    while (pos < text.length) {
        const b = lineBoundsAt(text, pos);
        const line = text.slice(pos, b.end);
        if (quoteDepth > 0 && countQuoteDepthStr(line) < quoteDepth) {
            unclosedCache.set(cacheKey, { fromPos: at, minLen: markerLen, untilPos: pos });
            return null;
        }
        const stripped = quoteDepth > 0 ? stripQuoteDepthStr(line, quoteDepth) : line;
        const closeCols = indentColumns(stripped);
        const closeTrimmed = stripped.trim();
        if (closeCols >= minBodyIndent
            && closeCols - minBodyIndent <= 3
            && closeTrimmed.length >= markerLen
            && closeTrimmed[0] === markerChar) {
            let k = 0;
            while (k < closeTrimmed.length && closeTrimmed[k] === markerChar)
                k++;
            if (k === closeTrimmed.length) {
                return { contentStart: bounds.next, contentEnd: pos, end: b.next };
            }
        }
        pos = b.next;
    }
    unclosedCache.set(cacheKey, { fromPos: at, minLen: markerLen, untilPos: text.length });
    return null;
}
/**
 * 线性匹配当前 `<details>` 的配对 `</details>`；支持独立行内代码隔离（不重建全文 `markdownCodeScanner`）
 * 及随 HTML 整体缩进的 4+ 空格代码围栏，全部 HTML5 属性与注释边界严格 fail-closed。
 */
function findMatchingDetailsClose(text, start, code, options) {
    const isolatedInline = Boolean(options?.isolatedInlineCode);
    const allowIndented = options?.allowIndentedFence ?? true;
    const unclosedFenceCache = new Map();
    // 独立行内代码索引：仅在 summary 含反引号时按段单趟扫描，并在空行/围栏/`</details>` 处截止，保证整体 O(n)。
    const localInlineEnds = new Map();
    let localIndexedUntil = start;
    const indexLocalInlineSegment = (segStart) => {
        const waiting = new Map();
        let pos = segStart;
        while (pos < text.length) {
            const ch = text[pos];
            if (ch === '\r' || ch === '\n') {
                const nlEnd = ch === '\r' && text[pos + 1] === '\n' ? pos + 2 : pos + 1;
                let ws = nlEnd;
                while (ws < text.length && (text[ws] === ' ' || text[ws] === '\t'))
                    ws++;
                if (ws >= text.length || text[ws] === '\r' || text[ws] === '\n') {
                    pos = nlEnd;
                    break;
                }
                pos = nlEnd;
                continue;
            }
            if (ch === '<') {
                if (text.startsWith('<!--', pos)) {
                    const commentEnd = findHtmlCommentEnd(text, pos);
                    if (commentEnd < 0) {
                        pos = text.length;
                        break;
                    }
                    pos = commentEnd;
                    continue;
                }
                DETAILS_CLOSE_Y_RE.lastIndex = pos;
                if (DETAILS_CLOSE_Y_RE.exec(text)) {
                    pos = DETAILS_CLOSE_Y_RE.lastIndex;
                    break;
                }
                pos++;
                continue;
            }
            if (ch === '`') {
                let runEnd = pos + 1;
                while (runEnd < text.length && text[runEnd] === '`')
                    runEnd++;
                const runLen = runEnd - pos;
                const pending = waiting.get(runLen);
                if (pending) {
                    for (const openerAt of pending)
                        localInlineEnds.set(openerAt, runEnd);
                    waiting.delete(runLen);
                }
                let slashes = 0;
                for (let i = pos - 1; i >= start && text[i] === '\\'; i--)
                    slashes++;
                const width = runLen - (slashes % 2);
                if (width > 0) {
                    const list = waiting.get(width) ?? [];
                    list.push(pos);
                    waiting.set(width, list);
                }
                pos = runEnd;
                continue;
            }
            pos++;
        }
        localIndexedUntil = Math.max(localIndexedUntil, pos);
    };
    let depth = 1;
    const tokens = /<|`+|~{3,}/g;
    tokens.lastIndex = start;
    // 单调追踪当前行首、下一个换行符与本 `<details>` 正文已观察到的最小公共缩进（禁止回扫与同单行重复搜索 `\n`）。
    let curLineStart = start;
    let lineIsWhole = start === 0 || text[start - 1] === '\n' || text[start - 1] === '\r';
    let curLineFenceChecked = false;
    let minBodyIndent = Number.POSITIVE_INFINITY;
    let nextNl = text.indexOf('\n', start);
    const advanceIndentTo = (target) => {
        while (nextNl >= 0 && nextNl < target) {
            const lineEnd = nextNl > curLineStart && text[nextNl - 1] === '\r' ? nextNl - 1 : nextNl;
            if (lineIsWhole) {
                const line = text.slice(curLineStart, lineEnd);
                if (/\S/.test(line) && !isDedentIgnorableLine(line)) {
                    minBodyIndent = Math.min(minBodyIndent, indentColumns(line));
                }
            }
            curLineStart = nextNl + 1;
            lineIsWhole = true;
            curLineFenceChecked = false;
            nextNl = text.indexOf('\n', curLineStart);
        }
    };
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        const raw = token[0];
        const at = token.index;
        advanceIndentTo(at);
        if (raw[0] === '`' || raw[0] === '~') {
            let safeEnd = null;
            const fence = code.fence(at);
            if (fence) {
                if (fence.closed) {
                    const hasAngle = text.indexOf('<', fence.contentStart);
                    if (hasAngle < 0 || hasAngle >= fence.contentEnd
                        || inspectCodeSliceDetailsSafety(text, fence.contentStart, fence.contentEnd, true)) {
                        safeEnd = fence.end;
                    }
                }
            }
            else {
                if (allowIndented && lineIsWhole && !curLineFenceChecked && raw.length >= 3) {
                    curLineFenceChecked = true;
                    const lineBounds = lineBoundsAt(text, curLineStart);
                    const effectiveIndent = Number.isFinite(minBodyIndent) ? minBodyIndent : indentColumns(text.slice(curLineStart, lineBounds.end));
                    if (effectiveIndent >= 4) {
                        const localFence = findLocalIndentedFence(text, at, curLineStart, effectiveIndent, unclosedFenceCache);
                        if (localFence) {
                            const hasAngle = text.indexOf('<', localFence.contentStart);
                            if (hasAngle < 0 || hasAngle >= localFence.contentEnd
                                || inspectCodeSliceDetailsSafety(text, localFence.contentStart, localFence.contentEnd, true)) {
                                safeEnd = localFence.end;
                            }
                        }
                    }
                }
                if (safeEnd === null && raw[0] === '`') {
                    let inlineEnd;
                    if (isolatedInline) {
                        if (at >= localIndexedUntil)
                            indexLocalInlineSegment(at);
                        inlineEnd = localInlineEnds.get(at) ?? null;
                    }
                    else {
                        inlineEnd = code.inlineEnd(at);
                    }
                    if (inlineEnd !== null) {
                        const hasAngle = text.indexOf('<', at);
                        if (hasAngle < 0 || hasAngle >= inlineEnd
                            || inspectCodeSliceDetailsSafety(text, at, inlineEnd, false)) {
                            safeEnd = inlineEnd;
                        }
                    }
                }
            }
            if (safeEnd !== null) {
                tokens.lastIndex = safeEnd;
            }
            continue;
        }
        // raw === '<'
        if (text.startsWith('<!--', at)) {
            const commentEnd = findHtmlCommentEnd(text, at);
            if (commentEnd < 0)
                return null;
            tokens.lastIndex = commentEnd;
            continue;
        }
        const head = parseHtmlTagHead(text, at);
        if (!head || head.name.toLowerCase() !== 'details')
            continue;
        const tagEnd = findHtmlTagEnd(text, at);
        if (tagEnd < 0)
            return null;
        if (head.closing) {
            DETAILS_CLOSE_Y_RE.lastIndex = at;
            const closeMatch = DETAILS_CLOSE_Y_RE.exec(text);
            if (!closeMatch || DETAILS_CLOSE_Y_RE.lastIndex !== tagEnd)
                return null;
            if (--depth === 0)
                return { closeStart: at, closeEnd: tagEnd };
            tokens.lastIndex = tagEnd;
            continue;
        }
        if (isHtml5SelfClosingTag(text, head.headEnd, tagEnd))
            return null;
        depth++;
        tokens.lastIndex = tagEnd;
    }
    return null;
}
const CUSTOM_TAG_HEAD_RE = /^<(\/?)([A-Za-z][\w.-]*(?::[A-Za-z0-9_][\w.-]*)?)(?=[ \t\u3000/>])/;
const PROTOCOL_TAG_HEAD_Y_RE = /<(\/?)([A-Za-z][A-Za-z0-9_-]*)(?=[ \t/>])/y;
const MULTI_WORD_FIRST_RE = /^[A-Za-z][\w.-]*(?::[A-Za-z0-9_][\w.-]*)?$/;
const MULTI_WORD_EXTRA_RE = /^[A-Za-z0-9\u4e00-\u9fff][\w.\u4e00-\u9fff-]*$/;
const MULTI_WORD_UPPER_OR_CJK_RE = /^[A-Z\u4e00-\u9fff]/;
const MULTI_WORD_TITLE_CASE_RE = /^[A-Z](?:[a-z]|$)/;
const MULTI_WORD_ALL_CAPS_RE = /^[A-Z]{2,}$/;
const MULTI_WORD_WS_RE = /[ \t\u3000]+/;
const LIST_MARKER_HEAD_Y_RE = /(?:[-+*]|\d{1,9}[.)])(?=[ \t])/y;
/** 在单行内扫描自定义伪标签的结束 `>`，跳过 `="..."`/`='...'` 属性引号内的 `>` 与 `<`。 */
export function scanCustomTagTokenEnd(line, start) {
    if (line[start] !== '<')
        return -1;
    // 0: 无引号且非 `=` 后；1: 无引号且刚经过 `=`(+空白)；2: 双引号内；3: 单引号内
    let state = 0;
    for (let j = start + 1; j < line.length; j++) {
        const ch = line[j];
        if (state === 2) {
            if (ch === '"')
                state = 0;
        }
        else if (state === 3) {
            if (ch === "'")
                state = 0;
        }
        else if (ch === '>') {
            return j;
        }
        else if (ch === '<') {
            return -1;
        }
        else if (ch === '"') {
            state = state === 1 ? 2 : 0;
        }
        else if (ch === "'") {
            state = state === 1 ? 3 : 0;
        }
        else if (ch === '=') {
            state = 1;
        }
        else if (ch !== ' ' && ch !== '\t') {
            state = 0;
        }
    }
    return -1;
}
/**
 * 单行 O(n) 伪标签结束 `>` 扫描器：在普通行上零额外分配，
 * 仅在步数超过 `2 * line.length`（如交替引号 `'<span a="x"b="'.repeat(N) + '"<>'`）时
 * 惰性分配 4 状态 `Uint8Array` 失败记忆表，确保最坏情况严格线性。
 */
export function createCustomTagTokenEndScanner(line) {
    const len = line.length;
    const lastGt = line.lastIndexOf('>');
    let totalSteps = 0;
    let failed = null;
    return (start) => {
        if (start >= lastGt || line[start] !== '<')
            return -1;
        let state = 0;
        let j = start + 1;
        let failAt = -1;
        for (; j < len; j++) {
            if (failed !== null && (failed[j] & (1 << state)) !== 0) {
                failAt = j;
                break;
            }
            totalSteps++;
            const ch = line[j];
            if (state === 2) {
                if (ch === '"')
                    state = 0;
            }
            else if (state === 3) {
                if (ch === "'")
                    state = 0;
            }
            else if (ch === '>') {
                return j;
            }
            else if (ch === '<') {
                failAt = j;
                break;
            }
            else if (ch === '"') {
                state = state === 1 ? 2 : 0;
            }
            else if (ch === "'") {
                state = state === 1 ? 3 : 0;
            }
            else if (ch === '=') {
                state = 1;
            }
            else if (ch !== ' ' && ch !== '\t') {
                state = 0;
            }
        }
        if (failAt < 0)
            failAt = len;
        if (failed === null && totalSteps > len * 2)
            failed = new Uint8Array(len);
        if (failed !== null) {
            let markState = 0;
            for (let k = start + 1; k < failAt; k++) {
                const bit = 1 << markState;
                if ((failed[k] & bit) !== 0)
                    break;
                failed[k] |= bit;
                const ch = line[k];
                if (markState === 2) {
                    if (ch === '"')
                        markState = 0;
                }
                else if (markState === 3) {
                    if (ch === "'")
                        markState = 0;
                }
                else if (ch === '"') {
                    markState = markState === 1 ? 2 : 0;
                }
                else if (ch === "'") {
                    markState = markState === 1 ? 3 : 0;
                }
                else if (ch === '=') {
                    markState = 1;
                }
                else if (ch !== ' ' && ch !== '\t') {
                    markState = 0;
                }
            }
        }
        return -1;
    };
}
/** 严格校验自定义/协议标签尾部是否为合法 HTML 属性串（禁止 `<HP/MP>`、`<x = 1>`、`<You found a sword!>` 等散文误伤）。 */
function isValidTagAttributesTail(tail) {
    let i = 0;
    const len = tail.length;
    while (i < len) {
        while (i < len && (tail[i] === ' ' || tail[i] === '\t'))
            i++;
        if (i >= len)
            return true;
        const nameStart = i;
        if (!/[A-Za-z_:@]/.test(tail[i]))
            return false;
        i++;
        while (i < len && /[A-Za-z0-9_.:-]/.test(tail[i]))
            i++;
        // 属性名不得以冒号结尾（拦截 `<Chapter 1: ...>` / `<System Notice: ...>`）
        if (tail[i - 1] === ':' && i - nameStart > 1)
            return false;
        const afterName = i;
        while (i < len && (tail[i] === ' ' || tail[i] === '\t'))
            i++;
        if (i < len && tail[i] === '=') {
            i++;
            while (i < len && (tail[i] === ' ' || tail[i] === '\t'))
                i++;
            if (i >= len)
                return false;
            const q = tail[i];
            if (q === '"' || q === "'") {
                const close = tail.indexOf(q, i + 1);
                if (close < 0)
                    return false;
                i = close + 1;
            }
            else {
                const valStart = i;
                // CommonMark 未引号属性值允许 `/`（如 `url=https://a.com/b`），尾部自闭合 `/` 已提前剥离。
                while (i < len && !/[ \t"'<>`=]/.test(tail[i]))
                    i++;
                if (i === valStart)
                    return false;
            }
            if (i < len && tail[i] !== ' ' && tail[i] !== '\t')
                return false;
        }
        else if (i < len && i === afterName) {
            return false;
        }
    }
    return true;
}
/** 从带属性的开伪标签内部拆出前置多词标题与后续 `key=val` 属性尾（用于 `<Status Bar name="hero">` 与 `</Status Bar>` 键对齐）。 */
function splitMultiWordLeadAndAttrs(inner) {
    let i = 0;
    const len = inner.length;
    const words = [];
    while (i < len) {
        while (i < len && (inner[i] === ' ' || inner[i] === '\t' || inner[i] === '\u3000'))
            i++;
        if (i >= len)
            break;
        const wordStart = i;
        let sawEq = false;
        while (i < len && inner[i] !== ' ' && inner[i] !== '\t' && inner[i] !== '\u3000') {
            if (inner[i] === '=') {
                sawEq = true;
                break;
            }
            i++;
        }
        if (!sawEq) {
            let peek = i;
            while (peek < len && (inner[peek] === ' ' || inner[peek] === '\t'))
                peek++;
            if (peek < len && inner[peek] === '=')
                sawEq = true;
        }
        if (sawEq) {
            const attrTail = inner.slice(wordStart).trim();
            return words.length >= 2 && attrTail.length > 0 ? { words, attrTail } : null;
        }
        words.push(inner.slice(wordStart, i));
    }
    return null;
}
/**
 * 解析 Ruling B Tier 1 多词自定义伪标签（如 `<Adventurer Profile>`、`<Time Status>`、`<Details Panel>`、`<BODY STATUS>`、`<Adventurer　Profile>`）
 * 并归一化其小写全名；`allowNonHtmlAttrs=true` 时允许非 HTML/非自定义元素带无 `on*` 属性（如 `<Status Bar name="hero">`）。
 */
function parseMultiWordPseudoTagLabel(token, allowNonHtmlAttrs = false) {
    if (!token.startsWith('<') || !token.endsWith('>') || token.includes('\n') || token.includes('\r'))
        return null;
    if (token.startsWith('<!--') || token.startsWith('<!') || token.startsWith('<?'))
        return null;
    const hasEq = token.includes('=');
    if (hasEq && !allowNonHtmlAttrs)
        return null;
    if (isAutolinkToken(token))
        return null;
    if (scanCustomTagTokenEnd(token, 0) !== token.length - 1)
        return null;
    const closing = token[1] === '/';
    if (hasEq && closing)
        return null;
    let inner = token.slice(closing ? 2 : 1, -1).trim();
    if (inner.endsWith('/')) {
        if (closing)
            return null;
        inner = inner.slice(0, -1).trim();
    }
    if (!inner || (!inner.includes(' ') && !inner.includes('\t') && !inner.includes('\u3000')))
        return null;
    if (hasEq) {
        const split = splitMultiWordLeadAndAttrs(inner);
        if (!split)
            return null;
        const first = split.words[0];
        if (isKnownHtmlElementName(first) || CUSTOM_ELEMENT_NAME_RE.test(first))
            return null;
        if (!MULTI_WORD_FIRST_RE.test(first))
            return null;
        for (let i = 1; i < split.words.length; i++) {
            if (!MULTI_WORD_EXTRA_RE.test(split.words[i]))
                return null;
        }
        if (!isValidTagAttributesTail(split.attrTail) || hasEventHandlerAttr(split.attrTail))
            return null;
        return split.words.join(' ').toLowerCase();
    }
    const words = inner.split(MULTI_WORD_WS_RE);
    if (words.length < 2)
        return null;
    const first = words[0];
    if (!MULTI_WORD_FIRST_RE.test(first))
        return null;
    for (let i = 1; i < words.length; i++) {
        if (!MULTI_WORD_EXTRA_RE.test(words[i]))
            return null;
    }
    const rest = words.slice(1);
    if (!isKnownHtmlElementName(first)) {
        // 非标准 HTML 首词（如 `<Adventurer Profile>`、`</Adventurer Profile>`、`<Status Bar>`）；
        // 若为带连字符的自定义元素则仅放行含大写/中文/数字的伪标签标题。
        if (CUSTOM_ELEMENT_NAME_RE.test(first) && !rest.some(w => MULTI_WORD_UPPER_OR_CJK_RE.test(w) || /^\d+$/.test(w))) {
            return null;
        }
        return words.join(' ').toLowerCase();
    }
    // Ruling B Tier 1：仅放行不含 raw-text/RCDATA/image/summary 的白名单首词；
    // 后续词不得全为标准 HTML 布尔属性（保护 `<details open>`/`<DETAILS OPEN>`/`<div hidden>`/`<video autoplay muted>`），
    // 且要求首词为 Title-Case + 后续含大写/中文/数字，或首词为 ALL-CAPS（>=2 大写字母）。
    if (!MULTI_WORD_HTML_PREFIX_ALLOWLIST.has(first.toLowerCase()))
        return null;
    if (rest.every(w => HTML_BOOLEAN_ATTRS.has(w.toLowerCase())))
        return null;
    if (MULTI_WORD_TITLE_CASE_RE.test(first)) {
        return rest.some(w => MULTI_WORD_UPPER_OR_CJK_RE.test(w) || /^\d+$/.test(w))
            ? words.join(' ').toLowerCase()
            : null;
    }
    if (MULTI_WORD_ALL_CAPS_RE.test(first)) {
        return words.join(' ').toLowerCase();
    }
    return null;
}
/** 判定单个尖括号记号是否为 Ruling B Tier 1 多词自定义伪标签（不含 `=`，且严格排除 style/script/title/textarea/template/summary/image/img/iframe/noscript/xmp/plaintext）。 */
export function isMultiWordPseudoTagToken(token) {
    return parseMultiWordPseudoTagLabel(token, false) !== null;
}
/** 解析 Ruling B Tier 2 raw-text/RCDATA/特殊首词的多词伪标签（如 `<Style Guide>`、`<Script Log>`、`<Title Card>`、`<Summary Info>`、`<Image Prompt>`、`</Style Guide>`）。 */
function parseRawTextMultiWordPseudoTagLabel(token) {
    if (!token.startsWith('<') || !token.endsWith('>') || token.includes('\n') || token.includes('\r'))
        return null;
    if (token.startsWith('<!--') || token.startsWith('<!') || token.startsWith('<?'))
        return null;
    if (token.includes('='))
        return null;
    if (isAutolinkToken(token))
        return null;
    if (scanCustomTagTokenEnd(token, 0) !== token.length - 1)
        return null;
    const closing = token[1] === '/';
    let inner = token.slice(closing ? 2 : 1, -1).trim();
    if (inner.endsWith('/')) {
        if (closing)
            return null;
        inner = inner.slice(0, -1).trim();
    }
    if (!inner || (!inner.includes(' ') && !inner.includes('\t') && !inner.includes('\u3000')))
        return null;
    const words = inner.split(MULTI_WORD_WS_RE);
    if (words.length < 2)
        return null;
    const first = words[0];
    if (!MULTI_WORD_FIRST_RE.test(first) || !MULTI_WORD_TITLE_CASE_RE.test(first))
        return null;
    if (!RAW_TEXT_MULTI_WORD_PREFIXES.has(first.toLowerCase()))
        return null;
    for (let i = 1; i < words.length; i++) {
        if (!MULTI_WORD_EXTRA_RE.test(words[i]))
            return null;
    }
    const rest = words.slice(1);
    if (rest.every(w => HTML_BOOLEAN_ATTRS.has(w.toLowerCase())))
        return null;
    if (!rest.some(w => MULTI_WORD_UPPER_OR_CJK_RE.test(w) || /^\d+$/.test(w)))
        return null;
    return { closing, label: words.join(' ').toLowerCase() };
}
/** 判定单个尖括号记号是否为 Ruling B Tier 2 raw-text/RCDATA 多词伪标签（仅供顶层配对清理与闭卡恢复，绝不进入 plainDetails）。 */
export function isRawTextMultiWordPseudoTagToken(token) {
    return parseRawTextMultiWordPseudoTagLabel(token) !== null;
}
/** 按 CommonMark 四列制表位剥离多层引用块前缀并判定剩余缩进是否达到 4 列缩进代码。 */
export function scanBlockquoteAndIndent(line) {
    let index = 0;
    let col = 0;
    let quotePrefixEnd = 0;
    while (index < line.length) {
        let probe = index;
        let probeCol = col;
        let spaces = 0;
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
        if (line[probe] !== '>')
            break;
        probe++;
        probeCol++;
        if (probe < line.length) {
            if (line[probe] === ' ') {
                probe++;
                probeCol++;
            }
            else if (line[probe] === '\t') {
                const width = 4 - (probeCol % 4);
                probe++;
                index = probe;
                quotePrefixEnd = probe;
                let indentCols = width - 1;
                col = probeCol + width;
                if (indentCols >= 4)
                    return { quotePrefixEnd, contentStart: index, indentedCode: true };
                while (index < line.length) {
                    const ch = line[index];
                    if (ch === ' ') {
                        indentCols++;
                        col++;
                        index++;
                    }
                    else if (ch === '\t') {
                        const tabWidth = 4 - (col % 4);
                        indentCols += tabWidth;
                        col += tabWidth;
                        index++;
                    }
                    else {
                        break;
                    }
                    if (indentCols >= 4)
                        return { quotePrefixEnd, contentStart: index, indentedCode: true };
                }
                continue;
            }
        }
        index = probe;
        col = probeCol;
        quotePrefixEnd = probe;
    }
    let indentCols = 0;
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
        if (indentCols >= 4)
            return { quotePrefixEnd, contentStart: index, indentedCode: true };
    }
    return { quotePrefixEnd, contentStart: index, indentedCode: false };
}
/** 判定单个尖括号记号是否为非标准 HTML、非自动链接的自定义伪标签，返回归一化小写标签键（多词标签保留完整词组键）。 */
export function customTagName(token) {
    if (!token.startsWith('<') || !token.endsWith('>') || token.includes('\n') || token.includes('\r'))
        return null;
    if (token.startsWith('<!--') || token.startsWith('<!') || token.startsWith('<?'))
        return null;
    if (isAutolinkToken(token))
        return null;
    if (scanCustomTagTokenEnd(token, 0) !== token.length - 1)
        return null;
    const multiLabel = parseMultiWordPseudoTagLabel(token, true);
    if (multiLabel !== null)
        return multiLabel;
    const match = CUSTOM_TAG_HEAD_RE.exec(token);
    if (!match)
        return null;
    const closing = match[1] === '/';
    const name = match[2];
    if (isKnownHtmlElementName(name))
        return null;
    let tail = token.slice(match[0].length, -1);
    if (closing) {
        return /^[ \t]*$/.test(tail) ? name.toLowerCase() : null;
    }
    const trimmedRight = trimTrailingHorizontalSpaces(tail);
    if (trimmedRight.endsWith('/')) {
        // 只允许 `/>` 紧邻闭合且 `/` 前为空白或属性（禁止 `<HP/MP>` / `<status1/extra>`）
        tail = trimmedRight.slice(0, -1);
    }
    const trimmedTail = tail.trim();
    if (!trimmedTail)
        return name.toLowerCase();
    // 带属性（含 `=` 属性或小写布尔属性，如 `<my-widget data-x="1">`、`<my-widget active>`）的连字符自定义元素保留，不剥离。
    if (CUSTOM_ELEMENT_NAME_RE.test(name))
        return null;
    // 若头部后面直接跟非空白字符（如 `<HP/MP>` 中 match[0] 停在 `/` 前），拒绝！
    if (tail.length > 0 && tail[0] !== ' ' && tail[0] !== '\t')
        return null;
    if (hasEventHandlerAttr(trimmedTail))
        return null;
    return isValidTagAttributesTail(trimmedTail) ? name.toLowerCase() : null;
}
function parseLowercaseMultiWordToken(token) {
    if (!token.startsWith('<') || !token.endsWith('>') || token.includes('='))
        return null;
    if (scanCustomTagTokenEnd(token, 0) !== token.length - 1)
        return null;
    const closing = token[1] === '/';
    const inner = token.slice(closing ? 2 : 1, -1).trim();
    if (!inner || (!inner.includes(' ') && !inner.includes('\t') && !inner.includes('\u3000')) || inner.endsWith('/'))
        return null;
    const words = inner.split(MULTI_WORD_WS_RE);
    if (words.length < 2)
        return null;
    const first = words[0];
    if (!LOWERCASE_MULTI_WORD_HTML_PREFIX_ALLOWLIST.has(first) || first !== first.toLowerCase())
        return null;
    for (let i = 1; i < words.length; i++) {
        if (!MULTI_WORD_EXTRA_RE.test(words[i]))
            return null;
    }
    if (words.slice(1).every(w => HTML_BOOLEAN_ATTRS.has(w.toLowerCase())))
        return null;
    return { closing, label: words.join(' ').toLowerCase() };
}
function stripCustomTagTokensInLine(line, strippedNames, pairedLowerLabels, pairedRawLabels) {
    if (!line.includes('<'))
        return line;
    const layout = scanBlockquoteAndIndent(line);
    if (layout.indentedCode)
        return line;
    const scanEnd = createCustomTagTokenEndScanner(line);
    const out = [];
    let cursor = 0;
    let strippedAtContentStart = false;
    let i = layout.contentStart;
    while (i < line.length) {
        if (line[i] !== '<') {
            i++;
            continue;
        }
        const end = scanEnd(i);
        if (end > i) {
            const token = line.slice(i, end + 1);
            const closing = token[1] === '/';
            const isGenericPosition = !closing && i > 0 && /[A-Za-z0-9_$\])]/.test(line[i - 1]);
            let matched = false;
            if (!isGenericPosition) {
                const name = customTagName(token);
                if (name !== null && strippedNames.has(name)) {
                    matched = true;
                }
                else if (pairedLowerLabels) {
                    const lower = parseLowercaseMultiWordToken(token);
                    if (lower && pairedLowerLabels.has(lower.label))
                        matched = true;
                }
                if (!matched && pairedRawLabels) {
                    const raw = parseRawTextMultiWordPseudoTagLabel(token);
                    if (raw && pairedRawLabels.has(raw.label))
                        matched = true;
                }
            }
            if (matched) {
                if (i === layout.contentStart && cursor === 0)
                    strippedAtContentStart = true;
                if (i > cursor)
                    out.push(line.slice(cursor, i));
                cursor = end + 1;
            }
            i = end + 1;
            continue;
        }
        i++;
    }
    if (cursor === 0)
        return line;
    if (cursor < line.length)
        out.push(line.slice(cursor));
    const joined = out.join('');
    // 剥离行首标签后若把紧随的 4+ 空格暴露到行首（如 `<status1>    四空格`），收起暴露的前导空白以免误升为缩进代码块。
    if (strippedAtContentStart) {
        const afterLayout = scanBlockquoteAndIndent(joined);
        if (afterLayout.indentedCode) {
            const prefix = joined.slice(0, afterLayout.quotePrefixEnd);
            const rest = joined.slice(afterLayout.quotePrefixEnd).replace(/^[ \t]+/, '');
            return prefix + rest;
        }
    }
    return joined;
}
/** 扫描单行是否仅由行首自定义伪标签（含可选引用/列表前缀与伴随 `<br>`）组成，返回前缀终点与提取出的标签键列表。 */
export function extractStandaloneCustomTagLine(line) {
    if (!line.includes('<'))
        return null;
    const layout = scanBlockquoteAndIndent(line);
    if (layout.indentedCode)
        return null;
    let prefixEnd = layout.quotePrefixEnd;
    let contentStart = layout.contentStart;
    // 兼容列表项行首自定义伪标签（如 `- <status1>`、`1. <Adventurer Profile>`、`> - <status1>`）；
    // 严格按 CommonMark 列表项缩进规则：标记后 1 个必选空格（或按四列制表位展开的 Tab）后，额外缩进 >= 4 列属于列表内缩进代码块，绝不剥离。
    LIST_MARKER_HEAD_Y_RE.lastIndex = contentStart;
    const listMarker = LIST_MARKER_HEAD_Y_RE.exec(line);
    if (listMarker) {
        const markerEnd = LIST_MARKER_HEAD_Y_RE.lastIndex;
        prefixEnd = markerEnd;
        let col = 0;
        for (let k = 0; k < markerEnd; k++) {
            col += line[k] === '\t' ? 4 - (col % 4) : 1;
        }
        let posAfterMarker = markerEnd;
        let extraCols = 0;
        if (line[posAfterMarker] === ' ') {
            col += 1;
            posAfterMarker += 1;
        }
        else if (line[posAfterMarker] === '\t') {
            const tabWidth = 4 - (col % 4);
            col += tabWidth;
            posAfterMarker += 1;
            extraCols = tabWidth - 1;
            if (extraCols >= 4)
                return null;
        }
        while (posAfterMarker < line.length && (line[posAfterMarker] === ' ' || line[posAfterMarker] === '\t')) {
            const w = line[posAfterMarker] === '\t' ? 4 - (col % 4) : 1;
            extraCols += w;
            col += w;
            if (extraCols >= 4)
                return null;
            posAfterMarker++;
        }
        contentStart = posAfterMarker;
    }
    const trimmed = trimTrailingHorizontalSpaces(line.slice(contentStart));
    if (!trimmed.startsWith('<'))
        return null;
    const names = [];
    let hasBr = false;
    let pos = 0;
    while (pos < trimmed.length) {
        if (trimmed[pos] !== '<')
            return null;
        BR_PLAIN_RE.lastIndex = pos;
        if (BR_PLAIN_RE.exec(trimmed)) {
            hasBr = true;
            pos = BR_PLAIN_RE.lastIndex;
            while (pos < trimmed.length && (trimmed[pos] === ' ' || trimmed[pos] === '\t'))
                pos++;
            continue;
        }
        const end = scanCustomTagTokenEnd(trimmed, pos);
        if (end <= pos)
            return null;
        const name = customTagName(trimmed.slice(pos, end + 1));
        if (name === null)
            return null;
        names.push(name);
        pos = end + 1;
        while (pos < trimmed.length && (trimmed[pos] === ' ' || trimmed[pos] === '\t'))
            pos++;
    }
    if (names.length === 0)
        return null;
    return hasBr ? { quotePrefixEnd: prefixEnd, names, hasBr: true } : { quotePrefixEnd: prefixEnd, names };
}
/** 收集文本非缩进代码行中带属性的连字符自定义元素名（如 `<my-widget data-x="1">`、`<my-widget active>`），防止剥离其配对闭合标签 `</my-widget>`。 */
export function collectAttributedCustomElementNames(text) {
    if (!text.includes('-'))
        return null;
    const lastGt = text.lastIndexOf('>');
    if (lastGt < 0)
        return null;
    const scanTagEnd = createHtmlTagEndScanner(text, text.length, true, 0, lastGt);
    let found = null;
    let curLineStart = 0;
    let curLineEnd = -1;
    let curLineIndented = false;
    const re = /<([A-Za-z][\w.]*-[\w.-]*)(?=[ \t\r\n/])/g;
    for (let m = re.exec(text); m; m = re.exec(text)) {
        if (m.index >= lastGt)
            break;
        while (curLineEnd < m.index) {
            const nextStart = curLineEnd < 0 ? 0 : (text[curLineEnd] === '\r' && text[curLineEnd + 1] === '\n' ? curLineEnd + 2 : curLineEnd + 1);
            const b = lineBoundsAt(text, nextStart);
            curLineStart = nextStart;
            curLineEnd = b.end;
            curLineIndented = scanBlockquoteAndIndent(text.slice(curLineStart, curLineEnd)).indentedCode;
        }
        if (curLineIndented)
            continue;
        const tagEnd = scanTagEnd(re.lastIndex);
        if (tagEnd <= 0)
            continue;
        const tail = trimTrailingHorizontalSpaces(text.slice(re.lastIndex, tagEnd - 1));
        const cleanedTail = tail.endsWith('/') ? tail.slice(0, -1).trim() : tail.trim();
        if (cleanedTail.length > 0) {
            if (!found)
                found = new Set();
            found.add(m[1].toLowerCase());
        }
        re.lastIndex = tagEnd;
    }
    return found;
}
/** 识别成对出现的全小写安全多词伪标签行（如 `<time status>...</time status>`），仅当开闭独占行同时出现且首词在安全章节白名单内时匹配。 */
function parseLowercaseMultiWordStandalone(line) {
    if (!line.includes('<'))
        return null;
    const layout = scanBlockquoteAndIndent(line);
    if (layout.indentedCode)
        return null;
    const trimmed = trimTrailingHorizontalSpaces(line.slice(layout.contentStart));
    const parsed = parseLowercaseMultiWordToken(trimmed);
    return parsed ? { quotePrefixEnd: layout.quotePrefixEnd, closing: parsed.closing, label: parsed.label } : null;
}
/** 跨分片收集在多个文本块间成对出现的全小写多词安全伪标签键（如 `<time status>` 与 `</time status>` 分布在折叠块或卡片两侧）。 */
export function collectLowercaseMultiWordPairs(texts) {
    const lowerOpen = new Set();
    const lowerClose = new Set();
    const lineBreak = /\r?\n/g;
    for (const text of texts) {
        if (!text.includes('<'))
            continue;
        lineBreak.lastIndex = 0;
        let scanStart = 0;
        for (let match = lineBreak.exec(text); match; match = lineBreak.exec(text)) {
            const parsed = parseLowercaseMultiWordStandalone(text.slice(scanStart, match.index));
            if (parsed)
                (parsed.closing ? lowerClose : lowerOpen).add(parsed.label);
            scanStart = lineBreak.lastIndex;
        }
        const tail = parseLowercaseMultiWordStandalone(text.slice(scanStart));
        if (tail)
            (tail.closing ? lowerClose : lowerOpen).add(tail.label);
    }
    let paired = null;
    for (const label of lowerOpen) {
        if (lowerClose.has(label)) {
            if (!paired)
                paired = new Set();
            paired.add(label);
        }
    }
    return paired;
}
function parseRawTextMultiWordStandalone(line) {
    if (!line.includes('<'))
        return null;
    const layout = scanBlockquoteAndIndent(line);
    if (layout.indentedCode)
        return null;
    const trimmed = trimTrailingHorizontalSpaces(line.slice(layout.contentStart));
    const parsed = parseRawTextMultiWordPseudoTagLabel(trimmed);
    return parsed ? { quotePrefixEnd: layout.quotePrefixEnd, closing: parsed.closing, label: parsed.label } : null;
}
/** 跨分片收集在多个文本块间成对出现的 Tier 2 raw-text/RCDATA 多词伪标签键（如 `<Style Guide>` 与 `</Style Guide>` 分布在折叠块或卡片两侧）。 */
export function collectRawTextMultiWordPairs(texts) {
    const rawOpen = new Set();
    const rawClose = new Set();
    const lineBreak = /\r?\n/g;
    for (const text of texts) {
        if (!text.includes('<'))
            continue;
        lineBreak.lastIndex = 0;
        let scanStart = 0;
        for (let match = lineBreak.exec(text); match; match = lineBreak.exec(text)) {
            const parsed = parseRawTextMultiWordStandalone(text.slice(scanStart, match.index));
            if (parsed)
                (parsed.closing ? rawClose : rawOpen).add(parsed.label);
            scanStart = lineBreak.lastIndex;
        }
        const tail = parseRawTextMultiWordStandalone(text.slice(scanStart));
        if (tail)
            (tail.closing ? rawClose : rawOpen).add(tail.label);
    }
    let paired = null;
    for (const label of rawOpen) {
        if (rawClose.has(label)) {
            if (!paired)
                paired = new Set();
            paired.add(label);
        }
    }
    return paired;
}
/**
 * 清理会触发 CommonMark Type 7 HTML 块并吞掉后续围栏的行首自定义伪标签，
 * 以及与这些已确认伪标签同行混写的配对残余；跳过缩进代码、自动链接、泛型、带属性自定义元素与标准 HTML 元素。
 */
export function stripCustomTags(text, extraNames, options) {
    if (!text.includes('<'))
        return text;
    const preservedCustomElements = collectAttributedCustomElementNames(text);
    const strippedNames = new Set(extraNames);
    if (preservedCustomElements) {
        for (const name of preservedCustomElements)
            strippedNames.delete(name);
    }
    // 预扫成对出现的全小写安全多词伪标签（如 `<time status>...</time status>`）与可选的顶层配对 Tier 2 raw-text 多词伪标签。
    const lowerOpen = new Set();
    const lowerClose = new Set();
    const rawOpen = options?.stripPairedRawTextPseudoTags ? new Set() : null;
    const rawClose = options?.stripPairedRawTextPseudoTags ? new Set() : null;
    const lineBreak = /\r?\n/g;
    const inspectLinePairs = (line) => {
        const parsedLower = parseLowercaseMultiWordStandalone(line);
        if (parsedLower)
            (parsedLower.closing ? lowerClose : lowerOpen).add(parsedLower.label);
        if (rawOpen && rawClose) {
            const parsedRaw = parseRawTextMultiWordStandalone(line);
            if (parsedRaw)
                (parsedRaw.closing ? rawClose : rawOpen).add(parsedRaw.label);
        }
    };
    let scanStart = 0;
    for (let match = lineBreak.exec(text); match; match = lineBreak.exec(text)) {
        inspectLinePairs(text.slice(scanStart, match.index));
        scanStart = lineBreak.lastIndex;
    }
    inspectLinePairs(text.slice(scanStart));
    let pairedLowerLabels = options?.extraLowerPaired && options.extraLowerPaired.size > 0
        ? new Set(options.extraLowerPaired)
        : null;
    for (const label of lowerOpen) {
        if (lowerClose.has(label)) {
            if (!pairedLowerLabels)
                pairedLowerLabels = new Set();
            pairedLowerLabels.add(label);
        }
    }
    let pairedRawLabels = options?.extraRawPaired && options.extraRawPaired.size > 0
        ? new Set(options.extraRawPaired)
        : null;
    if (rawOpen && rawClose) {
        for (const label of rawOpen) {
            if (rawClose.has(label)) {
                if (!pairedRawLabels)
                    pairedRawLabels = new Set();
                pairedRawLabels.add(label);
            }
        }
    }
    const firstPass = [];
    lineBreak.lastIndex = 0;
    let lineStart = 0;
    let changed = false;
    const processLine = (line, breakText) => {
        const standalone = extractStandaloneCustomTagLine(line);
        if (standalone && (!preservedCustomElements || standalone.names.every(name => !preservedCustomElements.has(name)))) {
            for (const name of standalone.names)
                strippedNames.add(name);
            if (standalone.hasBr) {
                firstPass.push(stripCustomTagTokensInLine(line, strippedNames, pairedLowerLabels, pairedRawLabels), breakText);
            }
            else {
                firstPass.push(trimTrailingHorizontalSpaces(line.slice(0, standalone.quotePrefixEnd)), breakText);
            }
            changed = true;
            return;
        }
        if (pairedLowerLabels) {
            const lowerPaired = parseLowercaseMultiWordStandalone(line);
            if (lowerPaired && pairedLowerLabels.has(lowerPaired.label)) {
                firstPass.push(trimTrailingHorizontalSpaces(line.slice(0, lowerPaired.quotePrefixEnd)), breakText);
                changed = true;
                return;
            }
        }
        if (pairedRawLabels) {
            const rawPaired = parseRawTextMultiWordStandalone(line);
            if (rawPaired && pairedRawLabels.has(rawPaired.label)) {
                firstPass.push(trimTrailingHorizontalSpaces(line.slice(0, rawPaired.quotePrefixEnd)), breakText);
                changed = true;
                return;
            }
        }
        firstPass.push(line, breakText);
    };
    for (let match = lineBreak.exec(text); match; match = lineBreak.exec(text)) {
        processLine(text.slice(lineStart, match.index), match[0]);
        lineStart = lineBreak.lastIndex;
    }
    processLine(text.slice(lineStart), '');
    const hasPass2Targets = strippedNames.size > 0 || (pairedLowerLabels !== null && pairedLowerLabels.size > 0)
        || (pairedRawLabels !== null && pairedRawLabels.size > 0);
    if (!changed && !hasPass2Targets)
        return text;
    const pass1 = changed ? firstPass.join('') : text;
    if (!hasPass2Targets || !pass1.includes('<'))
        return pass1;
    const secondPass = [];
    let sStart = 0;
    let sChanged = false;
    lineBreak.lastIndex = 0;
    for (let match = lineBreak.exec(pass1); match; match = lineBreak.exec(pass1)) {
        const line = pass1.slice(sStart, match.index);
        const next = stripCustomTagTokensInLine(line, strippedNames, pairedLowerLabels, pairedRawLabels);
        if (next !== line)
            sChanged = true;
        secondPass.push(next, match[0]);
        sStart = lineBreak.lastIndex;
    }
    const tail = pass1.slice(sStart);
    const nextTail = stripCustomTagTokensInLine(tail, strippedNames, pairedLowerLabels, pairedRawLabels);
    if (nextTail !== tail)
        sChanged = true;
    secondPass.push(nextTail);
    return sChanged ? secondPass.join('') : pass1;
}
function isProtocolTagName(name) {
    if (isKnownHtmlElementName(name) || CUSTOM_ELEMENT_NAME_RE.test(name))
        return false;
    if (name.includes('_'))
        return /^[A-Za-z][A-Za-z0-9_]*_[A-Za-z0-9_]+$/.test(name);
    if (!/^[A-Z]/.test(name))
        return false;
    let uppers = 0;
    for (let i = 0; i < name.length; i++) {
        const code = name.charCodeAt(i);
        if (code >= 65 && code <= 90) {
            if (++uppers >= 2)
                return true;
        }
        else if (!((code >= 97 && code <= 122) || (code >= 48 && code <= 57))) {
            return false;
        }
    }
    return false;
}
function stripProtocolTagsInLine(line) {
    if (!line.includes('<'))
        return line;
    const layout = scanBlockquoteAndIndent(line);
    if (layout.indentedCode)
        return line;
    const scanEnd = createCustomTagTokenEndScanner(line);
    const out = [];
    let cursor = 0;
    let strippedAtContentStart = false;
    let i = layout.contentStart;
    while (i < line.length) {
        if (line[i] !== '<') {
            i++;
            continue;
        }
        const end = scanEnd(i);
        if (end <= i) {
            i++;
            continue;
        }
        PROTOCOL_TAG_HEAD_Y_RE.lastIndex = i;
        const head = PROTOCOL_TAG_HEAD_Y_RE.exec(line);
        if (!head || PROTOCOL_TAG_HEAD_Y_RE.lastIndex > end) {
            // 跳过普通 HTML 标签（含其引号属性值内的 `<CharStatus>`/`<world_status>`），防止破坏属性字符串。
            i = end + 1;
            continue;
        }
        const closing = head[1] === '/';
        const name = head[2];
        if (!isProtocolTagName(name) || (!closing && i > 0 && /[A-Za-z0-9_$\])]/.test(line[i - 1]))) {
            i = end + 1;
            continue;
        }
        const token = line.slice(i, end + 1);
        if (isAutolinkToken(token)) {
            i = end + 1;
            continue;
        }
        let tail = line.slice(PROTOCOL_TAG_HEAD_Y_RE.lastIndex, end);
        let valid = false;
        if (closing) {
            valid = /^[ \t]*$/.test(tail);
        }
        else {
            const trimmedRight = trimTrailingHorizontalSpaces(tail);
            if (trimmedRight.endsWith('/'))
                tail = trimmedRight.slice(0, -1);
            const trimmedTail = tail.trim();
            // 协议标签带尾随属性时必须包含至少一个 `=` 属性且不含 `on*` 事件属性，避免把英文散文或事件载荷误删。
            valid = !trimmedTail
                || ((tail[0] === ' ' || tail[0] === '\t') && trimmedTail.includes('=')
                    && !hasEventHandlerAttr(trimmedTail) && isValidTagAttributesTail(trimmedTail));
        }
        if (valid) {
            if (i === layout.contentStart && cursor === 0)
                strippedAtContentStart = true;
            if (i > cursor)
                out.push(line.slice(cursor, i));
            cursor = end + 1;
        }
        i = end + 1;
    }
    if (cursor === 0)
        return line;
    if (cursor < line.length)
        out.push(line.slice(cursor));
    const joined = out.join('');
    if (strippedAtContentStart) {
        const afterLayout = scanBlockquoteAndIndent(joined);
        if (afterLayout.indentedCode) {
            return joined.slice(0, afterLayout.quotePrefixEnd) + joined.slice(afterLayout.quotePrefixEnd).replace(/^[ \t]+/, '');
        }
    }
    return joined;
}
/** 逐行线性收起未转换成 HTML 的协议开闭标签，留下内部正文；跳过缩进代码、标准 HTML、自定义元素、泛型与合法自动链接。 */
export function stripProtocolTags(text) {
    if (!text.includes('<'))
        return text;
    const out = [];
    const lineBreak = /\r?\n/g;
    let start = 0;
    let changed = false;
    for (let match = lineBreak.exec(text); match; match = lineBreak.exec(text)) {
        const line = text.slice(start, match.index);
        const next = stripProtocolTagsInLine(line);
        if (next !== line)
            changed = true;
        out.push(next, match[0]);
        start = lineBreak.lastIndex;
    }
    const tail = text.slice(start);
    const nextTail = stripProtocolTagsInLine(tail);
    if (nextTail !== tail)
        changed = true;
    out.push(nextTail);
    return changed ? out.join('') : text;
}
/** 检测净化后的纯折叠块 Markdown 片段中是否仍残留未允许标签（HTML5 fail-closed，全程 O(n)）。 */
export function hasResidualTag(text) {
    if (!text.includes('<'))
        return false;
    const scanTagEnd = createHtmlTagEndScanner(text);
    let nextEq = text.indexOf('=', 0);
    let nextNl = text.indexOf('\n', 0);
    let nextCr = text.indexOf('\r', 0);
    const hasEqOnSameLine = (from) => {
        while (nextEq >= 0 && nextEq < from)
            nextEq = text.indexOf('=', nextEq + 1);
        if (nextEq < 0)
            return false;
        while (nextNl >= 0 && nextNl < from)
            nextNl = text.indexOf('\n', nextNl + 1);
        while (nextCr >= 0 && nextCr < from)
            nextCr = text.indexOf('\r', nextCr + 1);
        const lineEnd = nextNl >= 0 && nextCr >= 0
            ? Math.min(nextNl, nextCr)
            : (nextNl >= 0 ? nextNl : (nextCr >= 0 ? nextCr : text.length));
        return nextEq < lineEnd;
    };
    const code = markdownCodeScanner(text);
    const tokens = /<|`+|~{3,}/g;
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        const at = token.index;
        if (token[0] !== '<') {
            const end = code.fence(at)?.end ?? code.inlineEnd(at);
            if (end !== null)
                tokens.lastIndex = end;
            continue;
        }
        if (text.startsWith('<!--', at)) {
            const commentEnd = findHtmlCommentEnd(text, at);
            if (commentEnd < 0)
                return true;
            tokens.lastIndex = commentEnd;
            continue;
        }
        if (text.startsWith('<!', at) || text.startsWith('<?', at))
            return true;
        AUTOLINK_CANDIDATE_RE.lastIndex = at;
        const autolink = AUTOLINK_CANDIDATE_RE.exec(text);
        if (autolink) {
            if (isAutolinkToken(autolink[0])) {
                // 推进 lastIndex，防止自动链接内部的反引号与后文配对掩盖残留闭合标签。
                tokens.lastIndex = AUTOLINK_CANDIDATE_RE.lastIndex;
                continue;
            }
            // 拒绝非白名单协议的 CommonMark URI 自动链接（如 `<javascript:void(0)>`/`<ms-msdt:id=PCWDiagnostic>`），
            // 防止含 `(`/ `=` / `?` / `\` / `` ` `` 的危险或自定义协议绕过 `parseHtmlTagHead` 成为主页面可点击链接。
            if (URI_AUTOLINK_RE.test(autolink[0]))
                return true;
        }
        const head = parseHtmlTagHead(text, at);
        if (!head)
            continue;
        if (head.closing)
            return true;
        if (isKnownHtmlElementName(head.name) || isDisplayMetaTagName(head.name) || CUSTOM_ELEMENT_NAME_RE.test(head.name)) {
            return true;
        }
        const tagEnd = scanTagEnd(head.headEnd);
        if (tagEnd < 0) {
            // 未闭合属性标签（如 `<foo a="1`）按 fail-closed 拦截；纯比较式 `x<y` 无 `>` 且同行无 `=` 放行（O(1) 均摊）。
            if (hasEqOnSameLine(head.headEnd))
                return true;
            continue;
        }
        const attrs = text.slice(head.headEnd, tagEnd - 1);
        // 与 `scanPlainSummary` 对齐：仅放行紧跟标识符、无冒号且无属性的纯泛型记号（如 `Array<string>`）。
        if (attrs.trim().length === 0
            && !head.name.includes(':')
            && at > 0
            && /[A-Za-z0-9_$\])]/.test(text[at - 1])) {
            tokens.lastIndex = tagEnd;
            continue;
        }
        return true;
    }
    return false;
}
const PLAIN_META_REF_RE = /&(?:amp;|lt;?|#0*(?:38|60);?|#x0*(?:26|3c);?|num;|semi;|tab;|newline;|sol;)/i;
function numericMetaRefAt(value, start) {
    if (value[start] !== '#')
        return null;
    let digit = start + 1;
    const hex = value[digit]?.toLowerCase() === 'x';
    if (hex)
        digit++;
    const begin = digit;
    const valid = hex ? /[0-9a-f]/i : /[0-9]/;
    while (digit < value.length && valid.test(value[digit]))
        digit++;
    if (digit === begin)
        return null;
    const raw = Number.parseInt(value.slice(begin, digit), hex ? 16 : 10);
    const codePoint = !Number.isFinite(raw) || raw <= 0 || raw > 0x10ffff || (raw >= 0xd800 && raw <= 0xdfff)
        ? 0xfffd
        : raw;
    return { codePoint, end: value[digit] === ';' ? digit + 1 : digit };
}
function decodedMetaRefAt(value, index) {
    let cursor = index + 1;
    let ampLayers = 0;
    while (true) {
        if (value.slice(cursor, cursor + 4).toLowerCase() === 'amp;') {
            cursor += 4;
            ampLayers++;
            continue;
        }
        const numericAmp = numericMetaRefAt(value, cursor);
        if (numericAmp?.codePoint === 38) {
            cursor = numericAmp.end;
            ampLayers++;
            continue;
        }
        break;
    }
    const tail = value.slice(cursor, cursor + 8).toLowerCase();
    let decoded = null;
    let end = cursor;
    if (tail.startsWith('lt;')) {
        decoded = '<';
        end += 3;
    }
    else if (tail.startsWith('gt;')) {
        decoded = '>';
        end += 3;
    }
    else if (tail.startsWith('tab;')) {
        decoded = '\t';
        end += 4;
    }
    else if (tail.startsWith('newline;')) {
        decoded = '\n';
        end += 8;
    }
    else if (tail.startsWith('sol;')) {
        decoded = '/';
        end += 4;
    }
    else if (tail.startsWith('num;')) {
        decoded = '#';
        end += 4;
    }
    else if (tail.startsWith('semi;')) {
        decoded = ';';
        end += 5;
    }
    else if (tail.startsWith('lt')) {
        decoded = '<';
        end += 2;
    }
    else if (tail.startsWith('gt')) {
        decoded = '>';
        end += 2;
    }
    else {
        const numeric = numericMetaRefAt(value, cursor);
        if (numeric) {
            decoded = String.fromCodePoint(numeric.codePoint);
            end = numeric.end;
        }
    }
    if (decoded !== null)
        return { decoded, end };
    if (ampLayers > 0)
        return { decoded: '&', end: cursor };
    return { decoded: '&', end: index + 1 };
}
function decodeMetaRefs(value) {
    if (!value.includes('&') || (!value.includes('<') && !PLAIN_META_REF_RE.test(value)))
        return null;
    let starts = new Int32Array(value.length);
    let ends = new Int32Array(value.length);
    for (let i = 0; i < value.length; i++) {
        starts[i] = i;
        ends[i] = i + 1;
    }
    let current = value;
    let anyChanged = false;
    for (let pass = 0; pass < 4; pass++) {
        if (!current.includes('&'))
            break;
        const out = [];
        let nextStarts = null;
        let nextEnds = null;
        let outLen = 0;
        let copied = 0;
        let cursor = 0;
        const fallbackEnd = starts.length > 0 ? ends[starts.length - 1] : 0;
        while (cursor < current.length) {
            const amp = current.indexOf('&', cursor);
            if (amp < 0)
                break;
            const tok = decodedMetaRefAt(current, amp);
            if (tok.end === amp + 1) {
                cursor = tok.end;
                continue;
            }
            if (nextStarts === null || nextEnds === null) {
                nextStarts = new Int32Array(current.length);
                nextEnds = new Int32Array(current.length);
            }
            if (amp > copied) {
                out.push(current.slice(copied, amp));
                nextStarts.set(starts.subarray(copied, amp), outLen);
                nextEnds.set(ends.subarray(copied, amp), outLen);
                outLen += amp - copied;
            }
            const mappedStart = amp < starts.length ? starts[amp] : fallbackEnd;
            const endIdx = tok.end - 1;
            const mappedEnd = endIdx >= 0 && endIdx < ends.length ? ends[endIdx] : fallbackEnd;
            out.push(tok.decoded);
            for (let k = 0; k < tok.decoded.length; k++) {
                nextStarts[outLen] = mappedStart;
                nextEnds[outLen] = mappedEnd;
                outLen++;
            }
            copied = tok.end;
            cursor = tok.end;
        }
        if (nextStarts === null || nextEnds === null)
            break;
        if (copied < current.length) {
            out.push(current.slice(copied));
            nextStarts.set(starts.subarray(copied), outLen);
            nextEnds.set(ends.subarray(copied), outLen);
            outLen += current.length - copied;
        }
        current = out.join('');
        starts = nextStarts.subarray(0, outLen);
        ends = nextEnds.subarray(0, outLen);
        anyChanged = true;
    }
    return anyChanged && current.includes('<') ? { text: current, starts, ends } : null;
}
/** 使用 HTML5 `findHtmlTagEnd` + `isHtml5SelfClosingTag` + 实体解码清理纯折叠分片中的机读块与注释。 */
function stripPlainChunkMeta(text) {
    if (!text.includes('<') && !text.includes('&'))
        return { text, badComment: false };
    const decoded = decodeMetaRefs(text);
    const visible = decoded?.text ?? text;
    const mapRange = (start, end) => {
        if (!decoded)
            return { start, end };
        const len = decoded.starts.length;
        const s = start >= 0 && start < len ? decoded.starts[start] : text.length;
        const last = end - 1;
        const e = last >= 0 && last < len ? decoded.ends[last] : (start < len ? decoded.ends[start] : text.length);
        return { start: s, end: e };
    };
    const stack = createPlainMetaStack();
    const ranges = [];
    let cursor = 0;
    while (cursor < visible.length) {
        const open = visible.indexOf('<', cursor);
        if (open < 0)
            break;
        if (visible.startsWith('<!--', open)) {
            const commentEnd = findHtmlCommentEnd(visible, open);
            if (commentEnd < 0)
                return { text, badComment: true };
            ranges.push(mapRange(open, commentEnd));
            cursor = commentEnd;
            continue;
        }
        const head = parseHtmlTagHead(visible, open);
        if (!head || !isDisplayMetaTagName(head.name)) {
            cursor = open + 1;
            continue;
        }
        const lower = head.name.toLowerCase();
        const tagEnd = findHtmlTagEnd(visible, open);
        if (tagEnd < 0) {
            const mapped = mapRange(open, visible.length);
            ranges.push({ start: mapped.start, end: text.length });
            break;
        }
        const mapped = mapRange(open, tagEnd);
        const slash = !head.closing && isHtml5SelfClosingTag(visible, head.headEnd, tagEnd);
        if (!head.closing) {
            stack.push({ name: lower, start: mapped.start, tokenEnd: mapped.end, slash });
        }
        else {
            const matched = stack.close(lower);
            ranges.push({ start: matched ? matched.start : mapped.start, end: mapped.end });
        }
        cursor = tagEnd;
    }
    for (const opened of stack.items) {
        ranges.push({ start: opened.start, end: opened.slash ? opened.tokenEnd : text.length });
    }
    if (ranges.length === 0)
        return { text, badComment: false };
    ranges.sort((a, b) => a.start - b.start || a.end - b.end);
    const out = [];
    let pos = 0;
    for (const range of ranges) {
        if (range.start > pos)
            out.push(text.slice(pos, range.start));
        pos = Math.max(pos, range.end);
    }
    if (pos < text.length)
        out.push(text.slice(pos));
    return { text: out.join(''), badComment: false };
}
function tidyPlainChunk(text) {
    const normalized = text
        // 保留非空行末且下一行非空时的 CommonMark 硬换行（两空格），其余行尾与空白行空白照常裁剪。
        .replace(/([^\r\n \t])([ \t]+)(?=\r?\n([^\r\n]*))/g, (_m, lead, spaces, nextLine) => lead + (/^ {2,}$/.test(spaces) && nextLine.trim().length > 0 ? '  ' : ''))
        .replace(/^[ \t]+(?=\r?\n)/gm, '')
        .replace(/(\r?\n)(?:\r?\n){2,}/g, '$1$1');
    if (!normalized.includes('\n') && !normalized.includes('\r')) {
        return normalized.trim();
    }
    // 多行文本：线性裁剪首尾纯空白行与末尾空白；首行若达 4 列缩进（CommonMark 缩进代码块）则保留其缩进。
    let out = trimTrailingHorizontalSpaces(trimTrailingBlankLines(trimLeadingBlankLines(normalized)));
    if (!out)
        return '';
    const firstBreak = out.search(/\r\n|\r|\n/);
    const firstLine = firstBreak >= 0 ? out.slice(0, firstBreak) : out;
    if (indentColumns(firstLine) < 4) {
        out = out.replace(/^[ \t]+/, '');
    }
    return out;
}
function maskPlainChunkCode(raw) {
    if (!raw.includes('`') && !raw.includes('~~~'))
        return { masked: raw, sentinel: '', saved: [] };
    const code = markdownCodeScanner(raw);
    const ranges = [];
    const metaOpen = new Map();
    const consumedCloseStarts = new Set();
    let outerCursor = 0;
    let blockedUntil = 0;
    let rejectedSpan = null;
    const advanceMeta = (target) => {
        while (outerCursor < target) {
            const open = raw.indexOf('<', outerCursor);
            if (open < 0 || open >= target) {
                outerCursor = target;
                break;
            }
            if (raw.startsWith('<!--', open)) {
                const end = findHtmlCommentEnd(raw, open);
                if (end < 0) {
                    blockedUntil = raw.length;
                    outerCursor = target;
                    break;
                }
                blockedUntil = Math.max(blockedUntil, end);
                outerCursor = end;
                continue;
            }
            const head = parseHtmlTagHead(raw, open);
            if (!head) {
                outerCursor = open + 1;
                continue;
            }
            const tagEnd = findHtmlTagEnd(raw, open);
            if (tagEnd < 0) {
                if (isDisplayMetaTagName(head.name) && !head.closing) {
                    const lower = head.name.toLowerCase();
                    metaOpen.set(lower, (metaOpen.get(lower) ?? 0) + 1);
                    rejectedSpan = null;
                }
                blockedUntil = raw.length;
                outerCursor = target;
                break;
            }
            if (isDisplayMetaTagName(head.name)) {
                const lower = head.name.toLowerCase();
                const slash = !head.closing && isHtml5SelfClosingTag(raw, head.headEnd, tagEnd);
                if (!head.closing && !slash) {
                    metaOpen.set(lower, (metaOpen.get(lower) ?? 0) + 1);
                    rejectedSpan = null;
                }
                else if (head.closing) {
                    const cur = metaOpen.get(lower) ?? 0;
                    if (cur <= 1)
                        metaOpen.delete(lower);
                    else
                        metaOpen.set(lower, cur - 1);
                    rejectedSpan = null;
                }
            }
            blockedUntil = Math.max(blockedUntil, tagEnd);
            outerCursor = tagEnd;
        }
    };
    const closesMeta = (start, end) => {
        if (metaOpen.size === 0)
            return false;
        if (rejectedSpan && start >= rejectedSpan.from && start < rejectedSpan.failAt && end >= rejectedSpan.failAt) {
            return true;
        }
        const innerOpen = new Map();
        let pos = start;
        while (pos < end) {
            const open = raw.indexOf('<', pos);
            if (open < 0 || open >= end)
                break;
            const head = parseHtmlTagHead(raw, open, end);
            if (!head || !metaOpen.has(head.name.toLowerCase())) {
                pos = open + 1;
                continue;
            }
            const lower = head.name.toLowerCase();
            const tagEnd = findHtmlTagEnd(raw, open, end);
            if (tagEnd < 0)
                break;
            if (!head.closing && isHtml5SelfClosingTag(raw, head.headEnd, tagEnd)) {
                pos = tagEnd;
                continue;
            }
            if (!head.closing) {
                innerOpen.set(lower, (innerOpen.get(lower) ?? 0) + 1);
            }
            else {
                const local = innerOpen.get(lower) ?? 0;
                if (local > 0)
                    innerOpen.set(lower, local - 1);
                else {
                    rejectedSpan = { from: start, end, failAt: open };
                    return true;
                }
            }
            pos = tagEnd;
        }
        return false;
    };
    const tokens = /`+|~{3,}/g;
    for (let token = tokens.exec(raw); token; token = tokens.exec(raw)) {
        const at = token.index;
        advanceMeta(at);
        if (at < blockedUntil)
            continue;
        const fence = code.fence(at);
        if (fence) {
            if (consumedCloseStarts.has(at))
                continue;
            let end = fence.end;
            while (end > at && (raw[end - 1] === '\n' || raw[end - 1] === '\r'))
                end--;
            if (!closesMeta(at, end)) {
                ranges.push({ start: at, end });
                outerCursor = Math.max(outerCursor, fence.end);
                tokens.lastIndex = Math.max(fence.end, at + 1);
            }
            else if (fence.closed) {
                // 拒绝跨外层机读闭合的围栏后，记录其闭合围栏行首，防止该闭合符在机读块结束后反向开启新围栏。
                const closeLineStart = fence.contentEnd;
                const closeLine = raw.slice(closeLineStart, fence.end);
                const closeOffset = closeLine.search(/[`~]/);
                if (closeOffset >= 0)
                    consumedCloseStarts.add(closeLineStart + closeOffset);
            }
            continue;
        }
        const end = code.inlineEnd(at);
        if (end !== null) {
            if (!closesMeta(at, end)) {
                ranges.push({ start: at, end });
                outerCursor = Math.max(outerCursor, end);
                tokens.lastIndex = end;
            }
        }
    }
    if (ranges.length === 0)
        return { masked: raw, sentinel: '', saved: [] };
    const sentinel = pickUnusedSentinel(raw, 'tavernPd');
    const saved = [];
    let buf = '';
    let c = 0;
    for (const [idx, range] of ranges.entries()) {
        buf += raw.slice(c, range.start) + `${sentinel}${idx}${sentinel}`;
        saved.push(raw.slice(range.start, range.end));
        c = range.end;
    }
    buf += raw.slice(c);
    return { masked: buf, sentinel, saved };
}
const LIST_ITEM_INDENT_Y_RE = /([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)/y;
const INLINE_BLOCK_START_RE = /^[ \t]*(?:#{1,6}(?:[ \t]|$)|>|[-+*][ \t]|\d{1,9}[.)][ \t]|`{3,}|~{3,}|\||(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$)/;
const UNICODE_PUNCT_OR_SYM_RE = /[\p{P}\p{S}]/u;
function isAllowedPlainDetailsLinkAttrs(attrs) {
    let href;
    let title;
    for (const [key, val] of attrs) {
        if (!PLAIN_DETAILS_LINK_ATTRS.has(key))
            return null;
        if (key === 'href')
            href = val;
        else if (key === 'title')
            title = val;
    }
    if (!href)
        return null;
    const decodedHref = decodeSummaryEntities(href).trim();
    if (!isSafeHttpUrl(decodedHref))
        return null;
    const decodedTitle = title !== undefined ? decodeSummaryEntities(title).trim() : undefined;
    return decodedTitle !== undefined ? { href: decodedHref, title: decodedTitle } : { href: decodedHref };
}
function hasOddTrailingBackslashes(text) {
    let count = 0;
    for (let i = text.length - 1; i >= 0 && text[i] === '\\'; i--)
        count++;
    return (count & 1) === 1;
}
function isCmSpace(ch) {
    return !ch || /\s/u.test(ch);
}
function isCmPunct(ch) {
    return Boolean(ch) && UNICODE_PUNCT_OR_SYM_RE.test(ch);
}
function resolveSentinelEdgeChar(text, edge, sentinel, saved) {
    if (!text)
        return '';
    if (edge === 'first') {
        if (sentinel && text[0] === sentinel) {
            const close = text.indexOf(sentinel, 1);
            if (close > 1) {
                const idx = Number(text.slice(1, close));
                const original = Number.isInteger(idx) ? saved[idx] : undefined;
                if (original)
                    return original[0] ?? '';
            }
        }
        return text[0];
    }
    const lastIdx = text.length - 1;
    if (sentinel && text[lastIdx] === sentinel) {
        const open = text.lastIndexOf(sentinel, lastIdx - 1);
        if (open >= 0 && open < lastIdx - 1) {
            const idx = Number(text.slice(open + 1, lastIdx));
            const original = Number.isInteger(idx) ? saved[idx] : undefined;
            if (original)
                return original[original.length - 1] ?? '';
        }
    }
    return text[lastIdx];
}
function canFlankEmphasis(before, core, after, marker, sentinel, saved) {
    if (!core || hasOddTrailingBackslashes(core))
        return false;
    const markerChar = marker[0];
    if (before === markerChar || after === markerChar)
        return false;
    if (marker === '**') {
        if (core.includes('**'))
            return false;
    }
    else if (marker === '*') {
        if (core.replace(/\*\*/g, '').includes('*'))
            return false;
    }
    else if (core.includes('~')) {
        return false;
    }
    // `**` 与内层 `*...*`（或 `*` 与内层 `**...**`）在 CommonMark 中合为单个 `***` 定界符串，检测紧邻定界符串之外的真实首尾字符。
    let start = 0;
    let end = core.length;
    if (markerChar === '*') {
        while (start < end && core[start] === '*')
            start++;
        while (end > start && core[end - 1] === '*')
            end--;
        if (start >= end)
            return false;
    }
    const first = resolveSentinelEdgeChar(core.slice(start, end), 'first', sentinel, saved);
    const last = resolveSentinelEdgeChar(core.slice(start, end), 'last', sentinel, saved);
    if (isCmSpace(first) || isCmSpace(last))
        return false;
    const leftFlanking = !isCmPunct(first) || isCmSpace(before) || isCmPunct(before);
    const rightFlanking = !isCmPunct(last) || isCmSpace(after) || isCmPunct(after);
    return leftFlanking && rightFlanking;
}
function formatPlainEmphasisSpan(inner, marker, outerBefore, outerAfter, sentinel, saved) {
    if (!inner)
        return null;
    const lines = inner.split(/\r?\n/);
    if (lines.length > 64)
        return null;
    if (lines.length === 1) {
        const leadLen = inner.length - trimLeadingHorizontalSpaces(inner).length;
        const trailLen = inner.length - trimTrailingHorizontalSpaces(inner).length;
        const core = inner.slice(leadLen, inner.length - trailLen);
        if (!core)
            return null;
        const effBefore = leadLen > 0 ? ' ' : outerBefore;
        const effAfter = trailLen > 0 ? ' ' : outerAfter;
        if (!canFlankEmphasis(effBefore, core, effAfter, marker, sentinel, saved))
            return null;
        return inner.slice(0, leadLen) + marker + core + marker + inner.slice(inner.length - trailLen);
    }
    // 多行强调（<= 64 行）：按空行分段，禁止跨 Markdown 块结构（标题/列表/引用/围栏/表格/分隔线/4 空格代码）。
    const nl = inner.includes('\r\n') ? '\r\n' : '\n';
    const outLines = [];
    let idx = 0;
    let nonBlankParagraphs = 0;
    while (idx < lines.length) {
        if (lines[idx].trim().length === 0) {
            outLines.push(lines[idx]);
            idx++;
            continue;
        }
        const paraStart = idx;
        while (idx < lines.length && lines[idx].trim().length > 0)
            idx++;
        const paraLines = lines.slice(paraStart, idx);
        for (const pl of paraLines) {
            if (indentColumns(pl) >= 4 || INLINE_BLOCK_START_RE.test(pl))
                return null;
        }
        const paraText = paraLines.join(nl);
        const leadLen = paraText.length - trimLeadingHorizontalSpaces(paraText).length;
        const trailLen = paraText.length - trimTrailingHorizontalSpaces(paraText).length;
        const core = paraText.slice(leadLen, paraText.length - trailLen);
        if (!core)
            return null;
        const effBefore = paraStart === 0 ? (leadLen > 0 ? ' ' : outerBefore) : '\n';
        const effAfter = idx === lines.length ? (trailLen > 0 ? ' ' : outerAfter) : '\n';
        if (!canFlankEmphasis(effBefore, core, effAfter, marker, sentinel, saved))
            return null;
        outLines.push(paraText.slice(0, leadLen) + marker + core + marker + paraText.slice(paraText.length - trailLen));
        nonBlankParagraphs++;
    }
    return nonBlankParagraphs > 0 ? outLines.join(nl) : null;
}
function escapePlainLinkLabel(label, sentinel) {
    if (!label || label.includes('\n') || label.includes('\r'))
        return null;
    if (!sentinel || !label.includes(sentinel)) {
        return label.replace(/([\\[\]|])/g, '\\$1');
    }
    const out = [];
    let pos = 0;
    while (pos < label.length) {
        const s = label.indexOf(sentinel, pos);
        if (s < 0) {
            out.push(label.slice(pos).replace(/([\\[\]|])/g, '\\$1'));
            break;
        }
        if (s > pos)
            out.push(label.slice(pos, s).replace(/([\\[\]|])/g, '\\$1'));
        const e = label.indexOf(sentinel, s + 1);
        if (e < 0)
            return null;
        out.push(label.slice(s, e + 1));
        pos = e + 1;
    }
    return out.join('');
}
/**
 * Ruling A：单趟 O(n) 栈式内联安全 HTML → 纯 Markdown 转换（`sanitizePlainDetailsChunk` 内、代码还原与 `hasResidualTag` 之前执行）。
 * 仅处理严格无属性格式标签（`b`/`strong`/`i`/`em`/`s`/`del`/`strike`/`u`/`small`/`mark`/`code`/`kbd`/`ruby`/`rb`/`rt`/`rp`）
 * 与白名单属性 `http(s)` `<a>`；任意不平衡、超深（>16）、含禁止属性或无法满足 CommonMark 两侧定界符规则的标签
 * 均原样保留为原始 HTML，由随后的 `hasResidualTag(tidied)` 强制 fail-closed 返回 `null` 回退 iframe。
 */
function convertPlainDetailsSafeInlineHtml(text, initialSentinel, saved) {
    if (!text.includes('<'))
        return { text, sentinel: initialSentinel };
    let sentinel = initialSentinel;
    const ensureSentinel = () => {
        if (!sentinel)
            sentinel = pickUnusedSentinel(text, 'tavernPd');
        return sentinel;
    };
    const stashCodeSpan = (codeSpan) => {
        const s = ensureSentinel();
        const idx = saved.length;
        saved.push(codeSpan);
        return `${s}${idx}${s}`;
    };
    const scanTagEnd = createHtmlTagEndScanner(text);
    const root = { tag: '', marker: null, openRaw: '', parts: [], hasRawHtml: false };
    const frames = [root];
    const pushRaw = (chunk, markRawHtml) => {
        const top = frames[frames.length - 1];
        if (chunk)
            top.parts.push(chunk);
        if (markRawHtml)
            top.hasRawHtml = true;
    };
    const flushOpenFramesRaw = () => {
        while (frames.length > 1) {
            const f = frames.pop();
            const parent = frames[frames.length - 1];
            parent.parts.push(f.openRaw, ...f.parts);
            parent.hasRawHtml = true;
        }
    };
    const resolveBeforeChar = () => {
        for (let fi = frames.length - 1; fi >= 0; fi--) {
            const parts = frames[fi].parts;
            for (let pi = parts.length - 1; pi >= 0; pi--) {
                const part = parts[pi];
                if (part.length > 0)
                    return resolveSentinelEdgeChar(part, 'last', sentinel, saved);
            }
        }
        return '';
    };
    const resolveAfterChar = (pos) => {
        let p = pos;
        // 跳过紧随当前关闭标签之后的外层祖先同栈闭合标签（如 `<b><i>x</i></b>`），探测真实外部右侧字符。
        for (let fi = frames.length - 1; fi >= 1 && p < text.length; fi--) {
            if (text[p] !== '<' || text[p + 1] !== '/')
                break;
            const nextHead = parseHtmlTagHead(text, p);
            if (!nextHead || !nextHead.closing || nextHead.name.toLowerCase() !== frames[fi].tag)
                break;
            const nextEnd = scanTagEnd(nextHead.headEnd);
            if (nextEnd <= 0 || !/^[ \t]*$/.test(text.slice(nextHead.headEnd, nextEnd - 1)))
                break;
            p = nextEnd;
        }
        if (p >= text.length)
            return '';
        return resolveSentinelEdgeChar(text.slice(p), 'first', sentinel, saved);
    };
    let cursor = 0;
    let i = 0;
    while (i < text.length) {
        const lt = text.indexOf('<', i);
        if (lt < 0)
            break;
        if (lt > cursor)
            pushRaw(text.slice(cursor, lt), false);
        cursor = lt;
        AUTOLINK_CANDIDATE_RE.lastIndex = lt;
        const autolink = AUTOLINK_CANDIDATE_RE.exec(text);
        if (autolink && isAutolinkToken(autolink[0])) {
            pushRaw(autolink[0], false);
            cursor = AUTOLINK_CANDIDATE_RE.lastIndex;
            i = AUTOLINK_CANDIDATE_RE.lastIndex;
            continue;
        }
        const head = parseHtmlTagHead(text, lt);
        if (!head) {
            pushRaw('<', false);
            cursor = lt + 1;
            i = lt + 1;
            continue;
        }
        const lower = head.name.toLowerCase();
        const isKnownInline = PLAIN_DETAILS_INLINE_FORMAT_TAGS.has(lower) || lower === 'a';
        const tagEnd = scanTagEnd(head.headEnd);
        if (!isKnownInline || tagEnd <= 0) {
            const rawEnd = tagEnd > 0 ? tagEnd : head.headEnd;
            // 紧跟标识符的纯泛型（如 `Array<string>`）保留为普通文本，不标记 rawHtml；其余真实标签标记 rawHtml 触发外层 fail-closed。
            const isGeneric = tagEnd > 0 && !head.closing && !head.name.includes(':')
                && !isKnownHtmlElementName(head.name) && !isDisplayMetaTagName(head.name)
                && !CUSTOM_ELEMENT_NAME_RE.test(head.name)
                && text.slice(head.headEnd, tagEnd - 1).trim().length === 0
                && lt > 0 && /[A-Za-z0-9_$\])]/.test(text[lt - 1]);
            pushRaw(text.slice(lt, rawEnd), !isGeneric);
            cursor = rawEnd;
            i = rawEnd;
            continue;
        }
        const rawToken = text.slice(lt, tagEnd);
        const rawAttrs = text.slice(head.headEnd, tagEnd - 1);
        const top = frames[frames.length - 1];
        const inCode = top.tag === 'code' || top.tag === 'kbd';
        const isRubyChild = lower === 'rb' || lower === 'rt' || lower === 'rp';
        if (!head.closing) {
            if (inCode || frames.length > 16 || isHtml5SelfClosingTag(text, head.headEnd, tagEnd)) {
                pushRaw(rawToken, true);
                cursor = tagEnd;
                i = tagEnd;
                continue;
            }
            if (lower === 'a') {
                const hasAncestorLink = frames.some(f => f.tag === 'a');
                const attrs = hasAncestorLink ? null : parseStrictHtmlAttrs(rawAttrs);
                const link = attrs ? isAllowedPlainDetailsLinkAttrs(attrs) : null;
                if (!link) {
                    pushRaw(rawToken, true);
                    cursor = tagEnd;
                    i = tagEnd;
                    continue;
                }
                frames.push({ tag: 'a', marker: null, openRaw: rawToken, link, parts: [], hasRawHtml: false });
                cursor = tagEnd;
                i = tagEnd;
                continue;
            }
            if (!/^[ \t]*$/.test(rawAttrs)
                || (isRubyChild && !frames.some(f => f.tag === 'ruby'))
                || (lower === 'ruby' && frames.some(f => f.tag === 'ruby'))) {
                pushRaw(rawToken, true);
                cursor = tagEnd;
                i = tagEnd;
                continue;
            }
            const marker = (lower === 'b' || lower === 'strong')
                ? '**'
                : (lower === 'i' || lower === 'em')
                    ? '*'
                    : (lower === 's' || lower === 'del' || lower === 'strike')
                        ? '~~'
                        : null;
            frames.push({ tag: lower, marker, openRaw: rawToken, parts: [], hasRawHtml: false });
            cursor = tagEnd;
            i = tagEnd;
            continue;
        }
        // 闭合标签：仅接受严格无属性且与栈顶精确匹配的 LIFO 闭合；失配直接将全部未闭合帧原样吐出触发 fail-closed。
        if (!/^[ \t]*$/.test(rawAttrs) || frames.length <= 1 || top.tag !== lower) {
            if (inCode && top.tag !== lower) {
                pushRaw(rawToken, true);
            }
            else {
                flushOpenFramesRaw();
                pushRaw(rawToken, true);
            }
            cursor = tagEnd;
            i = tagEnd;
            continue;
        }
        const frame = frames.pop();
        const inner = frame.parts.join('');
        const parent = frames[frames.length - 1];
        let converted = null;
        if (!frame.hasRawHtml) {
            if (frame.tag === 'code' || frame.tag === 'kbd') {
                if (!/\r?\n[ \t]*\r?\n/.test(inner) && (!sentinel || !inner.includes(sentinel))) {
                    const decodedRaw = decodeSummaryEntities(inner);
                    if (!/\r?\n[ \t]*\r?\n/.test(decodedRaw)) {
                        const rawLines = inner.split(/\r?\n/);
                        const decLines = decodedRaw.split(/\r?\n/);
                        let safeLines = true;
                        for (let li = 1; li < rawLines.length; li++) {
                            if (INLINE_BLOCK_START_RE.test(rawLines[li])) {
                                safeLines = false;
                                break;
                            }
                        }
                        if (safeLines) {
                            for (let li = 1; li < decLines.length; li++) {
                                if (INLINE_BLOCK_START_RE.test(decLines[li])) {
                                    safeLines = false;
                                    break;
                                }
                            }
                        }
                        if (safeLines) {
                            const decoded = decodedRaw.replace(/\r?\n/g, ' ');
                            if (decoded.length > 0)
                                converted = stashCodeSpan(wrapMarkdownCodeSpan(decoded));
                        }
                    }
                }
            }
            else if (frame.tag === 'rp') {
                converted = '';
            }
            else if (frame.tag === 'rt') {
                const trimmed = inner.trim();
                converted = trimmed ? `(${trimmed})` : '';
            }
            else if (frame.tag === 'ruby' || frame.tag === 'rb') {
                converted = inner;
            }
            else if (frame.tag === 'u' || frame.tag === 'small' || frame.tag === 'mark') {
                if (inner.split(/\r?\n/).length <= 64)
                    converted = inner;
            }
            else if (frame.tag === 'a' && frame.link) {
                const trimmed = inner.trim();
                const escapedLabel = trimmed ? escapePlainLinkLabel(trimmed, sentinel) : null;
                if (escapedLabel) {
                    const safeUrl = frame.link.href.replace(/\\/g, '%5C').replace(/\(/g, '%28').replace(/\)/g, '%29');
                    const safeTitle = frame.link.title && !/[\r\n"\\]/.test(frame.link.title) ? ` "${frame.link.title}"` : '';
                    converted = `[${escapedLabel}](${safeUrl}${safeTitle})`;
                }
            }
            else if (frame.marker) {
                const hasSameAncestorMarker = frames.some(f => f.marker === frame.marker);
                if (hasSameAncestorMarker) {
                    converted = inner;
                }
                else {
                    const before = resolveBeforeChar();
                    const after = resolveAfterChar(tagEnd);
                    converted = formatPlainEmphasisSpan(inner, frame.marker, before, after, sentinel, saved);
                }
            }
        }
        if (converted !== null) {
            if (converted)
                parent.parts.push(converted);
        }
        else {
            parent.parts.push(frame.openRaw, inner, rawToken);
            parent.hasRawHtml = true;
        }
        cursor = tagEnd;
        i = tagEnd;
    }
    if (cursor < text.length)
        pushRaw(text.slice(cursor), false);
    flushOpenFramesRaw();
    return { text: root.parts.join(''), sentinel };
}
/** 从单个纯折叠分片收集所有独占行自定义伪标签键（先遮蔽代码并清理机读块与 `{{// ...}}`）。 */
function collectChunkStandaloneCustomTagNames(raw, out, lowerTexts) {
    if (!raw || !raw.includes('<'))
        return;
    const { masked } = maskPlainChunkCode(raw);
    const metaResult = stripPlainChunkMeta(masked);
    if (metaResult.badComment)
        return;
    const stripped = metaResult.text.includes('{{')
        ? metaResult.text.replace(ST_COMMENT_MACRO_RE, '')
        : metaResult.text;
    if (!stripped.includes('<'))
        return;
    if (lowerTexts)
        lowerTexts.push(stripped);
    const lineBreak = /\r?\n/g;
    let start = 0;
    for (let match = lineBreak.exec(stripped); match; match = lineBreak.exec(stripped)) {
        const standalone = extractStandaloneCustomTagLine(stripped.slice(start, match.index));
        if (standalone)
            for (const name of standalone.names)
                out.add(name);
        start = lineBreak.lastIndex;
    }
    const tail = extractStandaloneCustomTagLine(stripped.slice(start));
    if (tail)
        for (const name of tail.names)
            out.add(name);
}
/**
 * 统一纯 `<details>` 正文 Markdown 分片净化器（`validatePlainDetailsBody` 与 `parseDetailsBody` 共用）：
 * PUA 单字符代码保护 → HTML5 机读块/注释清理（含实体解码）→ `{{// ...}}` 注释宏 → 自定义/协议标签清理
 * → Ruling A 安全内联 HTML → 纯 Markdown 转换 → 代码还原 → `tidyPlainChunk` → HTML5 fail-closed `hasResidualTag` 校验。
 * 任何残留未允许标签或畸形注释均返回 `null`，从结构上杜绝 `isPlainDetailsStructure` 与 `parsePlainDetailsBlocks` 漂移。
 */
export function sanitizePlainDetailsChunk(raw, extraCustomTagNames, extraLowerPaired) {
    if (!raw)
        return '';
    const { masked, sentinel: initialSentinel, saved } = maskPlainChunkCode(raw);
    const metaResult = stripPlainChunkMeta(masked);
    if (metaResult.badComment)
        return null;
    const stripped = metaResult.text.includes('{{')
        ? metaResult.text.replace(ST_COMMENT_MACRO_RE, '')
        : metaResult.text;
    const customCleaned = stripProtocolTags(stripCustomTags(stripped, extraCustomTagNames, extraLowerPaired && extraLowerPaired.size > 0 ? { extraLowerPaired } : undefined));
    const { text: cleaned, sentinel } = convertPlainDetailsSafeInlineHtml(customCleaned, initialSentinel, saved);
    const restored = sentinel
        ? cleaned.replace(new RegExp(`${sentinel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)${sentinel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g'), (_m, idx) => saved[Number(idx)] ?? '')
        : cleaned;
    const tidied = tidyPlainChunk(restored);
    if (!tidied)
        return '';
    return hasResidualTag(tidied) ? null : tidied;
}
/**
 * 共享纯 `<details>` 正文扫描器：`plainDetails` 解析与 `countPlainDetailsBlocks` / `isPlainDetailsStructure`
 * 复用同一套注释剥离、`<br>`/`<hr>` 归一化（CommonMark 硬换行 + 引用块/表格/列表续段守卫）、嵌套折叠与 HTML5 fail-closed 边界检查。
 */
function scanPlainDetailsBody(body, onMarkdown, onNestedDetails) {
    const chunks = [];
    let chunkStart = 0;
    const flushMarkdown = (endPos) => {
        if (endPos > chunkStart)
            chunks.push(body.slice(chunkStart, endPos));
        chunkStart = endPos;
        if (chunks.length === 0)
            return true;
        const raw = chunks.join('');
        chunks.length = 0;
        return onMarkdown(raw);
    };
    const code = markdownCodeScanner(body);
    const tableLines = findGfmTableLines(body, code);
    const lineStarts = [];
    if (tableLines.size > 0) {
        lineStarts.push(0);
        for (let idx = body.indexOf('\n'); idx >= 0; idx = body.indexOf('\n', idx + 1)) {
            lineStarts.push(idx + 1);
        }
    }
    let tableLineCursor = 0;
    const isInTableLine = (pos) => {
        if (tableLines.size === 0)
            return false;
        while (tableLineCursor + 1 < lineStarts.length && lineStarts[tableLineCursor + 1] <= pos)
            tableLineCursor++;
        return tableLines.has(tableLineCursor);
    };
    // 单调前向追踪当前行首、下一个换行符与行内非空白字符，杜绝单行多 `<br>`/`<hr>`/`<details>` 的 O(N^2) 退化。
    let curLineStart = 0;
    let nextBodyNl = body.indexOf('\n', 0);
    let lineContentCursor = 0;
    let lineHasNonSpace = false;
    const advanceCurLineStart = (pos) => {
        while (nextBodyNl >= 0 && nextBodyNl < pos) {
            curLineStart = nextBodyNl + 1;
            lineContentCursor = curLineStart;
            lineHasNonSpace = false;
            nextBodyNl = body.indexOf('\n', curLineStart);
        }
        return curLineStart;
    };
    const hasContentBeforeOnLine = (contentMinStart, pos) => {
        if (lineHasNonSpace && lineContentCursor >= contentMinStart)
            return true;
        let p = Math.max(contentMinStart, lineContentCursor);
        while (p < pos) {
            const ch = body[p];
            if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n' && ch !== '\f') {
                lineHasNonSpace = true;
                lineContentCursor = pos;
                return true;
            }
            p++;
        }
        lineContentCursor = pos;
        return false;
    };
    const trimChunksTrailingHorizontalSpaces = () => {
        while (chunks.length > 0) {
            const last = chunks[chunks.length - 1];
            const trimmed = trimTrailingHorizontalSpaces(last);
            if (trimmed.length === last.length)
                break;
            if (trimmed.length === 0)
                chunks.pop();
            else {
                chunks[chunks.length - 1] = trimmed;
                break;
            }
        }
    };
    let lastNonSpacePos = body.length - 1;
    while (lastNonSpacePos >= 0 && isHtmlSpace(body[lastNonSpacePos]))
        lastNonSpacePos--;
    const scanTagEnd = createHtmlTagEndScanner(body);
    let pairedLowerLabels;
    const getPairedLowerLabels = () => {
        if (pairedLowerLabels === undefined)
            pairedLowerLabels = collectLowercaseMultiWordPairs([body]);
        return pairedLowerLabels;
    };
    let nextEq = body.indexOf('=', 0);
    let nextEqNl = body.indexOf('\n', 0);
    let nextEqCr = body.indexOf('\r', 0);
    const hasEqOnSameLine = (from) => {
        while (nextEq >= 0 && nextEq < from)
            nextEq = body.indexOf('=', nextEq + 1);
        if (nextEq < 0)
            return false;
        while (nextEqNl >= 0 && nextEqNl < from)
            nextEqNl = body.indexOf('\n', nextEqNl + 1);
        while (nextEqCr >= 0 && nextEqCr < from)
            nextEqCr = body.indexOf('\r', nextEqCr + 1);
        const lineEnd = nextEqNl >= 0 && nextEqCr >= 0
            ? Math.min(nextEqNl, nextEqCr)
            : (nextEqNl >= 0 ? nextEqNl : (nextEqCr >= 0 ? nextEqCr : body.length));
        return nextEq < lineEnd;
    };
    const tokens = /<|`+|~{3,}/g;
    for (let token = tokens.exec(body); token; token = tokens.exec(body)) {
        const at = token.index;
        if (token[0] !== '<') {
            const fence = code.fence(at);
            const inlineEnd = fence ? null : code.inlineEnd(at);
            const end = detailsSafeCodeEnd(body, at, code);
            if (end !== null) {
                tokens.lastIndex = end;
                continue;
            }
            // 合法闭合围栏或行内代码因含不安全 `<details>`/`<!--` 被 `detailsSafeCodeEnd` 拒绝时，
            // 必须立即回退 `false`，绝不跌落进代码内部伪造嵌套 `<details>`。
            if (fence?.closed || inlineEnd !== null)
                return false;
            continue;
        }
        if (body.startsWith('<!--', at)) {
            const commentEnd = findHtmlCommentEnd(body, at);
            if (commentEnd < 0)
                return false;
            if (at > chunkStart)
                chunks.push(body.slice(chunkStart, at));
            chunkStart = commentEnd;
            tokens.lastIndex = commentEnd;
            continue;
        }
        if (body.startsWith('<!', at) || body.startsWith('<?', at))
            return false;
        DETAILS_OPEN_HEAD_Y_RE.lastIndex = at;
        if (DETAILS_OPEN_HEAD_Y_RE.exec(body)) {
            const lineStart = advanceCurLineStart(at);
            // 支持引用块包裹的嵌套 `<details>`（如 `> <details>\n> <summary>内</summary>\n> 内容\n> </details>`）。
            const beforeTag = body.slice(lineStart, at);
            const quoteDepth = countQuoteDepthStr(beforeTag);
            const pureQuoteBeforeTag = quoteDepth > 0 && stripQuoteDepthStr(beforeTag, quoteDepth).trim().length === 0;
            if (pureQuoteBeforeTag) {
                const nestedCloseEnd = findPlainDetailsCloseEnd(body, at, code);
                if (nestedCloseEnd !== null) {
                    const rawNested = body.slice(lineStart, nestedCloseEnd);
                    const unwrapped = unwrapBlockquotedDetails(rawNested);
                    if (unwrapped !== rawNested) {
                        if (!flushMarkdown(lineStart))
                            return false;
                        const nestedNext = onNestedDetails(lineStart, code);
                        if (nestedNext === null)
                            return false;
                        chunkStart = nestedNext;
                        tokens.lastIndex = nestedNext;
                        continue;
                    }
                }
            }
            if (!flushMarkdown(at))
                return false;
            const nestedNext = onNestedDetails(at, code);
            if (nestedNext === null)
                return false;
            chunkStart = nestedNext;
            tokens.lastIndex = nestedNext;
            continue;
        }
        BR_HEAD_Y_RE.lastIndex = at;
        if (BR_HEAD_Y_RE.exec(body)) {
            BR_PLAIN_RE.lastIndex = at;
            const br = BR_PLAIN_RE.exec(body);
            if (!br)
                return false;
            if (at > chunkStart)
                chunks.push(body.slice(chunkStart, at));
            let endPos = BR_PLAIN_RE.lastIndex;
            let brCount = 1;
            while (endPos < body.length) {
                let ws = endPos;
                while (ws < body.length && (body[ws] === ' ' || body[ws] === '\t'))
                    ws++;
                BR_PLAIN_RE.lastIndex = ws;
                if (!BR_PLAIN_RE.exec(body))
                    break;
                endPos = BR_PLAIN_RE.lastIndex;
                brCount++;
            }
            TRAILING_BREAK_Y_RE.lastIndex = endPos;
            const trailingBreak = TRAILING_BREAK_Y_RE.exec(body);
            const lineStart = advanceCurLineStart(at);
            QUOTE_PREFIX_Y_RE.lastIndex = lineStart;
            const qm = QUOTE_PREFIX_Y_RE.exec(body);
            const quotePrefix = qm && QUOTE_PREFIX_Y_RE.lastIndex <= at ? qm[0] : '';
            const quoteDepth = quotePrefix ? countQuoteDepthStr(quotePrefix) : 0;
            if (isInTableLine(at)) {
                // 表格单元格内收拢 `<br>` 两侧水平空白为单空格，避免 `| 火焰 <br/> 灼烧 |` 变成三空格。
                trimChunksTrailingHorizontalSpaces();
                while (endPos < body.length && (body[endPos] === ' ' || body[endPos] === '\t'))
                    endPos++;
                chunks.push(' ');
            }
            else if (brCount >= 2) {
                const qTrim = quotePrefix.trimEnd();
                if (trailingBreak) {
                    endPos = TRAILING_BREAK_Y_RE.lastIndex;
                    if (!quotePrefix) {
                        chunks.push('\n\n');
                    }
                    else if (endPos > lastNonSpacePos) {
                        chunks.push('\n');
                    }
                    else if (countQuoteDepthAt(body, endPos) >= quoteDepth) {
                        chunks.push(`\n${qTrim}\n`);
                    }
                    else {
                        // 下一行脱离当前引用层级时用空行自然结束引用块，不把无引用正文拉入引用。
                        chunks.push('\n\n');
                    }
                }
                else {
                    // 列表项同行 `<br><br>续段说明` 补齐列表项内容缩进，使续段保持归属当前列表项（遇到新列表项时不缩进）。
                    LIST_ITEM_INDENT_Y_RE.lastIndex = lineStart + quotePrefix.length;
                    const listMatch = LIST_ITEM_INDENT_Y_RE.exec(body);
                    let listIndent = '';
                    if (listMatch && LIST_ITEM_INDENT_Y_RE.lastIndex <= at && endPos <= lastNonSpacePos) {
                        let afterWs = endPos;
                        while (afterWs < body.length && (body[afterWs] === ' ' || body[afterWs] === '\t'))
                            afterWs++;
                        LIST_MARKER_HEAD_Y_RE.lastIndex = afterWs;
                        if (afterWs < body.length && body[afterWs] !== '\n' && body[afterWs] !== '\r' && !LIST_MARKER_HEAD_Y_RE.exec(body)) {
                            listIndent = ' '.repeat(indentColumns(listMatch[1].replace(/\S/g, ' ')));
                            endPos = afterWs;
                        }
                    }
                    if (!quotePrefix) {
                        chunks.push(listIndent ? `\n\n${listIndent}` : '\n\n');
                    }
                    else if (endPos <= lastNonSpacePos) {
                        chunks.push(`\n${qTrim}\n${quotePrefix}${listIndent}`);
                    }
                }
            }
            else if (trailingBreak) {
                const hasContentBefore = hasContentBeforeOnLine(lineStart + quotePrefix.length, at);
                const breakStart = TRAILING_BREAK_Y_RE.lastIndex - trailingBreak[1].length;
                const afterBreak = TRAILING_BREAK_Y_RE.lastIndex;
                const nextBounds = lineBoundsAt(body, afterBreak);
                const nextLine = body.slice(afterBreak, nextBounds.end);
                const nextTrimmed = nextLine.trim();
                const nextContinues = nextTrimmed.length > 0
                    && (quoteDepth === 0 || countQuoteDepthStr(nextLine) >= quoteDepth);
                // 行内有前置正文且下一行非空续行时，先裁剪前置水平空白（含制表符）再发出 CommonMark 两空格硬换行。
                if (hasContentBefore && nextContinues) {
                    trimChunksTrailingHorizontalSpaces();
                    chunks.push('  ');
                }
                endPos = breakStart;
            }
            else {
                const hasContentBefore = hasContentBeforeOnLine(lineStart + quotePrefix.length, at);
                const restHasContent = endPos <= lastNonSpacePos;
                if (hasContentBefore && restHasContent) {
                    trimChunksTrailingHorizontalSpaces();
                    chunks.push('  ', '\n' + quotePrefix);
                }
                else {
                    chunks.push(quotePrefix ? `\n${quotePrefix}` : '\n');
                }
            }
            chunkStart = endPos;
            tokens.lastIndex = endPos;
            continue;
        }
        HR_HEAD_Y_RE.lastIndex = at;
        if (HR_HEAD_Y_RE.exec(body)) {
            HR_PLAIN_RE.lastIndex = at;
            const hr = HR_PLAIN_RE.exec(body);
            if (!hr)
                return false;
            // GFM 表格单元格内 `<hr>` 无法以 Markdown 分隔线表示，直接回退 iframe 避免撕裂表格。
            if (isInTableLine(at))
                return false;
            if (at > chunkStart)
                chunks.push(body.slice(chunkStart, at));
            let endPos = HR_PLAIN_RE.lastIndex;
            const lineStart = advanceCurLineStart(at);
            QUOTE_PREFIX_Y_RE.lastIndex = lineStart;
            const qm = QUOTE_PREFIX_Y_RE.exec(body);
            const quotePrefix = qm && QUOTE_PREFIX_Y_RE.lastIndex <= at ? qm[0] : '';
            const quoteDepth = quotePrefix ? countQuoteDepthStr(quotePrefix) : 0;
            if (quotePrefix) {
                const qTrim = quotePrefix.trimEnd();
                const hasContentBefore = hasContentBeforeOnLine(lineStart + quotePrefix.length, at);
                // 引用块内使用 `***` 而非 `---`，避免紧跟段落行时被 CommonMark 误解析为 Setext 二级标题；
                // 且仅在后续确有同层引用内容时才补引用空行，避免文末残留空 `>` 或把无引用续行拉入引用块。
                const lead = hasContentBefore ? `\n${qTrim}\n${quotePrefix}` : '';
                TRAILING_BREAK_Y_RE.lastIndex = endPos;
                const trailingBreak = TRAILING_BREAK_Y_RE.exec(body);
                if (trailingBreak) {
                    endPos = TRAILING_BREAK_Y_RE.lastIndex;
                    if (endPos > lastNonSpacePos) {
                        chunks.push(`${lead}***\n`);
                    }
                    else if (countQuoteDepthAt(body, endPos) >= quoteDepth) {
                        chunks.push(`${lead}***\n${qTrim}\n`);
                    }
                    else {
                        chunks.push(`${lead}***\n\n`);
                    }
                }
                else if (endPos <= lastNonSpacePos) {
                    chunks.push(`${lead}***\n${qTrim}\n${quotePrefix}`);
                }
                else {
                    chunks.push(`${lead}***`);
                }
            }
            else {
                chunks.push('\n\n---\n\n');
            }
            chunkStart = endPos;
            tokens.lastIndex = endPos;
            continue;
        }
        AUTOLINK_CANDIDATE_RE.lastIndex = at;
        const autolink = AUTOLINK_CANDIDATE_RE.exec(body);
        if (autolink && isAutolinkToken(autolink[0])) {
            tokens.lastIndex = AUTOLINK_CANDIDATE_RE.lastIndex;
            continue;
        }
        // HTML5 fail-closed 标签检查：即使属性含未平衡引号或 `<`（如 `<img src=x" onerror=foo>`）也严格拦截。
        const head = parseHtmlTagHead(body, at);
        if (head) {
            const tagEnd = scanTagEnd(head.headEnd);
            if (isDisplayMetaTagName(head.name)) {
                if (tagEnd < 0) {
                    // 未闭合机读开标签至分片末尾，交由 `sanitizePlainDetailsChunk` 整段隐藏。
                    tokens.lastIndex = body.length;
                    continue;
                }
                const lower = head.name.toLowerCase();
                if (!head.closing && !isHtml5SelfClosingTag(body, head.headEnd, tagEnd)) {
                    // 跳过配对机读块内部文本（如 `<UpdateVariable>{"html":"<b>hi</b>"}</UpdateVariable>`），交由分片净化器剥离。
                    const metaStack = createPlainMetaStack();
                    metaStack.push({ name: lower, slash: false });
                    let probe = tagEnd;
                    while (probe < body.length && metaStack.size > 0) {
                        const nextLt = body.indexOf('<', probe);
                        if (nextLt < 0) {
                            probe = body.length;
                            break;
                        }
                        const innerHead = parseHtmlTagHead(body, nextLt);
                        if (!innerHead || !isDisplayMetaTagName(innerHead.name)) {
                            probe = nextLt + 1;
                            continue;
                        }
                        const innerEnd = scanTagEnd(innerHead.headEnd);
                        if (innerEnd < 0) {
                            probe = body.length;
                            break;
                        }
                        const innerLower = innerHead.name.toLowerCase();
                        const innerSlash = !innerHead.closing && isHtml5SelfClosingTag(body, innerHead.headEnd, innerEnd);
                        if (!innerHead.closing)
                            metaStack.push({ name: innerLower, slash: innerSlash });
                        else
                            metaStack.close(innerLower);
                        probe = innerEnd;
                    }
                    tokens.lastIndex = probe;
                    continue;
                }
                tokens.lastIndex = tagEnd;
                continue;
            }
            if (tagEnd > 0) {
                const rawToken = body.slice(at, tagEnd);
                if (isMultiWordPseudoTagToken(rawToken)) {
                    tokens.lastIndex = tagEnd;
                    continue;
                }
                const lowerMulti = parseLowercaseMultiWordToken(rawToken);
                if (lowerMulti && getPairedLowerLabels()?.has(lowerMulti.label)) {
                    tokens.lastIndex = tagEnd;
                    continue;
                }
                const lower = head.name.toLowerCase();
                if (PLAIN_DETAILS_INLINE_FORMAT_TAGS.has(lower)) {
                    if (!isHtml5SelfClosingTag(body, head.headEnd, tagEnd) && /^[ \t]*$/.test(body.slice(head.headEnd, tagEnd - 1))) {
                        tokens.lastIndex = tagEnd;
                        continue;
                    }
                    return false;
                }
                if (lower === 'a') {
                    if (head.closing) {
                        if (/^[ \t]*$/.test(body.slice(head.headEnd, tagEnd - 1))) {
                            tokens.lastIndex = tagEnd;
                            continue;
                        }
                        return false;
                    }
                    if (!isHtml5SelfClosingTag(body, head.headEnd, tagEnd)) {
                        const attrs = parseStrictHtmlAttrs(body.slice(head.headEnd, tagEnd - 1));
                        if (attrs && isAllowedPlainDetailsLinkAttrs(attrs)) {
                            tokens.lastIndex = tagEnd;
                            continue;
                        }
                    }
                    return false;
                }
            }
            if (isKnownHtmlElementName(head.name))
                return false;
            if (CUSTOM_ELEMENT_NAME_RE.test(head.name))
                return false;
            if (tagEnd < 0) {
                if (head.closing)
                    return false;
                if (hasEqOnSameLine(head.headEnd))
                    return false;
                continue;
            }
            const attrs = body.slice(head.headEnd, tagEnd - 1);
            if (!head.closing && attrs.includes('=')) {
                if (hasEventHandlerAttr(attrs))
                    return false;
                const lineStart = advanceCurLineStart(at);
                const bounds = lineBoundsAt(body, lineStart);
                const isStandaloneAttrPseudo = extractStandaloneCustomTagLine(body.slice(lineStart, bounds.end)) !== null;
                const trimmedRight = trimTrailingHorizontalSpaces(attrs);
                const cleanedTail = (trimmedRight.endsWith('/') ? trimmedRight.slice(0, -1) : trimmedRight).trim();
                const isInlineAttrProtocol = isProtocolTagName(head.name)
                    && (attrs[0] === ' ' || attrs[0] === '\t')
                    && isValidTagAttributesTail(cleanedTail);
                if (!isStandaloneAttrPseudo && !isInlineAttrProtocol)
                    return false;
            }
            tokens.lastIndex = tagEnd;
        }
    }
    return flushMarkdown(body.length);
}
/** 解析单个 `<details>` 块的头部（`open`、可选 `<summary>` 及配对 `</details>`），供校验与构建共享。 */
export function locatePlainDetailsEnvelope(text, start, code, blockquotedSummaryProbe = false) {
    DETAILS_OPEN_RE.lastIndex = start;
    const openMatch = DETAILS_OPEN_RE.exec(text);
    if (!openMatch)
        return null;
    const open = Boolean(openMatch[1]);
    const openEnd = DETAILS_OPEN_RE.lastIndex;
    let bodyStart = skipIgnorableHtml(text, openEnd);
    if (bodyStart === null)
        return null;
    let summary = null;
    let summaryProbe = bodyStart;
    if (blockquotedSummaryProbe) {
        while (summaryProbe < text.length) {
            QUOTE_PREFIX_Y_RE.lastIndex = summaryProbe;
            const qm = QUOTE_PREFIX_Y_RE.exec(text);
            if (!qm)
                break;
            const afterQuote = skipIgnorableHtml(text, QUOTE_PREFIX_Y_RE.lastIndex);
            if (afterQuote === null || afterQuote <= summaryProbe)
                break;
            summaryProbe = afterQuote;
        }
    }
    let summaryHasCodeSyntax = text.slice(openEnd, summaryProbe).includes('`');
    SUMMARY_HEAD_Y_RE.lastIndex = summaryProbe;
    if (SUMMARY_HEAD_Y_RE.exec(text)) {
        const matchedOpen = matchPlainSummaryOpen(text, summaryProbe);
        if (!matchedOpen)
            return null;
        if (matchedOpen.selfClosing) {
            summary = '';
            bodyStart = matchedOpen.end;
        }
        else {
            const parsedSummary = scanPlainSummary(text, matchedOpen.end);
            if (!parsedSummary)
                return null;
            summary = parsedSummary.summary;
            bodyStart = parsedSummary.bodyStart;
            summaryHasCodeSyntax = summaryHasCodeSyntax || parsedSummary.hasCodeSyntax;
        }
    }
    const matched = findMatchingDetailsClose(text, bodyStart, code, {
        isolatedInlineCode: summaryHasCodeSyntax,
        allowIndentedFence: true,
    });
    if (!matched)
        return null;
    return { open, summary, bodyStart, closeStart: matched.closeStart, closeEnd: matched.closeEnd };
}
/** 定位从 `start` 开始的单个纯 `<details>` 候选块的匹配 `</details>` 结束下标（O(n)，兼容引用前缀与代码隔离）。 */
export function findPlainDetailsCloseEnd(text, start, code) {
    const envelope = locatePlainDetailsEnvelope(text, start, code, true);
    return envelope ? envelope.closeEnd : null;
}
/**
 * 收集单层 `<details>` 正文的原始子节点（Markdown 分片与嵌套折叠块），并对同层兄弟 Markdown 分片
 * 共享独占行自定义伪标签名（不跨嵌套层，严格保持 `plainDetails.test.ts:652` 隔离边界）。
 */
export function collectPlainDetailsBodyChildren(body, parseNested) {
    const rawItems = [];
    let markdownCount = 0;
    const ok = scanPlainDetailsBody(body, raw => {
        rawItems.push({ kind: 'markdown', raw });
        markdownCount++;
        return true;
    }, (nestedStart, code) => {
        // 若嵌套块整段被 `>` 引用包裹，先剥离本层外包引用再交给递归解析。
        if (body[nestedStart] !== '<') {
            const lt = body.indexOf('<', nestedStart);
            if (lt < 0)
                return null;
            const nestedCloseEnd = findPlainDetailsCloseEnd(body, lt, code);
            if (nestedCloseEnd === null)
                return null;
            const rawBlock = body.slice(nestedStart, nestedCloseEnd);
            const unwrapped = unwrapBlockquotedDetails(rawBlock);
            const nestedStartInUnwrapped = skipIgnorableHtml(unwrapped, 0);
            if (nestedStartInUnwrapped === null)
                return null;
            const nestedCode = markdownCodeScanner(unwrapped);
            const parsed = parseNested(unwrapped, nestedStartInUnwrapped, nestedCode);
            if (!parsed)
                return null;
            const nestedEnd = skipIgnorableHtml(unwrapped, parsed.nextIndex);
            if (nestedEnd !== unwrapped.length)
                return null;
            rawItems.push({ kind: 'nested', value: parsed.value });
            return nestedCloseEnd;
        }
        const parsed = parseNested(body, nestedStart, code);
        if (!parsed)
            return null;
        rawItems.push({ kind: 'nested', value: parsed.value });
        return parsed.nextIndex;
    });
    if (!ok)
        return null;
    let siblingCustomTags;
    let siblingLowerPaired;
    if (markdownCount >= 2) {
        siblingCustomTags = new Set();
        const lowerTexts = [];
        for (const item of rawItems) {
            if (item.kind === 'markdown')
                collectChunkStandaloneCustomTagNames(item.raw, siblingCustomTags, lowerTexts);
        }
        if (siblingCustomTags.size === 0)
            siblingCustomTags = undefined;
        const pairedLower = collectLowercaseMultiWordPairs(lowerTexts);
        if (pairedLower && pairedLower.size > 0)
            siblingLowerPaired = pairedLower;
    }
    const out = [];
    for (const item of rawItems) {
        if (item.kind === 'nested') {
            out.push(item);
            continue;
        }
        const cleaned = sanitizePlainDetailsChunk(item.raw, siblingCustomTags, siblingLowerPaired);
        if (cleaned === null)
            return null;
        if (cleaned)
            out.push({ kind: 'markdown', text: cleaned });
    }
    return out;
}
function validatePlainDetailsBlock(text, start, code, state, depth) {
    if (depth > MAX_PLAIN_DETAILS_DEPTH)
        return null;
    if (++state.count > MAX_PLAIN_DETAILS_BLOCKS)
        return null;
    const envelope = locatePlainDetailsEnvelope(text, start, code, false);
    if (!envelope)
        return null;
    const skipFirstLine = envelope.bodyStart > 0 && text[envelope.bodyStart - 1] !== '\n' && text[envelope.bodyStart - 1] !== '\r';
    const body = dedentCommonIndent(text.slice(envelope.bodyStart, envelope.closeStart), skipFirstLine);
    const children = collectPlainDetailsBodyChildren(body, (nestedText, nestedStart, nestedCode) => {
        const nextIndex = validatePlainDetailsBlock(nestedText, nestedStart, nestedCode, state, depth + 1);
        return nextIndex === null ? null : { value: null, nextIndex };
    });
    return children ? envelope.closeEnd : null;
}
/**
 * 校验并统计纯 `<details>` 片段内的折叠块总数（含嵌套，上限 `MAX_PLAIN_DETAILS_BLOCKS`）；
 * 与 `parsePlainDetailsBlocks` 共用同一套语法、缩进、伪标签共享与分片净化口径，非法返回 `null`。
 */
export function countPlainDetailsBlocks(html) {
    if (!html || html.length > MAX_PLAIN_DETAILS_CHARS || !html.includes('<'))
        return null;
    const source = unwrapBlockquotedDetails(html);
    const code = markdownCodeScanner(source);
    const state = { count: 0 };
    let cursor = skipIgnorableHtml(source, 0);
    if (cursor === null)
        return null;
    while (cursor < source.length) {
        const nextEnd = validatePlainDetailsBlock(source, cursor, code, state, 1);
        if (nextEnd === null)
            return null;
        const next = skipIgnorableHtml(source, nextEnd);
        if (next === null)
            return null;
        cursor = next;
    }
    return state.count > 0 ? state.count : null;
}
/**
 * 供 `htmlFragment` 拆分阶段复用：与 `parsePlainDetailsBlocks` 同口径判定单段 `<details>`
 * 是否可走原生折叠，避免无空行未闭合 `<summary>`、自定义元素或非常见 HTML 标签的邻块
 * 被错误并入纯折叠段而拖进 iframe。
 */
export function isPlainDetailsStructure(html) {
    return countPlainDetailsBlocks(html) !== null;
}
