import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/**
 * 设置面板分区：二级子导航拆成八组——界面 / 默认配置 / 提示词 / 采样与思考 / 世界书引擎 / 记忆 / 脚本 / 卡片与数据。
 * 每组一个 Section（页面头 + 设置行 + 自己的 SaveBar），一次只看一组，不再一页堆到底。
 * 排版对齐通用设置：标题 + 说明 + 右侧 36px 胶囊控件；瞬时保存反馈走 useToast，上下文错误用 Err。
 * 「界面」组有语言与消息头像两项：改动即写设置并立即生效，不走 SaveBar。
 */
import { describeError } from '../../core/guards.js';
import { ScriptSettings } from './scripts.js';
import { CardDataSettings } from './cardData.js';
import { DraftScope, useDraftGuard } from '../drafts.js';
import { useDraftRestored, useDraftState } from '../draftPersistence.js';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { MAX_PRESET_STOP_CHARS, MAX_PRESET_STOP_SEQUENCES } from '../../core/presetSampling.js';
import { isGreetingHtmlMode } from '../../core/greetingSanitize.js';
import { notifyAllSessionBindingsChanged } from '../cache.js';
import { bumpDisplaySettingsRevision, setGlobalInteractiveCards, setGreetingDisplayMode, setGreetingHtmlMode, setSpeakerHeader } from '../displayPrefs.js';
import { setTavernLocale, useT } from '../i18n.js';
import { applySettingsPatch, changedSettingsPatch, formatSettingsWriteError } from '../settingsPatch.js';
import { DEFAULT_PROMPT_PREFERENCES, EMPTY_SESSION_DEFAULTS } from '../types.js';
import { Btn, CheckChips, Err, LineListInput, Muted, NumInput, SaveBar, Section, Select, SettingsRow, Skeleton, Tabs, Toggle, runAsync, useLoader, useToast } from '../util.js';
const SUBS = [
    { id: 'interface', labelKey: 'settings.sub.interface' },
    { id: 'defaults', labelKey: 'settings.sub.defaults' },
    { id: 'prompts', labelKey: 'settings.sub.prompts' },
    { id: 'sampling', labelKey: 'settings.sub.sampling' },
    { id: 'worldinfo', labelKey: 'settings.sub.worldinfo' },
    { id: 'memory', labelKey: 'settings.sub.memory' },
    { id: 'scripts', labelKey: 'settings.sub.scripts' },
    { id: 'cards', labelKey: 'settings.sub.cards' },
];
/** 切走再切回「设置」页签后停在用户上次看的子组。 */
let lastSub;
/** 与预设采样同一上限（DeepSeek 最多 16 个）；超限的全局值会让每次请求失败，保存前拒绝。 */
function stopSequencesError(stop) {
    if (stop.length > MAX_PRESET_STOP_SEQUENCES)
        return 'count';
    return stop.some((item) => item.length > MAX_PRESET_STOP_CHARS) ? 'length' : null;
}
/** 剥离界面即时偏好（语言、角色头像、开场白展示方式）后再比较草稿差异，避免切换即时偏好误标脏态或触发草稿暂存。 */
function comparableSettingsDraft(settings) {
    if (settings === null)
        return null;
    const { locale: _locale, speakerHeader: _speakerHeader, greetingDisplayMode: _greetingDisplayMode, ...rest } = settings;
    return JSON.stringify(rest);
}
export function SettingsSection(props) {
    const { remote } = props;
    const t = useT();
    const tabsId = useId();
    const { state, reload } = useLoader(() => remote.getSettings({}), []);
    const [sub, setSub] = useDraftState('settings:sub', lastSub ?? 'interface');
    const [visitedDefaults, setVisitedDefaults] = useState(sub === 'defaults');
    const [visitedCards, setVisitedCards] = useState(sub === 'cards');
    if (sub === 'defaults' && !visitedDefaults)
        setVisitedDefaults(true);
    if (sub === 'cards' && !visitedCards)
        setVisitedCards(true);
    const dataInfo = useLoader(() => remote.getDataInfo({}), [], visitedCards);
    const presets = useLoader(() => remote.listPresets({}), [], visitedDefaults);
    const lore = useLoader(() => remote.listLorebooks({}), [], visitedDefaults);
    const personas = useLoader(() => remote.listPersonas({}), [], visitedDefaults);
    const [baseline, setBaseline] = useDraftState('settings:baseline', null);
    const [draft, setDraft] = useDraftState('settings:draft', null);
    const restoredDraft = useDraftRestored('settings:draft');
    const restoredBaseline = useDraftRestored('settings:baseline');
    const receivedSettings = useRef(false);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    const [immediateBusy, setImmediateBusy] = useState(false);
    /** 各设置组与语言/头像即时偏好共用同步锁；即时偏好不进入 DraftScope 脏态/繁忙态，避免切换触发草稿条跳动。 */
    const pending = useRef(false);
    const locked = busy || immediateBusy;
    const run = (fn) => {
        if (pending.current)
            return Promise.resolve();
        pending.current = true;
        return runAsync(setBusy, setError, fn).finally(() => { pending.current = false; });
    };
    const runImmediate = (fn) => {
        if (pending.current)
            return Promise.resolve();
        pending.current = true;
        return runAsync(setImmediateBusy, setError, fn).finally(() => { pending.current = false; });
    };
    const toast = useToast();
    const baselineJson = useMemo(() => comparableSettingsDraft(baseline), [baseline]);
    const dirty = useMemo(() => draft !== null && baselineJson !== null && comparableSettingsDraft(draft) !== baselineJson, [draft, baselineJson]);
    const draftGuard = useDraftGuard(dirty, busy);
    /** 老配置可能缺 defaults/prompts/greetingDisplayMode 键，落成草稿时补齐，避免新设置被误显示为关闭。 */
    const toDraft = (settings) => ({
        ...structuredClone(settings),
        greetingDisplayMode: settings.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline',
        defaults: { ...EMPTY_SESSION_DEFAULTS, ...settings.defaults },
        prompts: { ...DEFAULT_PROMPT_PREFERENCES, ...settings.prompts },
        worldInfo: { ...settings.worldInfo, useGroupScoring: settings.worldInfo.useGroupScoring ?? false },
    });
    useEffect(() => {
        if (state.status !== 'ready')
            return;
        const firstReady = !receivedSettings.current;
        receivedSettings.current = true;
        // 首次远端读取只补没有恢复的字段；null 表示尚未初始化，不应让加载中的快照锁死页面。
        // 头像偏好、开场白展示方式与界面语言是即时保存项，不属于未保存草稿；重入设置页或启动读取失败后恢复时以远端为准。
        const fresh = toDraft(state.value.settings);
        const speakerHeader = fresh.speakerHeader === true;
        const locale = fresh.locale;
        const greetingDisplayMode = fresh.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline';
        const greetingHtmlMode = isGreetingHtmlMode(fresh.prompts?.greetingHtmlMode)
            ? fresh.prompts.greetingHtmlMode
            : 'off';
        setSpeakerHeader(speakerHeader);
        setGlobalInteractiveCards(fresh.interactiveCards !== false);
        setGreetingDisplayMode(greetingDisplayMode);
        setGreetingHtmlMode(greetingHtmlMode);
        setTavernLocale(locale);
        // 若点击保存后在回包前关闭了设置面板，下次重开时恢复的草稿已与服务器最新设置一致：直接对齐基线并清理陈旧草稿，避免残留误报「未保存修改」。
        const restoredMatchesFresh = firstReady && restoredDraft && draft !== null
            && comparableSettingsDraft(toDraft(draft)) === comparableSettingsDraft(fresh);
        if (restoredMatchesFresh) {
            setDraft(fresh);
            setBaseline(fresh);
            draftGuard.clearDraft();
            return;
        }
        if (!firstReady || !restoredDraft || draft === null)
            setDraft(fresh);
        else
            setDraft((current) => {
                if (!current || (current.speakerHeader === speakerHeader && current.locale === locale && current.greetingDisplayMode === greetingDisplayMode))
                    return current;
                return { ...current, speakerHeader, locale, greetingDisplayMode };
            });
        if (!firstReady || !restoredBaseline || baseline === null)
            setBaseline(fresh);
        else
            setBaseline((current) => {
                if (!current || (current.speakerHeader === speakerHeader && current.locale === locale && current.greetingDisplayMode === greetingDisplayMode))
                    return current;
                return { ...current, speakerHeader, locale, greetingDisplayMode };
            });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state]);
    const save = (patch, toastText) => run(async () => {
        const previous = baseline ? toDraft(baseline) : null;
        let r;
        try {
            r = await remote.updateSettings({ patch: changedSettingsPatch(patch, previous) });
        }
        catch (cause) {
            throw new Error(formatSettingsWriteError(describeError(cause), t));
        }
        if (!r.ok) {
            setError(formatSettingsWriteError(r.error.message, t));
            return;
        }
        const saved = toDraft(r.value.settings);
        setBaseline(saved);
        setGlobalInteractiveCards(saved.interactiveCards !== false);
        setGreetingDisplayMode(saved.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline');
        setGreetingHtmlMode(isGreetingHtmlMode(saved.prompts?.greetingHtmlMode) ? saved.prompts.greetingHtmlMode : 'off');
        // 保存区接收服务器结果；其它区只保留实际编辑的草稿，未编辑字段同步最新值，避免凭空产生脏状态。
        setDraft((current) => {
            if (!current)
                return saved;
            const unsaved = changedSettingsPatch(current, previous);
            for (const key of Object.keys(patch))
                delete unsaved[key];
            return applySettingsPatch(saved, unsaved);
        });
        if ('defaults' in patch || 'interactiveCards' in patch)
            notifyAllSessionBindingsChanged();
        if ('interactiveCards' in patch
            || 'cardNetworkWhitelist' in patch
            || (patch.prompts !== undefined && previous?.prompts.greetingHtmlMode !== saved.prompts.greetingHtmlMode)) {
            bumpDisplaySettingsRevision();
        }
        toast.show(toastText);
    });
    /** 语言切换：先本地生效再持久化；保存失败回退界面语言并提示。 */
    const changeLocale = (locale) => {
        if (!draft || pending.current || locale === draft.locale)
            return;
        const prev = draft.locale;
        setDraft((current) => current ? { ...current, locale } : current);
        setTavernLocale(locale);
        void runImmediate(async () => {
            try {
                const r = await remote.updateSettings({ patch: { locale } });
                if (!r.ok)
                    throw new Error(r.error.message);
                const savedLocale = r.value.settings.locale;
                setBaseline((current) => current ? { ...current, locale: savedLocale } : current);
                setDraft((current) => current ? { ...current, locale: savedLocale } : current);
                setTavernLocale(savedLocale);
            }
            catch (error) {
                setDraft((current) => (current ? { ...current, locale: prev } : current));
                setTavernLocale(prev);
                throw new Error(`${t('settings.interface.languageFailed')}: ${formatSettingsWriteError(describeError(error), t)}`);
            }
        });
    };
    /** 头像与卡名开关：与语言同样先本地生效再持久化，失败回退。 */
    const changeSpeakerHeader = (speakerHeader) => {
        if (!draft || pending.current || speakerHeader === (draft.speakerHeader === true))
            return;
        const prev = draft.speakerHeader === true;
        setDraft((current) => current ? { ...current, speakerHeader } : current);
        setSpeakerHeader(speakerHeader);
        void runImmediate(async () => {
            try {
                const r = await remote.updateSettings({ patch: { speakerHeader } });
                if (!r.ok)
                    throw new Error(r.error.message);
                const saved = r.value.settings.speakerHeader === true;
                setBaseline((current) => current ? { ...current, speakerHeader: saved } : current);
                setDraft((current) => current ? { ...current, speakerHeader: saved } : current);
                setSpeakerHeader(saved);
            }
            catch (error) {
                setDraft((current) => (current ? { ...current, speakerHeader: prev } : current));
                setSpeakerHeader(prev);
                throw new Error(`${t('settings.interface.speakerHeaderFailed')}: ${formatSettingsWriteError(describeError(error), t)}`);
            }
        });
    };
    /** 开场白卡面展示方式：与语言/头像同样先本地生效再持久化，失败回退。 */
    const changeGreetingDisplayMode = (mode) => {
        const currentMode = draft?.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline';
        if (!draft || pending.current || mode === currentMode)
            return;
        setDraft((current) => current ? { ...current, greetingDisplayMode: mode } : current);
        setGreetingDisplayMode(mode);
        void runImmediate(async () => {
            try {
                const r = await remote.updateSettings({ patch: { greetingDisplayMode: mode } });
                if (!r.ok)
                    throw new Error(r.error.message);
                const saved = r.value.settings.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline';
                setBaseline((current) => current ? { ...current, greetingDisplayMode: saved } : current);
                setDraft((current) => current ? { ...current, greetingDisplayMode: saved } : current);
                setGreetingDisplayMode(saved);
            }
            catch (error) {
                setDraft((current) => (current ? { ...current, greetingDisplayMode: currentMode } : current));
                setGreetingDisplayMode(currentMode);
                throw new Error(`${t('settings.interface.greetingDisplayModeFailed')}: ${formatSettingsWriteError(describeError(error), t)}`);
            }
        });
    };
    if (state.status === 'loading')
        return (_jsxs(Section, { title: t('settings.title'), children: [_jsx(Skeleton, { height: 56 }), _jsx(Skeleton, { height: 56 }), _jsx(Skeleton, { height: 56 })] }));
    if (state.status === 'error')
        return (_jsxs(Section, { title: t('settings.title'), children: [_jsx(Err, { message: state.message }), _jsx(Btn, { size: "md", onClick: reload, children: t('action.retry') })] }));
    if (!draft)
        return null;
    const presetItems = presets.state.status === 'ready' ? presets.state.value.items : [];
    const lorebooks = lore.state.status === 'ready' ? lore.state.value.items : [];
    const personaItems = personas.state.status === 'ready' ? personas.state.value.items : [];
    const defaultAssetsError = presets.state.status === 'error'
        ? presets.state.message
        : personas.state.status === 'error'
            ? personas.state.message
            : lore.state.status === 'error'
                ? lore.state.message
                : null;
    const promptPreferences = { ...DEFAULT_PROMPT_PREFERENCES, ...draft.prompts };
    const editDraft = (edit) => {
        if (!pending.current)
            setDraft((current) => current ? edit(current) : current);
    };
    const setPrompts = (patch) => editDraft((current) => ({ ...current, prompts: { ...DEFAULT_PROMPT_PREFERENCES, ...current.prompts, ...patch } }));
    const setSampling = (patch) => editDraft((current) => ({ ...current, sampling: { ...current.sampling, ...patch } }));
    const setWorldInfo = (patch) => editDraft((current) => ({ ...current, worldInfo: { ...current.worldInfo, ...patch } }));
    const setMemory = (patch) => editDraft((current) => ({ ...current, memory: { ...current.memory, ...patch } }));
    const setDefaults = (patch) => editDraft((current) => ({ ...current, defaults: { ...current.defaults, ...patch } }));
    return (_jsxs(_Fragment, { children: [toast.node, _jsxs("fieldset", { disabled: locked, className: "dsh-tavern-editorFields", children: [_jsx(DraftScope, { children: (request) => _jsxs(_Fragment, { children: [_jsx(Tabs, { id: tabsId, panelId: `${tabsId}-panel`, label: t('settings.title'), size: "sm", items: SUBS.map((s) => ({ id: s.id, label: t(s.labelKey) })), value: sub, onChange: (id) => {
                                        if (id === sub)
                                            return;
                                        request(() => {
                                            lastSub = id;
                                            setSub(id);
                                        });
                                    } }), _jsxs("div", { id: `${tabsId}-panel`, role: "tabpanel", "aria-labelledby": `${tabsId}-${sub}`, tabIndex: 0, className: "dsh-tavern-rise", children: [sub === 'scripts' && _jsx(ScriptSettings, { remote: remote }), sub === 'interface' && (_jsxs(Section, { title: t('settings.interface.title'), description: t('settings.interface.desc'), children: [_jsx(SettingsRow, { title: t('settings.interface.language'), description: t('settings.interface.languageDesc'), children: _jsx(Select, { size: "md", value: draft.locale, disabled: locked, onChange: (v) => changeLocale(v === 'zh' ? 'zh' : v === 'en' ? 'en' : 'auto'), options: [
                                                            { value: 'auto', label: t('settings.interface.localeAuto') },
                                                            { value: 'en', label: 'English' },
                                                            { value: 'zh', label: '中文' },
                                                        ] }) }), _jsx(SettingsRow, { title: t('settings.interface.speakerHeader'), description: t('settings.interface.speakerHeaderDesc'), children: _jsx(Toggle, { checked: draft.speakerHeader === true, onChange: changeSpeakerHeader }) }), _jsx(SettingsRow, { title: t('settings.interface.greetingDisplayMode'), description: t('settings.interface.greetingDisplayModeDesc'), children: _jsx(Select, { size: "md", value: draft.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline', disabled: locked, onChange: (v) => changeGreetingDisplayMode(v === 'sidebar' ? 'sidebar' : 'inline'), options: [
                                                            { value: 'inline', label: t('settings.interface.greetingDisplayMode.inline') },
                                                            { value: 'sidebar', label: t('settings.interface.greetingDisplayMode.sidebar') },
                                                        ] }) })] })), sub === 'defaults' && (_jsxs(Section, { title: t('settings.defaults.title'), description: t('settings.defaults.desc'), children: [_jsx(Err, { message: defaultAssetsError }), defaultAssetsError && _jsx(Btn, { size: "sm", disabled: locked, onClick: () => { presets.reload(); personas.reload(); lore.reload(); }, children: t('action.retry') }), _jsx(SettingsRow, { title: t('settings.defaults.preset'), description: t('settings.defaults.presetDesc'), children: _jsx(Select, { size: "md", value: draft.defaults.presetId, disabled: locked || presets.state.status !== 'ready', onChange: (presetId) => setDefaults({ presetId }), options: [
                                                            { value: '', label: t('settings.defaults.builtinPreset') },
                                                            ...presetItems.map((p) => ({
                                                                value: p.id,
                                                                label: p.regexCount > 0 ? t('settings.defaults.presetRegexCount', { name: p.name, count: p.regexCount }) : p.name,
                                                            })),
                                                        ] }) }), _jsx(SettingsRow, { title: t('settings.defaults.persona'), description: t('settings.defaults.personaDesc'), children: _jsx(Select, { size: "md", value: draft.defaults.personaId, disabled: locked || personas.state.status !== 'ready', onChange: (personaId) => setDefaults({ personaId }), options: [{ value: '', label: t('settings.defaults.noPersona') }, ...personaItems.map((p) => ({ value: p.id, label: p.name }))] }) }), _jsx(SettingsRow, { title: t('settings.defaults.mainLore'), description: t('settings.defaults.mainLoreDesc'), children: _jsx(Select, { size: "md", value: draft.defaults.characterLorebookId, disabled: locked || lore.state.status !== 'ready', onChange: (characterLorebookId) => setDefaults({ characterLorebookId }), options: [{ value: '', label: t('settings.defaults.embeddedLore') }, ...lorebooks.map((n) => ({ value: n, label: n }))] }) }), _jsx(SettingsRow, { title: t('settings.defaults.globalLore'), description: t('settings.defaults.globalLoreDesc'), stacked: true, children: lore.state.status === 'loading' ? (_jsx(Skeleton, { height: 32 })) : lore.state.status === 'ready' && lorebooks.length === 0 ? (_jsx(Muted, { children: t('settings.defaults.noLorebooks') })) : lore.state.status === 'ready' ? (_jsx(CheckChips, { ariaLabel: t('settings.defaults.globalLore'), options: lorebooks.map((n) => ({ value: n, label: n })), selected: draft.defaults.lorebookIds, onChange: (lorebookIds) => setDefaults({ lorebookIds }) })) : null }), _jsx(SaveBar, { children: _jsx(Btn, { primary: true, size: "md", disabled: locked, onClick: () => void save({ defaults: draft.defaults }, t('settings.defaults.saved')), children: t('settings.defaults.save') }) })] })), sub === 'prompts' && (_jsxs(Section, { title: t('settings.prompts.title'), description: t('settings.prompts.desc'), children: [_jsx(SettingsRow, { title: t('settings.prompts.preferCharacterPrompt'), description: t('settings.prompts.preferCharacterPromptDesc'), children: _jsx(Toggle, { checked: promptPreferences.preferCharacterPrompt, onChange: (preferCharacterPrompt) => setPrompts({ preferCharacterPrompt }) }) }), _jsx(SettingsRow, { title: t('settings.prompts.preferCharacterInstructions'), description: t('settings.prompts.preferCharacterInstructionsDesc'), children: _jsx(Toggle, { checked: promptPreferences.preferCharacterInstructions, onChange: (preferCharacterInstructions) => setPrompts({ preferCharacterInstructions }) }) }), _jsx(SettingsRow, { title: t('settings.prompts.cacheFirstLayout'), description: t('settings.prompts.cacheFirstLayoutDesc'), children: _jsx(Toggle, { checked: promptPreferences.cacheFirstLayout, onChange: (cacheFirstLayout) => setPrompts({ cacheFirstLayout }) }) }), _jsx(SettingsRow, { title: t('settings.prompts.hideHarnessIdentity'), description: t('settings.prompts.hideHarnessIdentityDesc'), children: _jsx(Toggle, { checked: promptPreferences.hideHarnessIdentity, onChange: (hideHarnessIdentity) => setPrompts({ hideHarnessIdentity }) }) }), _jsx(SettingsRow, { title: t('settings.prompts.dropWorkspaceInstructions'), description: t('settings.prompts.dropWorkspaceInstructionsDesc'), children: _jsx(Toggle, { checked: promptPreferences.dropWorkspaceInstructions, onChange: (dropWorkspaceInstructions) => setPrompts({ dropWorkspaceInstructions }) }) }), _jsx(SettingsRow, { title: t('settings.prompts.greetingHtmlMode'), description: t('settings.prompts.greetingHtmlModeDesc'), children: _jsx(Select, { size: "md", value: promptPreferences.greetingHtmlMode, disabled: locked, onChange: (v) => setPrompts({ greetingHtmlMode: isGreetingHtmlMode(v) ? v : 'off' }), options: [
                                                            { value: 'off', label: t('settings.prompts.greetingHtmlMode.off') },
                                                            { value: 'strip-code', label: t('settings.prompts.greetingHtmlMode.stripCode') },
                                                            { value: 'plain-text', label: t('settings.prompts.greetingHtmlMode.plainText') },
                                                        ] }) }), _jsx(SaveBar, { children: _jsx(Btn, { disabled: locked, onClick: () => void save({ prompts: promptPreferences }, t('settings.prompts.saved')), primary: true, size: "md", children: t('settings.prompts.save') }) })] })), sub === 'sampling' && (_jsxs(Section, { title: t('settings.sampling.title'), description: t('settings.sampling.desc'), children: [_jsxs("div", { className: "dsh-tavern-rowGrid", children: [_jsx(SettingsRow, { title: "temperature", description: t('settings.sampling.temperatureDesc'), children: _jsx(NumInput, { step: "0.05", value: draft.sampling.temperature, onChange: (v) => setSampling({ temperature: v }) }) }), _jsx(SettingsRow, { title: "topP", description: t('settings.sampling.topPDesc'), children: _jsx(NumInput, { step: "0.05", value: draft.sampling.topP, onChange: (v) => setSampling({ topP: v }) }) }), _jsx(SettingsRow, { title: "maxTokens", description: t('settings.sampling.maxTokensDesc'), children: _jsx(NumInput, { value: draft.sampling.maxTokens, onChange: (v) => setSampling({ maxTokens: Math.max(0, Math.round(v)) }) }) }), _jsx(SettingsRow, { title: "presencePenalty", children: _jsx(NumInput, { step: "0.1", value: draft.sampling.presencePenalty, onChange: (v) => setSampling({ presencePenalty: v }) }) }), _jsx(SettingsRow, { title: "frequencyPenalty", children: _jsx(NumInput, { step: "0.1", value: draft.sampling.frequencyPenalty, onChange: (v) => setSampling({ frequencyPenalty: v }) }) })] }), _jsx(SettingsRow, { title: t('settings.sampling.thinking'), description: t('settings.sampling.thinkingDesc'), children: _jsx(Select, { size: "md", value: draft.sampling.thinking, disabled: locked, onChange: (v) => setSampling({ thinking: v }), options: [
                                                            { value: 'disabled', label: t('settings.sampling.thinking.disabled') },
                                                            { value: 'enabled', label: t('settings.sampling.thinking.enabled') },
                                                            { value: 'low', label: t('settings.sampling.thinking.low') },
                                                            { value: 'high', label: t('settings.sampling.thinking.high') },
                                                            { value: 'max', label: t('settings.sampling.thinking.max') },
                                                        ] }) }), _jsx(SettingsRow, { title: t('settings.sampling.stop'), description: t('settings.sampling.stopDesc'), stacked: true, children: _jsx(LineListInput, { style: { minHeight: 64 }, value: draft.sampling.stop, onChange: (stop) => setSampling({ stop }) }) }), _jsx(Err, { message: stopSequencesError(draft.sampling.stop) === null ? null
                                                        : t('settings.sampling.stopInvalid', { count: MAX_PRESET_STOP_SEQUENCES, chars: MAX_PRESET_STOP_CHARS }) }), _jsx(SaveBar, { children: _jsx(Btn, { disabled: locked || stopSequencesError(draft.sampling.stop) !== null, onClick: () => void save({ sampling: draft.sampling }, t('settings.sampling.saved')), primary: true, size: "md", children: t('settings.sampling.save') }) })] })), sub === 'worldinfo' && (_jsxs(Section, { title: t('settings.worldinfo.title'), description: t('settings.worldinfo.desc'), children: [_jsx(SettingsRow, { title: t('settings.worldinfo.scanDepth'), children: _jsx(NumInput, { value: draft.worldInfo.scanDepth, onChange: (v) => setWorldInfo({ scanDepth: Math.max(0, Math.round(v)) }) }) }), _jsx(SettingsRow, { title: t('settings.worldinfo.minActivations'), description: t('settings.worldinfo.minActivationsDesc'), children: _jsx(NumInput, { value: draft.worldInfo.minActivations ?? 0, onChange: v => setWorldInfo({ minActivations: Math.min(2000, Math.max(0, Math.round(v))) }) }) }), _jsx(SettingsRow, { title: t('settings.worldinfo.maxScanDepth'), description: t('settings.worldinfo.maxScanDepthDesc'), children: _jsx(NumInput, { value: draft.worldInfo.maxScanDepth ?? 0, onChange: v => setWorldInfo({ maxScanDepth: Math.min(1000, Math.max(0, Math.round(v))) }) }) }), _jsx(SettingsRow, { title: t('settings.worldinfo.contextPercent'), description: t('settings.worldinfo.contextPercentDesc'), children: _jsx(NumInput, { value: draft.worldInfo.contextPercent, onChange: (v) => setWorldInfo({ contextPercent: v }) }) }), _jsx(SettingsRow, { title: t('settings.worldinfo.tokenBudget'), description: t('settings.worldinfo.tokenBudgetDesc'), children: _jsx(NumInput, { value: draft.worldInfo.tokenBudget, onChange: (v) => setWorldInfo({ tokenBudget: Math.max(0, Math.round(v)) }) }) }), _jsx(SettingsRow, { title: t('settings.worldinfo.maxRecursionSteps'), description: t('settings.worldinfo.maxRecursionStepsDesc'), children: _jsx(NumInput, { value: draft.worldInfo.maxRecursionSteps, onChange: (v) => setWorldInfo({ maxRecursionSteps: Math.max(0, Math.round(v)) }) }) }), _jsx(SettingsRow, { title: t('settings.worldinfo.strategy'), children: _jsx(Select, { size: "md", value: String(draft.worldInfo.characterStrategy), disabled: locked, onChange: (v) => setWorldInfo({ characterStrategy: Number(v) }), options: [
                                                            { value: '0', label: t('settings.worldinfo.strategy.evenly') },
                                                            { value: '1', label: t('settings.worldinfo.strategy.characterFirst') },
                                                            { value: '2', label: t('settings.worldinfo.strategy.globalFirst') },
                                                        ] }) }), [
                                                    ['recursiveScan', 'settings.worldinfo.recursiveScan', 'settings.worldinfo.recursiveScanDesc'],
                                                    ['caseSensitive', 'settings.worldinfo.caseSensitive', ''],
                                                    ['matchWholeWords', 'settings.worldinfo.matchWholeWords', 'settings.worldinfo.matchWholeWordsDesc'],
                                                    ['includeNames', 'settings.worldinfo.includeNames', ''],
                                                    ['overflowWarning', 'settings.worldinfo.overflowWarning', ''],
                                                    ['useGroupScoring', 'settings.worldinfo.useGroupScoring', 'settings.worldinfo.useGroupScoringDesc'],
                                                ].map(([key, titleKey, descKey]) => (_jsx(SettingsRow, { title: t(titleKey), description: descKey ? t(descKey) : undefined, children: _jsx(Toggle, { checked: draft.worldInfo[key], onChange: (on) => setWorldInfo({ [key]: on }) }) }, key))), _jsx(SaveBar, { children: _jsx(Btn, { disabled: locked, onClick: () => void save({ worldInfo: draft.worldInfo }, t('settings.worldinfo.saved')), primary: true, size: "md", children: t('settings.worldinfo.save') }) })] })), sub === 'memory' && (_jsxs(Section, { title: t('settings.memory.title'), description: t('settings.memory.desc'), children: [_jsx(SettingsRow, { title: t('settings.memory.maxEntries'), description: t('settings.memory.maxEntriesDesc'), children: _jsx(NumInput, { value: draft.memory.maxEntries, onChange: (v) => setMemory({ maxEntries: Math.max(1, Math.round(v)) }) }) }), _jsx(SettingsRow, { title: t('settings.memory.maxTokens'), description: t('settings.memory.maxTokensDesc'), children: _jsx(NumInput, { value: draft.memory.maxTokens, onChange: (v) => setMemory({ maxTokens: Math.max(0, Math.round(v)) }) }) }), _jsx(SettingsRow, { title: t('settings.memory.retrievalTopK'), description: t('settings.memory.retrievalTopKDesc'), children: _jsx(NumInput, { value: draft.memory.retrievalTopK, onChange: (v) => setMemory({ retrievalTopK: Math.max(0, Math.round(v)) }) }) }), _jsx(SettingsRow, { title: t('settings.memory.retrievalTokenBudget'), description: t('settings.memory.retrievalTokenBudgetDesc'), children: _jsx(NumInput, { value: draft.memory.retrievalTokenBudget, onChange: (v) => setMemory({ retrievalTokenBudget: Math.max(0, Math.round(v)) }) }) }), _jsx(SettingsRow, { title: t('settings.memory.halfLifeDays'), description: t('settings.memory.halfLifeDaysDesc'), children: _jsx(NumInput, { value: draft.memory.halfLifeDays, onChange: (v) => setMemory({ halfLifeDays: Math.max(0, v) }) }) }), _jsx(SettingsRow, { title: t('settings.memory.dedupSimilarity'), description: t('settings.memory.dedupSimilarityDesc'), children: _jsx(NumInput, { value: draft.memory.dedupSimilarity, onChange: (v) => setMemory({ dedupSimilarity: Math.min(1, Math.max(0, v)) }) }) }), _jsx(SettingsRow, { title: t('settings.memory.compressBatch'), description: t('settings.memory.compressBatchDesc'), children: _jsx(NumInput, { value: draft.memory.compressBatch, onChange: (v) => setMemory({ compressBatch: Math.max(2, Math.round(v)) }) }) }), _jsx(SettingsRow, { title: t('settings.memory.queryMessages'), description: t('settings.memory.queryMessagesDesc'), children: _jsx(NumInput, { value: draft.memory.queryMessages, onChange: (v) => setMemory({ queryMessages: Math.max(1, Math.round(v)) }) }) }), _jsx(SettingsRow, { title: t('settings.memory.aliasExpansion'), description: t('settings.memory.aliasExpansionDesc'), children: _jsx(Toggle, { checked: draft.memory.aliasExpansion, onChange: (aliasExpansion) => setMemory({ aliasExpansion }) }) }), _jsx(SaveBar, { children: _jsx(Btn, { disabled: locked, onClick: () => void save({ memory: draft.memory }, t('settings.memory.saved')), primary: true, size: "md", children: t('settings.memory.save') }) })] })), sub === 'cards' && (_jsxs(_Fragment, { children: [_jsxs(Section, { title: t('settings.cards.title'), description: t('settings.cards.desc'), children: [_jsx(SettingsRow, { title: t('settings.cards.cascadeDelete'), description: t('settings.cards.cascadeDeleteDesc'), children: _jsx(Toggle, { checked: draft.cascadeDeleteEmbeddedBook, onChange: (cascadeDeleteEmbeddedBook) => editDraft((current) => ({ ...current, cascadeDeleteEmbeddedBook })) }) }), _jsx(SettingsRow, { title: t('settings.cards.interactiveCards'), description: t('settings.cards.interactiveCardsDesc'), children: _jsx(Toggle, { checked: draft.interactiveCards, onChange: (interactiveCards) => editDraft((current) => ({ ...current, interactiveCards })) }) }), _jsx(SettingsRow, { title: t('settings.cards.triggerLogMax'), children: _jsx(NumInput, { value: draft.triggerLogMax, onChange: (v) => editDraft((current) => ({ ...current, triggerLogMax: Math.max(10, Math.round(v)) })) }) }), _jsx(SettingsRow, { title: t('settings.cards.whitelist'), description: t('settings.cards.whitelistDesc'), stacked: true, children: _jsx(LineListInput, { style: { minHeight: 64 }, value: draft.cardNetworkWhitelist, onChange: (cardNetworkWhitelist) => editDraft((current) => ({ ...current, cardNetworkWhitelist })) }) }), _jsx(SaveBar, { children: _jsx(Btn, { primary: true, size: "md", disabled: locked, onClick: () => void save({
                                                                    cascadeDeleteEmbeddedBook: draft.cascadeDeleteEmbeddedBook,
                                                                    interactiveCards: draft.interactiveCards,
                                                                    triggerLogMax: draft.triggerLogMax,
                                                                    cardNetworkWhitelist: draft.cardNetworkWhitelist,
                                                                }, t('settings.cards.saved')), children: t('settings.cards.save') }) })] }), _jsx(CardDataSettings, { remote: remote, sessions: props.sessions }), _jsx("div", { className: "dsh-tavern-groupHead", children: t('settings.cards.dataHome') }), dataInfo.state.status === 'error' ? _jsxs(_Fragment, { children: [_jsx(Err, { message: dataInfo.state.message }), _jsx(Btn, { size: "sm", disabled: locked, onClick: dataInfo.reload, children: t('action.retry') })] }) : _jsx(Muted, { children: _jsxs("span", { style: { wordBreak: 'break-all' }, children: [t('settings.cards.dataHomeDesc'), dataInfo.state.status === 'ready' ? dataInfo.state.value.dataHome : '…'] }) })] }))] }, sub)] }) }), _jsx(Err, { message: error })] })] }));
}
