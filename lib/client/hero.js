import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
/**
 * 新会话英雄区的角色卡选择（slot conversation.input.dock）。
 *
 * 平台英雄行只有 workspace / agentPreset 两个座位，角色芯片经 portal 并入该行。
 * 选中角色卡后先预览开场白，点「开始对话」再写入日志；封面 HTML 在聊天区渲染。
 * 开场白 swipe 也可在进入对话之后的 assistant 工具栏右侧使用。
 */
import { describeError } from '../core/guards.js';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconChevronLeftOutlineMedium, IconChevronRightOutlineMedium, MarkdownText, } from '@deepseek-ai/dsh-client-ui-primitives';
import { CharacterPicker, rememberCharacter } from './characterPicker.js';
import { BINDING_CHANGED_EVENT } from './actions.js';
import { CHARACTER_CHANGED_EVENT, cachedAvatar, cachedCharacterDetail, invalidateCharacter, invalidateSessionBinding } from './cache.js';
import { bindingFromDefaults } from './chip.js';
import { useDisplaySettingsRevision, useGreetingHtmlMode } from './displayPrefs.js';
import { guardDisplay, isDisplayMetaLimitMessage } from './displayGuard.js';
import { useMarkdownLabels, useT } from './i18n.js';
import { isTavernSession } from './mode.js';
import { remoteIdentity } from './remoteIdentity.js';
import { useSessionView } from './sessionViews.js';
import { TavernSeatChip } from './seatChip.js';
import { GreetingOptimizationDialog, PlainDetailsFoldView, formatCompactCount, greetingSavedPercent } from './speech.js';
import { Avatar, Btn, Err, errOf, Skeleton, useLoader } from './util.js';
import { createTurnRandom, expandMacros, hashToSeed } from '../core/macros.js';
import { cardGreetingVariants } from '../core/greetingLog.js';
import { sanitizeGreetingForPrompt } from '../core/greetingSanitize.js';
import { normalizeHostMarkdown } from '../core/hostMarkdown.js';
import { DEFAULT_USER_NAME } from '../core/persona.js';
import { formatPlainDetailsText, parsePlainDetailsBlocks } from '../core/plainDetails.js';
import { disableInteractiveParts } from '../core/templateDisplay.js';
import './styles.js';
/** 英雄区写操作的有界等待：宿主 RPC 可能永不返回，超时必须明确失败而不是无限等待。 */
const HERO_WRITE_TIMEOUT_MS = 20_000;
/** race 出结果或超时后立即清掉定时器；卸载后不再排队。 */
function withWriteTimeout(pending, ms, onTimeout) {
    let timer;
    return Promise.race([
        pending,
        new Promise((_resolve, reject) => { timer = setTimeout(() => reject(onTimeout()), ms); }),
    ]).finally(() => { if (timer !== undefined)
        clearTimeout(timer); });
}
/** 真实宿主 MarkdownText 经 React.memo 包装（typeof === 'object'），轻量测试 mock 省略该导出时安全回退纯文本。 */
function resolveMarkdownText() {
    try {
        const component = MarkdownText;
        return typeof component === 'function' || (typeof component === 'object' && component !== null) ? component : null;
    }
    catch {
        return null;
    }
}
/** 开场白只读展示与聊天共用服务端处理；纯 `<details>` 渲染为原生折叠，真实互动 HTML 只提示，避免源码泄露或提前执行脚本。 */
function GreetingPreview(props) {
    const t = useT();
    const markdownLabels = useMarkdownLabels();
    const displaySettingsRevision = useDisplaySettingsRevision();
    const greetingHtmlMode = useGreetingHtmlMode();
    const [inspectOpen, setInspectOpen] = useState(false);
    const optimizationPreview = useMemo(() => {
        const mode = greetingHtmlMode === 'off' ? 'plain-text' : greetingHtmlMode;
        const result = sanitizeGreetingForPrompt(props.text, mode);
        if (!result.stripped)
            return null;
        const pct = greetingSavedPercent(result.rawChars, result.promptChars, result.rawTokensEst, result.promptTokensEst);
        if (greetingHtmlMode !== 'off') {
            return { kind: 'active', result, pct };
        }
        if (result.rawChars - result.promptChars >= 2000 && pct >= 25) {
            return { kind: 'tip', result, pct };
        }
        return null;
    }, [props.text, greetingHtmlMode]);
    const preview = useLoader(() => props.remote.renderOutputText({ sessionId: props.sessionId, text: props.text }), [
        props.remote,
        props.sessionId,
        props.text,
        props.interactiveCards,
        props.cardId,
        props.characterRevision,
        props.presetId,
        props.personaId,
        props.lorebookKey,
        props.worldInfoKey,
        props.helperMvu,
        displaySettingsRevision,
    ]);
    if (preview.state.status === 'error') {
        const message = isDisplayMetaLimitMessage(preview.state.message) ? t('speech.metaLimit') : preview.state.message;
        return _jsx("div", { className: "dsh-tavern-hero-quote", children: _jsx(Err, { message: message }) });
    }
    if (preview.state.status !== 'ready')
        return _jsx("div", { className: "dsh-tavern-hero-quote", children: _jsx(Skeleton, {}) });
    const value = preview.state.value;
    const interactive = props.interactiveCards !== false && value.interactiveCards !== false;
    const RichMarkdown = resolveMarkdownText();
    const hasRichMarkdown = RichMarkdown !== null;
    const rawParts = value.parts && value.parts.length > 0
        ? value.parts
        : [
            ...(value.text ? [{ kind: 'markdown', text: value.text }] : []),
            ...(value.htmls?.length ? value.htmls : value.html ? [value.html] : []).map((html) => ({
                kind: 'html',
                text: html,
            })),
        ];
    const displayParts = interactive
        ? rawParts
        : rawParts.some((part) => part.kind === 'html')
            ? guardDisplay(() => disableInteractiveParts(rawParts))
            : rawParts;
    if (!displayParts)
        return _jsx("div", { className: "dsh-tavern-hero-quote", children: _jsx(Err, { message: t('speech.metaLimit') }) });
    const richNodes = [];
    const chunks = [];
    let hasInteractiveHtml = false;
    displayParts.forEach((part, index) => {
        if (part.kind === 'markdown') {
            const shown = interactive ? normalizeHostMarkdown(part.text) : part.text;
            if (!shown.trim())
                return;
            if (RichMarkdown) {
                richNodes.push(_jsx(RichMarkdown, { text: shown, streaming: false, labels: markdownLabels }, `md:${index}`));
            }
            else {
                chunks.push(shown);
            }
            return;
        }
        if (!interactive)
            return;
        const details = part.title === undefined ? parsePlainDetailsBlocks(part.text) : null;
        if (details) {
            if (RichMarkdown) {
                richNodes.push(_jsx(Fragment, { children: details.map((block, foldIndex) => (_jsx(PlainDetailsFoldView, { block: block, defaultSummary: t('speech.detailsSummary'), labels: markdownLabels }, `plain-fold:${index}:${foldIndex}`))) }, `fold-group:${index}`));
            }
            else {
                const expanded = formatPlainDetailsText(details);
                if (expanded.trim())
                    chunks.push(expanded);
            }
        }
        else {
            hasInteractiveHtml = true;
        }
    });
    const visibleText = chunks.join('\n\n');
    return (_jsxs(_Fragment, { children: [hasRichMarkdown
                ? richNodes.length > 0 ? _jsx("div", { className: "dsh-tavern-hero-quote is-rich", children: richNodes }) : null
                : visibleText.trim() ? _jsx("div", { className: "dsh-tavern-hero-quote", children: visibleText }) : null, interactive && value.pendingHtml ? _jsx("div", { className: "dsh-tavern-muted", role: "status", children: t('speech.cardIncomplete') }) : null, (hasInteractiveHtml || optimizationPreview) && (_jsxs("div", { className: "dsh-tavern-hero-hints", children: [hasInteractiveHtml ? _jsx("div", { className: "dsh-tavern-hero-interactiveHint", children: t('hero.interactiveGreeting') }) : null, optimizationPreview?.kind === 'active' && (_jsxs(_Fragment, { children: [_jsx("button", { type: "button", className: "dsh-tavern-hero-optHint is-active is-clickable", "data-tavern-hero-opt-inspect": "true", onClick: () => setInspectOpen(true), children: t('hero.greetingOptimizationActive', {
                                    mode: t(greetingHtmlMode === 'strip-code' ? 'speech.greetingOptimizedMode.stripCode' : 'speech.greetingOptimizedMode.plainText'),
                                    raw: formatCompactCount(optimizationPreview.result.rawChars),
                                    prompt: formatCompactCount(optimizationPreview.result.promptChars),
                                    pct: optimizationPreview.pct,
                                }) }), inspectOpen && greetingHtmlMode !== 'off' && (_jsx(GreetingOptimizationDialog, { open: inspectOpen, onClose: () => setInspectOpen(false), opt: {
                                    mode: greetingHtmlMode,
                                    scope: 'host-history',
                                    rawChars: optimizationPreview.result.rawChars,
                                    promptChars: optimizationPreview.result.promptChars,
                                    rawTokensEst: optimizationPreview.result.rawTokensEst,
                                    promptTokensEst: optimizationPreview.result.promptTokensEst,
                                    ...(optimizationPreview.result.placeholderFallback ? { placeholderFallback: true } : {}),
                                }, promptText: optimizationPreview.result.promptText }))] })), optimizationPreview?.kind === 'tip' && (_jsx("div", { className: "dsh-tavern-hero-optHint", children: t('hero.greetingOptimizationTip', {
                            rawTokens: formatCompactCount(optimizationPreview.result.rawTokensEst),
                            pct: optimizationPreview.pct,
                        }) }))] }))] }));
}
/** 芯片只能并入英雄行，绝不能塞进模式选择按钮内部（会把菜单点坏）。 */
function isSafeChipHost(el, from) {
    return el.tagName !== 'BUTTON' && el.closest('button') === null && el !== from && !from.contains(el);
}
/** 从 dock 节点向上找英雄芯片行（workspace + 模式选择所在的 flex 行）。 */
function findHeroChipRow(from) {
    const seat = from?.closest('[data-composer-seat]');
    if (!(seat instanceof HTMLElement) || !from)
        return null;
    let node = from;
    while (node && node !== seat) {
        const prev = node.previousElementSibling;
        if (prev instanceof HTMLElement && isSafeChipHost(prev, from) && prev.querySelector('button[aria-haspopup="menu"]')) {
            return prev;
        }
        node = node.parentElement;
    }
    const buttons = Array.from(seat.querySelectorAll('button[aria-haspopup="menu"]')).filter((b) => !b.closest('[data-tavern-hero-seat]'));
    for (const btn of buttons) {
        let parent = btn.parentElement;
        while (parent && parent !== seat) {
            if (isSafeChipHost(parent, from) &&
                getComputedStyle(parent).display === 'flex' &&
                parent.querySelectorAll('button[aria-haspopup="menu"]').length >= 2) {
                return parent;
            }
            parent = parent.parentElement;
        }
    }
    return null;
}
function greetingVariants(detail) {
    return cardGreetingVariants(detail.firstMes, detail.alternateGreetings);
}
/** 会话切换或重连 remote 时卸载旧选择器，异步结果不能把忙碌态、错误或弹窗带到新会话。 */
export function TavernHeroCharacter(props) {
    return _jsx(HeroCharacterSession, { ...props }, `${remoteIdentity(props.remote)}:${props.sessionId}`);
}
function HeroCharacterSession(props) {
    const { remote, sessionId, session } = props;
    const t = useT();
    const tavern = isTavernSession(props.useSessions, sessionId);
    // 英雄区只在会话被显示时挂载；登记后无会话补偿与消息排版都能判断当前视图。
    useSessionView(sessionId, tavern);
    const eligible = tavern && session?.blank === true && session.promptAttempted !== true;
    const [entered, setEntered] = useState(false);
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; };
    }, []);
    const dockRef = useRef(null);
    const [chipHost, setChipHost] = useState(null);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    // 空白判定涉及写操作，不使用可能仍缓存着「未开始」的绑定快照。
    const bindingLoader = useLoader(() => remote.getSessionBinding({ sessionId }), [sessionId], eligible);
    const lastBinding = useRef(null);
    if (lastBinding.current && lastBinding.current.sessionId !== sessionId) {
        lastBinding.current = null;
    }
    if (bindingLoader.state.status === 'ready') {
        lastBinding.current = {
            sessionId,
            binding: bindingLoader.state.value.binding,
            userName: bindingLoader.state.value.userName || DEFAULT_USER_NAME,
        };
    }
    const started = bindingLoader.state.status === 'ready' && bindingLoader.state.value.conversationStarted;
    const showHero = eligible && !entered && !started;
    useEffect(() => {
        if (eligible && started)
            void props.sessions.refresh?.().catch(() => { });
    }, [eligible, started, props.sessions]);
    // 重载期间保留同一会话的已知绑定，切开场白时不卸载预览卡片、不丢失键盘焦点。
    const binding = bindingLoader.state.status === 'ready'
        ? bindingLoader.state.value.binding
        : bindingLoader.state.status === 'loading' && lastBinding.current?.sessionId === sessionId
            ? lastBinding.current.binding
            : null;
    const userName = bindingLoader.state.status === 'ready'
        ? (bindingLoader.state.value.userName || DEFAULT_USER_NAME)
        : bindingLoader.state.status === 'loading' && lastBinding.current?.sessionId === sessionId
            ? lastBinding.current.userName
            : DEFAULT_USER_NAME;
    const charsLoader = useLoader(() => remote.listCharacters({}), [sessionId], showHero);
    const characters = charsLoader.state.status === 'ready' ? charsLoader.state.value.items : [];
    const detailLoader = useLoader(() => cachedCharacterDetail(remote, binding.cardId), [binding?.cardId], showHero && binding !== null);
    const avatarLoader = useLoader(() => cachedAvatar(remote, binding.cardId), [binding?.cardId], showHero && binding !== null);
    useEffect(() => {
        if (!showHero || !binding)
            return;
        const onCharacterChanged = (event) => {
            if (event.detail !== binding.cardId)
                return;
            detailLoader.reload();
            avatarLoader.reload();
            charsLoader.reload();
        };
        window.addEventListener(CHARACTER_CHANGED_EVENT, onCharacterChanged);
        return () => window.removeEventListener(CHARACTER_CHANGED_EVENT, onCharacterChanged);
    }, [showHero, binding?.cardId, detailLoader.reload, avatarLoader.reload, charsLoader.reload]);
    /** 用户正在点选角色：不要把刚写入的绑定当成「上次留下的」清掉。 */
    const picking = useRef(false);
    /** 外部（如头部 chip）已修改当前会话绑定：取消本会话的自动清扫，避免误删刚保存的绑定。 */
    const externalBindingChanged = useRef(false);
    /** 区分自身清扫派发的绑定变更事件与外部保存事件。 */
    const dispatchingSweep = useRef(false);
    /** 选卡/开聊/切开场白共用同步互斥锁，防止 React 提交 busy 前连点触发并发写入。 */
    const writing = useRef(false);
    /** 进行中的陈旧绑定清扫；点选角色要等它结束（有界），不再用定时器轮询。 */
    const clearing = useRef(null);
    const clearingSerial = useRef(0);
    /** 每个空白会话只清一次陈旧绑定；失败不算完成，可显式重试。 */
    const sweptSession = useRef(null);
    const [sweepRetry, setSweepRetry] = useState(0);
    const [sweepFailed, setSweepFailed] = useState(false);
    useEffect(() => {
        sweptSession.current = null;
        picking.current = false;
        externalBindingChanged.current = false;
        setSweepFailed(false);
    }, [sessionId]);
    useEffect(() => {
        if (!showHero)
            return;
        const onChanged = (e) => {
            const target = e.detail;
            if (!target || target === sessionId) {
                if (!dispatchingSweep.current && target === sessionId) {
                    externalBindingChanged.current = true;
                    sweptSession.current = sessionId;
                    setSweepFailed(false);
                }
                bindingLoader.reload();
            }
        };
        window.addEventListener(BINDING_CHANGED_EVENT, onChanged);
        return () => window.removeEventListener(BINDING_CHANGED_EVENT, onChanged);
        // reload 随 loader 每次 render 换新引用，只跟会话走。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showHero, sessionId]);
    // 新对话常会复用仍空白的 Tavern 会话；清掉上次留下的角色绑定，才能切回其他模式。
    useEffect(() => {
        if (!showHero) {
            picking.current = false;
            return;
        }
        if (picking.current || externalBindingChanged.current || busy || clearing.current)
            return;
        if (bindingLoader.state.status !== 'ready')
            return;
        if (sweptSession.current === sessionId)
            return;
        sweptSession.current = sessionId;
        if (!binding)
            return;
        const serial = ++clearingSerial.current;
        clearing.current = (async () => {
            try {
                if (picking.current || externalBindingChanged.current)
                    return;
                // 宿主写入可能永不返回；有界等待，超时明确失败而不是无上限轮询。
                const r = await withWriteTimeout(remote.clearSessionBinding({ sessionId, onlyIfBlank: true }), HERO_WRITE_TIMEOUT_MS, () => new Error(t('util.loadTimeout')));
                if (picking.current || externalBindingChanged.current || !alive.current)
                    return;
                const err = errOf(r);
                if (err) {
                    sweptSession.current = null;
                    setSweepFailed(true);
                    setError(err);
                    return;
                }
                if (r.ok && !r.value.cleared)
                    setEntered(true);
                setSweepFailed(false);
                invalidateSessionBinding(sessionId);
                dispatchingSweep.current = true;
                try {
                    window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId }));
                }
                finally {
                    dispatchingSweep.current = false;
                }
                bindingLoader.reload();
            }
            catch (cause) {
                if (!alive.current || externalBindingChanged.current)
                    return;
                if (picking.current) {
                    // 用户已开始选卡：仍提示清扫失败/超时，但不能重置 sweptSession 或置 sweepFailed，
                    // 否则选卡完成后会把刚选好的新角色当成陈旧绑定再次清扫。
                    setError(describeError(cause));
                    return;
                }
                // 失败不能消费一次性标记：留出重试入口，避免陈旧绑定继续被用来开始对话。
                sweptSession.current = null;
                setSweepFailed(true);
                setError(describeError(cause));
            }
        })().finally(() => { if (clearingSerial.current === serial)
            clearing.current = null; });
        // reload 随 loader 每次 render 换新引用；只跟空白会话上的陈旧绑定走。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showHero, bindingLoader.state.status, binding?.cardId, sessionId, sweepRetry]);
    useLayoutEffect(() => {
        if (!showHero) {
            setChipHost(null);
            return;
        }
        let currentHost = null;
        const apply = () => {
            const host = findHeroChipRow(dockRef.current);
            currentHost = host;
            setChipHost((prev) => (prev === host ? prev : host));
            return host;
        };
        const initial = apply();
        const seat = dockRef.current?.closest('[data-composer-seat]');
        if (seat instanceof HTMLElement) {
            const obs = new MutationObserver(() => {
                if (currentHost && currentHost.isConnected && seat.contains(currentHost))
                    return;
                apply();
            });
            obs.observe(seat, { childList: true, subtree: true });
            return () => obs.disconnect();
        }
        if (initial)
            return;
        const obs = new MutationObserver(() => {
            if (apply())
                obs.disconnect();
        });
        obs.observe(document.body, { childList: true, subtree: true });
        const timer = window.setTimeout(() => {
            apply();
            obs.disconnect();
        }, 2000);
        return () => {
            obs.disconnect();
            window.clearTimeout(timer);
        };
    }, [showHero, sessionId, binding?.cardId]);
    const mountNowRef = useRef(null);
    if (mountNowRef.current === null)
        mountNowRef.current = new Date();
    const detail = detailLoader.state.status === 'ready' ? detailLoader.state.value : null;
    const selected = binding ? characters.find((c) => c.cardId === binding.cardId) : undefined;
    const chipLabel = binding ? (detail?.name ?? selected?.name ?? binding.cardName ?? t('hero.characterFallback')) : t('hero.pickCharacter');
    const variants = detail ? greetingVariants(detail) : [];
    // 编辑角色卡会缩短开场白列表，旧空白会话仍可能保存着原下标。预览、计数与
    // 键盘翻页都以同一安全下标为准，避免正文回退到第一条却显示成“8/2”。
    const storedGreetingIndex = binding?.greetingIndex ?? 0;
    const greetingIndex = Number.isSafeInteger(storedGreetingIndex)
        && storedGreetingIndex >= 0 && storedGreetingIndex < variants.length ? storedGreetingIndex : 0;
    const rawVariant = detail ? (variants[greetingIndex] ?? variants[0] ?? '') : '';
    const charName = detail?.characterName ?? detail?.name ?? chipLabel;
    // 与服务端 floors.ts 保持一致：展开 `{{// ...}}`、`{{trim}}`、`{{pick}}`、`{{random}}` 等宏，
    // 让纯注释开场白被识别为空，并避免 `<details>\n{{// ...}}\n<summary>` 在预览中被误判为互动卡。
    const greetingText = useMemo(() => {
        if (!detail)
            return '';
        return expandMacros(rawVariant, {
            char: charName,
            user: userName,
            pickSeed: sessionId,
            random: createTurnRandom(hashToSeed(`${sessionId}\0${greetingIndex}`)),
        }, mountNowRef.current);
    }, [detail, rawVariant, charName, userName, sessionId, greetingIndex]);
    const hasAnyGreeting = useMemo(() => {
        if (!detail)
            return false;
        if (greetingText.trim() !== '')
            return true;
        return variants.some((v, idx) => idx !== greetingIndex && expandMacros(v, {
            char: charName,
            user: userName,
            pickSeed: sessionId,
            random: createTurnRandom(hashToSeed(`${sessionId}\0${idx}`)),
        }, mountNowRef.current).trim() !== '');
    }, [detail, greetingText, greetingIndex, variants, charName, userName, sessionId]);
    if (!showHero)
        return null;
    const avatar = avatarLoader.state.status === 'ready' ? avatarLoader.state.value.dataUrl : null;
    // 头像旁的元信息行：作者 / 版本 / 前三个标签，有才显示。
    const metaParts = [];
    if (detail?.creator)
        metaParts.push(t('hero.creator', { name: detail.creator }));
    if (detail?.characterVersion)
        metaParts.push(`v${detail.characterVersion}`);
    if (detail && detail.tags.length > 0)
        metaParts.push(detail.tags.slice(0, 3).join(' · '));
    const pickCharacter = async (cardId, picked) => {
        if (!cardId || busy || writing.current)
            return;
        writing.current = true;
        picking.current = true;
        sweptSession.current = sessionId;
        setBusy(true);
        setError(null);
        try {
            // 等待进行中的清扫结束（清扫自身有界）；不再用 20ms 定时器轮询，卸载后立即退出。
            const pending = clearing.current;
            const syncFailedPick = () => {
                picking.current = false;
                if (pending && clearing.current === null && alive.current) {
                    invalidateSessionBinding(sessionId);
                    window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId }));
                    bindingLoader.reload();
                }
            };
            if (pending)
                await pending;
            if (!alive.current)
                return;
            // 从角色管理返回时选择器已刷新，英雄区列表可能仍是旧快照。使用用户点中的最新摘要并重新读取默认配置。
            const next = await withWriteTimeout(bindingFromDefaults(remote, sessionId, cardId, picked), HERO_WRITE_TIMEOUT_MS, () => new Error(t('util.loadTimeout'))).catch((e) => { syncFailedPick(); throw e; });
            if (!alive.current)
                return;
            const saved = await withWriteTimeout(remote.setSessionBinding({ binding: next }), HERO_WRITE_TIMEOUT_MS, () => new Error(t('util.loadTimeout'))).catch((e) => { syncFailedPick(); throw e; });
            if (!alive.current)
                return;
            const saveErr = errOf(saved);
            if (saveErr) {
                syncFailedPick();
                setError(saveErr);
                return;
            }
            invalidateSessionBinding(sessionId);
            window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId }));
            bindingLoader.reload();
            rememberCharacter(remote, cardId);
            setOpen(false);
        }
        catch (cause) {
            if (alive.current)
                setError(describeError(cause));
        }
        finally {
            writing.current = false;
            if (alive.current)
                setBusy(false);
        }
    };
    const startConversation = async () => {
        if (!binding || busy || writing.current)
            return;
        writing.current = true;
        picking.current = true;
        setBusy(true);
        setError(null);
        try {
            if (!greetingText.trim() && hasAnyGreeting) {
                setError(t('hero.error.emptyGreetingVariant'));
                return;
            }
            if (!greetingText.trim()) {
                setError(t('hero.error.noGreetingInput'));
                return;
            }
            const entered = await withWriteTimeout(remote.ensureGreeting({ sessionId }), HERO_WRITE_TIMEOUT_MS, () => new Error(t('util.loadTimeout')));
            const enterErr = errOf(entered);
            if (enterErr) {
                if (alive.current)
                    setError(enterErr);
            }
            else if (entered.ok) {
                if (entered.value.created || entered.value.conversationStarted) {
                    invalidateSessionBinding(sessionId);
                    window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId }));
                    if (!alive.current)
                        return;
                    setEntered(true);
                    // 插件直接追加日志不会经过宿主 send；主动同步 blank，解除空白会话复用。
                    try {
                        await props.sessions.refresh?.();
                    }
                    catch (cause) {
                        if (alive.current)
                            setEntered(false);
                        throw cause;
                    }
                }
                else if (alive.current)
                    setError(t('hero.error.enterFailed'));
            }
        }
        catch (cause) {
            if (alive.current)
                setError(describeError(cause));
        }
        finally {
            writing.current = false;
            if (alive.current)
                setBusy(false);
        }
    };
    /** 空白页只改绑定下标，不 fork、不写日志，以免毁掉可复用的空白会话。 */
    const swipeTo = async (index) => {
        if (!binding || busy || writing.current)
            return;
        writing.current = true;
        setBusy(true);
        setError(null);
        try {
            const saved = await withWriteTimeout(remote.setSessionBinding({ binding: { ...binding, greetingIndex: index } }), HERO_WRITE_TIMEOUT_MS, () => new Error(t('util.loadTimeout')));
            const saveErr = errOf(saved);
            if (saveErr) {
                if (alive.current)
                    setError(saveErr);
            }
            else {
                invalidateSessionBinding(sessionId);
                window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId }));
                if (alive.current)
                    bindingLoader.reload();
            }
        }
        catch (cause) {
            if (alive.current)
                setError(describeError(cause));
        }
        finally {
            writing.current = false;
            if (alive.current)
                setBusy(false);
        }
    };
    const swipe = async (delta) => {
        if (!binding || variants.length < 2)
            return;
        const next = ((greetingIndex + delta) % variants.length + variants.length) % variants.length;
        await swipeTo(next);
    };
    const chip = (_jsx("span", { "data-tavern-hero-seat": "", className: "dsh-tavern-ui", children: _jsx(TavernSeatChip, { label: chipLabel, title: t('hero.pickCharacter'), avatarUrl: avatar, open: open, hasPopup: "dialog", loading: bindingLoader.state.status === 'loading' && lastBinding.current?.sessionId !== sessionId, disabled: busy, onClick: () => { setError(null); setOpen(true); } }) }));
    return (_jsxs("div", { ref: dockRef, "data-tavern-hero-root": "", className: "dsh-tavern-ui", children: [chipHost && chipHost.isConnected !== false ? createPortal(chip, chipHost) : chip, open && _jsx(CharacterPicker, { remote: remote, selectedId: binding?.cardId, busy: busy, error: error, onPick: (id, item) => void pickCharacter(id, item), onClose: () => setOpen(false) }), error && (sweepFailed
                ? _jsxs("div", { role: "alert", className: "dsh-tavern-hero-error", children: [error, _jsx(Btn, { disabled: busy, onClick: () => { setSweepFailed(false); setError(null); setSweepRetry((n) => n + 1); }, children: t('action.retry') })] })
                : _jsx("div", { className: "dsh-tavern-hero-error", children: error })), bindingLoader.state.status === 'error' && _jsxs("div", { role: "alert", className: "dsh-tavern-hero-error", children: [bindingLoader.state.message, _jsx(Btn, { onClick: () => { invalidateSessionBinding(sessionId); bindingLoader.reload(); }, disabled: busy, children: t('action.retry') })] }), binding && detailLoader.state.status === 'loading' && (_jsxs("div", { className: "dsh-tavern-hero-preview", "aria-busy": "true", children: [_jsxs("div", { className: "dsh-tavern-hero-previewHead", children: [_jsx(Skeleton, { width: 28, height: 28, radius: 999 }), _jsx(Skeleton, { width: 140, height: 14 })] }), _jsx(Skeleton, { height: 14, style: { marginTop: 14 } }), _jsx(Skeleton, { height: 14, width: "72%", style: { marginTop: 8 } }), _jsx(Skeleton, { height: 14, width: "48%", style: { marginTop: 8 } }), _jsx(Skeleton, { height: 32, width: 104, radius: 18, style: { marginTop: 14 } })] })), binding && detailLoader.state.status !== 'loading' && (_jsxs("div", { className: "dsh-tavern-hero-preview dsh-tavern-rise", tabIndex: variants.length > 1 ? 0 : undefined, onKeyDown: (e) => {
                    // ←/→ 切换开场白变体；只在卡片本身聚焦时响应，避免抢子按钮的键盘事件
                    if (variants.length < 2 || e.target !== e.currentTarget)
                        return;
                    if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        void swipe(-1);
                    }
                    else if (e.key === 'ArrowRight') {
                        e.preventDefault();
                        void swipe(1);
                    }
                }, children: [_jsxs("div", { className: "dsh-tavern-hero-previewHead", children: [_jsx(Avatar, { url: avatar, name: chipLabel, size: 40, className: "dsh-tavern-speechAvatar" }), _jsxs("div", { className: "dsh-tavern-hero-previewHeadText", children: [_jsx("div", { className: "dsh-tavern-hero-previewName", children: chipLabel }), metaParts.length > 0 && _jsx("div", { className: "dsh-tavern-hero-previewMeta", children: metaParts.join(' · ') })] })] }), detailLoader.state.status === 'error' ? (_jsx("div", { className: "dsh-tavern-hero-previewText", role: "alert", children: t('hero.detailLoadFailed') })) : greetingText.trim() ? (_jsx(GreetingPreview, { remote: remote, sessionId: sessionId, text: greetingText, interactiveCards: binding.interactiveCards, cardId: binding.cardId, characterRevision: detail?.revision, presetId: binding.presetId, personaId: binding.personaId, lorebookKey: JSON.stringify([
                            binding.lorebookIds ?? [],
                            binding.characterLorebookId ?? null,
                            binding.useEmbeddedLorebook !== false,
                            binding.characterLorebookIds ?? [],
                        ]), worldInfoKey: JSON.stringify(binding.worldInfo ?? null), helperMvu: binding.helperMvu === true })) : hasAnyGreeting ? (_jsx("div", { className: "dsh-tavern-hero-previewText", children: t('hero.emptyVariantHint') })) : (_jsx("div", { className: "dsh-tavern-hero-previewText", children: t('hero.noGreetingHint') })), _jsxs("div", { className: "dsh-tavern-hero-actions", children: [_jsx(Btn, { primary: true, size: "md", disabled: busy || !greetingText.trim() || !detail, onClick: () => void startConversation(), children: t('hero.start') }), detailLoader.state.status === 'error' && _jsx(Btn, { disabled: busy, onClick: () => { invalidateCharacter(binding.cardId); detailLoader.reload(); avatarLoader.reload(); }, children: t('action.retry') }), variants.length > 1 && (_jsxs("div", { className: "dsh-tavern-hero-swipe", children: [_jsx("button", { type: "button", className: "dsh-tavern-hero-swipeBtn", disabled: busy, title: t('hero.prevGreeting'), "aria-label": t('hero.prevGreeting'), onClick: () => void swipe(-1), children: _jsx(IconChevronLeftOutlineMedium, {}) }), _jsxs("span", { className: "dsh-tavern-hero-swipeIdx", role: "status", "aria-live": "polite", "aria-atomic": "true", children: [greetingIndex + 1, "/", variants.length] }), _jsx("button", { type: "button", className: "dsh-tavern-hero-swipeBtn", disabled: busy, title: t('hero.nextGreeting'), "aria-label": t('hero.nextGreeting'), onClick: () => void swipe(1), children: _jsx(IconChevronRightOutlineMedium, {}) }), _jsx("span", { className: "dsh-tavern-hero-swipeHint", children: t('hero.swipeHint') })] }))] })] }))] }));
}
