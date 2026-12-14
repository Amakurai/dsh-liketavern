/**
 * 展示层收起模型输出的机读标签与未闭合的 HTML 小部件。不改会话存储，不进入 prompt。
 *
 * 社区预设常让模型在正文末尾写 UpdateVariable，或贴一段日志小部件 HTML。
 * 预设若没带展示正则，Markdown 会把这些当正文渲染。封面整页 HTML 原样留给 iframe；
 * 小部件 HTML 后面若还有正文，拆开后只对正文做收起。
 */
import { locateRenderedBlock, locateRenderedHtml } from './regex.js';
import { isUntypedHtmlFenceContent } from './htmlFence.js';
import { findHtmlOpaqueEnd, HTML_CARD_CONTAINERS, LENIENT_OPAQUE } from './htmlFragment.js';
import { markdownCodeScanner } from './markdownCode.js';
import { collectAttributedCustomElementNames, collectLowercaseMultiWordPairs, collectRawTextMultiWordPairs, createHtmlTagEndScanner, cssTargetsPlainDetails, customTagName, DISPLAY_META_TAGS, extractStandaloneCustomTagLine, findHtmlCommentEnd, findHtmlTagEnd, findPlainDetailsCloseEnd, isDisplayMetaTagName, isHtml5SelfClosingTag, isKnownHtmlElementName, isMultiWordPseudoTagToken, isPlainDetailsStructure, isRawTextMultiWordPseudoTagToken, pickUnusedSentinel, scanBlockquoteAndIndent, stripCustomTags, stripLeadingHtmlQuote, stripProtocolTags, } from './plainDetailsSyntax.js';
export { isDisplayMetaTagName, isKnownHtmlElementName };
const isTopLevelMultiWordPseudoTag = (token) => isMultiWordPseudoTagToken(token) || isRawTextMultiWordPseudoTagToken(token);
const DISPLAY_META_NAMES = new Set(DISPLAY_META_TAGS.map(tag => tag.toLowerCase()));
// 仅用于排除不可能产生删除区间的输入。实体可以编码标签的任意部分，畸形注释也可能遮住后文，
// 因而遇到任意 &、注释起点或机读标签前缀（含孤立闭标签）都交给完整扫描器。
const OPAQUE_META_CANDIDATE = new RegExp(`&|<!--|</?(?:${DISPLAY_META_TAGS.join('|')})`, 'i');
// 源码回退还要清理处理指令、声明和非法闭标签。只有位于同一片段的完整常规闭标签可直接跳过。
const SOURCE_META_CANDIDATE = /<[!?]|<\/(?![A-Za-z][A-Za-z0-9-]*>)/;
/** 真正 raw-text 的脚本可含标签字面量；style 能通过 CSS content 直接展示属性或字符串，不能豁免。 */
const OPAQUE_HTML_TAGS = new Set(['script']);
/** 这些容器把内层标签当可见文本；其中的 script/style 不能反过来开启不可见 raw-text 状态。 */
const VISIBLE_TEXT_TAGS = new Set(['textarea', 'title', 'xmp', 'plaintext', 'style', 'select', 'option', 'math', 'svg']);
const TAG_HEAD_RE = /<(\/?)([A-Za-z][\w.:-]*)/y;
const isHtmlSpace = (char) => char === '\t' || char === '\n' || char === '\f' || char === '\r' || char === ' ';
const htmlTagEnd = findHtmlTagEnd;
const isHtmlSelfClosingTag = isHtml5SelfClosingTag;
const htmlCommentEnd = findHtmlCommentEnd;
function tagHead(text, start, limit = text.length) {
    TAG_HEAD_RE.lastIndex = start;
    const parsed = TAG_HEAD_RE.exec(text);
    const end = TAG_HEAD_RE.lastIndex;
    if (!parsed?.[2] || end > limit || end < limit && !/[\t\n\f\r />]/.test(text[end]))
        return null;
    return { closing: parsed[1] === '/', name: parsed[2].toLowerCase(), end };
}
/** 在畸形未闭合结构内寻找下一个机读标签起点；已在机读块内部时同时识别闭标签以免吞掉后续正文。 */
function firstDisplayMetaTag(text, start, limit = text.length, includeClosing = false) {
    let cursor = start;
    while (cursor < limit) {
        const open = text.indexOf('<', cursor);
        if (open < 0 || open >= limit)
            return -1;
        const head = tagHead(text, open, limit);
        if (head && (!head.closing || includeClosing) && DISPLAY_META_NAMES.has(head.name))
            return open;
        cursor = open + 1;
    }
    return -1;
}
/** 在当前片段内找 raw/代码元素自身闭标签；不会跨进下一个独立 iframe/Markdown part。 */
function opaqueCloseToken(text, name, start, limit) {
    let cursor = start;
    while (cursor < limit) {
        const open = text.indexOf('<', cursor);
        if (open < 0 || open >= limit)
            return null;
        const head = tagHead(text, open, limit);
        if (head?.closing && head.name === name) {
            const end = htmlTagEnd(text, open, limit);
            if (end > 0)
                return { start: open, end };
            if (end < 0)
                return null;
        }
        cursor = open + 1;
    }
    return null;
}
/** select/option/MathML 使用普通标签 tokenizer；属性引号里的伪 closing token 不能提前结束容器。 */
function structuredCloseToken(text, name, start, limit, nested = false) {
    let cursor = start;
    let depth = 1;
    while (cursor < limit) {
        const open = text.indexOf('<', cursor);
        if (open < 0 || open >= limit)
            return null;
        if ((name === 'math' || name === 'svg') && text.startsWith('<![CDATA[', open)) {
            const close = text.indexOf(']]>', open + '<![CDATA['.length);
            if (close < 0 || close >= limit)
                return null;
            cursor = close + 3;
            continue;
        }
        if (text.startsWith('<!--', open)) {
            const end = htmlCommentEnd(text, open, limit);
            if (end < 0)
                return null;
            cursor = end;
            continue;
        }
        const head = tagHead(text, open, limit);
        if (!head) {
            if (text.startsWith('<?', open) || text.startsWith('<!', open) || text.startsWith('</', open)) {
                const close = text.indexOf('>', open + 2);
                if (close < 0 || close >= limit)
                    return null;
                cursor = close + 1;
            }
            else
                cursor = open + 1;
            continue;
        }
        const end = htmlTagEnd(text, open, limit);
        if (end < 0)
            return null;
        if (head.name === name) {
            if (head.closing) {
                depth--;
                if (depth === 0)
                    return { start: open, end };
            }
            else if (nested && !isHtmlSelfClosingTag(text, head.end, end))
                depth++;
        }
        if (name !== 'math' && name !== 'svg' && !head.closing && head.name === 'script') {
            const scriptClose = opaqueCloseToken(text, 'script', end, limit);
            if (!scriptClose)
                return null;
            cursor = scriptClose.end;
            continue;
        }
        cursor = end;
    }
    return null;
}
/** DOCTYPE 的 PUBLIC/SYSTEM 标识允许引号内出现 `>`。 */
function doctypeEnd(text, start, limit) {
    let quote = null;
    for (let index = start; index < limit; index++) {
        const char = text[index];
        if (quote) {
            if (char === quote)
                quote = null;
            continue;
        }
        if (char === '"' || char === "'")
            quote = char;
        else if (char === '>')
            return index + 1;
    }
    return -1;
}
/**
 * 识别非标准 HTML 闭合伪标签（如 `</冒险者档案>`、`</Adventurer's Profile>`、`</[Status]>`、`</---Status--->`）：
 * 必须单行闭合、无 `=` 属性、不含内嵌 `<`，且首字符非空白/`>`/`!`/`?`/`/` 并含至少一个字母/数字/非 ASCII 字符，
 * 确保 `removeComments=true`（`allowHtml=false`）时与对应开标签对称保留，同时仍拦截 `</>`/`</?foo ...>` 等 HTML5 bogus comment。
 */
function isSymmetricPseudoClosingTag(text, open, limit = text.length) {
    if (!text.startsWith('</', open) || open + 2 >= limit)
        return false;
    const first = text[open + 2];
    const firstCode = first.charCodeAt(0);
    if (firstCode > 0x7f)
        return true;
    if (isHtmlSpace(first) || first === '>' || first === '<' || first === '!' || first === '?' || first === '/')
        return false;
    let hasWordChar = false;
    for (let i = open + 2; i < limit; i++) {
        const ch = text[i];
        if (ch === '>')
            return hasWordChar;
        if (ch === '\n' || ch === '\r' || ch === '<' || ch === '=')
            return false;
        const code = ch.charCodeAt(0);
        if (code > 0x7f || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57)) {
            hasWordChar = true;
        }
    }
    return false;
}
/** 在 `[baseOffset, limit)` 上按 DOCTYPE 引号状态线性定位 `>` 后一位下标，懒记忆失败状态防止重复回扫。 */
function createDoctypeEndScanner(text, limit, baseOffset, lastGt) {
    const effectiveLastGt = lastGt >= baseOffset ? lastGt : -1;
    const spanLen = Math.max(0, limit - baseOffset);
    const memoThreshold = Math.max(4096, spanLen * 2);
    let totalSteps = 0;
    let failedStates = null;
    const stepQuote = (quote, ch) => {
        if (quote === 1)
            return ch === '"' ? 0 : 1;
        if (quote === 2)
            return ch === "'" ? 0 : 2;
        if (ch === '"')
            return 1;
        if (ch === "'")
            return 2;
        return 0;
    };
    const markFailed = (start, stop) => {
        const table = failedStates;
        if (!table)
            return;
        let quote = 0;
        for (let i = start; i < stop; i++) {
            const idx = i - baseOffset;
            const bit = 1 << quote;
            if ((table[idx] & bit) !== 0)
                break;
            table[idx] |= bit;
            quote = stepQuote(quote, text[i]);
        }
    };
    return (start) => {
        if (start > effectiveLastGt)
            return -1;
        let quote = 0;
        let i = start;
        for (; i < limit; i++) {
            if (failedStates !== null && (failedStates[i - baseOffset] & (1 << quote)) !== 0) {
                markFailed(start, i);
                return -1;
            }
            const ch = text[i];
            if (quote === 0 && ch === '>')
                return i + 1;
            quote = stepQuote(quote, ch);
        }
        totalSteps += i - start;
        if (failedStates === null && totalSteps > memoThreshold) {
            failedStates = new Uint8Array(spanLen);
        }
        if (failedStates !== null)
            markFailed(start, i);
        return -1;
    };
}
/** 按 HTML tokenizer 的属性状态收集值区间；引号只有在等号后的 value 状态才有语义。 */
function attributeValueRanges(text, start, limit) {
    const ranges = [];
    let state = 'before-name';
    let quote = null;
    let valueStart = -1;
    let valueQuoted = false;
    const finish = (end) => {
        if (valueStart >= 0)
            ranges.push({ start: valueStart, end, quoted: valueQuoted });
        valueStart = -1;
        valueQuoted = false;
    };
    for (let i = start; i < limit; i++) {
        const char = text[i];
        if (state === 'quoted') {
            if (char === quote) {
                finish(i);
                quote = null;
                state = 'after-value';
            }
            continue;
        }
        if (state === 'before-name') {
            if (isHtmlSpace(char) || char === '/')
                continue;
            state = 'name';
            continue;
        }
        if (state === 'name') {
            if (isHtmlSpace(char))
                state = 'after-name';
            else if (char === '=')
                state = 'before-value';
            else if (char === '/')
                state = 'before-name';
            continue;
        }
        if (state === 'after-name') {
            if (isHtmlSpace(char))
                continue;
            if (char === '=')
                state = 'before-value';
            else if (char === '/')
                state = 'before-name';
            else
                state = 'name';
            continue;
        }
        if (state === 'before-value') {
            if (isHtmlSpace(char))
                continue;
            if (char === '"' || char === "'") {
                quote = char;
                valueStart = i + 1;
                valueQuoted = true;
                state = 'quoted';
            }
            else {
                valueStart = i;
                valueQuoted = false;
                state = 'unquoted';
            }
            continue;
        }
        if (state === 'unquoted') {
            if (isHtmlSpace(char)) {
                finish(i);
                state = 'before-name';
            }
            continue;
        }
        if (state === 'after-value') {
            if (isHtmlSpace(char) || char === '/')
                state = 'before-name';
            else
                state = 'name';
        }
    }
    if (state === 'quoted' || state === 'unquoted')
        finish(limit);
    return ranges;
}
const META_REFERENCE_CANDIDATE_RE = /&(?:amp;|lt;?|#0*(?:38|60);?|#x0*(?:26|3c);?|num;|semi;|tab;|newline;|sol;)/i;
function needsReferenceDecode(value) {
    return value.includes('&') && (value.includes('<') || META_REFERENCE_CANDIDATE_RE.test(value));
}
function numericReferenceAt(value, start) {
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
    // HTML5 §13.2.5.80：NUL、UTF-16 代理码位与越界码点均映射为 U+FFFD，防止产生裸代理对或空字节。
    const codePoint = !Number.isFinite(raw) || raw <= 0 || raw > 0x10ffff || (raw >= 0xd800 && raw <= 0xdfff)
        ? 0xfffd
        : raw;
    return { codePoint, end: value[digit] === ';' ? digit + 1 : digit };
}
/** 解析单个受支持字符引用；映射与轻量预判共用同一语义，避免两条解码路径漂移。 */
function decodedReferenceAt(value, index) {
    let cursor = index + 1;
    let ampLayers = 0;
    while (true) {
        if (value.slice(cursor, cursor + 4).toLowerCase() === 'amp;') {
            cursor += 4;
            ampLayers++;
            continue;
        }
        const numericAmp = numericReferenceAt(value, cursor);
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
        const numeric = numericReferenceAt(value, cursor);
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
/** 不建立逐字符源码 span，按 `&` 分块完成与正式映射相同的一轮解码。 */
function decodeReferenceTextPass(value) {
    const out = [];
    let copied = 0;
    let cursor = 0;
    while (cursor < value.length) {
        const amp = value.indexOf('&', cursor);
        if (amp < 0)
            break;
        const token = decodedReferenceAt(value, amp);
        if (token.end === amp + 1) {
            cursor = token.end;
            continue;
        }
        out.push(value.slice(copied, amp), token.decoded);
        copied = token.end;
        cursor = token.end;
    }
    if (out.length === 0)
        return value;
    out.push(value.slice(copied));
    return out.join('');
}
/** 有界固定点轻量解码仅用于判断是否可能生成标签语法，不承担源码区间映射。 */
function decodeReferenceText(value) {
    let current = value;
    for (let pass = 0; pass < 4; pass++) {
        const next = decodeReferenceTextPass(current);
        if (next === current)
            return next;
        current = next;
    }
    return current;
}
/** 单轮字符引用解码；输入区间数组已指向原源码，非 `&` 连续片段通过 TypedArray 批量复制，多轮后仍精确删除原始字节区间。 */
function decodeReferencePass(current) {
    const value = current.text;
    if (!value.includes('&'))
        return current;
    const inStarts = current.starts;
    const inEnds = current.ends;
    const fallbackEnd = inStarts.length > 0 ? inEnds[inStarts.length - 1] : 0;
    const out = [];
    let nextStarts = null;
    let nextEnds = null;
    let outLen = 0;
    let copied = 0;
    let cursor = 0;
    while (cursor < value.length) {
        const amp = value.indexOf('&', cursor);
        if (amp < 0)
            break;
        const token = decodedReferenceAt(value, amp);
        if (token.end === amp + 1) {
            cursor = token.end;
            continue;
        }
        if (nextStarts === null || nextEnds === null) {
            nextStarts = new Int32Array(value.length);
            nextEnds = new Int32Array(value.length);
        }
        if (amp > copied) {
            out.push(value.slice(copied, amp));
            nextStarts.set(inStarts.subarray(copied, amp), outLen);
            nextEnds.set(inEnds.subarray(copied, amp), outLen);
            outLen += amp - copied;
        }
        const mappedStart = amp < inStarts.length ? inStarts[amp] : fallbackEnd;
        const endIdx = token.end - 1;
        const mappedEnd = endIdx >= 0 && endIdx < inEnds.length ? inEnds[endIdx] : (amp < inEnds.length ? inEnds[amp] : fallbackEnd);
        out.push(token.decoded);
        for (let i = 0; i < token.decoded.length; i++) {
            nextStarts[outLen] = mappedStart;
            nextEnds[outLen] = mappedEnd;
            outLen++;
        }
        copied = token.end;
        cursor = token.end;
    }
    if (nextStarts === null || nextEnds === null)
        return current;
    if (copied < value.length) {
        out.push(value.slice(copied));
        nextStarts.set(inStarts.subarray(copied), outLen);
        nextEnds.set(inEnds.subarray(copied), outLen);
        outLen += value.length - copied;
    }
    return { text: out.join(''), starts: nextStarts.subarray(0, outLen), ends: nextEnds.subarray(0, outLen) };
}
/** 有界固定点解码覆盖属性解析 + srcdoc/data/RCDATA 二次解析，同时保持 O(n)。 */
function decodeReferences(value, offset = 0) {
    const starts = new Int32Array(value.length);
    const ends = new Int32Array(value.length);
    for (let i = 0; i < value.length; i++) {
        starts[i] = offset + i;
        ends[i] = offset + i + 1;
    }
    let current = { text: value, starts, ends };
    for (let pass = 0; pass < 4; pass++) {
        const next = decodeReferencePass(current);
        if (next.text === current.text)
            return next;
        current = next;
    }
    return current;
}
function createMetaStack(unmatched) {
    return { frames: [{ nonSlashEntry: null, slashEntries: [], slashCounts: new Map() }], size: 0, unmatched };
}
function pushMetaStack(stack, entry) {
    stack.size++;
    if (!entry.slash) {
        stack.frames.push({ nonSlashEntry: entry, slashEntries: [], slashCounts: new Map() });
        return;
    }
    const top = stack.frames[stack.frames.length - 1];
    top.slashEntries.push(entry);
    top.slashCounts.set(entry.name, (top.slashCounts.get(entry.name) ?? 0) + 1);
}
function collectMetaStackEntries(stack) {
    const out = [];
    for (const frame of stack.frames) {
        if (frame.nonSlashEntry)
            out.push(frame.nonSlashEntry);
        for (const slash of frame.slashEntries)
            out.push(slash);
    }
    return out;
}
/**
 * 匹配机读块闭标签：栈顶存在已自闭合（如 `<StatusPlaceHolderImpl/>`）的无关机读条目时先向内回退再配对外层标签，
 * 避免自闭合机读占位符卡死外层 `</think>` / `</UpdateVariable>` 导致后续全部正文被吞；
 * 非自闭合交叉嵌套（如 `<think><Analysis>...</think>`）仍按隐私优先保持未出栈。
 * 通过分层帧 + 尾部计数保证单次与总计均摊 O(1)，杜绝大量 `<think/>` + 孤立 `</thinking>` 退化为 O(N^2)。
 */
function closeMetaStack(stack, name, open, end, ranges) {
    const top = stack.frames[stack.frames.length - 1];
    if ((top.slashCounts.get(name) ?? 0) > 0) {
        while (top.slashEntries.length > 0) {
            const popped = top.slashEntries.pop();
            stack.size--;
            const nextCount = (top.slashCounts.get(popped.name) ?? 1) - 1;
            if (nextCount <= 0)
                top.slashCounts.delete(popped.name);
            else
                top.slashCounts.set(popped.name, nextCount);
            if (popped.name === name) {
                ranges.push({ start: popped.start, end });
                return;
            }
        }
    }
    if (top.nonSlashEntry?.name === name) {
        ranges.push({ start: top.nonSlashEntry.start, end });
        stack.size -= 1 + top.slashEntries.length;
        stack.frames.pop();
        return;
    }
    // 整段扫描时暂存孤立闭标签，内层内容删除后它可能与重新拼出的开标签配对。
    const target = stack.unmatched ?? ranges;
    target.push({ start: open, end });
}
/** 判断属性值内是否包含任意机读开标签（含实体解码后），命中即整值清空。 */
function hasAttributeMetaOpen(value) {
    if (!value.includes('<') && !META_REFERENCE_CANDIDATE_RE.test(value))
        return false;
    const decoded = needsReferenceDecode(value) ? decodeReferenceText(value) : value;
    let cursor = 0;
    while (cursor < decoded.length) {
        const open = decoded.indexOf('<', cursor);
        if (open < 0)
            break;
        const head = tagHead(decoded, open);
        if (!head || !DISPLAY_META_NAMES.has(head.name)) {
            cursor = open + 1;
            continue;
        }
        if (!head.closing)
            return true;
        const end = htmlTagEnd(decoded, open);
        if (end < 0)
            break;
        cursor = end;
    }
    return false;
}
/** 属性值可被 srcdoc、CSS attr() 或脚本再次展示；命中时清空，仅畸形未引号源码 opener 延续。 */
function analyzeAttributeValues(text, start, limit) {
    const values = attributeValueRanges(text, start, limit);
    const dangerous = [];
    const pending = [];
    for (const value of values) {
        const slice = text.slice(value.start, value.end);
        if (hasAttributeMetaOpen(slice))
            dangerous.push(value);
        if (value.quoted)
            continue;
        const rawState = literalMetaState(slice);
        for (const opened of rawState.pending) {
            pending.push({ name: opened.name, start: value.start, tokenEnd: value.end, slash: opened.slash });
        }
    }
    return { values, dangerous, pending };
}
/** 畸形属性名里的 `<think>` 会借自己的 `>` 结束外层标签；把它当隐私 opener 延续到后文。 */
function embeddedAttributeNameOpeners(text, start, limit, values) {
    const pending = [];
    let cursor = start;
    let rangeIndex = 0;
    while (cursor < limit) {
        const open = text.indexOf('<', cursor);
        if (open < 0 || open >= limit)
            break;
        while (rangeIndex < values.length && values[rangeIndex].end <= open)
            rangeIndex++;
        const value = values[rangeIndex];
        const insideValue = Boolean(value && open >= value.start && open < value.end);
        const head = tagHead(text, open, limit);
        if (head && !head.closing && DISPLAY_META_NAMES.has(head.name) && !insideValue) {
            pending.push({
                name: head.name,
                start: open,
                tokenEnd: text[limit] === '>' ? limit + 1 : limit,
                // 这里的 opener 已被外层畸形属性名吞入，不能再逐个向后重扫或信任 XML 式自闭合。
                slash: false,
            });
        }
        cursor = open + 1;
    }
    return pending;
}
function collectTagInteriorMeta(text, start, limit, stack, ranges, hasLt, hasAmp) {
    if (start >= limit)
        return;
    const ltHit = hasLt ?? (() => {
        const lt = text.indexOf('<', start);
        return lt >= 0 && lt < limit;
    })();
    const ampHit = hasAmp ?? (() => {
        const amp = text.indexOf('&', start);
        return amp >= 0 && amp < limit;
    })();
    if (!ltHit && !ampHit)
        return;
    const attributes = analyzeAttributeValues(text, start, limit);
    ranges.push(...attributes.dangerous);
    const resume = text[limit] === '>' ? limit + 1 : limit;
    const attrPending = attributes.pending.map(opened => ({ ...opened, start: resume, tokenEnd: resume }));
    const namePending = embeddedAttributeNameOpeners(text, start, limit, attributes.values);
    for (const entry of [...attrPending, ...namePending].sort((a, b) => a.start - b.start)) {
        pushMetaStack(stack, entry);
    }
}
/** 可见 raw/RCDATA 正文中的机读标签独立配对；孤立 closer 不得关闭外层边界。 */
function literalMetaState(value) {
    const ranges = [];
    const pending = createMetaStack();
    let cursor = 0;
    while (cursor < value.length) {
        const open = value.indexOf('<', cursor);
        if (open < 0)
            break;
        const head = tagHead(value, open);
        if (!head || !DISPLAY_META_NAMES.has(head.name)) {
            cursor = open + 1;
            continue;
        }
        const end = htmlTagEnd(value, open);
        const tokenEnd = end > 0 ? end : value.length;
        const slash = end > 0 && isHtmlSelfClosingTag(value, head.end, end);
        if (!head.closing)
            pushMetaStack(pending, { name: head.name, start: open, tokenEnd, slash });
        else
            closeMetaStack(pending, head.name, open, tokenEnd, ranges);
        if (end < 0)
            break;
        cursor = end;
    }
    return { ranges, pending: collectMetaStackEntries(pending) };
}
function mappedDecodedRange(range, decoded, fallback) {
    const len = decoded.starts.length;
    const hasFirst = range.start >= 0 && range.start < len;
    const lastIdx = range.end - 1;
    const hasLast = lastIdx >= 0 && lastIdx < len;
    return {
        start: hasFirst ? decoded.starts[range.start] : fallback,
        end: hasLast ? decoded.ends[lastIdx] : (hasFirst ? decoded.ends[range.start] : fallback),
    };
}
function collectLiteralMeta(text, start, end, decodeEntities, stack, ranges, knownHasLt, knownHasAmp) {
    if (start >= end)
        return;
    const hasLt = knownHasLt ?? (() => {
        const lt = text.indexOf('<', start);
        return lt >= 0 && lt < end;
    })();
    const hasAmp = !decodeEntities
        ? false
        : (knownHasAmp ?? (() => {
            const amp = text.indexOf('&', start);
            return amp >= 0 && amp < end;
        })());
    if (!hasLt && !hasAmp)
        return;
    const source = text.slice(start, end);
    const lightweight = decodeEntities && hasAmp && needsReferenceDecode(source) ? decodeReferenceText(source) : source;
    const decode = lightweight !== source && lightweight.includes('<');
    if (!hasLt && !decode)
        return;
    const decoded = decode ? decodeReferences(source, start) : null;
    const visible = decoded?.text ?? source;
    const map = (range) => decoded
        ? mappedDecodedRange(range, decoded, end)
        : { start: start + range.start, end: start + range.end };
    let cursor = 0;
    while (cursor < visible.length) {
        const open = visible.indexOf('<', cursor);
        if (open < 0)
            break;
        const head = tagHead(visible, open);
        if (!head || !DISPLAY_META_NAMES.has(head.name)) {
            cursor = open + 1;
            continue;
        }
        const tokenEnd = htmlTagEnd(visible, open);
        const localEnd = tokenEnd > 0 ? tokenEnd : visible.length;
        const mapped = map({ start: open, end: localEnd });
        const slash = tokenEnd > 0 && isHtmlSelfClosingTag(visible, head.end, tokenEnd);
        if (!head.closing)
            pushMetaStack(stack, { name: head.name, start: mapped.start, tokenEnd: mapped.end, slash });
        else
            closeMetaStack(stack, head.name, mapped.start, mapped.end, ranges);
        if (tokenEnd < 0)
            break;
        cursor = tokenEnd;
    }
}
/** 注释/DOCTYPE 等不可见声明只在自身内部清理，内部 closer 不能关闭外层正文边界。 */
function collectIsolatedLiteralMeta(text, start, end, decodeEntities, ranges) {
    const source = text.slice(start, end);
    const lightweight = decodeEntities && needsReferenceDecode(source) ? decodeReferenceText(source) : source;
    const decode = lightweight !== source && lightweight.includes('<');
    if (!source.includes('<') && !decode)
        return;
    const decoded = decode ? decodeReferences(source, start) : null;
    const visible = decoded?.text ?? source;
    const map = (range) => decoded
        ? mappedDecodedRange(range, decoded, end)
        : { start: start + range.start, end: start + range.end };
    const local = literalMetaState(visible);
    ranges.push(...local.ranges.map(map));
    for (const opened of local.pending) {
        ranges.push(map({ start: opened.start, end: opened.slash ? opened.tokenEnd : visible.length }));
    }
}
/** 外来/选择控件内容按普通标签边界扫描；属性内 closer 不得关闭正文中的机读边界。 */
function collectStructuredVisibleMeta(text, start, end, removeComments, scriptOpaque, stack, ranges) {
    let index = start;
    let ltFrom = end;
    let ltPos = -1;
    let ampFrom = end;
    let ampPos = -1;
    const findLt = (from) => {
        if (from < ltFrom || (ltPos >= 0 && ltPos < from)) {
            ltFrom = from;
            ltPos = text.indexOf('<', from);
        }
        return ltPos;
    };
    const hasLt = (from, limit) => {
        if (from >= limit)
            return false;
        const pos = findLt(from);
        return pos >= 0 && pos < limit;
    };
    const hasAmp = (from, limit) => {
        if (from >= limit)
            return false;
        if (from < ampFrom || (ampPos >= 0 && ampPos < from)) {
            ampFrom = from;
            ampPos = text.indexOf('&', from);
        }
        return ampPos >= 0 && ampPos < limit;
    };
    while (index < end) {
        const open = findLt(index);
        if (open < 0 || open >= end) {
            collectLiteralMeta(text, index, end, true, stack, ranges, false, hasAmp(index, end));
            break;
        }
        if (open > index)
            collectLiteralMeta(text, index, open, true, stack, ranges, false, hasAmp(index, open));
        if (text.startsWith('<!--', open)) {
            const closed = htmlCommentEnd(text, open, end);
            const rangeEnd = closed < 0 ? end : closed;
            if (removeComments || closed < 0)
                ranges.push({ start: open, end: rangeEnd });
            index = rangeEnd;
            continue;
        }
        if (text.startsWith('<![CDATA[', open)) {
            const contentStart = open + '<![CDATA['.length;
            const close = text.indexOf(']]>', contentStart);
            const contentEnd = close < 0 || close >= end ? end : close;
            collectLiteralMeta(text, contentStart, contentEnd, false, stack, ranges, hasLt(contentStart, contentEnd), false);
            index = close < 0 || close >= end ? end : close + 3;
            continue;
        }
        const parsed = tagHead(text, open, end);
        const invalidEndTag = text.startsWith('</', open) && !parsed && !isSymmetricPseudoClosingTag(text, open, end);
        if (text.startsWith('<?', open) || text.startsWith('<!', open) || invalidEndTag) {
            const doctype = /^<!doctype(?=[\t\n\f\r >])/i.test(text.slice(open, Math.min(open + 16, end)));
            const found = doctype ? doctypeEnd(text, open + 2, end) : (() => {
                const close = text.indexOf('>', open + 2);
                return close < 0 || close >= end ? -1 : close + 1;
            })();
            const rangeEnd = found < 0 ? end : found;
            if (doctype && removeComments)
                collectIsolatedLiteralMeta(text, open, rangeEnd, true, ranges);
            else if (removeComments)
                ranges.push({ start: open, end: rangeEnd });
            index = rangeEnd;
            continue;
        }
        if (!parsed) {
            index = open + 1;
            continue;
        }
        const tokenEnd = htmlTagEnd(text, open, end);
        if (tokenEnd < 0) {
            if (DISPLAY_META_NAMES.has(parsed.name))
                collectLiteralMeta(text, open, end, false, stack, ranges, true, false);
            else
                collectTagInteriorMeta(text, parsed.end, end, stack, ranges, hasLt(parsed.end, end), hasAmp(parsed.end, end));
            break;
        }
        if (DISPLAY_META_NAMES.has(parsed.name))
            collectLiteralMeta(text, open, tokenEnd, false, stack, ranges, true, false);
        else {
            collectTagInteriorMeta(text, parsed.end, tokenEnd - 1, stack, ranges, hasLt(parsed.end, tokenEnd - 1), hasAmp(parsed.end, tokenEnd - 1));
            if (scriptOpaque && !parsed.closing && parsed.name === 'script') {
                const closed = opaqueCloseToken(text, 'script', tokenEnd, end);
                if (!closed)
                    break;
                const closeHead = tagHead(text, closed.start, closed.end);
                if (closeHead)
                    collectTagInteriorMeta(text, closeHead.end, closed.end - 1, stack, ranges, hasLt(closeHead.end, closed.end - 1), hasAmp(closeHead.end, closed.end - 1));
                index = closed.end;
                continue;
            }
        }
        index = tokenEnd;
    }
}
function mergeRanges(input) {
    const sorted = input.filter(range => range.end > range.start).sort((a, b) => a.start - b.start || a.end - b.end);
    const merged = [];
    for (const range of sorted) {
        const previous = merged.at(-1);
        if (!previous || range.start > previous.end)
            merged.push({ ...range });
        else
            previous.end = Math.max(previous.end, range.end);
    }
    return merged;
}
/** 把仍在正文中的闭标签移到删除后的坐标。片段间的分隔符每轮会重新插入，不计入删除量。 */
function rebaseClosers(closers, removed, segments) {
    let cutIndex = 0, segmentIndex = 0, deleted = 0;
    const project = (position) => {
        while (cutIndex < removed.length && segmentIndex < segments.length) {
            const cut = removed[cutIndex], segment = segments[segmentIndex];
            const start = Math.max(cut.start, segment.start);
            if (start >= position)
                break;
            const end = Math.min(cut.end, segment.end);
            if (end > position)
                return start - deleted;
            if (end > start)
                deleted += end - start;
            if (cut.end <= segment.end)
                cutIndex++;
            if (segment.end <= cut.end)
                segmentIndex++;
        }
        return position - deleted;
    };
    return closers.map(range => ({ start: project(range.start), end: project(range.end) }))
        .filter(range => range.start < range.end);
}
/** 孤立闭标签本身也可能打断标签名，如 <thi</Analysis>nk>。优先移除其中的闭标签。 */
function embeddedClosers(text, closers) {
    if (closers.length <= 1)
        return [];
    const embedded = [];
    let cursor = 0, inside = false;
    for (const range of closers) {
        // 只检查相邻闭标签间的内容，实体形式的 &lt;thi 也可能与后面的 nk&gt; 拼成开标签。
        const gap = text.slice(cursor, range.start);
        const visible = gap.includes('&') ? decodeReferenceText(gap) : gap;
        const open = visible.lastIndexOf('<'), close = visible.lastIndexOf('>');
        if (open >= 0 || close >= 0)
            inside = open > close;
        if (inside)
            embedded.push(range);
        cursor = range.end;
    }
    return embedded;
}
/**
 * 机读块是内容不透明边界：整块隐藏，未闭合时隐私优先隐藏到文末。
 * 扫描器只处理 DISPLAY_META_TAGS；details/style/widget 等卡面内容留给后续 HTML 拆分。
 */
function opaqueDisplayMetaRanges(text, removeComments, cleanup, segments = [{ start: 0, end: text.length }], ranges = []) {
    if (!cleanup.pending?.length) {
        if (!text.includes('<') && !text.includes('&'))
            return ranges;
        if (!OPAQUE_META_CANDIDATE.test(text) && (!removeComments || (segments.length === 1 && !SOURCE_META_CANDIDATE.test(text))))
            return ranges;
    }
    const unmatched = [];
    const stack = createMetaStack(unmatched);
    const streamEnd = segments.at(-1)?.end ?? text.length;
    for (const segment of segments) {
        let opaque = null;
        let index = segment.start;
        const noCloseForTag = new Set();
        let commentFailUntil = -1;
        let noCdataClose = false;
        const lastGt = segment.end > segment.start ? text.lastIndexOf('>', segment.end - 1) : -1;
        const effectiveLastGt = lastGt >= segment.start ? lastGt : -1;
        let nextGt = -1;
        const findNextGt = (from) => {
            if (from > effectiveLastGt)
                return -1;
            if (nextGt < from)
                nextGt = text.indexOf('>', from);
            return nextGt < 0 || nextGt >= segment.end ? -1 : nextGt;
        };
        let ltFrom = segment.end;
        let ltPos = -1;
        let ampFrom = segment.end;
        let ampPos = -1;
        const findNextLt = (from) => {
            if (from < ltFrom || (ltPos >= 0 && ltPos < from)) {
                ltFrom = from;
                ltPos = text.indexOf('<', from);
            }
            return ltPos;
        };
        const hasLtIn = (from, limit) => {
            if (from >= limit)
                return false;
            const pos = findNextLt(from);
            return pos >= 0 && pos < limit;
        };
        const hasAmpIn = (from, limit) => {
            if (from >= limit)
                return false;
            if (from < ampFrom || (ampPos >= 0 && ampPos < from)) {
                ampFrom = from;
                ampPos = text.indexOf('&', from);
            }
            return ampPos >= 0 && ampPos < limit;
        };
        const scanTagEnd = createHtmlTagEndScanner(text, segment.end, false, segment.start, effectiveLastGt);
        const scanDoctypeEnd = createDoctypeEndScanner(text, segment.end, segment.start, effectiveLastGt);
        while (index < segment.end) {
            // 每个展示 part 都在独立 Markdown/iframe 语境；opaque 只延续到本段自身闭标签，不能毒化后续 part。
            if (opaque) {
                const closed = noCloseForTag.has(opaque) ? null : opaqueCloseToken(text, opaque, index, segment.end);
                if (closed) {
                    const head = tagHead(text, closed.start, closed.end);
                    if (head)
                        collectTagInteriorMeta(text, head.end, closed.end - 1, stack, ranges, hasLtIn(head.end, closed.end - 1), hasAmpIn(head.end, closed.end - 1));
                    opaque = null;
                    index = closed.end;
                    continue;
                }
                noCloseForTag.add(opaque);
                // 畸形未闭合 opaque 内仍按隐私优先寻找机读边界；已在外层机读块内时同时识别闭标签以免吞掉后续正文。
                const hidden = firstDisplayMetaTag(text, index, segment.end, stack.size > 0);
                if (hidden >= 0) {
                    opaque = null;
                    index = hidden;
                    continue;
                }
                break;
            }
            const open = findNextLt(index);
            if (open < 0 || open >= segment.end) {
                collectLiteralMeta(text, index, segment.end, true, stack, ranges, false, hasAmpIn(index, segment.end));
                break;
            }
            if (open > index)
                collectLiteralMeta(text, index, open, true, stack, ranges, false, hasAmpIn(index, open));
            if (text.startsWith('<!--', open)) {
                const contentStart = open + 4;
                const abruptStart = contentStart < segment.end && (text[contentStart] === '>' || text.startsWith('->', contentStart));
                const closed = abruptStart || contentStart <= commentFailUntil
                    ? -1
                    : htmlCommentEnd(text, open, segment.end);
                const unclosed = closed < 0;
                if (unclosed && !abruptStart && contentStart > commentFailUntil) {
                    const nextClose = text.indexOf('-->', contentStart);
                    if (nextClose < 0 || nextClose >= segment.end) {
                        commentFailUntil = segment.end;
                    }
                    else {
                        const bang = text.indexOf('--!>', contentStart);
                        if (bang >= 0 && bang < nextClose)
                            commentFailUntil = bang;
                    }
                }
                if (unclosed && stack.size > 0) {
                    // 已在机读块内部且注释未正常闭合（如 `<think>注释以 <!-- 开头</think>正文`），跳至下一个机读标签避免吞掉正文。
                    const nextMeta = firstDisplayMetaTag(text, open + 4, segment.end, true);
                    if (nextMeta < 0)
                        break;
                    index = nextMeta;
                    continue;
                }
                const end = unclosed ? segment.end : closed;
                // 畸形注释在浏览器里可能 abrupt-close 后继续渲染；找不到精确闭合时整段隐藏才不会泄漏。
                if (removeComments || unclosed)
                    ranges.push({ start: open, end });
                index = end;
                continue;
            }
            const parsed = tagHead(text, open, segment.end);
            const invalidEndTag = text.startsWith('</', open) && !parsed && !isSymmetricPseudoClosingTag(text, open, segment.end);
            if (text.startsWith('<?', open) || text.startsWith('<!', open) || invalidEndTag) {
                const doctype = /^<!doctype(?=[\t\n\f\r >])/i.test(text.slice(open, Math.min(open + 16, segment.end)));
                const cdata = text.startsWith('<![CDATA[', open);
                const found = doctype
                    ? scanDoctypeEnd(open + 2)
                    : cdata
                        ? (() => {
                            if (noCdataClose)
                                return -1;
                            const close = text.indexOf(']]>', open + '<![CDATA['.length);
                            if (close < 0 || close >= segment.end) {
                                noCdataClose = true;
                                return -1;
                            }
                            return close + 3;
                        })()
                        : (() => {
                            const close = findNextGt(open + 2);
                            return close < 0 ? -1 : close + 1;
                        })();
                if (stack.size > 0 && !doctype && !cdata) {
                    if (found < 0) {
                        const nextMeta = firstDisplayMetaTag(text, open + 2, segment.end, true);
                        if (nextMeta < 0)
                            break;
                        index = nextMeta;
                        continue;
                    }
                    const metaBeforeClose = firstDisplayMetaTag(text, open + 2, found, true);
                    if (metaBeforeClose >= 0) {
                        index = metaBeforeClose;
                        continue;
                    }
                }
                if (stack.size > 0 && found < 0) {
                    const nextMeta = firstDisplayMetaTag(text, open + 2, segment.end, true);
                    if (nextMeta < 0)
                        break;
                    index = nextMeta;
                    continue;
                }
                const end = found < 0 ? segment.end : found;
                if (doctype && removeComments)
                    collectIsolatedLiteralMeta(text, open, end, true, ranges);
                if (removeComments && !doctype)
                    ranges.push({ start: open, end });
                index = end;
                continue;
            }
            if (!parsed) {
                index = open + 1;
                continue;
            }
            const end = scanTagEnd(parsed.end);
            if (end < 0) {
                if (DISPLAY_META_NAMES.has(parsed.name)) {
                    ranges.push({ start: open, end: streamEnd });
                    break;
                }
                if (stack.size > 0) {
                    const nextMeta = firstDisplayMetaTag(text, open + 1, segment.end, true);
                    if (nextMeta < 0)
                        break;
                    index = nextMeta;
                    continue;
                }
                collectTagInteriorMeta(text, parsed.end, segment.end, stack, ranges, hasLtIn(parsed.end, segment.end), hasAmpIn(parsed.end, segment.end));
                break;
            }
            const { closing, name } = parsed;
            const selfClosing = isHtmlSelfClosingTag(text, parsed.end, end);
            if (DISPLAY_META_NAMES.has(name)) {
                if (!closing)
                    pushMetaStack(stack, { name, start: open, tokenEnd: end, slash: selfClosing });
                else
                    closeMetaStack(stack, name, open, end, ranges);
                index = end;
                continue;
            }
            collectTagInteriorMeta(text, parsed.end, end - 1, stack, ranges, hasLtIn(parsed.end, end - 1), hasAmpIn(parsed.end, end - 1));
            if (!closing && VISIBLE_TEXT_TAGS.has(name)) {
                const structured = name === 'select' || name === 'option' || name === 'math' || name === 'svg';
                const closed = name === 'plaintext'
                    ? null
                    : structured
                        ? structuredCloseToken(text, name, end, segment.end, name === 'math' || name === 'svg')
                        : noCloseForTag.has(name)
                            ? null
                            : opaqueCloseToken(text, name, end, segment.end);
                if (!closed && !structured && name !== 'plaintext')
                    noCloseForTag.add(name);
                const contentEnd = closed?.start ?? segment.end;
                if (structured)
                    collectStructuredVisibleMeta(text, end, contentEnd, removeComments, name === 'select' || name === 'option', stack, ranges);
                else {
                    const decodeVisible = name === 'textarea' || name === 'title';
                    collectLiteralMeta(text, end, contentEnd, decodeVisible, stack, ranges, hasLtIn(end, contentEnd), decodeVisible ? hasAmpIn(end, contentEnd) : false);
                }
                if (closed) {
                    const closeHead = tagHead(text, closed.start, closed.end);
                    if (closeHead)
                        collectTagInteriorMeta(text, closeHead.end, closed.end - 1, stack, ranges, hasLtIn(closeHead.end, closed.end - 1), hasAmpIn(closeHead.end, closed.end - 1));
                    index = closed.end;
                }
                else
                    index = segment.end;
                continue;
            }
            if (!closing && OPAQUE_HTML_TAGS.has(name)) {
                // 顶层 Title-Case raw-text 多词伪标签（如 `<Script Log>`）不是脚本块，其内部机读块仍须正常清理以防剥离伪标签后泄漏。
                if (!isRawTextMultiWordPseudoTagToken(text.slice(open, end))) {
                    opaque = name;
                }
                index = end;
                continue;
            }
            index = end;
        }
    }
    for (const opened of collectMetaStackEntries(stack)) {
        ranges.push({ start: opened.start, end: opened.slash ? opened.tokenEnd : streamEnd });
    }
    const primary = mergeRanges(ranges);
    if (!unmatched.length && !cleanup.pending?.length)
        return primary;
    // 畸形属性或未闭合脚本可能改变复查时的语境。已认出的闭标签即使不再可见，
    // 也要在配对结束后删除，不能当作普通正文重新放出。
    const closers = mergeRanges(cleanup.pending?.concat(unmatched) ?? unmatched);
    const remove = primary.length ? primary : embeddedClosers(text, closers);
    cleanup.pending = remove.length ? rebaseClosers(closers, remove, segments) : undefined;
    return remove.length ? remove : closers;
}
function removeRanges(text, ranges, offset = 0, firstRange = 0) {
    if (firstRange >= ranges.length || ranges[firstRange].start >= offset + text.length)
        return text;
    const end = offset + text.length;
    let cursor = offset;
    const out = [];
    for (let i = firstRange; i < ranges.length; i++) {
        const range = ranges[i];
        if (range.end <= offset)
            continue;
        if (range.start >= end)
            break;
        if (range.start > cursor)
            out.push(text.slice(cursor - offset, Math.min(range.start, end) - offset));
        cursor = Math.max(cursor, Math.min(range.end, end));
    }
    if (cursor < end)
        out.push(text.slice(cursor - offset));
    return out.join('');
}
// 删除区间可能让两端残片组成新的机读标签。只在正文实际缩短时复查，
// 避免按嵌套层数无限扫描；超过上限拒绝展示，不能返回尚未净化的卡面。
const MAX_META_CLEANUP_PASSES = 8;
export class DisplayMetaLimitError extends Error {
    static detail = '展示机读标签重组次数过多';
    constructor() {
        super(DisplayMetaLimitError.detail);
        this.name = 'DisplayMetaLimitError';
    }
}
/** 只删除机读块及其内容；不 trim，也不处理 details/style/widget/透明协议壳。 */
export function stripOpaqueDisplayMeta(text, removeComments = false) {
    const cleanup = {};
    for (let pass = 0;; pass++) {
        const ranges = opaqueDisplayMetaRanges(text, removeComments, cleanup);
        if (!ranges.length)
            return text;
        if (pass >= MAX_META_CLEANUP_PASSES)
            throw new DisplayMetaLimitError();
        text = removeRanges(text, ranges);
    }
}
/** 跨有序片段延续机读标签状态，再把保留内容映射回原 kind/title。 */
function stripOpaqueDisplayMetaParts(parts, removeComments = false, separator = '') {
    return cleanMetaParts(parts, separator, (combined, cleanup, current) => {
        let offset = 0;
        const segments = current.map(part => {
            const segment = { start: offset, end: offset + part.text.length };
            offset = segment.end + separator.length;
            return segment;
        });
        return opaqueDisplayMetaRanges(combined, removeComments, cleanup, segments);
    });
}
/** 同一卡面跨宿主续写消息仍是连续 HTML；脚本和属性语境不能在消息边界重置，同时保护 Markdown 代码示例并预先剥离外层 ST 注释宏。 */
export function stripContinuedDisplayMetaParts(parts) {
    return cleanMetaParts(parts, '', continuedMetaRanges);
}
function continuedMetaRanges(joined, cleanup) {
    const stRanges = outerStCommentMacroRanges(joined);
    const blankedForCode = stRanges.length > 0 ? blankRangesWithSpaces(joined, stRanges) : joined;
    const codeRanges = markdownCodeRanges(blankedForCode, { skipHtmlFences: true, skipInsideHtml: true });
    const allBlanked = stRanges.length > 0 || codeRanges.length > 0
        ? mergeRanges([...stRanges, ...codeRanges])
        : [];
    const scanSource = allBlanked.length > 0 ? blankRangesWithSpaces(joined, allBlanked) : joined;
    return opaqueDisplayMetaRanges(scanSource, false, cleanup, undefined, stRanges);
}
function blankRangesWithSpaces(text, ranges) {
    if (ranges.length === 0)
        return text;
    const chunks = [];
    let cursor = 0;
    for (const range of ranges) {
        if (range.start > cursor)
            chunks.push(text.slice(cursor, range.start));
        chunks.push(' '.repeat(range.end - range.start));
        cursor = range.end;
    }
    if (cursor < text.length)
        chunks.push(text.slice(cursor));
    return chunks.join('');
}
/** 按原位置投回片段。已结束的区间不再回看，跨片段区间则保留到最后一个受影响的片段。 */
function cleanMetaParts(parts, separator, findRanges) {
    const cleanup = {};
    for (let pass = 0;; pass++) {
        const ranges = findRanges(parts.map(part => part.text).join(separator), cleanup, parts);
        let offset = 0, firstRange = 0, changed = false;
        const visible = parts.map(part => {
            while (firstRange < ranges.length && ranges[firstRange].end <= offset)
                firstRange++;
            const text = removeRanges(part.text, ranges, offset, firstRange);
            if (text.length !== part.text.length)
                changed = true;
            offset += part.text.length + separator.length;
            return { ...part, text };
        });
        if (!changed)
            return visible;
        if (pass >= MAX_META_CLEANUP_PASSES)
            throw new DisplayMetaLimitError();
        parts = visible;
    }
}
const ST_COMMENT_MACRO_RE = /\{\{\s*\/\/[^{}]*\}\}/g;
const ST_COMMENT_MACRO_Y_RE = /\{\{\s*\/\/[^{}]*\}\}/y;
const PLAIN_DETAILS_OPEN_RE = /^<details(?:\s+open(?:\s*=\s*(?:""|''|"open"|'open'|open|"true"|'true'|true|"1"|'1'|1))?)?\s*>$/i;
function hasClosingDisplayMetaTag(slice) {
    let cursor = 0;
    while (cursor < slice.length) {
        const open = slice.indexOf('</', cursor);
        if (open < 0)
            return false;
        const head = tagHead(slice, open);
        if (head?.closing && DISPLAY_META_NAMES.has(head.name))
            return true;
        cursor = open + 2;
    }
    return false;
}
/**
 * 线性定位位于 Markdown 代码、`<script>`/`<style>` 原始正文与 HTML 标签属性之外的 ST 注释宏 `{{// ...}}` 区间。
 * 预先在机读块与卡片提取前移除这些外层注释宏，防止注释内的 `<!--` / `<think>` / `</think>` / `<div class="card">` 吞掉正文、提前闭合机读块或被误提为交互卡。
 */
function outerStCommentMacroRanges(text) {
    if (!text.includes('{{'))
        return [];
    const code = (text.includes('`') || text.includes('~~~')) ? markdownCodeScanner(text) : null;
    const indented = (text.includes('    ') || text.includes('\t')) ? findIndentedCodeCandidates(text, code) : [];
    const hasAngles = text.includes('<');
    const lastGt = hasAngles ? text.lastIndexOf('>') : -1;
    const scanTagEnd = hasAngles ? createHtmlTagEndScanner(text, text.length, true, 0, lastGt) : null;
    const noCloseForTag = new Set();
    let commentFailUntil = -1;
    let indIdx = 0;
    let cursor = 0;
    const ranges = [];
    const tokens = /\{\{|<|`+|~{3,}/g;
    while (cursor < text.length) {
        tokens.lastIndex = cursor;
        const match = tokens.exec(text);
        if (!match)
            break;
        const at = match.index;
        while (indIdx < indented.length && indented[indIdx].end <= at)
            indIdx++;
        if (indIdx < indented.length && at >= indented[indIdx].start && at < indented[indIdx].end) {
            cursor = indented[indIdx].end;
            continue;
        }
        const tok = match[0];
        if (tok === '{{') {
            ST_COMMENT_MACRO_Y_RE.lastIndex = at;
            const macro = ST_COMMENT_MACRO_Y_RE.exec(text);
            if (macro) {
                ranges.push({ start: at, end: ST_COMMENT_MACRO_Y_RE.lastIndex });
                cursor = ST_COMMENT_MACRO_Y_RE.lastIndex;
                continue;
            }
            cursor = at + 2;
            continue;
        }
        if (tok !== '<') {
            const fence = code?.fence(at);
            if (fence) {
                cursor = fence.end;
                continue;
            }
            const inlineEnd = code?.inlineEnd(at);
            if (inlineEnd != null) {
                const slice = text.slice(at, inlineEnd);
                if (!slice.includes('</') || !hasClosingDisplayMetaTag(slice)) {
                    cursor = inlineEnd;
                    continue;
                }
            }
            cursor = at + tok.length;
            continue;
        }
        if (text.startsWith('<!--', at)) {
            const contentStart = at + 4;
            const abrupt = contentStart < text.length && (text[contentStart] === '>' || text.startsWith('->', contentStart));
            const closed = abrupt || contentStart <= commentFailUntil ? -1 : htmlCommentEnd(text, at, text.length);
            if (closed > 0) {
                cursor = closed;
                continue;
            }
            if (!abrupt && contentStart > commentFailUntil) {
                const nextClose = text.indexOf('-->', contentStart);
                if (nextClose < 0)
                    commentFailUntil = text.length;
                else {
                    const bang = text.indexOf('--!>', contentStart);
                    if (bang >= 0 && bang < nextClose)
                        commentFailUntil = bang;
                }
            }
            cursor = at + 1;
            continue;
        }
        const head = tagHead(text, at);
        if (!head) {
            cursor = at + 1;
            continue;
        }
        const tagEnd = scanTagEnd(head.end);
        if (tagEnd < 0) {
            cursor = at + 1;
            continue;
        }
        if (!head.closing && (head.name === 'script' || head.name === 'style')
            && !isHtmlSelfClosingTag(text, head.end, tagEnd)
            && !isTopLevelMultiWordPseudoTag(text.slice(at, tagEnd))) {
            if (!noCloseForTag.has(head.name)) {
                const closed = opaqueCloseToken(text, head.name, tagEnd, text.length);
                if (closed) {
                    cursor = closed.end;
                    continue;
                }
                noCloseForTag.add(head.name);
            }
            cursor = tagEnd;
            continue;
        }
        cursor = tagEnd;
    }
    return ranges;
}
function stripOuterStCommentMacros(text) {
    if (!text || !text.includes('{{'))
        return text;
    const ranges = outerStCommentMacroRanges(text);
    return ranges.length > 0 ? removeRanges(text, ranges) : text;
}
const SAME_LINE_OPEN_FENCE_RE = /^((?: {0,3}>[ \t]?)*)( {0,3})(<[^<>\r\n]+>)[ \t]+((?:`{3,}[^`\r\n]*|~{3,}[^\r\n]*))$/;
const SAME_LINE_CLOSE_FENCE_RE = /^((?: {0,3}>[ \t]?)*)( {0,3})(`{3,}|~{3,})[ \t]*(<\/[^<>\r\n]+>)[ \t]*$/;
const STANDARD_FENCE_OPEN_RE = /^((?: {0,3}>[ \t]?)*)( {0,3})(`{3,}|~{3,})(.*)$/;
function normalizeMultiWordRawLabel(token) {
    const closing = token[1] === '/';
    let inner = token.slice(closing ? 2 : 1, -1).trim();
    if (!closing && inner.endsWith('/'))
        inner = inner.slice(0, -1).trim();
    return inner.split(/[ \t\u3000]+/).join(' ').toLowerCase();
}
function parseSingleLinePseudoTag(token, attributed) {
    if (!token.startsWith('<') || !token.endsWith('>'))
        return null;
    const name = customTagName(token);
    if (name) {
        if (attributed?.has(name))
            return null;
        return { closing: token[1] === '/', label: name };
    }
    if (isRawTextMultiWordPseudoTagToken(token)) {
        return { closing: token[1] === '/', label: normalizeMultiWordRawLabel(token) };
    }
    return null;
}
function parseStandaloneRawTextLine(line) {
    if (!line.includes('<'))
        return null;
    const layout = scanBlockquoteAndIndent(line);
    if (layout.indentedCode)
        return null;
    const trimmed = trimTrailingHorizontalSpace(line.slice(layout.contentStart));
    if (!isRawTextMultiWordPseudoTagToken(trimmed))
        return null;
    return {
        quotePrefixEnd: layout.quotePrefixEnd,
        closing: trimmed[1] === '/',
        label: normalizeMultiWordRawLabel(trimmed),
    };
}
function countQuoteDepthPrefix(prefix) {
    let depth = 0;
    for (let i = 0; i < prefix.length; i++)
        if (prefix[i] === '>')
            depth++;
    return depth;
}
/**
 * 窄范围成对预拆分同行围栏与自定义伪标签：
 * 1. 当外层已打开独占行伪标签 `<Tag>` 且围栏内部出现同行闭合 ```` ```</Tag> ```` / ```` ``` </Tag> ```` 时，在围栏与 `</Tag>` 之间插入换行；
 * 2. 当行首出现 `<Tag> ```json` 且下文存在匹配的独占行 `</Tag>` 时，将开标签与围栏拆成两行。
 * 严格要求成对匹配，不触碰未配对的代码示例与标准 HTML。
 */
function separateSameLineFencePseudoTags(text) {
    if (!text.includes('<') || (!text.includes('```') && !text.includes('~~~')))
        return text;
    const attributed = collectAttributedCustomElementNames(text);
    const lines = [];
    const lineBreak = /\r?\n/g;
    let start = 0;
    for (let match = lineBreak.exec(text); match; match = lineBreak.exec(text)) {
        lines.push({ content: text.slice(start, match.index), eol: match[0] });
        start = lineBreak.lastIndex;
    }
    lines.push({ content: text.slice(start), eol: '' });
    const standaloneClosers = new Set();
    for (const line of lines) {
        const standalone = extractStandaloneCustomTagLine(line.content);
        if (standalone && (!attributed || standalone.names.every(name => !attributed.has(name)))) {
            const layout = scanBlockquoteAndIndent(line.content);
            const trimmed = trimTrailingHorizontalSpace(line.content.slice(layout.contentStart));
            if (trimmed.startsWith('</'))
                for (const name of standalone.names)
                    standaloneClosers.add(name);
            continue;
        }
        const raw = parseStandaloneRawTextLine(line.content);
        if (raw?.closing) {
            standaloneClosers.add(raw.label);
            continue;
        }
        if (!scanBlockquoteAndIndent(line.content).indentedCode) {
            const sameClose = SAME_LINE_CLOSE_FENCE_RE.exec(line.content);
            if (sameClose) {
                const parsed = parseSingleLinePseudoTag(sameClose[4], attributed);
                if (parsed?.closing)
                    standaloneClosers.add(parsed.label);
            }
        }
    }
    const openTags = new Map();
    const pushTag = (label) => { openTags.set(label, (openTags.get(label) ?? 0) + 1); };
    const popTag = (label) => {
        const n = openTags.get(label) ?? 0;
        if (n <= 1)
            openTags.delete(label);
        else
            openTags.set(label, n - 1);
    };
    let activeFence = null;
    let changed = false;
    const out = [];
    for (const line of lines) {
        const value = line.content;
        const defaultEol = line.eol || '\n';
        const layout = scanBlockquoteAndIndent(value);
        if (activeFence !== null) {
            if (!layout.indentedCode) {
                const openLike = STANDARD_FENCE_OPEN_RE.exec(value);
                if (openLike) {
                    const qDepth = countQuoteDepthPrefix(openLike[1]);
                    const marker = openLike[3];
                    const tail = openLike[4];
                    if (qDepth === activeFence.quoteDepth && marker[0] === activeFence.char && marker.length >= activeFence.len && /^[ \t]*$/.test(tail)) {
                        activeFence = null;
                        out.push(value, line.eol);
                        continue;
                    }
                }
                if (activeFence.openedUnder.size > 0) {
                    const sameClose = SAME_LINE_CLOSE_FENCE_RE.exec(value);
                    if (sameClose) {
                        const quotePrefix = sameClose[1];
                        const indent = sameClose[2];
                        const marker = sameClose[3];
                        const closeToken = sameClose[4];
                        const qDepth = countQuoteDepthPrefix(quotePrefix);
                        if (qDepth === activeFence.quoteDepth && marker[0] === activeFence.char && marker.length >= activeFence.len) {
                            const parsed = parseSingleLinePseudoTag(closeToken, attributed);
                            if (parsed?.closing && activeFence.openedUnder.has(parsed.label)) {
                                out.push(`${quotePrefix}${indent}${marker}${defaultEol}${quotePrefix}${closeToken}`, line.eol);
                                activeFence = null;
                                popTag(parsed.label);
                                changed = true;
                                continue;
                            }
                        }
                    }
                }
            }
            // 引用深度跌出当前围栏时，按 CommonMark 结束围栏。
            const qDepth = countQuoteDepthPrefix(value.slice(0, layout.quotePrefixEnd));
            if (qDepth < activeFence.quoteDepth)
                activeFence = null;
            else {
                out.push(value, line.eol);
                continue;
            }
        }
        if (!layout.indentedCode) {
            const fenceOpen = STANDARD_FENCE_OPEN_RE.exec(value);
            if (fenceOpen) {
                const marker = fenceOpen[3];
                const info = fenceOpen[4];
                if (!(marker[0] === '`' && info.includes('`'))) {
                    activeFence = {
                        char: marker[0],
                        len: marker.length,
                        quoteDepth: countQuoteDepthPrefix(fenceOpen[1]),
                        openedUnder: new Set(openTags.keys()),
                    };
                    out.push(value, line.eol);
                    continue;
                }
            }
        }
        const standalone = extractStandaloneCustomTagLine(value);
        if (standalone && (!attributed || standalone.names.every(name => !attributed.has(name)))) {
            const trimmed = trimTrailingHorizontalSpace(value.slice(layout.contentStart));
            if (trimmed.startsWith('</')) {
                for (const name of standalone.names)
                    popTag(name);
            }
            else {
                for (const name of standalone.names)
                    pushTag(name);
            }
            out.push(value, line.eol);
            continue;
        }
        const rawStandalone = parseStandaloneRawTextLine(value);
        if (rawStandalone) {
            if (rawStandalone.closing)
                popTag(rawStandalone.label);
            else
                pushTag(rawStandalone.label);
            out.push(value, line.eol);
            continue;
        }
        if (!layout.indentedCode) {
            const sameOpen = SAME_LINE_OPEN_FENCE_RE.exec(value);
            if (sameOpen) {
                const quotePrefix = sameOpen[1];
                const indent = sameOpen[2];
                const openToken = sameOpen[3];
                const fenceRest = sameOpen[4];
                const parsed = parseSingleLinePseudoTag(openToken, attributed);
                if (parsed && !parsed.closing && standaloneClosers.has(parsed.label)) {
                    const markerMatch = /^(`{3,}|~{3,})(.*)$/.exec(fenceRest);
                    if (markerMatch && !(markerMatch[1][0] === '`' && markerMatch[2].includes('`'))) {
                        pushTag(parsed.label);
                        activeFence = {
                            char: markerMatch[1][0],
                            len: markerMatch[1].length,
                            quoteDepth: countQuoteDepthPrefix(quotePrefix),
                            openedUnder: new Set(openTags.keys()),
                        };
                        out.push(`${quotePrefix}${indent}${openToken}${defaultEol}${quotePrefix}${fenceRest}`, line.eol);
                        changed = true;
                        continue;
                    }
                }
            }
        }
        out.push(value, line.eol);
    }
    return changed ? out.join('') : text;
}
/** 第一阶段清理：执行代码保护、机读块/注释/小部件剥离，供跨片段伪标签收集与最终收口共用，避免重复 8 阶段扫描。 */
function prepareMarkdownForMeta(text, keepHtmlWidgets = false) {
    if (!text)
        return { done: true, result: text };
    const normalized = separateSameLineFencePseudoTags(stripOuterStCommentMacros(text));
    const protectedCode = protectMarkdownCode(normalized);
    const visible = stripOpaqueDisplayMeta(protectedCode.masked);
    if (!visible.includes('<'))
        return { done: true, result: protectedCode.restore(tidy(stripStCommentMacros(visible))) };
    if (!keepHtmlWidgets && isCoverHtml(visible))
        return { done: true, result: protectedCode.restore(visible) };
    let out = stripStCommentMacros(stripHtmlComments(visible));
    if (out !== visible && out.includes('<'))
        out = stripOpaqueDisplayMeta(out);
    if (!keepHtmlWidgets) {
        out = stripWidgetTail(stripClosedHtmlWidgets(out));
    }
    return { done: false, protectedCode, preCustom: out };
}
/** 第二阶段清理：在已完成的 preCustom 骨架上应用跨片段自定义伪标签与协议标签清理并还原代码占位符。 */
function finishMarkdownMeta(prepared, extraCustomTagNames, options) {
    if (prepared.done)
        return prepared.result;
    let out = prepared.preCustom;
    if (!out.includes('<'))
        return prepared.protectedCode.restore(tidy(out));
    const preservedMask = options?.preservedCustomElements && options.preservedCustomElements.size > 0
        ? maskPreservedCustomElements(out, options.preservedCustomElements)
        : null;
    out = preservedMask ? preservedMask.masked : out;
    out = stripCustomTags(out, extraCustomTagNames, {
        stripPairedRawTextPseudoTags: true,
        ...(options?.extraLowerPaired ? { extraLowerPaired: options.extraLowerPaired } : {}),
        ...(options?.extraRawPaired ? { extraRawPaired: options.extraRawPaired } : {}),
    });
    out = stripProtocolTags(out);
    if (preservedMask)
        out = preservedMask.restore(out);
    return prepared.protectedCode.restore(tidy(out));
}
/** 从一段待清理 Markdown 文本中提取已剥离代码/机读块/小部件后的纯骨架，供跨片段自定义伪标签收集复用。 */
function cleanMarkdownForCustomTagScan(text) {
    if (!text || !text.includes('<'))
        return null;
    const prepared = prepareMarkdownForMeta(text, false);
    if (prepared.done)
        return null;
    return prepared.preCustom.includes('<') ? prepared.preCustom : null;
}
/** 从已完成第一阶段预清理的骨架列表中汇总跨片段伪标签与受保护自定义元素集合。 */
function collectCrossPartCustomTagsFromCleaned(cleanedTexts) {
    const sharedNames = new Set();
    const attributed = new Set();
    const lineBreak = /\r?\n/g;
    for (const cleaned of cleanedTexts) {
        const localAttr = collectAttributedCustomElementNames(cleaned);
        if (localAttr)
            for (const name of localAttr)
                attributed.add(name);
        lineBreak.lastIndex = 0;
        let lineStart = 0;
        const inspectLine = (line) => {
            const standalone = extractStandaloneCustomTagLine(line);
            if (standalone)
                for (const name of standalone.names)
                    sharedNames.add(name);
        };
        for (let match = lineBreak.exec(cleaned); match; match = lineBreak.exec(cleaned)) {
            inspectLine(cleaned.slice(lineStart, match.index));
            lineStart = lineBreak.lastIndex;
        }
        inspectLine(cleaned.slice(lineStart));
    }
    for (const name of attributed)
        sharedNames.delete(name);
    const extraLowerPaired = new Set(cleanedTexts.length > 0 ? (collectLowercaseMultiWordPairs(cleanedTexts) ?? []) : []);
    // 若某片段存在独占行全小写多词安全开标签（如 `<time status>`），而兄弟片段以同行残余闭标签收尾（如 `</time status> 尾注`），
    // 复核其确属 `plainDetailsSyntax` 安全白名单且下文存在精确闭标签后一并纳入 `extraLowerPaired`，保证跨段成对清理。
    if (cleanedTexts.length > 0) {
        const candidateLowerOpen = new Set();
        for (const cleaned of cleanedTexts) {
            lineBreak.lastIndex = 0;
            let lineStart = 0;
            const scanOpen = (line) => {
                const layout = scanBlockquoteAndIndent(line);
                if (layout.indentedCode)
                    return;
                const trimmed = trimTrailingHorizontalSpace(line.slice(layout.contentStart));
                if (!trimmed.startsWith('<') || trimmed.startsWith('</') || !trimmed.endsWith('>') || trimmed.includes('='))
                    return;
                if (!trimmed.includes(' ') && !trimmed.includes('\t') && !trimmed.includes('\u3000'))
                    return;
                if (trimmed.indexOf('>') !== trimmed.length - 1)
                    return;
                const probed = collectLowercaseMultiWordPairs([trimmed, `</${trimmed.slice(1)}`]);
                if (probed)
                    for (const label of probed)
                        if (!extraLowerPaired.has(label))
                            candidateLowerOpen.add(label);
            };
            for (let match = lineBreak.exec(cleaned); match; match = lineBreak.exec(cleaned)) {
                scanOpen(cleaned.slice(lineStart, match.index));
                lineStart = lineBreak.lastIndex;
            }
            scanOpen(cleaned.slice(lineStart));
        }
        if (candidateLowerOpen.size > 0) {
            for (const cleaned of cleanedTexts) {
                if (!cleaned.includes('</'))
                    continue;
                let pos = 0;
                let nextGt = -1;
                while (pos < cleaned.length) {
                    const open = cleaned.indexOf('</', pos);
                    if (open < 0)
                        break;
                    if (nextGt < open + 2)
                        nextGt = cleaned.indexOf('>', open + 2);
                    if (nextGt < 0)
                        break;
                    const nextLt = cleaned.indexOf('<', open + 2);
                    if (nextLt >= 0 && nextLt < nextGt) {
                        pos = nextLt;
                        continue;
                    }
                    const inner = cleaned.slice(open + 2, nextGt);
                    if (!inner.includes('\n') && !inner.includes('\r') && !inner.includes('=')) {
                        const label = inner.trim().split(/[ \t\u3000]+/).join(' ').toLowerCase();
                        if (candidateLowerOpen.has(label))
                            extraLowerPaired.add(label);
                    }
                    pos = nextGt + 1;
                }
            }
        }
    }
    const extraRawPaired = cleanedTexts.length > 0 ? collectRawTextMultiWordPairs(cleanedTexts) : null;
    return {
        ...(sharedNames.size > 0 ? { extraCustomTags: sharedNames } : {}),
        ...(extraLowerPaired.size > 0 ? { extraLowerPaired } : {}),
        ...(extraRawPaired && extraRawPaired.size > 0 ? { extraRawPaired } : {}),
        ...(attributed.size > 0 ? { preservedCustomElements: attributed } : {}),
    };
}
/** 收集单段 Markdown 文本中所有独占行的自定义伪标签键，排除带属性连字符自定义元素，供跨 HTML 卡片拆分的兄弟片段共享清理。 */
export function collectStandaloneCustomTagNames(text) {
    const names = new Set();
    const cleaned = cleanMarkdownForCustomTagScan(text);
    if (!cleaned)
        return names;
    const attributed = collectAttributedCustomElementNames(cleaned);
    const lineBreak = /\r?\n/g;
    let lineStart = 0;
    for (let match = lineBreak.exec(cleaned); match; match = lineBreak.exec(cleaned)) {
        const standalone = extractStandaloneCustomTagLine(cleaned.slice(lineStart, match.index));
        if (standalone)
            for (const name of standalone.names)
                names.add(name);
        lineStart = lineBreak.lastIndex;
    }
    const tail = extractStandaloneCustomTagLine(cleaned.slice(lineStart));
    if (tail)
        for (const name of tail.names)
            names.add(name);
    if (attributed)
        for (const name of attributed)
            names.delete(name);
    return names;
}
/**
 * 跨多个 Markdown 兄弟片段收集共享的独占行自定义伪标签名、跨段成对全小写多词安全伪标签、
 * 以及跨段成对 Tier 2 raw-text 多词伪标签，同时收集任意片段中带属性的连字符自定义元素名供全局保护。
 */
export function collectCrossPartCustomTags(markdownTexts) {
    const cleanedTexts = [];
    for (const text of markdownTexts) {
        const cleaned = cleanMarkdownForCustomTagScan(text);
        if (cleaned)
            cleanedTexts.push(cleaned);
    }
    return collectCrossPartCustomTagsFromCleaned(cleanedTexts);
}
/**
 * 两阶段批量清理兄弟 Markdown 片段：每段只执行一次 8 阶段预清理（代码保护/机读块/小部件），
 * 直接复用预清理骨架收集跨片段自定义伪标签并完成收口，消除重复扫描。
 */
export function sanitizeMarkdownParts(markdownTexts) {
    if (markdownTexts.length === 0)
        return { cleaned: [], cross: {} };
    const prepared = new Array(markdownTexts.length);
    const cleanedTexts = [];
    for (let i = 0; i < markdownTexts.length; i++) {
        const item = prepareMarkdownForMeta(markdownTexts[i], false);
        prepared[i] = item;
        if (!item.done && item.preCustom.includes('<'))
            cleanedTexts.push(item.preCustom);
    }
    const cross = cleanedTexts.length > 0 ? collectCrossPartCustomTagsFromCleaned(cleanedTexts) : {};
    const metaOptions = cross.extraLowerPaired || cross.extraRawPaired || cross.preservedCustomElements
        ? {
            extraLowerPaired: cross.extraLowerPaired,
            extraRawPaired: cross.extraRawPaired,
            preservedCustomElements: cross.preservedCustomElements,
        }
        : undefined;
    const cleaned = new Array(markdownTexts.length);
    for (let i = 0; i < prepared.length; i++) {
        cleaned[i] = finishMarkdownMeta(prepared[i], cross.extraCustomTags, metaOptions);
    }
    return { cleaned, cross };
}
/** 临时遮蔽已在兄弟片段带属性出现的自定义元素开闭标签，防止单片段 `stripCustomTags` 误删其独立闭合行（如 `</my-widget>`）。 */
function maskPreservedCustomElements(text, preserved) {
    if (!text.includes('<') || preserved.size === 0)
        return { masked: text, restore: value => value };
    const scanTagEnd = createHtmlTagEndScanner(text, text.length, true);
    const ranges = [];
    let cursor = 0;
    while (cursor < text.length) {
        const open = text.indexOf('<', cursor);
        if (open < 0)
            break;
        const head = tagHead(text, open);
        if (!head || !preserved.has(head.name)) {
            cursor = open + 1;
            continue;
        }
        const end = scanTagEnd(head.end);
        if (end < 0) {
            cursor = open + 1;
            continue;
        }
        ranges.push({ start: open, end });
        cursor = end;
    }
    if (ranges.length === 0)
        return { masked: text, restore: value => value };
    const sentinel = pickUnusedSentinel(text, 'tavernCustomElem');
    const saved = [];
    let masked = '';
    let pos = 0;
    for (const [index, range] of ranges.entries()) {
        masked += text.slice(pos, range.start) + `${sentinel}${index}${sentinel}`;
        saved.push(text.slice(range.start, range.end));
        pos = range.end;
    }
    masked += text.slice(pos);
    const escaped = sentinel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`${escaped}(\\d+)${escaped}`, 'g');
    return { masked, restore: value => value.replace(pattern, (_raw, index) => saved[Number(index)] ?? '') };
}
/**
 * 线性判定文本是否以真实顶层文档外壳（`<!DOCTYPE html>` / `<html>` / `<body>`）开头：
 * 仅跳过前导空白、HTML 注释、ST 注释宏及可选闭合 `<style>`/`<link>`/`<meta>` 前导标签；
 * 若前方已出现普通正文、自定义伪标签或 4 列缩进代码，立即返回 `false`，避免混合内容跳过伪标签与注释清理。
 */
function isCoverHtml(text) {
    if (!text.includes('<'))
        return false;
    const scanTagEnd = createHtmlTagEndScanner(text, text.length, true);
    let cursor = 0;
    let lineStart = 0;
    let nextLine = text.indexOf('\n');
    let cachedLineStart = -1;
    let cachedLineIndented = false;
    let noStyleClose = false;
    const isCurrentLineIndented = (pos) => {
        while (nextLine >= 0 && nextLine < pos) {
            lineStart = nextLine + 1;
            nextLine = text.indexOf('\n', lineStart);
        }
        if (cachedLineStart !== lineStart) {
            const lineEnd = nextLine >= 0 ? nextLine : text.length;
            let prefixEnd = lineStart;
            while (prefixEnd < lineEnd && (text[prefixEnd] === ' ' || text[prefixEnd] === '\t' || text[prefixEnd] === '>'))
                prefixEnd++;
            cachedLineIndented = scanBlockquoteAndIndent(text.slice(lineStart, prefixEnd)).indentedCode;
            cachedLineStart = lineStart;
        }
        return cachedLineIndented;
    };
    while (cursor < text.length) {
        while (cursor < text.length && isHtmlSpace(text[cursor]))
            cursor++;
        if (cursor >= text.length)
            return false;
        if (text.startsWith('{{', cursor)) {
            ST_COMMENT_MACRO_Y_RE.lastIndex = cursor;
            const macro = ST_COMMENT_MACRO_Y_RE.exec(text);
            if (!macro)
                return false;
            cursor = ST_COMMENT_MACRO_Y_RE.lastIndex;
            continue;
        }
        if (text[cursor] !== '<')
            return false;
        const open = cursor;
        if (text.startsWith('<!--', open)) {
            const end = htmlCommentEnd(text, open, text.length);
            if (end < 0)
                return false;
            cursor = end;
            continue;
        }
        if (isCurrentLineIndented(open))
            return false;
        if (/^<!doctype(?=[\t\n\f\r >])/i.test(text.slice(open, open + 16))) {
            return /^<!doctype[\t\n\f\r ]+html(?=[\t\n\f\r />]|$)/i.test(text.slice(open, open + 32));
        }
        const head = tagHead(text, open);
        if (!head || head.closing)
            return false;
        const tagEnd = scanTagEnd(head.end);
        if (head.name === 'html' || head.name === 'body') {
            if (tagEnd > 0) {
                const token = text.slice(open, tagEnd);
                return !isHtmlSelfClosingTag(text, head.end, tagEnd) && !isTopLevelMultiWordPseudoTag(token);
            }
            return true;
        }
        if (tagEnd < 0)
            return false;
        if (head.name === 'link' || head.name === 'meta') {
            if (isTopLevelMultiWordPseudoTag(text.slice(open, tagEnd)))
                return false;
            cursor = tagEnd;
            continue;
        }
        if (head.name === 'style') {
            if (isHtmlSelfClosingTag(text, head.end, tagEnd) || isTopLevelMultiWordPseudoTag(text.slice(open, tagEnd)))
                return false;
            if (noStyleClose)
                return false;
            const closed = opaqueCloseToken(text, 'style', tagEnd, text.length);
            if (!closed) {
                noStyleClose = true;
                return false;
            }
            cursor = closed.end;
            continue;
        }
        return false;
    }
    return false;
}
const CLOSED_WIDGET_OPEN_RE = /<(?:style|details)(?=[\t\n\f\r />])/i;
const CLOSED_WIDGET_CLOSE_RE = /<\/(?:style|details)(?=[\t\n\f\r >])/i;
/** 线性平衡清理已闭合的 `<style>...</style>` 与嵌套 `<details>...</details>`，跳过脚本字面量、自闭合、未闭合 `<` 比较式与多词伪标签。 */
function stripClosedHtmlWidgets(text) {
    if (!text.includes('<') || !CLOSED_WIDGET_OPEN_RE.test(text) || !CLOSED_WIDGET_CLOSE_RE.test(text))
        return text;
    const scanTagEnd = createHtmlTagEndScanner(text, text.length, true);
    const out = [];
    let copied = 0;
    let cursor = 0;
    let noScriptClose = false;
    let noStyleClose = false;
    let noDetailsClose = false;
    const findBalancedDetailsEnd = (start) => {
        let pos = start;
        let depth = 1;
        while (pos < text.length) {
            const open = text.indexOf('<', pos);
            if (open < 0)
                return -1;
            const head = tagHead(text, open);
            if (!head) {
                pos = open + 1;
                continue;
            }
            const end = scanTagEnd(head.end);
            if (end < 0) {
                pos = open + 1;
                continue;
            }
            if (!head.closing && (head.name === 'script' || head.name === 'style')
                && !isHtmlSelfClosingTag(text, head.end, end)
                && !isTopLevelMultiWordPseudoTag(text.slice(open, end))) {
                const closed = opaqueCloseToken(text, head.name, end, text.length);
                if (!closed)
                    return -1;
                pos = closed.end;
                continue;
            }
            if (head.name === 'details') {
                const token = text.slice(open, end);
                if (head.closing) {
                    if (!isTopLevelMultiWordPseudoTag(token) && --depth === 0)
                        return end;
                }
                else if (!isHtmlSelfClosingTag(text, head.end, end) && !isTopLevelMultiWordPseudoTag(token)) {
                    depth++;
                }
            }
            pos = end;
        }
        return -1;
    };
    while (cursor < text.length) {
        const open = text.indexOf('<', cursor);
        if (open < 0)
            break;
        const head = tagHead(text, open);
        if (!head || head.closing) {
            cursor = open + 1;
            continue;
        }
        const tagEnd = scanTagEnd(head.end);
        if (tagEnd < 0) {
            cursor = open + 1;
            continue;
        }
        const token = text.slice(open, tagEnd);
        if (head.name === 'script' && !isHtmlSelfClosingTag(text, head.end, tagEnd) && !isTopLevelMultiWordPseudoTag(token)) {
            if (!noScriptClose) {
                const closed = opaqueCloseToken(text, 'script', tagEnd, text.length);
                if (closed) {
                    cursor = closed.end;
                    continue;
                }
                noScriptClose = true;
            }
            cursor = tagEnd;
            continue;
        }
        if ((head.name === 'style' || head.name === 'details') && !isHtmlSelfClosingTag(text, head.end, tagEnd)) {
            if (!isTopLevelMultiWordPseudoTag(token)) {
                if (head.name === 'style' && !noStyleClose) {
                    const closed = opaqueCloseToken(text, 'style', tagEnd, text.length);
                    if (closed) {
                        if (open > copied)
                            out.push(text.slice(copied, open));
                        copied = closed.end;
                        cursor = closed.end;
                        continue;
                    }
                    noStyleClose = true;
                }
                else if (head.name === 'details' && !noDetailsClose) {
                    const closedEnd = findBalancedDetailsEnd(tagEnd);
                    if (closedEnd > 0) {
                        if (open > copied)
                            out.push(text.slice(copied, open));
                        copied = closedEnd;
                        cursor = closedEnd;
                        continue;
                    }
                    noDetailsClose = true;
                }
            }
        }
        cursor = tagEnd;
    }
    if (copied === 0)
        return text;
    if (copied < text.length)
        out.push(text.slice(copied));
    return out.join('');
}
/** 线性判定属性切片是否包含 `stream-log` 或 `*-box` 小部件类名，消除 `\b[\w-]*-box\b` 二次回溯。 */
function hasWidgetAttr(attrs) {
    if (/\bstream-log\b/i.test(attrs))
        return true;
    if (!/-box\b/i.test(attrs))
        return false;
    let sawWord = false;
    for (let i = 0; i < attrs.length; i++) {
        const ch = attrs[i];
        if (ch === '-' && sawWord && attrs.slice(i, i + 4).toLowerCase() === '-box') {
            const after = attrs[i + 4];
            if (!after || !/\w/.test(after))
                return true;
        }
        if (/\w/.test(ch))
            sawWord = true;
        else if (ch !== '-')
            sawWord = false;
    }
    return false;
}
/**
 * 日志/折叠小部件几乎总是接在正文之后，且经常标签没闭合。
 * 按精确 HTML5 标签边界线性扫描并从第一个特征开标签切到文末，避免误伤自定义元素（如 `<div-box>`/`<style:1>`）、比较符号（如 `a<b`）与多词伪标签（如 `<Main Quest>`/`<Style Guide>`）。
 */
function stripWidgetTail(text) {
    if (!text.includes('<'))
        return text;
    const scanTagEnd = createHtmlTagEndScanner(text, text.length, true);
    let cursor = 0;
    let noScriptClose = false;
    while (cursor < text.length) {
        const open = text.indexOf('<', cursor);
        if (open < 0)
            break;
        const head = tagHead(text, open);
        if (!head) {
            cursor = open + 1;
            continue;
        }
        const tagEnd = scanTagEnd(head.end);
        if (!head.closing && head.name === 'script' && tagEnd > 0 && !isHtmlSelfClosingTag(text, head.end, tagEnd)) {
            if (!isTopLevelMultiWordPseudoTag(text.slice(open, tagEnd))) {
                if (!noScriptClose) {
                    const closed = opaqueCloseToken(text, 'script', tagEnd, text.length);
                    if (closed) {
                        cursor = closed.end;
                        continue;
                    }
                    noScriptClose = true;
                }
            }
            cursor = tagEnd;
            continue;
        }
        if (!head.closing && (head.name === 'div' || head.name === 'details' || head.name === 'style')) {
            if (tagEnd > 0) {
                const token = text.slice(open, tagEnd);
                if (isHtmlSelfClosingTag(text, head.end, tagEnd) || isTopLevelMultiWordPseudoTag(token)) {
                    cursor = tagEnd;
                    continue;
                }
                if (head.name === 'style')
                    return text.slice(0, open);
                if (hasWidgetAttr(text.slice(head.end, tagEnd - 1)))
                    return text.slice(0, open);
                cursor = tagEnd;
                continue;
            }
            const tail = text.slice(open);
            if (!tail.includes('\n') && !tail.includes('\r') && !tail.includes('=') && isTopLevelMultiWordPseudoTag(`${tail.trimEnd()}>`)) {
                cursor = open + 1;
                continue;
            }
            if (head.name === 'style')
                return text.slice(0, open);
            if (hasWidgetAttr(text.slice(head.end)))
                return text.slice(0, open);
            cursor = open + 1;
            continue;
        }
        cursor = tagEnd > 0 ? tagEnd : open + 1;
    }
    return text;
}
function trimTrailingHorizontalSpace(value) {
    let end = value.length;
    while (end > 0 && (value[end - 1] === ' ' || value[end - 1] === '\t'))
        end--;
    return end === value.length ? value : value.slice(0, end);
}
function trimLeadingBlankLines(value) {
    let start = 0;
    while (start < value.length) {
        let pos = start;
        while (pos < value.length && (value[pos] === ' ' || value[pos] === '\t'))
            pos++;
        if (value[pos] === '\r') {
            start = value[pos + 1] === '\n' ? pos + 2 : pos + 1;
            continue;
        }
        if (value[pos] === '\n') {
            start = pos + 1;
            continue;
        }
        break;
    }
    return start === 0 ? value : value.slice(start);
}
function trimTrailingBlankLinesAndSpaces(value) {
    let end = value.length;
    while (end > 0 && (value[end - 1] === ' ' || value[end - 1] === '\t' || value[end - 1] === '\n' || value[end - 1] === '\r')) {
        end--;
    }
    return end === value.length ? value : value.slice(0, end);
}
function tidy(text) {
    let out = text
        // 保留非空行末且下一行非空时的 CommonMark 硬换行（两空格），其余行尾与空白行空白照常裁剪。
        .replace(/([^\r\n \t])([ \t]+)(?=\r?\n([^\r\n]*))/g, (_m, lead, spaces, nextLine) => lead + (/^ {2,}$/.test(spaces) && nextLine.trim().length > 0 ? '  ' : ''))
        .replace(/^[ \t]+(?=\r?\n)/gm, '')
        .replace(/(\r?\n)(?:\r?\n){2,}/g, '$1$1');
    out = trimTrailingBlankLinesAndSpaces(trimLeadingBlankLines(out));
    if (!out)
        return '';
    if (!out.includes('\n') && !out.includes('\r')) {
        // 单行纯 4 空格或制表符缩进代码（如 `    <html>代码</html>`、`\t<status1>`）保留前导缩进；其余单行维持 `.trim()` 兼容历史回归。
        return out.startsWith('    ') || out.startsWith('\t') ? trimTrailingHorizontalSpace(out) : out.trim();
    }
    const firstBreak = out.search(/\r\n|\r|\n/);
    const firstLine = firstBreak >= 0 ? out.slice(0, firstBreak) : out;
    // 多行文本首行达 4 列缩进代码时保留缩进；普通前导空白照常裁剪。
    if (!scanBlockquoteAndIndent(firstLine).indentedCode) {
        let start = 0;
        while (start < out.length && (out[start] === ' ' || out[start] === '\t'))
            start++;
        if (start > 0)
            out = out.slice(start);
    }
    return out;
}
function stripStCommentMacros(text) {
    return text.includes('{{') ? text.replace(ST_COMMENT_MACRO_RE, '') : text;
}
/** 线性判定片段是否仅由 `<style>` 及配套 `<link>`/`<meta>`/注释组成，替代指数回溯的 `styleOnly` 正则。 */
function isStyleOnlyFragment(text) {
    if (!text || !text.includes('<'))
        return false;
    let cursor = 0;
    let sawStyle = false;
    while (cursor < text.length) {
        while (cursor < text.length && isHtmlSpace(text[cursor]))
            cursor++;
        if (cursor >= text.length)
            break;
        if (text.startsWith('<!--', cursor)) {
            const closed = htmlCommentEnd(text, cursor, text.length);
            if (closed < 0)
                return false;
            cursor = closed;
            continue;
        }
        const head = tagHead(text, cursor);
        if (!head || head.closing)
            return false;
        const end = htmlTagEnd(text, cursor);
        if (end < 0)
            return false;
        if (head.name === 'link' || head.name === 'meta') {
            cursor = end;
            continue;
        }
        if (head.name === 'style') {
            if (isHtmlSelfClosingTag(text, head.end, end))
                return false;
            const opaqueEnd = findHtmlOpaqueEnd(text, end, 'style');
            if (opaqueEnd === null)
                return false;
            sawStyle = true;
            cursor = opaqueEnd;
            continue;
        }
        return false;
    }
    return sawStyle;
}
const NESTED_CSS_AT_RULES = new Set([
    'media', 'supports', 'layer', 'container', 'scope', 'document', 'starting-style',
]);
const STANDALONE_ROOT_SELECTORS = new Set(['html', 'body']);
const STANDALONE_VISUAL_PROP_RE = /(?:^|[;\s])(?:content|background|border|min-height|height|box-shadow)\s*:/i;
function selectorTargetsDocumentRoot(selector) {
    const len = selector.length;
    let bracketDepth = 0;
    let i = 0;
    while (i < len) {
        const ch = selector[i];
        if (ch === '[') {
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
        if (bracketDepth > 0) {
            i++;
            continue;
        }
        if (ch === ':') {
            let j = i + 1;
            if (selector[j] === ':')
                j++;
            const start = j;
            while (j < len && /[A-Za-z0-9_-]/.test(selector[j]))
                j++;
            if (selector.slice(start, j).toLowerCase() === 'root')
                return true;
            i = j;
            continue;
        }
        if (/[A-Za-z]/.test(ch)) {
            const prev = i > 0 ? selector[i - 1] : undefined;
            let j = i + 1;
            while (j < len && /[A-Za-z0-9_-]/.test(selector[j]))
                j++;
            const word = selector.slice(i, j).toLowerCase();
            const next = j < len ? selector[j] : undefined;
            if (STANDALONE_ROOT_SELECTORS.has(word)
                && (!prev || !/[.#\w:-]/.test(prev))
                && (!next || !/[\w-]/.test(next))) {
                return true;
            }
            i = j;
            continue;
        }
        i++;
    }
    return false;
}
function cssBodyHasStandaloneVisual(css) {
    const len = css.length;
    const stack = [];
    let headerStart = 0;
    let headerPieces = [];
    let pendingAtNested = false;
    let i = 0;
    const top = () => stack.at(-1);
    const flushHeader = (end) => {
        if (end > headerStart)
            headerPieces.push(css.slice(headerStart, end));
        const text = headerPieces.join('');
        headerPieces = [];
        headerStart = end + 1;
        return text;
    };
    while (i < len) {
        const ch = css[i];
        if (ch === '/' && css[i + 1] === '*') {
            const cur = top();
            if (!cur || cur.kind === 'at-nested') {
                if (i > headerStart)
                    headerPieces.push(css.slice(headerStart, i));
            }
            const close = css.indexOf('*/', i + 2);
            if (close < 0)
                return false;
            i = close + 2;
            if (!cur || cur.kind === 'at-nested')
                headerStart = i;
            else if (cur.targetsRoot)
                cur.decl.push(' ');
            continue;
        }
        if (ch === '"' || ch === "'") {
            const q = ch;
            const strStart = i;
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
            const cur = top();
            if (cur?.kind === 'decl' && cur.targetsRoot)
                cur.decl.push(' ');
            else if (!cur || cur.kind === 'at-nested') {
                if (strStart > headerStart)
                    headerPieces.push(css.slice(headerStart, strStart));
                headerPieces.push(' ');
                headerStart = i;
            }
            continue;
        }
        const cur = top();
        if (cur?.kind === 'decl') {
            if (ch === '{') {
                // 支持 CSS Nesting（如 `body { & .inner { color: red; } background: #111; }`）与嵌套 `@media`；
                // 仅拼接上次分隔符后的当前嵌套头，避免反复 join 整个 decl 退化为 O(N^2)。
                let nestedTargetsRoot = false;
                if (cur.targetsRoot) {
                    const nestedHeader = cur.decl.slice(cur.lastSep).join('').trimStart();
                    if (nestedHeader.startsWith('@')) {
                        const atName = /^@([A-Za-z0-9_-]+)/.exec(nestedHeader)?.[1]?.toLowerCase();
                        if (atName && NESTED_CSS_AT_RULES.has(atName))
                            nestedTargetsRoot = true;
                    }
                    cur.decl.push(';');
                    cur.lastSep = cur.decl.length;
                }
                stack.push({ kind: 'decl', targetsRoot: nestedTargetsRoot, decl: [], lastSep: 0 });
                i++;
                continue;
            }
            if (ch === '}') {
                if (cur.targetsRoot && STANDALONE_VISUAL_PROP_RE.test(cur.decl.join('')))
                    return true;
                stack.pop();
                const parent = top();
                if (!parent || parent.kind === 'at-nested') {
                    headerPieces = [];
                    headerStart = i + 1;
                    pendingAtNested = false;
                }
                i++;
                continue;
            }
            if (cur.targetsRoot) {
                cur.decl.push(ch);
                if (ch === ';')
                    cur.lastSep = cur.decl.length;
            }
            i++;
            continue;
        }
        if (ch === '@') {
            let j = i + 1;
            while (j < len && /[A-Za-z0-9_-]/.test(css[j]))
                j++;
            if (NESTED_CSS_AT_RULES.has(css.slice(i + 1, j).toLowerCase()))
                pendingAtNested = true;
            i = j;
            continue;
        }
        if (ch === ';') {
            headerPieces = [];
            headerStart = i + 1;
            pendingAtNested = false;
            i++;
            continue;
        }
        if (ch === '{') {
            const header = flushHeader(i);
            stack.push(pendingAtNested
                ? { kind: 'at-nested', targetsRoot: false, decl: [], lastSep: 0 }
                : { kind: 'decl', targetsRoot: selectorTargetsDocumentRoot(header), decl: [], lastSep: 0 });
            pendingAtNested = false;
            i++;
            continue;
        }
        if (ch === '}') {
            if (stack.length > 0)
                stack.pop();
            headerPieces = [];
            headerStart = i + 1;
            pendingAtNested = false;
            i++;
            continue;
        }
        i++;
    }
    return false;
}
/** 线性判定独立 `<style>` 是否在 `html`/`body`/`:root` 上具备独立视觉效果（如伪元素 `content` 或背景/边框盒），避免把宿主 `.mes_text::before` 留成空白 iframe。 */
function hasStandaloneVisualCss(cssText) {
    if (!cssText)
        return false;
    if (!cssText.includes('<'))
        return cssBodyHasStandaloneVisual(cssText);
    let sawStyle = false;
    let cursor = 0;
    while (cursor < cssText.length) {
        const open = cssText.indexOf('<', cursor);
        if (open < 0)
            break;
        if (cssText.startsWith('<!--', open)) {
            const end = htmlCommentEnd(cssText, open, cssText.length);
            if (end < 0)
                break;
            cursor = end;
            continue;
        }
        const head = tagHead(cssText, open);
        if (!head) {
            cursor = open + 1;
            continue;
        }
        const end = htmlTagEnd(cssText, open);
        if (end < 0)
            break;
        if (!head.closing && head.name === 'style') {
            sawStyle = true;
            const closed = opaqueCloseToken(cssText, 'style', end, cssText.length);
            const bodyEnd = closed ? closed.start : cssText.length;
            if (cssBodyHasStandaloneVisual(cssText.slice(end, bodyEnd)))
                return true;
            cursor = closed ? closed.end : cssText.length;
            continue;
        }
        cursor = end;
    }
    return sawStyle ? false : cssBodyHasStandaloneVisual(cssText);
}
/** 独立样式片段（含配套前导 <link>/<meta> 样式表）不应占一个空 iframe；优先向前/向后并入真实卡面，无目标卡面且无独立视觉效果的全局宿主 CSS 则移除。 */
export function mergeDetachedCardStyles(parts) {
    const isStyle = parts.map(part => part.kind === 'html' && !part.title && isStyleOnlyFragment(part.text));
    // 只有独立样式需要选择合并目标。没有样式时不必为每个候选卡面重新解析折叠树。
    if (!isStyle.includes(true))
        return [...parts];
    const isPlainFold = parts.map((part, idx) => part.kind === 'html' && !part.title && !isStyle[idx] && isPlainDetailsStructure(part.text));
    const hasProse = parts.some(part => part.kind === 'markdown' && part.text.trim().length > 0);
    const hasVisibleContent = hasProse || isPlainFold.some(Boolean);
    const prefixes = new Map();
    const suffixes = new Map();
    const moved = new Set();
    const pickTargets = (candidates, cssText) => {
        const stylesDetails = cssTargetsPlainDetails(cssText, true);
        const filtered = stylesDetails ? candidates : candidates.filter(idx => !isPlainFold[idx]);
        if (filtered.length === 0)
            return [];
        return cssText.length * filtered.length <= 256 * 1024 ? filtered : [filtered[0]];
    };
    for (let i = 0; i < parts.length; i++) {
        if (!isStyle[i])
            continue;
        const cssText = parts[i].text;
        const forward = [];
        for (let j = i + 1; j < parts.length; j++) {
            const candidate = parts[j];
            if (candidate.kind === 'html' && !candidate.title && !isStyle[j])
                forward.push(j);
        }
        if (forward.length > 0) {
            const targets = pickTargets(forward, cssText);
            if (targets.length > 0) {
                for (const target of targets) {
                    const group = prefixes.get(target) ?? [];
                    group.push(cssText);
                    prefixes.set(target, group);
                }
                moved.add(i);
                continue;
            }
        }
        // 仅跨过正文时向前回并尾部 <style>；紧贴前一个显式围栏或独立文档时保留原边界。
        const backward = [];
        let sawMarkdownBefore = false;
        for (let j = i - 1; j >= 0; j--) {
            const candidate = parts[j];
            if (candidate.kind === 'markdown') {
                if (candidate.text.trim())
                    sawMarkdownBefore = true;
                continue;
            }
            if (sawMarkdownBefore && !candidate.title && !isStyle[j])
                backward.push(j);
        }
        if (backward.length > 0) {
            const targets = pickTargets(backward, cssText);
            if (targets.length > 0) {
                for (const target of targets) {
                    const group = suffixes.get(target) ?? [];
                    group.push(cssText);
                    suffixes.set(target, group);
                }
                moved.add(i);
                continue;
            }
        }
        // 没有任何目标 HTML 卡面时，仅面向宿主聊天 DOM 的纯 <style>（无 html/body/:root 视觉盒）在独立沙箱里必为空白 iframe，直接收起。
        if (hasVisibleContent && !hasStandaloneVisualCss(cssText)) {
            moved.add(i);
        }
    }
    return parts.flatMap((part, index) => {
        if (moved.has(index))
            return [];
        const pre = prefixes.get(index);
        const suf = suffixes.get(index);
        if (!pre && !suf)
            return [part];
        const nextText = [
            ...(pre ?? []),
            part.text,
            ...(suf ?? []),
        ].join('\n');
        return [{ ...part, text: nextText }];
    });
}
/** 线性剔除所有完整闭合的 `<!-- ... -->` 注释，避免尾随大量未闭合 `<!-- ` 触发正则回溯。 */
function stripHtmlComments(text) {
    if (!text.includes('<!--'))
        return text;
    let open = text.indexOf('<!--');
    if (open < 0)
        return text;
    let close = text.indexOf('-->', open + 4);
    if (close < 0)
        return text;
    const out = [];
    let copied = 0;
    while (open >= 0 && close >= 0) {
        if (open > copied)
            out.push(text.slice(copied, open));
        copied = close + 3;
        open = text.indexOf('<!--', copied);
        if (open < 0)
            break;
        close = text.indexOf('-->', open + 4);
    }
    if (copied < text.length)
        out.push(text.slice(copied));
    return out.join('');
}
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const CODE_BOUNDARY_HTML_TAGS = new Set([
    ...HTML_CARD_CONTAINERS,
    'html', 'body', 'head', 'script', 'style', 'template', 'noscript',
    'iframe', 'textarea', 'title', 'xmp', 'plaintext', 'select', 'option', 'datalist', 'math', 'pre', 'code',
]);
const COMMONMARK_TAG_RE = /<(?:\/([A-Za-z][\w.:-]*)\s*>|([A-Za-z][\w.:-]*)(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*(\/?)>)/y;
function skipLeadingHtmlComments(text) {
    let cursor = 0;
    while (cursor < text.length) {
        while (cursor < text.length && isHtmlSpace(text[cursor]))
            cursor++;
        if (text.startsWith('<!--', cursor)) {
            const end = htmlCommentEnd(text, cursor, text.length);
            if (end < 0)
                break;
            cursor = end;
            continue;
        }
        break;
    }
    return cursor;
}
function isPlainTextHtmlFenceContent(content, closed = false) {
    const trimmed = content.trimStart();
    if (!trimmed.includes('<'))
        return false;
    if (closed)
        return isUntypedHtmlFenceContent(trimmed.trimEnd());
    const leadingComments = skipLeadingHtmlComments(trimmed);
    const htmlAt = streamingHtmlStart(trimmed, false);
    return htmlAt !== null && htmlAt <= leadingComments;
}
function isExecutableHtmlFence(text, fence) {
    if (!fence.standalone)
        return false;
    const info = fence.info.trim().split(/\s+/)[0].toLowerCase();
    const content = text.slice(fence.contentStart, fence.contentEnd);
    if (info === 'html' || info === 'htm' || info === 'xhtml' || info === 'xml') {
        return !fence.closed || content.trim().length > 0;
    }
    if (info === '' || info === 'text') {
        if (fence.closed && !content.trim())
            return false;
        return isPlainTextHtmlFenceContent(content, fence.closed);
    }
    return false;
}
const INDENT_ATX_HEADING_RE = /^#{1,6}(?:[ \t]|$)/;
const INDENT_THEMATIC_BREAK_RE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const INDENT_LIST_MARKER_RE = /^([-+*]|\d{1,9}[.)])([ \t]+)/;
const INDENT_HTML_BLOCK_CLOSE_RE = /<\/(?:details|div|section|article|aside|header|footer|main|nav|dialog|form|fieldset|table|figure|style|script|center|html|body)\s*>[ \t]*$/i;
/** 收集 CommonMark 4 列缩进代码行的正文区间（跳过围栏、HTML 注释、段落续行与列表续行，并在围栏/注释/HTML 容器/独占伪标签结束后允许下一行缩进代码），供 `markdownCodeRanges` 线性归并保护。 */
function findIndentedCodeCandidates(text, code = null) {
    const candidates = [];
    const lineBreak = /\r?\n/g;
    let lineStart = 0;
    let prevQuoteDepth = 0;
    let prevAllowsIndented = true;
    let activeListIndent = 0;
    let activeListQuoteDepth = -1;
    let skipUntil = 0;
    let inHtmlComment = false;
    let lineIndex = 0;
    const visitLine = (start, end) => {
        if (start < skipUntil) {
            lineIndex++;
            return;
        }
        const value = text.slice(start, end);
        // 计算引用层数与引用之后的制表位展开缩进列数（与 CommonMark 4 列规则一致）
        let idx = 0;
        let col = 0;
        let quoteDepth = 0;
        let pendingSpaces = 0;
        while (idx < value.length) {
            let probe = idx;
            let probeCol = col;
            let spaces = pendingSpaces;
            while (probe < value.length && spaces < 4) {
                const ch = value[probe];
                if (ch === ' ') {
                    spaces++;
                    probeCol++;
                    probe++;
                }
                else if (ch === '\t') {
                    const w = 4 - (probeCol % 4);
                    if (spaces + w >= 4)
                        break;
                    spaces += w;
                    probeCol += w;
                    probe++;
                }
                else
                    break;
            }
            if (spaces >= 4 || value[probe] !== '>')
                break;
            quoteDepth++;
            probe++;
            probeCol++;
            pendingSpaces = 0;
            if (probe < value.length) {
                if (value[probe] === ' ') {
                    probe++;
                    probeCol++;
                }
                else if (value[probe] === '\t') {
                    const w = 4 - (probeCol % 4);
                    probe++;
                    probeCol += w;
                    pendingSpaces = w - 1;
                }
            }
            idx = probe;
            col = probeCol;
        }
        let indentCols = pendingSpaces;
        let contentStart = idx;
        let contentCol = col;
        while (contentStart < value.length) {
            const ch = value[contentStart];
            if (ch === ' ') {
                indentCols++;
                contentCol++;
                contentStart++;
            }
            else if (ch === '\t') {
                const w = 4 - (contentCol % 4);
                indentCols += w;
                contentCol += w;
                contentStart++;
            }
            else
                break;
        }
        if (inHtmlComment) {
            if (value.includes('-->')) {
                inHtmlComment = false;
                prevAllowsIndented = true;
            }
            prevQuoteDepth = quoteDepth;
            lineIndex++;
            return;
        }
        const isBlank = contentStart === value.length;
        if (isBlank) {
            prevAllowsIndented = true;
            prevQuoteDepth = quoteDepth;
            lineIndex++;
            return;
        }
        if (lineIndex > 0 && quoteDepth !== prevQuoteDepth) {
            prevAllowsIndented = true;
            activeListIndent = 0;
            activeListQuoteDepth = -1;
        }
        else if (activeListIndent > 0 && (quoteDepth !== activeListQuoteDepth || indentCols < activeListIndent)) {
            activeListIndent = 0;
            activeListQuoteDepth = -1;
        }
        const codeThreshold = activeListIndent > 0 ? activeListIndent + 4 : 4;
        if (code && indentCols < codeThreshold) {
            let fencePos = contentStart;
            let curCol = contentCol;
            let curIndent = indentCols;
            let canOpenFence = true;
            while (fencePos < value.length) {
                const listMatch = INDENT_LIST_MARKER_RE.exec(value.slice(fencePos));
                if (!listMatch)
                    break;
                const markerStr = listMatch[1];
                const wsStr = listMatch[2];
                let wsCol = curCol + markerStr.length;
                let afterSpaces = 0;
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
                curIndent += markerStr.length + (afterSpaces <= 4 ? afterSpaces : 1);
                if (afterSpaces > 4) {
                    canOpenFence = false;
                    break;
                }
                fencePos += listMatch[0].length;
                curCol = wsCol;
            }
            if (canOpenFence) {
                const fence = code.fence(start + fencePos);
                if (fence) {
                    skipUntil = fence.end;
                    prevAllowsIndented = fence.closed;
                    prevQuoteDepth = quoteDepth;
                    lineIndex++;
                    return;
                }
            }
        }
        if (prevAllowsIndented && indentCols >= codeThreshold) {
            // 从内容起点（保留前导空白以便单行 `.trim()` 兼容，同时遮蔽 4 列缩进正文防止被净化改写）
            const layout = scanBlockquoteAndIndent(value);
            const maskStart = start + Math.min(contentStart, layout.contentStart);
            if (maskStart < end)
                candidates.push({ start: maskStart, end });
            prevAllowsIndented = true;
            prevQuoteDepth = quoteDepth;
            lineIndex++;
            return;
        }
        const rest = value.slice(contentStart);
        if (indentCols < 4) {
            if (rest.startsWith('<!--')) {
                if (value.indexOf('-->', contentStart + 4) >= 0) {
                    prevAllowsIndented = true;
                }
                else {
                    inHtmlComment = true;
                    prevAllowsIndented = false;
                }
                prevQuoteDepth = quoteDepth;
                lineIndex++;
                return;
            }
            if (INDENT_ATX_HEADING_RE.test(rest) || INDENT_THEMATIC_BREAK_RE.test(rest)
                || INDENT_HTML_BLOCK_CLOSE_RE.test(rest)
                || extractStandaloneCustomTagLine(value) !== null
                || parseStandaloneRawTextLine(value) !== null) {
                prevAllowsIndented = true;
                prevQuoteDepth = quoteDepth;
                lineIndex++;
                return;
            }
            const listMatch = INDENT_LIST_MARKER_RE.exec(rest);
            if (listMatch) {
                const markerStr = listMatch[1];
                const wsStr = listMatch[2];
                let wsCol = contentCol + markerStr.length;
                let afterSpaces = 0;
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
                activeListIndent = indentCols + markerStr.length + (afterSpaces <= 4 ? afterSpaces : 1);
                activeListQuoteDepth = quoteDepth;
                prevAllowsIndented = false;
                prevQuoteDepth = quoteDepth;
                lineIndex++;
                return;
            }
        }
        prevAllowsIndented = false;
        prevQuoteDepth = quoteDepth;
        lineIndex++;
    };
    for (let match = lineBreak.exec(text); match; match = lineBreak.exec(text)) {
        visitLine(lineStart, match.index);
        lineStart = lineBreak.lastIndex;
    }
    visitLine(lineStart, text.length);
    return candidates;
}
/**
 * 展示净化不得改写的 Markdown 代码区间：围栏（含开闭行）、行内代码与 CommonMark 4 列缩进代码块。
 * 代码示例里的 `<style>`/`<details>`/`think`/协议标签是作者给模型看的正文，不是机读块；
 * 仅当外层存在尚未闭合的标签/注释/脚本边界，且候选代码区间吞入该外层边界的闭合标签时才拒绝保护。
 */
function markdownCodeRanges(text, options) {
    const hasBacktickOrTilde = !options?.skipAllCode && (text.includes('`') || text.includes('~~~'));
    const hasPotentialIndented = !options?.skipAllCode && (text.includes('    ') || text.includes('\t'));
    if (!hasBacktickOrTilde && !hasPotentialIndented && !options?.collectOpenMeta)
        return [];
    const ranges = [];
    const hasAngles = text.includes('<');
    const lastGt = hasAngles ? text.lastIndexOf('>') : -1;
    const lastLt = hasAngles ? text.lastIndexOf('<') : -1;
    const scanTagEnd = hasAngles ? createHtmlTagEndScanner(text, text.length, false, 0, lastGt) : null;
    let nextAngleInText = hasAngles ? text.indexOf('<', 0) : -1;
    let commentFailUntil = -1;
    const outerOpen = new Map(options?.initialOuterOpen);
    const consumedCloseStarts = new Set();
    let outerCursor = 0;
    let blockedUntil = 0;
    let plainDetailsUntil = 0;
    let noScriptClose = false;
    let lastDetailsCloseChecked = false;
    let lastDetailsClosePos = -1;
    let outerLineStart = 0;
    let outerNextLine = text.indexOf('\n');
    let cachedOuterLineStart = -1;
    let cachedOuterLineIndented = false;
    let rejectedSpan = null;
    const code = hasBacktickOrTilde ? markdownCodeScanner(text) : null;
    const pushOpen = (name) => {
        outerOpen.set(name, (outerOpen.get(name) ?? 0) + 1);
        rejectedSpan = null;
    };
    const popOpen = (name) => {
        const count = outerOpen.get(name) ?? 0;
        if (count <= 0)
            return;
        if (count === 1)
            outerOpen.delete(name);
        else
            outerOpen.set(name, count - 1);
        rejectedSpan = null;
    };
    const hasOpenHtmlElement = () => {
        for (const name of outerOpen.keys()) {
            if (isKnownHtmlElementName(name))
                return true;
        }
        return false;
    };
    const hasOpenDisplayMeta = () => {
        for (const name of outerOpen.keys()) {
            if (DISPLAY_META_NAMES.has(name))
                return true;
        }
        return false;
    };
    const isIndentedAt = (pos) => {
        while (outerNextLine >= 0 && outerNextLine < pos) {
            outerLineStart = outerNextLine + 1;
            outerNextLine = text.indexOf('\n', outerLineStart);
        }
        if (cachedOuterLineStart !== outerLineStart) {
            const lineEnd = outerNextLine >= 0 ? outerNextLine : text.length;
            let prefixEnd = outerLineStart;
            while (prefixEnd < lineEnd && (text[prefixEnd] === ' ' || text[prefixEnd] === '\t' || text[prefixEnd] === '>'))
                prefixEnd++;
            cachedOuterLineIndented = scanBlockquoteAndIndent(text.slice(outerLineStart, prefixEnd)).indentedCode;
            cachedOuterLineStart = outerLineStart;
        }
        return cachedOuterLineIndented;
    };
    const tryEnterPlainDetails = (open, tagEnd) => {
        if (open < plainDetailsUntil)
            return true;
        if (hasOpenHtmlElement() || hasOpenDisplayMeta())
            return false;
        if (!PLAIN_DETAILS_OPEN_RE.test(text.slice(open, tagEnd)))
            return false;
        if (!lastDetailsCloseChecked) {
            lastDetailsCloseChecked = true;
            lastDetailsClosePos = text.toLowerCase().lastIndexOf('</details');
        }
        if (open > lastDetailsClosePos)
            return false;
        const scanner = code ?? markdownCodeScanner(text);
        const plainEnd = findPlainDetailsCloseEnd(text, open, scanner);
        if (plainEnd === null)
            return false;
        if (!isPlainDetailsStructure(text.slice(open, plainEnd)))
            return false;
        plainDetailsUntil = plainEnd;
        return true;
    };
    const advanceOuter = (target) => {
        if (!hasAngles)
            return true;
        if (target < blockedUntil)
            return false;
        while (outerCursor < target) {
            const open = text.indexOf('<', outerCursor);
            if (open < 0 || open >= target) {
                outerCursor = target;
                break;
            }
            if (text.startsWith('<!--', open)) {
                const contentStart = open + 4;
                const abruptStart = contentStart < text.length && (text[contentStart] === '>' || text.startsWith('->', contentStart));
                const end = abruptStart || contentStart <= commentFailUntil
                    ? -1
                    : htmlCommentEnd(text, open, text.length);
                if (end < 0) {
                    if (!abruptStart && contentStart > commentFailUntil) {
                        const nextClose = text.indexOf('-->', contentStart);
                        if (nextClose < 0) {
                            commentFailUntil = text.length;
                        }
                        else {
                            const bang = text.indexOf('--!>', contentStart);
                            if (bang >= 0 && bang < nextClose)
                                commentFailUntil = bang;
                        }
                    }
                    if (hasOpenDisplayMeta()) {
                        outerCursor = open + 1;
                        continue;
                    }
                    blockedUntil = text.length;
                    outerCursor = text.length;
                    return false;
                }
                blockedUntil = Math.max(blockedUntil, end);
                outerCursor = end;
                if (target < blockedUntil)
                    return false;
                continue;
            }
            if (open < lastGt) {
                COMMONMARK_TAG_RE.lastIndex = open;
                const cm = COMMONMARK_TAG_RE.exec(text);
                if (cm) {
                    const end = COMMONMARK_TAG_RE.lastIndex;
                    const token = text.slice(open, end);
                    const closingName = cm[1]?.toLowerCase();
                    if (closingName) {
                        if (!isTopLevelMultiWordPseudoTag(token))
                            popOpen(closingName);
                    }
                    else {
                        const openName = cm[2].toLowerCase();
                        const selfClosing = Boolean(cm[3]);
                        if (!selfClosing && !VOID_TAGS.has(openName)) {
                            if (DISPLAY_META_NAMES.has(openName)) {
                                pushOpen(openName);
                            }
                            else if (CODE_BOUNDARY_HTML_TAGS.has(openName)
                                && !hasOpenDisplayMeta()
                                && !isIndentedAt(open)
                                && !isMultiWordPseudoTagToken(token)
                                && !(!hasOpenHtmlElement() && isRawTextMultiWordPseudoTagToken(token))) {
                                if (openName === 'script') {
                                    if (!noScriptClose) {
                                        const closed = opaqueCloseToken(text, 'script', end, text.length);
                                        if (closed) {
                                            blockedUntil = Math.max(blockedUntil, closed.end);
                                            outerCursor = closed.end;
                                            if (target < blockedUntil)
                                                return false;
                                            continue;
                                        }
                                        noScriptClose = true;
                                    }
                                    pushOpen(openName);
                                }
                                else if (openName === 'details' && options?.skipInsideHtml && tryEnterPlainDetails(open, end)) {
                                    // 已验证的纯 Markdown `<details>` 走原生折叠，不阻塞内部代码保护。
                                }
                                else {
                                    pushOpen(openName);
                                }
                            }
                        }
                    }
                    blockedUntil = Math.max(blockedUntil, end);
                    outerCursor = end;
                    if (target < blockedUntil)
                        return false;
                    continue;
                }
            }
            const head = tagHead(text, open);
            if (head?.closing) {
                const end = scanTagEnd(head.end);
                if (end > 0) {
                    if (!isTopLevelMultiWordPseudoTag(text.slice(open, end)))
                        popOpen(head.name);
                    blockedUntil = Math.max(blockedUntil, end);
                    outerCursor = end;
                    if (target < blockedUntil)
                        return false;
                    continue;
                }
            }
            else if (head && DISPLAY_META_NAMES.has(head.name)) {
                const end = scanTagEnd(head.end);
                if (end < 0 || !isHtmlSelfClosingTag(text, head.end, end))
                    pushOpen(head.name);
                if (end > 0) {
                    blockedUntil = Math.max(blockedUntil, end);
                    outerCursor = end;
                    if (target < blockedUntil)
                        return false;
                }
                else {
                    outerCursor = head.end;
                }
                continue;
            }
            else if (head && CODE_BOUNDARY_HTML_TAGS.has(head.name) && !hasOpenDisplayMeta() && !isIndentedAt(open)) {
                const end = scanTagEnd(head.end);
                if (end > 0) {
                    const token = text.slice(open, end);
                    const selfClosing = isHtmlSelfClosingTag(text, head.end, end);
                    if (!selfClosing && !VOID_TAGS.has(head.name) && !isMultiWordPseudoTagToken(token) && !(!hasOpenHtmlElement() && isRawTextMultiWordPseudoTagToken(token))) {
                        if (head.name === 'script') {
                            if (!noScriptClose) {
                                const closed = opaqueCloseToken(text, 'script', end, text.length);
                                if (closed) {
                                    blockedUntil = Math.max(blockedUntil, closed.end);
                                    outerCursor = closed.end;
                                    if (target < blockedUntil)
                                        return false;
                                    continue;
                                }
                                noScriptClose = true;
                            }
                            pushOpen(head.name);
                        }
                        else if (head.name === 'details' && options?.skipInsideHtml && tryEnterPlainDetails(open, end)) {
                            // 已验证的纯 Markdown `<details>` 豁免 `hasOpenHtmlElement()`。
                        }
                        else {
                            pushOpen(head.name);
                        }
                    }
                    blockedUntil = Math.max(blockedUntil, end);
                    outerCursor = end;
                    if (target < blockedUntil)
                        return false;
                    continue;
                }
            }
            outerCursor = open + 1;
        }
        return target >= blockedUntil;
    };
    const closesOuterBoundary = (start, end) => {
        if (!hasAngles || outerOpen.size === 0 || start > lastLt || start > lastGt)
            return false;
        if (rejectedSpan && rejectedSpan.end === end && start <= rejectedSpan.failAt) {
            const nextLt = text.indexOf('<', rejectedSpan.from);
            if (nextLt < 0 || nextLt >= start)
                return true;
        }
        if (nextAngleInText >= 0 && nextAngleInText < start)
            nextAngleInText = text.indexOf('<', start);
        const firstLt = nextAngleInText >= start ? nextAngleInText : text.indexOf('<', start);
        if (firstLt < 0 || firstLt >= end)
            return false;
        let spanLastGt = -1;
        for (let k = end - 1; k >= firstLt; k--) {
            if (text[k] === '>') {
                spanLastGt = k;
                break;
            }
        }
        if (spanLastGt < 0)
            return false;
        const scanSpanTagEnd = createHtmlTagEndScanner(text, end, false, firstLt, spanLastGt);
        let innerOpen = null;
        let cursor = firstLt;
        while (cursor < end) {
            const open = text.indexOf('<', cursor);
            if (open < 0 || open >= end)
                break;
            const head = tagHead(text, open, end);
            if (!head) {
                cursor = open + 1;
                continue;
            }
            const tokenEnd = scanSpanTagEnd(head.end);
            if (!outerOpen.has(head.name)) {
                cursor = tokenEnd > 0 ? tokenEnd : open + 1;
                continue;
            }
            if (tokenEnd < 0) {
                cursor = open + 1;
                continue;
            }
            if (VOID_TAGS.has(head.name) || isHtmlSelfClosingTag(text, head.end, tokenEnd)) {
                cursor = tokenEnd;
                continue;
            }
            if (!head.closing) {
                innerOpen ??= new Map();
                innerOpen.set(head.name, (innerOpen.get(head.name) ?? 0) + 1);
            }
            else {
                const local = innerOpen?.get(head.name) ?? 0;
                if (local > 0)
                    innerOpen.set(head.name, local - 1);
                else {
                    rejectedSpan = { from: start, end, failAt: open };
                    return true;
                }
            }
            cursor = tokenEnd;
        }
        return false;
    };
    const recordRejectedFenceClose = (fence, failAt) => {
        if (!fence.closed || !code)
            return;
        const closeLineStart = fence.contentEnd;
        const closeLine = text.slice(closeLineStart, fence.end);
        const offset = closeLine.search(/[`~]/);
        if (offset < 0)
            return;
        const closeAt = closeLineStart + offset;
        const afterFence = code.fence(closeAt);
        if (!afterFence || !afterFence.closed) {
            consumedCloseStarts.add(closeAt);
            return;
        }
        if (failAt !== null) {
            const closeTagEnd = htmlTagEnd(text, failAt, closeAt);
            if (closeTagEnd > 0 && !text.slice(closeTagEnd, closeAt).trim()) {
                consumedCloseStarts.add(closeAt);
            }
        }
    };
    const indentedCandidates = hasPotentialIndented ? findIndentedCodeCandidates(text, code) : [];
    let indIdx = 0;
    let protectedUntil = 0;
    const flushIndentedBefore = (limitPos) => {
        while (indIdx < indentedCandidates.length && indentedCandidates[indIdx].start < limitPos) {
            const cand = indentedCandidates[indIdx++];
            if (cand.start < protectedUntil)
                continue;
            if (advanceOuter(cand.start) && !(options?.skipInsideHtml && hasOpenHtmlElement()) && !closesOuterBoundary(cand.start, cand.end)) {
                ranges.push(cand);
                outerCursor = Math.max(outerCursor, cand.end);
                protectedUntil = Math.max(protectedUntil, cand.end);
                rejectedSpan = null;
            }
        }
    };
    let tokenLineStart = 0;
    let tokenNextLine = text.indexOf('\n');
    const lineStartForToken = (pos) => {
        while (tokenNextLine >= 0 && tokenNextLine < pos) {
            tokenLineStart = tokenNextLine + 1;
            tokenNextLine = text.indexOf('\n', tokenLineStart);
        }
        return tokenLineStart;
    };
    const getRejectedFailAt = () => (rejectedSpan ? rejectedSpan.failAt : null);
    if (hasBacktickOrTilde && code) {
        const tokens = /`+|~{3,}/g;
        for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
            const at = token.index;
            flushIndentedBefore(at);
            if (at < protectedUntil) {
                tokens.lastIndex = Math.max(tokens.lastIndex, protectedUntil);
                continue;
            }
            if (consumedCloseStarts.has(at))
                continue;
            const fence = code.fence(at);
            if (fence) {
                const rangeStart = fence.standalone ? lineStartForToken(at) : at;
                const canOpen = advanceOuter(rangeStart);
                if (options?.skipHtmlFences && !(at < plainDetailsUntil) && isExecutableHtmlFence(text, fence)) {
                    if (fence.closed && outerOpen.size === 0)
                        outerCursor = Math.max(outerCursor, fence.end);
                    while (indIdx < indentedCandidates.length && indentedCandidates[indIdx].start < fence.end)
                        indIdx++;
                    tokens.lastIndex = Math.max(fence.end, at + 1);
                    continue;
                }
                // 围栏区间不含闭合行后的换行：换行属于正文排版，仍交给 tidy 收尾；独立围栏连同 1-3 格前导缩进一起保留。
                let end = fence.end;
                while (end > at && (text[end - 1] === '\n' || text[end - 1] === '\r'))
                    end--;
                const blockedByHtml = Boolean(options?.skipInsideHtml && hasOpenHtmlElement());
                const crossesOuter = canOpen && !blockedByHtml && closesOuterBoundary(rangeStart, end);
                if (canOpen && !blockedByHtml && !crossesOuter) {
                    ranges.push({ start: rangeStart, end });
                    outerCursor = Math.max(outerCursor, fence.end);
                    protectedUntil = Math.max(protectedUntil, fence.end);
                    rejectedSpan = null;
                    tokens.lastIndex = Math.max(fence.end, at + 1);
                }
                else if (canOpen && (blockedByHtml || crossesOuter)) {
                    const failAt = crossesOuter ? getRejectedFailAt() : null;
                    recordRejectedFenceClose(fence, failAt);
                }
                continue;
            }
            const span = code.inlineSpan(at);
            if (span !== null) {
                const end = span.end;
                const canOpen = advanceOuter(at);
                const blockedByHtml = Boolean(options?.skipInsideHtml && hasOpenHtmlElement());
                const crossesOuter = canOpen && !blockedByHtml && closesOuterBoundary(at, end);
                if (canOpen && !blockedByHtml && !crossesOuter) {
                    ranges.push({ start: at, end });
                    outerCursor = Math.max(outerCursor, end);
                    protectedUntil = Math.max(protectedUntil, end);
                    rejectedSpan = null;
                    tokens.lastIndex = end;
                }
                else if (crossesOuter) {
                    const failAt = getRejectedFailAt();
                    if (failAt !== null) {
                        const closeRunStart = end - span.width;
                        const closeTagEnd = htmlTagEnd(text, failAt, closeRunStart);
                        if (closeTagEnd > 0 && !text.slice(closeTagEnd, closeRunStart).trim()) {
                            consumedCloseStarts.add(closeRunStart);
                        }
                    }
                }
            }
        }
    }
    flushIndentedBefore(text.length);
    if (options?.collectOpenMeta) {
        advanceOuter(text.length);
        for (const [name, count] of outerOpen) {
            if (DISPLAY_META_NAMES.has(name) && count > 0)
                options.collectOpenMeta.set(name, count);
        }
    }
    return ranges;
}
/**
 * 把代码区间换成 PUA 单字符占位哨兵后跑整段净化管线，再原样还原：
 * 跨段状态（「从开标签切到文末」的截断、整篇 tidy）仍按整篇判定，
 * 但代码示例的字节不会被任何删除/截断规则改写，且任何被剥离标签拼接均无法伪造占位符。
 */
function protectMarkdownCode(text, options) {
    const ranges = markdownCodeRanges(text, options);
    if (ranges.length === 0)
        return { masked: text, restore: value => value };
    const sentinel = pickUnusedSentinel(text, 'tavernCode');
    const parts = [];
    let masked = '';
    let cursor = 0;
    for (const [index, range] of ranges.entries()) {
        masked += text.slice(cursor, range.start) + `${sentinel}${index}${sentinel}`;
        parts.push(text.slice(range.start, range.end));
        cursor = range.end;
    }
    masked += text.slice(cursor);
    const escaped = sentinel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`${escaped}(\\d+)${escaped}`, 'g');
    return { masked, restore: value => value.replace(pattern, (_raw, index) => parts[Number(index)] ?? '') };
}
/** 展示层机读清理：先移除外层 ST 注释宏并预拆同行成对围栏伪标签，再保护 Markdown 代码示例（含纯 `<details>` 原生折叠内代码）并清理机读块。 */
export function stripDisplayOpaqueMeta(text, removeComments = false) {
    if (!text)
        return text;
    const normalized = separateSameLineFencePseudoTags(stripOuterStCommentMacros(text));
    const protectedCode = protectMarkdownCode(normalized, { skipHtmlFences: true, skipInsideHtml: true });
    return protectedCode.restore(stripOpaqueDisplayMeta(protectedCode.masked, removeComments));
}
/** 跨有序片段展示层机读清理：保护 Markdown 片段与原生纯 `<details>` 的代码示例，真 HTML 片段内反引号按原样 HTML 处理。 */
export function stripDisplayOpaqueMetaParts(parts, removeComments = false, separator = '') {
    if (parts.length === 0)
        return [];
    // 没有 ST 注释宏、围栏、行内或缩进代码的起点时，省去折叠识别和代码遮罩。
    // 仍按完整片段流清理机读块，不能逐段处理跨卡面的开闭标签。
    if (!parts.some(part => /\{\{|`|~~~|    |\t/.test(part.text))) {
        return stripOpaqueDisplayMetaParts(parts, removeComments, separator);
    }
    const prepared = [];
    let openMeta = new Map();
    const partRanges = [];
    let totalRanges = 0;
    for (const part of parts) {
        const isOpaqueHtml = part.kind === 'html' && (part.title !== undefined || !isPlainDetailsStructure(part.text));
        const text = isOpaqueHtml ? part.text : separateSameLineFencePseudoTags(stripOuterStCommentMacros(part.text));
        prepared.push(text === part.text ? part : { ...part, text });
        // 归一化可能改变折叠判定，只有正文不变时才可复用原结论。
        const skipAllCode = isOpaqueHtml || (text !== part.text && part.kind === 'html' && !isPlainDetailsStructure(text));
        const nextMeta = new Map();
        const ranges = markdownCodeRanges(text, {
            skipHtmlFences: true,
            skipInsideHtml: true,
            initialOuterOpen: openMeta,
            collectOpenMeta: nextMeta,
            skipAllCode,
        });
        openMeta = nextMeta;
        partRanges.push(ranges);
        totalRanges += ranges.length;
    }
    if (totalRanges === 0)
        return stripOpaqueDisplayMetaParts(prepared, removeComments, separator);
    const sentinel = pickUnusedSentinel(prepared.map(part => part.text).join(''), 'tavernCode');
    const saved = [];
    const maskedParts = prepared.map((part, partIndex) => {
        const ranges = partRanges[partIndex];
        if (ranges.length === 0)
            return part;
        let masked = '';
        let cursor = 0;
        for (const range of ranges) {
            const index = saved.length;
            saved.push(part.text.slice(range.start, range.end));
            masked += part.text.slice(cursor, range.start) + `${sentinel}${index}${sentinel}`;
            cursor = range.end;
        }
        masked += part.text.slice(cursor);
        return { ...part, text: masked };
    });
    const visible = stripOpaqueDisplayMetaParts(maskedParts, removeComments, separator);
    const escaped = sentinel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`${escaped}(\\d+)${escaped}`, 'g');
    return visible.map(part => ({
        ...part,
        text: part.text.replace(pattern, (_raw, index) => saved[Number(index)] ?? ''),
    }));
}
/** 去掉展示不该看见的机读块与小部件；角色正文与 Markdown 代码示例保留。 */
export function stripDisplayMeta(text, extraCustomTagNames, options) {
    return finishMarkdownMeta(prepareMarkdownForMeta(text, Boolean(options?.keepHtmlWidgets)), extraCustomTagNames, options);
}
const STREAMING_HTML_TAG_NAMES = [...HTML_CARD_CONTAINERS, 'html', 'body', 'style', 'script', 'template'];
const STREAMING_HTML_TAG_SET = new Set(STREAMING_HTML_TAG_NAMES);
/** 仅含前导资源/样式/脚本/惰性壳且无实际可见组件时，后续紧跟的未闭合容器仍属同一卡面。 */
function isPreludeOnlyHtml(fragment) {
    let cursor = 0;
    while (cursor < fragment.length) {
        while (cursor < fragment.length && isHtmlSpace(fragment[cursor]))
            cursor++;
        if (cursor >= fragment.length)
            break;
        if (fragment.startsWith('<!--', cursor)) {
            const closed = htmlCommentEnd(fragment, cursor, fragment.length);
            if (closed < 0)
                return false;
            cursor = closed;
            continue;
        }
        if (/^<!doctype(?:\s+html\b|\s*>)/i.test(fragment.slice(cursor, cursor + 20))) {
            const closed = doctypeEnd(fragment, cursor + 2, fragment.length);
            if (closed < 0)
                return false;
            cursor = closed;
            continue;
        }
        const head = tagHead(fragment, cursor);
        if (!head || head.closing)
            return false;
        const end = htmlTagEnd(fragment, cursor);
        if (end < 0)
            return false;
        if (head.name === 'link' || head.name === 'meta') {
            cursor = end;
            continue;
        }
        if (head.name === 'style' || head.name === 'script' || head.name === 'template' || head.name === 'noscript') {
            if (isHtmlSelfClosingTag(fragment, head.end, end)) {
                cursor = end;
                continue;
            }
            const opaqueEnd = findHtmlOpaqueEnd(fragment, end, head.name);
            if (opaqueEnd === null)
                return false;
            cursor = opaqueEnd;
            continue;
        }
        return false;
    }
    return true;
}
/** 判断 `<link>` / `<meta>` 前导标签后是否紧跟真实卡面起点，避免流式或半截卡面把前导样式链接漏成原文。 */
function preludeLeadsToStreamingHtml(text, start, scanTagEnd, lastCommentClose, lastGt) {
    let cursor = start;
    for (let steps = 0; steps < 32 && cursor < text.length; steps++) {
        while (cursor < text.length && isHtmlSpace(text[cursor]))
            cursor++;
        if (cursor >= text.length)
            return false;
        if (text.startsWith('<!--', cursor)) {
            if (cursor + 4 > lastCommentClose)
                return false;
            const end = htmlCommentEnd(text, cursor, text.length);
            if (end < 0)
                return false;
            cursor = end;
            continue;
        }
        if (text[cursor] !== '<')
            return false;
        if (text.length - cursor <= 32 && cursor + 1 > lastGt) {
            const tail = text.slice(cursor).toLowerCase();
            if (/^<[a-z]{2,}$/.test(tail) && STREAMING_HTML_TAG_NAMES.some(tag => tag.startsWith(tail.slice(1))))
                return true;
            if (/^<![a-z]+(?:\s+[a-z]*)?$/.test(tail) && '<!doctype html'.startsWith(tail.replace(/\s+/g, ' ')))
                return true;
            return false;
        }
        if (/^<!doctype(?:\s+html\b|$)/i.test(text.slice(cursor, cursor + 20)))
            return true;
        const head = tagHead(text, cursor);
        if (!head || head.closing)
            return false;
        if (head.name !== 'link'
            && head.name !== 'meta'
            && head.name !== 'template'
            && head.name !== 'noscript'
            && head.name !== 'center'
            && !STREAMING_HTML_TAG_SET.has(head.name)) {
            return false;
        }
        const end = scanTagEnd(head.end);
        if (head.name === 'link' || head.name === 'meta') {
            if (end < 0 || isTopLevelMultiWordPseudoTag(text.slice(cursor, end)))
                return false;
            cursor = end;
            continue;
        }
        if (head.name === 'template' || head.name === 'noscript') {
            if (end < 0) {
                const tail = text.slice(cursor);
                if (!tail.includes('\n') && !tail.includes('\r') && !tail.includes('=') && isTopLevelMultiWordPseudoTag(`${tail.trimEnd()}>`)) {
                    return false;
                }
                return true;
            }
            if (isTopLevelMultiWordPseudoTag(text.slice(cursor, end)))
                return false;
            if (isHtmlSelfClosingTag(text, head.end, end)) {
                cursor = end;
                continue;
            }
            const opaqueEnd = findHtmlOpaqueEnd(text, end, head.name);
            if (opaqueEnd === null)
                return true;
            cursor = opaqueEnd;
            continue;
        }
        if (head.name === 'center') {
            if (end > 0) {
                if (isHtmlSelfClosingTag(text, head.end, end) || isTopLevelMultiWordPseudoTag(text.slice(cursor, end)))
                    return false;
                return text.slice(head.end, end - 1).trim().length > 0;
            }
            const tail = text.slice(cursor);
            if (!tail.includes('\n') && !tail.includes('\r') && !tail.includes('=') && isTopLevelMultiWordPseudoTag(`${tail.trimEnd()}>`)) {
                return false;
            }
            return text.slice(head.end).trim().length > 0;
        }
        if (end > 0 && (isHtmlSelfClosingTag(text, head.end, end) || isTopLevelMultiWordPseudoTag(text.slice(cursor, end))))
            return false;
        if (end < 0) {
            const tail = text.slice(cursor);
            if (!tail.includes('\n') && !tail.includes('\r') && !tail.includes('=') && isTopLevelMultiWordPseudoTag(`${tail.trimEnd()}>`)) {
                return false;
            }
        }
        return true;
    }
    return false;
}
/**
 * 只识别正在生成的卡面起点，不执行模板或第三方正则。未闭合 HTML 不能送入 iframe，
 * 从首个卡面起暂缓展示尾部；完整回复仍由服务端按原文执行常规只读展示投影。
 * 与正式抽取共用容器集合和 Markdown 代码边界，普通代码示例不当成半张卡片。
 */
function streamingHtmlStart(text, scanMarkdown = true) {
    if (!text.includes('<') && (!scanMarkdown || (!text.includes('```') && !text.includes('~~~'))))
        return null;
    const code = scanMarkdown === true ? markdownCodeScanner(text) : scanMarkdown || null;
    const lastGt = text.lastIndexOf('>');
    const lastCommentClose = text.lastIndexOf('-->');
    const scanTagEnd = createHtmlTagEndScanner(text, text.length, true, 0, lastGt);
    const tokens = /<|`+|~{3,}/g;
    const unclosedOpaque = new Set();
    let lineStart = 0, nextLine = text.indexOf('\n');
    let cachedLineStart = -1;
    let cachedLineIndented = false;
    let cachedPrefixEnd = 0;
    const inspectLine = (pos) => {
        while (nextLine >= 0 && nextLine < pos) {
            lineStart = nextLine + 1;
            nextLine = text.indexOf('\n', lineStart);
        }
        if (cachedLineStart !== lineStart) {
            const lineEnd = nextLine >= 0 ? nextLine : text.length;
            let prefixEnd = lineStart;
            while (prefixEnd < lineEnd && (text[prefixEnd] === ' ' || text[prefixEnd] === '\t' || text[prefixEnd] === '>'))
                prefixEnd++;
            cachedLineIndented = scanBlockquoteAndIndent(text.slice(lineStart, prefixEnd)).indentedCode;
            cachedPrefixEnd = prefixEnd;
            cachedLineStart = lineStart;
        }
    };
    const isPartialMultiWordAtEof = (pos) => {
        const tail = text.slice(pos);
        if (tail.includes('\n') || tail.includes('\r') || tail.includes('='))
            return false;
        return isTopLevelMultiWordPseudoTag(`${tail.trimEnd()}>`);
    };
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        const at = token.index;
        if (token[0] !== '<') {
            const fence = code?.fence(at);
            if (fence) {
                if (isExecutableHtmlFence(text, fence))
                    return at;
                tokens.lastIndex = fence.end;
            }
            else {
                const end = code?.inlineEnd(at);
                if (end != null)
                    tokens.lastIndex = end;
            }
            continue;
        }
        if (text.startsWith('<!--', at)) {
            if (at + 4 > lastCommentClose)
                return null;
            const end = htmlCommentEnd(text, at, text.length);
            if (end < 0)
                return null;
            tokens.lastIndex = end;
            continue;
        }
        inspectLine(at);
        const indented = cachedLineIndented;
        // 行首（含引用块内）的卡面标签也可能在标签名内部截断；要求至少 2 字母避免 `<A` 单字闪烁。
        if (!indented && at === cachedPrefixEnd && text.length - at <= 32 && at + 1 > lastGt) {
            const tail = text.slice(at).toLowerCase();
            if (/^<[a-z]{2,}$/.test(tail) && STREAMING_HTML_TAG_NAMES.some(tag => tag.startsWith(tail.slice(1))))
                return at;
            if (/^<![a-z]+(?:\s+[a-z]*)?$/.test(tail) && '<!doctype html'.startsWith(tail.replace(/\s+/g, ' ')))
                return at;
        }
        if (!indented && /^<!doctype(?:\s+html\b|$)/i.test(text.slice(at, at + 20)))
            return at;
        const head = tagHead(text, at);
        if (!head)
            continue;
        const end = scanTagEnd(head.end);
        if (!indented && !head.closing && (head.name === 'link' || head.name === 'meta') && end > 0
            && !isTopLevelMultiWordPseudoTag(text.slice(at, end))
            && preludeLeadsToStreamingHtml(text, end, scanTagEnd, lastCommentClose, lastGt)) {
            return at;
        }
        if (!indented && !head.closing && head.name === 'template') {
            if (end < 0) {
                if (isPartialMultiWordAtEof(at))
                    continue;
                return at;
            }
            if (isHtmlSelfClosingTag(text, head.end, end) || isTopLevelMultiWordPseudoTag(text.slice(at, end))) {
                tokens.lastIndex = end;
                continue;
            }
            const opaqueEnd = unclosedOpaque.has('template') ? null : findHtmlOpaqueEnd(text, end, 'template');
            if (opaqueEnd === null) {
                unclosedOpaque.add('template');
                return at;
            }
            if (preludeLeadsToStreamingHtml(text, opaqueEnd, scanTagEnd, lastCommentClose, lastGt))
                return at;
            tokens.lastIndex = opaqueEnd;
            continue;
        }
        if (!indented && !head.closing && head.name === 'center') {
            if (end > 0) {
                if (isHtmlSelfClosingTag(text, head.end, end) || isTopLevelMultiWordPseudoTag(text.slice(at, end))) {
                    tokens.lastIndex = end;
                    continue;
                }
                if (text.slice(head.end, end - 1).trim().length > 0)
                    return at;
            }
            else if (!isPartialMultiWordAtEof(at) && text.slice(head.end).trim().length > 0) {
                return at;
            }
        }
        if (!indented && !head.closing && STREAMING_HTML_TAG_SET.has(head.name)) {
            // 自闭合容器标签（如 <div/>、<svg .../>）与顶层多词伪标签（如 <Main Quest>、<Style Guide>、<Script Log>）不是待闭合卡面。
            if (end > 0 && (isHtmlSelfClosingTag(text, head.end, end) || isTopLevelMultiWordPseudoTag(text.slice(at, end)))) {
                tokens.lastIndex = end;
                continue;
            }
            if (end < 0 && isPartialMultiWordAtEof(at))
                continue;
            return at;
        }
        if (end < 0)
            continue;
        tokens.lastIndex = end;
        if (!head.closing && ['textarea', 'title', 'pre', 'code', 'noscript'].includes(head.name)
            && !isHtmlSelfClosingTag(text, head.end, end)
            && !isTopLevelMultiWordPseudoTag(text.slice(at, end))) {
            if (unclosedOpaque.has(head.name)) {
                if (!LENIENT_OPAQUE.has(head.name))
                    break;
                continue;
            }
            const opaqueEnd = findHtmlOpaqueEnd(text, end, head.name);
            if (opaqueEnd !== null)
                tokens.lastIndex = opaqueEnd;
            else {
                unclosedOpaque.add(head.name);
                if (!LENIENT_OPAQUE.has(head.name))
                    break;
            }
        }
    }
    return null;
}
/** 流式正文只显示卡面前的台词；关闭交互卡时维持显式源码展示，不删已完成的小部件/折叠块。 */
export function presentStreamingOutput(text, allowHtml) {
    if (!allowHtml) {
        return { text: stripDisplayMeta(stripDisplayOpaqueMeta(text), undefined, { keepHtmlWidgets: true }), pendingHtml: false };
    }
    const visible = stripDisplayOpaqueMeta(text);
    const start = streamingHtmlStart(visible);
    const prefix = start === null
        ? visible
        : stripLeadingHtmlQuote(visible.slice(0, start));
    return { text: stripDisplayMeta(prefix), pendingHtml: start !== null };
}
const STREAMING_COMPANION_HEAD_RE = /^<(?:style|script|template|link|meta)(?=[\t\n\f\r />]|$)/i;
const STREAMING_COMPANION_NAMES = ['style', 'script', 'template', 'link', 'meta'];
/** 判断已完成卡面后的尾部是否已有确定的非配套正文（非空白/纯引用前缀/注释且不以 `<style`/`<script`/`<template`/`<link`/`<meta` 或其截断前缀开头）。 */
function hasSettledTrailingProse(afterBlock) {
    let cursor = 0;
    let lineStart = true;
    let lineSpaces = 0;
    while (cursor < afterBlock.length) {
        while (cursor < afterBlock.length && isHtmlSpace(afterBlock[cursor])) {
            const ch = afterBlock[cursor];
            if (ch === '\n' || ch === '\r') {
                lineStart = true;
                lineSpaces = 0;
            }
            else if (lineStart) {
                lineSpaces += ch === '\t' ? 4 : 1;
            }
            cursor++;
        }
        if (cursor >= afterBlock.length)
            return false;
        if (lineStart && lineSpaces <= 3 && afterBlock[cursor] === '>') {
            cursor++;
            lineSpaces = 0;
            if (cursor < afterBlock.length && (afterBlock[cursor] === ' ' || afterBlock[cursor] === '\t'))
                cursor++;
            continue;
        }
        if (afterBlock.startsWith('<!--', cursor)) {
            const end = htmlCommentEnd(afterBlock, cursor, afterBlock.length);
            if (end < 0)
                return false;
            lineStart = false;
            cursor = end;
            continue;
        }
        break;
    }
    if (cursor >= afterBlock.length)
        return false;
    if (afterBlock[cursor] === '<') {
        const tail = afterBlock.slice(cursor);
        if (STREAMING_COMPANION_HEAD_RE.test(tail)) {
            // 顶层多词伪标签（如 `<Style Guide>`、`<Script Log>`、`<Template Info>`）属于普通章节壳而非配套脚本/样式。
            const head = tagHead(afterBlock, cursor);
            if (head) {
                const end = htmlTagEnd(afterBlock, cursor);
                if (end > 0 && isTopLevelMultiWordPseudoTag(afterBlock.slice(cursor, end)))
                    return true;
            }
            return false;
        }
        if (tail.length <= 16 && !tail.includes('>')) {
            const lower = tail.toLowerCase();
            if (lower === '<' || lower === '<!' || lower === '<!-' || lower === '<!--')
                return false;
            if (/^<[a-z]+$/.test(lower) && STREAMING_COMPANION_NAMES.some(name => name.startsWith(lower.slice(1)))) {
                return false;
            }
        }
    }
    return true;
}
/**
 * 流式分段展示（Ruling C）：在不挂载 iframe、不执行 JS/EJS 的前提下，
 * 当首部已完成纯 `<details>` 或交互卡之后已到达非配套正文时，放行已完成纯折叠块（`plain-details`）
 * 与实时正文（`markdown`），并在已完成非纯卡片原位保留 `pending-card` 占位；尾部未完成卡面设置 `pendingHtml: true`。
 */
export function presentStreamingParts(text, allowHtml) {
    if (!allowHtml) {
        const shown = stripDisplayMeta(stripDisplayOpaqueMeta(text), undefined, { keepHtmlWidgets: true });
        return {
            parts: shown ? [{ kind: 'markdown', text: shown }] : [],
            text: shown,
            pendingHtml: false,
        };
    }
    const visible = stripDisplayOpaqueMeta(text);
    const rawParts = [];
    let offset = 0;
    let pendingHtml = false;
    for (let count = 0; count < 128; count++) {
        const remaining = visible.slice(offset);
        if (!remaining.includes('<') && !remaining.includes('```') && !remaining.includes('~~~')) {
            if (remaining.trim())
                rawParts.push({ kind: 'markdown', text: remaining });
            offset = visible.length;
            break;
        }
        const code = markdownCodeScanner(remaining);
        const start = streamingHtmlStart(remaining, code);
        if (start === null) {
            if (remaining.trim())
                rawParts.push({ kind: 'markdown', text: remaining });
            offset = visible.length;
            break;
        }
        const complete = locateRenderedBlock(remaining, code);
        const completeStart = complete?.fence?.start ?? complete?.start;
        if (complete && completeStart !== undefined && completeStart <= start) {
            const blockEnd = complete.fence?.end ?? complete.start + complete.html.length;
            const afterBlock = remaining.slice(blockEnd);
            if (!isPreludeOnlyHtml(complete.html) && hasSettledTrailingProse(afterBlock)) {
                const rawBefore = remaining.slice(0, completeStart);
                const before = complete.fence ? rawBefore : stripLeadingHtmlQuote(rawBefore);
                if (before.trim())
                    rawParts.push({ kind: 'markdown', text: before });
                if (!complete.fence && !complete.html.includes('<%') && (complete.isPlainDetails || isPlainDetailsStructure(complete.html))) {
                    const cleanHtml = stripDisplayOpaqueMeta(complete.html, false);
                    if (cleanHtml.trim())
                        rawParts.push({ kind: 'plain-details', html: cleanHtml });
                }
                else {
                    rawParts.push({ kind: 'pending-card' });
                }
                offset += blockEnd;
                continue;
            }
            const rawBefore = remaining.slice(0, completeStart);
            const before = complete.fence ? rawBefore : stripLeadingHtmlQuote(rawBefore);
            if (before.trim())
                rawParts.push({ kind: 'markdown', text: before });
            pendingHtml = true;
            offset = visible.length;
            break;
        }
        const rawBefore = remaining.slice(0, start);
        const before = remaining[start] === '<' ? stripLeadingHtmlQuote(rawBefore) : rawBefore;
        if (before.trim())
            rawParts.push({ kind: 'markdown', text: before });
        pendingHtml = true;
        offset = visible.length;
        break;
    }
    if (offset < visible.length) {
        const rest = visible.slice(offset);
        if (streamingHtmlStart(rest) !== null)
            pendingHtml = true;
        else if (rest.trim())
            rawParts.push({ kind: 'markdown', text: rest });
    }
    const markdownTexts = rawParts
        .filter((part) => part.kind === 'markdown')
        .map(part => part.text);
    const { cleaned: sanitizedMarkdowns } = sanitizeMarkdownParts(markdownTexts);
    let mdIndex = 0;
    const parts = [];
    const cleanedMarkdowns = [];
    for (const part of rawParts) {
        if (part.kind !== 'markdown') {
            parts.push(part);
            continue;
        }
        const cleaned = sanitizedMarkdowns[mdIndex++] ?? '';
        if (cleaned) {
            parts.push({ kind: 'markdown', text: cleaned });
            cleanedMarkdowns.push(cleaned);
        }
    }
    if (pendingHtml) {
        // 尾部即将展示统一 `pendingHtml` 骨架时，合并紧挨其前、无正文/折叠块隔开的冗余 `pending-card`。
        while (parts.length > 0 && parts[parts.length - 1].kind === 'pending-card') {
            parts.pop();
        }
    }
    return {
        parts,
        text: joinCleanedMarkdownParts(cleanedMarkdowns),
        pendingHtml,
    };
}
/** 找到未闭合卡面的起点；已完成的卡面、普通台词与代码示例不因后面的半张卡而被收起。 */
export function findIncompleteHtmlStart(text) {
    let offset = 0, previous;
    for (let count = 0; count < 128; count++) {
        const remaining = text.slice(offset);
        if (!remaining.includes('<') && !remaining.includes('```') && !remaining.includes('~~~'))
            return null;
        const code = markdownCodeScanner(remaining);
        const start = streamingHtmlStart(remaining, code);
        if (start === null)
            return null;
        const complete = locateRenderedBlock(remaining, code), completeStart = complete?.fence?.start ?? complete?.start;
        if (complete && completeStart !== undefined && completeStart <= start) {
            const end = offset + (complete.fence?.end ?? complete.start + complete.html.length);
            previous = complete.fence ? undefined : { start: offset + completeStart, end };
            offset = end;
            continue;
        }
        const at = offset + start;
        // 紧贴完整组件的半段脚本/样式，或紧贴前导样式/脚本的未闭合容器，仍属于同一沙箱。
        if (previous && !stripHtmlComments(text.slice(previous.end, at)).trim()
            && (/^<(?:script|style|template)(?=[\s/>]|$)/i.test(text.slice(at)) || isPreludeOnlyHtml(text.slice(previous.start, previous.end))))
            return previous.start;
        return at;
    }
    if (streamingHtmlStart(text.slice(offset)) !== null)
        throw new Error('交互卡展示片段过多');
    return null;
}
/** 未闭合卡片只保留之前的内容，供显示提示；不补造 HTML、不运行脚本，也不修改存储原文。 */
export function hideIncompleteHtml(text) {
    const start = findIncompleteHtmlStart(text);
    if (start === null)
        return { text };
    const prefix = text[start] === '<' ? stripLeadingHtmlQuote(text.slice(0, start)) : text.slice(0, start);
    return { text: prefix, pendingHtml: true };
}
/** 交互卡关闭后的源码回退：围栏长于内容中的反引号，不能逃逸成可执行 HTML。 */
export function htmlSourceFallback(html) {
    let length = 3;
    for (const match of html.matchAll(/`+/g))
        length = Math.max(length, match[0].length + 1);
    const fence = '`'.repeat(length);
    return `${fence}html\n${html}\n${fence}`;
}
/** 只在卡面之外收起机读标签；未闭合块级 HTML（如半截 `<details>`/`<div>`）也安全围栏化，避免裸 HTML 落入 MarkdownText。 */
function disabledHtmlText(rendered) {
    const segments = [];
    // 先在完整逻辑流上收起机读块；否则 HTML 拆分会切断 think/Analysis 等边界并泄漏内容。
    let remaining = stripDisplayOpaqueMeta(rendered, true);
    for (let i = 0; i < 128; i++) {
        const located = locateRenderedBlock(remaining);
        if (!located) {
            segments.push({ kind: 'text', text: remaining });
            remaining = '';
            break;
        }
        const rawBefore = remaining.slice(0, located.fence?.start ?? located.start);
        const before = located.fence ? rawBefore : stripLeadingHtmlQuote(rawBefore);
        segments.push({ kind: 'text', text: before });
        const cleanHtml = (located.isPlainDetails || isPlainDetailsStructure(located.html))
            ? stripDisplayOpaqueMeta(located.html, true)
            : stripOpaqueDisplayMeta(located.html, true);
        if (cleanHtml.trim())
            segments.push({ kind: 'html', text: cleanHtml });
        remaining = remaining.slice(located.fence?.end ?? located.start + located.html.length);
    }
    if (remaining) {
        if (locateRenderedBlock(remaining))
            throw new Error('交互卡展示片段过多');
        segments.push({ kind: 'text', text: remaining });
    }
    // 将尾部未闭合的真实块级 HTML（如被截断的 #31 `<details>` 或 `<div>`/`<!doctype html>`）拆出并用源码围栏包裹。
    const expanded = [];
    for (const seg of segments) {
        if (seg.kind !== 'text') {
            expanded.push(seg);
            continue;
        }
        const unclosedAt = streamingHtmlStart(seg.text);
        if (unclosedAt !== null && seg.text[unclosedAt] === '<') {
            const tail = seg.text.slice(unclosedAt);
            const head = tagHead(tail, 0);
            const isRealHtmlHead = /^<!doctype/i.test(tail) || (head !== null
                && !head.closing
                && (STREAMING_HTML_TAG_SET.has(head.name) || head.name === 'center' || head.name === 'link' || head.name === 'meta'));
            if (isRealHtmlHead) {
                const before = stripLeadingHtmlQuote(seg.text.slice(0, unclosedAt));
                if (before)
                    expanded.push({ kind: 'text', text: before });
                const unclosedHtml = tail.trim();
                if (unclosedHtml)
                    expanded.push({ kind: 'html', text: unclosedHtml });
                continue;
            }
        }
        expanded.push(seg);
    }
    const { cleaned: cleanedTexts } = sanitizeMarkdownParts(expanded.filter(seg => seg.kind === 'text').map(seg => seg.text));
    let textIdx = 0;
    return expanded
        .map(seg => seg.kind === 'text' ? (cleanedTexts[textIdx++] ?? '') : htmlSourceFallback(seg.text))
        .filter(Boolean)
        .join('\n\n');
}
function trimBlankEdgeLines(value) {
    if (!value.trim())
        return '';
    const trimmedHead = trimLeadingBlankLines(value);
    let end = trimmedHead.length;
    while (end > 0) {
        let lineStart = end;
        while (lineStart > 0 && trimmedHead[lineStart - 1] !== '\n' && trimmedHead[lineStart - 1] !== '\r')
            lineStart--;
        let blank = true;
        for (let i = lineStart; i < end; i++) {
            if (trimmedHead[i] !== ' ' && trimmedHead[i] !== '\t') {
                blank = false;
                break;
            }
        }
        if (!blank)
            break;
        if (lineStart === 0)
            return '';
        end = trimmedHead[lineStart - 1] === '\n' && lineStart >= 2 && trimmedHead[lineStart - 2] === '\r'
            ? lineStart - 2
            : lineStart - 1;
    }
    return end === trimmedHead.length ? trimmedHead : trimmedHead.slice(0, end);
}
const SETEXT_UNDERLINE_START_RE = /^[ \t]*(?:=+|-+)[ \t]*(?:\r?\n|$)/;
function joinCleanedMarkdownParts(parts) {
    if (parts.length <= 1)
        return parts[0] ?? '';
    let out = parts[0];
    for (let i = 1; i < parts.length; i++) {
        const next = parts[i];
        // 下一段以 `---`/`===` 开头时保留空行，防止单换行把前段末行粘成 CommonMark Setext 标题。
        out += (SETEXT_UNDERLINE_START_RE.test(next) ? '\n\n' : '\n') + next;
    }
    return out;
}
/**
 * 正则渲染后的展示拆分：交互卡 HTML 进 iframe（可能连续多段），剩余正文再收起机读标签。
 * `allowHtml` 为 false 时整段当文本（交互卡开关关闭）。
 */
export function presentRenderedOutput(rendered, allowHtml) {
    if (!allowHtml)
        return { html: null, htmls: [], text: disabledHtmlText(rendered) };
    return scanInteractiveOutput(rendered).output;
}
/** 供有序展示复用同一条消息的卡面位置。仅 output 可直接展示，原始切片仍须经过跨片段净化。 */
export function scanInteractiveOutput(rendered) {
    const visibleSource = stripDisplayOpaqueMeta(rendered);
    // 单趟完成「定位完整卡面 + 检测未闭合尾部」，避免重新扫描已找到的卡面。
    // 每个位置均相对于前一个块结束后的剩余文本，包含围栏自身的起止位置。
    const blocks = [];
    let offset = 0;
    let previous;
    let incompleteStart = null;
    for (let count = 0; count < 128; count++) {
        const remaining = visibleSource.slice(offset);
        if (!remaining.includes('<') && !remaining.includes('```') && !remaining.includes('~~~'))
            break;
        const code = markdownCodeScanner(remaining);
        const start = streamingHtmlStart(remaining, code);
        const complete = locateRenderedBlock(remaining, code);
        const completeStart = complete?.fence?.start ?? complete?.start;
        if (complete && completeStart !== undefined && (start === null || completeStart <= start)) {
            const cutEnd = complete.fence?.end ?? complete.start + complete.html.length;
            blocks.push(complete);
            previous = complete.fence ? undefined : { start: offset + completeStart, end: offset + cutEnd };
            offset += cutEnd;
            continue;
        }
        if (start === null)
            break;
        const at = offset + start;
        if (previous && !stripHtmlComments(visibleSource.slice(previous.end, at)).trim()
            && (/^<(?:script|style|template)(?=[\s/>]|$)/i.test(visibleSource.slice(at)) || isPreludeOnlyHtml(visibleSource.slice(previous.start, previous.end)))) {
            blocks.pop();
            incompleteStart = previous.start;
        }
        else {
            incompleteStart = at;
        }
        break;
    }
    if (incompleteStart === null && blocks.length === 128) {
        const tail = visibleSource.slice(offset);
        if (streamingHtmlStart(tail) !== null || locateRenderedBlock(tail) !== null) {
            throw new Error('交互卡展示片段过多');
        }
    }
    const pendingHtml = incompleteStart !== null;
    const ordered = [];
    const restParts = [];
    let cursor = 0;
    let htmlCount = 0;
    const wholeUnchangedRawHtml = visibleSource === rendered
        && blocks.length === 1
        && incompleteStart === null
        && !blocks[0].fence
        && blocks[0].start === 0
        && blocks[0].html.length === visibleSource.length
        && !visibleSource.includes('`')
        && !visibleSource.includes('~~~')
        && !visibleSource.includes('    ')
        && !visibleSource.includes('\t')
        && !visibleSource.includes('{{');
    for (const block of blocks) {
        const rawBefore = visibleSource.slice(cursor, cursor + (block.fence?.start ?? block.start));
        const before = trimBlankEdgeLines(block.fence ? rawBefore : stripLeadingHtmlQuote(rawBefore));
        if (before) {
            ordered.push({ kind: 'markdown', text: before });
            restParts.push(before);
        }
        const cleanHtml = (block.isPlainDetails || isPlainDetailsStructure(block.html))
            ? stripDisplayOpaqueMeta(block.html, false)
            : wholeUnchangedRawHtml
                ? block.html
                : stripOpaqueDisplayMeta(block.html, false);
        if (cleanHtml.trim()) {
            ordered.push({ kind: 'html', text: cleanHtml });
            htmlCount++;
        }
        cursor += block.fence?.end ?? block.start + block.html.length;
    }
    const rawTail = incompleteStart !== null
        ? visibleSource.slice(cursor, incompleteStart)
        : visibleSource.slice(cursor);
    const tail = trimBlankEdgeLines(incompleteStart !== null && visibleSource[incompleteStart] === '<'
        ? stripLeadingHtmlQuote(rawTail)
        : rawTail);
    if (tail) {
        ordered.push({ kind: 'markdown', text: tail });
        restParts.push(tail);
    }
    let rest = restParts.join('\n');
    let mergedCrossSliceHtml = false;
    if (restParts.length > 1 && locateRenderedBlock(rest)) {
        mergedCrossSliceHtml = true;
        while (htmlCount < 128) {
            const split = locateRenderedHtml(rest);
            if (!split)
                break;
            const cleanHtml = (split.isPlainDetails || isPlainDetailsStructure(split.html))
                ? stripDisplayOpaqueMeta(split.html, false)
                : stripOpaqueDisplayMeta(split.html, false);
            if (cleanHtml.trim()) {
                ordered.push({ kind: 'html', text: cleanHtml });
                htmlCount++;
            }
            if (!split.rest || split.rest === rest) {
                rest = split.rest;
                break;
            }
            rest = split.rest;
        }
        if (locateRenderedBlock(rest))
            throw new Error('交互卡展示片段过多');
    }
    const { cleaned: sanitizedMarkdowns, cross } = sanitizeMarkdownParts(ordered.filter(part => part.kind === 'markdown').map(part => part.text));
    const metaOptions = cross.extraLowerPaired || cross.extraRawPaired || cross.preservedCustomElements
        ? {
            extraLowerPaired: cross.extraLowerPaired,
            extraRawPaired: cross.extraRawPaired,
            preservedCustomElements: cross.preservedCustomElements,
        }
        : undefined;
    const sanitizedOrdered = [];
    const cleanedMarkdownParts = [];
    let mdIdx = 0;
    for (const part of ordered) {
        if (part.kind === 'html') {
            sanitizedOrdered.push(part);
            continue;
        }
        const cleaned = sanitizedMarkdowns[mdIdx++] ?? '';
        if (cleaned) {
            sanitizedOrdered.push({ kind: 'markdown', text: cleaned });
            cleanedMarkdownParts.push(cleaned);
        }
    }
    const cleanedRest = mergedCrossSliceHtml
        ? stripDisplayMeta(rest, cross.extraCustomTags, metaOptions)
        : joinCleanedMarkdownParts(cleanedMarkdownParts);
    const grouped = mergeDetachedCardStyles(sanitizedOrdered)
        .filter(part => part.kind === 'html')
        .map(part => part.text);
    const output = {
        html: grouped[0] ?? null,
        htmls: grouped,
        text: cleanedRest,
        ...(pendingHtml ? { pendingHtml: true } : {}),
    };
    return { output, visibleSource, blocks };
}
