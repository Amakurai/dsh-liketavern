/**
 * 设置面板分区：二级子导航拆成八组——界面 / 默认配置 / 提示词 / 采样与思考 / 世界书引擎 / 记忆 / 脚本 / 卡片与数据。
 * 每组一个 Section（页面头 + 设置行 + 自己的 SaveBar），一次只看一组，不再一页堆到底。
 * 排版对齐通用设置：标题 + 说明 + 右侧 36px 胶囊控件；瞬时保存反馈走 useToast，上下文错误用 Err。
 * 「界面」组有语言与消息头像两项：改动即写设置并立即生效，不走 SaveBar。
 */
import { describeError } from '../../core/guards.js'
import { ScriptSettings } from './scripts.js'
import { CardDataSettings } from './cardData.js'
import type { SessionsPort } from '../openChild.js'
import { DraftScope, useDraftGuard } from '../drafts.js'
import { useDraftRestored, useDraftState } from '../draftPersistence.js'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { MAX_PRESET_STOP_CHARS, MAX_PRESET_STOP_SEQUENCES } from '../../core/presetSampling.js'
import { isGreetingHtmlMode, type GreetingHtmlMode } from '../../core/greetingSanitize.js'
import type { GreetingDisplayMode } from '../../node/config.js'
import { notifyAllSessionBindingsChanged } from '../cache.js'
import { bumpDisplaySettingsRevision, setGlobalInteractiveCards, setGreetingDisplayMode, setGreetingHtmlMode, setSpeakerHeader } from '../displayPrefs.js'
import { setTavernLocale, useT } from '../i18n.js'
import { applySettingsPatch, changedSettingsPatch, formatSettingsWriteError } from '../settingsPatch.js'
import { DEFAULT_PROMPT_PREFERENCES, EMPTY_SESSION_DEFAULTS, type PresetSummary, type TavernRemote, type TavernSettings } from '../types.js'
import { Btn, CheckChips, Err, LineListInput, Muted, NumInput, SaveBar, Section, Select, SettingsRow, Skeleton, Tabs, Toggle, runAsync, useLoader, useToast } from '../util.js'

const SUBS = [
  { id: 'interface', labelKey: 'settings.sub.interface' },
  { id: 'defaults', labelKey: 'settings.sub.defaults' },
  { id: 'prompts', labelKey: 'settings.sub.prompts' },
  { id: 'sampling', labelKey: 'settings.sub.sampling' },
  { id: 'worldinfo', labelKey: 'settings.sub.worldinfo' },
  { id: 'memory', labelKey: 'settings.sub.memory' },
  { id: 'scripts', labelKey: 'settings.sub.scripts' },
  { id: 'cards', labelKey: 'settings.sub.cards' },
] as const

type SubId = (typeof SUBS)[number]['id']

/** 切走再切回「设置」页签后停在用户上次看的子组。 */
let lastSub: SubId | undefined

/** 与预设采样同一上限（DeepSeek 最多 16 个）；超限的全局值会让每次请求失败，保存前拒绝。 */
function stopSequencesError(stop: readonly string[]): 'count' | 'length' | null {
  if (stop.length > MAX_PRESET_STOP_SEQUENCES) return 'count'
  return stop.some((item) => item.length > MAX_PRESET_STOP_CHARS) ? 'length' : null
}

/** 剥离界面即时偏好（语言、角色头像、开场白展示方式）后再比较草稿差异，避免切换即时偏好误标脏态或触发草稿暂存。 */
function comparableSettingsDraft(settings: TavernSettings | null): string | null {
  if (settings === null) return null
  const { locale: _locale, speakerHeader: _speakerHeader, greetingDisplayMode: _greetingDisplayMode, ...rest } = settings
  return JSON.stringify(rest)
}

export function SettingsSection(props: { remote: TavernRemote; sessions?: SessionsPort }) {
  const { remote } = props
  const t = useT()
  const tabsId = useId()
  const { state, reload } = useLoader(() => remote.getSettings({}), [])
  const [sub, setSub] = useDraftState<SubId>('settings:sub', lastSub ?? 'interface')
  const [visitedDefaults, setVisitedDefaults] = useState(sub === 'defaults')
  const [visitedCards, setVisitedCards] = useState(sub === 'cards')
  if (sub === 'defaults' && !visitedDefaults) setVisitedDefaults(true)
  if (sub === 'cards' && !visitedCards) setVisitedCards(true)
  const dataInfo = useLoader(() => remote.getDataInfo({}), [], visitedCards)
  const presets = useLoader(() => remote.listPresets({}), [], visitedDefaults)
  const lore = useLoader(() => remote.listLorebooks({}), [], visitedDefaults)
  const personas = useLoader(() => remote.listPersonas({}), [], visitedDefaults)
  const [baseline, setBaseline] = useDraftState<TavernSettings | null>('settings:baseline', null)
  const [draft, setDraft] = useDraftState<TavernSettings | null>('settings:draft', null)
  const restoredDraft = useDraftRestored('settings:draft')
  const restoredBaseline = useDraftRestored('settings:baseline')
  const receivedSettings = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [immediateBusy, setImmediateBusy] = useState(false)
  /** 各设置组与语言/头像即时偏好共用同步锁；即时偏好不进入 DraftScope 脏态/繁忙态，避免切换触发草稿条跳动。 */
  const pending = useRef(false)
  const locked = busy || immediateBusy
  const run = (fn: () => Promise<void>) => {
    if (pending.current) return Promise.resolve()
    pending.current = true
    return runAsync(setBusy, setError, fn).finally(() => { pending.current = false })
  }
  const runImmediate = (fn: () => Promise<void>) => {
    if (pending.current) return Promise.resolve()
    pending.current = true
    return runAsync(setImmediateBusy, setError, fn).finally(() => { pending.current = false })
  }
  const toast = useToast()
  const baselineJson = useMemo(() => comparableSettingsDraft(baseline), [baseline])
  const dirty = useMemo(
    () => draft !== null && baselineJson !== null && comparableSettingsDraft(draft) !== baselineJson,
    [draft, baselineJson],
  )
  const draftGuard = useDraftGuard(dirty, busy)

  /** 老配置可能缺 defaults/prompts/greetingDisplayMode 键，落成草稿时补齐，避免新设置被误显示为关闭。 */
  const toDraft = (settings: TavernSettings): TavernSettings => ({
    ...structuredClone(settings),
    greetingDisplayMode: settings.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline',
    defaults: { ...EMPTY_SESSION_DEFAULTS, ...settings.defaults },
    prompts: { ...DEFAULT_PROMPT_PREFERENCES, ...settings.prompts },
    worldInfo: { ...settings.worldInfo, useGroupScoring: settings.worldInfo.useGroupScoring ?? false },
  })

  useEffect(() => {
    if (state.status !== 'ready') return
    const firstReady = !receivedSettings.current
    receivedSettings.current = true
    // 首次远端读取只补没有恢复的字段；null 表示尚未初始化，不应让加载中的快照锁死页面。
    // 头像偏好、开场白展示方式与界面语言是即时保存项，不属于未保存草稿；重入设置页或启动读取失败后恢复时以远端为准。
    const fresh = toDraft(state.value.settings)
    const speakerHeader = fresh.speakerHeader === true
    const locale = fresh.locale
    const greetingDisplayMode: GreetingDisplayMode = fresh.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline'
    const greetingHtmlMode: GreetingHtmlMode = isGreetingHtmlMode(fresh.prompts?.greetingHtmlMode)
      ? fresh.prompts.greetingHtmlMode
      : 'off'
    setSpeakerHeader(speakerHeader)
    setGlobalInteractiveCards(fresh.interactiveCards !== false)
    setGreetingDisplayMode(greetingDisplayMode)
    setGreetingHtmlMode(greetingHtmlMode)
    setTavernLocale(locale)
    // 若点击保存后在回包前关闭了设置面板，下次重开时恢复的草稿已与服务器最新设置一致：直接对齐基线并清理陈旧草稿，避免残留误报「未保存修改」。
    const restoredMatchesFresh = firstReady && restoredDraft && draft !== null
      && comparableSettingsDraft(toDraft(draft)) === comparableSettingsDraft(fresh)
    if (restoredMatchesFresh) {
      setDraft(fresh)
      setBaseline(fresh)
      draftGuard.clearDraft()
      return
    }
    if (!firstReady || !restoredDraft || draft === null) setDraft(fresh)
    else setDraft((current) => {
      if (!current || (current.speakerHeader === speakerHeader && current.locale === locale && current.greetingDisplayMode === greetingDisplayMode)) return current
      return { ...current, speakerHeader, locale, greetingDisplayMode }
    })
    if (!firstReady || !restoredBaseline || baseline === null) setBaseline(fresh)
    else setBaseline((current) => {
      if (!current || (current.speakerHeader === speakerHeader && current.locale === locale && current.greetingDisplayMode === greetingDisplayMode)) return current
      return { ...current, speakerHeader, locale, greetingDisplayMode }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])

  const save = (patch: Record<string, unknown>, toastText: string) =>
    run(async () => {
      const previous = baseline ? toDraft(baseline) : null
      let r: Awaited<ReturnType<TavernRemote['updateSettings']>>
      try {
        r = await remote.updateSettings({ patch: changedSettingsPatch(patch, previous) })
      } catch (cause) {
        throw new Error(formatSettingsWriteError(describeError(cause), t))
      }
      if (!r.ok) {
        setError(formatSettingsWriteError(r.error.message, t))
        return
      }
      const saved = toDraft(r.value.settings)
      setBaseline(saved)
      setGlobalInteractiveCards(saved.interactiveCards !== false)
      setGreetingDisplayMode(saved.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline')
      setGreetingHtmlMode(isGreetingHtmlMode(saved.prompts?.greetingHtmlMode) ? saved.prompts.greetingHtmlMode : 'off')
      // 保存区接收服务器结果；其它区只保留实际编辑的草稿，未编辑字段同步最新值，避免凭空产生脏状态。
      setDraft((current) => {
        if (!current) return saved
        const unsaved = changedSettingsPatch(current, previous)
        for (const key of Object.keys(patch)) delete unsaved[key]
        return applySettingsPatch(saved, unsaved)
      })
      if ('defaults' in patch || 'interactiveCards' in patch) notifyAllSessionBindingsChanged()
      if (
        'interactiveCards' in patch
        || 'cardNetworkWhitelist' in patch
        || (patch.prompts !== undefined && previous?.prompts.greetingHtmlMode !== saved.prompts.greetingHtmlMode)
      ) {
        bumpDisplaySettingsRevision()
      }
      toast.show(toastText)
    })

  /** 语言切换：先本地生效再持久化；保存失败回退界面语言并提示。 */
  const changeLocale = (locale: 'auto' | 'en' | 'zh') => {
    if (!draft || pending.current || locale === draft.locale) return
    const prev = draft.locale
    setDraft((current) => current ? { ...current, locale } : current)
    setTavernLocale(locale)
    void runImmediate(async () => {
      try {
        const r = await remote.updateSettings({ patch: { locale } })
        if (!r.ok) throw new Error(r.error.message)
        const savedLocale = r.value.settings.locale
        setBaseline((current) => current ? { ...current, locale: savedLocale } : current)
        setDraft((current) => current ? { ...current, locale: savedLocale } : current)
        setTavernLocale(savedLocale)
      } catch (error) {
        setDraft((current) => (current ? { ...current, locale: prev } : current))
        setTavernLocale(prev)
        throw new Error(`${t('settings.interface.languageFailed')}: ${formatSettingsWriteError(describeError(error), t)}`)
      }
    })
  }

  /** 头像与卡名开关：与语言同样先本地生效再持久化，失败回退。 */
  const changeSpeakerHeader = (speakerHeader: boolean) => {
    if (!draft || pending.current || speakerHeader === (draft.speakerHeader === true)) return
    const prev = draft.speakerHeader === true
    setDraft((current) => current ? { ...current, speakerHeader } : current)
    setSpeakerHeader(speakerHeader)
    void runImmediate(async () => {
      try {
        const r = await remote.updateSettings({ patch: { speakerHeader } })
        if (!r.ok) throw new Error(r.error.message)
        const saved = r.value.settings.speakerHeader === true
        setBaseline((current) => current ? { ...current, speakerHeader: saved } : current)
        setDraft((current) => current ? { ...current, speakerHeader: saved } : current)
        setSpeakerHeader(saved)
      } catch (error) {
        setDraft((current) => (current ? { ...current, speakerHeader: prev } : current))
        setSpeakerHeader(prev)
        throw new Error(`${t('settings.interface.speakerHeaderFailed')}: ${formatSettingsWriteError(describeError(error), t)}`)
      }
    })
  }

  /** 开场白卡面展示方式：与语言/头像同样先本地生效再持久化，失败回退。 */
  const changeGreetingDisplayMode = (mode: GreetingDisplayMode) => {
    const currentMode: GreetingDisplayMode = draft?.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline'
    if (!draft || pending.current || mode === currentMode) return
    setDraft((current) => current ? { ...current, greetingDisplayMode: mode } : current)
    setGreetingDisplayMode(mode)
    void runImmediate(async () => {
      try {
        const r = await remote.updateSettings({ patch: { greetingDisplayMode: mode } })
        if (!r.ok) throw new Error(r.error.message)
        const saved: GreetingDisplayMode = r.value.settings.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline'
        setBaseline((current) => current ? { ...current, greetingDisplayMode: saved } : current)
        setDraft((current) => current ? { ...current, greetingDisplayMode: saved } : current)
        setGreetingDisplayMode(saved)
      } catch (error) {
        setDraft((current) => (current ? { ...current, greetingDisplayMode: currentMode } : current))
        setGreetingDisplayMode(currentMode)
        throw new Error(`${t('settings.interface.greetingDisplayModeFailed')}: ${formatSettingsWriteError(describeError(error), t)}`)
      }
    })
  }

  if (state.status === 'loading')
    return (
      <Section title={t('settings.title')}>
        <Skeleton height={56} />
        <Skeleton height={56} />
        <Skeleton height={56} />
      </Section>
    )
  if (state.status === 'error')
    return (
      <Section title={t('settings.title')}>
        <Err message={state.message} />
        <Btn size="md" onClick={reload}>
          {t('action.retry')}
        </Btn>
      </Section>
    )
  if (!draft) return null

  const presetItems: PresetSummary[] = presets.state.status === 'ready' ? presets.state.value.items : []
  const lorebooks = lore.state.status === 'ready' ? lore.state.value.items : []
  const personaItems = personas.state.status === 'ready' ? personas.state.value.items : []
  const defaultAssetsError = presets.state.status === 'error'
    ? presets.state.message
    : personas.state.status === 'error'
      ? personas.state.message
      : lore.state.status === 'error'
        ? lore.state.message
        : null

  const promptPreferences = { ...DEFAULT_PROMPT_PREFERENCES, ...draft.prompts }
  const editDraft = (edit: (current: TavernSettings) => TavernSettings) => {
    if (!pending.current) setDraft((current) => current ? edit(current) : current)
  }
  const setPrompts = (patch: Partial<TavernSettings['prompts']>) => editDraft((current) => ({ ...current, prompts: { ...DEFAULT_PROMPT_PREFERENCES, ...current.prompts, ...patch } }))
  const setSampling = (patch: Partial<TavernSettings['sampling']>) => editDraft((current) => ({ ...current, sampling: { ...current.sampling, ...patch } }))
  const setWorldInfo = (patch: Partial<TavernSettings['worldInfo']>) => editDraft((current) => ({ ...current, worldInfo: { ...current.worldInfo, ...patch } }))
  const setMemory = (patch: Partial<TavernSettings['memory']>) => editDraft((current) => ({ ...current, memory: { ...current.memory, ...patch } }))
  const setDefaults = (patch: Partial<TavernSettings['defaults']>) => editDraft((current) => ({ ...current, defaults: { ...current.defaults, ...patch } }))

  return (
    <>
      {toast.node}
      <fieldset disabled={locked} className="dsh-tavern-editorFields">
      {/* 设置草稿挂在本组件上，切子组不会丢，因此本组件的守卫只向面板级作用域汇报；
          这里的内层作用域只保护子组内随切换卸载的嵌套编辑器（脚本库、卡片数据），不会为设置自身的草稿弹放弃确认。 */}
      <DraftScope>{(request) => <>
      <Tabs
        id={tabsId} panelId={`${tabsId}-panel`} label={t('settings.title')} size="sm"
        items={SUBS.map((s) => ({ id: s.id, label: t(s.labelKey) }))}
        value={sub}
        onChange={(id) => {
          if (id === sub) return
          request(() => {
            lastSub = id as SubId
            setSub(id as SubId)
          })
        }}
      />
      {/* key=sub 让切组重新挂载并播 fade-up */}
      <div key={sub} id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${sub}`} tabIndex={0} className="dsh-tavern-rise">
        {sub === 'scripts' && <ScriptSettings remote={remote}/>}
        {sub === 'interface' && (
          <Section title={t('settings.interface.title')} description={t('settings.interface.desc')}>
            <SettingsRow title={t('settings.interface.language')} description={t('settings.interface.languageDesc')}>
              {/* 中/英选项用各自语言自描述（宿主 locale 插件同款约定），auto 档随界面语言翻译。 */}
              <Select
                size="md"
                value={draft.locale}
                disabled={locked}
                onChange={(v) => changeLocale(v === 'zh' ? 'zh' : v === 'en' ? 'en' : 'auto')}
                options={[
                  { value: 'auto', label: t('settings.interface.localeAuto') },
                  { value: 'en', label: 'English' },
                  { value: 'zh', label: '中文' },
                ]}
              />
            </SettingsRow>
            <SettingsRow title={t('settings.interface.speakerHeader')} description={t('settings.interface.speakerHeaderDesc')}>
              <Toggle checked={draft.speakerHeader === true} onChange={changeSpeakerHeader} />
            </SettingsRow>
            <SettingsRow title={t('settings.interface.greetingDisplayMode')} description={t('settings.interface.greetingDisplayModeDesc')}>
              <Select
                size="md"
                value={draft.greetingDisplayMode === 'sidebar' ? 'sidebar' : 'inline'}
                disabled={locked}
                onChange={(v) => changeGreetingDisplayMode(v === 'sidebar' ? 'sidebar' : 'inline')}
                options={[
                  { value: 'inline', label: t('settings.interface.greetingDisplayMode.inline') },
                  { value: 'sidebar', label: t('settings.interface.greetingDisplayMode.sidebar') },
                ]}
              />
            </SettingsRow>
          </Section>
        )}

        {sub === 'defaults' && (
          <Section title={t('settings.defaults.title')} description={t('settings.defaults.desc')}>
            <Err message={defaultAssetsError} />
            {defaultAssetsError && <Btn size="sm" disabled={locked} onClick={() => { presets.reload(); personas.reload(); lore.reload() }}>{t('action.retry')}</Btn>}
            <SettingsRow title={t('settings.defaults.preset')} description={t('settings.defaults.presetDesc')}>
              <Select
                size="md"
                value={draft.defaults.presetId}
                disabled={locked || presets.state.status !== 'ready'}
                onChange={(presetId) => setDefaults({ presetId })}
                options={[
                  { value: '', label: t('settings.defaults.builtinPreset') },
                  ...presetItems.map((p) => ({
                    value: p.id,
                    label: p.regexCount > 0 ? t('settings.defaults.presetRegexCount', { name: p.name, count: p.regexCount }) : p.name,
                  })),
                ]}
              />
            </SettingsRow>
            <SettingsRow title={t('settings.defaults.persona')} description={t('settings.defaults.personaDesc')}>
              <Select
                size="md"
                value={draft.defaults.personaId}
                disabled={locked || personas.state.status !== 'ready'}
                onChange={(personaId) => setDefaults({ personaId })}
                options={[{ value: '', label: t('settings.defaults.noPersona') }, ...personaItems.map((p) => ({ value: p.id, label: p.name }))]}
              />
            </SettingsRow>
            <SettingsRow title={t('settings.defaults.mainLore')} description={t('settings.defaults.mainLoreDesc')}>
              <Select
                size="md"
                value={draft.defaults.characterLorebookId}
                disabled={locked || lore.state.status !== 'ready'}
                onChange={(characterLorebookId) => setDefaults({ characterLorebookId })}
                options={[{ value: '', label: t('settings.defaults.embeddedLore') }, ...lorebooks.map((n) => ({ value: n, label: n }))]}
              />
            </SettingsRow>
            <SettingsRow title={t('settings.defaults.globalLore')} description={t('settings.defaults.globalLoreDesc')} stacked>
              {lore.state.status === 'loading' ? (
                <Skeleton height={32} />
              ) : lore.state.status === 'ready' && lorebooks.length === 0 ? (
                <Muted>{t('settings.defaults.noLorebooks')}</Muted>
              ) : lore.state.status === 'ready' ? (
                <CheckChips
                  ariaLabel={t('settings.defaults.globalLore')}
                  options={lorebooks.map((n) => ({ value: n, label: n }))}
                  selected={draft.defaults.lorebookIds}
                  onChange={(lorebookIds) => setDefaults({ lorebookIds })}
                />
              ) : null}
            </SettingsRow>
            <SaveBar>
              <Btn primary size="md" disabled={locked} onClick={() => void save({ defaults: draft.defaults }, t('settings.defaults.saved'))}>
                {t('settings.defaults.save')}
              </Btn>
            </SaveBar>
          </Section>
        )}

        {sub === 'prompts' && (
          <Section title={t('settings.prompts.title')} description={t('settings.prompts.desc')}>
            <SettingsRow title={t('settings.prompts.preferCharacterPrompt')} description={t('settings.prompts.preferCharacterPromptDesc')}>
              <Toggle checked={promptPreferences.preferCharacterPrompt} onChange={(preferCharacterPrompt) => setPrompts({ preferCharacterPrompt })} />
            </SettingsRow>
            <SettingsRow title={t('settings.prompts.preferCharacterInstructions')} description={t('settings.prompts.preferCharacterInstructionsDesc')}>
              <Toggle checked={promptPreferences.preferCharacterInstructions} onChange={(preferCharacterInstructions) => setPrompts({ preferCharacterInstructions })} />
            </SettingsRow>
            <SettingsRow title={t('settings.prompts.cacheFirstLayout')} description={t('settings.prompts.cacheFirstLayoutDesc')}>
              <Toggle checked={promptPreferences.cacheFirstLayout} onChange={(cacheFirstLayout) => setPrompts({ cacheFirstLayout })} />
            </SettingsRow>
            <SettingsRow title={t('settings.prompts.hideHarnessIdentity')} description={t('settings.prompts.hideHarnessIdentityDesc')}>
              <Toggle checked={promptPreferences.hideHarnessIdentity} onChange={(hideHarnessIdentity) => setPrompts({ hideHarnessIdentity })} />
            </SettingsRow>
            <SettingsRow title={t('settings.prompts.dropWorkspaceInstructions')} description={t('settings.prompts.dropWorkspaceInstructionsDesc')}>
              <Toggle checked={promptPreferences.dropWorkspaceInstructions} onChange={(dropWorkspaceInstructions) => setPrompts({ dropWorkspaceInstructions })} />
            </SettingsRow>
            <SettingsRow title={t('settings.prompts.greetingHtmlMode')} description={t('settings.prompts.greetingHtmlModeDesc')}>
              <Select
                size="md"
                value={promptPreferences.greetingHtmlMode}
                disabled={locked}
                onChange={(v) => setPrompts({ greetingHtmlMode: isGreetingHtmlMode(v) ? v : 'off' })}
                options={[
                  { value: 'off', label: t('settings.prompts.greetingHtmlMode.off') },
                  { value: 'strip-code', label: t('settings.prompts.greetingHtmlMode.stripCode') },
                  { value: 'plain-text', label: t('settings.prompts.greetingHtmlMode.plainText') },
                ]}
              />
            </SettingsRow>
            <SaveBar>
              <Btn disabled={locked} onClick={() => void save({ prompts: promptPreferences }, t('settings.prompts.saved'))} primary size="md">
                {t('settings.prompts.save')}
              </Btn>
            </SaveBar>
          </Section>
        )}

        {sub === 'sampling' && (
          <Section title={t('settings.sampling.title')} description={t('settings.sampling.desc')}>
            <div className="dsh-tavern-rowGrid">
            <SettingsRow title="temperature" description={t('settings.sampling.temperatureDesc')}>
              <NumInput step="0.05" value={draft.sampling.temperature} onChange={(v) => setSampling({ temperature: v })} />
            </SettingsRow>
            <SettingsRow title="topP" description={t('settings.sampling.topPDesc')}>
              <NumInput step="0.05" value={draft.sampling.topP} onChange={(v) => setSampling({ topP: v })} />
            </SettingsRow>
            <SettingsRow title="maxTokens" description={t('settings.sampling.maxTokensDesc')}>
              <NumInput value={draft.sampling.maxTokens} onChange={(v) => setSampling({ maxTokens: Math.max(0, Math.round(v)) })} />
            </SettingsRow>
            <SettingsRow title="presencePenalty">
              <NumInput step="0.1" value={draft.sampling.presencePenalty} onChange={(v) => setSampling({ presencePenalty: v })} />
            </SettingsRow>
            <SettingsRow title="frequencyPenalty">
              <NumInput step="0.1" value={draft.sampling.frequencyPenalty} onChange={(v) => setSampling({ frequencyPenalty: v })} />
            </SettingsRow>
            </div>
            <SettingsRow title={t('settings.sampling.thinking')} description={t('settings.sampling.thinkingDesc')}>
              <Select
                size="md"
                value={draft.sampling.thinking}
                disabled={locked}
                onChange={(v) => setSampling({ thinking: v as TavernSettings['sampling']['thinking'] })}
                options={[
                  { value: 'disabled', label: t('settings.sampling.thinking.disabled') },
                  { value: 'enabled', label: t('settings.sampling.thinking.enabled') },
                  { value: 'low', label: t('settings.sampling.thinking.low') },
                  { value: 'high', label: t('settings.sampling.thinking.high') },
                  { value: 'max', label: t('settings.sampling.thinking.max') },
                ]}
              />
            </SettingsRow>
            <SettingsRow title={t('settings.sampling.stop')} description={t('settings.sampling.stopDesc')} stacked>
              <LineListInput style={{ minHeight: 64 }} value={draft.sampling.stop} onChange={(stop) => setSampling({ stop })} />
            </SettingsRow>
            <Err message={stopSequencesError(draft.sampling.stop) === null ? null
              : t('settings.sampling.stopInvalid', { count: MAX_PRESET_STOP_SEQUENCES, chars: MAX_PRESET_STOP_CHARS })} />
            <SaveBar>
              <Btn disabled={locked || stopSequencesError(draft.sampling.stop) !== null} onClick={() => void save({ sampling: draft.sampling }, t('settings.sampling.saved'))} primary size="md">
                {t('settings.sampling.save')}
              </Btn>
            </SaveBar>
          </Section>
        )}

        {sub === 'worldinfo' && (
          <Section title={t('settings.worldinfo.title')} description={t('settings.worldinfo.desc')}>
            <SettingsRow title={t('settings.worldinfo.scanDepth')}>
              <NumInput value={draft.worldInfo.scanDepth} onChange={(v) => setWorldInfo({ scanDepth: Math.max(0, Math.round(v)) })} />
            </SettingsRow>
            <SettingsRow title={t('settings.worldinfo.minActivations')} description={t('settings.worldinfo.minActivationsDesc')}>
              <NumInput value={draft.worldInfo.minActivations ?? 0} onChange={v=>setWorldInfo({minActivations:Math.min(2000,Math.max(0,Math.round(v)))})}/>
            </SettingsRow>
            <SettingsRow title={t('settings.worldinfo.maxScanDepth')} description={t('settings.worldinfo.maxScanDepthDesc')}>
              <NumInput value={draft.worldInfo.maxScanDepth ?? 0} onChange={v=>setWorldInfo({maxScanDepth:Math.min(1000,Math.max(0,Math.round(v)))})}/>
            </SettingsRow>
            <SettingsRow title={t('settings.worldinfo.contextPercent')} description={t('settings.worldinfo.contextPercentDesc')}>
              <NumInput value={draft.worldInfo.contextPercent} onChange={(v) => setWorldInfo({ contextPercent: v })} />
            </SettingsRow>
            <SettingsRow title={t('settings.worldinfo.tokenBudget')} description={t('settings.worldinfo.tokenBudgetDesc')}>
              <NumInput value={draft.worldInfo.tokenBudget} onChange={(v) => setWorldInfo({ tokenBudget: Math.max(0, Math.round(v)) })} />
            </SettingsRow>
            <SettingsRow title={t('settings.worldinfo.maxRecursionSteps')} description={t('settings.worldinfo.maxRecursionStepsDesc')}>
              <NumInput value={draft.worldInfo.maxRecursionSteps} onChange={(v) => setWorldInfo({ maxRecursionSteps: Math.max(0, Math.round(v)) })} />
            </SettingsRow>
            <SettingsRow title={t('settings.worldinfo.strategy')}>
              <Select
                size="md"
                value={String(draft.worldInfo.characterStrategy)}
                disabled={locked}
                onChange={(v) => setWorldInfo({ characterStrategy: Number(v) as 0 | 1 | 2 })}
                options={[
                  { value: '0', label: t('settings.worldinfo.strategy.evenly') },
                  { value: '1', label: t('settings.worldinfo.strategy.characterFirst') },
                  { value: '2', label: t('settings.worldinfo.strategy.globalFirst') },
                ]}
              />
            </SettingsRow>
            {(
              [
                ['recursiveScan', 'settings.worldinfo.recursiveScan', 'settings.worldinfo.recursiveScanDesc'],
                ['caseSensitive', 'settings.worldinfo.caseSensitive', ''],
                ['matchWholeWords', 'settings.worldinfo.matchWholeWords', 'settings.worldinfo.matchWholeWordsDesc'],
                ['includeNames', 'settings.worldinfo.includeNames', ''],
                ['overflowWarning', 'settings.worldinfo.overflowWarning', ''],
                ['useGroupScoring', 'settings.worldinfo.useGroupScoring', 'settings.worldinfo.useGroupScoringDesc'],
              ] as const
            ).map(([key, titleKey, descKey]) => (
              <SettingsRow key={key} title={t(titleKey)} description={descKey ? t(descKey) : undefined}>
                <Toggle checked={draft.worldInfo[key]} onChange={(on) => setWorldInfo({ [key]: on } as Partial<TavernSettings['worldInfo']>)} />
              </SettingsRow>
            ))}
            <SaveBar>
              <Btn disabled={locked} onClick={() => void save({ worldInfo: draft.worldInfo }, t('settings.worldinfo.saved'))} primary size="md">
                {t('settings.worldinfo.save')}
              </Btn>
            </SaveBar>
          </Section>
        )}

        {sub === 'memory' && (
          <Section title={t('settings.memory.title')} description={t('settings.memory.desc')}>
            <SettingsRow title={t('settings.memory.maxEntries')} description={t('settings.memory.maxEntriesDesc')}>
              <NumInput value={draft.memory.maxEntries} onChange={(v) => setMemory({ maxEntries: Math.max(1, Math.round(v)) })} />
            </SettingsRow>
            <SettingsRow title={t('settings.memory.maxTokens')} description={t('settings.memory.maxTokensDesc')}>
              <NumInput value={draft.memory.maxTokens} onChange={(v) => setMemory({ maxTokens: Math.max(0, Math.round(v)) })} />
            </SettingsRow>
            <SettingsRow title={t('settings.memory.retrievalTopK')} description={t('settings.memory.retrievalTopKDesc')}>
              <NumInput value={draft.memory.retrievalTopK} onChange={(v) => setMemory({ retrievalTopK: Math.max(0, Math.round(v)) })} />
            </SettingsRow>
            <SettingsRow title={t('settings.memory.retrievalTokenBudget')} description={t('settings.memory.retrievalTokenBudgetDesc')}>
              <NumInput value={draft.memory.retrievalTokenBudget} onChange={(v) => setMemory({ retrievalTokenBudget: Math.max(0, Math.round(v)) })} />
            </SettingsRow>
            <SettingsRow title={t('settings.memory.halfLifeDays')} description={t('settings.memory.halfLifeDaysDesc')}>
              <NumInput value={draft.memory.halfLifeDays} onChange={(v) => setMemory({ halfLifeDays: Math.max(0, v) })} />
            </SettingsRow>
            <SettingsRow title={t('settings.memory.dedupSimilarity')} description={t('settings.memory.dedupSimilarityDesc')}>
              <NumInput value={draft.memory.dedupSimilarity} onChange={(v) => setMemory({ dedupSimilarity: Math.min(1, Math.max(0, v)) })} />
            </SettingsRow>
            <SettingsRow title={t('settings.memory.compressBatch')} description={t('settings.memory.compressBatchDesc')}>
              <NumInput value={draft.memory.compressBatch} onChange={(v) => setMemory({ compressBatch: Math.max(2, Math.round(v)) })} />
            </SettingsRow>
            <SettingsRow title={t('settings.memory.queryMessages')} description={t('settings.memory.queryMessagesDesc')}>
              <NumInput value={draft.memory.queryMessages} onChange={(v) => setMemory({ queryMessages: Math.max(1, Math.round(v)) })} />
            </SettingsRow>
            <SettingsRow title={t('settings.memory.aliasExpansion')} description={t('settings.memory.aliasExpansionDesc')}>
              <Toggle checked={draft.memory.aliasExpansion} onChange={(aliasExpansion) => setMemory({ aliasExpansion })} />
            </SettingsRow>
            <SaveBar>
              <Btn disabled={locked} onClick={() => void save({ memory: draft.memory }, t('settings.memory.saved'))} primary size="md">
                {t('settings.memory.save')}
              </Btn>
            </SaveBar>
          </Section>
        )}

        {sub === 'cards' && (
          <>
            <Section title={t('settings.cards.title')} description={t('settings.cards.desc')}>
              <SettingsRow title={t('settings.cards.cascadeDelete')} description={t('settings.cards.cascadeDeleteDesc')}>
                <Toggle checked={draft.cascadeDeleteEmbeddedBook} onChange={(cascadeDeleteEmbeddedBook) => editDraft((current) => ({ ...current, cascadeDeleteEmbeddedBook }))} />
              </SettingsRow>
              <SettingsRow title={t('settings.cards.interactiveCards')} description={t('settings.cards.interactiveCardsDesc')}>
                <Toggle checked={draft.interactiveCards} onChange={(interactiveCards) => editDraft((current) => ({ ...current, interactiveCards }))} />
              </SettingsRow>
              <SettingsRow title={t('settings.cards.triggerLogMax')}>
                <NumInput value={draft.triggerLogMax} onChange={(v) => editDraft((current) => ({ ...current, triggerLogMax: Math.max(10, Math.round(v)) }))} />
              </SettingsRow>
              <SettingsRow title={t('settings.cards.whitelist')} description={t('settings.cards.whitelistDesc')} stacked>
                <LineListInput
                  style={{ minHeight: 64 }}
                  value={draft.cardNetworkWhitelist}
                  onChange={(cardNetworkWhitelist) => editDraft((current) => ({ ...current, cardNetworkWhitelist }))}
                />
              </SettingsRow>
              <SaveBar>
                <Btn
                  primary
                  size="md"
                  disabled={locked}
                  onClick={() =>
                    void save(
                      {
                        cascadeDeleteEmbeddedBook: draft.cascadeDeleteEmbeddedBook,
                        interactiveCards: draft.interactiveCards,
                        triggerLogMax: draft.triggerLogMax,
                        cardNetworkWhitelist: draft.cardNetworkWhitelist,
                      },
                      t('settings.cards.saved'),
                    )
                  }
                >
                  {t('settings.cards.save')}
                </Btn>
              </SaveBar>
            </Section>
            <CardDataSettings remote={remote} sessions={props.sessions} />
            <div className="dsh-tavern-groupHead">{t('settings.cards.dataHome')}</div>
            {dataInfo.state.status === 'error' ? <>
              <Err message={dataInfo.state.message} />
              <Btn size="sm" disabled={locked} onClick={dataInfo.reload}>{t('action.retry')}</Btn>
            </> : <Muted>
              <span style={{ wordBreak: 'break-all' }}>
                {t('settings.cards.dataHomeDesc')}
                {dataInfo.state.status === 'ready' ? dataInfo.state.value.dataHome : '…'}
              </span>
            </Muted>}
          </>
        )}
      </div>
      </>}</DraftScope>

      <Err message={error} />
      </fieldset>
    </>
  )
}
