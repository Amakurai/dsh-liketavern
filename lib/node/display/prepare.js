/** 为单条消息准备展示计划。检查历史快照、拼接续写并决定是否需要隔离执行展示正则。 */
import { needsMvuStatusPlaceholder, MVU_STATUS_PLACEHOLDER } from '../../core/mvuStatusDisplay.js';
import { isolated } from '../isolated.js';
import { hasFragmentHtml, presentTemplateDisplayResult } from '../templateDisplay.js';
import { hasApplicableOrMalformedRegex } from '../../core/regex.js';
import { hideIncompleteHtml, presentRenderedOutput, stripDisplayOpaqueMeta } from '../../core/displaySanitize.js';
import { splitTemplateDisplay, TEMPLATE_DISPLAY_PARTS_VERSION } from '../../core/templateDisplay.js';
import { expandIdentityMacros } from '../../core/macros.js';
import { activeGreetingIndex, isTavernGreetingEvent } from '../../core/greetingLog.js';
import { isGreetingHtmlMode, sanitizeGreetingForPrompt } from '../../core/greetingSanitize.js';
import { hasEjs } from '../../core/template.js';
import { templateTextHash } from '../../state/template.js';
import { matchesGreetingDisplay } from '../../state/greetingDisplay.js';
import { displayAssistantDepthAt, displaySessionEventAt } from '../sessionEvents.js';
import { continuationDisplayText } from '../../core/continuationDisplay.js';
import { isolateContinuationBody, restoreBodyTags } from './continuationBody.js';
import { presentDisplay } from './present.js';
/** 只对宿主的首条开场白尝试还原原稿。旧会话只能说明本次请求副本会发生的净化。 */
async function resolveGreeting(scope, request, text) {
    const { settings } = scope;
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
    return { effectiveText, isGreeting, greetingOptimization };
}
export async function prepareDisplay(scope, request) {
    const text = request.text ?? '';
    const { settings, liveEvents, canSwipeGreeting } = scope;
    const whitelist = [...settings.cardNetworkWhitelist];
    const binding = await scope.binding();
    if (!binding) {
        const presented = presentRenderedOutput(text, settings.interactiveCards);
        return { kind: 'ready', draft: { output: {
                    ...presented,
                    ...(presented.htmls.length ? { parts: splitTemplateDisplay(hideIncompleteHtml(stripDisplayOpaqueMeta(text)).text) } : {}),
                    interactiveCards: settings.interactiveCards,
                    whitelist,
                    greetings: [],
                    greetingIndex: 0,
                    canSwipeGreeting: false,
                } } };
    }
    const allowHtml = settings.interactiveCards && binding.interactiveCards !== false;
    const { renderContext, hasRenderRegex, hasDepthRenderRegex, names, greetings, cardCss } = await scope.assets();
    const { rules, macroCtx } = renderContext;
    const { effectiveText, isGreeting, greetingOptimization } = await resolveGreeting(scope, request, text);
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
        if (request.messageId !== undefined) {
            const event = displaySessionEventAt(await scope.displayEvents(), request.messageId);
            if (!event || !isTavernGreetingEvent(event)) {
                throw new Error('该回复的模板未成功提交或已被编辑；请查看触发日志，不会在刷新时重新执行写入');
            }
        }
        // 开场白/独立展示没有楼层，仅执行临时副本；浏览器传入文本永远不能落盘变量。
        // 只读展示：坏聊天书降级为「本次未注入」并回传标记，不因一本坏书让整条气泡渲染失败。
        const preview = await scope.previewContext();
        chatBookCorrupt = preview.chatBookCorrupt;
        const result = await isolated('template', {
            texts: [named],
            context: { ...preview.context, history: [], now: Date.now(), seed: 1, phase: 'render' },
            ...(hasRenderRegex ? { preserveCustomTags: true } : {}),
        });
        named = result.texts[0];
        templateParts = result.parts[0];
    }
    let expandedParts = templateParts?.map(part => ({ ...part, text: expandIdentityMacros(part.text, names) }));
    let continuationReplaced = false;
    // 机读 opener 与未完成卡面可能在前文；只读已提交模板快照，不能借续写重跑旧模板。
    const { messageId } = request;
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
    const effectiveRenderRegex = hasRenderRegex && hasApplicableOrMalformedRegex(rules, { scope: 'output', timing: 'render', ...(renderDepth !== undefined ? { depth: renderDepth } : {}) });
    if (expandedParts !== undefined && effectiveRenderRegex && rawCachedText !== undefined && !continuationReplaced) {
        const slice = isolateContinuationBody(rawNamed, named, expandedParts, rawCachedText, cachedBodySlice, names);
        expandedParts = restoreBodyTags(slice, expandedParts);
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
    const meta = {
        allowHtml,
        effectiveCardCss: allowHtml && cardCss ? cardCss : '',
        messageId,
        storyId: binding.storyId,
        chatBookCorrupt,
        base: {
            interactiveCards: settings.interactiveCards,
            whitelist,
            greetings,
            greetingIndex: activeGreetingIndex(binding.greetingIndex, greetings.length),
            canSwipeGreeting,
            ...(isGreeting ? { isGreeting: true } : {}),
            ...(greetingOptimization ? { greetingOptimization } : {}),
            userName: names.user,
            characterName: names.char,
        },
    };
    const placeholder = appendMvuPlaceholder ? { appendMvuPlaceholder: true } : undefined;
    if (!effectiveRenderRegex) {
        // 无第三方正则时只做可信展示转换，模板本身已经在 worker 内求值。
        const content = expandedParts === undefined
            ? { text: named }
            : presentTemplateDisplayResult(expandedParts, [], macroCtx, renderDepth, placeholder);
        return { kind: 'ready', draft: presentDisplay(meta, content, 'regexDiagnostics' in content ? content.regexDiagnostics : undefined) };
    }
    const depth = renderDepth === undefined ? {} : { depth: renderDepth };
    return {
        kind: 'job',
        context: renderContext,
        meta,
        item: expandedParts === undefined
            ? { kind: 'render', text: named, ...depth }
            : { kind: 'display', parts: expandedParts, ...depth, ...placeholder },
    };
}
