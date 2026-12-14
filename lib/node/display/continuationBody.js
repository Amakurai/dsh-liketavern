/** 只读定位续写的正文边界。优先使用提交时记录的切片，兼容仅有完整文本和装饰片段的旧快照。 */
import { hasFragmentHtml } from '../templateDisplay.js';
import { collectCrossPartCustomTags, stripDisplayMeta, stripDisplayOpaqueMeta } from '../../core/displaySanitize.js';
import { splitTemplateDisplay } from '../../core/templateDisplay.js';
import { expandIdentityMacros } from '../../core/macros.js';
function isTitledHtmlPart(part) {
    return part !== undefined && part.kind === 'html' && part.title !== undefined;
}
function sameTemplatePart(a, b) {
    if (a.kind !== b.kind || a.text !== b.text)
        return false;
    return (a.kind === 'html' ? a.title : undefined) === (b.kind === 'html' ? b.title : undefined);
}
function normalizeFormattedComparison(text) {
    // 链接剥离排除嵌套 `[` / `(` 防止恶意重复前缀引发二次回溯；两趟展开兼容单层图片链接。
    let normalized = text
        .replace(/^[ \t]*(?:`{3,}|~{3,})[^\r\n]*$/gm, '')
        .replace(/!?\[([^\]\[\r\n]*)\]\([^)(\r\n]*\)/g, '$1');
    if (normalized.includes('](')) {
        normalized = normalized.replace(/!?\[([^\]\[\r\n]*)\]\([^)(\r\n]*\)/g, '$1');
    }
    return normalized
        .replace(/<[^<>]*>/g, ' ')
        .replace(/&(?:quot|#34);/gi, '"')
        .replace(/&(?:#39|apos);/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&')
        .replace(/^[ \t>]*(?:-[ \t]*-[ \t]*-[-\t ]*|_[ \t]*_[ \t]*_[_\t ]*|\*[ \t]*\*[ \t]*\*[*\t ]*)$/gm, '')
        .replace(/^[ \t>]*(?:#{1,6}[ \t]+|(?:[-*+]|\d{1,9}[.)])[ \t]+)/gm, '')
        .replace(/[*_~`]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}
function partMatchesBodyExpected(actual, expected) {
    if (sameTemplatePart(actual, expected))
        return true;
    if (expected.kind !== 'markdown' || actual.kind !== 'html' || actual.title !== undefined)
        return false;
    if (!hasFragmentHtml(expected.text))
        return false;
    const expectedNorm = normalizeFormattedComparison(expected.text);
    if (!expectedNorm)
        return normalizeFormattedComparison(actual.text) === '' && actual.text.trim().length > 0;
    return normalizeFormattedComparison(actual.text) === expectedNorm;
}
function partMatchesDecorationExpected(actual, expected) {
    if (sameTemplatePart(actual, expected))
        return true;
    if (actual.kind !== 'html')
        return false;
    if (expected.kind === 'html') {
        return actual.title !== undefined && actual.text === expected.text;
    }
    if (actual.title !== undefined && actual.text.trim() === expected.text.trim())
        return true;
    const expectedNorm = normalizeFormattedComparison(expected.text);
    if (!expectedNorm)
        return normalizeFormattedComparison(actual.text) === '' && actual.text.trim().length > 0;
    return normalizeFormattedComparison(actual.text) === expectedNorm;
}
function hasStrippedDisplayMetaTags(rawClean) {
    if (!rawClean.includes('<'))
        return false;
    let rawParts;
    try {
        rawParts = splitTemplateDisplay(rawClean, true);
    }
    catch {
        return false;
    }
    const mdTexts = rawParts
        .filter((part) => part.kind === 'markdown')
        .map(part => part.text);
    if (mdTexts.length === 0)
        return false;
    const cross = collectCrossPartCustomTags(mdTexts);
    const metaOptions = cross.extraLowerPaired || cross.extraRawPaired || cross.preservedCustomElements
        ? {
            extraLowerPaired: cross.extraLowerPaired,
            extraRawPaired: cross.extraRawPaired,
            preservedCustomElements: cross.preservedCustomElements,
        }
        : undefined;
    return mdTexts.some(chunk => {
        const cleaned = stripDisplayMeta(chunk, cross.extraCustomTags, metaOptions);
        return chunk.replace(/\s+/g, '') !== cleaned.replace(/\s+/g, '');
    });
}
const MAX_BOUNDED_OCCURRENCES_PER_SIDE = 8;
function findLineBoundedOccurrences(haystack, needle) {
    if (!needle || needle.length > haystack.length)
        return [];
    const matches = [];
    const seen = new Set();
    const isLineBounded = (start, end) => (start === 0 || haystack[start - 1] === '\n') && (end === haystack.length || haystack[end] === '\n');
    let from = 0;
    while (from <= haystack.length - needle.length && matches.length < MAX_BOUNDED_OCCURRENCES_PER_SIDE) {
        const start = haystack.indexOf(needle, from);
        if (start < 0)
            break;
        const end = start + needle.length;
        if (isLineBounded(start, end)) {
            seen.add(start);
            matches.push({ start, end });
        }
        from = start + 1;
    }
    if (matches.length >= MAX_BOUNDED_OCCURRENCES_PER_SIDE) {
        const tailMatches = [];
        let to = haystack.length - needle.length;
        while (to >= 0 && tailMatches.length < MAX_BOUNDED_OCCURRENCES_PER_SIDE) {
            const start = haystack.lastIndexOf(needle, to);
            if (start < 0)
                break;
            const end = start + needle.length;
            if (isLineBounded(start, end) && !seen.has(start)) {
                seen.add(start);
                tailMatches.push({ start, end });
            }
            to = start - 1;
        }
        tailMatches.reverse();
        matches.push(...tailMatches);
    }
    return matches;
}
function safeSplitParts(text) {
    if (!text.trim())
        return [];
    try {
        return splitTemplateDisplay(text);
    }
    catch {
        return null;
    }
}
function matchPartsPrefix(parts, expected, endLimit) {
    if (expected.length === 0)
        return 0;
    let pIdx = 0;
    let eIdx = 0;
    while (eIdx < expected.length) {
        if (pIdx >= endLimit)
            return null;
        const actual = parts[pIdx];
        const exp = expected[eIdx];
        if (partMatchesDecorationExpected(actual, exp)) {
            pIdx++;
            eIdx++;
            continue;
        }
        // 带标题 `@@iframe` 可能包住多个块级 HTML/Markdown，单张实际卡片覆盖连续多个预期片段。
        if (isTitledHtmlPart(actual)) {
            const actualNorm = normalizeFormattedComparison(actual.text);
            let joinedRaw = exp.text;
            let matchedMulti = false;
            for (let endE = eIdx + 1; endE < expected.length; endE++) {
                joinedRaw += `\n${expected[endE].text}`;
                if (joinedRaw === actual.text
                    || (actualNorm.length > 0 && normalizeFormattedComparison(joinedRaw) === actualNorm)) {
                    pIdx++;
                    eIdx = endE + 1;
                    matchedMulti = true;
                    break;
                }
            }
            if (matchedMulti)
                continue;
        }
        // 相邻多条 HTML 装饰（如 `@@iframe` 与裸 `<div>`）在 `beforeText` 中合并为单张预期 HTML 卡片，但在 `parts` 中保持分拆。
        if (exp.kind === 'html' && actual.kind === 'html') {
            let acc = actual.text;
            let endP = pIdx + 1;
            while (endP < endLimit && acc.length < exp.text.length && exp.text.startsWith(acc)) {
                const next = parts[endP];
                if (next.kind !== 'html')
                    break;
                acc = `${acc}\n${next.text}`;
                endP++;
                if (acc === exp.text)
                    break;
            }
            if (acc === exp.text) {
                pIdx = endP;
                eIdx++;
                continue;
            }
        }
        // 连续多条 `@@message_formatting` 纯 Markdown 装饰在 `beforeText` 中合并为单段，但在 `parts` 中分拆为多段 HTML。
        if (exp.kind === 'markdown' && actual.kind === 'html') {
            const expectedNorm = normalizeFormattedComparison(exp.text);
            if (expectedNorm.length > 0) {
                let acc = normalizeFormattedComparison(actual.text);
                let endP = pIdx + 1;
                while (endP < endLimit && acc.length < expectedNorm.length && expectedNorm.startsWith(acc)) {
                    const next = parts[endP];
                    if (next.kind !== 'html')
                        break;
                    const nextNorm = normalizeFormattedComparison(next.text);
                    if (nextNorm)
                        acc = acc ? `${acc} ${nextNorm}` : nextNorm;
                    endP++;
                    if (acc === expectedNorm)
                        break;
                }
                if (acc === expectedNorm) {
                    pIdx = endP;
                    eIdx++;
                    continue;
                }
            }
        }
        return null;
    }
    return pIdx;
}
function matchPartsSuffix(parts, expected, startLimit) {
    if (expected.length === 0)
        return parts.length;
    let pIdx = parts.length - 1;
    let eIdx = expected.length - 1;
    while (eIdx >= 0) {
        if (pIdx < startLimit)
            return null;
        const actual = parts[pIdx];
        const exp = expected[eIdx];
        if (partMatchesDecorationExpected(actual, exp)) {
            pIdx--;
            eIdx--;
            continue;
        }
        if (isTitledHtmlPart(actual)) {
            const actualNorm = normalizeFormattedComparison(actual.text);
            let joinedRaw = exp.text;
            let matchedMulti = false;
            for (let startE = eIdx - 1; startE >= 0; startE--) {
                joinedRaw = `${expected[startE].text}\n${joinedRaw}`;
                if (joinedRaw === actual.text
                    || (actualNorm.length > 0 && normalizeFormattedComparison(joinedRaw) === actualNorm)) {
                    pIdx--;
                    eIdx = startE - 1;
                    matchedMulti = true;
                    break;
                }
            }
            if (matchedMulti)
                continue;
        }
        if (exp.kind === 'html' && actual.kind === 'html') {
            let acc = actual.text;
            let startP = pIdx - 1;
            while (startP >= startLimit && acc.length < exp.text.length && exp.text.endsWith(acc)) {
                const prev = parts[startP];
                if (prev.kind !== 'html')
                    break;
                acc = `${prev.text}\n${acc}`;
                startP--;
                if (acc === exp.text)
                    break;
            }
            if (acc === exp.text) {
                pIdx = startP;
                eIdx--;
                continue;
            }
        }
        if (exp.kind === 'markdown' && actual.kind === 'html') {
            const expectedNorm = normalizeFormattedComparison(exp.text);
            if (expectedNorm.length > 0) {
                let acc = normalizeFormattedComparison(actual.text);
                let startP = pIdx - 1;
                while (startP >= startLimit && acc.length < expectedNorm.length && expectedNorm.endsWith(acc)) {
                    const prev = parts[startP];
                    if (prev.kind !== 'html')
                        break;
                    const prevNorm = normalizeFormattedComparison(prev.text);
                    if (prevNorm)
                        acc = acc ? `${prevNorm} ${acc}` : prevNorm;
                    startP--;
                    if (acc === expectedNorm)
                        break;
                }
                if (acc === expectedNorm) {
                    pIdx = startP;
                    eIdx--;
                    continue;
                }
            }
        }
        return null;
    }
    return pIdx + 1;
}
/**
 * 在续写展示中把 `[RENDER:BEFORE]` / `[RENDER:AFTER]`（含带标题 iframe 与格式化片段）与本轮正文剥离，
 * 避免前轮未闭合 `<details>` / 代码围栏吞并前置装饰，或回退 `splitTemplateDisplay` 抹掉后置标题与格式。
 */
export function isolateContinuationBody(rawExpanded, cachedText, expandedParts, rawCachedText, persistedBodySlice, names) {
    // 0. 优先使用提交时落盘的精确正文切片（先按原始未宏展开偏移切分，再逐片展开身份宏，不受宏长度变化或 EJS 求值影响）。
    if (persistedBodySlice && rawCachedText !== undefined && names) {
        const { beforeParts: beforeCount, afterParts: afterCount, bodyStart, bodyEnd } = persistedBodySlice;
        const partsValid = beforeCount + afterCount <= expandedParts.length;
        const boundsValid = bodyStart <= bodyEnd
            && bodyEnd <= rawCachedText.length
            && (bodyStart === 0 || rawCachedText[bodyStart - 1] === '\n')
            && (bodyEnd === rawCachedText.length || rawCachedText[bodyEnd] === '\n');
        if (partsValid && boundsValid) {
            const beforeRaw = bodyStart === 0 ? '' : rawCachedText.slice(0, bodyStart - 1);
            const bodyRaw = rawCachedText.slice(bodyStart, bodyEnd);
            const afterRaw = bodyEnd === rawCachedText.length ? '' : rawCachedText.slice(bodyEnd + 1);
            const separateRawOpaque = [];
            if (bodyStart > 0)
                separateRawOpaque.push(stripDisplayOpaqueMeta(beforeRaw));
            separateRawOpaque.push(stripDisplayOpaqueMeta(bodyRaw));
            if (bodyEnd < rawCachedText.length)
                separateRawOpaque.push(stripDisplayOpaqueMeta(afterRaw));
            if (stripDisplayOpaqueMeta(rawCachedText) === separateRawOpaque.join('\n')) {
                return {
                    beforeParts: expandedParts.slice(0, beforeCount),
                    bodyText: expandIdentityMacros(bodyRaw, names),
                    afterParts: afterCount > 0 ? expandedParts.slice(expandedParts.length - afterCount) : [],
                    beforeText: expandIdentityMacros(beforeRaw, names),
                    afterText: expandIdentityMacros(afterRaw, names),
                };
            }
        }
    }
    if (cachedText === rawExpanded) {
        return { beforeParts: [], bodyText: cachedText, afterParts: [], beforeText: '', afterText: '' };
    }
    // 1. 非 EJS / 未被模板正文正则改写时，`cachedText` 由 `[...BEFORE, rawExpanded, ...AFTER].join('\n')` 组成。
    const occurrences = findLineBoundedOccurrences(cachedText, rawExpanded);
    if (occurrences.length > 0) {
        const cachedOpaque = stripDisplayOpaqueMeta(cachedText);
        const rawOpaque = stripDisplayOpaqueMeta(rawExpanded);
        const expectedBody = safeSplitParts(rawExpanded);
        let fallbackSlice = null;
        for (const { start, end } of occurrences) {
            const beforeText = start === 0 ? '' : cachedText.slice(0, start - 1);
            const afterText = end === cachedText.length ? '' : cachedText.slice(end + 1);
            // 跨来源机读边界（如 BEFORE 开启 `<think>` 覆盖正文或 AFTER 闭合）绝不拆分。
            const opaquePieces = [];
            if (beforeText.length > 0)
                opaquePieces.push(stripDisplayOpaqueMeta(beforeText));
            if (rawExpanded.length > 0)
                opaquePieces.push(rawOpaque);
            if (afterText.length > 0)
                opaquePieces.push(stripDisplayOpaqueMeta(afterText));
            if (cachedOpaque !== opaquePieces.join('\n'))
                continue;
            let expectedBeforeCache;
            let expectedAfterCache;
            const getExpectedBefore = () => {
                if (expectedBeforeCache === undefined)
                    expectedBeforeCache = safeSplitParts(beforeText);
                return expectedBeforeCache;
            };
            const getExpectedAfter = () => {
                if (expectedAfterCache === undefined)
                    expectedAfterCache = safeSplitParts(afterText);
                return expectedAfterCache;
            };
            if (expectedBody && expectedBody.length > 0) {
                const maxI = expandedParts.length - expectedBody.length;
                const candidates = [];
                for (let i = 0; i <= maxI; i++) {
                    if (!beforeText && i !== 0)
                        continue;
                    if (!afterText && i + expectedBody.length !== expandedParts.length)
                        continue;
                    let matched = true;
                    for (let j = 0; j < expectedBody.length; j++) {
                        const actual = expandedParts[i + j];
                        if ((actual.kind === 'html' && actual.title !== undefined) || !partMatchesBodyExpected(actual, expectedBody[j])) {
                            matched = false;
                            break;
                        }
                    }
                    if (matched)
                        candidates.push(i);
                }
                if (candidates.length > 0) {
                    let chosen = candidates[0];
                    if (candidates.length > 1) {
                        const expectedBefore = getExpectedBefore();
                        const expectedAfter = getExpectedAfter();
                        const scored = candidates.find(i => {
                            const beforeOk = !beforeText || (expectedBefore !== null && expectedBefore.length > 0 ? i >= expectedBefore.length : i > 0);
                            const afterOk = !afterText || (expectedAfter !== null && expectedAfter.length > 0 ? i + expectedBody.length + expectedAfter.length <= expandedParts.length : i + expectedBody.length < expandedParts.length);
                            return beforeOk && afterOk;
                        });
                        if (scored !== undefined)
                            chosen = scored;
                    }
                    return {
                        beforeParts: expandedParts.slice(0, chosen),
                        bodyText: rawExpanded,
                        afterParts: expandedParts.slice(chosen + expectedBody.length),
                        beforeText,
                        afterText,
                    };
                }
            }
            // 若正文含内联 HTML 经 `formatMessage` 改写，从两侧按全量覆盖依次匹配混合（带标题/无标题/格式化）前后置装饰。
            const expectedBefore = getExpectedBefore();
            const expectedAfter = getExpectedAfter();
            let prefixEnd = 0;
            let beforeMatched = !beforeText;
            if (beforeText) {
                if (expectedBefore && expectedBefore.length > 0) {
                    const matchedPrefix = matchPartsPrefix(expandedParts, expectedBefore, expandedParts.length);
                    if (matchedPrefix !== null) {
                        prefixEnd = matchedPrefix;
                        beforeMatched = true;
                    }
                }
                else if (expectedBefore !== null && expectedBefore.length === 0) {
                    beforeMatched = true;
                }
            }
            let suffixStart = expandedParts.length;
            let afterMatched = !afterText;
            if (afterText) {
                if (expectedAfter && expectedAfter.length > 0) {
                    const matchedSuffix = matchPartsSuffix(expandedParts, expectedAfter, prefixEnd);
                    if (matchedSuffix !== null) {
                        suffixStart = matchedSuffix;
                        afterMatched = true;
                    }
                }
                else if (expectedAfter !== null && expectedAfter.length === 0) {
                    afterMatched = true;
                }
            }
            if (beforeMatched && afterMatched && prefixEnd <= suffixStart) {
                fallbackSlice ??= {
                    beforeParts: expandedParts.slice(0, prefixEnd),
                    bodyText: rawExpanded,
                    afterParts: expandedParts.slice(suffixStart),
                    beforeText,
                    afterText,
                };
            }
        }
        if (fallbackSlice)
            return fallbackSlice;
    }
    // 2. EJS 正文回退：至少保护两侧带 `title` 的 `@@iframe` 前后置卡面（正文永远不会产生 `title`）。
    let prefixEnd = 0;
    while (prefixEnd < expandedParts.length && isTitledHtmlPart(expandedParts[prefixEnd])) {
        prefixEnd++;
    }
    let suffixStart = expandedParts.length;
    while (suffixStart > prefixEnd && isTitledHtmlPart(expandedParts[suffixStart - 1])) {
        suffixStart--;
    }
    if (prefixEnd === 0 && suffixStart === expandedParts.length) {
        return { beforeParts: [], bodyText: cachedText, afterParts: [], beforeText: '', afterText: '' };
    }
    const beforeParts = expandedParts.slice(0, prefixEnd);
    const middleParts = expandedParts.slice(prefixEnd, suffixStart);
    const afterParts = expandedParts.slice(suffixStart);
    let remaining = cachedText;
    const strippedBefore = [];
    let exactTextMatch = true;
    for (const part of beforeParts) {
        if (remaining === part.text) {
            strippedBefore.push(part.text);
            remaining = '';
        }
        else if (remaining.startsWith(`${part.text}\n`)) {
            strippedBefore.push(part.text);
            remaining = remaining.slice(part.text.length + 1);
        }
        else {
            exactTextMatch = false;
            break;
        }
    }
    const strippedAfter = [];
    if (exactTextMatch) {
        for (let i = afterParts.length - 1; i >= 0; i--) {
            const part = afterParts[i];
            if (remaining === part.text) {
                strippedAfter.unshift(part.text);
                remaining = '';
            }
            else if (remaining.endsWith(`\n${part.text}`)) {
                strippedAfter.unshift(part.text);
                remaining = remaining.slice(0, remaining.length - part.text.length - 1);
            }
            else {
                exactTextMatch = false;
                break;
            }
        }
    }
    // 当无法精确从 `cachedText` 扣出前后置文本（如 `@@iframe` 搭配 `@@message_formatting`）且原文含机读标签时，
    // 退回未拆分文本以保留跨轮 `</think>` 闭合/隐私边界。
    if (!exactTextMatch && stripDisplayOpaqueMeta(cachedText) !== cachedText) {
        return { beforeParts: [], bodyText: cachedText, afterParts: [], beforeText: '', afterText: '' };
    }
    const beforeText = exactTextMatch ? strippedBefore.join('\n') : beforeParts.map(part => part.text).join('\n');
    const afterText = exactTextMatch ? strippedAfter.join('\n') : afterParts.map(part => part.text).join('\n');
    const bodyText = exactTextMatch ? remaining : middleParts.map(part => part.text).join('\n');
    if (exactTextMatch) {
        const separateOpaque = [beforeText, bodyText, afterText]
            .filter(piece => piece.length > 0)
            .map(piece => stripDisplayOpaqueMeta(piece))
            .join('\n');
        if (stripDisplayOpaqueMeta(cachedText) !== separateOpaque) {
            return { beforeParts: [], bodyText: cachedText, afterParts: [], beforeText: '', afterText: '' };
        }
    }
    return { beforeParts, bodyText, afterParts, beforeText, afterText };
}
/** 仅当原文与提交片段可逐一核对，才为展示正则还原被剥离的伪标签，装饰片段不参与匹配。 */
export function restoreBodyTags(slice, parts) {
    const bodyParts = parts.slice(slice.beforeParts.length, parts.length - slice.afterParts.length);
    const raw = stripDisplayOpaqueMeta(slice.bodyText);
    if (!raw.includes('<') || slice.beforeParts.length + 1 + slice.afterParts.length > 257
        || bodyParts.some(part => isTitledHtmlPart(part)))
        return parts;
    const reparsed = safeSplitParts(raw);
    if (!reparsed || reparsed.length !== bodyParts.length
        || !reparsed.every((part, idx) => sameTemplatePart(part, bodyParts[idx]))
        || !hasStrippedDisplayMetaTags(raw))
        return parts;
    return [...slice.beforeParts, { kind: 'markdown', text: raw }, ...slice.afterParts];
}
