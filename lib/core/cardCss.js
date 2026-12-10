/**
 * 角色卡前端自定义 CSS 注入纯函数：
 * 1. 校验与归一化角色卡 CSS（仅作用于前端沙箱 iframe，绝不进入模型提示词或工具读取）；
 * 2. 转义 HTML5 `<style>` RAWTEXT 闭合边界，防止第三方 CSS 逃逸标签结构；
 * 3. 当角色卡配置了自定义 CSS 时，提取其中声明的 class/id 选择器，仅将命中这些选择器的
 *    轻量 HTML 标签（如 `<span class="bg-forest"></span>`、`<img class="cg-1">`、自闭合 `<div class="bg-forest"/>`）
 *    拆出送入轻量沙箱 iframe，不影响普通正文 Markdown、代码块及未声明样式的普通标签。
 */
import { markdownCodeScanner } from './markdownCode.js';
import { createHtmlTagEndScanner, cssTargetsPlainDetails, isHtml5SelfClosingTag } from './plainDetailsSyntax.js';
import { createLineIndentChecker, HTML_CARD_CONTAINERS } from './htmlFragment.js';
import { parseTemplateDisplayParts } from './templateDisplay.js';
/** 角色卡自定义 CSS 文件相对路径（位于角色工作区 assets/ 下，自动随会话归档且被 assetRead 排除）。 */
export const CARD_CUSTOM_CSS_FILE = 'assets/custom.css';
/** 单张角色卡自定义 CSS 的最大 UTF-8 字节数（512 KiB）。 */
export const MAX_CARD_CUSTOM_CSS_BYTES = 512 * 1024;
/** 允许命中角色卡 CSS 选择器时自动升格为轻量沙箱 iframe 的轻量展示标签白名单（不含 script/iframe 等危险容器）。 */
const CSS_TRIGGERABLE_TAGS = new Set([
    ...HTML_CARD_CONTAINERS,
    'span', 'p', 'i', 'b', 'em', 'strong', 'small', 'mark', 'sub', 'sup', 'u', 's',
    'img', 'picture', 'hr', 'center', 'font',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'label', 'button', 'a',
]);
const VOID_TRIGGERABLE_TAGS = new Set(['img', 'hr']);
const utf8ByteLength = (text) => new TextEncoder().encode(text).byteLength;
/** 校验并归一化角色卡自定义 CSS；纯空白折为空串，超限明确报错。 */
export function normalizeCardCustomCss(input) {
    if (typeof input !== 'string')
        throw new Error('角色卡自定义 CSS 必须是字符串');
    const stripped = input.replace(/^\uFEFF/, '');
    if (!stripped.trim())
        return '';
    const bytes = utf8ByteLength(stripped);
    if (bytes > MAX_CARD_CUSTOM_CSS_BYTES) {
        throw new Error(`角色卡自定义 CSS 超过大小上限（${Math.floor(MAX_CARD_CUSTOM_CSS_BYTES / 1024)} KiB）`);
    }
    return stripped;
}
/**
 * 防止 `<style>` 内出现 `</style`（HTML5 RAWTEXT 会在注释与字符串内部同样提前闭合标签）。
 * 将 `</style`（不区分大小写）改写为 `</\73 tyle`：
 * - HTML5 解析器看到 `</\` 不会触发闭合标签状态；
 * - CSS 字符串内的 `\73 ` 按 CSS 词法还原为 `s`，注释内同样无害。
 */
export function escapeStyleTagContent(css) {
    return css.replace(/<\/style/gi, (match) => {
        const first = match[2] === 'S' ? '\\53 ' : '\\73 ';
        return `</${first}${match.slice(3)}`;
    });
}
/** 构建可信注入的 `<style data-dsh-tavern-card-css>` 标签；空串返回空串。 */
export function buildCardCustomCssTag(css) {
    if (!css || !css.trim())
        return '';
    return `<style data-dsh-tavern-card-css>${escapeStyleTagContent(css)}</style>`;
}
const CARD_CSS_CACHE_LIMIT = 16;
const detailsTargetCache = new Map();
const cssTargetTokensCache = new Map();
function getCached(cache, key) {
    const hit = cache.get(key);
    if (hit === undefined)
        return undefined;
    cache.delete(key);
    cache.set(key, hit);
    return hit;
}
function setCached(cache, key, value) {
    if (cache.has(key))
        cache.delete(key);
    else if (cache.size >= CARD_CSS_CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined)
            cache.delete(oldest);
    }
    cache.set(key, value);
    return value;
}
/** 检测角色卡自定义 CSS 是否会作用于普通 `<details>`（命中时应取消原生宿主折叠降级，交由 iframe 渲染）。 */
export function cardCssAffectsPlainDetails(css) {
    if (!css || !css.trim())
        return false;
    const cached = getCached(detailsTargetCache, css);
    if (cached !== undefined)
        return cached;
    return setCached(detailsTargetCache, css, cssTargetsPlainDetails(css));
}
/** 解码 CSS 标识符中的简单转义或直接扫描普通 CSS 标识符名称。 */
function readCssIdent(css, start) {
    let i = start;
    if (i >= css.length)
        return null;
    // 允许前导 `--` 或 `-` / `_` / 字母 / 非 ASCII 字符（支持中文类名）
    const first = css.charCodeAt(i);
    const isIdentStart = (code) => (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f || code >= 0x80;
    const isIdentChar = (code) => isIdentStart(code) || (code >= 0x30 && code <= 0x39) || code === 0x2d;
    if (first === 0x2d) {
        if (i + 1 >= css.length)
            return null;
        const next = css.charCodeAt(i + 1);
        if (next !== 0x2d && !isIdentStart(next))
            return null;
        i++;
    }
    else if (!isIdentStart(first)) {
        return null;
    }
    while (i < css.length && isIdentChar(css.charCodeAt(i)))
        i++;
    return { name: css.slice(start, i), end: i };
}
/**
 * 提取 CSS 规则选择器区中声明的 `.class` 与 `#id` 名称：
 * 跳过注释、字符串及声明块 `{ ... }` 内部（保留 `@media` / `@supports` / `@layer` / `@container` / `@scope` 等嵌套规则外壳），
 * 防止把颜色值 `#fff`、小数 `.5rem` 或 URL `.png` 误判成目标选择器。
 */
export function extractCssTargetTokens(css) {
    if (!css || !css.trim())
        return { classes: new Set(), ids: new Set() };
    const cached = getCached(cssTargetTokensCache, css);
    if (cached !== undefined)
        return cached;
    const classes = new Set();
    const ids = new Set();
    // 栈元素表示当前 `{ ... }` 是否是规则体（'decl' = 属性声明块；'group' = @media/@supports 等可嵌套选择器的组块）
    const blockStack = [];
    let preludeStart = 0;
    let i = 0;
    const n = css.length;
    const inDeclBlock = () => blockStack.length > 0 && blockStack[blockStack.length - 1] === 'decl';
    const scanSelectorText = (selector) => {
        let k = 0;
        let attrDepth = 0;
        while (k < selector.length) {
            const ch = selector[k];
            if (ch === '/' && selector[k + 1] === '*') {
                const end = selector.indexOf('*/', k + 2);
                k = end < 0 ? selector.length : end + 2;
                continue;
            }
            if (ch === '"' || ch === "'") {
                const quote = ch;
                k++;
                while (k < selector.length) {
                    if (selector[k] === '\\') {
                        k += 2;
                        continue;
                    }
                    if (selector[k] === quote) {
                        k++;
                        break;
                    }
                    k++;
                }
                continue;
            }
            if (ch === '[') {
                attrDepth++;
                k++;
                // 支持 `[class="foo"]` / `[class~="foo"]` / `[id="bar"]` 简单属性选择器
                const attrMatch = /^\s*(class|id)\s*(?:[~|^$*]?=)\s*(?:"([^"]+)"|'([^']+)'|([^\s\]]+))/i.exec(selector.slice(k));
                if (attrMatch) {
                    const attrName = attrMatch[1].toLowerCase();
                    const rawVal = (attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '').trim();
                    if (attrName === 'class') {
                        for (const token of rawVal.split(/\s+/)) {
                            if (token)
                                classes.add(token);
                        }
                    }
                    else if (rawVal) {
                        ids.add(rawVal);
                    }
                }
                continue;
            }
            if (ch === ']') {
                if (attrDepth > 0)
                    attrDepth--;
                k++;
                continue;
            }
            if (attrDepth === 0 && (ch === '.' || ch === '#')) {
                const ident = readCssIdent(selector, k + 1);
                if (ident) {
                    if (ch === '.')
                        classes.add(ident.name);
                    else
                        ids.add(ident.name);
                    k = ident.end;
                    continue;
                }
            }
            k++;
        }
    };
    while (i < n) {
        const ch = css[i];
        if (ch === '/' && css[i + 1] === '*') {
            const end = css.indexOf('*/', i + 2);
            i = end < 0 ? n : end + 2;
            continue;
        }
        if (ch === '"' || ch === "'") {
            const quote = ch;
            i++;
            while (i < n) {
                if (css[i] === '\\') {
                    i += 2;
                    continue;
                }
                if (css[i] === quote) {
                    i++;
                    break;
                }
                i++;
            }
            continue;
        }
        if (ch === '{') {
            const prelude = css.slice(preludeStart, i).trim();
            if (inDeclBlock()) {
                // CSS Nesting：嵌套在声明块里的子选择器块（如 `.card { .child { ... } }`）
                if (prelude && !prelude.startsWith('@'))
                    scanSelectorText(prelude);
                blockStack.push('decl');
            }
            else if (/^@(?:media|supports|layer|container|scope|document)\b/i.test(prelude)) {
                blockStack.push('group');
            }
            else {
                if (prelude && !prelude.startsWith('@'))
                    scanSelectorText(prelude);
                blockStack.push('decl');
            }
            i++;
            preludeStart = i;
            continue;
        }
        if (ch === '}') {
            if (blockStack.length > 0)
                blockStack.pop();
            i++;
            preludeStart = i;
            continue;
        }
        if (ch === ';' && !inDeclBlock()) {
            i++;
            preludeStart = i;
            continue;
        }
        i++;
    }
    return setCached(cssTargetTokensCache, css, Object.freeze({ classes, ids }));
}
/** 从 HTML 开标签源码中解析 `class` 与 `id` 属性值，判断是否命中角色卡自定义 CSS 目标集合。 */
function openTagMatchesCssTokens(rawOpenTag, tokens) {
    if (tokens.classes.size === 0 && tokens.ids.size === 0)
        return false;
    // 跳过 `<tagName`
    let i = 1;
    while (i < rawOpenTag.length && !/[\t\n\f\r />]/.test(rawOpenTag[i]))
        i++;
    const end = rawOpenTag.endsWith('/>') ? rawOpenTag.length - 2 : rawOpenTag.length - 1;
    while (i < end) {
        while (i < end && /[\t\n\f\r /]/.test(rawOpenTag[i]))
            i++;
        if (i >= end)
            break;
        const nameStart = i;
        while (i < end && !/[\t\n\f\r =/>]/.test(rawOpenTag[i]))
            i++;
        const attrName = rawOpenTag.slice(nameStart, i).toLowerCase();
        while (i < end && /[\t\n\f\r ]/.test(rawOpenTag[i]))
            i++;
        let attrVal = '';
        if (i < end && rawOpenTag[i] === '=') {
            i++;
            while (i < end && /[\t\n\f\r ]/.test(rawOpenTag[i]))
                i++;
            if (i < end && (rawOpenTag[i] === '"' || rawOpenTag[i] === "'")) {
                const quote = rawOpenTag[i];
                i++;
                const valStart = i;
                while (i < end && rawOpenTag[i] !== quote)
                    i++;
                attrVal = rawOpenTag.slice(valStart, i);
                if (i < end && rawOpenTag[i] === quote)
                    i++;
            }
            else {
                const valStart = i;
                while (i < end && !/[\t\n\f\r >]/.test(rawOpenTag[i]))
                    i++;
                attrVal = rawOpenTag.slice(valStart, i);
            }
        }
        if (attrName === 'class' && attrVal) {
            for (const cls of attrVal.trim().split(/\s+/)) {
                if (cls && tokens.classes.has(cls))
                    return true;
            }
        }
        else if (attrName === 'id' && attrVal) {
            const id = attrVal.trim();
            if (id && tokens.ids.has(id))
                return true;
        }
    }
    return false;
}
/** 判断自闭合的非 void 标签（如 `<div class="bg-forest"/>`）是否需转为显式开闭标签，确保 HTML5 解析器正确闭合。 */
function normalizeSelfClosingTag(rawOpenTag, tag) {
    if (VOID_TRIGGERABLE_TAGS.has(tag))
        return rawOpenTag;
    const openHeadEnd = 1 + tag.length;
    if (rawOpenTag.endsWith('/>') && isHtml5SelfClosingTag(rawOpenTag, openHeadEnd, rawOpenTag.length)) {
        return `${rawOpenTag.slice(0, -2).trimEnd()}></${tag}>`;
    }
    return rawOpenTag;
}
/** 在单个 Markdown 文本片段中定位命中角色卡 CSS 的轻量 HTML 元素，严格跳过围栏代码、行内代码与缩进代码块。 */
function splitMarkdownForCardCss(text, tokens) {
    if (!text.includes('<') || (tokens.classes.size === 0 && tokens.ids.size === 0))
        return null;
    const scanner = markdownCodeScanner(text);
    const isIndented = createLineIndentChecker(text, scanner);
    const scanTagEnd = createHtmlTagEndScanner(text, text.length, true);
    // 单趟预建代码区间（围栏代码与行内代码），保证跳过检测严格 O(n)。
    const codeRanges = [];
    let codePos = 0;
    while (codePos < text.length) {
        const ch = text[codePos];
        if (ch === '`' || ch === '~') {
            const codeEnd = scanner.fence(codePos)?.end ?? scanner.inlineEnd(codePos);
            if (codeEnd !== null && codeEnd > codePos) {
                codeRanges.push({ start: codePos, end: codeEnd });
                codePos = codeEnd;
                continue;
            }
        }
        codePos++;
    }
    let rangeIndex = 0;
    const skipCodeAt = (pos) => {
        while (rangeIndex < codeRanges.length && codeRanges[rangeIndex].end <= pos)
            rangeIndex++;
        const current = codeRanges[rangeIndex];
        if (current && current.start <= pos && pos < current.end)
            return current.end;
        return null;
    };
    const hits = [];
    // 同名标签首次遇到未闭合开标签时已扫描到文末；记录该次扫描中全部嵌套成对开闭映射，后续同名开标签 O(1) 复用，避免 O(N^2)。
    const unclosedTagMatches = new Map();
    let cursor = 0;
    while (cursor < text.length) {
        const open = text.indexOf('<', cursor);
        if (open < 0)
            break;
        const codeEnd = skipCodeAt(open);
        if (codeEnd !== null) {
            cursor = codeEnd;
            continue;
        }
        if (isIndented(open)) {
            cursor = open + 1;
            continue;
        }
        if (text.startsWith('<!--', open)) {
            const commentEnd = text.indexOf('-->', open + 4);
            cursor = commentEnd < 0 ? text.length : commentEnd + 3;
            continue;
        }
        // 只匹配开标签
        if (open + 1 >= text.length || !/[A-Za-z]/.test(text[open + 1])) {
            cursor = open + 1;
            continue;
        }
        let pos = open + 1;
        while (pos < text.length && /[A-Za-z0-9-]/.test(text[pos]))
            pos++;
        const tag = text.slice(open + 1, pos).toLowerCase();
        const afterName = text[pos];
        if (!CSS_TRIGGERABLE_TAGS.has(tag) || (afterName !== undefined && !/[\t\n\f\r />]/.test(afterName))) {
            cursor = open + 1;
            continue;
        }
        const openEnd = scanTagEnd(pos);
        if (openEnd <= open) {
            cursor = open + 1;
            continue;
        }
        const rawOpen = text.slice(open, openEnd);
        if (!openTagMatchesCssTokens(rawOpen, tokens)) {
            cursor = openEnd;
            continue;
        }
        const selfClosing = rawOpen.endsWith('/>') && isHtml5SelfClosingTag(rawOpen, 1 + tag.length, rawOpen.length);
        if (VOID_TRIGGERABLE_TAGS.has(tag) || selfClosing) {
            hits.push({ start: open, end: openEnd, html: normalizeSelfClosingTag(rawOpen, tag) });
            cursor = openEnd;
            continue;
        }
        const cachedMatches = unclosedTagMatches.get(tag);
        let matchedEnd = -1;
        if (cachedMatches) {
            matchedEnd = cachedMatches.get(open) ?? -1;
        }
        else {
            const stack = [open];
            let pairMap;
            let scan = openEnd;
            let innerRangeIdx = rangeIndex;
            const skipInnerCodeAt = (at) => {
                while (innerRangeIdx < codeRanges.length && codeRanges[innerRangeIdx].end <= at)
                    innerRangeIdx++;
                const current = codeRanges[innerRangeIdx];
                if (current && current.start <= at && at < current.end)
                    return current.end;
                return null;
            };
            while (scan < text.length) {
                const nextLt = text.indexOf('<', scan);
                if (nextLt < 0)
                    break;
                const innerCodeEnd = skipInnerCodeAt(nextLt);
                if (innerCodeEnd !== null) {
                    scan = innerCodeEnd;
                    continue;
                }
                if (text.startsWith('<!--', nextLt)) {
                    const cEnd = text.indexOf('-->', nextLt + 4);
                    scan = cEnd < 0 ? text.length : cEnd + 3;
                    continue;
                }
                const closing = text[nextLt + 1] === '/';
                let namePos = nextLt + (closing ? 2 : 1);
                const nameStart = namePos;
                if (namePos < text.length && /[A-Za-z]/.test(text[namePos])) {
                    while (namePos < text.length && /[A-Za-z0-9-]/.test(text[namePos]))
                        namePos++;
                    const foundTag = text.slice(nameStart, namePos).toLowerCase();
                    const delim = text[namePos];
                    if (foundTag === tag && (delim === undefined || /[\t\n\f\r />]/.test(delim))) {
                        const tagEnd = scanTagEnd(namePos);
                        if (tagEnd > nextLt) {
                            if (closing) {
                                const popped = stack.pop();
                                if (popped === open) {
                                    matchedEnd = tagEnd;
                                    break;
                                }
                                if (popped !== undefined) {
                                    pairMap ??= new Map();
                                    pairMap.set(popped, tagEnd);
                                }
                            }
                            else {
                                const innerSelfClosing = text.startsWith('/>', tagEnd - 2)
                                    && isHtml5SelfClosingTag(text.slice(nextLt, tagEnd), 1 + tag.length, tagEnd - nextLt);
                                if (!innerSelfClosing)
                                    stack.push(nextLt);
                            }
                            scan = tagEnd;
                            continue;
                        }
                    }
                }
                scan = nextLt + 1;
            }
            if (matchedEnd < 0) {
                unclosedTagMatches.set(tag, pairMap ?? new Map());
            }
        }
        if (matchedEnd > openEnd) {
            hits.push({ start: open, end: matchedEnd, html: text.slice(open, matchedEnd) });
            cursor = matchedEnd;
        }
        else {
            cursor = openEnd;
        }
    }
    if (hits.length === 0)
        return null;
    // 合并相邻（中间仅空白）的命中标签到同一个沙箱 iframe，避免并排图标/立绘裂成多个块级 iframe
    const merged = [];
    for (const hit of hits) {
        const prev = merged.at(-1);
        if (prev && !text.slice(prev.end, hit.start).trim()) {
            prev.html += text.slice(prev.end, hit.start) + hit.html;
            prev.end = hit.end;
        }
        else {
            merged.push({ ...hit });
        }
    }
    const out = [];
    let last = 0;
    for (const hit of merged) {
        const before = text.slice(last, hit.start);
        if (before.trim())
            out.push({ kind: 'markdown', text: before });
        out.push({ kind: 'html', text: hit.html });
        last = hit.end;
    }
    const tail = text.slice(last);
    if (tail.trim())
        out.push({ kind: 'markdown', text: tail });
    return out;
}
/**
 * 当角色卡存在非空自定义 CSS 且允许 HTML 渲染时，将 Markdown 片段中命中该 CSS 选择器的
 * 轻量标签（如 `<span class="bg-forest"></span>`、`<img class="cg">`、`<div class="bg-forest"/>`）
 * 提取为 `{ kind: 'html' }`，交由隔离沙箱 iframe 结合角色卡 CSS 渲染。
 * 超过 257 片段预算时安全回退为原片段，不抛错打断展示。
 */
export function enhancePartsForCardCss(parts, css) {
    if (!css || !css.trim())
        return [...parts];
    const tokens = extractCssTargetTokens(css);
    if (tokens.classes.size === 0 && tokens.ids.size === 0)
        return [...parts];
    let changed = false;
    const out = [];
    for (const part of parts) {
        if (part.kind !== 'markdown') {
            out.push(part);
            continue;
        }
        const split = splitMarkdownForCardCss(part.text, tokens);
        if (split) {
            changed = true;
            out.push(...split);
        }
        else {
            out.push(part);
        }
    }
    if (!changed)
        return [...parts];
    try {
        return parseTemplateDisplayParts(out);
    }
    catch {
        return [...parts];
    }
}
/** 校验并清洗任意来源的 `customCss` 扩展字段（导入卡片时使用；超限或非法类型返回空串以免阻断导入）。 */
export function extractEmbeddedCardCustomCss(extensions) {
    if (!extensions)
        return '';
    const dsh = extensions.dsh_tavern;
    if (!dsh || typeof dsh !== 'object' || Array.isArray(dsh))
        return '';
    const raw = dsh.customCss;
    if (typeof raw !== 'string')
        return '';
    try {
        return normalizeCardCustomCss(raw);
    }
    catch {
        return '';
    }
}
/** 从扩展对象副本中移除 `dsh_tavern.customCss`（若 `dsh_tavern` 变空则一并移除），确保 `card.json` 不存 CSS。 */
export function stripEmbeddedCardCustomCss(extensions) {
    const dsh = extensions.dsh_tavern;
    if (!dsh || typeof dsh !== 'object' || Array.isArray(dsh) || !('customCss' in dsh))
        return extensions;
    const nextDsh = { ...dsh };
    delete nextDsh.customCss;
    const next = { ...extensions };
    if (Object.keys(nextDsh).length === 0)
        delete next.dsh_tavern;
    else
        next.dsh_tavern = nextDsh;
    return next;
}
