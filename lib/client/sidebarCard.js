import { Fragment as _Fragment, jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/**
 * DSH 原生右侧边栏的开场白互动卡面标签页（可选宿主能力）。
 *
 * 通过 `ctx.slots.inject('sidebar.right.pane.tab', ...)` 延迟探测 `@deepseek-ai/dsh-client-ui-sidebar-right`
 * 提供的 `sidebarRight` 与 `sidebarRightTabs` 服务；不把右侧边栏包写入运行时依赖，也不加入客户端 `inject`，
 * 旧宿主或精简壳缺失该服务时静默跳过，气泡按钮平滑回退为对话内展开。
 * 标签内复用同一套 `DisplayProjection` 沙箱与全部卡面桥接（切开场白、变量、脚本、世界书、分支编辑），
 * 并在页面刷新恢复或开场白气泡滚出视口时自动从宿主状态自恢复，避免空白闪烁。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { IconChevronLeftOutlineMedium, IconChevronRightOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives';
import { describeError } from '../core/guards.js';
import { cardGreetingVariants, isTavernGreetingEvent, pickGreetingText } from '../core/greetingLog.js';
import { expandIdentityMacros } from '../core/macros.js';
import { DEFAULT_USER_NAME } from '../core/persona.js';
import { BRANCH_CHANGED_EVENT } from './actions.js';
import { cachedCharacterDetail, cachedSessionBinding } from './cache.js';
import { useDisplaySettingsRevision, useGlobalInteractiveCards } from './displayPrefs.js';
import { HelperDisplayError, registerHelperDisplay, waitHelperDisplay, } from './helperDisplay.js';
import { t as translateTavern, useT } from './i18n.js';
import { openChildSession } from './openChild.js';
import { DisplayProjection, GreetingOptimizationBadge, renderedHasIframeHtml } from './speech.js';
import { TAVERN_SIDEBAR_TAB_ID, TAVERN_SIDEBAR_TAB_KIND, closeGreetingInSidebar, getSessionGreetingCard, markPendingSidebarOpen, markSidebarBodyMounted, markSidebarCardClosed, markSidebarCardOpened, registerSessionGreetingCard, setSidebarRightController, useSessionGreetingCard, } from './sidebarCardStore.js';
import { Btn, Err, Skeleton } from './util.js';
import './styles.js';
/** 标签页芯片与浮动面板标题：存在活跃角色开场白时附带角色名。 */
export function TavernSidebarCardTitle(props) {
    const t = useT();
    const card = useSessionGreetingCard(props.sessionId);
    return _jsx(_Fragment, { children: card ? t('speech.sidebarTabTitleWithChar', { name: card.name }) : t('speech.sidebarTabTitle') });
}
/** 从宿主公开事件源快照中读取当前会话的开场白事件序号与宿主正文。 */
function findGreetingInEventSource(sessions, sessionId) {
    try {
        const snapshot = sessions?.binding?.(sessionId)?.eventSource?.getSnapshot?.();
        if (!snapshot || !Array.isArray(snapshot.entries))
            return null;
        for (const entry of snapshot.entries) {
            if (entry.type !== 'event')
                continue;
            const event = entry.event;
            if (event.type !== 'assistant/message')
                continue;
            if ('surfaceOp' in event && event.surfaceOp !== undefined && event.surfaceOp !== 'append')
                continue;
            if (!isTavernGreetingEvent(event))
                continue;
            const content = event.data.message.content;
            const text = content
                .filter((block) => block.type === 'text' && typeof block.text === 'string')
                .map((block) => block.text)
                .join('\n');
            return { seq: event.seq, text };
        }
    }
    catch {
        // 宿主事件源尚未就绪时保守回退。
    }
    return null;
}
/** 右侧边栏卡面正文：顶部工具栏 + 完整沙箱卡面投影（支持页面刷新或气泡滚出视口后的自恢复）。 */
export function TavernSidebarCardBody(props) {
    const t = useT();
    const tabInfo = props.useTabInfo?.();
    const storedCard = useSessionGreetingCard(props.sessionId);
    // 仅当对话气泡真正挂载时视作 liveCard；侧边栏自恢复写回存储（source='sidebar'）只为同步标题，不得注销自身 helperDisplay 驱动。
    const liveCard = storedCard?.source === 'bubble' ? storedCard : undefined;
    const globalInteractiveCards = useGlobalInteractiveCards();
    const displaySettingsRevision = useDisplaySettingsRevision();
    const [sourceTick, setSourceTick] = useState(0);
    const [hydration, setHydration] = useState(() => ({
        sessionId: props.sessionId,
        status: liveCard ? 'ready' : props.remote ? 'loading' : 'empty',
    }));
    const [error, setError] = useState(null);
    const [swipeBusy, setSwipeBusy] = useState(false);
    const hydratedDisplayGuards = useRef(new Set());
    const hydratedRegisterGuard = useCallback((guard) => {
        hydratedDisplayGuards.current.add(guard);
        return () => { hydratedDisplayGuards.current.delete(guard); };
    }, []);
    const hydratedCardRef = useRef(undefined);
    // 快速刷新时宿主 eventSource 可能稍晚才灌入历史事件：若当前尚未定位到真实 messageId，
    // 订阅事件源并在开场白事件出现后自动升级自恢复结果（补齐 helper 快照与净化徽标）。
    useEffect(() => {
        if (liveCard || !props.sessions)
            return;
        if (findGreetingInEventSource(props.sessions, props.sessionId))
            return;
        const eventSource = props.sessions.binding?.(props.sessionId)?.eventSource;
        if (typeof eventSource?.subscribe !== 'function')
            return;
        let active = true;
        const unsubscribe = eventSource.subscribe(() => {
            if (!active)
                return;
            if (findGreetingInEventSource(props.sessions, props.sessionId)) {
                active = false;
                setSourceTick((n) => n + 1);
                try {
                    unsubscribe();
                }
                catch { /* 清理失败忽略 */ }
            }
        });
        return () => {
            active = false;
            try {
                unsubscribe();
            }
            catch { /* 清理失败忽略 */ }
        };
    }, [liveCard, props.sessions, props.sessionId]);
    // 页面刷新后 DSH 可能先恢复右侧边栏标签页、气泡尚未挂载，或长对话滚出视口：直接通过公开 remote 自恢复开场白。
    useEffect(() => {
        if (!globalInteractiveCards) {
            setHydration({ sessionId: props.sessionId, status: 'empty' });
            return;
        }
        if (liveCard) {
            const sessions = props.sessions;
            const remote = props.remote;
            // 同步保留无气泡依赖的卡片副本：长对话首层气泡被虚拟列表滚出视口卸载时，侧边栏 iframe 零闪烁、不丢局部交互状态。
            setHydration({
                sessionId: props.sessionId,
                status: 'ready',
                card: {
                    ...liveCard,
                    source: 'sidebar',
                    registerDisplayGuard: undefined,
                    ...(sessions && remote ? {
                        onMessageBranch: async (branch) => {
                            window.dispatchEvent(new CustomEvent(BRANCH_CHANGED_EVENT, { detail: props.sessionId }));
                            await openChildSession(sessions, branch.childSessionId, branch.title, props.sessionId);
                        },
                        onSwipe: async (index, frameLease) => {
                            const r = await remote.swipeGreeting({ sessionId: props.sessionId, index, ...(frameLease ? { frameLease } : {}) });
                            if (!r.ok)
                                throw new Error(r.error.message);
                            markPendingSidebarOpen(r.value.childSessionId);
                            await openChildSession(sessions, r.value.childSessionId, r.value.title, props.sessionId);
                        },
                    } : {}),
                },
            });
            return;
        }
        const remote = props.remote;
        if (!remote) {
            setHydration({ sessionId: props.sessionId, status: 'empty' });
            return;
        }
        let cancelled = false;
        setHydration((prev) => prev.sessionId === props.sessionId && prev.status === 'ready' && prev.card
            ? prev
            : { sessionId: props.sessionId, status: 'loading' });
        void (async () => {
            try {
                const bound = await cachedSessionBinding(remote, props.sessionId);
                if (cancelled)
                    return;
                if (!bound.ok || !bound.value.binding) {
                    setHydration({ sessionId: props.sessionId, status: 'empty' });
                    return;
                }
                const binding = bound.value.binding;
                const fromSource = findGreetingInEventSource(props.sessions, props.sessionId);
                let messageId = fromSource?.seq;
                let rawText = fromSource?.text ?? '';
                let name = binding.cardName ?? '';
                if (!rawText || !name) {
                    const detail = await cachedCharacterDetail(remote, binding.cardId);
                    if (cancelled)
                        return;
                    if (detail.ok) {
                        name = detail.value.name || name;
                        if (!rawText) {
                            const variants = cardGreetingVariants(detail.value.firstMes, detail.value.alternateGreetings);
                            const picked = pickGreetingText(variants, binding.greetingIndex);
                            if (picked) {
                                rawText = expandIdentityMacros(picked, {
                                    char: detail.value.characterName || detail.value.name || 'Assistant',
                                    user: bound.value.userName || DEFAULT_USER_NAME,
                                });
                            }
                        }
                    }
                }
                if (!rawText) {
                    setHydration({ sessionId: props.sessionId, status: 'empty' });
                    return;
                }
                const rendered = await remote.renderOutputText({
                    sessionId: props.sessionId,
                    text: rawText,
                    ...(messageId !== undefined ? { messageId } : {}),
                });
                if (cancelled)
                    return;
                if (!rendered.ok || !renderedHasIframeHtml(rendered.value, binding.interactiveCards)) {
                    setHydration({ sessionId: props.sessionId, status: 'empty' });
                    return;
                }
                const sessions = props.sessions;
                const descriptor = {
                    sessionId: props.sessionId,
                    messageId,
                    source: 'sidebar',
                    cardId: binding.cardId,
                    name: name || t('assistant.characterFallback'),
                    rawText,
                    value: rendered.value,
                    interactiveCards: binding.interactiveCards,
                    remote,
                    ...(sessions ? {
                        onMessageBranch: async (branch) => {
                            window.dispatchEvent(new CustomEvent(BRANCH_CHANGED_EVENT, { detail: props.sessionId }));
                            await openChildSession(sessions, branch.childSessionId, branch.title, props.sessionId);
                        },
                        onSwipe: async (index, frameLease) => {
                            const r = await remote.swipeGreeting({ sessionId: props.sessionId, index, ...(frameLease ? { frameLease } : {}) });
                            if (!r.ok)
                                throw new Error(r.error.message);
                            markPendingSidebarOpen(r.value.childSessionId);
                            await openChildSession(sessions, r.value.childSessionId, r.value.title, props.sessionId);
                        },
                    } : {}),
                };
                const existing = getSessionGreetingCard(props.sessionId);
                if (!existing || existing.source === 'sidebar' || (existing.messageId === undefined && descriptor.messageId !== undefined)) {
                    registerSessionGreetingCard(props.sessionId, descriptor);
                }
                setHydration((prev) => {
                    if (prev.sessionId === props.sessionId
                        && prev.status === 'ready'
                        && prev.card
                        && prev.card.messageId === descriptor.messageId
                        && prev.card.cardId === descriptor.cardId
                        && prev.card.rawText === descriptor.rawText
                        && prev.card.value.html === descriptor.value.html
                        && prev.card.value.helper?.historyRevision === descriptor.value.helper?.historyRevision
                        && prev.card.value.greetingOptimization?.scope === descriptor.value.greetingOptimization?.scope
                        && prev.card.value.greetingOptimization?.mode === descriptor.value.greetingOptimization?.mode) {
                        return prev;
                    }
                    return { sessionId: props.sessionId, status: 'ready', card: descriptor };
                });
            }
            catch {
                if (!cancelled)
                    setHydration({ sessionId: props.sessionId, status: 'empty' });
            }
        })();
        return () => { cancelled = true; };
    }, [liveCard, props.remote, props.sessions, props.sessionId, t, globalInteractiveCards, displaySettingsRevision, sourceTick]);
    const card = globalInteractiveCards
        ? (liveCard ?? (hydration.sessionId === props.sessionId ? hydration.card : undefined))
        : undefined;
    hydratedCardRef.current = liveCard ? undefined : card;
    const loading = globalInteractiveCards && !card && props.remote !== undefined && (hydration.sessionId !== props.sessionId || hydration.status === 'loading');
    const [hydratedGeneration, setHydratedGeneration] = useState(0);
    const hydratedGenerationRef = useRef(0);
    const hydratedRefreshRef = useRef(null);
    const liveCardRef = useRef(liveCard);
    liveCardRef.current = liveCard;
    const activeGeneration = liveCard?.displayGeneration ?? hydratedGeneration;
    const activeGenerationRef = useRef(activeGeneration);
    activeGenerationRef.current = activeGeneration;
    useEffect(() => markSidebarBodyMounted(props.sessionId), [props.sessionId]);
    // 当首层气泡未挂载（刷新恢复或长对话滚出视口）时，侧边栏自恢复实例独立承接 helperDisplayRefresh，
    // 确保卡面内触发的 `refreshDisplay()` 按租约顺序锁定、强制重建同 HTML 沙箱并等到渲染完成后才放行 CHAT_CHANGED。
    useEffect(() => {
        if (liveCard || !card || card.messageId === undefined || !props.remote)
            return;
        const remote = props.remote;
        const sessionId = props.sessionId;
        const messageId = card.messageId;
        let alive = true;
        const dispose = registerHelperDisplay(sessionId, async (request, signal) => {
            if (hydratedRefreshRef.current)
                throw new HelperDisplayError('busy');
            const current = hydratedCardRef.current;
            if (!current || current.messageId !== messageId)
                throw new HelperDisplayError('stale');
            const currentContext = current.value.helper ?? current.value.helperContext;
            if (currentContext && currentContext.storyId !== request.storyId)
                throw new HelperDisplayError('stale');
            const snapshotRes = await waitHelperDisplay(remote.getHelperSnapshot({ sessionId, messageId }), signal);
            if (!snapshotRes.ok)
                throw new Error(snapshotRes.error.message);
            const snapshot = snapshotRes.value;
            if (snapshot.storyId !== request.storyId || snapshot.historyRevision !== request.historyRevision) {
                throw new HelperDisplayError('stale');
            }
            if (request.ids !== null && !request.ids.includes(snapshot.currentMessageId))
                return null;
            if (hydratedRefreshRef.current)
                throw new HelperDisplayError('busy');
            const leases = [];
            try {
                const guardResults = await Promise.allSettled([...hydratedDisplayGuards.current].map((guard) => guard(request)));
                for (const res of guardResults)
                    if (res.status === 'fulfilled')
                        leases.push(res.value);
                const failed = guardResults.find((res) => res.status === 'rejected');
                if (failed?.status === 'rejected')
                    throw failed.reason;
                const next = await waitHelperDisplay(remote.renderOutputText({ sessionId, text: current.rawText, messageId }), signal);
                if (!next.ok)
                    throw new Error(next.error.message);
                const nextContext = next.value.helper ?? next.value.helperContext;
                const verified = nextContext
                    ? { ok: true, value: nextContext }
                    : await waitHelperDisplay(remote.getHelperSnapshot({ sessionId, messageId }), signal);
                if (!verified.ok || verified.value.storyId !== request.storyId || verified.value.historyRevision !== request.historyRevision) {
                    throw new HelperDisplayError('stale');
                }
                const check = () => {
                    if (!alive || hydratedCardRef.current !== current)
                        throw new HelperDisplayError('stale');
                    for (const lease of leases)
                        lease.check();
                };
                check();
                const release = () => { for (const lease of leases)
                    lease.cancel(); };
                let resolveAfter;
                let rejectAfter;
                const after = new Promise((yes, no) => { resolveAfter = yes; rejectAfter = no; });
                void after.catch(() => { });
                const nextGeneration = ++hydratedGenerationRef.current;
                const record = {
                    generation: nextGeneration,
                    settled: false,
                    ready: () => {
                        if (record.settled)
                            return;
                        record.settled = true;
                        clearTimeout(record.timer);
                        if (hydratedRefreshRef.current === record)
                            hydratedRefreshRef.current = null;
                        release();
                        resolveAfter();
                    },
                    abort: (cause) => {
                        if (record.settled)
                            return;
                        record.settled = true;
                        clearTimeout(record.timer);
                        if (hydratedRefreshRef.current === record)
                            hydratedRefreshRef.current = null;
                        release();
                        rejectAfter(cause);
                    },
                };
                const updated = { ...current, source: 'sidebar', value: next.value };
                return {
                    check,
                    after: () => after,
                    cancel: () => record.abort(new HelperDisplayError('stale')),
                    current: () => alive && hydratedCardRef.current?.value === next.value,
                    commit: () => {
                        check();
                        if (hydratedRefreshRef.current)
                            throw new HelperDisplayError('busy');
                        hydratedRefreshRef.current = record;
                        record.timer = setTimeout(() => record.abort(new HelperDisplayError('timeout')), 60_000);
                        setHydratedGeneration(nextGeneration);
                        setHydration({ sessionId, status: 'ready', card: updated });
                        const existing = getSessionGreetingCard(sessionId);
                        if (!existing || existing.source === 'sidebar') {
                            registerSessionGreetingCard(sessionId, updated);
                        }
                    },
                };
            }
            catch (cause) {
                for (const lease of leases)
                    lease.cancel();
                throw cause;
            }
        });
        return () => {
            alive = false;
            hydratedRefreshRef.current?.abort(new HelperDisplayError('stale'));
            dispose();
        };
    }, [liveCard, card?.messageId, props.remote, props.sessionId]);
    useEffect(() => {
        if (!card)
            return;
        markSidebarCardOpened(props.sessionId, card.messageId);
    }, [props.sessionId, card?.messageId, Boolean(card)]);
    useEffect(() => {
        setError(null);
    }, [props.sessionId, card?.messageId, card?.value]);
    const alwaysCurrent = useCallback(() => true, []);
    const noopSwipe = useCallback(async () => { }, []);
    const handleComplete = useCallback(() => {
        const gen = activeGenerationRef.current;
        const pendingHydrated = hydratedRefreshRef.current;
        if (pendingHydrated && pendingHydrated.generation === gen) {
            pendingHydrated.ready();
        }
        liveCardRef.current?.onSidebarDisplayComplete?.(gen);
    }, []);
    const handleFailure = useCallback((cause) => {
        setError(describeError(cause));
        const gen = activeGenerationRef.current;
        const pendingHydrated = hydratedRefreshRef.current;
        if (pendingHydrated && pendingHydrated.generation === gen) {
            pendingHydrated.abort(cause);
        }
        liveCardRef.current?.onSidebarDisplayFailure?.(gen, cause);
    }, []);
    const closeTab = () => {
        markSidebarCardClosed(props.sessionId);
        if (tabInfo?.tab.actions?.close) {
            tabInfo.tab.actions.close();
        }
        else {
            closeGreetingInSidebar(props.sessionId);
        }
    };
    const moveInline = () => {
        card?.onReturnInline?.();
        closeTab();
    };
    if (loading) {
        return (_jsx("div", { className: "dsh-tavern-sidebarPane", "data-tavern-sidebar-card": "loading", children: _jsx("div", { className: "dsh-tavern-sidebarBody", role: "status", "aria-label": t('speech.sidebarLoading'), children: _jsx(Skeleton, { height: 220 }) }) }));
    }
    if (!card) {
        return (_jsx("div", { className: "dsh-tavern-sidebarPane", "data-tavern-sidebar-card": "empty", children: _jsxs("div", { className: "dsh-tavern-empty is-compact", children: [_jsx("div", { className: "dsh-tavern-emptyTitle", children: t('speech.sidebarEmptyTitle') }), _jsx("div", { className: "dsh-tavern-emptyDesc", children: t('speech.sidebarEmptyDesc') }), _jsx(Btn, { size: "sm", onClick: closeTab, children: t('speech.sidebarCloseTab') })] }) }));
    }
    const greetingTotal = card.value.greetings?.length ?? 0;
    const greetingIndex = card.value.greetingIndex ?? 0;
    const canSwipe = card.value.canSwipeGreeting === true && greetingTotal > 1 && Boolean(card.onSwipe);
    const handleSwipe = async (delta) => {
        if (!canSwipe || swipeBusy || !card.onSwipe)
            return;
        const nextIndex = ((greetingIndex + delta) % greetingTotal + greetingTotal) % greetingTotal;
        setSwipeBusy(true);
        setError(null);
        try {
            await card.onSwipe(nextIndex);
        }
        catch (cause) {
            setError(describeError(cause));
        }
        finally {
            setSwipeBusy(false);
        }
    };
    return (_jsxs("div", { className: "dsh-tavern-sidebarPane", "data-tavern-sidebar-card": "ready", children: [_jsxs("div", { className: "dsh-tavern-sidebarHeader", children: [_jsxs("div", { className: "dsh-tavern-sidebarHeaderRow", children: [_jsxs("div", { className: "dsh-tavern-sidebarHeaderMain", children: [_jsx("span", { className: "dsh-tavern-badge is-accent", children: t('speech.greetingBadge') }), _jsx("span", { className: "dsh-tavern-sidebarTitle", title: card.name, children: card.name })] }), _jsxs("div", { className: "dsh-tavern-sidebarHeaderActions", children: [canSwipe && (_jsxs("div", { className: "dsh-tavern-sidebarSwipe", children: [_jsx("button", { type: "button", className: "dsh-tavern-hero-swipeBtn", "aria-label": t('hero.prevGreeting'), disabled: swipeBusy, onClick: () => void handleSwipe(-1), children: _jsx(IconChevronLeftOutlineMedium, {}) }), _jsxs("span", { className: "dsh-tavern-hero-swipeIdx", children: [greetingIndex + 1, "/", greetingTotal] }), _jsx("button", { type: "button", className: "dsh-tavern-hero-swipeBtn", "aria-label": t('hero.nextGreeting'), disabled: swipeBusy, onClick: () => void handleSwipe(1), children: _jsx(IconChevronRightOutlineMedium, {}) })] })), _jsx(Btn, { size: "sm", onClick: moveInline, children: t('speech.greetingMoveInline') })] })] }), card.value.greetingOptimization && (_jsx("div", { className: "dsh-tavern-sidebarHeaderMeta", children: _jsx(GreetingOptimizationBadge, { opt: card.value.greetingOptimization, rawText: card.rawText }) }))] }), _jsxs("div", { className: "dsh-tavern-sidebarBody", children: [_jsx(Err, { message: error }), _jsx(DisplayProjection, { remote: card.remote, sessionId: card.sessionId, cardId: card.cardId, name: card.name, rawText: card.rawText, messageId: card.messageId, interactiveCards: card.interactiveCards, onSwipeGreeting: card.onSwipe, onMessageBranch: card.onMessageBranch, value: card.value, staging: false, sidebarMode: true, registerDisplayGuard: card.registerDisplayGuard ?? hydratedRegisterGuard, isCurrent: alwaysCurrent, onComplete: handleComplete, onFailure: handleFailure, onSwipe: card.onSwipe ?? noopSwipe }, `${card.sessionId}:${card.messageId ?? 'greeting'}:${activeGeneration}`)] })] }));
}
/**
 * 向宿主右侧边栏注册 Tavern 卡面标签类型、标签体、标题与关闭清理回调。
 * 宿主未安装右侧边栏插件时返回空清理函数，不影响其余功能。
 */
export function installTavernSidebarCard(ctx, remote, sessions, warn) {
    if (typeof ctx.slots.inject !== 'function')
        return () => { };
    return ctx.slots.inject('sidebar.right.pane.tab', () => {
        const sidebarRight = ctx.get('sidebarRight');
        const sidebarRightTabs = ctx.get('sidebarRightTabs');
        if (!sidebarRight
            || !sidebarRightTabs
            || typeof sidebarRightTabs.register !== 'function'
            || (typeof sidebarRight.openTabIn !== 'function' && typeof sidebarRight.openTab !== 'function')) {
            return undefined;
        }
        const disposers = [];
        try {
            disposers.push(sidebarRightTabs.register({
                id: TAVERN_SIDEBAR_TAB_ID,
                kind: TAVERN_SIDEBAR_TAB_KIND,
                multiple: false,
                keepMounted: false,
                priority: 'extension',
                title: () => translateTavern('speech.sidebarTabTitle'),
            }));
            setSidebarRightController(sidebarRight);
            disposers.push(() => setSidebarRightController(null));
            if (typeof sidebarRight.registerCloseHandler === 'function') {
                disposers.push(sidebarRight.registerCloseHandler(TAVERN_SIDEBAR_TAB_KIND, (sessionId) => {
                    markSidebarCardClosed(sessionId);
                }));
            }
            disposers.push(ctx.slots.register({
                name: 'sidebar.right.pane.tab',
                key: TAVERN_SIDEBAR_TAB_ID,
                inject: (sessionId) => ({ sessionId, remote, sessions }),
            }, TavernSidebarCardBody));
            disposers.push(ctx.slots.register({
                name: 'sidebar.right.pane.tab.title',
                key: TAVERN_SIDEBAR_TAB_ID,
                inject: (sessionId) => ({ sessionId }),
            }, TavernSidebarCardTitle));
        }
        catch (error) {
            for (const dispose of disposers.reverse()) {
                try {
                    dispose();
                }
                catch { /* 清理失败忽略 */ }
            }
            warn('右侧边栏卡面', error);
            return undefined;
        }
        return () => {
            for (const dispose of disposers.reverse()) {
                try {
                    dispose();
                }
                catch { /* 清理失败忽略 */ }
            }
        };
    });
}
