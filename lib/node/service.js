import { needsMvuStatusPlaceholder, MVU_STATUS_PLACEHOLDER } from '../core/mvuStatusDisplay.js';
import { SessionPersistenceNotFoundError } from '@deepseek-ai/dsh-session-persistence';
import { sessionModelRoute } from './modelRoute.js';
import { PRESET_ADAPTER_SOURCE_PROVIDER } from './presetAdapter.js';
import { measureStaleTurnContext } from './turnContextDiagnostics.js';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { estimateTokens } from '../core/tokenize.js';
import { inspectCharacterCompatibility } from '../core/characterCompatibility.js';
import { isolated } from './isolated.js';
import { collectDisplayRegexDiagnostics, hasFragmentHtml, presentTemplateDisplayResult } from './templateDisplay.js';
import { hasApplicableOrMalformedRegex, hasDepthScopedRegex } from '../core/regex.js';
import { collectCrossPartCustomTags, hideIncompleteHtml, presentRenderedOutput, stripDisplayMeta, stripDisplayOpaqueMeta } from '../core/displaySanitize.js';
import { isPlainDetailsHtml } from '../core/plainDetails.js';
import { cardCssAffectsPlainDetails, enhancePartsForCardCss } from '../core/cardCss.js';
import { disableInteractiveParts, sanitizeTemplateDisplayParts, splitTemplateDisplay, TEMPLATE_DISPLAY_PARTS_VERSION } from '../core/templateDisplay.js';
import { expandIdentityMacros } from '../core/macros.js';
import { chatPickSeed } from '../core/binding.js';
import { DEFAULT_USER_NAME } from '../core/persona.js';
import { activeGreetingIndex, cardGreetingVariants, isTavernGreetingEvent } from '../core/greetingLog.js';
import { isGreetingHtmlMode, sanitizeGreetingForPrompt } from '../core/greetingSanitize.js';
import { exportLorebook, mergeDeltasForExport, parseLorebook } from '../state/lorebook.js';
import { parseStoredPreset, parseStPreset } from '../state/presetStore.js';
import { rebuildIndex } from '../state/workspace.js';
import { assertBindingFileIdentity, parseSessionBinding } from './bindings.js';
import { writeHostForkSkipped } from './hostForkAdoption.js';
import { MAX_CARD_PNG_BASE64_CHARS, MAX_CARD_PNG_BYTES } from '../core/cardLimits.js';
import { parseJsonCard, parsePngCard } from '../state/card.js';
import { characterEditRevision, jsonEditRevision, personaEditRevision, presetEditRevision, regexEditRevision } from '../state/characterRevision.js';
import { FloorError, continueFloor, discardHostForkAdoptionPlan, editAssistantMessage, editUserMessage, enterGreetingConversation, getFloorActionStates, getFloorAssistantMessage, getFloorSiblings, getFloorUserMessage, getGreetingSwipe, recoverFailedTurn, regenerate, rollbackToFloor, swipeGreeting } from './floors.js';
import { impersonate } from './impersonate.js';
import { CHAT_BOOK_CORRUPT_MESSAGE, loadBoundLoreEntries, runTavernPipeline } from './pipeline.js';
import { hasEjs } from '../core/template.js';
import { templateCardData } from '../core/templateAssets.js';
import { characterPromptName } from '../core/characterData.js';
import { loadTemplateMetadata, loadTemplateOutputs, templateTextHash } from '../state/template.js';
import { loadGreetingDisplaySafe, matchesGreetingDisplay } from '../state/greetingDisplay.js';
import { loadTemplateAvatars } from './templateAvatar.js';
import { sessionCacheUsage } from './requestDiagnostics.js';
import { hasNativeMvuEntry } from '../core/cardScript.js';
import { displayAssistantDepthAt, displaySessionEventAt, displaySessionHasUserMessage, readDisplaySessionEvents } from './sessionEvents.js';
import { continuationDisplaySources, continuationDisplayText } from '../core/continuationDisplay.js';
import { getHelperWorldbookContext, helperWorldbookOperation, rebindHelperWorldbooks } from './helperWorldbook.js';
import { editHelperMessages } from './helperChatEdits.js';
import { getHelperSnapshot, commitHelperVariables, getHelperScriptBundle, loadHelperDisplaySet, sessionHelperLibraries } from './helperRuntime.js';
import { helperSnapshotAt } from '../core/helperRuntime.js';
import { prepareHelperMvuJob, commitHelperMvuJob } from './helperMvu.js';
import { runHelperMvuEnable } from './helperMvuLifecycle.js';
import { abandonHelperMvu } from './helperMvuAbandon.js';
import { enableHelperMvu } from './helperMvuEnable.js';
import { getHelperEventState } from './helperEventState.js';
import { openHelperFrame, closeHelperFrame, helperFrameWriteGuard } from './helperFrameLease.js';
import { CharacterArchivedError } from './state.js';
import { deleteEditorDraft, getEditorDraft, saveEditorDraft } from './editorDrafts.js';
import { createPluginAboutReader } from './pluginAbout.js';
import { optionalService } from './hostCompat.js';
import { withWorkspaceLock } from '../state/workspaceLock.js';
import { snapshotSessionArchive } from './sessionArchiveSnapshot.js';
import { importSessionArchive } from './sessionArchiveImport.js';
/** 头像缓存条数上限：卡删除/再导入会产生新 cardId，旧条目无人主动清，超上限淘汰最旧（只多一次重读，无正确性影响）。 */
const AVATAR_CACHE_MAX = 32;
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
function isolateContinuationBody(rawExpanded, cachedText, expandedParts, rawCachedText, persistedBodySlice, names) {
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
export class TavernService extends TypertRemoteService {
    state;
    settingsScope;
    constructor(ctx, 
    /** 运行时中枢（agent 面插件经 ctx.tavern 访问）。 */
    state, settingsScope) {
        super(ctx, 'tavern');
        this.state = state;
        this.settingsScope = settingsScope;
    }
    async listSessionImportWorkspaces(_request) {
        const registry = this.ctx.get('workspaceRegistry');
        if (!registry)
            throw new Error('宿主工作区服务不可用');
        return { items: registry.list().map(({ id, title }) => ({ id, title })) };
    }
    async exportSessionArchive(request) {
        return { archive: await snapshotSessionArchive(this.ctx, this.state, request.sessionId) };
    }
    async importSessionArchive(request) {
        let input;
        try {
            input = JSON.parse(request.archiveJson);
        }
        catch {
            throw new Error('会话迁移文件不是有效的 JSON');
        }
        return importSessionArchive(this.ctx, this.state, input, request.workspaceId);
    }
    /**
     * 头像 dataURL 进程内缓存：getAvatar 每次调用都全文读盘 + Base64 编码整图，
     * 与会话头/英雄区的渲染频率不匹配。指纹用 WorkspaceFs.stat('card.png') 的
     * mtimeMs+size——与 state.ts 卡级正则指纹缓存同一思路：一次 stat 不读数据，
     * 且能捕获绕开写方法直写磁盘的路径（WAL 回滚 / 外部换图）。
     */
    avatarCache = new Map();
    // ── 未提交的编辑器草稿 ────────────────────────────────────────────────────
    async getEditorDraft(request) {
        return { draft: await getEditorDraft(this.state.paths.root, request.owner, request.key) };
    }
    async saveEditorDraft(request) {
        await saveEditorDraft(this.state.paths.root, request.owner, request.key, request.value);
        return { saved: true };
    }
    async deleteEditorDraft(request) {
        await deleteEditorDraft(this.state.paths.root, request.owner, request.key);
        return { deleted: true };
    }
    // ── 设置 ─────────────────────────────────────────────────────────────────
    getSettings(_request) {
        return { settings: this.settingsScope.get() };
    }
    async updateSettings(request) {
        if (!request.patch || typeof request.patch !== 'object' || Array.isArray(request.patch))
            throw new FloorError('invalid-settings', '设置补丁必须是对象');
        await this.settingsScope.update(request.patch);
        return { settings: this.settingsScope.get() };
    }
    // ── 角色 ─────────────────────────────────────────────────────────────────
    async listCharacters(_request) {
        return { items: await this.state.listCharacters() };
    }
    async listArchivedCharacters(_request) {
        return { items: await this.state.listArchivedCharacters() };
    }
    async archiveCharacter(request) {
        await this.state.archiveCharacter(request.cardId);
        return { archived: true };
    }
    async restoreCharacter(request) {
        await this.state.restoreCharacter(request.cardId);
        return { restored: true };
    }
    /** JSON 卡上传上限（与 state/card 的 8M UTF-16 码元紧凑 JSON 对应最多 24 MiB UTF-8），阻止解码/parse 前分配超大载荷。 */
    static MAX_CARD_JSON_UPLOAD_BYTES = 24 * 1024 * 1024;
    static MAX_CARD_JSON_UPLOAD_BASE64_CHARS = Math.ceil((24 * 1024 * 1024) / 3) * 4;
    /** 读取前端之外的调用也先守住 PNG/JSON 编码体积；不能等 Buffer 分配或 JSON.parse 完成后才拒绝。 */
    decodeCharacterUpload(request) {
        if (/\.png$/i.test(request.name)) {
            if (request.dataBase64.length > MAX_CARD_PNG_BASE64_CHARS) {
                throw new FloorError('invalid-card', `PNG 角色卡超过大小上限（${MAX_CARD_PNG_BYTES / 1024 / 1024}MiB）`);
            }
            return Buffer.from(request.dataBase64, 'base64');
        }
        if (request.dataBase64.length > TavernService.MAX_CARD_JSON_UPLOAD_BASE64_CHARS) {
            throw new FloorError('invalid-card', `JSON 角色卡超过大小上限（${TavernService.MAX_CARD_JSON_UPLOAD_BYTES / 1024 / 1024}MiB）`);
        }
        const bytes = Buffer.from(request.dataBase64, 'base64');
        if (bytes.byteLength > TavernService.MAX_CARD_JSON_UPLOAD_BYTES) {
            throw new FloorError('invalid-card', `JSON 角色卡超过大小上限（${TavernService.MAX_CARD_JSON_UPLOAD_BYTES / 1024 / 1024}MiB）`);
        }
        return bytes;
    }
    async inspectCharacter(request) {
        try {
            const bytes = this.decodeCharacterUpload(request);
            const card = /\.png$/i.test(request.name)
                ? parsePngCard(bytes)
                : parseJsonCard(JSON.parse(new TextDecoder().decode(bytes)));
            const bookEntries = card.characterBook?.entries;
            const entryCount = Array.isArray(bookEntries) ? bookEntries.length : 0;
            return {
                name: card.name,
                hasAvatar: Boolean(card.pngBytes && card.pngBytes.length > 0),
                hasCharacterBook: entryCount > 0,
                characterBookName: card.characterBook?.name ?? null,
                entryCount,
                compatibility: inspectCharacterCompatibility(card),
            };
        }
        catch (error) {
            throw new FloorError('invalid-card', error instanceof Error ? error.message : String(error));
        }
    }
    async importCharacter(request) {
        const bytes = this.decodeCharacterUpload(request);
        const ws = await this.state.importCharacter(request.name, bytes, { importWorldBook: request.importWorldBook !== false });
        return { cardId: ws.cardId, name: ws.card.name };
    }
    async getCharacterDeletePlan(request) {
        const host = this.ctx;
        const sessions = optionalService(host, 'sessions')
            ?? this.ctx.sessions;
        const persistence = optionalService(host, 'sessionPersistence');
        const workspaceRegistry = optionalService(host, 'workspaceRegistry');
        const archivedSet = new Set(workspaceRegistry?.archivedSessionIds ?? []);
        const canProbe = Boolean(persistence && typeof persistence.stat === 'function');
        const classifySession = canProbe
            ? async (sessionId) => {
                const live = sessions?.get?.(sessionId);
                let exists = Boolean(live);
                if (!exists && persistence?.stat) {
                    try {
                        exists = (await persistence.stat(sessionId)) !== undefined;
                    }
                    catch (err) {
                        const notFound = err instanceof SessionPersistenceNotFoundError
                            || err?.name === 'SessionPersistenceNotFoundError'
                            || err?.code === 'ENOENT';
                        if (notFound)
                            exists = false;
                        else
                            return 'unknown';
                    }
                }
                if (!exists)
                    return 'orphan';
                return archivedSet.has(sessionId) ? 'archived' : 'active';
            }
            : undefined;
        return this.state.characterDeletePlan(request.cardId, classifySession);
    }
    async deleteCharacter(request) {
        try {
            const { salvagedLorebook, clearedBindingCount } = await this.state.deleteCharacter(request.cardId, {
                discardStoryIds: request.discardStoryIds,
                force: request.force,
            });
            return {
                deleted: true,
                salvagedLorebook,
                ...(clearedBindingCount !== undefined ? { clearedBindingCount } : {}),
            };
        }
        finally {
            const deletedKey = process.platform === 'win32' ? request.cardId.toLowerCase() : request.cardId;
            for (const key of [...this.avatarCache.keys()]) {
                if ((process.platform === 'win32' ? key.toLowerCase() : key) === deletedKey) {
                    this.avatarCache.delete(key);
                }
            }
        }
    }
    async getCharacterDetail(request) {
        const ws = await this.state.loadCharacter(request.cardId);
        if (!ws)
            throw new FloorError('card-not-found', `角色 ${request.cardId} 不存在`);
        const [handle, customCss] = await Promise.all([
            this.state.workspace(request.cardId),
            this.state.loadCharacterCustomCss(request.cardId),
        ]);
        const { card } = ws;
        return {
            cardId: ws.cardId,
            revision: characterEditRevision(card, customCss),
            name: card.name,
            description: card.description,
            personality: card.personality,
            scenario: card.scenario,
            firstMes: card.firstMes,
            alternateGreetings: card.alternateGreetings,
            mesExample: card.mesExample,
            systemPrompt: card.systemPrompt,
            postHistoryInstructions: card.postHistoryInstructions,
            creatorNotes: card.creatorNotes,
            creator: card.creator,
            characterVersion: card.characterVersion,
            tags: card.tags,
            spec: card.spec,
            hasCharacterBook: card.characterBook !== null,
            characterBookName: card.characterBook?.name ?? null,
            characterBookEntryCount: card.characterBook?.entries.length ?? 0,
            hasAvatar: await handle.fs.exists('card.png'),
            depthPrompt: card.depthPrompt,
            extensions: card.extensions,
            boundLorebookIds: card.boundLorebookIds ? [...card.boundLorebookIds] : [],
            customCss,
            characterName: characterPromptName(card),
        };
    }
    async saveCharacter(request) {
        try {
            return await this.state.saveCharacter(request.cardId, {
                name: request.name,
                description: request.description,
                personality: request.personality,
                scenario: request.scenario,
                firstMes: request.firstMes,
                alternateGreetings: request.alternateGreetings,
                mesExample: request.mesExample,
                systemPrompt: request.systemPrompt,
                postHistoryInstructions: request.postHistoryInstructions,
                creatorNotes: request.creatorNotes,
                creator: request.creator,
                characterVersion: request.characterVersion,
                tags: request.tags,
                boundLorebookIds: request.boundLorebookIds,
                customCss: request.customCss,
                depthPrompt: request.depthPrompt,
            }, request.expectedRevision);
        }
        catch (error) {
            if (error instanceof CharacterArchivedError)
                throw error;
            throw new FloorError('invalid-card', error instanceof Error ? error.message : String(error));
        }
    }
    async createCharacter(request) {
        const name = request.name?.trim();
        if (!name)
            throw new FloorError('invalid-card', '角色名不能为空');
        const ws = await this.state.createCharacter(name);
        return { cardId: ws.cardId, name: ws.card.name };
    }
    async exportCharacter(request) {
        try {
            return await this.state.exportCharacter(request.cardId);
        }
        catch (error) {
            throw new FloorError('card-not-found', error instanceof Error ? error.message : String(error));
        }
    }
    // ── 预设 ─────────────────────────────────────────────────────────────────
    async listPresets(_request) {
        return { items: await this.state.listPresetSummaries() };
    }
    async importPreset(request) {
        const { preset, warnings } = parseStPreset(request.json, request.name);
        if (request.name && preset.name === '未命名预设')
            preset.name = request.name;
        // 回显用落盘后的实际 id（identifier 含非法字符时会被净化），UI 按它打开才与磁盘一致。
        const id = await this.state.savePreset(preset);
        return { id, warnings };
    }
    async savePreset(request) {
        let preset;
        try {
            preset = parseStoredPreset(request.preset);
        }
        catch (error) {
            throw new FloorError('invalid-preset', error instanceof Error ? error.message : String(error));
        }
        // 回显用落盘后的实际 id（理由同 importPreset）。
        return this.state.savePresetSnapshot(preset, { id: request.id, preserveHelperSettings: true, expectedRevision: request.expectedRevision ?? null });
    }
    async deletePreset(request) {
        await this.state.deletePreset(request.id);
        return { deleted: true };
    }
    async getPreset(request) {
        const preset = await this.state.loadPreset(request.id, true);
        if (!preset)
            throw new FloorError('preset-not-found', `预设 ${request.id} 不存在`);
        return { preset, revision: presetEditRevision(preset) };
    }
    // ── 世界书库 ──────────────────────────────────────────────────────────────
    async listLorebooks(_request) {
        return { items: await this.state.listLorebooks() };
    }
    async getLorebook(request) {
        const json = await this.state.loadLorebookJson(request.name);
        if (json === null)
            throw new FloorError('lorebook-not-found', `世界书 ${request.name} 不存在`);
        return { json, revision: jsonEditRevision(json) };
    }
    async importLorebook(request) {
        // 先归一化验证可读性，再原样落盘；回显名以落盘后的实际 id 为准（原始名带非法字符会被净化）。
        const entries = parseLorebook(request.json, { source: 'global', sourceRef: request.name });
        const id = await this.state.saveLorebook(request.name, request.json);
        return { name: id, entryCount: entries.length };
    }
    async saveLorebook(request) {
        parseLorebook(request.json, { source: 'global', sourceRef: request.name });
        // 回显名以落盘后的实际 id 为准（同 importLorebook）。
        return this.state.saveLorebookSnapshot(request.name, request.json, request.expectedRevision ?? null);
    }
    async deleteLorebook(request) {
        await this.state.deleteLorebook(request.name);
        return { deleted: true };
    }
    async setLorebookCharacters(request) {
        try {
            return await this.state.setLorebookCharacters(request.name, request.cardIds);
        }
        catch (error) {
            if (error instanceof CharacterArchivedError)
                throw error;
            throw new FloorError('invalid-lorebook', error instanceof Error ? error.message : String(error));
        }
    }
    async getCharacterLorebook(request) {
        const book = await this.state.loadCharacterLorebookRaw(request.cardId);
        if (!book)
            throw new FloorError('lorebook-not-found', `角色 ${request.cardId} 没有内嵌世界书`);
        return { ...book, revision: jsonEditRevision(book.json) };
    }
    async saveCharacterLorebook(request) {
        parseLorebook(request.json, { source: 'character', sourceRef: request.cardId });
        return this.state.saveCharacterLorebook(request.cardId, request.json, request.expectedRevision ?? null);
    }
    async deleteEmbeddedLorebook(request) {
        await this.state.deleteCharacterLorebook(request.cardId);
        return { deleted: true };
    }
    async getChatLorebook(request) {
        if ((await this.state.loadCharacter(request.cardId)) === null) {
            throw new FloorError('card-not-found', `角色 ${request.cardId} 不存在`);
        }
        const json = await this.state.getChatLorebook(request.cardId, request.storyId);
        return { json, revision: jsonEditRevision(json) };
    }
    async saveChatLorebook(request) {
        if ((await this.state.loadCharacter(request.cardId)) === null) {
            throw new FloorError('card-not-found', `角色 ${request.cardId} 不存在`);
        }
        const revision = await this.state.saveChatLorebook(request.cardId, request.json, request.storyId, request.expectedRevision ?? jsonEditRevision({ entries: {} }), () => new FloorError('card-not-found', `角色 ${request.cardId} 不存在`));
        return { saved: true, revision };
    }
    async getJournal(request) {
        if ((await this.state.loadCharacter(request.cardId)) === null) {
            throw new FloorError('card-not-found', `角色 ${request.cardId} 不存在`);
        }
        const text = await this.state.getJournal(request.cardId, request.storyId);
        return { text, revision: jsonEditRevision(text) };
    }
    async saveJournal(request) {
        const revision = await this.state.saveJournal(request.cardId, request.text, request.storyId, request.expectedRevision ?? null, () => new FloorError('card-not-found', `角色 ${request.cardId} 不存在`));
        return { saved: true, revision };
    }
    // ── 人设 ─────────────────────────────────────────────────────────────────
    async listPersonas(_request) {
        return { items: (await this.state.listPersonas()).map(persona => ({ ...persona, revision: personaEditRevision(persona) })) };
    }
    /** 自动默认项必须由同一修订的判断授权；只在真实配置冲突后重读，不能覆盖排队期间的用户选择。 */
    async updateDefaultPersona(shouldUpdate, personaId) {
        for (let attempt = 0; attempt < 3; attempt++) {
            const revision = typeof this.settingsScope.revision === 'function' ? this.settingsScope.revision() : undefined;
            if (!shouldUpdate(this.settingsScope.get().defaults?.personaId ?? ''))
                return;
            try {
                await this.settingsScope.update({ defaults: { personaId } }, revision);
                return;
            }
            catch (cause) {
                if (attempt < 2 && cause !== null && typeof cause === 'object' && 'code' in cause && cause.code === 'SETTINGS_CONFLICT')
                    continue;
                throw cause;
            }
        }
    }
    async savePersona(request) {
        if (!request.persona?.id)
            throw new FloorError('invalid-persona', '人设缺少 id');
        // 回显与默认页都用落盘后的实际 id：id 被净化过时磁盘 JSON 里的 id 也一并改写，
        // 若继续用原始 id，默认页指向的净化文件与这里回显的 id 会各说各话。
        // 未携带版本的旧客户端只允许新建，不能无条件覆盖已有资产。
        const id = await this.state.savePersona(request.persona, request.expectedRevision ?? null);
        let defaultWarning;
        // 人设已经写入成功；默认设置是另一项写入，失败应单独回报，不能让客户端误以为资产没保存。
        try {
            await this.updateDefaultPersona(current => !current, id);
        }
        catch (cause) {
            defaultWarning = cause instanceof Error ? cause.message : String(cause);
        }
        return { id, revision: personaEditRevision({ ...request.persona, id }), ...(defaultWarning ? { defaultWarning } : {}) };
    }
    async deletePersona(request) {
        const { id, aliases } = typeof this.state.deletePersonaWithAliases === 'function'
            ? await this.state.deletePersonaWithAliases(request.id)
            : { id: await this.state.deletePersona(request.id), aliases: [request.id] };
        const matchKey = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
        const aliasSet = new Set([request.id, id, ...aliases].map(matchKey));
        await this.updateDefaultPersona(current => Boolean(current) && aliasSet.has(matchKey(current)), '');
        return { deleted: true };
    }
    // ── 正则 ─────────────────────────────────────────────────────────────────
    async listRegexRules(_request) {
        return this.state.getRegexRulesSnapshot();
    }
    async saveRegexRules(request) {
        const revision = await this.state.saveRegexRules(request.rules, request.expectedRevision ?? regexEditRevision([]));
        return { count: request.rules.length, revision };
    }
    // ── 会话绑定 ──────────────────────────────────────────────────────────────
    /** 以已提交日志判定是否进入对话，避免客户端 blank 镜像滞后时误清绑定。 */
    eventsStartedConversation(events) {
        for (const e of events) {
            if (e.type === 'turn/start' || e.type === 'assistant/message')
                return true;
        }
        return displaySessionHasUserMessage(events);
    }
    async conversationStarted(sessionId) {
        return this.eventsStartedConversation(await readDisplaySessionEvents(this.ctx, sessionId));
    }
    async getSessionBinding(request) {
        const binding = await this.state.loadBinding(request.sessionId);
        const persona = binding ? await this.state.resolvePersona(binding.personaId) : null;
        // 异步读资产期间可能刚写入开场白，返回前再取日志状态，避免向 hero 回传旧 blank 判定。
        const session = this.ctx.sessions.get(request.sessionId);
        const liveEvents = session?.snapshotEvents();
        const canSwipeGreeting = Boolean(binding && liveEvents && !displaySessionHasUserMessage(liveEvents));
        const displayEvents = liveEvents ?? (await readDisplaySessionEvents(this.ctx, request.sessionId));
        const conversationStarted = this.eventsStartedConversation(displayEvents);
        return { binding, userName: persona?.name.trim() || DEFAULT_USER_NAME, canSwipeGreeting, conversationStarted };
    }
    /** 剧情归属变更先同步取消当前宿主请求与在途维护，覆盖 prepareCall 与空闲压缩/别名流；未来输入仍留在原生队列。 */
    cancelChangedBinding(sessionId, previous, next) {
        const plan = this.state.turnPlans.get(sessionId);
        // 当前读失败可按未绑定容错，活动计划仍是准备中请求的确定归属；不能在实际解除后放行旧角色请求。
        if (previous?.cardId === next?.cardId && previous?.storyId === next?.storyId
            && (!plan || plan.cardId === next?.cardId && plan.storyId === next?.storyId))
            return;
        const agent = this.ctx.agents?.get(sessionId);
        const phaseKind = agent?.phase?.kind;
        if (agent && (agent.status === 'running' || phaseKind === 'maintenance')) {
            agent.cancel({ kind: 'hook', reason: 'Tavern 剧情绑定已变化' }, { keepInbox: true });
        }
    }
    async setSessionBinding(request) {
        // 宽松传输、严格校验：绑定整体过 parseSessionBinding（缺字段/类型不符抛错，不落盘），
        // 不能只抽查 sessionId/cardId 就把客户端自报的其余字段原样写盘。
        let binding;
        try {
            binding = parseSessionBinding(request.binding);
        }
        catch (error) {
            throw new FloorError('invalid-binding', error instanceof Error ? error.message : String(error));
        }
        if ((await this.state.loadCharacter(binding.cardId)) === null) {
            throw new FloorError('card-not-found', `角色 ${binding.cardId} 不存在`);
        }
        const existing = await this.state.loadBinding(binding.sessionId, true, 'preserve');
        // Windows 同卡别名必须先还原持久身份，后面的剧情、祖先与 MVU 判断共用它。
        if (existing && process.platform === 'win32' && existing.cardId.toLowerCase() === binding.cardId.toLowerCase()) {
            binding = { ...binding, cardId: existing.cardId };
        }
        // 会话启用的脚本含官方 MVU 入口时，首次绑定（或换卡）且客户端未表态就开启原生 MVU：
        // 否则变量永不初始化，用户只会看到「MVU 不能用」。显式关闭（false）始终尊重。
        // 同卡保存保持未表态，由页面经 enableHelperMvu 在空闲时跟随，避免生成中保存其它字段被 idle 认领拒绝。
        if (binding.helperMvu === undefined && existing?.cardId !== binding.cardId && this.state.config.interactiveCards
            && binding.interactiveCards !== false && hasNativeMvuEntry(await sessionHelperLibraries(this.state, binding)))
            binding = { ...binding, helperMvu: true };
        // fork WAL 祖先由 host 维护；同卡编辑绑定时保留，换卡则清空，不能信任客户端自报。
        // createdAt 由 parseSessionBinding 保证必填非空，无需再兜底。
        const save = (claimedEnable) => withWorkspaceLock(this.state.paths.sessions, async () => {
            // 远程请求的前置读取可能已过时；实际提交在同一绑定锁内继承当前剧情和祖先，不能换回并发请求的旧身份。
            const current = await this.state.loadBindingUnwaited(binding.sessionId, true, 'preserve');
            const sameCard = current !== null && (process.platform === 'win32'
                ? current.cardId.toLowerCase() === binding.cardId.toLowerCase() : current.cardId === binding.cardId);
            if (!claimedEnable && binding.helperMvu === true && (current?.helperMvu !== true || !sameCard || current.interactiveCards === false && binding.interactiveCards !== false))
                return false;
            await this.state.saveBinding({
                ...binding,
                ...(sameCard ? { cardId: current.cardId } : {}),
                storyId: sameCard ? current.storyId : undefined,
                walLineage: sameCard ? current.walLineage : undefined,
            }, (previous, next) => this.cancelChangedBinding(binding.sessionId, previous, next));
            return true;
        });
        if (binding.helperMvu === true && (existing?.helperMvu !== true || existing.cardId !== binding.cardId || existing.interactiveCards === false && binding.interactiveCards !== false))
            await runHelperMvuEnable(this.ctx, this.state, binding.sessionId, () => save(true));
        else if (!(await save(false)))
            await runHelperMvuEnable(this.ctx, this.state, binding.sessionId, () => save(true));
        return { saved: true };
    }
    async clearSessionBinding(request) {
        if (!request.sessionId)
            throw new FloorError('invalid-binding', '绑定缺少 sessionId');
        const clear = async () => {
            // 原生分支 adoption 在准备剧情后才发布绑定；必须先在 sessions 锁外等它落定，
            // 否则准备期间的解除会清掉不存在的绑定，随后 adoption 又把绑定发布回来。
            // 接管失败不阻断合法解除，也不应反向触发一次新的接管重试；锁内仍用 loadBindingUnwaited 复核磁盘现状。
            await this.state.drainBindingAdoption(request.sessionId).catch(() => { });
            return withWorkspaceLock(this.state.paths.sessions, async () => {
                // 文件名别名不能借解除绑定取消另一会话；身份校验通过后、实际删除前取消准备中的旧剧情请求。
                await assertBindingFileIdentity(this.state.paths, request.sessionId);
                const current = await this.state.loadBindingUnwaited(request.sessionId, false, 'preserve');
                const live = this.ctx.sessions.get(request.sessionId);
                // 明确解除的合法绑定须留原种子凭据；写失败在取消/删除之前拒绝，未知接管失败不生成 skip。
                if (current && live) {
                    await writeHostForkSkipped(this.state.paths, live);
                    discardHostForkAdoptionPlan(this.state, request.sessionId);
                }
                this.cancelChangedBinding(request.sessionId, current, null);
                await this.state.clearBinding(request.sessionId);
            });
        };
        if (request.onlyIfBlank === true) {
            // 与 ensureGreeting、inbox 初始化共用队列，在真正删除前重新确认状态。
            return this.state.enqueueSessionTask(request.sessionId, async () => {
                if (await this.conversationStarted(request.sessionId))
                    return { cleared: false };
                await clear();
                return { cleared: true };
            });
        }
        await clear();
        return { cleared: true };
    }
    // ── 开场白与楼层 ──────────────────────────────────────────────────────────
    async ensureGreeting(request) {
        return this.state.enqueueSessionTask(request.sessionId, async () => ({
            created: await enterGreetingConversation(this.floorDeps(), request.sessionId),
            conversationStarted: await this.conversationStarted(request.sessionId),
        }));
    }
    async swipeGreeting(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => swipeGreeting(this.floorDeps(), request.sessionId, request.index, helperFrameWriteGuard(this.state, request, request.frameLease)));
    }
    async getGreetingSwipe(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getGreetingSwipe(this.floorDeps(), request.sessionId, request.messageId);
    }
    /** 分支兄弟导航是只读查询：等排队中的楼层任务落定即可，不进串行队列，也不等空闲记忆维护。 */
    async getFloorSiblings(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getFloorSiblings(this.floorDeps(), request.sessionId, request.messageId, request.turn);
    }
    /** 长历史首屏批量读取消息操作栏状态：共享一次提交等待、事件快照与兄弟索引检查。 */
    async getFloorActionStates(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getFloorActionStates(this.floorDeps(), request.sessionId, request.messageIds);
    }
    async renderOutputText(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        const scope = this.displayScope(request.sessionId, [request]);
        const { output, helperLookup } = await this.renderDisplayDraft(request, scope);
        if (!helperLookup)
            return output;
        const displaySet = await scope.helperSet(helperLookup.hasIframeHtml, helperLookup.storyId);
        if (helperLookup.hasIframeHtml) {
            if (displaySet.snapshotError !== undefined)
                throw displaySet.snapshotError;
            const currentMessageId = displaySet.context(helperLookup.messageId).currentMessageId;
            const extras = await scope.helperExtras();
            return {
                ...output,
                helper: helperSnapshotAt(displaySet.base, currentMessageId),
                ...extras,
            };
        }
        return {
            ...output,
            helperContext: displaySet.context(helperLookup.messageId),
        };
    }
    /**
     * 长历史首屏一次挂载几十个气泡：合并为一批共享绑定、资产、历史与变量的读取，卡面快照、
     * 脚本库与世界书在响应中只出现一次，由客户端按引用重组。单项失败只影响该项。
     */
    async renderOutputTexts(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        const scope = this.displayScope(request.sessionId, request.items, request.items.length > 1 ? request.items.length : 0);
        const drafts = await Promise.allSettled(request.items.map((item) => {
            const itemScope = scope.forItem();
            return this.renderDisplayDraft({ sessionId: request.sessionId, ...item }, itemScope).finally(() => itemScope.done());
        }));
        const lookups = drafts.flatMap((res) => (res.status === 'fulfilled' && res.value.helperLookup ? [res.value.helperLookup] : []));
        const needSnapshot = lookups.some((lookup) => lookup.hasIframeHtml);
        let displaySet;
        let displaySetError;
        if (lookups.length > 0) {
            try {
                displaySet = await scope.helperSet(needSnapshot, lookups[0].storyId);
            }
            catch (error) {
                displaySetError = error;
            }
        }
        let extras;
        let extrasError;
        if (needSnapshot && displaySet && displaySet.snapshotError === undefined) {
            try {
                extras = await scope.helperExtras();
            }
            catch (error) {
                extrasError = error;
            }
        }
        const batch = { items: [] };
        const failItem = (reason) => ({ ok: false, error: reason instanceof Error ? reason.message : String(reason) });
        for (const result of drafts) {
            if (result.status === 'rejected') {
                batch.items.push(failItem(result.reason));
                continue;
            }
            const { output, helperLookup } = result.value;
            const { cardCss, greetings, ...outputWithoutShared } = output;
            const sharedCss = cardCss
                ? ((batch.cardCss ??= cardCss), { cardCssRef: true })
                : {};
            const sharedGreetings = batch.greetings === undefined
                ? ((batch.greetings = greetings), { greetingsRef: true })
                : batch.greetings === greetings
                    ? { greetingsRef: true }
                    : { greetings };
            if (!helperLookup) {
                batch.items.push({ ok: true, value: { ...outputWithoutShared, ...sharedCss, ...sharedGreetings } });
                continue;
            }
            if (displaySetError !== undefined) {
                batch.items.push(failItem(displaySetError));
                continue;
            }
            try {
                if (helperLookup.hasIframeHtml) {
                    if (displaySet.snapshotError !== undefined)
                        throw displaySet.snapshotError;
                    const currentMessageId = displaySet.context(helperLookup.messageId).currentMessageId;
                    if (extrasError !== undefined)
                        throw extrasError;
                    batch.helperBase ??= displaySet.base;
                    if (!batch.helperScripts && extras)
                        Object.assign(batch, extras);
                    batch.items.push({ ok: true, value: { ...outputWithoutShared, ...sharedCss, ...sharedGreetings, helperMessageId: currentMessageId, helperExtras: true } });
                }
                else {
                    const helperContext = displaySet.context(helperLookup.messageId);
                    batch.items.push({ ok: true, value: { ...outputWithoutShared, ...sharedCss, ...sharedGreetings, helperContext } });
                }
            }
            catch (error) {
                batch.items.push(failItem(error));
            }
        }
        return batch;
    }
    /** 同一批展示请求共享的只读加载：每类惰性读取一次，批内各气泡复用同一结果。 */
    displayScope(sessionId, items = [], barrierCount = 0) {
        const once = (load) => { let value; return () => (value ??= load()); };
        const settings = this.settingsScope.get();
        const liveEvents = this.ctx.sessions.get(sessionId)?.snapshotEvents();
        const binding = once(() => this.state.loadBinding(sessionId));
        const displayEvents = once(() => readDisplaySessionEvents(this.ctx, sessionId));
        const continuationCache = new Map();
        const continuationSources = (events, messageId, text) => {
            const key = `${messageId}\0${text}`;
            const hit = continuationCache.get(key);
            if (hit !== undefined)
                return hit;
            const computed = continuationDisplaySources(events, messageId, text);
            continuationCache.set(key, computed);
            return computed;
        };
        const firstGreeting = once(async () => {
            let events = liveEvents;
            if (!events) {
                try {
                    events = await displayEvents();
                }
                catch {
                    return null;
                }
            }
            for (const event of events) {
                if (event.type !== 'assistant/message')
                    continue;
                if ('surfaceOp' in event && event.surfaceOp !== undefined && event.surfaceOp !== 'append')
                    continue;
                if (isTavernGreetingEvent(event)) {
                    return { seq: event.seq, messageId: String(event.data.message.id) };
                }
            }
            return null;
        });
        const assets = once(async () => {
            const current = (await binding());
            const [rules, ws, persona, story, cardCss] = await Promise.all([
                this.state.rulesFor(current),
                this.state.loadCharacter(current.cardId),
                this.state.resolvePersona(current.personaId),
                this.state.storyWorkspace(current.cardId, current.storyId),
                this.state.loadCharacterCustomCss(current.cardId),
            ]);
            const names = { char: ws ? characterPromptName(ws.card) : 'Assistant', user: persona?.name.trim() || DEFAULT_USER_NAME };
            const greetings = (ws ? cardGreetingVariants(ws.card.firstMes, ws.card.alternateGreetings) : []).map((g) => expandIdentityMacros(g, names));
            const hasRenderRegex = hasApplicableOrMalformedRegex(rules, { scope: 'output', timing: 'render' });
            const hasDepthRenderRegex = hasRenderRegex && hasDepthScopedRegex(rules, { scope: 'output', timing: 'render' });
            return { rules, hasRenderRegex, hasDepthRenderRegex, ws, persona, names, greetings, story, cardCss };
        });
        const greetingDisplay = once(async () => {
            const { story } = await assets();
            return loadGreetingDisplaySafe(story.fs, (error) => {
                try {
                    this.ctx.logger.warn(`dsh-tavern: 开场白展示原稿读取失败，降级使用宿主消息正文：${error instanceof Error ? error.message : String(error)}`);
                }
                catch { /* 日志失败不阻断展示 */ }
            });
        });
        const validId = (id) => id !== undefined && Number.isSafeInteger(id) && id >= 0;
        const prefetchedOutputs = once(async () => {
            const validItems = items.filter((item) => validId(item.messageId));
            if (validItems.length === 0)
                return { covered: new Set(), outputs: {} };
            const { story } = await assets();
            let events = liveEvents;
            if (!events) {
                try {
                    events = await displayEvents();
                }
                catch {
                    return null;
                }
            }
            const covered = new Set();
            for (const item of validItems) {
                covered.add(item.messageId);
                for (const src of continuationSources(events, item.messageId, item.text ?? '')) {
                    if (validId(src.seq))
                        covered.add(src.seq);
                }
            }
            try {
                const outputs = await loadTemplateOutputs(story.fs, [...covered]);
                return { covered, outputs };
            }
            catch {
                // 某一条历史快照若损坏，退回逐条读取以保持「单项失败只影响该项」。
                return null;
            }
        });
        let helperSetPromise;
        const helperSet = (withSnapshot, expectedStoryId) => {
            if (helperSetPromise && (helperSetPromise.withSnapshot || !withSnapshot) && helperSetPromise.expectedStoryId === expectedStoryId) {
                return helperSetPromise.promise;
            }
            const promise = loadHelperDisplaySet(this.ctx, this.state, sessionId, withSnapshot, expectedStoryId);
            helperSetPromise = { withSnapshot, expectedStoryId, promise };
            return promise;
        };
        let renderQueue = [];
        let renderScheduled = false;
        const runSingleRender = async (entry) => {
            try {
                if (entry.kind === 'render') {
                    entry.resolve(await isolated('render', { text: entry.text, rules: entry.rules, macroCtx: entry.macroCtx, ...(entry.depth !== undefined ? { depth: entry.depth } : {}) }));
                }
                else {
                    entry.resolve(await isolated('display', {
                        parts: entry.parts,
                        rules: entry.rules,
                        macroCtx: entry.macroCtx,
                        ...(entry.depth !== undefined ? { depth: entry.depth } : {}),
                        ...(entry.appendMvuPlaceholder ? { appendMvuPlaceholder: true } : {}),
                    }));
                }
            }
            catch (error) {
                entry.reject(error);
            }
        };
        const flushRenderQueue = () => {
            renderScheduled = false;
            const batch = renderQueue;
            renderQueue = [];
            if (batch.length === 0)
                return;
            if (batch.length === 1) {
                void runSingleRender(batch[0]);
                return;
            }
            const first = batch[0];
            const sameContext = batch.every((entry) => entry.rules === first.rules
                && entry.macroCtx.char === first.macroCtx.char
                && entry.macroCtx.user === first.macroCtx.user
                && entry.macroCtx.pickSeed === first.macroCtx.pickSeed);
            if (!sameContext) {
                for (const entry of batch)
                    void runSingleRender(entry);
                return;
            }
            void isolated('renderBatch', {
                rules: first.rules,
                macroCtx: first.macroCtx,
                items: batch.map((entry) => entry.kind === 'render'
                    ? { kind: 'render', text: entry.text, ...(entry.depth !== undefined ? { depth: entry.depth } : {}) }
                    : {
                        kind: 'display',
                        parts: entry.parts,
                        ...(entry.depth !== undefined ? { depth: entry.depth } : {}),
                        ...(entry.appendMvuPlaceholder ? { appendMvuPlaceholder: true } : {}),
                    }),
            }).then((results) => {
                for (let i = 0; i < batch.length; i++) {
                    const entry = batch[i];
                    const res = results[i];
                    if (!res)
                        entry.reject(new Error('展示批次返回缺失'));
                    else if (!res.ok)
                        entry.reject(new Error(res.error));
                    else if (entry.kind === 'render' && res.kind === 'render')
                        entry.resolve(res.value);
                    else if (entry.kind === 'display' && res.kind === 'display')
                        entry.resolve(res.value);
                    else
                        entry.reject(new Error('展示批次返回类型不匹配'));
                }
            }, 
            // 整批超限或单个气泡超时导致 worker 终止时退回逐条隔离执行，保持「单项失败只影响该项」。
            () => {
                for (const entry of batch)
                    void runSingleRender(entry);
            });
        };
        let pendingBarrier = barrierCount;
        const scheduleRender = (entry, onArrive) => {
            renderQueue.push(entry);
            if (barrierCount > 0) {
                onArrive?.();
                return;
            }
            if (!renderScheduled) {
                renderScheduled = true;
                queueMicrotask(flushRenderQueue);
            }
        };
        const arriveOne = () => {
            if (barrierCount <= 0)
                return;
            pendingBarrier -= 1;
            if (pendingBarrier <= 0 && renderQueue.length > 0 && !renderScheduled) {
                renderScheduled = true;
                flushRenderQueue();
            }
        };
        const baseScope = {
            sessionId, settings, liveEvents,
            canSwipeGreeting: Boolean(liveEvents && !displaySessionHasUserMessage(liveEvents)),
            binding,
            assets,
            displayEvents,
            firstGreeting,
            greetingDisplay,
            templateOutputs: async (ids) => {
                if (ids.length === 0)
                    return {};
                if (ids.every(validId)) {
                    const batch = await prefetchedOutputs();
                    if (batch && ids.every((id) => batch.covered.has(id)))
                        return batch.outputs;
                }
                const { story } = await assets();
                return loadTemplateOutputs(story.fs, ids);
            },
            continuationSources,
            helperSet,
            helperExtras: once(async () => {
                const storyId = (await binding()).storyId;
                const [helperScripts, helperWorldbooks] = await Promise.all([
                    this.state.getSessionHelperScripts(sessionId, storyId),
                    getHelperWorldbookContext(this.state, sessionId, storyId),
                ]);
                return { helperScripts, helperWorldbooks };
            }),
            renderDisplay: (parts, rules, macroCtx, depth, appendMvuPlaceholder) => new Promise((resolve, reject) => scheduleRender({
                kind: 'display',
                parts,
                rules,
                macroCtx,
                ...(depth !== undefined ? { depth } : {}),
                ...(appendMvuPlaceholder ? { appendMvuPlaceholder: true } : {}),
                resolve,
                reject,
            })),
            renderText: (text, rules, macroCtx, depth) => new Promise((resolve, reject) => scheduleRender({ kind: 'render', text, rules, macroCtx, ...(depth !== undefined ? { depth } : {}), resolve, reject })),
            forItem: () => {
                let arrived = false;
                const markArrived = () => {
                    if (arrived)
                        return;
                    arrived = true;
                    arriveOne();
                };
                return {
                    ...baseScope,
                    renderDisplay: (parts, rules, macroCtx, depth, appendMvuPlaceholder) => new Promise((resolve, reject) => scheduleRender({
                        kind: 'display',
                        parts,
                        rules,
                        macroCtx,
                        ...(depth !== undefined ? { depth } : {}),
                        ...(appendMvuPlaceholder ? { appendMvuPlaceholder: true } : {}),
                        resolve,
                        reject,
                    }, markArrived)),
                    renderText: (text, rules, macroCtx, depth) => new Promise((resolve, reject) => scheduleRender({ kind: 'render', text, rules, macroCtx, ...(depth !== undefined ? { depth } : {}), resolve, reject }, markArrived)),
                    done: markArrived,
                };
            },
        };
        return baseScope;
    }
    async renderDisplayDraft(request, scope) {
        const text = request.text ?? '';
        const { settings, liveEvents, canSwipeGreeting } = scope;
        const whitelist = [...settings.cardNetworkWhitelist];
        const binding = await scope.binding();
        if (!binding) {
            const presented = presentRenderedOutput(text, settings.interactiveCards);
            return { output: {
                    ...presented,
                    ...(presented.htmls.length ? { parts: splitTemplateDisplay(hideIncompleteHtml(stripDisplayOpaqueMeta(text)).text) } : {}),
                    interactiveCards: settings.interactiveCards,
                    whitelist,
                    greetings: [],
                    greetingIndex: 0,
                    canSwipeGreeting: false,
                } };
        }
        const allowHtml = settings.interactiveCards && binding.interactiveCards !== false;
        const { rules, hasRenderRegex, hasDepthRenderRegex, ws, persona, names, greetings, story, cardCss } = await scope.assets();
        const effectiveCardCss = allowHtml && cardCss ? cardCss : '';
        // 开场白入模净化分离后，宿主消息只存干净文本；展示渲染用 messageId + promptHash 精确还原剧情原稿。
        let effectiveText = text;
        let isGreeting = false;
        let greetingOptimization;
        if (request.messageId !== undefined) {
            const greetingEvent = await scope.firstGreeting();
            if (greetingEvent !== null && request.messageId === greetingEvent.seq) {
                isGreeting = true;
                const displayRecord = await scope.greetingDisplay();
                if (displayRecord && matchesGreetingDisplay(displayRecord, greetingEvent.messageId, text)) {
                    effectiveText = displayRecord.displayText;
                    greetingOptimization = {
                        mode: displayRecord.mode,
                        scope: 'host-history',
                        rawChars: displayRecord.rawChars,
                        promptChars: displayRecord.promptChars,
                        rawTokensEst: displayRecord.rawTokensEst,
                        promptTokensEst: displayRecord.promptTokensEst,
                        ...(displayRecord.placeholderFallback ? { placeholderFallback: true } : {}),
                    };
                }
                else {
                    // 既有旧会话未分离写入：若当前已启用开场白净化且原文含可剥离 HTML，如实标明「请求副本净化」口径。
                    const liveMode = isGreetingHtmlMode(settings.prompts?.greetingHtmlMode) ? settings.prompts.greetingHtmlMode : 'off';
                    if (liveMode !== 'off') {
                        const cleaned = sanitizeGreetingForPrompt(text, liveMode);
                        if (cleaned.stripped) {
                            const previewCap = 128 * 1024;
                            greetingOptimization = {
                                mode: liveMode,
                                scope: 'request-copy',
                                rawChars: cleaned.rawChars,
                                promptChars: cleaned.promptChars,
                                rawTokensEst: cleaned.rawTokensEst,
                                promptTokensEst: cleaned.promptTokensEst,
                                ...(cleaned.placeholderFallback ? { placeholderFallback: true } : {}),
                                promptPreview: cleaned.promptText.length > previewCap ? `${cleaned.promptText.slice(0, previewCap)}…` : cleaned.promptText,
                            };
                        }
                    }
                }
            }
        }
        // SillyTavern：先 substituteParams 再跑展示正则，开场白里的 {{user}} 才能被按名字匹配。
        const rawNamed = expandIdentityMacros(effectiveText, names);
        let named = rawNamed;
        let templateParts;
        // 展示路径遇坏聊天书只降级（不整条渲染失败），但要在输出里留下可见标记与明确诊断。
        let chatBookCorrupt = false;
        const cached = request.messageId === undefined ? undefined : (await scope.templateOutputs([request.messageId]))[String(request.messageId)];
        let rawCachedText;
        let cachedBodySlice;
        if (cached && cached.hash === templateTextHash(effectiveText)) {
            rawCachedText = cached.text;
            cachedBodySlice = cached.bodySlice;
            named = expandIdentityMacros(cached.text, names);
            templateParts = cached.parts;
            // 旧投影会在逐片清理时永久丢掉 opener；完整已求值文本仍在，可只读重建安全展示而不重跑模板。
            if (templateParts && cached.partsVersion !== TEMPLATE_DISPLAY_PARTS_VERSION) {
                const legacyProjection = stripDisplayOpaqueMeta(cached.text);
                if (legacyProjection !== cached.text) {
                    templateParts = splitTemplateDisplay(legacyProjection);
                    cachedBodySlice = undefined;
                }
            }
        }
        else if (hasEjs(named)) {
            // 只有未物化 EJS 才需要核对开场白事件；普通历史气泡不再重复读取完整会话。
            const displayEvents = await scope.displayEvents();
            const greeting = request.messageId !== undefined && isTavernGreetingEvent(displaySessionEventAt(displayEvents, request.messageId) ?? { type: '' });
            if (request.messageId !== undefined && !greeting)
                throw new Error('该回复的模板未成功提交或已被编辑；请查看触发日志，不会在刷新时重新执行写入');
            // 开场白/独立展示没有楼层，仅执行临时副本；浏览器传入文本永远不能落盘变量。
            // 只读展示：坏聊天书降级为「本次未注入」并回传标记，不因一本坏书让整条气泡渲染失败。
            const [preset, templates, lore, avatars] = await Promise.all([
                binding.presetId ? this.state.loadPreset(binding.presetId) : null,
                loadTemplateMetadata(story.fs),
                loadBoundLoreEntries(this.state, binding, { onCorruptChatBook: 'report', persona }),
                loadTemplateAvatars(this.state, binding.cardId, persona),
            ]);
            chatBookCorrupt = lore.chatBookCorrupt;
            if (chatBookCorrupt) {
                try {
                    this.ctx.logger.warn(`dsh-tavern: 展示渲染降级：${CHAT_BOOK_CORRUPT_MESSAGE}`);
                }
                catch { /* 日志失败不阻断展示 */ }
            }
            const result = await isolated('template', { texts: [named], context: {
                    variables: templates.variables, ...names, card: ws ? templateCardData(ws.card) : { name: names.char },
                    ...avatars,
                    entries: lore.entries,
                    presets: preset?.entries.filter(e => e.enabled) ?? [], history: [], now: Date.now(), seed: 1, phase: 'render',
                    sessionId: request.sessionId, cardId: binding.cardId,
                }, ...(hasRenderRegex ? { preserveCustomTags: true } : {}) });
            named = result.texts[0];
            templateParts = result.parts[0];
        }
        let expandedParts = templateParts?.map(part => ({ ...part, text: expandIdentityMacros(part.text, names) }));
        let continuationReplaced = false;
        // 机读 opener 与未完成卡面可能在前文；只读已提交模板快照，不能借续写重跑旧模板。
        const messageId = request.messageId;
        let renderDepth;
        if (messageId !== undefined) {
            const events = liveEvents ?? await scope.displayEvents();
            if (hasDepthRenderRegex)
                renderDepth = displayAssistantDepthAt(events, messageId) ?? 0;
            const continuationSources = scope.continuationSources(events, messageId, effectiveText);
            if (continuationSources.length > 0) {
                // 续写只沿实际来源读取快照；冷启动也不展开其他楼层的正文数据块。
                const outputs = await scope.templateOutputs(continuationSources.map(event => event.seq));
                const sourceText = (event) => {
                    const raw = event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
                    const previous = outputs[String(event.seq)];
                    if (previous?.hash === templateTextHash(raw)) {
                        const prevCachedText = expandIdentityMacros(previous.text, names);
                        if (!previous.parts)
                            return prevCachedText;
                        const prevParts = previous.parts.map(part => ({ ...part, text: expandIdentityMacros(part.text, names) }));
                        return isolateContinuationBody(expandIdentityMacros(raw, names), prevCachedText, prevParts, previous.text, previous.bodySlice, names).bodyText;
                    }
                    return hasEjs(raw) ? undefined : expandIdentityMacros(raw, names);
                };
                if (expandedParts !== undefined) {
                    const slice = isolateContinuationBody(rawNamed, named, expandedParts, rawCachedText, cachedBodySlice, names);
                    const continuedBody = continuationDisplayText(events, messageId, effectiveText, slice.bodyText, sourceText, { allowHtml });
                    if (continuedBody !== slice.bodyText) {
                        continuationReplaced = true;
                        cachedBodySlice = undefined;
                        named = [slice.beforeText, continuedBody, slice.afterText].filter(piece => piece.length > 0).join('\n');
                        expandedParts = [
                            ...slice.beforeParts,
                            ...splitTemplateDisplay(continuedBody, true),
                            ...slice.afterParts,
                        ];
                    }
                    else if (!allowHtml) {
                        // 关闭交互卡后不跨轮续接 HTML；若本轮正文仅因孤立闭标签（如 `</details>`）在提交时经 `formatMessage` 升格为无标题 HTML，
                        // 还原为纯 Markdown 正文，避免退化为 ````html` 源码围栏泄漏。
                        const bodyParts = expandedParts.slice(slice.beforeParts.length, expandedParts.length - slice.afterParts.length);
                        if (bodyParts.every(part => part.kind === 'markdown' || part.title === undefined)
                            && bodyParts.some(part => part.kind === 'html' && part.title === undefined)
                            && hasFragmentHtml(continuedBody)) {
                            const plainBody = splitTemplateDisplay(continuedBody, true);
                            if (plainBody.length > 0
                                && plainBody.filter(part => part.kind === 'html').length < bodyParts.filter(part => part.kind === 'html').length) {
                                continuationReplaced = true;
                                cachedBodySlice = undefined;
                                expandedParts = [
                                    ...slice.beforeParts,
                                    ...plainBody,
                                    ...slice.afterParts,
                                ];
                            }
                        }
                    }
                }
                else {
                    const continued = continuationDisplayText(events, messageId, effectiveText, named, sourceText, { allowHtml });
                    if (continued !== named)
                        named = continued;
                }
            }
        }
        else if (hasDepthRenderRegex) {
            renderDepth = 0;
        }
        const macroCtx = { ...names, outlets: {}, pickSeed: chatPickSeed(binding) };
        const effectiveRenderRegex = hasRenderRegex && hasApplicableOrMalformedRegex(rules, { scope: 'output', timing: 'render', ...(renderDepth !== undefined ? { depth: renderDepth } : {}) });
        // 已落盘快照在提交时已剥离自定义伪标签（无 regex 依赖）；存在有效展示正则时，
        // 若正文片段与原始正文拆分完全等价且确有被剥离的伪标签，则无损还原未剥离正文供展示正则匹配，前后置装饰保持原样。
        if (expandedParts !== undefined && effectiveRenderRegex && rawCachedText !== undefined && !continuationReplaced) {
            const slice = isolateContinuationBody(rawNamed, named, expandedParts, rawCachedText, cachedBodySlice, names);
            const bodyParts = expandedParts.slice(slice.beforeParts.length, expandedParts.length - slice.afterParts.length);
            const rawBodyClean = stripDisplayOpaqueMeta(slice.bodyText);
            if (rawBodyClean.includes('<')
                && bodyParts.every(part => part.kind === 'markdown' || part.title === undefined)
                && slice.beforeParts.length + 1 + slice.afterParts.length <= 257) {
                const reparsed = safeSplitParts(rawBodyClean);
                if (reparsed !== null
                    && reparsed.length === bodyParts.length
                    && reparsed.every((part, idx) => sameTemplatePart(part, bodyParts[idx]))
                    && hasStrippedDisplayMetaTags(rawBodyClean)) {
                    expandedParts = [
                        ...slice.beforeParts,
                        { kind: 'markdown', text: rawBodyClean },
                        ...slice.afterParts,
                    ];
                }
            }
        }
        // 原生 MVU 已启用且卡片明确提供状态栏时，展示层补位；模板片段须在 worker 内前置机读清理之后、展示正则之前注入。
        let appendMvuPlaceholder = false;
        const mvuCheckText = expandedParts !== undefined
            ? expandedParts.map(part => part.text).join('\n')
            : named;
        if (allowHtml && binding.helperMvu === true && request.messageId !== undefined && needsMvuStatusPlaceholder(mvuCheckText, rules)) {
            if (!named.includes('StatusPlaceHolderImpl'))
                named += '\n' + MVU_STATUS_PLACEHOLDER;
            if (expandedParts !== undefined)
                appendMvuPlaceholder = true;
        }
        const display = expandedParts === undefined ? undefined
            : effectiveRenderRegex ? await scope.renderDisplay(expandedParts, rules, macroCtx, renderDepth, appendMvuPlaceholder)
                : presentTemplateDisplayResult(expandedParts, [], macroCtx, renderDepth, appendMvuPlaceholder ? { appendMvuPlaceholder: true } : undefined);
        let parts = display?.parts;
        let regexDiagnostics = display?.regexDiagnostics;
        if (parts !== undefined && !allowHtml)
            parts = disableInteractiveParts(parts);
        let presented;
        if (parts === undefined) {
            const rendered = effectiveRenderRegex
                ? await scope.renderText(named, rules, macroCtx, renderDepth)
                : { text: named, applied: [], errors: [] };
            regexDiagnostics = effectiveRenderRegex ? collectDisplayRegexDiagnostics(rendered.errors, rules) : undefined;
            presented = presentRenderedOutput(rendered.text, allowHtml);
            // 普通回复与展示正则生成的片段也保留原位置，避免尾部状态栏移到台词前面。
            if (presented.htmls.length)
                parts = splitTemplateDisplay(hideIncompleteHtml(stripDisplayOpaqueMeta(rendered.text)).text);
            if (effectiveCardCss) {
                if (parts !== undefined) {
                    const enhanced = enhancePartsForCardCss(parts, effectiveCardCss);
                    if (enhanced.length !== parts.length || enhanced.some((part, i) => part !== parts[i])) {
                        parts = sanitizeTemplateDisplayParts(enhanced);
                        presented = {
                            htmls: parts.filter(part => part.kind === 'html').map(part => part.text),
                            text: parts.filter(part => part.kind === 'markdown' && Boolean(part.text.trim())).map(part => part.text).join('\n'),
                            ...(presented.pendingHtml ? { pendingHtml: true } : {}),
                        };
                    }
                }
                else {
                    const visible = hideIncompleteHtml(stripDisplayOpaqueMeta(rendered.text));
                    const baseParts = visible.text.trim() ? [{ kind: 'markdown', text: visible.text }] : [];
                    const enhanced = enhancePartsForCardCss(baseParts, effectiveCardCss);
                    if (enhanced.some(part => part.kind === 'html')) {
                        parts = sanitizeTemplateDisplayParts(enhanced);
                        presented = {
                            htmls: parts.filter(part => part.kind === 'html').map(part => part.text),
                            text: parts.filter(part => part.kind === 'markdown' && Boolean(part.text.trim())).map(part => part.text).join('\n'),
                            ...(visible.pendingHtml ? { pendingHtml: true } : {}),
                        };
                    }
                }
            }
        }
        else {
            let pendingHtml = false;
            if (allowHtml) {
                const visibleParts = [];
                for (const part of parts) {
                    if (part.kind !== 'markdown') {
                        visibleParts.push(part);
                        continue;
                    }
                    const visible = hideIncompleteHtml(part.text);
                    if (visible.pendingHtml === true) {
                        pendingHtml = true;
                        const previous = visibleParts.at(-1);
                        if (!visible.text.trim() && /^\s*<(?:script|style|template)(?=[\s/>]|$)/i.test(part.text)
                            && previous?.kind === 'html' && previous.title === undefined) {
                            visibleParts.pop();
                        }
                    }
                    if (visible.text.trim())
                        visibleParts.push({ ...part, text: visible.text });
                }
                parts = effectiveCardCss ? enhancePartsForCardCss(visibleParts, effectiveCardCss) : visibleParts;
            }
            const partHtmls = allowHtml ? parts.filter(part => part.kind === 'html').map(part => part.text) : [];
            const markdownText = parts.filter(part => part.kind === 'markdown' && Boolean(part.text.trim())).map(part => part.text).join('\n');
            // 纯 `<%= ... %>` / `@@message_formatting` 生成的无标题内联段落片段虽以 HTML 沙箱交付，
            // 仍需经 `presentRenderedOutput(..., true)` 为纯文本读取方保留正文；真卡面容器与 `<details>` 仍返回空串而非围栏源码。
            const untitledHtmlFallback = !markdownText && !pendingHtml && allowHtml
                ? parts.filter(part => part.kind === 'html' && part.title === undefined).map(part => part.text).join('\n')
                : '';
            presented = {
                htmls: partHtmls,
                text: markdownText || (untitledHtmlFallback ? presentRenderedOutput(untitledHtmlFallback, true).text : ''),
                ...(pendingHtml ? { pendingHtml: true } : {}),
            };
        }
        const htmls = presented.htmls;
        const cssTargetsDetails = cardCssAffectsPlainDetails(effectiveCardCss);
        const hasIframeHtml = allowHtml && (parts !== undefined
            ? parts.some(part => part.kind === 'html' && (part.title !== undefined || cssTargetsDetails || !isPlainDetailsHtml(part.text)))
            : htmls.some(html => cssTargetsDetails || !isPlainDetailsHtml(html)));
        // 纯文本及原生折叠 `<details>` 消息也承载后台脚本发布的选项，但不应为历史中的每个气泡
        // 重复传输完整消息与变量快照。整批渲染收敛后只按需读取一次同一份剧情快照与脚本/世界书。
        const helperLookup = allowHtml && messageId !== undefined && binding.storyId
            ? { messageId, hasIframeHtml, storyId: binding.storyId }
            : undefined;
        const corruptNotice = `[Tavern] ${CHAT_BOOK_CORRUPT_MESSAGE}`;
        const outputParts = chatBookCorrupt && parts !== undefined
            ? [...parts, { kind: 'markdown', text: corruptNotice }]
            : parts;
        return { ...(helperLookup ? { helperLookup } : {}), output: {
                ...(outputParts === undefined ? {} : { parts: outputParts }),
                ...(regexDiagnostics ? { regexDiagnostics } : {}),
                ...(effectiveCardCss ? { cardCss: effectiveCardCss } : {}),
                html: htmls[0] ?? null,
                htmls,
                // 坏聊天书时在展示正文尾部追加可见降级标记（不写日志、不改历史，修好后自动消失）。
                text: chatBookCorrupt ? `${presented.text}${presented.text ? '\n\n' : ''}${corruptNotice}` : presented.text,
                ...(presented.pendingHtml ? { pendingHtml: true } : {}),
                interactiveCards: settings.interactiveCards,
                whitelist,
                greetings,
                greetingIndex: activeGreetingIndex(binding.greetingIndex, greetings.length),
                canSwipeGreeting,
                ...(isGreeting ? { isGreeting: true } : {}),
                ...(greetingOptimization ? { greetingOptimization } : {}),
                userName: names.user,
                characterName: names.char,
            } };
    }
    async getHelperEventState(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getHelperEventState(this.ctx, this.state, request);
    }
    openHelperFrame(request) {
        return openHelperFrame(this.ctx, this.state, request);
    }
    async closeHelperFrame(request) {
        closeHelperFrame(this.state, request);
    }
    async getHelperSnapshot(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getHelperSnapshot(this.ctx, this.state, request.sessionId, request.messageId);
    }
    // MVU 准备与提交在剧情锁内经楼层 WAL 写入，只需等楼层提交；不等空闲记忆维护的辅助请求，
    // 否则客户端 20 秒请求超时会把正常排队误报为失败，状态栏也要等维护结束才更新。
    async prepareHelperMvuJob(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return prepareHelperMvuJob(this.ctx, this.state, request);
    }
    async enableHelperMvu(request) {
        await this.state.waitForSessionTasks(request.sessionId);
        return enableHelperMvu(this.ctx, this.state, request);
    }
    async abandonHelperMvu(request) {
        await this.state.waitForSessionTasks(request.sessionId);
        return abandonHelperMvu(this.state, request);
    }
    async commitHelperMvuJob(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return commitHelperMvuJob(this.ctx, this.state, request);
    }
    async getHelperScriptBundle(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        const result = await getHelperScriptBundle(this.ctx, this.state, request.sessionId);
        return result.snapshot ? { ...result, worldbooks: await getHelperWorldbookContext(this.state, request.sessionId, result.storyId) } : result;
    }
    getCharacterHelperScripts(request) {
        return this.state.getCharacterHelperScripts(request.cardId);
    }
    editHelperMessages(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => editHelperMessages(this.ctx, this.state, request.sessionId, request.messageId, request, helperFrameWriteGuard(this.state, request, request.frameLease)));
    }
    rebindHelperWorldbooks(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => rebindHelperWorldbooks(this.ctx, this.state, request.sessionId, request.messageId, request, helperFrameWriteGuard(this.state, request, request.frameLease)));
    }
    async getHelperWorldbookContext(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getHelperWorldbookContext(this.state, request.sessionId, request.storyId);
    }
    async helperWorldbookOperation(request) {
        const guard = helperFrameWriteGuard(this.state, request, request.frameLease);
        if (request.operation === 'get') {
            await this.state.waitForSessionCommits(request.sessionId);
            return helperWorldbookOperation(this.ctx, this.state, request.sessionId, request.messageId, request, guard);
        }
        return this.state.enqueueSessionTask(request.sessionId, () => helperWorldbookOperation(this.ctx, this.state, request.sessionId, request.messageId, request, guard));
    }
    async getSessionHelperScripts(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return this.state.getSessionHelperScripts(request.sessionId, request.storyId);
    }
    commitSessionHelperScripts(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => this.state.commitSessionHelperScripts(request.sessionId, request, helperFrameWriteGuard(this.state, request, request.frameLease)));
    }
    getHelperScriptLibrary(request) {
        return this.state.getHelperScriptLibrary(request.target);
    }
    saveHelperScriptLibrary(request) {
        return this.state.saveHelperScriptLibrary(request.target, request.revision, request.trees);
    }
    saveCharacterHelperScripts(request) {
        return this.state.saveCharacterHelperScripts(request.cardId, request.revision, request.trees);
    }
    commitHelperVariables(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => commitHelperVariables(this.ctx, this.state, request, helperFrameWriteGuard(this.state, request, request.frameLease)));
    }
    regenerate(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => regenerate(this.floorDeps(), request.sessionId, request.messageId, request.turn));
    }
    recoverFailedTurn(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => recoverFailedTurn(this.floorDeps(), request));
    }
    rollbackToFloor(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => rollbackToFloor(this.floorDeps(), request.sessionId, request.messageId, request.turn));
    }
    async getFloorUserMessage(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getFloorUserMessage(this.floorDeps(), request.sessionId, request.messageId);
    }
    editUserMessage(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => editUserMessage(this.floorDeps(), request.sessionId, request.messageId, request.text));
    }
    async getFloorAssistantMessage(request) {
        await this.state.waitForSessionCommits(request.sessionId);
        return getFloorAssistantMessage(this.floorDeps(), request.sessionId, request.messageId);
    }
    editAssistantMessage(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => editAssistantMessage(this.floorDeps(), request.sessionId, request.messageId, request.text));
    }
    continueFloor(request) {
        return this.state.enqueueSessionTask(request.sessionId, () => continueFloor(this.floorDeps(), request.sessionId, request.messageId));
    }
    /** impersonate 是带外一次性调用，不进会话串行队列（不改会话状态）。 */
    impersonate(request) {
        return impersonate({ ctx: this.ctx, state: this.state }, request.sessionId, request.hint);
    }
    // ── 记忆 ─────────────────────────────────────────────────────────────────
    async listStories(request) {
        return { items: await this.state.listStories(request.cardId) };
    }
    async getMemories(request) {
        const ws = await this.state.storyWorkspace(request.cardId, request.storyId);
        return { items: await ws.memory.list() };
    }
    async saveMemory(request) {
        // 面板/服务层非会话写路径一律经 withPanelWorkspaceLock（storyRoot → cardRoot 锁序，plainWorkspace 绝不记 WAL）：
        // 锁内复核 card.json/story.json 存在性，防止与 deleteCharacter 竞态时重建已删目录。
        return this.state.withPanelWorkspaceLock(request.cardId, request.storyId, async (ws) => {
            let entry;
            if (request.id) {
                entry = await ws.memory.update(request.id, { body: request.body, tags: request.tags, keys: request.keys }, { listMode: 'replace' });
                if (!entry)
                    throw new FloorError('memory-not-found', `记忆 ${request.id} 不存在`);
            }
            else {
                entry = await ws.memory.write({ body: request.body, tags: request.tags, keys: request.keys });
            }
            await rebuildIndex(ws.fs, estimateTokens);
            return { id: entry.id };
        }, () => new FloorError('card-not-found', `角色 ${request.cardId} 不存在`));
    }
    async deleteMemory(request) {
        // 面板写路径走 withPanelWorkspaceLock（理由同 saveMemory）。
        return this.state.withPanelWorkspaceLock(request.cardId, request.storyId, async (ws) => {
            const deleted = await ws.memory.delete(request.id);
            if (deleted) {
                await rebuildIndex(ws.fs, estimateTokens);
                const key = request.storyId ?? request.cardId;
                if (this.state.pendingMemoryCompress.has(key)) {
                    const stats = await ws.memory.stats();
                    if (stats.count <= this.state.config.memory.maxEntries && stats.tokens <= this.state.config.memory.maxTokens) {
                        this.state.pendingMemoryCompress.delete(key);
                    }
                }
            }
            return { deleted };
        }, () => new FloorError('card-not-found', `角色 ${request.cardId} 不存在`));
    }
    /** 无 LLM 的确定性归并：原文逐条保留，只减少条目数，不宣称减少 token。 */
    async getStoryRecovery(request) {
        const ws = await this.state.storyWorkspace(request.cardId, request.storyId);
        return { floors: await ws.wal.recoveringFloors() };
    }
    /** 恢复反复失败时的受控出口：只删游标与标记，不跳过撤销；调用方仍须重新回退该楼层。 */
    async resetStoryRecovery(request) {
        const ws = await this.state.storyWorkspace(request.cardId, request.storyId);
        return withWorkspaceLock(ws.fs.root, async () => {
            const floors = await ws.wal.recoveringFloors();
            for (const floor of floors)
                await ws.wal.resetRollbackCursor(floor);
            return { reset: floors };
        });
    }
    async compressMemories(request) {
        // 面板写路径走 withPanelWorkspaceLock（理由同 saveMemory）。
        return this.state.withPanelWorkspaceLock(request.cardId, request.storyId, async (ws) => {
            const batch = await ws.memory.oldest(this.state.config.memory.compressBatch);
            if (batch.length < 2)
                return { merged: 0 };
            const merged = batch.map((b, i) => `${i + 1}. ${b.body}`).join('\n');
            // 顺序与 memoryMaintenance.compressOldestMemories 一致：先落合并条目成功后再归档原条目——
            // 先归档的话，合并写失败会让整批从活跃库消失（丢事实）；反过来写失败批次原样保留可重试，
            // 归档中途失败的最坏结果只是新旧并存，下次压缩把残余再合并一次，有冗余但不丢事实。
            const count = await ws.memory.mergeBatch(batch, merged, 'merge');
            await rebuildIndex(ws.fs, estimateTokens);
            const key = request.storyId ?? request.cardId;
            if (count > 0 && this.state.pendingMemoryCompress.has(key)) {
                const stats = await ws.memory.stats();
                if (stats.count <= this.state.config.memory.maxEntries && stats.tokens <= this.state.config.memory.maxTokens) {
                    this.state.pendingMemoryCompress.delete(key);
                }
            }
            return { merged: count };
        }, () => new FloorError('card-not-found', `角色 ${request.cardId} 不存在`));
    }
    // ── 世界状态 ──────────────────────────────────────────────────────────────
    async getWorldDeltas(request) {
        const ws = await this.state.storyWorkspace(request.cardId, request.storyId);
        return { items: await ws.deltas.list({ includeRevoked: true }) };
    }
    async revokeWorldDelta(request) {
        // 面板写路径走 withPanelWorkspaceLock（理由同 saveMemory）。
        return this.state.withPanelWorkspaceLock(request.cardId, request.storyId, async (ws) => {
            const revoked = await ws.deltas.revoke(request.id);
            if (revoked)
                await rebuildIndex(ws.fs, estimateTokens);
            return { revoked };
        }, () => new FloorError('card-not-found', `角色 ${request.cardId} 不存在`));
    }
    async addWorldDelta(request) {
        if (!request.content?.trim())
            throw new FloorError('invalid-delta', '世界状态内容不能为空');
        // 面板写路径走 withPanelWorkspaceLock（理由同 saveMemory）。
        return this.state.withPanelWorkspaceLock(request.cardId, request.storyId, async (ws) => {
            const delta = await ws.deltas.append({
                type: request.type,
                ref: request.ref ?? null,
                content: request.content.trim(),
                keys: request.keys ?? [],
                order: request.order ?? 100,
                sourceRange: 'manual',
                expires: null,
            });
            await rebuildIndex(ws.fs, estimateTokens);
            return { id: delta.id };
        }, () => new FloorError('card-not-found', `角色 ${request.cardId} 不存在`));
    }
    async exportMergedLorebook(request) {
        const charWs = await this.state.loadCharacter(request.cardId);
        if (!charWs)
            throw new FloorError('card-not-found', `角色 ${request.cardId} 不存在`);
        const [ws, originals] = await Promise.all([
            this.state.storyWorkspace(request.cardId, request.storyId),
            this.state.loadCharacterLorebookEntries(request.cardId),
        ]);
        const deltas = await ws.deltas.list();
        const merged = mergeDeltasForExport(originals, deltas);
        return { json: exportLorebook(merged, charWs.card.name) };
    }
    // ── 调试 ─────────────────────────────────────────────────────────────────
    getTriggerLog(request) {
        return { log: this.state.triggerLogs.get(request.sessionId) ?? null };
    }
    async previewPrompt(request) {
        const agent = this.ctx.agents.get(request.sessionId);
        if (!agent)
            throw new FloorError('session-not-live', `会话 ${request.sessionId} 不在线，无法预览（请先打开该会话）`);
        const llm = this.ctx.get('llm');
        const result = await runTavernPipeline({ state: this.state, sessionId: request.sessionId, agent, llm, mode: 'preview' });
        if (!result)
            throw new FloorError('no-binding', '当前会话未绑定 Tavern 角色卡');
        return {
            actualRequest: this.state.requestDiagnostics.get(request.sessionId) ?? null,
            cacheUsage: sessionCacheUsage(agent.session),
            standing: result.standing,
            turnContext: result.turnContext,
            system: result.system,
            messages: result.messages,
            logLines: result.logLines,
            worldInfoBudget: result.wiBudget,
            assembleBudget: result.assembled.stats,
        };
    }
    /**
     * 上下文占用（宿主 rc.2 起 sessionProjections.stateOf 只读 token-meter 投影）。
     * 会话不在线、宿主未挂投影或尚无数据时 usage=null，调用方按未知处理。
     */
    getContextUsage(request) {
        const session = this.ctx.sessions.get(request.sessionId);
        if (!session)
            return { usage: null, staleTurnContext: null };
        // 旧 tavern:turn 快照只在非 DeepSeek 投影通道真正发给模型；投影通道仍报告数量，标记为已剔除。
        const agent = this.ctx.agents?.get(request.sessionId);
        const projected = Boolean(this.state.presetAdapter) && agent !== undefined
            && sessionModelRoute(agent).provider === PRESET_ADAPTER_SOURCE_PROVIDER;
        // 辅助诊断不能拖垮用量本身：读取会话历史失败时只是不报告累积。
        let staleTurnContext = null;
        try {
            staleTurnContext = { ...measureStaleTurnContext(session), projected };
        }
        catch {
            staleTurnContext = null;
        }
        const projections = this.ctx.get('sessionProjections');
        const pressure = projections?.stateOf?.(session, 'contextPressure');
        if (!pressure || typeof pressure.surfaceTokens !== 'number')
            return { usage: null, staleTurnContext };
        // token-meter 的状态是 { nodes, breakdown: {...} }；此前按扁平对象读取，三项恒为 null。
        const breakdown = projections?.stateOf?.(session, 'contextBreakdown')?.breakdown;
        const percent = typeof pressure.pressureTokens === 'number' && typeof pressure.contextWindow === 'number' && pressure.contextWindow > 0
            ? Math.round((pressure.pressureTokens / pressure.contextWindow) * 100)
            : null;
        return {
            usage: {
                surfaceTokens: pressure.surfaceTokens,
                pressureTokens: pressure.pressureTokens ?? null,
                contextWindow: pressure.contextWindow ?? null,
                percent,
                systemTokens: breakdown?.systemTokens ?? null,
                toolsTokens: breakdown?.toolsTokens ?? null,
                messageTokens: breakdown?.messageTokens ?? null,
            },
            staleTurnContext,
        };
    }
    /** 关于页只读取本机版本；版本检查按需联网，不提供安装执行入口。 */
    pluginAboutReader;
    get aboutReader() {
        return this.pluginAboutReader ??= createPluginAboutReader({ hostProfile: this.ctx.get('profileContext') });
    }
    getPluginAbout(_request) {
        return this.aboutReader.getPluginAbout();
    }
    checkPluginUpdate(_request) {
        return this.aboutReader.checkPluginUpdate();
    }
    /** Tavern 数据目录（$DSH_HOME/dsh-tavern），设置面板展示用。 */
    getDataInfo(_request) {
        return { dataHome: this.state.paths.root };
    }
    async getAvatar(request) {
        const charWs = await this.state.loadCharacter(request.cardId);
        if (!charWs)
            return { dataUrl: null };
        const ws = await this.state.workspace(request.cardId);
        // 指纹一致直接回缓存：一次 stat 代替全文读 + Base64 编码（指纹口径见 avatarCache 注释）。
        const info = await ws.fs.stat('card.png');
        const fingerprint = info ? `${info.mtimeMs}:${info.size}` : 'missing';
        const cacheKey = process.platform === 'win32' ? request.cardId.toLowerCase() : request.cardId;
        const cached = this.avatarCache.get(cacheKey);
        if (cached && cached.fingerprint === fingerprint) {
            this.avatarCache.delete(cacheKey);
            this.avatarCache.set(cacheKey, cached);
            return { dataUrl: cached.dataUrl };
        }
        const bytes = info ? await ws.fs.readBytes('card.png') : null;
        const dataUrl = bytes ? `data:image/png;base64,${Buffer.from(bytes).toString('base64')}` : null;
        if (this.avatarCache.size >= AVATAR_CACHE_MAX && !this.avatarCache.has(cacheKey)) {
            const oldest = this.avatarCache.keys().next().value;
            if (oldest !== undefined)
                this.avatarCache.delete(oldest);
        }
        this.avatarCache.delete(cacheKey);
        this.avatarCache.set(cacheKey, { fingerprint, dataUrl });
        return { dataUrl };
    }
    floorDeps() {
        return { ctx: this.ctx, state: this.state };
    }
}
export function createTavernService(ctx, state, settingsScope) {
    return new TavernService(ctx, state, settingsScope);
}
