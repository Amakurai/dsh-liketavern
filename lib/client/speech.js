import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/**
 * 角色发言条：头像 + 名字 + 正文（设置可关闭头像与名字，按原生样式只画正文）。正文经 output/render 正则后，
 * 再收起 UpdateVariable 等机读标签；整页 HTML 进沙箱 iframe，其余走 Markdown。
 *
 * 封面 iframe：允许 https 图片/字体；注入 ST getChatMessages/setChatMessage stub，
 * 卡内按钮经 postMessage 请求宿主 swipeGreeting。无 allow-same-origin。
 * 正则若只把标记换成 HTML，iframe 下面仍渲染剩余正文。
 */
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IconCopyOutlineMedium, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import { buildCardSrcDoc, parseCardBridgeMessage } from '../core/cardFrame.js';
import { cardCssAffectsPlainDetails } from '../core/cardCss.js';
import { ScriptChoices, publishScriptChoices, clearScriptChoices, parseScriptChoices } from './helperChoices.js';
import { cardVariableLabels } from './cardVariableLabels.js';
import { DisplayMetaLimitError, presentRenderedOutput, presentStreamingParts, stripDisplayOpaqueMeta } from '../core/displaySanitize.js';
import { guardDisplay, isDisplayMetaLimitMessage } from './displayGuard.js';
import { normalizeHostMarkdown } from '../core/hostMarkdown.js';
import { formatPlainDetailsText, parsePlainDetailsBlocks } from '../core/plainDetails.js';
import { isContinuationTurnInSource, useContinuationStream } from './continuationStream.js';
import { disableInteractiveParts } from '../core/templateDisplay.js';
import { isFullHtmlDocument } from '../core/htmlFragment.js';
import { cachedAvatar, invalidateSessionBinding } from './cache.js';
import { BINDING_CHANGED_EVENT } from './actions.js';
import { getTavernLocale, useT, useMarkdownLabels } from './i18n.js';
import { readHostColorScheme, subscribeHostColorScheme, useDisplaySettingsRevision, useGlobalInteractiveCards, useGreetingDisplayMode, useSpeakerHeader } from './displayPrefs.js';
import { sanitizeGreetingForPrompt } from '../core/greetingSanitize.js';
import { closeGreetingInSidebar, consumePendingSidebarOpen, isCardHostedInSidebar, isSidebarBodyMounted, openGreetingInSidebar, registerSessionGreetingCard, unregisterSessionGreetingCard, useHasRightSidebar, useIsCardHostedInSidebar } from './sidebarCardStore.js';
import { renderOutputBatched } from './renderBatch.js';
import { remoteIdentity } from './remoteIdentity.js';
import { subscribeWindowMessage } from './windowEvents.js';
import { Avatar, Btn, Dialog, Err, IconBtn, Skeleton, useLoader, useToast } from './util.js';
import { CARD_VARIABLE_STYLES } from './styles.js';
import { helperJson, helperChanges, helperRecord } from '../core/helperRuntime.js';
import { watchHelperStory, notifyHelperStory } from './helperNotifications.js';
import { notifyHelperScripts } from './helperScriptNotifications.js';
import { parseHelperScriptTrees } from '../core/helperScripts.js';
import { parseHelperMessageEdits } from '../core/helperChatEdits.js';
import { prepareHelperDisplay, registerHelperDisplay, waitHelperDisplay, HelperDisplayError } from './helperDisplay.js';
import { emitHelperHostEvent, hasHelperEventAudience, hasHelperEventListener, attachHelperEvents, attachCardBridgeRuntime } from './helperEventRouter.js';
import { randomUuid } from '../core/secureRandom.js';
import { describeError } from '../core/guards.js';
export { readHostColorScheme };
function displayFailure(error, t) {
    if (error instanceof HelperDisplayError)
        return t(error.code === 'busy' ? 'speech.helperDisplayBusy' : error.code === 'timeout' ? 'speech.helperDisplayTimeout' : 'speech.helperDisplayStale');
    const message = describeError(error);
    return isDisplayMetaLimitMessage(message) ? t('speech.metaUpdateLimit') : message;
}
export function SpeechHtmlFrame(props) {
    const iframeRef = useRef(null);
    // 私有 frameId、epoch 和服务端令牌仅留在可信宿主，不发送给卡面。
    const frameId = useRef(randomUuid()), frameEpoch = useRef(0), retiredRuntimes = useRef(new Set());
    const fixedFrameIdentity = useRef(JSON.stringify([props.helperBinding?.sessionId, props.helperBinding?.storyId, props.helperMessageId]));
    const mountedRef = useRef(true);
    useLayoutEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
    const [frameH, setFrameH] = useState(null);
    const t = useT();
    const remoteRef = useRef(props.remote), rotateReadOnly = useRef(() => { });
    remoteRef.current = props.remote;
    const [editedBranch, setEditedBranch] = useState(null);
    const [branchError, setBranchError] = useState(null);
    const srcDoc = props.srcDoc;
    // 普通 React 重绘不销毁正在等待的回执；只有卡面文档替换或卸载才取消回复。
    const latestHandlers = { readOnly: Boolean(props.readOnly), refreshing: Boolean(props.refreshing), onReadOnlyViolation: props.onReadOnlyViolation, onBranchError: props.onBranchError, onFrameReady: props.onFrameReady, onScriptError: props.onScriptError, onScriptReset: props.onScriptReset, onScriptReady: props.onScriptReady, onMessageEdit: props.onMessageEdit, onMessageBranch: props.onMessageBranch, onSwipeGreeting: props.onSwipeGreeting, onHelperCommit: props.onHelperCommit, onHelperRefresh: props.onHelperRefresh, onScriptCommit: props.onScriptCommit, onScriptRefresh: props.onScriptRefresh, onWorldbookRequest: props.onWorldbookRequest, onWorldbookRefresh: props.onWorldbookRefresh, onWorldbookBind: props.onWorldbookBind, t };
    const handlers = useRef(latestHandlers);
    handlers.current = latestHandlers;
    const previousSrcDoc = useRef(srcDoc);
    useLayoutEffect(() => {
        let shouldClearBranchState = false;
        if (previousSrcDoc.current !== srcDoc) {
            previousSrcDoc.current = srcDoc;
            setFrameH(null);
            shouldClearBranchState = true;
            handlers.current.onScriptReady?.(false);
            handlers.current.onScriptReset?.();
        }
        const fixedIdentity = JSON.stringify([props.helperBinding?.sessionId, props.helperBinding?.storyId, props.helperMessageId]);
        if (fixedFrameIdentity.current !== fixedIdentity) {
            frameId.current = randomUuid();
            frameEpoch.current = 0;
            fixedFrameIdentity.current = fixedIdentity;
            shouldClearBranchState = true;
        }
        if (shouldClearBranchState) {
            setEditedBranch(null);
            setBranchError(null);
            handlers.current.onBranchError?.(null, null);
        }
        let active = true;
        const send = (message) => { if (active)
            iframeRef.current?.contentWindow?.postMessage(message, '*'); };
        const eventEndpoint = props.helperBinding ? attachHelperEvents(props.helperBinding.sessionId, props.helperBinding.storyId, send, undefined, retiredRuntimes.current) : attachCardBridgeRuntime(send, retiredRuntimes.current);
        let registration;
        const closeRegistration = () => {
            const previous = registration;
            registration = undefined;
            if (previous && props.helperBinding && props.helperMessageId !== undefined) {
                previous.closed = true;
                void previous.remote.closeHelperFrame({ sessionId: props.helperBinding.sessionId, messageId: props.helperMessageId,
                    frameId: previous.frameId, runtimeId: previous.runtimeId, epoch: previous.epoch,
                    ...(previous.token ? { token: previous.token } : {}) }).catch(() => { });
            }
        };
        const openRegistration = (runtimeId, readOnly = handlers.current.readOnly || handlers.current.refreshing) => {
            const remote = remoteRef.current;
            if (!runtimeId || !remote || !props.helperBinding)
                return;
            const sessionId = props.helperBinding.sessionId, storyId = props.helperBinding.storyId, messageId = props.helperMessageId;
            const epoch = ++frameEpoch.current;
            const current = { frameId: frameId.current, runtimeId, epoch, readOnly, remote, failed: false, closed: false, promise: undefined };
            registration = current;
            let closedLate = false;
            const closeLate = (token) => {
                if (closedLate || messageId === undefined)
                    return;
                closedLate = true;
                current.closed = true;
                void remote.closeHelperFrame({ sessionId, messageId, frameId: current.frameId, runtimeId, epoch, token }).catch(() => { });
            };
            current.promise = (async () => {
                if (messageId === undefined || epoch > 2147483647)
                    throw new Error(handlers.current.t('speech.helperUnsupported'));
                const openRpc = remote.openHelperFrame({ sessionId, storyId, messageId, frameId: current.frameId, runtimeId, epoch, readOnly });
                // 超时、卸载或切换运行时后迟到的 open 成功回包立即回收服务端租约，防止占满 1024 连接预算；
                // 若 closeRegistration 已发过正常关闭（current.closed && !current.failed），不重复发第二次 close。
                void openRpc.then(resolved => {
                    if (!resolved.ok)
                        return;
                    if (current.failed || (!current.closed && (!active || registration !== current || !eventEndpoint.matchesRuntime(runtimeId))))
                        closeLate(resolved.value.token);
                }, () => { });
                const result = await waitHelperDisplay(openRpc, AbortSignal.timeout(5000));
                if (!result.ok)
                    throw new Error(result.error.message);
                current.token = result.value.token;
                if (!active || registration !== current || current.failed || !eventEndpoint.matchesRuntime(runtimeId)) {
                    current.failed = true;
                    if (!current.closed)
                        closeLate(result.value.token);
                    throw new Error(handlers.current.t('speech.helperStoryChanged'));
                }
                return { frameId: current.frameId, runtimeId, epoch, token: result.value.token };
            })();
            void current.promise.catch(error => {
                current.failed = true;
                if (active && registration === current && eventEndpoint.matchesRuntime(runtimeId))
                    handlers.current.onScriptError?.(describeError(error));
            });
        };
        const leaseFor = async (runtimeId, write = true) => {
            if (!active || !eventEndpoint.matchesRuntime(runtimeId))
                throw new Error(handlers.current.t('speech.helperStoryChanged'));
            // 独立预览没有业务 remote；真实卡面必须完成固定会话/消息的服务端登记。
            if (!remoteRef.current)
                return {};
            const current = registration;
            if (!current || current.runtimeId !== runtimeId || write && current.readOnly)
                throw new Error(handlers.current.t('speech.helperUnsupported'));
            const frameLease = await current.promise;
            if (!active || registration !== current || !eventEndpoint.matchesRuntime(runtimeId))
                throw new Error(handlers.current.t('speech.helperStoryChanged'));
            return { frameLease };
        };
        const rotate = (readOnly) => {
            if (!active || !registration || registration.readOnly === readOnly)
                return;
            const runtimeId = eventEndpoint.runtimeId();
            closeRegistration();
            openRegistration(runtimeId, readOnly);
        };
        rotateReadOnly.current = rotate;
        const stopStory = props.helperBinding ? watchHelperStory(props.helperBinding.sessionId, props.helperBinding.storyId, () => eventEndpoint?.post({ action: 'helperSnapshotInvalidated', storyId: props.helperBinding.storyId })) : undefined;
        let lastSentScheme;
        const syncColorScheme = (colorScheme = readHostColorScheme()) => {
            const runtimeId = eventEndpoint.runtimeId();
            if (!runtimeId || !colorScheme || colorScheme === lastSentScheme)
                return;
            lastSentScheme = colorScheme;
            eventEndpoint.post({ action: 'setColorScheme', colorScheme });
        };
        const stopTheme = subscribeHostColorScheme(scheme => syncColorScheme(scheme));
        let editPending = false, editFinished = false, frameReady = false, legacyHeight = false;
        const pending = new Set(), scriptReceipts = new Set(), editReceipts = new Map();
        let displayBusy = false, guardSerial = 0;
        const heldGuards = new Set(), guardEpoch = randomUuid();
        const displayReceipts = new Map();
        const guards = new Map();
        const unlock = (id, runtimeId) => iframeRef.current?.contentWindow?.postMessage({ source: 'dsh-tavern-card', action: 'helperDisplayUnlock', requestId: id, runtimeId }, '*');
        const resetBusiness = () => {
            for (const [id, guard] of guards) {
                clearTimeout(guard.timer);
                unlock(id, guard.runtimeId);
                guard.reject(new Error('卡面运行时已重建'));
            }
            guards.clear();
            heldGuards.clear();
            eventEndpoint?.setHostEventsEnabled(true);
            for (const receipt of displayReceipts.values()) {
                clearTimeout(receipt.timer);
                receipt.lease.cancel();
            }
            displayReceipts.clear();
            pending.clear();
            scriptReceipts.clear();
            editReceipts.clear();
            editPending = false;
            editFinished = false;
            displayBusy = false;
            frameReady = false;
            legacyHeight = false;
            choiceSerial++;
            clearScriptChoices(choiceOwner);
            setEditedBranch(null);
            setBranchError(null);
            handlers.current.onBranchError?.(null, null);
        };
        const unregisterGuard = props.registerDisplayGuard?.(request => {
            if (pending.size || editPending || editFinished || guards.size)
                return Promise.reject(new Error(handlers.current.t('speech.helperSaveBusy')));
            const runtimeId = eventEndpoint?.runtimeId() ?? '';
            if (eventEndpoint && !eventEndpoint.matchesRuntime(runtimeId))
                return Promise.reject(new HelperDisplayError('stale'));
            const id = 'display-guard:' + guardEpoch + ':' + (++guardSerial);
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => { guards.delete(id); unlock(id, runtimeId); reject(new Error(handlers.current.t('speech.helperSaveBusy'))); }, 5000);
                guards.set(id, { resolve, reject, timer, runtimeId });
                iframeRef.current?.contentWindow?.postMessage({ source: 'dsh-tavern-card', action: 'helperDisplayGuard', requestId: id, runtimeId, storyId: request.storyId, historyRevision: request.historyRevision }, '*');
            });
        });
        const choiceOwner = Symbol('script-choices');
        let choiceSerial = 0;
        const onMsg = (e) => {
            if (!iframeRef.current || e.source !== iframeRef.current.contentWindow)
                return;
            const value = e.data;
            if (helperRecord(value) && ['iframe-resize', 'resizeIframe'].includes(String(value.type)) && typeof value.height === 'number' && Number.isFinite(value.height) && value.height > 0) {
                if (!eventEndpoint.matchesRuntime(value.runtimeId))
                    return;
                legacyHeight = true;
                setFrameH(Math.min(8000, Math.max(24, Math.ceil(value.height))));
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && (value.action === 'helperEventConnect' || value.action === 'helperEventDisconnect')) {
                const before = eventEndpoint?.runtimeId();
                eventEndpoint?.receive(value);
                if (before !== eventEndpoint?.runtimeId()) {
                    lastSentScheme = undefined;
                    closeRegistration();
                    resetBusiness();
                    handlers.current.onScriptReady?.(false);
                    if (value.action === 'helperEventConnect' && eventEndpoint?.runtimeId())
                        handlers.current.onScriptReset?.();
                    openRegistration(eventEndpoint.runtimeId());
                    syncColorScheme();
                }
                return;
            }
            // 高度、剧情业务、读取和应用回执共同固定到当前已连接运行时。
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && !eventEndpoint.matchesRuntime(value.runtimeId))
                return;
            const runtimeId = helperRecord(value) ? value.runtimeId : undefined;
            const currentRuntime = () => active && eventEndpoint.matchesRuntime(runtimeId);
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && value.action === 'helperFrameReady') {
                if (!frameReady && eventEndpoint?.matchesRuntime(value.runtimeId)) {
                    frameReady = true;
                    handlers.current.onFrameReady?.();
                }
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && (handlers.current.readOnly || handlers.current.refreshing) && typeof value.action === 'string') {
                const stagingOnly = handlers.current.readOnly;
                // 候选沙箱（readOnly=true）必须能完成 connect/subscribe/ready 和只读上下文查询，但在发布前
                // 不能把变量、消息、世界书、脚本或二次重绘写进真实剧情；候选超时丢弃时不能留副作用。
                // 活跃卡面重载/失败期间（refreshing=true）同样禁止新的剧情写入，但不能把 helperEventEmit
                // 冒充 ok:true 成功，也不能吞掉已落盘请求的 *Applied 回执。
                const responses = { helperDisplayRefresh: 'helperDisplayResult', helperMessageEdit: 'helperMessageEditResult',
                    helperVariablesCommit: 'helperVariablesResult', helperScriptLibraryCommit: 'helperScriptLibraryResult',
                    helperWorldbookOperation: 'helperWorldbookResult', helperWorldbookBind: 'helperWorldbookBindResult', helperEventEmit: 'helperEventResult' };
                const resultAction = value.action === 'helperWorldbookOperation' && value.operation === 'get' ? undefined : responses[value.action];
                if (resultAction) {
                    // 仅候选卡初始化会用 helperEventEmit 报告 iframe render started/ended，可无副作用回传 args；
                    // 活跃可见卡面重载/失败期间必须明确失败，不能冒充事件已投递。
                    const stagedEvent = stagingOnly && value.action === 'helperEventEmit';
                    iframeRef.current.contentWindow?.postMessage({ source: 'dsh-tavern-card', action: resultAction, requestId: value.requestId,
                        ...(stagedEvent ? { args: value.args } : { storyId: value.storyId }), runtimeId, ok: stagedEvent,
                        ...(stagedEvent ? {} : { error: handlers.current.t('speech.helperDisplayBusy') }) }, '*');
                    if (stagingOnly && !stagedEvent)
                        handlers.current.onReadOnlyViolation?.();
                    return;
                }
                if (value.action === 'swipeGreeting') {
                    if (stagingOnly)
                        handlers.current.onReadOnlyViolation?.();
                    else
                        setBranchError(handlers.current.t('speech.helperDisplayBusy'));
                    return;
                }
                if (stagingOnly && ['helperScriptChoices', 'helperScriptDiagnostic', 'helperScriptReady', 'helperMessageEditApplied', 'helperScriptLibraryApplied'].includes(value.action))
                    return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && value.action === 'helperDisplayGuardResult' && typeof value.requestId === 'string') {
                const id = value.requestId, guard = guards.get(id);
                if (!guard)
                    return;
                guards.delete(id);
                clearTimeout(guard.timer);
                if (value.ok !== true || pending.size || editPending || editFinished || editReceipts.size) {
                    unlock(id, guard.runtimeId);
                    guard.reject(new Error(typeof value.error === 'string' ? value.error : handlers.current.t('speech.helperSaveBusy')));
                    return;
                }
                heldGuards.add(id);
                eventEndpoint?.setHostEventsEnabled(false);
                // 锁从准备重绘时取得，随后还要覆盖最多 25s 服务端重渲染和 60s 隐藏投影发布。
                // 留 5s 调度余量；失败路径仍会主动 cancel，不依赖此兜底过期。
                let held = true;
                const expires = Date.now() + 90000;
                const check = () => { if (!currentRuntime() || !held || Date.now() > expires)
                    throw new Error(handlers.current.t('speech.helperStoryChanged')); };
                guard.resolve({ check, commit: check, cancel: () => { if (held) {
                        held = false;
                        heldGuards.delete(id);
                        if (!heldGuards.size)
                            eventEndpoint?.setHostEventsEnabled(true);
                        unlock(id, guard.runtimeId);
                    } } });
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && value.action === 'helperDisplayApplied' && typeof value.requestId === 'string') {
                const receipt = displayReceipts.get(value.requestId);
                if (!receipt)
                    return;
                displayReceipts.delete(value.requestId);
                clearTimeout(receipt.timer);
                try {
                    receipt.lease.commit();
                }
                catch (error) {
                    setBranchError(displayFailure(error, handlers.current.t));
                }
                finally {
                    receipt.lease.cancel();
                    displayBusy = false;
                }
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && value.action === 'helperDisplayRefresh' && typeof value.requestId === 'string' && value.requestId.length <= 96) {
                const target = iframeRef.current.contentWindow, requestId = value.requestId;
                const respond = (data) => { if (currentRuntime() && iframeRef.current?.contentWindow === target)
                    target?.postMessage({ source: 'dsh-tavern-card', action: 'helperDisplayResult', requestId, runtimeId, ...data }, '*'); };
                if (displayBusy || pending.size || editPending || editFinished) {
                    respond({ ok: false, error: handlers.current.t('speech.helperSaveBusy') });
                    return;
                }
                displayBusy = true;
                void (async () => {
                    const binding = props.helperBinding;
                    if (!binding || value.storyId !== binding.storyId || typeof value.historyRevision !== 'string' || value.historyRevision.length > 96 || value.ids !== null && (!Array.isArray(value.ids) || value.ids.length > 4096 || value.ids.some(id => typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id >= 4096)))
                        throw new Error(handlers.current.t('speech.helperUnsupported'));
                    const snapshot = await waitHelperDisplay(Promise.resolve(handlers.current.onHelperRefresh?.()), AbortSignal.timeout(5000));
                    if (!currentRuntime() || !snapshot || snapshot.storyId !== value.storyId || snapshot.historyRevision !== value.historyRevision || Array.isArray(value.ids) && value.ids.some(id => Number(id) >= snapshot.messages.length))
                        throw new Error(handlers.current.t('speech.helperStoryChanged'));
                    const lease = await prepareHelperDisplay(binding.sessionId, { storyId: binding.storyId, historyRevision: value.historyRevision, ids: value.ids });
                    if (!currentRuntime()) {
                        lease.cancel();
                        return;
                    }
                    const timer = setTimeout(() => { displayReceipts.delete(requestId); lease.cancel(); if (currentRuntime())
                        displayBusy = false; }, 10000);
                    displayReceipts.set(requestId, { lease, timer });
                    respond({ ok: true });
                })().catch(error => { if (currentRuntime())
                    displayBusy = false; respond({ ok: false, error: displayFailure(error, handlers.current.t) }); });
                return;
            }
            if ((heldGuards.size || guards.size) && helperRecord(value) && value.source === 'dsh-tavern-card' && typeof value.action === 'string') {
                const responses = { helperMessageEdit: 'helperMessageEditResult', helperVariablesCommit: 'helperVariablesResult', helperSnapshotGet: 'helperSnapshotResult', helperScriptLibraryCommit: 'helperScriptLibraryResult', helperScriptLibrariesGet: 'helperScriptLibrariesResult', helperWorldbookOperation: 'helperWorldbookResult', helperWorldbookContextGet: 'helperWorldbookContextResult', helperWorldbookBind: 'helperWorldbookBindResult' };
                const isGuardMutation = value.action === 'helperMessageEdit' || value.action === 'helperVariablesCommit' || value.action === 'helperScriptLibraryCommit' || value.action === 'helperWorldbookOperation' && value.operation !== 'get' || value.action === 'helperWorldbookBind';
                const action = heldGuards.size ? responses[value.action] : (isGuardMutation ? responses[value.action] : undefined);
                if (action) {
                    iframeRef.current.contentWindow?.postMessage({ source: 'dsh-tavern-card', action, requestId: value.requestId, runtimeId, ok: false, error: handlers.current.t('speech.helperSaveBusy') }, '*');
                    return;
                }
                if (value.action === 'swipeGreeting')
                    return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && value.action === 'helperMessageEditApplied' && typeof value.requestId === 'string') {
                const branch = editReceipts.get(value.requestId);
                if (branch) {
                    editReceipts.delete(value.requestId);
                    void Promise.resolve().then(() => handlers.current.onMessageBranch?.(branch)).then(() => { if (currentRuntime()) {
                        setBranchError(null);
                        handlers.current.onBranchError?.(null, null);
                    } }, error => { if (currentRuntime()) {
                        const message = describeError(error);
                        setBranchError(message);
                        handlers.current.onBranchError?.(branch, message);
                        handlers.current.onScriptError?.(message);
                    } });
                }
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && value.action === 'helperMessageEdit' && typeof value.requestId === 'string' && value.requestId.length <= 96) {
                const target = iframeRef.current.contentWindow, requestId = value.requestId, requestKey = String(runtimeId) + '\0' + requestId;
                const respond = (result) => { if (currentRuntime() && iframeRef.current?.contentWindow === target)
                    target?.postMessage({ source: 'dsh-tavern-card', action: 'helperMessageEditResult', requestId, runtimeId, ...result }, '*'); };
                if (pending.has(requestKey))
                    return;
                if (pending.size >= 4 || editPending || editFinished || editReceipts.size) {
                    respond({ ok: false, error: handlers.current.t('speech.helperSaveBusy') });
                    return;
                }
                pending.add(requestKey);
                editPending = true;
                void (async () => {
                    if (!handlers.current.onMessageEdit || !handlers.current.onMessageBranch || typeof value.storyId !== 'string' || value.storyId !== props.helperBinding?.storyId || typeof value.historyRevision !== 'string' || value.historyRevision.length > 96)
                        throw new Error(handlers.current.t('speech.helperUnsupported'));
                    const result = await handlers.current.onMessageEdit({ ...await leaseFor(runtimeId), storyId: value.storyId, historyRevision: value.historyRevision, edits: parseHelperMessageEdits(value.edits), ...(value.before === undefined ? {} : { before: parseHelperMessageEdits(value.before) }) });
                    if (currentRuntime() && result.branch) {
                        editFinished = true;
                        editReceipts.set(requestId, result.branch);
                        setEditedBranch(result.branch);
                        setBranchError(null);
                    }
                    respond({ ok: true, result });
                })().catch(error => respond({ ok: false, error: error instanceof Error ? error.message : String(error) })).finally(() => { if (currentRuntime())
                    editPending = false; pending.delete(requestKey); });
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && value.action === 'helperScriptChoices' && props.onScriptReady && props.helperBinding && eventEndpoint?.matchesRuntime(value.runtimeId)) {
                const serial = ++choiceSerial, binding = props.helperBinding;
                void (async () => { try {
                    if (typeof value.messageId !== 'number')
                        throw new Error('选项目标消息无效');
                    const choices = parseScriptChoices(value.choices), context = await handlers.current.onHelperRefresh?.();
                    if (!active || serial !== choiceSerial)
                        return;
                    if (!context || context.storyId !== binding.storyId || context.storyId !== value.storyId || context.historyRevision !== value.historyRevision)
                        throw new Error(handlers.current.t('speech.helperStoryChanged'));
                    publishScriptChoices(choiceOwner, binding.sessionId, context, value.messageId, choices);
                }
                catch (error) {
                    if (active && serial === choiceSerial) {
                        clearScriptChoices(choiceOwner);
                        handlers.current.onScriptError?.(error instanceof Error ? error.message : String(error));
                    }
                } })();
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && value.action === 'helperScriptDiagnostic' && eventEndpoint?.matchesRuntime(value.runtimeId) && typeof value.error === 'string' && value.error.length > 0 && value.error.length <= 2000) {
                choiceSerial++;
                clearScriptChoices(choiceOwner);
                handlers.current.onScriptError?.(value.error);
                handlers.current.onScriptReady?.(false);
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && value.action === 'helperScriptReady' && eventEndpoint?.matchesRuntime(value.runtimeId)) {
                if (value.ok === true && registration?.runtimeId === value.runtimeId && registration?.failed)
                    return;
                handlers.current.onScriptReady?.(value.ok === true);
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && typeof value.action === 'string' && value.action.startsWith('helperEvent')) {
                (value.action === 'helperEventConnect' || value.action === 'helperEventDisconnect') && handlers.current.onScriptReady?.(false);
                eventEndpoint?.receive(value);
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && value.action === 'helperScriptLibraryApplied' && typeof value.requestId === 'string') {
                if (scriptReceipts.has(value.requestId) && props.helperBinding) {
                    scriptReceipts.clear();
                    notifyHelperScripts(props.helperBinding.sessionId, props.helperBinding.storyId);
                }
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && (value.action === 'helperScriptLibraryCommit' || value.action === 'helperScriptLibrariesGet') && typeof value.requestId === 'string' && value.requestId.length <= 96) {
                const target = iframeRef.current.contentWindow, requestId = value.requestId, requestKey = String(runtimeId) + '\0' + requestId, resultAction = value.action === 'helperScriptLibraryCommit' ? 'helperScriptLibraryResult' : 'helperScriptLibrariesResult';
                const respond = (result) => { if (currentRuntime() && iframeRef.current?.contentWindow === target)
                    target?.postMessage({ source: 'dsh-tavern-card', action: resultAction, requestId, runtimeId, ...result }, '*'); };
                if (pending.has(requestKey))
                    return;
                if (pending.size >= 4) {
                    respond({ ok: false, error: handlers.current.t('speech.helperSaveBusy') });
                    return;
                }
                pending.add(requestKey);
                void (async () => {
                    if (typeof value.storyId !== 'string' || value.storyId !== props.helperBinding?.storyId)
                        throw new Error(handlers.current.t('speech.helperStoryChanged'));
                    if (value.action === 'helperScriptLibrariesGet') {
                        if (!handlers.current.onScriptRefresh)
                            throw new Error(handlers.current.t('speech.helperUnsupported'));
                        const context = await handlers.current.onScriptRefresh();
                        if (context.storyId !== value.storyId)
                            throw new Error(handlers.current.t('speech.helperStoryChanged'));
                        respond({ ok: true, context });
                        return;
                    }
                    if (!handlers.current.onScriptCommit || typeof value.bindingRevision !== 'string' || value.bindingRevision.length > 96 || typeof value.revision !== 'string' || value.revision.length > 96 || !['global', 'preset', 'character'].includes(String(value.type)))
                        throw new Error(handlers.current.t('speech.helperUnsupported'));
                    const library = await handlers.current.onScriptCommit({ ...await leaseFor(runtimeId), storyId: value.storyId, bindingRevision: value.bindingRevision, type: value.type, revision: value.revision, trees: parseHelperScriptTrees(value.trees) });
                    if (currentRuntime()) {
                        scriptReceipts.add(requestId);
                        if (scriptReceipts.size > 16)
                            scriptReceipts.delete(scriptReceipts.values().next().value);
                    }
                    respond({ ok: true, library });
                })().catch(error => respond({ ok: false, error: error instanceof Error ? error.message : String(error) })).finally(() => pending.delete(requestKey));
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && (value.action === 'helperWorldbookOperation' || value.action === 'helperWorldbookContextGet' || value.action === 'helperWorldbookBind') && typeof value.requestId === 'string' && value.requestId.length <= 96) {
                const target = iframeRef.current.contentWindow, requestId = value.requestId, requestKey = String(runtimeId) + '\0' + requestId, resultAction = value.action === 'helperWorldbookOperation' ? 'helperWorldbookResult' : value.action === 'helperWorldbookBind' ? 'helperWorldbookBindResult' : 'helperWorldbookContextResult';
                const respond = (result) => { if (currentRuntime() && iframeRef.current?.contentWindow === target)
                    target?.postMessage({ source: 'dsh-tavern-card', action: resultAction, requestId, runtimeId, ...result }, '*'); };
                if (pending.has(requestKey))
                    return;
                if (pending.size >= 4) {
                    respond({ ok: false, error: handlers.current.t('speech.helperSaveBusy') });
                    return;
                }
                pending.add(requestKey);
                void (async () => {
                    if (typeof value.storyId !== 'string' || value.storyId !== props.helperBinding?.storyId)
                        throw new Error(handlers.current.t('speech.helperStoryChanged'));
                    if (value.action === 'helperWorldbookBind') {
                        if (!handlers.current.onWorldbookBind || typeof value.bindingRevision !== 'string' || value.bindingRevision.length > 96 || !['global', 'character', 'chat', 'ensure-chat', 'settings'].includes(String(value.kind)))
                            throw new Error(handlers.current.t('speech.helperUnsupported'));
                        const context = await handlers.current.onWorldbookBind({ ...await leaseFor(runtimeId), storyId: value.storyId, bindingRevision: value.bindingRevision, kind: value.kind, selection: helperJson(value.selection, 16384) });
                        if (context.storyId !== value.storyId)
                            throw new Error(handlers.current.t('speech.helperStoryChanged'));
                        respond({ ok: true, context });
                        return;
                    }
                    if (value.action === 'helperWorldbookContextGet') {
                        if (!handlers.current.onWorldbookRefresh)
                            throw new Error(handlers.current.t('speech.helperUnsupported'));
                        const context = await handlers.current.onWorldbookRefresh();
                        if (context.storyId !== value.storyId)
                            throw new Error(handlers.current.t('speech.helperStoryChanged'));
                        respond({ ok: true, context });
                        return;
                    }
                    if (!handlers.current.onWorldbookRequest || typeof value.bindingRevision !== 'string' || value.bindingRevision.length > 96 || typeof value.name !== 'string' || value.name.length > 256 || !['get', 'replace', 'create', 'upsert', 'delete'].includes(String(value.operation)) || value.revision !== undefined && (typeof value.revision !== 'string' || value.revision.length > 96))
                        throw new Error(handlers.current.t('speech.helperUnsupported'));
                    const result = await handlers.current.onWorldbookRequest({ ...await leaseFor(runtimeId, value.operation !== 'get'), storyId: value.storyId, bindingRevision: value.bindingRevision, name: value.name, operation: value.operation, ...(value.revision === undefined ? {} : { revision: value.revision }), ...(value.entries === undefined ? {} : { entries: helperJson(value.entries, 8 * 1024 * 1024) }), ...(value.label === undefined ? {} : { label: value.label }) });
                    respond({ ok: true, result });
                })().catch(error => respond({ ok: false, error: error instanceof Error ? error.message : String(error) })).finally(() => pending.delete(requestKey));
                return;
            }
            if (helperRecord(value) && value.source === 'dsh-tavern-card' && (value.action === 'helperVariablesCommit' || value.action === 'helperSnapshotGet')
                && typeof value.requestId === 'string' && value.requestId.length <= 96) {
                const target = iframeRef.current.contentWindow, requestId = value.requestId, requestKey = String(runtimeId) + '\0' + requestId;
                const resultAction = value.action === 'helperSnapshotGet' ? 'helperSnapshotResult' : 'helperVariablesResult';
                const respond = (result) => {
                    if (currentRuntime() && iframeRef.current?.contentWindow === target)
                        target?.postMessage({ source: 'dsh-tavern-card', action: resultAction, requestId, runtimeId, ...result }, '*');
                };
                if (pending.has(requestKey))
                    return;
                if (pending.size >= 4) {
                    respond({ ok: false, error: handlers.current.t('speech.helperSaveBusy') });
                    return;
                }
                pending.add(requestKey);
                void (async () => {
                    if (value.action === 'helperSnapshotGet') {
                        const refresh = handlers.current.onHelperRefresh;
                        if (!refresh || typeof value.storyId !== 'string')
                            throw new Error(handlers.current.t('speech.helperUnsupported'));
                        const snapshot = await refresh();
                        if (snapshot.storyId !== value.storyId)
                            throw new Error(handlers.current.t('speech.helperStoryChanged'));
                        respond({ ok: true, snapshot });
                        return;
                    }
                    const commit = handlers.current.onHelperCommit;
                    if (!commit || typeof value.storyId !== 'string' || typeof value.historyRevision !== 'string')
                        throw new Error(handlers.current.t('speech.helperUnsupported'));
                    const snapshot = await commit({ ...await leaseFor(runtimeId), storyId: value.storyId, historyRevision: value.historyRevision, changes: helperChanges(value.changes) });
                    respond({ ok: true, scopes: snapshot.scopes });
                })().catch(error => respond({ ok: false, error: error instanceof Error ? error.message : String(error) })).finally(() => pending.delete(requestKey));
                return;
            }
            const parsed = parseCardBridgeMessage(e.data);
            if (!parsed)
                return;
            if (parsed.action === 'swipeGreeting' && typeof parsed.index === 'number') {
                void leaseFor(runtimeId).then(lease => { if (currentRuntime())
                    return handlers.current.onSwipeGreeting?.(parsed.index, lease.frameLease); }).catch(error => { if (currentRuntime())
                    setBranchError(error instanceof Error ? error.message : String(error)); });
            }
            if (!legacyHeight && parsed.action === 'resize' && typeof parsed.height === 'number' && Number.isFinite(parsed.height)) {
                setFrameH(Math.min(8000, Math.max(24, Math.ceil(parsed.height))));
            }
        };
        const unsubscribeMsg = subscribeWindowMessage(iframeRef.current?.contentWindow, onMsg);
        return () => { active = false; stopTheme(); if (rotateReadOnly.current === rotate)
            rotateReadOnly.current = () => { }; closeRegistration(); stopStory?.(); clearScriptChoices(choiceOwner); unregisterGuard?.(); for (const [id, guard] of guards) {
            clearTimeout(guard.timer);
            unlock(id, guard.runtimeId);
            guard.reject(new Error('卡面已关闭'));
        } for (const receipt of displayReceipts.values()) {
            clearTimeout(receipt.timer);
            receipt.lease.cancel();
        } eventEndpoint?.dispose(); unsubscribeMsg(); };
    }, [srcDoc, props.helperBinding?.sessionId, props.helperBinding?.storyId, props.helperMessageId]);
    useLayoutEffect(() => { rotateReadOnly.current(Boolean(props.readOnly || props.refreshing)); }, [props.readOnly, props.refreshing]);
    const frameStyle = frameH != null
        ? { height: frameH, minHeight: 0, overflow: 'hidden' }
        : props.compact
            ? { height: 48, minHeight: 0, overflow: 'auto' }
            : props.widget
                ? { height: 160, minHeight: 0, overflow: 'auto' }
                : { overflow: 'auto' };
    return (_jsxs(_Fragment, { children: [_jsx("iframe", { ref: iframeRef, className: `dsh-tavern-speechHtml${props.widget || props.compact ? ' is-widget' : ''}${props.sidebarMode && !props.widget && !props.compact ? ' is-sidebar' : ''}`, "data-loading": frameH == null ? 'true' : undefined, sandbox: "allow-scripts", srcDoc: srcDoc, title: props.title, style: frameStyle }), (editedBranch || branchError) && _jsxs("div", { className: "dsh-tavern-cardBackupBar", children: [editedBranch && _jsx(Btn, { onClick: () => {
                            setBranchError(null);
                            void Promise.resolve().then(() => props.onMessageBranch?.(editedBranch)).then(() => { if (mountedRef.current)
                                props.onBranchError?.(null, null); }, error => {
                                if (!mountedRef.current)
                                    return;
                                const message = describeError(error);
                                setBranchError(message);
                                props.onBranchError?.(editedBranch, message);
                            });
                        }, children: t('speech.openEditedBranch') }), _jsx(Err, { message: branchError })] })] }));
}
/** 按宿主、会话和角色卸载旧气泡状态，慢请求的报错不能留到新会话。 */
export function SpeechBubble(props) {
    return _jsx(SpeechBubbleSession, { ...props }, `${remoteIdentity(props.remote)}:${props.sessionId}:${props.cardId}`);
}
/** 格式化紧凑字符/Token 计数，如 `194300 → 194.3k`、`840 → 840`。 */
export function formatCompactCount(count) {
    if (count >= 100000)
        return `${(count / 1000).toFixed(1)}k`;
    if (count >= 1000)
        return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return String(Math.max(0, Math.round(count)));
}
/** 计算开场白入模净化节省百分比（优先按估算 Token，退回按字符数）。 */
export function greetingSavedPercent(rawChars, promptChars, rawTokensEst, promptTokensEst) {
    if (rawTokensEst > 0)
        return Math.max(0, Math.min(99, Math.round((1 - promptTokensEst / rawTokensEst) * 100)));
    if (rawChars > 0)
        return Math.max(0, Math.min(99, Math.round((1 - promptChars / rawChars) * 100)));
    return 0;
}
/** 构造开场白净化徽标文案与悬停详情。 */
export function formatGreetingOptimization(opt, t) {
    const pct = greetingSavedPercent(opt.rawChars, opt.promptChars, opt.rawTokensEst, opt.promptTokensEst);
    const modeLabel = t(opt.mode === 'strip-code' ? 'speech.greetingOptimizedMode.stripCode' : 'speech.greetingOptimizedMode.plainText');
    const isRequestCopy = opt.scope === 'request-copy';
    return {
        pct,
        isRequestCopy,
        label: t(isRequestCopy ? 'speech.greetingOptimizedRequestCopy' : 'speech.greetingOptimized', {
            raw: formatCompactCount(opt.rawChars),
            prompt: formatCompactCount(opt.promptChars),
            pct,
        }),
        tooltip: t('speech.greetingOptimizedTooltip', {
            mode: modeLabel,
            rawTokens: formatCompactCount(opt.rawTokensEst),
            promptTokens: formatCompactCount(opt.promptTokensEst),
        }),
    };
}
/** 提取发给模型的净化后正文：分离存储直接用宿主 `rawText`，旧会话请求副本使用服务端附带预览或纯文本回退。 */
export function resolveGreetingPromptText(opt, rawText) {
    if (opt.scope === 'request-copy') {
        if (typeof opt.promptPreview === 'string' && opt.promptPreview.length > 0)
            return opt.promptPreview;
        return sanitizeGreetingForPrompt(rawText, opt.mode).promptText;
    }
    return rawText;
}
/** 复制纯文本通用帮手（兼容剪贴板权限受限环境）。 */
async function copyTextToClipboard(text) {
    try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    }
    catch { /* fall through to execCommand */ }
    try {
        if (typeof document === 'undefined')
            return false;
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    }
    catch {
        return false;
    }
}
/** 开场白入模净化详情弹窗：展示净化档位、作用口径、节省估算与实际入模正文。 */
export function GreetingOptimizationDialog(props) {
    const t = useT();
    const toast = useToast();
    const { opt, promptText } = props;
    const pct = greetingSavedPercent(opt.rawChars, opt.promptChars, opt.rawTokensEst, opt.promptTokensEst);
    const savedTokens = Math.max(0, opt.rawTokensEst - opt.promptTokensEst);
    const modeLabel = t(opt.mode === 'strip-code' ? 'speech.greetingOptimizedMode.stripCode' : 'speech.greetingOptimizedMode.plainText');
    const isRequestCopy = opt.scope === 'request-copy';
    const onCopyPrompt = async () => {
        const ok = await copyTextToClipboard(promptText);
        toast.show(ok ? t('speech.greetingInspectCopied') : t('speech.copyFailed'));
    };
    return (_jsxs(_Fragment, { children: [_jsx(Dialog, { open: props.open, title: t('speech.greetingInspectTitle'), onClose: props.onClose, width: "lg", footer: _jsxs(_Fragment, { children: [_jsx(Btn, { size: "sm", onClick: () => void onCopyPrompt(), children: t('speech.greetingInspectCopy') }), _jsx(Btn, { primary: true, size: "sm", onClick: props.onClose, children: t('action.close') })] }), children: _jsxs("div", { className: "dsh-tavern-optInspect", children: [_jsx("p", { className: "dsh-tavern-optInspectNote", children: t(isRequestCopy ? 'speech.greetingInspectScopeRequest' : 'speech.greetingInspectScopeHost') }), opt.placeholderFallback && (_jsx("p", { className: "dsh-tavern-optInspectNote", children: t('speech.greetingInspectPlaceholder') })), _jsxs("div", { className: "dsh-tavern-optInspectGrid", children: [_jsxs("div", { className: "dsh-tavern-optInspectCell", children: [_jsx("span", { className: "dsh-tavern-optInspectLabel", children: t('speech.greetingInspectMode') }), _jsx("span", { className: "dsh-tavern-optInspectValue", children: modeLabel })] }), _jsxs("div", { className: "dsh-tavern-optInspectCell", children: [_jsx("span", { className: "dsh-tavern-optInspectLabel", children: t('speech.greetingInspectSaved') }), _jsx("span", { className: "dsh-tavern-optInspectValue", children: t('speech.greetingInspectSavedValue', { pct, tokens: formatCompactCount(savedTokens) }) })] }), _jsxs("div", { className: "dsh-tavern-optInspectCell", children: [_jsx("span", { className: "dsh-tavern-optInspectLabel", children: t('speech.greetingInspectRaw') }), _jsx("span", { className: "dsh-tavern-optInspectValue", children: t('speech.greetingInspectStats', {
                                                chars: formatCompactCount(opt.rawChars),
                                                tokens: formatCompactCount(opt.rawTokensEst),
                                            }) })] }), _jsxs("div", { className: "dsh-tavern-optInspectCell", children: [_jsx("span", { className: "dsh-tavern-optInspectLabel", children: t('speech.greetingInspectPrompt') }), _jsx("span", { className: "dsh-tavern-optInspectValue", children: t('speech.greetingInspectStats', {
                                                chars: formatCompactCount(opt.promptChars),
                                                tokens: formatCompactCount(opt.promptTokensEst),
                                            }) })] })] }), _jsx("div", { className: "dsh-tavern-optInspectLabel", children: t('speech.greetingInspectPromptLabel') }), _jsx("pre", { className: "dsh-tavern-optInspectPre", "data-tavern-greeting-prompt-preview": true, children: promptText })] }) }), toast.node] }));
}
/** 可点击的开场白净化徽标：展示节省概览，点击打开详情弹窗核对实际发送给模型的文本。 */
export function GreetingOptimizationBadge(props) {
    const t = useT();
    const [open, setOpen] = useState(false);
    const formatted = formatGreetingOptimization(props.opt, t);
    const promptText = useMemo(() => (open ? resolveGreetingPromptText(props.opt, props.rawText) : ''), [open, props.opt, props.rawText]);
    return (_jsxs(_Fragment, { children: [_jsx("button", { type: "button", className: `dsh-tavern-optBadge${formatted.isRequestCopy ? ' is-request-copy' : ''}`, title: formatted.tooltip, "data-tavern-greeting-opt-badge": props.opt.scope ?? 'host-history', onClick: () => setOpen(true), children: formatted.label }), open && (_jsx(GreetingOptimizationDialog, { open: open, onClose: () => setOpen(false), opt: props.opt, promptText: promptText }))] }));
}
/** 侧边栏入口按钮上的简洁文本摘要：已净化文本直接使用，旧会话优先复用服务端预览避免重复扫描大文本。 */
function greetingLauncherExcerpt(rawText, opt, maxChars = 160) {
    const source = opt?.scope === 'request-copy' && opt.promptPreview ? opt.promptPreview : rawText;
    const clean = source.includes('<') ? sanitizeGreetingForPrompt(source, 'plain-text').promptText : source;
    const normalized = clean.replace(/[#>*_`~]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!normalized || normalized.startsWith('[交互式开场白界面'))
        return '';
    return normalized.length > maxChars ? `${normalized.slice(0, maxChars).trimEnd()}…` : normalized;
}
/** 右侧边栏小图标（不新增宿主图标包导出依赖，兼容旧宿主与轻量测试 mock）。 */
function SidebarPanelIcon() {
    return (_jsxs("svg", { width: "14", height: "14", viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", className: "dsh-tavern-inlineIcon", children: [_jsx("rect", { x: "1.5", y: "2.5", width: "13", height: "11", rx: "2", stroke: "currentColor", strokeWidth: "1.4" }), _jsx("line", { x1: "10", y1: "2.5", x2: "10", y2: "13.5", stroke: "currentColor", strokeWidth: "1.4" })] }));
}
/** 安全 HTML 源码回退：保留 `<details>` 等块并隐藏机读标签，避免报错回退清空正文。 */
function safeRawFallbackText(rawText) {
    try {
        return presentRenderedOutput(rawText, false).text;
    }
    catch (error) {
        if (error instanceof DisplayMetaLimitError)
            throw error;
        return stripDisplayOpaqueMeta(rawText);
    }
}
/** 判定已渲染结果是否会挂载真实沙箱 iframe（纯文本与不受自定义 CSS 影响的原生 `<details>` 折叠块不占 iframe）。 */
export function renderedHasIframeHtml(value, interactiveCards) {
    if (interactiveCards === false || value.interactiveCards === false)
        return false;
    const cssTargetsDetails = cardCssAffectsPlainDetails(value.cardCss);
    if (value.parts && value.parts.length > 0) {
        return value.parts.some((part) => part.kind === 'html' && (part.title !== undefined || cssTargetsDetails || parsePlainDetailsBlocks(part.text) === null));
    }
    const htmls = value.htmls?.length ? value.htmls : value.html ? [value.html] : [];
    return htmls.some((html) => cssTargetsDetails || parsePlainDetailsBlocks(html) === null);
}
const SUMMARY_ESCAPABLE = new Set(['\\', '*', '`', '~', '_']);
const SUMMARY_INVISIBLE_RE = /[\u200B-\u200D\u2060\uFEFF]/g;
function isSummarySpace(char) {
    return char === undefined || /\s/.test(char);
}
/**
 * 纯 React 线性 $O(n)$ 折叠标题行内格式渲染：仅支持 `**strong**`、`*em*`、`` `code` ``、`~~del~~` 与反斜杠转义，
 * 绝不使用 `dangerouslySetInnerHTML`，不解析原始 HTML、链接、图片或下划线强调（保留 `____------...------____`）。
 */
function renderPlainSummary(summary) {
    if (!summary)
        return '';
    if (!summary.includes('*') && !summary.includes('`') && !summary.includes('~') && !summary.includes('\\')) {
        return summary;
    }
    const backtickRuns = new Map();
    if (summary.includes('`')) {
        let i = 0;
        while (i < summary.length) {
            if (summary[i] === '\\' && i + 1 < summary.length && SUMMARY_ESCAPABLE.has(summary[i + 1])) {
                i += 2;
                continue;
            }
            if (summary[i] === '`') {
                const start = i;
                while (i < summary.length && summary[i] === '`')
                    i++;
                const len = i - start;
                let list = backtickRuns.get(len);
                if (!list) {
                    list = [];
                    backtickRuns.set(len, list);
                }
                list.push({ start, end: i });
                continue;
            }
            i++;
        }
    }
    const backtickCursor = new Map();
    const tokens = [];
    let textStart = 0;
    const flushText = (end) => {
        if (end > textStart)
            tokens.push({ kind: 'text', text: summary.slice(textStart, end) });
    };
    let i = 0;
    while (i < summary.length) {
        const ch = summary[i];
        if (ch === '\\' && i + 1 < summary.length && SUMMARY_ESCAPABLE.has(summary[i + 1])) {
            flushText(i);
            tokens.push({ kind: 'text', text: summary[i + 1] });
            i += 2;
            textStart = i;
            continue;
        }
        if (ch === '`') {
            const start = i;
            while (i < summary.length && summary[i] === '`')
                i++;
            const len = i - start;
            const runs = backtickRuns.get(len);
            let cursor = backtickCursor.get(len) ?? 0;
            if (runs) {
                while (cursor < runs.length && runs[cursor].start < i)
                    cursor++;
                backtickCursor.set(len, cursor);
                const closeRun = runs[cursor];
                if (closeRun) {
                    flushText(start);
                    let inner = summary.slice(i, closeRun.start);
                    if (inner.length >= 2 && inner[0] === ' ' && inner[inner.length - 1] === ' ' && /[^ ]/.test(inner)) {
                        inner = inner.slice(1, -1);
                    }
                    tokens.push({ kind: 'code', text: inner });
                    backtickCursor.set(len, cursor + 1);
                    i = closeRun.end;
                    textStart = i;
                    continue;
                }
            }
            continue;
        }
        if (ch === '~' && summary[i + 1] === '~') {
            const start = i;
            while (i < summary.length && summary[i] === '~')
                i++;
            if (i - start === 2) {
                const canOpen = !isSummarySpace(summary[i]);
                const canClose = !isSummarySpace(summary[start - 1]);
                if (canOpen || canClose) {
                    flushText(start);
                    tokens.push({ kind: 'delim', mark: '~~', raw: '~~', canOpen, canClose });
                    textStart = i;
                }
            }
            continue;
        }
        if (ch === '*') {
            const start = i;
            while (i < summary.length && summary[i] === '*')
                i++;
            const len = i - start;
            if (len <= 3) {
                const canOpen = !isSummarySpace(summary[i]);
                const canClose = !isSummarySpace(summary[start - 1]);
                if (canOpen || canClose) {
                    flushText(start);
                    if (len === 1) {
                        tokens.push({ kind: 'delim', mark: '*', raw: '*', canOpen, canClose });
                    }
                    else if (len === 2) {
                        tokens.push({ kind: 'delim', mark: '**', raw: '**', canOpen, canClose });
                    }
                    else if (canClose && !canOpen) {
                        tokens.push({ kind: 'delim', mark: '*', raw: '*', canOpen, canClose });
                        tokens.push({ kind: 'delim', mark: '**', raw: '**', canOpen, canClose });
                    }
                    else {
                        tokens.push({ kind: 'delim', mark: '**', raw: '**', canOpen, canClose });
                        tokens.push({ kind: 'delim', mark: '*', raw: '*', canOpen, canClose });
                    }
                    textStart = i;
                }
            }
            continue;
        }
        i++;
    }
    flushText(summary.length);
    const openers = { '**': [], '*': [], '~~': [] };
    const pairs = new Map();
    const activeDepth = { '**': 0, '*': 0, '~~': 0 };
    for (let idx = 0; idx < tokens.length; idx++) {
        const token = tokens[idx];
        if (token.kind !== 'delim')
            continue;
        const list = openers[token.mark];
        if (token.canClose && list.length > 0) {
            const openerIdx = list[list.length - 1];
            if (idx > openerIdx + 1) {
                list.pop();
                pairs.set(openerIdx, idx);
                for (const other of ['**', '*', '~~']) {
                    const otherList = openers[other];
                    while (otherList.length > 0 && otherList[otherList.length - 1] > openerIdx)
                        otherList.pop();
                }
                continue;
            }
        }
        if (token.canOpen)
            list.push(idx);
    }
    const renderRange = (from, to) => {
        const out = [];
        let buf = '';
        const flushBuf = () => {
            if (buf) {
                out.push(buf);
                buf = '';
            }
        };
        let idx = from;
        while (idx < to) {
            const token = tokens[idx];
            if (token.kind === 'text') {
                buf += token.text;
                idx++;
                continue;
            }
            if (token.kind === 'code') {
                flushBuf();
                out.push(_jsx("code", { children: token.text }, `s:${idx}`));
                idx++;
                continue;
            }
            const closeIdx = pairs.get(idx);
            if (closeIdx !== undefined && closeIdx < to && activeDepth[token.mark] === 0) {
                flushBuf();
                activeDepth[token.mark]++;
                const children = renderRange(idx + 1, closeIdx);
                activeDepth[token.mark]--;
                if (token.mark === '**')
                    out.push(_jsx("strong", { children: children }, `s:${idx}`));
                else if (token.mark === '*')
                    out.push(_jsx("em", { children: children }, `s:${idx}`));
                else
                    out.push(_jsx("del", { children: children }, `s:${idx}`));
                idx = closeIdx + 1;
                continue;
            }
            buf += token.raw;
            idx++;
        }
        flushBuf();
        return out;
    };
    const nodes = renderRange(0, tokens.length);
    return nodes.length === 1 && typeof nodes[0] === 'string' ? nodes[0] : nodes;
}
export const PlainDetailsFoldView = memo(function PlainDetailsFoldView(props) {
    const { block, defaultSummary, labels, fileMentions, textInteractionSource } = props;
    const rawSummary = block.summary?.trim() ?? '';
    const visibleSummary = rawSummary.replace(SUMMARY_INVISIBLE_RE, '').trim() ? rawSummary : defaultSummary;
    const normalizedChildren = useMemo(() => block.children.map((child) => (child.kind === 'markdown' ? normalizeHostMarkdown(child.text) : null)), [block.children]);
    return (_jsxs("details", { className: "dsh-tavern-fold", open: block.open || undefined, children: [_jsx("summary", { children: _jsx("span", { className: "dsh-tavern-foldSummaryText", children: renderPlainSummary(visibleSummary) }) }), block.children.length > 0 && (_jsx("div", { className: "dsh-tavern-foldBody", children: block.children.map((child, childIndex) => child.kind === 'markdown' ? (_jsx(MarkdownText, { text: normalizedChildren[childIndex] ?? '', streaming: false, labels: labels, fileMentions: fileMentions, textInteractionSource: textInteractionSource }, `md:${childIndex}`)) : (_jsx(PlainDetailsFoldView, { block: child.block, defaultSummary: defaultSummary, labels: labels, fileMentions: fileMentions, textInteractionSource: textInteractionSource }, `nested:${childIndex}`))) }))] }));
});
/**
 * 一份可独立存活的卡面投影。重绘时新投影先以 hidden 真挂载，完成 iframe ready
 * 与宿主显示事件后只切换容器可见性；key 不变，已启动的沙箱不会为发布再执行一次。
 */
export const DisplayProjection = memo(function DisplayProjection(props) {
    const { remote, sessionId, rawText, streaming, value } = props;
    const t = useT(), markdownLabels = useMarkdownLabels();
    const locale = getTavernLocale();
    const interactive = props.interactiveCards !== false && value.interactiveCards !== false;
    const prepared = useMemo(() => guardDisplay(() => {
        const htmls = !streaming && interactive
            ? value.htmls?.length ? value.htmls : value.html ? [value.html] : []
            : [];
        const text = !streaming
            ? interactive || value.text || value.parts !== undefined ? value.text : safeRawFallbackText(rawText)
            : presentStreamingParts(rawText, interactive).text;
        const storedParts = !streaming ? value.parts : undefined;
        const parts = storedParts && storedParts.length > 0
            ? interactive
                ? [...storedParts]
                : storedParts.some(part => part.kind === 'html')
                    ? disableInteractiveParts(storedParts)
                    : [...storedParts]
            : [...htmls.map(html => ({ kind: 'html', text: html })), ...(text ? [{ kind: 'markdown', text }] : [])];
        if (!parts.length)
            parts.push({ kind: 'markdown', text: text || ' ' });
        return parts;
    }), [streaming, interactive, value, rawText]);
    const blocked = prepared === undefined;
    const visibleParts = prepared ?? [];
    const cssTargetsDetails = useMemo(() => cardCssAffectsPlainDetails(value.cardCss), [value.cardCss]);
    const plainFolds = useMemo(() => visibleParts.map(part => interactive && !streaming && !cssTargetsDetails && part.kind === 'html' && part.title === undefined
        ? parsePlainDetailsBlocks(part.text)
        : null), [visibleParts, interactive, streaming, cssTargetsDetails]);
    const normalizedMarkdowns = useMemo(() => visibleParts.map(part => (part.kind === 'markdown' ? (interactive ? normalizeHostMarkdown(part.text) : part.text) : null)), [visibleParts, interactive]);
    // 每个卡面会内嵌完整消息快照。普通气泡重绘只更新事件回调，不重复序列化历史。
    const frameDocs = useMemo(() => {
        const colorScheme = readHostColorScheme();
        let frameIndex = 0;
        return visibleParts.map((part, index) => {
            if (part.kind !== 'html' || plainFolds[index] !== null)
                return null;
            return buildCardSrcDoc(part.text, {
                greetings: value.greetings ?? [], greetingIndex: value.greetingIndex ?? 0, connectHosts: value.whitelist,
                colorScheme,
                customCss: value.cardCss,
                helperSnapshot: value.helper, scriptLibraries: value.helperScripts, worldbooks: value.helperWorldbooks,
                scriptLibraryLabels: { saving: t('speech.scriptSaving'), saved: t('speech.scriptSaved'), failed: t('speech.scriptSaveFailed') },
                persistenceLabels: { saving: t('speech.helperSaving'), saved: t('speech.helperSaved'), failed: t('speech.helperSaveFailed'), refresh: t('speech.helperRefresh') },
                helperContext: { message: value.helper?.messages[value.helper.currentMessageId]?.message ?? rawText, messageId: value.canSwipeGreeting !== false ? 0 : props.messageId ?? 0, name: props.name,
                    macroName: value.characterName ?? props.name, userName: value.userName, frameIndex: frameIndex++,
                    canSwipe: value.canSwipeGreeting !== false && Boolean(props.onSwipeGreeting) },
                helperLabels: { diagnostics: t('speech.helperMessages'), unsupported: t('speech.helperUnsupported') },
                variableStyles: CARD_VARIABLE_STYLES,
                variableLabels: cardVariableLabels(t, value.helper ? t('speech.helperDataNote') : t('speech.cardDataNote')),
            });
        });
    }, [visibleParts, plainFolds, value, rawText, props.messageId, props.name, Boolean(props.onSwipeGreeting), locale]);
    const htmlCount = useMemo(() => frameDocs.reduce((count, doc) => count + (doc !== null ? 1 : 0), 0), [frameDocs]);
    const projectionTarget = useMemo(() => ({}), [value, interactive, streaming]);
    const cycleRef = useRef({ target: projectionTarget, seenDocs: new Map(), done: false, active: true });
    if (cycleRef.current.target !== projectionTarget) {
        cycleRef.current.target = projectionTarget;
        cycleRef.current.seenDocs.clear();
        if (props.skipCompleteValueRef?.current === value) {
            props.skipCompleteValueRef.current = null;
            cycleRef.current.done = true;
        }
        else {
            cycleRef.current.done = false;
        }
    }
    const latest = useRef({ isCurrent: props.isCurrent, onComplete: props.onComplete, onFailure: props.onFailure });
    latest.current = { isCurrent: props.isCurrent, onComplete: props.onComplete, onFailure: props.onFailure };
    const allFramesReady = () => {
        const seen = cycleRef.current.seenDocs;
        for (let i = 0; i < frameDocs.length; i++) {
            const doc = frameDocs[i];
            if (doc !== null && doc !== undefined && seen.get(i) !== doc)
                return false;
        }
        return true;
    };
    const completeDisplay = () => {
        const cycle = cycleRef.current;
        const expectedTarget = projectionTarget;
        if (!cycle.active || cycle.target !== expectedTarget || cycle.done || !allFramesReady() || streaming)
            return;
        cycle.done = true;
        const current = () => cycle.active && cycle.target === expectedTarget && latest.current.isCurrent();
        void (async () => {
            if (props.messageId === undefined || !hasHelperEventAudience(sessionId))
                return;
            if (!current())
                throw new HelperDisplayError('stale');
            let context = value.helperContext;
            if (value.helper) {
                const message = value.helper.messages[value.helper.currentMessageId];
                if (!message || message.role === 'system')
                    throw new HelperDisplayError('stale');
                context = { storyId: value.helper.storyId, historyRevision: value.helper.historyRevision,
                    currentMessageId: value.helper.currentMessageId, currentMessageRole: message.role };
            }
            else if (!context) {
                // 无任何卡面监听消息渲染事件时，直接跳过旧宿主的 getHelperSnapshot 补拉 RPC。
                if (!hasHelperEventListener(sessionId, 'character_message_rendered') && !hasHelperEventListener(sessionId, 'user_message_rendered'))
                    return;
                // 兼容仍返回旧 RenderedOutput 形状的同代宿主；新服务纯文本走紧凑上下文，
                // HTML 则始终携带完整 helper 快照。
                const response = await waitHelperDisplay(remote.getHelperSnapshot({ sessionId, messageId: props.messageId }), AbortSignal.timeout(5000));
                if (!response.ok)
                    throw new Error(response.error.message);
                const message = response.value.messages[response.value.currentMessageId];
                if (!message || message.role === 'system')
                    throw new HelperDisplayError('stale');
                context = { storyId: response.value.storyId, historyRevision: response.value.historyRevision,
                    currentMessageId: response.value.currentMessageId, currentMessageRole: message.role };
            }
            if (!context || !current())
                throw new HelperDisplayError('stale');
            const renderedEvent = context.currentMessageRole === 'user' ? 'user_message_rendered' : 'character_message_rendered';
            if (!hasHelperEventListener(sessionId, renderedEvent, context.storyId))
                return;
            await emitHelperHostEvent(sessionId, context.storyId, renderedEvent, context.currentMessageRole === 'user' ? [context.currentMessageId] : [context.currentMessageId, 'normal'], current);
        })().then(() => {
            if (current())
                latest.current.onComplete();
        }).catch(error => {
            if (!cycle.active && cycle.target === expectedTarget)
                cycle.done = false;
            if (current())
                latest.current.onFailure(error);
        });
    };
    // StrictMode 会对新挂载执行 setup→cleanup→setup：先复位 active=true，再执行无卡面投影收口，
    // 否则第二次挂载或 Offscreen 恢复时 completeDisplay 先读到 active=false 而提前退出。
    useEffect(() => {
        const cycle = cycleRef.current;
        cycle.active = true;
        return () => { cycle.active = false; };
    }, []);
    useEffect(() => {
        if (blocked) {
            // 父气泡和侧栏在同轮 effect 中清理旧错误。等它们完成后再通知失败，
            // 已被替换的草稿不能影响新投影，也不能按「零个 iframe」误报完成。
            let active = true;
            queueMicrotask(() => {
                if (active && latest.current.isCurrent())
                    latest.current.onFailure(new Error(t('speech.metaLimit')));
            });
            return () => { active = false; };
        }
        if (!htmlCount)
            completeDisplay();
    }, [projectionTarget, htmlCount, streaming, blocked]);
    // publishing 首帧已经把旧投影移除并显示了本容器；layout effect 后才能通知 all
    // 聚合继续发送 CHAT_CHANGED，避免事件先于真实 DOM 发布。
    useLayoutEffect(() => { if (props.publishing && !blocked)
        props.onPublished?.(); }, [props.publishing, props.onPublished, blocked]);
    if (blocked)
        return null;
    const textInteractionSource = !streaming && Boolean(props.messageId);
    const content = [];
    visibleParts.forEach((part, index) => {
        if (part.kind === 'markdown') {
            const shown = normalizedMarkdowns[index] ?? '';
            if (!shown.trim())
                return;
            content.push(_jsx(MarkdownText, { text: shown, streaming: Boolean(streaming), labels: markdownLabels, fileMentions: props.fileMentions, textInteractionSource: textInteractionSource }, `text:${index}`));
            return;
        }
        const folds = plainFolds[index];
        if (folds !== null && folds !== undefined) {
            content.push(_jsx(Fragment, { children: folds.map((block, foldIndex) => (_jsx(PlainDetailsFoldView, { block: block, defaultSummary: t('speech.detailsSummary'), labels: markdownLabels, fileMentions: props.fileMentions, textInteractionSource: textInteractionSource }, `plain-fold:${index}:${foldIndex}`))) }, `fold-group:${index}`));
            return;
        }
        const srcDoc = frameDocs[index];
        const fullDocumentCover = isFullHtmlDocument(part.text);
        const widget = !fullDocumentCover && visibleParts.length > 1;
        const frame = _jsx(SpeechHtmlFrame, { onFrameReady: () => {
                const cycle = cycleRef.current;
                if (cycle.target !== projectionTarget)
                    return;
                cycle.seenDocs.set(index, srcDoc);
                completeDisplay();
            }, registerDisplayGuard: props.registerDisplayGuard, srcDoc: srcDoc, title: part.title || props.name, widget: widget, compact: !streaming && !fullDocumentCover, sidebarMode: props.sidebarMode, readOnly: props.staging, refreshing: !props.staging && Boolean(props.refreshing), onReadOnlyViolation: props.staging ? () => props.onFailure(new HelperDisplayError('stale')) : undefined, remote: value.helper ? remote : undefined, helperMessageId: props.messageId, helperBinding: value.helper ? { sessionId, storyId: value.helper.storyId } : undefined, onSwipeGreeting: props.onSwipe, onMessageBranch: props.onMessageBranch, onMessageEdit: props.messageId === undefined ? undefined : async (request) => {
                const result = await remote.editHelperMessages({ ...request, sessionId, messageId: props.messageId });
                if (!result.ok)
                    throw new Error(result.error.message);
                if (result.value.snapshot)
                    notifyHelperStory(sessionId, result.value.snapshot.storyId);
                return result.value;
            }, onWorldbookBind: props.messageId === undefined ? undefined : async (request) => {
                const result = await remote.rebindHelperWorldbooks({ ...request, sessionId, messageId: props.messageId });
                if (!result.ok)
                    throw new Error(result.error.message);
                if (request.kind !== 'chat' && request.kind !== 'ensure-chat') {
                    invalidateSessionBinding(sessionId);
                    window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId }));
                }
                return result.value;
            }, onWorldbookRequest: props.messageId === undefined ? undefined : async (request) => {
                const result = await remote.helperWorldbookOperation({ ...request, sessionId, messageId: props.messageId });
                if (!result.ok)
                    throw new Error(result.error.message);
                return result.value;
            }, onWorldbookRefresh: props.messageId === undefined ? undefined : async () => {
                if (!value.helper)
                    throw new Error(t('speech.helperUnsupported'));
                const result = await remote.getHelperWorldbookContext({ sessionId, storyId: value.helper.storyId });
                if (!result.ok)
                    throw new Error(result.error.message);
                return result.value;
            }, onScriptCommit: props.messageId === undefined ? undefined : async (request) => {
                const result = await remote.commitSessionHelperScripts({ ...request, sessionId });
                if (!result.ok)
                    throw new Error(result.error.message);
                return result.value;
            }, onScriptRefresh: props.messageId === undefined ? undefined : async () => {
                if (!value.helper)
                    throw new Error(t('speech.helperUnsupported'));
                const result = await remote.getSessionHelperScripts({ sessionId, storyId: value.helper.storyId });
                if (!result.ok)
                    throw new Error(result.error.message);
                return result.value;
            }, onHelperCommit: props.messageId === undefined ? undefined : async (request) => {
                const result = await remote.commitHelperVariables({ ...request, sessionId, messageId: props.messageId });
                if (!result.ok)
                    throw new Error(result.error.message);
                notifyHelperStory(sessionId, result.value.storyId);
                return result.value;
            }, onHelperRefresh: props.messageId === undefined ? undefined : async () => {
                const result = await remote.getHelperSnapshot({ sessionId, messageId: props.messageId });
                if (!result.ok)
                    throw new Error(result.error.message);
                return result.value;
            } }, `${index}:${part.text.length}`);
        content.push(part.title
            ? _jsxs("details", { className: "dsh-tavern-reason", children: [_jsx("summary", { children: part.title }), frame] }, `fold:${index}`)
            : frame);
    });
    if (content.length === 0 && !(interactive && value.pendingHtml)) {
        content.push(_jsx(MarkdownText, { text: " ", streaming: Boolean(streaming), labels: markdownLabels, fileMentions: props.fileMentions, textInteractionSource: textInteractionSource }, "text:empty"));
    }
    return _jsxs("div", { className: `dsh-tavern-displayProjection${props.staging ? ' is-staging' : ''}`, "aria-hidden": props.staging || undefined, children: [content, interactive && value.pendingHtml && _jsx("div", { className: "dsh-tavern-muted", role: "status", children: t('speech.cardIncomplete') })] });
});
function SpeechBubbleSession(props) {
    const { remote, sessionId, cardId, name, rawText, streaming, onSwipeGreeting } = props;
    const t = useT();
    const markdownLabels = useMarkdownLabels();
    const showSpeaker = useSpeakerHeader();
    const globalInteractiveCards = useGlobalInteractiveCards();
    const greetingDisplayMode = useGreetingDisplayMode();
    const hasRightSidebar = useHasRightSidebar();
    const [expandedInline, setExpandedInline] = useState(false);
    useEffect(() => { setExpandedInline(false); }, [sessionId, props.messageId, greetingDisplayMode]);
    const displaySettingsRevision = useDisplaySettingsRevision();
    // 头像走进程内缓存（key=cardId，TTL 60s）：同一会话的 N 条气泡不再各传一次 dataURL。
    const avatar = useLoader(() => cachedAvatar(remote, cardId), [cardId], Boolean(cardId) && showSpeaker);
    const loaded = useLoader(
    // 同时挂载的气泡合批请求，长历史首屏不再逐条回传整段快照（见 renderBatch.ts）。
    () => renderOutputBatched(remote, { sessionId, text: rawText, messageId: props.messageId }), [sessionId, rawText, props.messageId, props.interactiveCards, props.bindingRevision, displaySettingsRevision], Boolean(rawText) && !streaming);
    // 刚结束流式的气泡在首个 output/render 回包前沿用流式展示，不收成骨架屏再展开；
    // 回包（成功或失败）后交回常规投影。历史消息首屏仍用骨架，避免先闪未处理原文。
    const streamHandoff = useRef(false);
    if (streaming)
        streamHandoff.current = true;
    else if (loaded.state.status === 'ready' || loaded.state.status === 'error')
        streamHandoff.current = false;
    const knownCharacterRevision = useRef(undefined);
    useEffect(() => {
        const revision = props.characterRevision;
        if (revision === undefined)
            return;
        // 详情通常晚于气泡首屏返回；undefined→首个 revision 只是建立基线，服务端首屏
        // 已读取当前角色，不能让长历史的每条消息因此再做一次完整 output/render。
        if (knownCharacterRevision.current === undefined) {
            knownCharacterRevision.current = revision;
            return;
        }
        if (knownCharacterRevision.current === revision)
            return;
        knownCharacterRevision.current = revision;
        avatar.reload();
        loaded.reload();
    }, [props.characterRevision, avatar.reload, loaded.reload]);
    const [display, setDisplay] = useState(null);
    const [stage, setStage] = useState(null);
    const stageRef = useRef(null);
    const projectionSerial = useRef(0);
    // 资产/绑定刷新期间沿用上一份已成功发布的投影，避免短暂显示原始 HTML 源码。
    // 正文或消息身份改变时立即失效；会话与角色身份由 SpeechBubble 的 key 隔离。
    const projectionIdentity = useMemo(() => ({}), [sessionId, rawText, props.messageId, props.interactiveCards, streaming]);
    // 普通错误重试时保留可读原文。正则或模板也可能拼出超限标签，此时不能退回尚未替换的正文。
    const failedProjection = useRef(null);
    if (loaded.state.status === 'error') {
        failedProjection.current = { identity: projectionIdentity, metaLimit: isDisplayMetaLimitMessage(loaded.state.message) };
    }
    else if (loaded.state.status === 'ready') {
        failedProjection.current = null;
    }
    const failure = failedProjection.current?.identity === projectionIdentity ? failedProjection.current : null;
    const lastReady = useRef(null);
    if (loaded.state.status === 'ready' && (lastReady.current?.source !== loaded.state || lastReady.current.identity !== projectionIdentity)) {
        // 同一消息仅因绑定/设置重载刷新且前后都不含真实 iframe 时保持投影挂载，避免把已展开的原生 `<details>` 折叠回去。
        const keepMounted = lastReady.current !== null
            && lastReady.current.identity === projectionIdentity
            && !renderedHasIframeHtml(lastReady.current.state.value, props.interactiveCards)
            && !renderedHasIframeHtml(loaded.state.value, props.interactiveCards);
        lastReady.current = { identity: projectionIdentity, source: loaded.state, state: loaded.state, id: keepMounted ? lastReady.current.id : ++projectionSerial.current };
    }
    const remembered = lastReady.current?.identity === projectionIdentity ? lastReady.current : null;
    const baseProjectionId = remembered?.id ?? 0;
    const currentBase = loaded.state.status === 'ready' ? loaded.state : remembered?.source;
    const visibleState = loaded.state.status === 'ready' ? loaded.state : remembered?.state ?? loaded.state;
    const validDisplay = display?.base === currentBase ? display : null;
    const validStage = stage?.base === currentBase ? stage : null;
    const activeOverride = validStage?.phase === 'publishing' ? validStage : validDisplay;
    const rendered = { state: useMemo(() => activeOverride
            ? { status: 'ready', value: activeOverride.value }
            : visibleState, [activeOverride, visibleState]) };
    const activeProjectionId = activeOverride?.id ?? baseProjectionId;
    const activeProjectionIdRef = useRef(activeProjectionId);
    activeProjectionIdRef.current = activeProjectionId;
    const displayRef = useRef(display);
    displayRef.current = display;
    const skipCompleteValueRef = useRef(null);
    const interactiveCardsRef = useRef(props.interactiveCards);
    interactiveCardsRef.current = props.interactiveCards;
    const inlineHiddenRef = useRef(false);
    const sidebarGenerationRef = useRef(0);
    const sidebarRefreshRef = useRef(null);
    const displayGuards = useRef(new Set());
    const renderLatest = useRef(rendered.state);
    renderLatest.current = rendered.state;
    const [lifecycleError, setLifecycleError] = useState(null);
    useEffect(() => setLifecycleError(null), [loaded.state]);
    useEffect(() => {
        if (props.messageId === undefined || streaming)
            return;
        let alive = true;
        const stop = registerHelperDisplay(sessionId, async (request, signal) => {
            if (request.ids === null && stageRef.current)
                throw new HelperDisplayError('busy');
            const current = renderLatest.current;
            if (request.ids === null && current.status !== 'ready')
                throw new HelperDisplayError('stale');
            // 旧气泡的显示快照可以落后于新消息；仅冻结剧情归属，目标下标和修订必须以当前宿主快照为准。
            const currentContext = current.status === 'ready' ? (current.value.helper ?? current.value.helperContext) : undefined;
            if (currentContext && currentContext.storyId !== request.storyId)
                throw new HelperDisplayError('stale');
            const response = await waitHelperDisplay(remote.getHelperSnapshot({ sessionId, messageId: props.messageId }), signal);
            if (!response.ok)
                throw new Error(response.error.message);
            const snapshot = response.value;
            if (snapshot.storyId !== request.storyId || snapshot.historyRevision !== request.historyRevision)
                throw new HelperDisplayError('stale');
            if (request.ids !== null && !request.ids.includes(snapshot.currentMessageId))
                return null;
            if (stageRef.current)
                throw new HelperDisplayError('busy');
            if (current.status !== 'ready')
                throw new HelperDisplayError('stale');
            const leases = [];
            try {
                const results = await Promise.allSettled([...displayGuards.current].map(guard => guard(request)));
                for (const result of results)
                    if (result.status === 'fulfilled')
                        leases.push(result.value);
                const failed = results.find(result => result.status === 'rejected');
                if (failed?.status === 'rejected')
                    throw failed.reason;
                const next = await waitHelperDisplay(remote.renderOutputText({ sessionId, text: rawText, messageId: props.messageId }), signal);
                if (!next.ok)
                    throw new Error(next.error.message);
                const nextContext = next.value.helper ?? next.value.helperContext;
                const verified = nextContext ? { ok: true, value: nextContext } : await waitHelperDisplay(remote.getHelperSnapshot({ sessionId, messageId: props.messageId }), signal);
                if (!verified.ok || verified.value.storyId !== request.storyId || verified.value.historyRevision !== request.historyRevision)
                    throw new HelperDisplayError('stale');
                const check = () => { if (!alive || renderLatest.current !== current)
                    throw new HelperDisplayError('stale'); for (const lease of leases)
                    lease.check(); };
                check();
                let resolve, reject, committed = false, record;
                const after = new Promise((yes, no) => { resolve = yes; reject = no; });
                void after.catch(() => { });
                const release = () => { for (const lease of leases)
                    lease.cancel(); };
                const previousDisplay = displayRef.current;
                const keepMounted = inlineHiddenRef.current
                    || (!renderedHasIframeHtml(current.value, interactiveCardsRef.current)
                        && !renderedHasIframeHtml(next.value, interactiveCardsRef.current));
                const abort = (error, report = committed) => {
                    if (record.settled)
                        return;
                    record.settled = true;
                    clearTimeout(record.timer);
                    release();
                    if (stageRef.current === record) {
                        stageRef.current = null;
                        if (alive) {
                            if (record.phase === 'in-place' && committed) {
                                // 回滚到已发布的旧值时跳过 DisplayProjection 的重复收口，避免重发 character_message_rendered。
                                skipCompleteValueRef.current = current.value;
                                setDisplay(previousDisplay);
                            }
                            else {
                                setStage(previous => previous?.id === record.id ? null : previous);
                            }
                        }
                    }
                    reject(error);
                    if (report && alive)
                        setLifecycleError(displayFailure(error, t));
                };
                record = { id: keepMounted ? activeProjectionIdRef.current : ++projectionSerial.current, base: currentBase ?? loaded.state, value: next.value,
                    phase: keepMounted ? 'in-place' : 'preparing', after, settled: false,
                    abort,
                    ready: () => {
                        if (record.settled || stageRef.current !== record)
                            return;
                        if (record.phase === 'in-place') {
                            if (sidebarRefreshRef.current?.ready === record.ready)
                                sidebarRefreshRef.current = null;
                            record.settled = true;
                            clearTimeout(record.timer);
                            release();
                            stageRef.current = null;
                            resolve();
                            return;
                        }
                        if (record.phase !== 'preparing')
                            return;
                        try {
                            check();
                            record.phase = 'publishing';
                            if (alive)
                                setStage({ ...record });
                        }
                        catch (error) {
                            abort(error, true);
                        }
                    },
                    published: () => {
                        if (record.settled || stageRef.current !== record || record.phase !== 'publishing')
                            return;
                        record.settled = true;
                        clearTimeout(record.timer);
                        release();
                        setDisplay({ base: record.base, value: record.value, id: record.id });
                        stageRef.current = null;
                        setStage(null);
                        resolve();
                    } };
                return { check, after: () => after, current: () => alive && renderLatest.current.status === 'ready' && renderLatest.current.value === next.value,
                    cancel: () => { if (sidebarRefreshRef.current?.ready === record.ready)
                        sidebarRefreshRef.current = null; abort(new HelperDisplayError('stale'), false); }, commit: () => {
                        check();
                        if (stageRef.current)
                            throw new HelperDisplayError('busy');
                        committed = true;
                        record.timer = setTimeout(() => abort(new HelperDisplayError('timeout'), true), 60000);
                        stageRef.current = record;
                        setLifecycleError(null);
                        if (record.phase === 'in-place') {
                            const sidebarWaiting = inlineHiddenRef.current
                                && isCardHostedInSidebar(sessionId, props.messageId)
                                && isSidebarBodyMounted(sessionId);
                            if (sidebarWaiting) {
                                const generation = ++sidebarGenerationRef.current;
                                sidebarRefreshRef.current = { generation, ready: record.ready, abort: record.abort };
                                setDisplay({ base: record.base, value: record.value, id: record.id, generation });
                            }
                            else {
                                setDisplay({ base: record.base, value: record.value, id: record.id });
                                if (inlineHiddenRef.current)
                                    queueMicrotask(() => record.ready());
                            }
                        }
                        else
                            setStage(record);
                    } };
            }
            catch (error) {
                for (const lease of leases)
                    lease.cancel();
                throw error;
            }
        });
        return () => { alive = false; const pending = stageRef.current; if (pending?.base === (currentBase ?? loaded.state))
            pending.abort(new HelperDisplayError('stale'), false); stop(); };
    }, [sessionId, props.messageId, rawText, streaming, currentBase ?? loaded.state]);
    const avatarUrl = avatar.state.status === 'ready' ? avatar.state.value.dataUrl : null;
    // 交互卡渲染决策：对齐服务端 allowHtml = settings.interactiveCards && binding.interactiveCards !== false，
    // 全局关闭时会话级 true 不能越权覆盖，未就绪的流式与交接期沿用全局设置镜像。
    const interactive = props.interactiveCards !== false
        && (rendered.state.status === 'ready' ? rendered.state.value.interactiveCards !== false : globalInteractiveCards);
    const handoffActive = !streaming && rendered.state.status === 'loading' && streamHandoff.current;
    const continuation = useContinuationStream(streaming || handoffActive ? props.streamSource : undefined, props.turn, props.messageId, rawText, interactive);
    const streamDisplay = useMemo(() => (streaming || handoffActive)
        ? guardDisplay(() => presentStreamingParts(continuation.text, interactive))
        : null, [streaming, handoffActive, continuation.text, interactive]);
    const likelySkeletonLoading = !streaming && !handoffActive && rendered.state.status === 'loading'
        && !failure
        && (!rawText.trim() || rawText.includes('<') || rawText.includes('<%') || rawText.includes('{{'));
    const blockFallback = Boolean(failure?.metaLimit && rendered.state.status !== 'ready');
    const fallback = useMemo(() => guardDisplay(() => {
        if (blockFallback)
            return undefined;
        if (streaming || handoffActive || likelySkeletonLoading)
            return '';
        if (rendered.state.status === 'ready' && (interactive || rendered.state.value.text || rendered.state.value.parts !== undefined))
            return '';
        const safe = safeRawFallbackText(rawText);
        return interactive ? normalizeHostMarkdown(safe) : safe;
    }), [blockFallback, streaming, handoffActive, likelySkeletonLoading, rendered.state, interactive, rawText]);
    const blocked = streamDisplay === undefined || fallback === undefined;
    const fallbackText = fallback ?? '';
    const text = !streaming && rendered.state.status === 'ready'
        ? interactive || rendered.state.value.text || rendered.state.value.parts !== undefined
            ? rendered.state.value.text
            : fallbackText
        : streamDisplay?.text ?? fallbackText;
    const plainReadyFallback = !streaming && rendered.state.status === 'loading' && !handoffActive && Boolean(text.trim())
        && !rawText.includes('<') && !rawText.includes('<%') && !rawText.includes('{{')
        && !isContinuationTurnInSource(props.streamSource, props.turn, props.messageId, rawText);
    const showingLoadingSkeleton = !streaming && rendered.state.status === 'loading' && !handoffActive
        && !plainReadyFallback && !failure;
    const regexDiagnostics = !streaming && rendered.state.status === 'ready' ? rendered.state.value.regexDiagnostics : undefined;
    const canSwipe = rendered.state.status === 'ready' ? rendered.state.value.canSwipeGreeting !== false : false;
    const toast = useToast();
    const swipeBusy = useRef(false);
    const [swipeError, setSwipeError] = useState(null);
    const swipeGreeting = async (index, frameLease) => {
        if (swipeBusy.current)
            return;
        if (!canSwipe) {
            setSwipeError(t('speech.swipeStarted'));
            return;
        }
        if (!onSwipeGreeting) {
            setSwipeError(t('speech.navigationUnavailable'));
            return;
        }
        swipeBusy.current = true;
        setSwipeError(null);
        try {
            await onSwipeGreeting(index, frameLease);
        }
        catch (cause) {
            setSwipeError(describeError(cause));
        }
        finally {
            swipeBusy.current = false;
        }
    };
    /** 复制纯文本：优先 navigator.clipboard，沙盒/权限被拒时回退 execCommand。 */
    const onCopy = async () => {
        if (showingLoadingSkeleton || blocked)
            return;
        const formatMarkdown = (source) => (interactive ? normalizeHostMarkdown(source) : source);
        let plain = '';
        if (!streaming && rendered.state.status === 'ready') {
            const value = rendered.state.value;
            const storedParts = value.parts;
            if (storedParts && storedParts.length > 0) {
                const displayParts = interactive
                    ? storedParts
                    : storedParts.some(part => part.kind === 'html')
                        ? guardDisplay(() => disableInteractiveParts(storedParts))
                        : storedParts;
                if (!displayParts) {
                    toast.show(t('speech.metaLimit'));
                    return;
                }
                const segments = displayParts.flatMap(part => {
                    if (part.kind === 'markdown') {
                        const shown = formatMarkdown(part.text);
                        return shown.trim() ? [shown] : [];
                    }
                    if (!interactive || part.title !== undefined)
                        return [];
                    const parsed = parsePlainDetailsBlocks(part.text);
                    if (!parsed)
                        return [];
                    const formatted = formatPlainDetailsText(parsed);
                    return formatted ? [formatted] : [];
                });
                plain = segments.join('\n\n');
            }
            else {
                const shownText = formatMarkdown(text);
                const htmlFragments = interactive ? (value.htmls?.length ? value.htmls : value.html ? [value.html] : []) : [];
                const foldSegments = htmlFragments.flatMap(html => {
                    const parsed = parsePlainDetailsBlocks(html);
                    if (!parsed)
                        return [];
                    const formatted = formatPlainDetailsText(parsed);
                    return formatted ? [formatted] : [];
                });
                plain = [...(shownText.trim() ? [shownText] : []), ...foldSegments].join('\n\n');
            }
            if (!plain.trim() && value.isGreeting) {
                // 整页 HTML 互动开场白卡片无 markdown 段落时，复制净化后的可读剧情正文，避免点击复制无响应。
                plain = value.greetingOptimization
                    ? resolveGreetingPromptText(value.greetingOptimization, rawText)
                    : rawText.includes('<')
                        ? sanitizeGreetingForPrompt(rawText, 'plain-text').promptText
                        : rawText;
            }
            if (!plain.trim())
                return;
        }
        else if (streaming || handoffActive) {
            const liveParts = streamDisplay?.parts ?? [];
            if (liveParts.length > 0) {
                plain = liveParts.flatMap(part => {
                    if (part.kind === 'markdown') {
                        const shown = formatMarkdown(part.text);
                        return shown.trim() ? [shown] : [];
                    }
                    if (part.kind === 'plain-details') {
                        const parsed = parsePlainDetailsBlocks(part.html);
                        if (!parsed)
                            return [];
                        const formatted = formatPlainDetailsText(parsed);
                        return formatted ? [formatted] : [];
                    }
                    return [];
                }).join('\n\n');
            }
            else {
                plain = formatMarkdown(text);
            }
            if (!plain.trim())
                return;
        }
        else {
            plain = text;
            if (!plain.trim())
                return;
        }
        const fallback = () => {
            try {
                const ta = document.createElement('textarea');
                ta.value = plain;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                const ok = document.execCommand('copy');
                ta.remove();
                toast.show(ok ? t('speech.copied') : t('speech.copyFailed'));
            }
            catch {
                toast.show(t('speech.copyFailed'));
            }
        };
        try {
            await navigator.clipboard.writeText(plain);
            toast.show(t('speech.copied'));
        }
        catch {
            fallback();
        }
    };
    const registerDisplayGuard = useCallback((guard) => {
        displayGuards.current.add(guard);
        return () => { displayGuards.current.delete(guard); };
    }, []);
    const readyValue = !streaming && rendered.state.status === 'ready' ? rendered.state.value : null;
    const isGreeting = readyValue?.isGreeting === true;
    const hostedInSidebar = useIsCardHostedInSidebar(sessionId, props.messageId, isGreeting);
    const isInteractiveGreeting = useMemo(() => isGreeting && readyValue !== null && renderedHasIframeHtml(readyValue, props.interactiveCards), [isGreeting, readyValue, props.interactiveCards]);
    const greetingOptInfo = isGreeting ? readyValue?.greetingOptimization : undefined;
    const collapseToLauncher = isInteractiveGreeting && (hostedInSidebar || (greetingDisplayMode === 'sidebar' && !expandedInline));
    inlineHiddenRef.current = collapseToLauncher;
    useEffect(() => {
        if (!hostedInSidebar && sidebarRefreshRef.current) {
            const pending = sidebarRefreshRef.current;
            sidebarRefreshRef.current = null;
            pending.ready();
        }
    }, [hostedInSidebar]);
    const launcherExcerpt = useMemo(() => (collapseToLauncher ? greetingLauncherExcerpt(rawText, greetingOptInfo) : ''), [collapseToLauncher, rawText, greetingOptInfo]);
    const swipeGreetingRef = useRef(swipeGreeting);
    swipeGreetingRef.current = swipeGreeting;
    const onMessageBranchRef = useRef(props.onMessageBranch);
    onMessageBranchRef.current = props.onMessageBranch;
    const greetingOwnerRef = useRef(null);
    if (!greetingOwnerRef.current)
        greetingOwnerRef.current = Symbol('tavern-greeting-bubble');
    const greetingRegisteredRef = useRef(false);
    const onSidebarDisplayComplete = useCallback((generation) => {
        const pending = sidebarRefreshRef.current;
        if (pending && pending.generation === generation) {
            sidebarRefreshRef.current = null;
            pending.ready();
        }
    }, []);
    const onSidebarDisplayFailure = useCallback((generation, error) => {
        const pending = sidebarRefreshRef.current;
        if (pending && pending.generation === generation) {
            sidebarRefreshRef.current = null;
            pending.abort(error, true);
        }
    }, []);
    const displayGeneration = validDisplay?.generation ?? 0;
    useEffect(() => {
        const owner = greetingOwnerRef.current;
        if (!isInteractiveGreeting || !readyValue) {
            if (greetingRegisteredRef.current) {
                greetingRegisteredRef.current = false;
                unregisterSessionGreetingCard(sessionId, props.messageId, owner);
            }
            return;
        }
        greetingRegisteredRef.current = true;
        registerSessionGreetingCard(sessionId, {
            sessionId,
            messageId: props.messageId,
            source: 'bubble',
            owner,
            displayGeneration,
            onSidebarDisplayComplete,
            onSidebarDisplayFailure,
            cardId,
            name,
            rawText,
            value: readyValue,
            interactiveCards: props.interactiveCards,
            remote,
            onSwipe: async (index, frameLease) => swipeGreetingRef.current(index, frameLease),
            onMessageBranch: onMessageBranchRef.current
                ? async (branch) => onMessageBranchRef.current?.(branch)
                : undefined,
            registerDisplayGuard,
            onReturnInline: () => setExpandedInline(true),
        });
        // 从右侧边栏内切开场白跳到新分支后，若新开场白仍为互动卡面，自动接续在右侧边栏打开。
        if (consumePendingSidebarOpen(sessionId)) {
            openGreetingInSidebar(sessionId, props.messageId);
        }
    }, [isInteractiveGreeting, readyValue, displayGeneration, onSidebarDisplayComplete, onSidebarDisplayFailure, sessionId, props.messageId, cardId, name, rawText, props.interactiveCards, remote]);
    useEffect(() => () => {
        if (greetingRegisteredRef.current) {
            greetingRegisteredRef.current = false;
            unregisterSessionGreetingCard(sessionId, props.messageId, greetingOwnerRef.current);
        }
    }, [sessionId, props.messageId]);
    const openInSidebar = () => {
        if (!openGreetingInSidebar(sessionId, props.messageId)) {
            // 宿主无右侧边栏服务或当前不可展开时，平滑回退为对话内展开。
            setExpandedInline(true);
        }
    };
    const stableSwipeGreeting = useCallback((index, frameLease) => swipeGreetingRef.current(index, frameLease), []);
    const readyHasIframeHtml = useMemo(() => readyValue !== null && renderedHasIframeHtml(readyValue, interactive), [readyValue, interactive]);
    const activeProjectionHandlers = useMemo(() => ({
        isCurrent: () => {
            const pending = stageRef.current;
            const allowed = !pending || (pending.phase === 'in-place' && !pending.settled && pending.value === readyValue);
            return allowed && renderLatest.current.status === 'ready' && renderLatest.current.value === readyValue;
        },
        onComplete: () => {
            const pending = stageRef.current;
            if (pending && pending.phase === 'in-place' && pending.value === readyValue)
                pending.ready();
        },
        onFailure: (error) => {
            const pending = stageRef.current;
            if (pending && pending.phase === 'in-place' && pending.value === readyValue)
                pending.abort(error, true);
            else
                setLifecycleError(displayFailure(error, t));
        },
    }), [readyValue, t]);
    const stageProjectionHandlers = useMemo(() => ({
        isCurrent: () => {
            const pending = stageRef.current;
            return Boolean(validStage && pending && !pending.settled && pending.id === validStage.id);
        },
        onComplete: () => {
            const pending = stageRef.current;
            if (validStage && pending?.id === validStage.id)
                pending.ready();
        },
        onFailure: (error) => {
            const pending = stageRef.current;
            if (validStage && pending?.id === validStage.id)
                pending.abort(error, true);
        },
        onPublished: () => {
            const pending = stageRef.current;
            if (validStage && pending?.id === validStage.id)
                pending.published();
        },
    }), [validStage]);
    const streamingPartCacheRef = useRef({ interactive, markdown: new Map(), folds: new Map() });
    useEffect(() => {
        if (streaming || handoffActive)
            return;
        streamingPartCacheRef.current.markdown.clear();
        streamingPartCacheRef.current.folds.clear();
    }, [streaming, handoffActive]);
    const preparedStreaming = useMemo(() => {
        if (!streamDisplay)
            return null;
        const prev = streamingPartCacheRef.current;
        const prevMd = prev.interactive === interactive ? prev.markdown : null;
        const nextMd = new Map();
        const nextFolds = new Map();
        const items = streamDisplay.parts.map((part) => {
            if (part.kind === 'markdown') {
                let shown = prevMd?.get(part.text);
                if (shown === undefined)
                    shown = interactive ? normalizeHostMarkdown(part.text) : part.text;
                nextMd.set(part.text, shown);
                return { kind: 'markdown', text: shown };
            }
            if (part.kind === 'plain-details') {
                let folds = prev.folds.get(part.html);
                if (folds === undefined)
                    folds = parsePlainDetailsBlocks(part.html);
                nextFolds.set(part.html, folds);
                return { kind: 'plain-details', folds };
            }
            return { kind: 'pending' };
        });
        streamingPartCacheRef.current = { interactive, markdown: nextMd, folds: nextFolds };
        return { items, pendingHtml: streamDisplay.pendingHtml };
    }, [streamDisplay, interactive]);
    const projectionNodes = [];
    if (blocked) {
        projectionNodes.push(_jsx(Err, { message: t('speech.metaLimit') }, "meta-limit"));
    }
    else if (preparedStreaming) {
        const defaultSummary = t('speech.detailsSummary');
        const liveNodes = [];
        preparedStreaming.items.forEach((part, index) => {
            if (part.kind === 'markdown') {
                if (!part.text.trim())
                    return;
                liveNodes.push(_jsx(MarkdownText, { text: part.text, streaming: Boolean(streaming), labels: markdownLabels, fileMentions: props.fileMentions }, `streaming-part-${index}`));
                return;
            }
            if (part.kind === 'plain-details' && part.folds) {
                liveNodes.push(_jsx(Fragment, { children: part.folds.map((block, foldIndex) => (_jsx(PlainDetailsFoldView, { block: block, defaultSummary: defaultSummary, labels: markdownLabels, fileMentions: props.fileMentions }, `plain-fold:${index}:${foldIndex}`))) }, `streaming-part-${index}`));
                return;
            }
            liveNodes.push(_jsxs("div", { role: "status", children: [_jsx("span", { className: "dsh-tavern-muted", children: t('speech.cardPending') }), _jsx(Skeleton, { height: 48 })] }, `streaming-part-${index}`));
        });
        if (liveNodes.length === 0 && !preparedStreaming.pendingHtml) {
            liveNodes.push(_jsx(MarkdownText, { text: " ", streaming: Boolean(streaming), labels: markdownLabels, fileMentions: props.fileMentions }, "streaming-part-0"));
        }
        if (preparedStreaming.pendingHtml) {
            liveNodes.push(_jsxs("div", { role: "status", children: [_jsx("span", { className: "dsh-tavern-muted", children: t('speech.cardPending') }), _jsx(Skeleton, { height: 48 })] }, "streaming-card"));
        }
        projectionNodes.push(_jsx("div", { className: "dsh-tavern-displayProjection", children: liveNodes }, "streaming-projection"));
    }
    else if (collapseToLauncher) {
        projectionNodes.push(_jsxs("div", { className: `dsh-tavern-greetingLauncher${hostedInSidebar ? ' is-hosted' : ''}`, "data-tavern-greeting-launcher": hostedInSidebar ? 'hosted' : 'collapsed', children: [_jsxs("div", { className: "dsh-tavern-greetingLauncherHead", children: [_jsx("span", { className: "dsh-tavern-badge is-accent", children: t('speech.greetingBadge') }), _jsx("span", { className: "dsh-tavern-greetingLauncherTitle", children: hostedInSidebar ? t('speech.greetingLauncherHostedTitle') : t('speech.greetingLauncherTitle') }), greetingOptInfo && (_jsx(GreetingOptimizationBadge, { opt: greetingOptInfo, rawText: rawText }))] }), launcherExcerpt
                    ? _jsx("p", { className: "dsh-tavern-greetingLauncherExcerpt", children: launcherExcerpt })
                    : _jsx("p", { className: "dsh-tavern-greetingLauncherHint", children: t('speech.greetingLauncherHint') }), _jsx("div", { className: "dsh-tavern-greetingLauncherActions", children: hostedInSidebar ? (_jsxs(_Fragment, { children: [_jsxs(Btn, { primary: true, size: "sm", onClick: openInSidebar, children: [_jsx(SidebarPanelIcon, {}), t('speech.greetingFocusSidebar')] }), _jsx(Btn, { size: "sm", onClick: () => closeGreetingInSidebar(sessionId, true), children: t('speech.greetingMoveInline') })] })) : (_jsxs(_Fragment, { children: [_jsxs(Btn, { primary: true, size: "sm", onClick: openInSidebar, children: [_jsx(SidebarPanelIcon, {}), hasRightSidebar ? t('speech.greetingOpenSidebar') : t('speech.greetingExpandInline')] }), hasRightSidebar && (_jsx(Btn, { size: "sm", onClick: () => setExpandedInline(true), children: t('speech.greetingExpandInline') }))] })) })] }, "greeting-launcher"));
    }
    else if (rendered.state.status === 'ready' && validStage?.phase !== 'publishing') {
        const value = rendered.state.value;
        projectionNodes.push(_jsx(DisplayProjection, { ...props, value: value, staging: false, refreshing: loaded.state.status !== 'ready', registerDisplayGuard: registerDisplayGuard, isCurrent: activeProjectionHandlers.isCurrent, onComplete: activeProjectionHandlers.onComplete, onFailure: activeProjectionHandlers.onFailure, skipCompleteValueRef: skipCompleteValueRef, onSwipe: stableSwipeGreeting }, `display:${activeProjectionId}`));
    }
    else if (rendered.state.status !== 'ready') {
        projectionNodes.push(showingLoadingSkeleton
            ? _jsx(Skeleton, { height: 48 }, "loading")
            : _jsx(MarkdownText, { text: text || ' ', streaming: Boolean(streaming), labels: markdownLabels, fileMentions: props.fileMentions, textInteractionSource: !streaming && Boolean(props.messageId) }, `fallback:${baseProjectionId}`));
    }
    if (validStage && !collapseToLauncher) {
        projectionNodes.push(_jsx(DisplayProjection, { ...props, value: validStage.value, staging: validStage.phase === 'preparing', publishing: validStage.phase === 'publishing', registerDisplayGuard: registerDisplayGuard, isCurrent: stageProjectionHandlers.isCurrent, onComplete: stageProjectionHandlers.onComplete, onFailure: stageProjectionHandlers.onFailure, onPublished: stageProjectionHandlers.onPublished, onSwipe: stableSwipeGreeting }, `display:${validStage.id}`));
    }
    const showGreetingInlineBar = !collapseToLauncher && (Boolean(greetingOptInfo) || (isInteractiveGreeting && (hasRightSidebar || (greetingDisplayMode === 'sidebar' && expandedInline))));
    const plainSettled = !streaming && !handoffActive && !validStage && readyValue !== null && !readyHasIframeHtml;
    return (_jsxs("div", { className: `dsh-tavern-speech dsh-tavern-rise${showSpeaker ? '' : ' is-plain'}${plainSettled ? ' is-plain-settled' : ''}`, children: [showSpeaker && _jsx(Avatar, { url: avatarUrl, name: name, size: 40, className: "dsh-tavern-speechAvatar" }), _jsxs("div", { className: "dsh-tavern-speechBody", children: [showSpeaker && _jsx("div", { className: "dsh-tavern-speechName", children: name }), showGreetingInlineBar && (_jsxs("div", { className: "dsh-tavern-greetingBar", "data-tavern-greeting-bar": "inline", children: [greetingOptInfo && (_jsx(GreetingOptimizationBadge, { opt: greetingOptInfo, rawText: rawText })), isInteractiveGreeting && hasRightSidebar && (_jsxs("button", { type: "button", className: "dsh-tavern-greetingChipBtn", onClick: openInSidebar, children: [_jsx(SidebarPanelIcon, {}), t('speech.greetingMoveToSidebar')] })), isInteractiveGreeting && greetingDisplayMode === 'sidebar' && expandedInline && (_jsx("button", { type: "button", className: "dsh-tavern-greetingChipBtn", onClick: () => setExpandedInline(false), children: t('speech.greetingCollapseButton') }))] })), _jsx(Err, { message: swipeError }), _jsx(Err, { message: lifecycleError }), (streaming || handoffActive) && continuation.error && _jsx(Err, { message: isDisplayMetaLimitMessage(continuation.error)
                            ? t('speech.metaLimit') : t('speech.continuationFailed', { error: continuation.error }) }), loaded.state.status === 'error' && _jsxs("div", { children: [!blocked && _jsx(Err, { message: failure?.metaLimit ? t('speech.metaUpdateLimit') : t('speech.renderFailed', { error: loaded.state.message }) }), _jsx(Btn, { onClick: loaded.reload, children: t('speech.retryRender') })] }), regexDiagnostics && _jsxs("details", { className: "dsh-tavern-reason", children: [_jsx("summary", { children: t('speech.regexFailures', { count: regexDiagnostics.total }) }), _jsx("ul", { children: regexDiagnostics.errors.map((error, index) => _jsxs("li", { children: [error.ruleName || error.ruleId, ": ", error.message] }, index)) }), regexDiagnostics.total > regexDiagnostics.errors.length && _jsx("div", { children: t('speech.regexFailuresMore', { count: regexDiagnostics.total - regexDiagnostics.errors.length }) })] }), projectionNodes, props.media, !streaming && loaded.state.status === 'ready' && rendered.state.status === 'ready' && (rendered.state.value.helper ?? rendered.state.value.helperContext) && _jsx(ScriptChoices, { sessionId: sessionId, context: (rendered.state.value.helper ?? rendered.state.value.helperContext) })] }), showSpeaker && _jsx("div", { className: "dsh-tavern-speechCopy", children: _jsx(IconBtn, { label: t('speech.copy'), disabled: showingLoadingSkeleton || blocked, onClick: () => void onCopy(), children: _jsx(IconCopyOutlineMedium, {}) }) }), toast.node] }));
}
