import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/**
 * 会话头部角色 chip（slot conversation.session.header.actions，session 作用域）。
 * 显示当前会话绑定的角色；点击展开绑定编辑 / 开场白 / 调试小面板。
 */
import { describeError } from '../core/guards.js';
import { DraftScope, useDraftGuard } from './drafts.js';
import { MemorySection } from './panel/memory.js';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BINDING_CHANGED_EVENT } from './actions.js';
import { CHARACTER_CHANGED_EVENT, cachedAvatar, cachedCharacterDetail, cachedSessionBinding, invalidateSessionBinding } from './cache.js';
import { remoteIdentity } from './remoteIdentity.js';
import { subscribeKeyedWindowEvent } from './windowEvents.js';
import { useT } from './i18n.js';
import { isTavernSession } from './mode.js';
import { useSessionView } from './sessionViews.js';
import { openChildSession } from './openChild.js';
import { TavernSeatChip } from './seatChip.js';
import { HelperScripts } from './helperScripts.js';
import { resolveCharacterLorebookSelection } from '../core/binding.js';
import { activeGreetingIndex, cardGreetingVariants } from '../core/greetingLog.js';
import { parseLorebook } from '../core/lorebookFormat.js';
import { LorebookEditor } from './panel/lorebookEditor.js';
import { EMPTY_SESSION_DEFAULTS } from './types.js';
import { IconCopyOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives';
import { Badge, Btn, CheckChips, ConfirmDialog, Dialog, Err, Field, IconBtn, Muted, Select, Skeleton, Tabs, Toggle, errOf, runAsync, useLoader, useToast } from './util.js';
export function defaultBinding(sessionId, cardId, defaults, cardLore, availableLorebooks) {
    const d = defaults ?? EMPTY_SESSION_DEFAULTS;
    const charLore = resolveCharacterLorebookSelection(d, cardLore, availableLorebooks);
    return {
        sessionId,
        cardId,
        presetId: d.presetId || null,
        personaId: d.personaId || null,
        lorebookIds: availableLorebooks ? d.lorebookIds.filter((id) => availableLorebooks.has(id)) : [...d.lorebookIds],
        characterLorebookId: charLore.characterLorebookId,
        ...(charLore.useEmbeddedLorebook !== undefined ? { useEmbeddedLorebook: charLore.useEmbeddedLorebook } : {}),
        ...(charLore.characterLorebookIds !== undefined ? { characterLorebookIds: charLore.characterLorebookIds } : {}),
        interactiveCards: null,
        greetingIndex: 0,
        authorNote: '',
        injectJournal: false,
        createdAt: new Date().toISOString(),
    };
}
export async function bindingFromDefaults(remote, sessionId, cardId, cardLoreHint, availableLorebooksHint) {
    const settingsPromise = remote.getSettings({});
    let cardLore = cardLoreHint;
    if (cardLore === undefined && typeof remote.getCharacterDetail === 'function') {
        const detail = await cachedCharacterDetail(remote, cardId).catch(() => null);
        if (detail?.ok) {
            cardLore = {
                hasCharacterBook: detail.value.hasCharacterBook,
                boundLorebookIds: detail.value.boundLorebookIds,
            };
        }
    }
    const r = await settingsPromise;
    // 读取设置失败时不能静默套用空默认值，否则一次暂时性的 RPC 故障会覆盖用户原有的绑定配置。
    if (!r.ok)
        throw new Error(r.error.message);
    let availableLorebooks = availableLorebooksHint;
    if (availableLorebooks === undefined && (cardLore?.boundLorebookIds?.length ?? 0) > 0 && typeof remote.listLorebooks === 'function') {
        const books = await remote.listLorebooks({}).catch(() => null);
        if (books?.ok)
            availableLorebooks = new Set(books.value.items);
    }
    return defaultBinding(sessionId, cardId, r.value.settings.defaults, cardLore, availableLorebooks);
}
/**
 * 草稿换卡：
 * - 切回已保存绑定的卡时恢复其原有的剧情、开场白、MVU 与世界书配置，避免 A→B→A 丢失原选择；
 * - 换到别的卡时清空剧情/开场白/MVU，并自动加载目标角色卡绑定的默认世界书（保留全局世界书）。
 */
export function draftWithCard(draft, saved, cardId, cardName, cardLore, loreDefaults, availableLorebooks) {
    const next = { ...draft, cardId, cardName: cardName ?? draft.cardName };
    if (cardId === draft.cardId)
        return next;
    if (saved && cardId === saved.cardId) {
        return {
            ...next,
            storyId: saved.storyId,
            greetingIndex: saved.greetingIndex,
            helperMvu: saved.helperMvu,
            characterLorebookId: saved.characterLorebookId,
            useEmbeddedLorebook: saved.useEmbeddedLorebook,
            characterLorebookIds: saved.characterLorebookIds ? [...saved.characterLorebookIds] : undefined,
        };
    }
    const lorePatch = cardLore !== undefined
        ? resolveCharacterLorebookSelection(loreDefaults ?? EMPTY_SESSION_DEFAULTS, cardLore, availableLorebooks)
        : {};
    return { ...next, storyId: undefined, greetingIndex: 0, helperMvu: undefined, ...lorePatch };
}
/** 独立于脚本运行器和全局交互开关的恢复入口；只在确认后放弃任务，不触碰宿主输入队列。 */
export function HelperMvuAbandonAction(props) {
    const t = useT(), pending = useRef(false), alive = useRef(true);
    const onBusyChangeRef = useRef(props.onBusyChange);
    onBusyChangeRef.current = props.onBusyChange;
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
            if (pending.current)
                onBusyChangeRef.current?.(false);
        };
    }, []);
    const [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false);
    const [error, setError] = useState(null), [done, setDone] = useState(false);
    const locked = busy || Boolean(props.disabled);
    const abandon = async () => {
        if (pending.current || props.disabled)
            return;
        pending.current = true;
        setBusy(true);
        props.onBusyChange?.(true);
        setError(null);
        setDone(false);
        try {
            const result = await props.remote.abandonHelperMvu({ sessionId: props.sessionId, storyId: props.storyId });
            if (!result.ok)
                throw new Error(result.error.message);
            if (alive.current) {
                setConfirm(false);
                setDone(true);
            }
        }
        catch (cause) {
            if (alive.current)
                setError(describeError(cause));
        }
        finally {
            const wasAlive = alive.current;
            pending.current = false;
            if (wasAlive) {
                setBusy(false);
                props.onBusyChange?.(false);
                props.onChanged();
            }
        }
    };
    return _jsxs("div", { className: "dsh-tavern-mvuRecovery", children: [_jsx(Btn, { danger: true, disabled: locked, onClick: () => { if (locked)
                    return; setError(null); setDone(false); setConfirm(true); }, children: t('chip.mvuAbandon.action') }), done && _jsx(Muted, { children: t('chip.mvuAbandon.done') }), _jsx(Err, { message: error }), _jsx(ConfirmDialog, { open: confirm, title: t('chip.mvuAbandon.title'), description: t('chip.mvuAbandon.desc') + (error ? '\n' + error : ''), confirmLabel: t('chip.mvuAbandon.action'), danger: true, busy: locked, onCancel: () => { if (!pending.current)
                    setConfirm(false); }, onConfirm: () => { void abandon(); } })] });
}
function PreDialog(props) {
    return (_jsx(Dialog, { open: true, title: props.title, onClose: props.onClose, width: "lg", layer: "sub", children: _jsx("pre", { tabIndex: 0, className: "dsh-tavern-modalPre", children: props.text }) }));
}
/** 千位缩写（12.3k）；null 显示 ?。 */
function fmtTokens(n) {
    if (n === null)
        return '?';
    return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}
function fmtRate(rate) {
    return rate === null ? '—' : `${(rate * 100).toFixed(1)}%`;
}
/** 等宽表格文本：与其它页签共用 pre 展示和复制。 */
function cacheUsageText(usage, t) {
    if (usage.total.steps === 0)
        return t('chip.preview.cacheNone');
    const row = (label, v) => [label, String(v.steps), fmtRate(v.hitRate), fmtTokens(v.uncachedInput), fmtTokens(v.cacheRead), fmtTokens(v.output)].join(' | ');
    return [t('chip.preview.cacheNote'), '', t('chip.preview.cacheColumns'),
        ...usage.turns.map((turn) => row(String(turn.turn), turn)), row(t('chip.preview.cacheTotal'), usage.total)].join('\n');
}
function PromptPreviewDialog(props) {
    const { data } = props;
    const t = useT();
    const tabsId = useId();
    const [tab, setTab] = useState('actual');
    const toast = useToast();
    const wi = data.worldInfoBudget;
    const assemble = data.assembleBudget;
    const lastTurn = data.cacheUsage.turns.at(-1);
    const body = useMemo(() => tab === 'cache'
        ? cacheUsageText(data.cacheUsage, t)
        : tab === 'actual'
            ? data.actualRequest ? data.actualRequest.text + (data.actualRequest.truncated ? '\n' + t('chip.preview.actualTruncated') : '') : t('chip.preview.noActual')
            : tab === 'standing'
                ? data.standing || t('chip.preview.empty')
                : tab === 'turn'
                    ? data.turnContext || t('chip.preview.empty')
                    : tab === 'log'
                        ? data.logLines.join('\n') || t('chip.preview.noLog')
                        : `=== system ===\n${data.system}\n\n=== messages ===\n${data.messages.map((m) => JSON.stringify(m)).join('\n\n')}`, [tab, data, t]);
    const copyBody = async () => {
        try {
            await navigator.clipboard.writeText(body);
            toast.show(t('chip.preview.copied'));
        }
        catch {
            toast.show(t('chip.preview.copyFailed'));
        }
    };
    return (_jsxs(Dialog, { open: true, title: t('chip.preview.title'), onClose: props.onClose, width: "lg", layer: "sub", children: [_jsx(Muted, { children: t('chip.preview.notice') }), _jsxs(Muted, { children: [t('chip.preview.budget', { used: wi.used, limit: wi.limit }), wi.overflowed ? ` · ${t('chip.preview.overflowed')}` : '', ' · ', t('chip.preview.assemble', { after: assemble.tokensAfter, before: assemble.tokensBefore }), assemble.trimmedSections.length > 0
                        ? ` · ${t('chip.preview.trimmed', { sections: assemble.trimmedSections.join(t('chip.preview.listSep')) })}`
                        : ''] }), lastTurn && (_jsx(Muted, { children: t('chip.preview.cacheSummary', { rate: fmtRate(lastTurn.hitRate), uncached: fmtTokens(lastTurn.uncachedInput), steps: lastTurn.steps }) })), _jsxs("div", { className: "dsh-tavern-filters", style: { margin: '10px 0 12px' }, children: [_jsx(Tabs, { id: tabsId, panelId: `${tabsId}-panel`, label: t('chip.preview.title'), size: "sm", value: tab, onChange: (id) => setTab(id), items: [
                            { id: 'actual', label: t('chip.preview.actual') },
                            { id: 'cache', label: t('chip.preview.tab.cache') },
                            { id: 'standing', label: 'standing' },
                            { id: 'turn', label: t('chip.preview.tab.turn') },
                            { id: 'full', label: t('chip.preview.tab.full') },
                            { id: 'log', label: t('binding.triggerLog') },
                        ] }), _jsx("span", { style: { flex: 1 } }), _jsx(IconBtn, { label: t('chip.preview.copyView'), onClick: () => void copyBody(), children: _jsx(IconCopyOutlineMedium, {}) })] }), _jsx("pre", { id: `${tabsId}-panel`, role: "tabpanel", "aria-labelledby": `${tabsId}-${tab}`, tabIndex: 0, className: "dsh-tavern-modalPre", children: body }), toast.node] }));
}
/** 后台脚本持有绑定派生的名称、脚本库与世界书令牌；任一来源变化都必须重建沙箱。 */
function helperRuntimeKey(sessionId, binding, userName) {
    return JSON.stringify([
        sessionId,
        binding.storyId,
        binding.cardId,
        binding.presetId,
        binding.personaId,
        userName ?? '',
        binding.interactiveCards,
        binding.helperMvu === true,
        binding.lorebookIds,
        binding.characterLorebookId,
        binding.useEmbeddedLorebook !== false,
        binding.characterLorebookIds ?? [],
        binding.worldInfo ?? null,
        binding.greetingIndex,
    ]);
}
/** 判断会话绑定草稿是否有尚未保存的用户修改；忽略空对象/布尔缺省的等价表示。 */
export function isBindingDirty(draft, saved) {
    if (!draft)
        return false;
    if (!saved)
        return true;
    if (draft.cardId !== saved.cardId)
        return true;
    if ((draft.presetId ?? null) !== (saved.presetId ?? null))
        return true;
    if ((draft.personaId ?? null) !== (saved.personaId ?? null))
        return true;
    if ((draft.characterLorebookId ?? null) !== (saved.characterLorebookId ?? null))
        return true;
    if ((draft.useEmbeddedLorebook !== false) !== (saved.useEmbeddedLorebook !== false))
        return true;
    if (JSON.stringify(draft.characterLorebookIds ?? []) !== JSON.stringify(saved.characterLorebookIds ?? []))
        return true;
    if (JSON.stringify(draft.lorebookIds) !== JSON.stringify(saved.lorebookIds))
        return true;
    if (JSON.stringify(draft.worldInfo ?? {}) !== JSON.stringify(saved.worldInfo ?? {}))
        return true;
    if ((draft.authorNote ?? '') !== (saved.authorNote ?? ''))
        return true;
    if ((draft.injectJournal === true) !== (saved.injectJournal === true))
        return true;
    if ((draft.helperMvu ?? undefined) !== (saved.helperMvu ?? undefined))
        return true;
    return false;
}
/** 宿主切换会话或重连 remote 可能复用 slot；表单、子弹窗与在途请求的状态都必须随宿主和会话重新挂载。 */
export function TavernHeaderChip(props) {
    return _jsx(HeaderChipSession, { ...props }, `${remoteIdentity(props.remote)}:${props.sessionId}`);
}
function HeaderChipSession(props) {
    const { remote, sessionId, sessions } = props;
    const t = useT();
    const alive = useRef(true);
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    const tavern = isTavernSession(props.useSessions, sessionId);
    // 会话头部只随被显示的会话挂载：宿主 0.1.7 不再公开 current，由这里登记当前视图。
    useSessionView(sessionId, tavern);
    const bindingLoader = useLoader(() => cachedSessionBinding(remote, sessionId), [remote, sessionId], tavern);
    useEffect(() => subscribeKeyedWindowEvent(BINDING_CHANGED_EVENT, sessionId, true, bindingLoader.reload), [sessionId, bindingLoader.reload]);
    const lastBinding = useRef(null);
    if (bindingLoader.state.status === 'ready') {
        lastBinding.current = {
            sessionId,
            binding: bindingLoader.state.value.binding,
            canSwipeGreeting: bindingLoader.state.value.canSwipeGreeting !== false,
            userName: bindingLoader.state.value.userName,
        };
    }
    const binding = bindingLoader.state.status === 'ready'
        ? bindingLoader.state.value.binding
        : (bindingLoader.state.status === 'loading' || bindingLoader.state.status === 'error') && lastBinding.current?.sessionId === sessionId
            ? lastBinding.current.binding
            : null;
    const userName = bindingLoader.state.status === 'ready'
        ? bindingLoader.state.value.userName
        : (bindingLoader.state.status === 'loading' || bindingLoader.state.status === 'error') && lastBinding.current?.sessionId === sessionId
            ? lastBinding.current.userName
            : undefined;
    const canSwipeGreeting = bindingLoader.state.status === 'ready'
        ? bindingLoader.state.value.canSwipeGreeting !== false
        : (bindingLoader.state.status === 'loading' || bindingLoader.state.status === 'error') && lastBinding.current?.sessionId === sessionId
            ? lastBinding.current.canSwipeGreeting
            : false;
    const hasLoadedBinding = bindingLoader.state.status === 'ready' || lastBinding.current?.sessionId === sessionId;
    const bindingLoadError = bindingLoader.state.status === 'error' && !binding ? bindingLoader.state.message : null;
    const bindingPending = !bindingLoadError && !hasLoadedBinding;
    const detail = useLoader(async () => {
        const [d, a] = await Promise.all([cachedCharacterDetail(remote, binding.cardId), cachedAvatar(remote, binding.cardId)]);
        if (!d.ok)
            return d;
        return {
            ok: true,
            value: {
                name: d.value.name,
                avatar: a.ok ? a.value.dataUrl : null,
                hasCharacterBook: d.value.hasCharacterBook,
                characterBookName: d.value.characterBookName,
                characterBookEntryCount: d.value.characterBookEntryCount,
            },
        };
    }, [remote, binding?.cardId], tavern && binding !== null);
    useEffect(() => {
        if (!tavern || !binding)
            return;
        return subscribeKeyedWindowEvent(CHARACTER_CHANGED_EVENT, binding.cardId, false, detail.reload);
    }, [tavern, binding?.cardId, detail.reload]);
    const [open, setOpen] = useState(false);
    const usageLoader = useLoader(() => remote.getContextUsage({ sessionId }), [remote, sessionId, open], tavern && open);
    const usage = usageLoader.state.status === 'ready' ? usageLoader.state.value.usage : null;
    const staleTurn = usageLoader.state.status === 'ready' ? usageLoader.state.value.staleTurnContext : null;
    const staleTurnLine = staleTurn && staleTurn.snapshots > 0
        ? _jsx(Muted, { children: t(staleTurn.projected ? 'chip.usage.staleTurnProjected' : 'chip.usage.staleTurn', { count: staleTurn.snapshots, tokens: fmtTokens(staleTurn.tokens) }) })
        : null;
    const [lists, setLists] = useState(null);
    const [listsLoading, setListsLoading] = useState(false);
    const [listsReloadSeq, setListsReloadSeq] = useState(0);
    const listedName = binding && lists
        ? (lists.characters.find((c) => c.cardId === binding.cardId)
            ?? lists.archivedCharacters.find((c) => c.cardId === binding.cardId))?.name
        : undefined;
    const [draft, setDraft] = useState(null);
    const [error, setError] = useState(null);
    const toast = useToast();
    const [view, setView] = useState(null);
    const [previewData, setPreviewData] = useState(null);
    const [chatLore, setChatLore] = useState(null);
    const [memoryOpenTab, setMemoryOpenTab] = useState(null);
    const [confirmUnbind, setConfirmUnbind] = useState(false);
    /** 保存、解除、开场白与放弃 MVU 共用写入锁；React 提交 busy 前的重复点击同样不能发送并发请求。 */
    const pending = useRef(false);
    const abandoningMvuRef = useRef(false);
    const [busy, setBusy] = useState(false);
    const [abandoningMvu, setAbandoningMvu] = useState(false);
    const locked = busy || abandoningMvu;
    const bindingDirty = isBindingDirty(draft, binding);
    const closeGuard = useDraftGuard(open && bindingDirty, locked);
    const requestCloseDialog = () => { if (!pending.current && !abandoningMvuRef.current)
        closeGuard.request(() => setOpen(false)); };
    const run = (fn) => {
        if (pending.current || abandoningMvuRef.current)
            return;
        pending.current = true;
        void runAsync(setBusy, setError, fn).finally(() => { pending.current = false; });
    };
    /** 无绑定时选择角色会异步读取 defaults；序号保证只有最后一次选择能落到草稿。 */
    const characterRequest = useRef(0);
    useEffect(() => () => { characterRequest.current += 1; }, []);
    // 打开面板时拉取四个候选列表。绑定晚到时再填草稿，但不要在用户编辑中途用 reload 覆盖。
    useEffect(() => {
        if (!open)
            return;
        let alive = true;
        setListsLoading(true);
        setError(null);
        void (async () => {
            try {
                const [chars, archivedChars, presets, personas, lorebooks] = await Promise.all([
                    remote.listCharacters({}),
                    typeof remote.listArchivedCharacters === 'function'
                        ? remote.listArchivedCharacters({}).catch(() => null)
                        : Promise.resolve(null),
                    remote.listPresets({}),
                    remote.listPersonas({}),
                    remote.listLorebooks({}),
                ]);
                if (!alive)
                    return;
                if (!chars.ok)
                    return setError(chars.error.message);
                if (!presets.ok)
                    return setError(presets.error.message);
                if (!personas.ok)
                    return setError(personas.error.message);
                if (!lorebooks.ok)
                    return setError(lorebooks.error.message);
                setLists({
                    characters: chars.value.items,
                    archivedCharacters: archivedChars && archivedChars.ok ? archivedChars.value.items : [],
                    presets: presets.value.items,
                    personas: personas.value.items,
                    lorebooks: lorebooks.value.items,
                });
            }
            catch (cause) {
                // RPC 传输/校验失败是 reject 而非错误信封；不兜会停在骨架屏
                if (alive)
                    setError(describeError(cause));
            }
            finally {
                if (alive)
                    setListsLoading(false);
            }
        })();
        return () => {
            alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, listsReloadSeq]);
    useEffect(() => {
        if (!open) {
            characterRequest.current += 1;
            setDraft(null);
            return;
        }
        if (draft !== null)
            return;
        if (binding) {
            characterRequest.current += 1;
            setDraft({ ...binding, lorebookIds: [...binding.lorebookIds] });
        }
    }, [open, binding, draft, sessionId]);
    if (!tavern)
        return null;
    const name = detail.state.status === 'ready' ? detail.state.value.name : null;
    const avatar = detail.state.status === 'ready' ? detail.state.value.avatar : null;
    const selectedChar = lists && draft
        ? (lists.characters.find((c) => c.cardId === draft.cardId)
            ?? lists.archivedCharacters.find((c) => c.cardId === draft.cardId))
        : undefined;
    const selectedBookSource = selectedChar ?? (draft && binding && draft.cardId === binding.cardId && detail.state.status === 'ready'
        ? detail.state.value
        : undefined);
    const embeddedBookLabel = selectedBookSource?.hasCharacterBook
        ? typeof selectedBookSource.characterBookEntryCount === 'number'
            ? t('chip.embeddedBook.withCount', {
                name: selectedBookSource.characterBookName || selectedBookSource.name,
                count: selectedBookSource.characterBookEntryCount,
            })
            : t('chip.embeddedBook.noCount', { name: selectedBookSource.characterBookName || selectedBookSource.name })
        : t('chip.embeddedBook.none');
    // 已绑定会话可能指向已收纳角色：在下拉中保留其显示名并允许草稿切回，绝不回落展示内部 cardId。
    const extraCharacterOptions = [];
    if (lists) {
        const activeIds = new Set(lists.characters.map((c) => c.cardId));
        const addExtra = (cardId, fallbackCardName) => {
            if (!cardId || activeIds.has(cardId) || extraCharacterOptions.some((item) => item.value === cardId))
                return;
            const archived = lists.archivedCharacters.find((c) => c.cardId === cardId);
            if (archived) {
                extraCharacterOptions.push({
                    value: archived.cardId,
                    label: t('characters.archivedName', { name: archived.name }),
                    name: archived.name,
                });
                return;
            }
            const resolvedName = (binding?.cardId === cardId ? name : null) || fallbackCardName || t('chip.characterFallback');
            extraCharacterOptions.push({ value: cardId, label: resolvedName, name: resolvedName });
        };
        if (binding)
            addExtra(binding.cardId, binding.cardName);
        if (draft)
            addExtra(draft.cardId, draft.cardName);
    }
    const saveBinding = async () => {
        if (!draft)
            return;
        const r = await remote.setSessionBinding({ binding: draft });
        const err = errOf(r);
        if (err) {
            if (alive.current)
                setError(err);
        }
        else {
            // 先失效进程内缓存再 reload/广播，否则重拉吃到旧绑定（见 cache.ts TTL 口径）。
            invalidateSessionBinding(sessionId);
            window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId }));
            if (!alive.current)
                return;
            closeGuard.clearDraft();
            toast.show(t('chip.saved'));
            // 服务端在首次绑定/换卡时可能自动开启原生 MVU、创建 story 或规范化卡名；
            // 这些不属于用户刚编辑的草稿字段。若不回填，第二次保存会把服务端值写回旧草稿的 undefined。
            // 经 cachedSessionBinding 与紧随其后的 bindingLoader.reload() 复用同一次 RPC。
            const fresh = typeof remote.getSessionBinding === 'function'
                ? await cachedSessionBinding(remote, sessionId).catch(() => null) : null;
            if (!alive.current)
                return;
            if (fresh && fresh.ok && fresh.value.binding && fresh.value.binding.cardId === draft.cardId) {
                const authoritative = fresh.value.binding;
                setDraft(previous => previous && previous.cardId === authoritative.cardId ? {
                    ...previous,
                    helperMvu: authoritative.helperMvu,
                    storyId: authoritative.storyId,
                    cardName: authoritative.cardName ?? previous.cardName,
                } : previous);
            }
            bindingLoader.reload();
        }
    };
    const insertGreeting = async () => {
        const r = await remote.ensureGreeting({ sessionId });
        if (!r.ok) {
            if (alive.current)
                setError(r.error.message);
        }
        else {
            if (r.value.created || r.value.conversationStarted) {
                invalidateSessionBinding(sessionId);
                window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId }));
                void Promise.resolve(sessions.refresh?.()).catch(() => { });
            }
            if (!alive.current)
                return;
            toast.show(r.value.created ? t('chip.greeting.inserted') : t('chip.greeting.skipped'));
            if (r.value.created || r.value.conversationStarted)
                bindingLoader.reload();
        }
    };
    const swipeBy = async (delta) => {
        if (!binding)
            return;
        const variants = await cachedCharacterDetail(remote, binding.cardId);
        if (!alive.current)
            return;
        if (!variants.ok) {
            setError(variants.error.message);
            return;
        }
        const total = cardGreetingVariants(variants.value.firstMes, variants.value.alternateGreetings).length;
        if (total < 2) {
            toast.show(t('chip.swipe.none'));
            return;
        }
        // 越界的旧下标实际展示的是第 1 条；从它翻页，不能「下一条」又落回当前这条。
        const next = ((activeGreetingIndex(binding.greetingIndex, total) + delta) % total + total) % total;
        const r = await remote.swipeGreeting({ sessionId, index: next });
        if (!alive.current)
            return;
        if (!r.ok)
            setError(r.error.message);
        else {
            // 二次打开可能因会话尚未登记而抛错；分支已建好，toast 提示即可
            await openChildSession({ ...sessions, open: (id) => { if (alive.current)
                    sessions.open(id); } }, r.value.childSessionId, r.value.title, sessionId).catch(() => {
                if (alive.current)
                    toast.show(t('chip.swipe.childCreated'));
            });
        }
    };
    const unbind = async () => {
        try {
            const r = await remote.clearSessionBinding({ sessionId });
            const err = errOf(r);
            if (err) {
                if (!alive.current)
                    return;
                // 收起确认层后，错误会显示在仍打开的主 Dialog 中。
                setConfirmUnbind(false);
                setError(err);
            }
            else {
                invalidateSessionBinding(sessionId);
                window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId }));
                if (!alive.current)
                    return;
                closeGuard.clearDraft();
                setConfirmUnbind(false);
                setOpen(false);
                bindingLoader.reload();
            }
        }
        catch (error) {
            if (!alive.current)
                return;
            // typert 传输失败/入参校验不过时是 reject 而非错误信封：不收起确认框会永久卡死。
            setConfirmUnbind(false);
            setError(describeError(error));
        }
    };
    const showTriggerLog = async () => {
        const r = await remote.getTriggerLog({ sessionId });
        if (!alive.current)
            return;
        if (!r.ok)
            return setError(r.error.message);
        const log = r.value.log;
        setView({
            title: t('binding.triggerLog'),
            text: log ? `${t('chip.log.time', { at: log.at })}\n\n${log.lines.join('\n')}` : t('chip.log.empty'),
        });
    };
    const [previewLoading, setPreviewLoading] = useState(false);
    const preview = async () => {
        setPreviewLoading(true);
        try {
            const r = await remote.previewPrompt({ sessionId });
            if (!alive.current)
                return;
            if (!r.ok)
                return setError(r.error.message);
            setPreviewData(r.value);
        }
        finally {
            if (alive.current)
                setPreviewLoading(false);
        }
    };
    const openChatLore = async () => {
        const cardId = draft?.cardId;
        if (!cardId || cardId !== binding?.cardId || !binding.storyId)
            return;
        const r = await remote.getChatLorebook({ cardId, storyId: binding?.cardId === cardId ? binding.storyId : undefined });
        if (!alive.current)
            return;
        if (!r.ok) {
            setError(r.error.message);
            return;
        }
        try {
            setChatLore({
                cardId,
                storyId: binding?.cardId === cardId ? binding.storyId : undefined,
                entries: parseLorebook(r.value.json, { source: 'chat', sourceRef: 'chat-lorebook' }),
                revision: r.value.revision,
            });
        }
        catch (err) {
            setError(describeError(err));
        }
    };
    return (_jsxs("span", { className: "dsh-tavern-ui", style: { display: 'inline-flex' }, children: [binding?.storyId && _jsx(HelperScripts, { remote: remote, sessionId: sessionId, cardId: binding.cardId, sessions: sessions, onCancel: props.onCancel }, helperRuntimeKey(sessionId, binding, userName)), _jsx(TavernSeatChip, { label: binding ? (name ?? binding.cardName ?? listedName ?? t('chip.characterFallback')) : bindingLoadError ? t('chip.bindingLoadFailed') : t('hero.pickCharacter'), title: bindingLoadError ? `${t('chip.bindingLoadFailed')}: ${bindingLoadError}` : t('hero.pickCharacter'), avatarUrl: avatar, open: open, loading: bindingLoader.state.status === 'loading', hasPopup: "dialog", onClick: () => { if (open)
                    requestCloseDialog();
                else
                    setOpen(true); } }), _jsxs(Dialog, { open: open, title: t('chip.dialog.title'), onClose: requestCloseDialog, width: "xl", footer: draft && !bindingLoadError && !bindingPending ? (_jsxs("div", { className: "dsh-tavern-footActions", children: [binding ? (_jsx(Btn, { danger: true, size: "md", disabled: locked, onClick: () => {
                                if (!pending.current && !abandoningMvuRef.current)
                                    setConfirmUnbind(true);
                            }, children: t('chip.unbind.action') })) : null, _jsx("span", { className: "dsh-tavern-footSpacer" }), _jsxs("span", { className: "dsh-tavern-footGroup", children: [bindingDirty ? _jsx(Badge, { accent: true, children: t('draft.unsaved') }) : null, _jsx(Btn, { size: "md", disabled: locked || !binding?.storyId || draft?.cardId !== binding.cardId, onClick: () => run(openChatLore), children: t('chip.chatLore.edit') }), _jsx(Btn, { size: "md", disabled: locked || !binding?.storyId, onClick: () => { if (!pending.current && !abandoningMvuRef.current)
                                        setMemoryOpenTab('memory'); }, children: t('section.memory') }), _jsx(Btn, { primary: true, size: "md", disabled: locked, onClick: () => run(saveBinding), children: t('binding.save') })] })] })) : undefined, children: [_jsx("div", { className: "dsh-tavern-binding dsh-tavern-bindingWide", children: bindingLoadError ? (_jsxs("div", { className: "dsh-tavern-panelCard", children: [_jsx(Err, { message: bindingLoadError }), _jsx("div", { children: _jsx(Btn, { disabled: locked, onClick: () => { invalidateSessionBinding(sessionId); bindingLoader.reload(); }, children: t('action.retry') }) })] })) : bindingPending ? (_jsxs("div", { className: "dsh-tavern-panelCard", children: [_jsx(Skeleton, { height: 14, width: "24%" }), _jsx(Skeleton, { height: 38, radius: 18 }), _jsx(Skeleton, { height: 38, radius: 18 }), _jsx(Skeleton, { height: 38, radius: 18 })] })) : (_jsxs(_Fragment, { children: [_jsx(Err, { message: error }), !lists && listsLoading && (_jsxs("div", { className: "dsh-tavern-panelCard", children: [_jsx(Skeleton, { height: 14, width: "24%" }), _jsx(Skeleton, { height: 38, radius: 18 }), _jsx(Skeleton, { height: 38, radius: 18 }), _jsx(Skeleton, { height: 38, radius: 18 })] })), !lists && !listsLoading && error && (_jsx("div", { children: _jsx(Btn, { disabled: locked, onClick: () => setListsReloadSeq((n) => n + 1), children: t('action.retry') }) })), lists && (_jsxs("fieldset", { disabled: locked, className: "dsh-tavern-editorFields", style: { display: 'contents' }, children: [_jsx("div", { className: "dsh-tavern-bindingColumn", children: draft ? (_jsxs(_Fragment, { children: [_jsxs("div", { className: "dsh-tavern-panelCard", children: [_jsx("div", { className: "dsh-tavern-groupHead", children: t('chip.group.binding') }), _jsx(Field, { label: t('chip.field.character'), children: _jsx(Select, { width: "100%", disabled: locked, value: draft.cardId, onChange: (cardId) => {
                                                                        if (!cardId)
                                                                            return;
                                                                        const picked = lists.characters.find((c) => c.cardId === cardId)
                                                                            ?? lists.archivedCharacters.find((c) => c.cardId === cardId);
                                                                        const pickedName = picked?.name ?? extraCharacterOptions.find((item) => item.value === cardId)?.name;
                                                                        const cardLore = picked ? { hasCharacterBook: picked.hasCharacterBook, boundLorebookIds: picked.boundLorebookIds } : undefined;
                                                                        setDraft(draftWithCard(draft, binding, cardId, pickedName, cardLore, undefined, new Set(lists.lorebooks)));
                                                                    }, options: [
                                                                        { value: '', label: t('chip.field.selectCharacter') },
                                                                        ...extraCharacterOptions.map((item) => ({ value: item.value, label: item.label })),
                                                                        ...lists.characters.map((c) => ({ value: c.cardId, label: c.name })),
                                                                    ] }) }), _jsx(Field, { label: t('chip.field.preset'), children: _jsx(Select, { width: "100%", disabled: locked, value: draft.presetId ?? '', onChange: (v) => setDraft({ ...draft, presetId: v || null }), options: [{ value: '', label: t('chip.field.builtinPreset') }, ...lists.presets.map((p) => ({ value: p.id, label: p.regexCount > 0 ? t('settings.defaults.presetRegexCount', { name: p.name, count: p.regexCount }) : p.name }))] }) }), _jsx(Field, { label: t('chip.field.persona'), children: _jsx(Select, { width: "100%", disabled: locked, value: draft.personaId ?? '', onChange: (v) => setDraft({ ...draft, personaId: v || null }), options: [{ value: '', label: t('chip.field.none') }, ...lists.personas.map((p) => ({ value: p.id, label: p.name }))] }) })] }), _jsxs("div", { className: "dsh-tavern-panelCard", children: [_jsx("div", { className: "dsh-tavern-groupHead", children: t('section.lorebooks') }), draft.worldInfo && Object.keys(draft.worldInfo).length > 0 && _jsxs(Field, { label: t('chip.worldInfoOverride'), children: [_jsx(Muted, { children: t('chip.worldInfoOverrideDesc', { count: Object.keys(draft.worldInfo).length }) }), _jsx(Btn, { disabled: locked, onClick: () => setDraft({ ...draft, worldInfo: {} }), children: t('chip.worldInfoReset') })] }), _jsx(Field, { label: t('chip.field.mainLore'), children: _jsx(Select, { width: "100%", disabled: locked, value: draft.characterLorebookId ?? (draft.useEmbeddedLorebook === false ? '@dsh/no-main-worldbook' : ''), onChange: (v) => {
                                                                        const nextMain = v === '' || v === '@dsh/no-main-worldbook' ? null : v;
                                                                        setDraft({
                                                                            ...draft,
                                                                            characterLorebookId: nextMain,
                                                                            useEmbeddedLorebook: v !== '@dsh/no-main-worldbook',
                                                                            ...(nextMain && draft.characterLorebookIds?.includes(nextMain)
                                                                                ? { characterLorebookIds: draft.characterLorebookIds.filter((id) => id !== nextMain) }
                                                                                : {}),
                                                                        });
                                                                    }, options: [
                                                                        { value: '', label: embeddedBookLabel },
                                                                        { value: '@dsh/no-main-worldbook', label: t('chip.field.none') },
                                                                        ...lists.lorebooks.map((n) => ({ value: n, label: n })),
                                                                    ] }) }), _jsx(Field, { label: t('chip.field.additionalLore'), children: lists.lorebooks.length === 0 ? _jsx(Muted, { children: t('chip.field.noLorebooks') }) : (_jsx(CheckChips, { ariaLabel: t('chip.field.additionalLore'), disabled: locked, options: lists.lorebooks.filter(n => n !== draft.characterLorebookId).map(n => ({ value: n, label: n })), selected: draft.characterLorebookIds ?? [], onChange: characterLorebookIds => setDraft({ ...draft, characterLorebookIds }) })) }), _jsx(Field, { label: t('chip.field.globalLore'), children: lists.lorebooks.length === 0 ? (_jsx(Muted, { children: t('chip.field.noLorebooks') })) : (_jsx(CheckChips, { ariaLabel: t('chip.field.globalLoreAria'), disabled: locked, options: lists.lorebooks.map((n) => ({ value: n, label: n })), selected: draft.lorebookIds, onChange: (lorebookIds) => setDraft({ ...draft, lorebookIds }) })) })] })] })) : (_jsxs("div", { className: "dsh-tavern-panelCard", children: [_jsx("div", { className: "dsh-tavern-groupHead", children: t('chip.group.binding') }), _jsx(Field, { label: t('chip.field.character'), children: _jsx(Select, { width: "100%", disabled: locked, value: "", onChange: (cardId) => {
                                                                if (!cardId)
                                                                    return;
                                                                const request = ++characterRequest.current;
                                                                const picked = lists.characters.find((c) => c.cardId === cardId);
                                                                const cardLore = picked ? { hasCharacterBook: picked.hasCharacterBook, boundLorebookIds: picked.boundLorebookIds } : undefined;
                                                                void bindingFromDefaults(remote, sessionId, cardId, cardLore, new Set(lists.lorebooks)).then((next) => {
                                                                    if (!alive.current || characterRequest.current !== request)
                                                                        return;
                                                                    setDraft({ ...next, cardName: picked?.name });
                                                                }).catch((cause) => {
                                                                    if (alive.current && characterRequest.current === request) {
                                                                        setError(describeError(cause));
                                                                    }
                                                                });
                                                            }, options: [
                                                                { value: '', label: t('chip.field.selectCharacter') },
                                                                ...lists.characters.map((c) => ({ value: c.cardId, label: c.name })),
                                                            ] }) })] })) }), _jsxs("div", { className: "dsh-tavern-bindingColumn", children: [draft && (_jsxs("div", { className: "dsh-tavern-panelCard", children: [_jsx("div", { className: "dsh-tavern-groupHead", children: t('chip.group.turnInject') }), _jsx(Field, { label: t('chip.field.authorNote'), children: _jsx("textarea", { className: "dsh-tavern-input dsh-tavern-textarea", style: { minHeight: 96 }, disabled: locked, value: draft.authorNote ?? '', onChange: (e) => setDraft({ ...draft, authorNote: e.target.value }) }) }), _jsxs("div", { className: "dsh-tavern-inlineChecks", children: [_jsxs("label", { children: [_jsx(Toggle, { disabled: locked, checked: draft.injectJournal === true, onChange: (injectJournal) => setDraft({ ...draft, injectJournal }), title: t('chip.field.injectJournal') }), t('chip.field.injectJournal')] }), binding?.storyId && draft.cardId === binding.cardId ? (_jsx(Btn, { size: "sm", disabled: locked, onClick: () => setMemoryOpenTab('journal'), children: t('chip.journal.edit') })) : null, _jsxs("label", { children: [_jsx(Toggle, { disabled: locked, checked: draft.helperMvu === true, onChange: (next) => {
                                                                                const helperMvu = !next && (!binding || draft.cardId !== binding.cardId || binding.helperMvu === undefined) ? undefined : next;
                                                                                setDraft({ ...draft, helperMvu });
                                                                            }, title: t('chip.field.helperMvu') }), t('chip.field.helperMvu')] })] }), _jsx(Muted, { children: t('chip.field.helperMvuNote') })] })), _jsxs("div", { className: "dsh-tavern-panelCard", children: [_jsx("div", { className: "dsh-tavern-groupHead", children: t('chip.group.greetingDebug') }), _jsxs("div", { className: "dsh-tavern-bindingActions", children: [_jsx(Btn, { disabled: locked || !binding, onClick: () => run(insertGreeting), children: t('binding.greeting') }), _jsx(Btn, { disabled: locked || !binding || !canSwipeGreeting, onClick: () => run(() => swipeBy(-1)), children: t('chip.greeting.prev') }), _jsx(Btn, { disabled: locked || !binding || !canSwipeGreeting, onClick: () => run(() => swipeBy(1)), children: t('chip.greeting.next') }), _jsx(Btn, { disabled: locked, onClick: () => run(showTriggerLog), children: t('binding.triggerLog') }), _jsx(Btn, { disabled: locked, "aria-busy": previewLoading || undefined, onClick: () => run(preview), children: previewLoading ? (_jsxs("span", { className: "dsh-tavern-btnLoading", children: [_jsx("span", { className: "dsh-tavern-spinner", "aria-hidden": "true" }), _jsx("span", { children: t('chip.preview.loading') })] })) : t('binding.preview') })] })] })] }), usage && (_jsxs("div", { className: "dsh-tavern-usageBar", children: [typeof usage.percent === 'number' && (_jsx("div", { className: "dsh-tavern-meter", role: "progressbar", "aria-label": t('chip.usage.aria'), "aria-valuenow": Math.round(usage.percent), "aria-valuemin": 0, "aria-valuemax": 100, children: _jsx("span", { className: "dsh-tavern-meterFill", "data-warn": usage.percent >= 90 ? 'true' : 'false', style: { width: `${Math.min(100, Math.max(0, usage.percent))}%` } }) })), _jsxs(Muted, { children: [t('chip.usage.label'), usage.contextWindow !== null && usage.pressureTokens !== null
                                                            ? t('chip.usage.full', { used: fmtTokens(usage.pressureTokens), window: fmtTokens(usage.contextWindow), percent: usage.percent ?? '?' })
                                                            : t('chip.usage.approx', { tokens: fmtTokens(usage.surfaceTokens) }), usage.messageTokens !== null
                                                            ? ` · ${t('chip.usage.breakdown', { system: fmtTokens(usage.systemTokens), tools: fmtTokens(usage.toolsTokens), messages: fmtTokens(usage.messageTokens) })}`
                                                            : ''] }), staleTurnLine] })), !usage && staleTurnLine && _jsx("div", { className: "dsh-tavern-usageBar", children: staleTurnLine })] }))] })) }), binding?.storyId && _jsx(HelperMvuAbandonAction, { remote: remote, sessionId: sessionId, storyId: binding.storyId, disabled: busy, onBusyChange: (on) => { abandoningMvuRef.current = on; setAbandoningMvu(on); }, onChanged: () => {
                            invalidateSessionBinding(sessionId);
                            window.dispatchEvent(new CustomEvent(BINDING_CHANGED_EVENT, { detail: sessionId }));
                            if (!alive.current)
                                return;
                            bindingLoader.reload();
                            // 关闭绑定后正文写入可能失败；重新读取真实开关，保留用户其它尚未保存的绑定编辑。
                            void cachedSessionBinding(remote, sessionId).then(result => {
                                if (alive.current && result.ok && result.value.binding) {
                                    const current = result.value.binding;
                                    setDraft(previous => previous?.cardId === current.cardId && previous.storyId === current.storyId ? { ...previous, helperMvu: current.helperMvu } : previous);
                                }
                            }).catch(() => { });
                        } }, sessionId + ':' + binding.storyId)] }), toast.node, view && _jsx(PreDialog, { title: view.title, text: view.text, onClose: () => setView(null) }), previewData && _jsx(PromptPreviewDialog, { data: previewData, onClose: () => setPreviewData(null) }), chatLore && _jsx(DraftScope, { children: (request) => _jsx(Dialog, { open: true, width: "xl", layer: "sub", title: t('chip.chatLore.title'), onClose: () => request(() => setChatLore(null)), children: _jsx(LorebookEditor, { remote: remote, target: { kind: 'chat', cardId: chatLore.cardId, storyId: chatLore.storyId, name: t('chip.chatLore.title') }, entries: chatLore.entries, revision: chatLore.revision, hideCloseButton: true, onClose: () => setChatLore(null), onSaved: () => {
                            toast.show(t('chip.chatLore.saved'));
                            setChatLore(null);
                        }, save: (json, expectedRevision) => remote.saveChatLorebook({ cardId: chatLore.cardId, storyId: chatLore.storyId, json, expectedRevision }) }) }) }), memoryOpenTab !== null && binding?.storyId && _jsx(DraftScope, { children: (request) => _jsx(Dialog, { open: true, width: "xl", layer: "sub", title: t('section.memory'), onClose: () => request(() => setMemoryOpenTab(null)), children: _jsx(MemorySection, { remote: remote, initialContext: { cardId: binding.cardId, storyId: binding.storyId, cardName: name ?? binding.cardName ?? listedName }, initialTab: memoryOpenTab, hideTitle: true }, `${binding.storyId}:${memoryOpenTab}`) }) }), closeGuard.confirmation, _jsx(ConfirmDialog, { open: confirmUnbind, title: t('chip.unbind.title'), description: t('chip.unbind.desc'), confirmLabel: t('chip.unbind.action'), danger: true, busy: locked, onCancel: () => {
                    if (!pending.current && !abandoningMvuRef.current)
                        setConfirmUnbind(false);
                }, onConfirm: () => run(unbind) })] }));
}
