export function markdownCodeScanner(text) {
    /** 全部辅助留在工厂内部，整个扫描器可经 `.toString()` 原样注入 MVU 沙箱，不引用外部闭包。 */
    function scanPrefix(value, maxQuotes) {
        let index = 0, col = 0, quoteDepth = 0, pendingSpaces = 0;
        while (quoteDepth < maxQuotes && index < value.length) {
            let probe = index, probeCol = col, spaces = pendingSpaces;
            while (probe < value.length && spaces < 4) {
                const ch = value[probe];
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
                    const width = 4 - probeCol % 4;
                    probe++;
                    probeCol += width;
                    pendingSpaces = width - 1;
                }
            }
            index = probe;
            col = probeCol;
        }
        let indentCols = pendingSpaces, contentStart = index, contentCol = col;
        while (contentStart < value.length) {
            const ch = value[contentStart];
            if (ch === ' ') {
                indentCols++;
                contentCol++;
                contentStart++;
            }
            else if (ch === '\t') {
                const width = 4 - contentCol % 4;
                indentCols += width;
                contentCol += width;
                contentStart++;
            }
            else
                break;
        }
        return { quoteDepth, indentCols, contentStart, contentCol };
    }
    if (!/[`~]/.test(text))
        return { inlineEnd: () => null, inlineSpan: () => null, fence: () => null };
    const lines = [];
    const openings = new Map();
    const breakLineStarts = [];
    const lineBreak = /\r?\n/g;
    let start = 0;
    for (let match = lineBreak.exec(text); match; match = lineBreak.exec(text)) {
        lines.push({ start, end: match.index, next: lineBreak.lastIndex });
        start = lineBreak.lastIndex;
    }
    lines.push({ start, end: text.length, next: text.length });
    const atxHeading = /^#{1,6}(?:[ \t]|$)/;
    const thematicBreak = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
    const setextUnderline = /^(?:=+|-+)[ \t]*$/;
    const listInterrupt = /^(?:[-+*]|1[.)])[ \t]+\S/;
    const anyListItem = /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;
    const listMarker = /^([-+*]|\d{1,9}[.)])(?:([ \t]+)|$)/;
    const fenceToken = /^(`{3,}|~{3,})(.*)$/;
    const listIndents = [];
    let prevQuoteDepth = 0, inParagraph = false, prevWasAtx = false, prevWasSetext = false, activeListQuoteDepth = -1, emptyListCount = 0;
    for (const [index, line] of lines.entries()) {
        const value = text.slice(line.start, line.end);
        const layout = scanPrefix(value, Number.POSITIVE_INFINITY);
        const isBlank = layout.contentStart === value.length;
        const quoteChanged = index > 0 && layout.quoteDepth !== prevQuoteDepth;
        const paraActive = inParagraph && !quoteChanged;
        let isBreak = index > 0 && (isBlank || prevWasAtx || prevWasSetext || quoteChanged);
        if (isBlank) {
            if (isBreak)
                breakLineStarts.push(line.start);
            if (layout.quoteDepth !== activeListQuoteDepth) {
                listIndents.length = 0;
                activeListQuoteDepth = -1;
            }
            else if (emptyListCount > 0) {
                listIndents.length = Math.max(0, listIndents.length - emptyListCount);
                if (listIndents.length === 0)
                    activeListQuoteDepth = -1;
            }
            emptyListCount = 0;
            prevQuoteDepth = layout.quoteDepth;
            inParagraph = false;
            prevWasAtx = false;
            prevWasSetext = false;
            continue;
        }
        emptyListCount = 0;
        if (layout.quoteDepth !== activeListQuoteDepth) {
            listIndents.length = 0;
            activeListQuoteDepth = -1;
        }
        let keptLen = listIndents.length;
        while (keptLen > 0 && layout.indentCols < listIndents[keptLen - 1])
            keptLen--;
        const poppedList = keptLen < listIndents.length;
        const activeListIndent = keptLen > 0 ? listIndents[keptLen - 1] : 0;
        const relIndent = layout.indentCols - activeListIndent;
        let isAtx = false, isThematic = false, isSetext = false, isListStart = false;
        if (relIndent < 4) {
            const rest = value.slice(layout.contentStart);
            const first = rest[0];
            if (first === '#' && atxHeading.test(rest)) {
                isAtx = true;
                isBreak = true;
            }
            else if ((first === '-' || first === '*' || first === '_') && thematicBreak.test(rest)) {
                isThematic = true;
                isBreak = true;
            }
            else if (!poppedList && paraActive && (first === '=' || first === '-') && setextUnderline.test(rest)) {
                isSetext = true;
                isBreak = true;
            }
            else if ((!paraActive || poppedList) ? anyListItem.test(rest) : listInterrupt.test(rest)) {
                isListStart = true;
                if (index > 0)
                    isBreak = true;
            }
        }
        let matchedList = false, matchedFence = false, canOpenFence = relIndent < 4 && !isAtx && !isThematic && !isSetext;
        let pos = layout.contentStart, curCol = layout.contentCol, curIndent = layout.indentCols;
        let nextInParagraph = paraActive, lineEmptyListCount = 0;
        if (isListStart) {
            listIndents.length = keptLen;
            if (listIndents.length === 0)
                activeListQuoteDepth = -1;
            while (pos < value.length) {
                const restPos = value.slice(pos);
                if (matchedList && thematicBreak.test(restPos))
                    break;
                const listMatch = listMarker.exec(restPos);
                if (!listMatch)
                    break;
                const markerStr = listMatch[1], wsStr = listMatch[2] ?? '';
                if (pos + listMatch[0].length === value.length) {
                    const newListIndent = curIndent + markerStr.length + 1;
                    listIndents.push(newListIndent);
                    activeListQuoteDepth = layout.quoteDepth;
                    matchedList = true;
                    canOpenFence = false;
                    lineEmptyListCount = 1;
                    pos = value.length;
                    break;
                }
                let wsCol = curCol + markerStr.length, afterSpaces = 0;
                for (let k = 0; k < wsStr.length; k++) {
                    if (wsStr[k] === '\t') {
                        const w = 4 - wsCol % 4;
                        afterSpaces += w;
                        wsCol += w;
                    }
                    else {
                        afterSpaces++;
                        wsCol++;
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
        if (canOpenFence) {
            const fenceMatch = fenceToken.exec(value.slice(pos));
            if (fenceMatch) {
                const marker = fenceMatch[1], info = fenceMatch[2];
                if (!(marker[0] === '`' && info.includes('`'))) {
                    if (poppedList && !matchedList) {
                        listIndents.length = keptLen;
                        if (listIndents.length === 0)
                            activeListQuoteDepth = -1;
                    }
                    const fenceListIndent = matchedList ? listIndents[listIndents.length - 1] : activeListIndent;
                    const standalone = !matchedList && activeListIndent === 0 && layout.quoteDepth === 0;
                    openings.set(line.start + pos, { marker, info, line: index, listIndent: fenceListIndent, quoteDepth: layout.quoteDepth, standalone });
                    matchedFence = true;
                }
            }
        }
        if (!matchedList && !matchedFence && (isAtx || isThematic || isSetext || !paraActive)) {
            listIndents.length = keptLen;
            if (listIndents.length === 0)
                activeListQuoteDepth = -1;
        }
        if (isBreak && index > 0)
            breakLineStarts.push(line.start);
        if (isAtx || isThematic || isSetext || matchedFence || lineEmptyListCount > 0) {
            nextInParagraph = false;
        }
        else if (matchedList) {
            if (!canOpenFence) {
                nextInParagraph = false;
            }
            else {
                const tail = value.slice(pos);
                const tf = tail[0];
                if (tf === '#' && atxHeading.test(tail)) {
                    isAtx = true;
                    nextInParagraph = false;
                }
                else if ((tf === '-' || tf === '*' || tf === '_') && thematicBreak.test(tail))
                    nextInParagraph = false;
                else
                    nextInParagraph = true;
            }
        }
        else if (relIndent < 4) {
            nextInParagraph = true;
        }
        emptyListCount = lineEmptyListCount;
        prevQuoteDepth = layout.quoteDepth;
        inParagraph = nextInParagraph;
        prevWasAtx = isAtx;
        prevWasSetext = isSetext;
    }
    const inlineEnds = new Map();
    const inlineSpans = new Map();
    const waiting = new Map();
    const markers = /`+|~{3,}/g;
    let breakCursor = 0;
    for (let token = markers.exec(text); token; token = markers.exec(text)) {
        const raw = token[0], at = token.index;
        // 空行、引用块空行/层级切换、标题、分隔线、Setext 下划线与列表项均结束前一段；行内代码不得跨块配对（保留 HTML 示例安全边界）。
        while (breakCursor < breakLineStarts.length && breakLineStarts[breakCursor] <= at) {
            waiting.clear();
            breakCursor++;
        }
        if (openings.has(at)) {
            waiting.clear();
            continue;
        }
        if (raw[0] !== '`')
            continue;
        const pending = waiting.get(raw.length);
        if (pending)
            for (const opening of pending) {
                inlineEnds.set(opening.at, markers.lastIndex);
                inlineEnds.set(opening.start, markers.lastIndex);
                const span = { start: opening.start, end: markers.lastIndex, width: raw.length };
                inlineSpans.set(opening.at, span);
                inlineSpans.set(opening.start, span);
            }
        waiting.delete(raw.length);
        let slashes = 0;
        for (let index = at - 1; index >= 0 && text[index] === '\\'; index--)
            slashes++;
        const escaped = slashes % 2;
        const width = raw.length - escaped;
        if (width) {
            const starts = waiting.get(width) ?? [];
            starts.push({ at, start: at + escaped });
            waiting.set(width, starts);
        }
    }
    const fenceResults = new Map();
    const unclosedCache = new Map();
    return {
        inlineEnd: at => inlineEnds.get(at) ?? null,
        inlineSpan: at => inlineSpans.get(at) ?? null,
        fence: at => {
            const known = fenceResults.get(at);
            if (known)
                return known;
            const opening = openings.get(at);
            if (!opening)
                return null;
            const cacheKey = opening.quoteDepth + ':' + opening.listIndent + ':' + opening.marker[0];
            const cached = unclosedCache.get(cacheKey);
            if (cached && opening.line >= cached.fromLine && opening.line < cached.untilLine && opening.marker.length >= cached.minLen) {
                const result = { info: opening.info, contentStart: lines[opening.line].next, contentEnd: cached.endPos, end: cached.endPos, closed: false, standalone: opening.standalone };
                fenceResults.set(at, result);
                return result;
            }
            const closeChar = opening.marker[0], closeMinLen = opening.marker.length;
            let endPos = text.length, untilLine = lines.length;
            for (let index = opening.line + 1; index < lines.length; index++) {
                const line = lines[index];
                const value = text.slice(line.start, line.end);
                const scanned = scanPrefix(value, opening.quoteDepth);
                if (scanned.quoteDepth < opening.quoteDepth) {
                    endPos = line.start;
                    untilLine = index;
                    break;
                }
                // 不因较浅缩进行提前终止列表围栏：防止伪闭符或示例 HTML 行把列表内代码块提升成可执行卡面。
                if (scanned.indentCols >= opening.listIndent && scanned.indentCols <= opening.listIndent + 3) {
                    let pos = scanned.contentStart, run = 0;
                    while (pos < value.length && value[pos] === closeChar) {
                        run++;
                        pos++;
                    }
                    if (run >= closeMinLen) {
                        while (pos < value.length && (value[pos] === ' ' || value[pos] === '\t'))
                            pos++;
                        if (pos === value.length) {
                            const result = { info: opening.info, contentStart: lines[opening.line].next,
                                contentEnd: line.start, end: line.next, closed: true, standalone: opening.standalone };
                            fenceResults.set(at, result);
                            return result;
                        }
                    }
                }
            }
            if (!cached || opening.line >= cached.untilLine || untilLine > cached.untilLine || (untilLine === cached.untilLine && (opening.marker.length < cached.minLen || (opening.marker.length === cached.minLen && opening.line < cached.fromLine)))) {
                unclosedCache.set(cacheKey, { fromLine: opening.line, minLen: opening.marker.length, untilLine, endPos });
            }
            const result = { info: opening.info, contentStart: lines[opening.line].next, contentEnd: endPos, end: endPos, closed: false, standalone: opening.standalone };
            fenceResults.set(at, result);
            return result;
        },
    };
}
function hasTableCodeIndent(line) {
    let cols = 0;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === ' ')
            cols += 1;
        else if (ch === '\t')
            cols += 4 - (cols % 4);
        else
            break;
        if (cols >= 4)
            return true;
    }
    return false;
}
function splitGfmTableCells(content) {
    const trimmed = content.trim();
    if (!trimmed || !trimmed.includes('|'))
        return null;
    const pipeIndices = [];
    let slashes = 0;
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === '\\') {
            slashes++;
            continue;
        }
        if (ch === '|' && slashes % 2 === 0)
            pipeIndices.push(i);
        slashes = 0;
    }
    if (pipeIndices.length === 0)
        return null;
    const start = pipeIndices[0] === 0 ? 1 : 0;
    const lastPipe = pipeIndices[pipeIndices.length - 1];
    const end = lastPipe === trimmed.length - 1 && lastPipe >= start ? trimmed.length - 1 : trimmed.length;
    const cells = [];
    let cellStart = start;
    for (const pipe of pipeIndices) {
        if (pipe < start || pipe >= end)
            continue;
        cells.push(trimmed.slice(cellStart, pipe).trim());
        cellStart = pipe + 1;
    }
    cells.push(trimmed.slice(cellStart, end).trim());
    return cells;
}
/**
 * 识别文本中属于 GFM 表格的行号（0 基），跳过围栏代码块。
 * 放在 `markdownCodeScanner` 之外以保持扫描器本体无外部闭包依赖。
 */
export function findGfmTableLines(text, code) {
    const tableLines = new Set();
    if (!text.includes('|') || !text.includes('-'))
        return tableLines;
    const lines = [];
    const lineBreak = /\r?\n/g;
    let start = 0;
    for (let match = lineBreak.exec(text); match; match = lineBreak.exec(text)) {
        lines.push({ start, end: match.index, next: lineBreak.lastIndex });
        start = lineBreak.lastIndex;
    }
    lines.push({ start, end: text.length, next: text.length });
    if (lines.length < 2)
        return tableLines;
    const scanner = code ?? markdownCodeScanner(text);
    const inFence = new Set();
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const value = text.slice(line.start, line.end);
        const opening = /^([^`~\r\n]*)(`{3,}|~{3,})/.exec(value);
        if (!opening)
            continue;
        const fence = scanner.fence(line.start + opening[1].length);
        if (!fence)
            continue;
        let j = i;
        while (j < lines.length && lines[j].start < fence.end) {
            inFence.add(j);
            j++;
        }
        i = Math.max(i, j - 1);
    }
    const stripQuote = (value) => {
        // 这里只读引用前缀。按 LF/CRLF 切出的单元格仍可能含孤立 CR、U+2028 或 U+2029。
        const prefix = /^(?: {0,3}>[ \t]?)+/.exec(value)?.[0];
        if (!prefix)
            return { depth: 0, content: value };
        return { depth: prefix.match(/>/g)?.length ?? 0, content: value.slice(prefix.length) };
    };
    for (let i = 0; i < lines.length - 1; i++) {
        if (inFence.has(i) || inFence.has(i + 1))
            continue;
        const head = stripQuote(text.slice(lines[i].start, lines[i].end));
        const delim = stripQuote(text.slice(lines[i + 1].start, lines[i + 1].end));
        if (head.depth !== delim.depth)
            continue;
        if (hasTableCodeIndent(head.content) || hasTableCodeIndent(delim.content))
            continue;
        const delimCells = splitGfmTableCells(delim.content);
        if (!delimCells || delimCells.length === 0 || !delimCells.every(cell => /^:?-{1,}:?$/.test(cell)))
            continue;
        const headCells = splitGfmTableCells(head.content);
        if (!headCells || headCells.length !== delimCells.length)
            continue;
        tableLines.add(i);
        tableLines.add(i + 1);
        let j = i + 2;
        while (j < lines.length && !inFence.has(j)) {
            const row = stripQuote(text.slice(lines[j].start, lines[j].end));
            if (row.depth !== head.depth || hasTableCodeIndent(row.content))
                break;
            const trimmed = row.content.trim();
            if (!trimmed || /^#{1,6}(?:[ \t]|$)/.test(trimmed))
                break;
            if (splitGfmTableCells(row.content) === null)
                break;
            tableLines.add(j);
            j++;
        }
        i = j - 1;
    }
    return tableLines;
}
