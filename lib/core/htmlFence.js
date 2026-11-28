/** 定位明确允许展示的 Markdown HTML 围栏；跳过注释、原始/惰性内容元素及其它语言代码块，保留完整围栏边界。 */
import { createLineIndentChecker, findHtmlDocument, findHtmlFragment, findHtmlOpaqueEnd, LENIENT_OPAQUE, skipWsAndComments, } from './htmlFragment.js';
import { markdownCodeScanner } from './markdownCode.js';
import { isMultiWordPseudoTagToken, isRawTextMultiWordPseudoTagToken } from './plainDetailsSyntax.js';
/**
 * 判定无语言/`text` 围栏去首尾空白后的内容是否完整由 HTML 文档/片段（及可选严格闭合 HTML 注释）覆盖；
 * 若 HTML 块之后跟有非空白/非注释说明正文（如 `<details>...</details>\n上面是折叠块语法示例`），
 * 返回 `false` 以保持为代码块，避免把语法示例误提升为沙箱 iframe。
 */
export function isUntypedHtmlFenceContent(trimmed) {
    if (!trimmed || !trimmed.includes('<'))
        return false;
    let cursor = skipWsAndComments(trimmed, 0);
    if (cursor >= trimmed.length || trimmed[cursor] !== '<')
        return false;
    const innerCode = markdownCodeScanner(trimmed);
    let blocks = 0;
    while (cursor < trimmed.length && blocks < 128) {
        const slice = cursor === 0 ? trimmed : trimmed.slice(cursor);
        const offset = cursor;
        const sliceCode = offset === 0
            ? innerCode
            : {
                inlineEnd: pos => {
                    const end = innerCode.inlineEnd(offset + pos);
                    return end === null ? null : end - offset;
                },
                inlineSpan: pos => {
                    const span = innerCode.inlineSpan(offset + pos);
                    return span ? { start: span.start - offset, end: span.end - offset, width: span.width } : null;
                },
                fence: pos => {
                    const f = innerCode.fence(offset + pos);
                    return f
                        ? {
                            info: f.info,
                            contentStart: f.contentStart - offset,
                            contentEnd: f.contentEnd - offset,
                            end: f.end - offset,
                            closed: f.closed,
                            standalone: f.standalone,
                        }
                        : null;
                },
            };
        const doc = findHtmlDocument(slice, sliceCode, 0);
        const frag = findHtmlFragment(slice, sliceCode, 0);
        let nextEnd = -1;
        if (doc && doc.start === 0)
            nextEnd = doc.end;
        if (frag && frag.start === 0 && frag.end > nextEnd)
            nextEnd = frag.end;
        if (nextEnd <= 0)
            return false;
        blocks++;
        cursor = skipWsAndComments(trimmed, cursor + nextEnd);
        if (cursor >= trimmed.length)
            return true;
        if (trimmed[cursor] !== '<')
            return false;
    }
    return cursor >= trimmed.length && blocks > 0;
}
export function findHtmlFence(text, code) {
    if (!text.includes('```') && !text.includes('~~~'))
        return null;
    const scanner = code ?? markdownCodeScanner(text);
    const unclosedOpaque = new Map();
    const isIndented = createLineIndentChecker(text, scanner);
    const tokens = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title|pre|code|template|noscript)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>|`+|~{3,}/gi;
    for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
        const raw = token[0];
        if (raw.startsWith('<!--'))
            continue;
        if (token[1]) {
            if (isIndented(token.index) || isMultiWordPseudoTagToken(raw) || isRawTextMultiWordPseudoTagToken(raw))
                continue;
            const end = findHtmlOpaqueEnd(text, tokens.lastIndex, token[1], unclosedOpaque);
            if (end === null) {
                if (LENIENT_OPAQUE.has(token[1].toLowerCase()))
                    continue;
                return null;
            }
            tokens.lastIndex = end;
            continue;
        }
        const fence = scanner.fence(token.index);
        if (!fence) {
            const end = scanner.inlineEnd(token.index);
            if (end !== null)
                tokens.lastIndex = end;
            continue;
        }
        tokens.lastIndex = fence.end;
        if (!fence.closed)
            continue;
        // CommonMark 以 info 的首个单词作为语言，`html title="x"` 仍是 HTML 围栏。
        const info = fence.info.trim().split(/\s+/)[0].toLowerCase();
        if (!fence.standalone || !['', 'html', 'htm', 'xhtml', 'text', 'xml'].includes(info))
            continue;
        const content = text.slice(fence.contentStart, fence.contentEnd), trimmed = content.trim();
        // 明确标成 html/htm/xhtml/xml 的围栏本身就是作者给出的执行边界。button、p、自定义元素等
        // 不需要再伪装成 div 才能进入沙箱；无语言/text 围栏须完整由 HTML 块与注释覆盖，避免把带说明的示例提升为卡面。
        if (!trimmed)
            continue;
        if (!['html', 'htm', 'xhtml', 'xml'].includes(info)) {
            if (!isUntypedHtmlFenceContent(trimmed))
                continue;
        }
        const start = fence.contentStart + content.indexOf(trimmed);
        return { start: token.index, end: fence.end, contentStart: start, contentEnd: start + trimmed.length };
    }
    return null;
}
