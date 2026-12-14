/** 续写的 Markdown 代码语境：只补展示分隔符，代码里的 HTML 不能升级为卡面，不重复旧台词或改动存储。 */
import { markdownCodeScanner } from './markdownCode.js';
import { locateRenderedBlock } from './regex.js';
import { findIncompleteHtmlStart } from './displaySanitize.js';
/** 计算围栏开行前缀的引用块层级与容器列宽，供续写重包时按 CommonMark 规则剥离内容行前缀。 */
function fenceContainerPrefix(openPrefix) {
    let index = 0, col = 0, quoteDepth = 0, pendingSpaces = 0;
    while (index < openPrefix.length) {
        let probe = index, probeCol = col, spaces = pendingSpaces;
        while (probe < openPrefix.length && spaces < 4) {
            const ch = openPrefix[probe];
            if (ch === ' ') {
                spaces++;
                probeCol++;
                probe++;
            }
            else if (ch === '\t') {
                const width = 4 - probeCol % 4;
                if (spaces + width >= 4)
                    break;
                spaces += width;
                probeCol += width;
                probe++;
            }
            else
                break;
        }
        if (spaces >= 4 || openPrefix[probe] !== '>')
            break;
        quoteDepth++;
        probe++;
        probeCol++;
        pendingSpaces = 0;
        if (probe < openPrefix.length) {
            if (openPrefix[probe] === ' ') {
                probe++;
                probeCol++;
            }
            else if (openPrefix[probe] === '\t') {
                const width = 4 - probeCol % 4;
                probe++;
                probeCol += width;
                pendingSpaces = width - 1;
            }
        }
        index = probe;
        col = probeCol;
    }
    let stripCols = pendingSpaces, curCol = col;
    for (let i = index; i < openPrefix.length; i++) {
        if (openPrefix[i] === '\t') {
            const width = 4 - curCol % 4;
            stripCols += width;
            curCol += width;
        }
        else {
            stripCols++;
            curCol++;
        }
    }
    return { quoteDepth, stripCols };
}
/** 按指定引用层级与列宽剥离单行围栏容器前缀；支持半行切分时仅裁掉落在本段内的剩余前缀。 */
function stripFenceLineContainerPrefix(fullLine, sliceFrom, quoteDepth, stripCols) {
    let index = 0, col = 0, quotes = 0, pendingSpaces = 0;
    while (quotes < quoteDepth && index < fullLine.length) {
        let probe = index, probeCol = col, spaces = pendingSpaces;
        while (probe < fullLine.length && spaces < 4) {
            const ch = fullLine[probe];
            if (ch === ' ') {
                spaces++;
                probeCol++;
                probe++;
            }
            else if (ch === '\t') {
                const width = 4 - probeCol % 4;
                if (spaces + width >= 4)
                    break;
                spaces += width;
                probeCol += width;
                probe++;
            }
            else
                break;
        }
        if (spaces >= 4 || fullLine[probe] !== '>')
            break;
        quotes++;
        probe++;
        probeCol++;
        pendingSpaces = 0;
        if (probe < fullLine.length) {
            if (fullLine[probe] === ' ') {
                probe++;
                probeCol++;
            }
            else if (fullLine[probe] === '\t') {
                const width = 4 - probeCol % 4;
                probe++;
                probeCol += width;
                pendingSpaces = width - 1;
            }
        }
        index = probe;
        col = probeCol;
    }
    let remainingCols = stripCols, carrySpaces = pendingSpaces;
    if (carrySpaces > 0 && remainingCols > 0) {
        const used = Math.min(carrySpaces, remainingCols);
        carrySpaces -= used;
        remainingCols -= used;
    }
    while (remainingCols > 0 && index < fullLine.length) {
        const ch = fullLine[index];
        if (ch === ' ') {
            remainingCols--;
            col++;
            index++;
        }
        else if (ch === '\t') {
            const width = 4 - col % 4;
            index++;
            col += width;
            if (width > remainingCols) {
                carrySpaces += width - remainingCols;
                remainingCols = 0;
            }
            else
                remainingCols -= width;
        }
        else
            break;
    }
    if (sliceFrom >= index)
        return fullLine.slice(sliceFrom);
    return (carrySpaces > 0 ? ' '.repeat(carrySpaces) : '') + fullLine.slice(index);
}
/** 剥离跨消息围栏内容中每行的引用块与列表缩进前缀，避免 `> ` 或列表空格泄漏进代码正文。 */
function stripFenceContainerPrefixes(joined, from, to, openLineStart, openFenceStart) {
    if (from >= to)
        return '';
    const { quoteDepth, stripCols } = fenceContainerPrefix(joined.slice(openLineStart, openFenceStart));
    if (quoteDepth === 0 && stripCols === 0)
        return joined.slice(from, to);
    const out = [];
    let pos = from;
    while (pos < to) {
        const lf = joined.indexOf('\n', pos);
        const hasBreak = lf >= 0 && lf < to;
        const lineEnd = hasBreak ? (lf > pos && joined[lf - 1] === '\r' ? lf - 1 : lf) : to;
        const lineNext = hasBreak ? lf + 1 : to;
        const lineBreak = hasBreak ? joined.slice(lineEnd, lineNext) : '';
        const absLineStart = pos === from ? joined.lastIndexOf('\n', pos - 1) + 1 : pos;
        const fullLine = joined.slice(absLineStart, lineEnd);
        out.push(stripFenceLineContainerPrefix(fullLine, pos - absLineStart, quoteDepth, stripCols), lineBreak);
        pos = lineNext;
    }
    return out.join('');
}
/** 只处理真实边界跨过的代码段；真正 HTML 卡面内部的 JavaScript 反引号不是 Markdown。 */
export function continuedMarkdown(previous, current) {
    if (!previous || !current)
        return undefined;
    const joined = previous + current, boundary = previous.length, code = markdownCodeScanner(joined);
    const htmls = [];
    let offset = 0;
    for (let count = 0; count < 128; count++) {
        const html = offset === 0 ? locateRenderedBlock(joined, code) : locateRenderedBlock(joined.slice(offset));
        if (!html)
            break;
        const start = offset + (html.fence?.start ?? html.start), end = offset + (html.fence?.end ?? html.start + html.html.length);
        htmls.push({ start, end });
        offset = end;
        if (end >= boundary)
            break;
    }
    const pendingHtml = findIncompleteHtmlStart(joined);
    const tokens = /`+|~{3,}/g;
    for (let token = tokens.exec(joined); token && token.index < boundary; token = tokens.exec(joined)) {
        const start = token.index;
        const html = htmls.find(range => range.start <= start && range.end > start);
        if (html) {
            tokens.lastIndex = html.end;
            continue;
        }
        if (pendingHtml !== null && start >= pendingHtml)
            break;
        const fence = code.fence(start);
        if (fence) {
            tokens.lastIndex = fence.end;
            if (fence.end <= boundary)
                continue;
            // 有明确 HTML 语言但还没有闭围栏时也属于卡面；其余普通代码使用安全语言名，
            // 避免将原本在引用/列表中的 HTML 示例改造成顶层可执行 HTML 围栏。
            const info = fence.info.trim().split(/\s+/)[0].toLowerCase();
            if (fence.standalone && ['html', 'htm', 'xhtml', 'xml'].includes(info))
                continue;
            let contentStart = Math.max(boundary, fence.contentStart);
            const contentEnd = Math.max(boundary, fence.contentEnd);
            // 前文在代码块行中结束（无尾换行）时，续写开头的单个换行只用于结束前文那一行，不构成新代码内容。
            if (boundary > fence.contentStart && !previous.endsWith('\n') && contentStart < contentEnd) {
                if (joined[contentStart] === '\r' && contentStart + 1 < contentEnd && joined[contentStart + 1] === '\n')
                    contentStart += 2;
                else if (joined[contentStart] === '\n')
                    contentStart += 1;
            }
            const openLineStart = joined.lastIndexOf('\n', start - 1) + 1;
            const content = stripFenceContainerPrefixes(joined, contentStart, contentEnd, openLineStart, start);
            const rest = joined.slice(Math.max(boundary, fence.end));
            if (!content)
                return { start, text: rest };
            const marker = codeMarker(content, 3);
            const language = /^[a-z0-9_#+-]+$/i.test(info) && !['html', 'htm', 'xhtml', 'xml', 'text'].includes(info) ? info : 'plaintext';
            return { start, text: marker + language + '\n' + content + (content.endsWith('\n') ? '' : '\n') + marker + '\n' + rest };
        }
        const span = code.inlineSpan(start);
        if (!span)
            continue;
        tokens.lastIndex = span.end;
        if (span.end <= boundary)
            continue;
        const content = joined.slice(Math.max(boundary, span.start + span.width), Math.max(boundary, span.end - span.width));
        if (!content)
            return { start: span.start, text: joined.slice(span.end) };
        const marker = codeMarker(content, 1);
        // CommonMark 仅对含非空字符的行内代码剥离首尾单空格；全空白片段不得补外层空格以免宽度翻倍。
        const wrapped = /^[ \r\n]+$/.test(content) ? marker + content + marker : marker + ' ' + content + ' ' + marker;
        return { start: span.start, text: wrapped + joined.slice(span.end) };
    }
    return undefined;
}
/** 包装标记必须长于内容里所有反引号，不能让示例文本提前逃出代码语境。 */
function codeMarker(text, minimum) {
    let count = minimum;
    for (const match of text.matchAll(/`+/g))
        count = Math.max(count, match[0].length + 1);
    return '`'.repeat(count);
}
