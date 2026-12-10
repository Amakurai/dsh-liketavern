/**
 * 设置面板分区：角色卡（列表 / 导入 / 收纳与恢复 / 永久删除 / 详情 / 交互卡）。
 * 活跃卡只提供可逆收纳；收纳箱内才提供恢复与永久删除，瞬时反馈走 useToast，上下文错误用 Err。
 * 交互卡预览保留 CSP meta 注入 + sandbox iframe（无 allow-same-origin），不得放宽。
 */
import {cardVariableLabels} from '../cardVariableLabels.js'
import { useDraftGuard } from '../drafts.js'
import { buildCardSrcDoc } from '../../core/cardFrame.js'
import { helperRecord } from '../../core/helperRuntime.js'
import { readHostColorScheme, subscribeHostColorScheme } from '../displayPrefs.js'
import { attachCardBridgeRuntime } from '../helperEventRouter.js'
import { subscribeWindowMessage } from '../windowEvents.js'
import { cardGreetingVariants } from '../../core/greetingLog.js'
import { MAX_CARD_PNG_BYTES } from '../../core/cardLimits.js'
import { MAX_CARD_CUSTOM_CSS_BYTES } from '../../core/cardCss.js'
import { parseLorebook } from '../../core/lorebookFormat.js'
import type { WorldInfoEntry } from '../../core/types.js'
import type { CharacterCompatibilityCode, CharacterCompatibilityStatus } from '../../core/characterCompatibility.js'
import { CARD_VARIABLE_STYLES } from '../styles.js'
import { PersistentEditor, useDraftRestored, useDraftState } from '../draftPersistence.js'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button, IconArchiveOutlineMedium, IconDownloadOutlineMedium, IconRefreshOutlineMedium, IconTrashOutlineMedium, IconUserOutlineMedium, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { cachedAvatar, cachedCharacterDetail, invalidateCharacter, notifyAllSessionBindingsChanged, notifyCharacterChanged } from '../cache.js'
import { filterCharacters } from '../characterSearch.js'
import { getTavernLocale, useT } from '../i18n.js'
import type { CharacterDeletePlan, CharacterDetail, CharacterInspect, CharacterSummary, TavernRemote } from '../types.js'
import { Avatar, Btn, CheckChips, ConfirmDialog, Dialog, Err, Field, FileBtn, IconBtn, ListInput, Muted, NumInput, SearchEmpty, SearchInput, Section, Select, Skeleton, Tabs, downloadBase64, downloadJson, errOf, fileToBase64, runAsync, useLoader, useToast, type LoadState } from '../util.js'
import { LorebookEditor } from './lorebookEditor.js'

/**
 * 兼容性报告的动态键映射：core 新增 code/status 而这里漏配时编译期报错，
 * 不再出现 t() 静默把键名渲染给用户的情况。
 */
const COMPATIBILITY_KEYS: Record<CharacterCompatibilityCode, { title: string; desc: string }> = {
  cardFields: { title: 'characters.compatibility.cardFields.title', desc: 'characters.compatibility.cardFields.desc' },
  regex: { title: 'characters.compatibility.regex.title', desc: 'characters.compatibility.regex.desc' },
  templates: { title: 'characters.compatibility.templates.title', desc: 'characters.compatibility.templates.desc' },
  html: { title: 'characters.compatibility.html.title', desc: 'characters.compatibility.html.desc' },
  scripts: { title: 'characters.compatibility.scripts.title', desc: 'characters.compatibility.scripts.desc' },
  invalidScripts: { title: 'characters.compatibility.invalidScripts.title', desc: 'characters.compatibility.invalidScripts.desc' },
  nativeMvu: { title: 'characters.compatibility.nativeMvu.title', desc: 'characters.compatibility.nativeMvu.desc' },
  customMvu: { title: 'characters.compatibility.customMvu.title', desc: 'characters.compatibility.customMvu.desc' },
  unsupportedApi: { title: 'characters.compatibility.unsupportedApi.title', desc: 'characters.compatibility.unsupportedApi.desc' },
  parentAccess: { title: 'characters.compatibility.parentAccess.title', desc: 'characters.compatibility.parentAccess.desc' },
  network: { title: 'characters.compatibility.network.title', desc: 'characters.compatibility.network.desc' },
  externalScript: { title: 'characters.compatibility.externalScript.title', desc: 'characters.compatibility.externalScript.desc' },
  externalMedia: { title: 'characters.compatibility.externalMedia.title', desc: 'characters.compatibility.externalMedia.desc' },
  vectorLore: { title: 'characters.compatibility.vectorLore.title', desc: 'characters.compatibility.vectorLore.desc' },
  scanLimit: { title: 'characters.compatibility.scanLimit.title', desc: 'characters.compatibility.scanLimit.desc' },
}
const COMPATIBILITY_STATUS_KEYS: Record<CharacterCompatibilityStatus, string> = {
  supported: 'characters.compatibility.status.supported',
  unsupported: 'characters.compatibility.status.unsupported',
  review: 'characters.compatibility.status.review',
}

const CHARACTERS_PAGE_SIZE = 24
/** JSON 角色卡客户端前置体积上限，与服务端 src/node/state.ts 保持一致。 */
const MAX_CARD_JSON_BYTES = 24 * 1024 * 1024

/** 仅提取角色详情弹窗提交给 saveCharacter 的可编辑字段，排除 revision/extensions/spec/characterName 等服务端派生字段。 */
export function editableCharacterSnapshot(detail: CharacterDetail): string {
  return JSON.stringify({
    name: detail.name,
    description: detail.description,
    personality: detail.personality,
    scenario: detail.scenario,
    firstMes: detail.firstMes,
    alternateGreetings: detail.alternateGreetings,
    mesExample: detail.mesExample,
    systemPrompt: detail.systemPrompt,
    postHistoryInstructions: detail.postHistoryInstructions,
    creatorNotes: detail.creatorNotes,
    creator: detail.creator,
    characterVersion: detail.characterVersion,
    tags: detail.tags,
    boundLorebookIds: detail.boundLorebookIds ?? [],
    customCss: detail.customCss ?? '',
    depthPrompt: detail.depthPrompt
      ? { prompt: detail.depthPrompt.prompt, depth: detail.depthPrompt.depth, role: detail.depthPrompt.role }
      : null,
  })
}

/** 按 cardId 拉头像 dataURL 的 Avatar 包装（失败时回落首字符/图标）；头像走进程内缓存，无头像卡不发 RPC。 */
function CardAvatar(props: { remote: TavernRemote; cardId: string; name: string; size: number; enabled?: boolean }) {
  const { state } = useLoader(() => cachedAvatar(props.remote, props.cardId), [props.cardId], props.enabled !== false)
  const url = state.status === 'ready' ? state.value.dataUrl : null
  return <Avatar url={url} name={props.name} size={props.size} />
}

/** 海报卡：活跃卡可点进编辑并收纳；收纳箱卡只允许恢复或发起受保护的永久删除。 */
function CharacterCard(props: {
  remote: TavernRemote
  item: CharacterSummary
  busy: boolean
  archived: boolean
  onOpen?: (cardId: string) => void
  onArchive: (item: CharacterSummary) => void
  onRestore: (item: CharacterSummary) => void
  onDelete: (item: CharacterSummary) => void
}) {
  const t = useT()
  const { state } = useLoader(() => cachedAvatar(props.remote, props.item.cardId), [props.item.cardId], props.item.hasAvatar !== false)
  const url = state.status === 'ready' ? state.value.dataUrl : null
  const initial = props.item.name.trim().charAt(0) || '?'
  const book = props.item.characterBookName
    ? t('characters.card.embeddedBookNamed', { name: props.item.characterBookName })
    : t('characters.card.embeddedBook')
  const metaParts: string[] = []
  if (props.item.hasCharacterBook) {
    metaParts.push(`${book}${
      typeof props.item.characterBookEntryCount === 'number' && props.item.characterBookEntryCount > 0
        ? ` · ${t('characters.card.entryCount', { count: props.item.characterBookEntryCount })}`
        : ''
    }`)
  }
  const boundCount = props.item.boundLorebookIds?.length ?? 0
  if (boundCount > 0) metaParts.push(t('characters.card.boundBooks', { count: boundCount }))
  const meta = metaParts.join(' · ')
  const body = (
    <>
      <span className="dsh-tavern-charCardCover">
        {url ? <img src={url} alt="" /> : <span className="dsh-tavern-charCardInitial" aria-hidden="true">{initial}</span>}
      </span>
      <span className="dsh-tavern-charCardBar">
        <span className="dsh-tavern-charCardName">{props.item.name}</span>
        {meta ? <span className="dsh-tavern-charCardMeta">{meta}</span> : null}
      </span>
    </>
  )
  return (
    <article className={`dsh-tavern-charCard${props.archived ? ' is-archived' : ''}`}>
      {props.onOpen ? (
        <button
          type="button"
          className="dsh-tavern-charCardBody"
          disabled={props.busy}
          onClick={() => { if (!props.busy) props.onOpen?.(props.item.cardId) }}
        >
          {body}
        </button>
      ) : (
        <div className="dsh-tavern-charCardBody">{body}</div>
      )}
      <div className="dsh-tavern-charCardActions">
        {props.archived ? (
          <>
            <Tooltip label={t('characters.card.restore')} side="bottom">
              <button type="button" aria-label={t('characters.card.restore')} className="dsh-tavern-coverBtn" disabled={props.busy}
                onClick={(e: { stopPropagation: () => void }) => { e.stopPropagation(); props.onRestore(props.item) }}>
                <IconRefreshOutlineMedium />
              </button>
            </Tooltip>
            <Tooltip label={t('characters.card.deletePermanently')} side="bottom">
              <button type="button" aria-label={t('characters.card.deletePermanently')} className="dsh-tavern-coverBtn is-danger" disabled={props.busy}
                onClick={(e: { stopPropagation: () => void }) => { e.stopPropagation(); props.onDelete(props.item) }}>
                <IconTrashOutlineMedium />
              </button>
            </Tooltip>
          </>
        ) : (
          <Tooltip label={t('characters.card.archive')} side="bottom">
            <button type="button" aria-label={t('characters.card.archive')} className="dsh-tavern-coverBtn" disabled={props.busy}
              onClick={(e: { stopPropagation: () => void }) => { e.stopPropagation(); props.onArchive(props.item) }}>
              <IconArchiveOutlineMedium size={16} />
            </button>
          </Tooltip>
        )}
      </div>
    </article>
  )
}

/** 详情弹窗里的「标签 + 多行框」单元，配合 groupHead 分组使用。 */
function LabeledArea(props: { label: string; value: string; minHeight?: number; onChange: (value: string) => void }) {
  return (
    <Field label={props.label}>
      <textarea
        className="dsh-tavern-input dsh-tavern-textarea"
        style={{ minHeight: props.minHeight ?? 64 }}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </Field>
  )
}

function CharacterDetailDialog(props: { remote: TavernRemote; cardId: string; onClose: () => void; onSaved: () => void }) {
  const { remote, cardId } = props
  const t = useT()
  const { state, reload } = useLoader(
    () => cachedCharacterDetail(remote, cardId),
    [cardId],
  )
  const [cardOpen, setCardOpen] = useState(false)
  const [embeddedEditor, setEmbeddedEditor] = useState<{ name: string; entries: WorldInfoEntry[]; revision?: string } | null>(null)
  const lorebooksLoader = useLoader(
    () => remote.listLorebooks({}),
    [remote],
    typeof remote.listLorebooks === 'function',
  )
  const libraryLorebooks = lorebooksLoader.state.status === 'ready' ? lorebooksLoader.state.value.items : []
  const draftKey = `characters.detail:${cardId}`
  const [draft, setDraft] = useDraftState<CharacterDetail | null>(draftKey, null)
  const restored = useDraftRestored(draftKey)
  const preserveRestored = useRef(restored && draft !== null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const toast = useToast()
  const loaded: CharacterDetail | null = state.status === 'ready' ? state.value : null
  const detail = draft ?? loaded
  // 最近一次应用到草稿的服务端值（或保存成功那一刻的草稿）：用于识别 reload 往返窗口期内的新编辑。
  const appliedRef = useRef<CharacterDetail | null>(null)
  // 清空 depth_prompt 正文时记住用户上次设置的深度与角色，重新输入时恢复而非重置为 4 / system。
  const lastDepthPromptMeta = useRef<{ depth: number; role: 'system' | 'user' | 'assistant' }>({
    depth: 4,
    role: 'system',
  })
  if (detail?.depthPrompt) {
    lastDepthPromptMeta.current = {
      depth: detail.depthPrompt.depth,
      role: detail.depthPrompt.role,
    }
  }
  // 重读挂起或失败时仍用已知保存版本比较，不能把刚输入的正文误判为已保存。
  const baseline = loaded ?? appliedRef.current
  const baselineSnapshot = useMemo(() => (baseline === null ? null : editableCharacterSnapshot(baseline)), [baseline])
  const dirty = useMemo(
    () => draft !== null && (baselineSnapshot === null ? restored : editableCharacterSnapshot(draft) !== baselineSnapshot),
    [draft, baselineSnapshot, restored],
  )
  const guard = useDraftGuard(dirty, busy)
  const draftRef = useRef(draft)
  draftRef.current = draft
  useEffect(() => {
    if (!loaded) return
    // 首次 ready 仅提供比较基线；恢复的未保存正文必须保留。
    if (preserveRestored.current) { preserveRestored.current = false; appliedRef.current = loaded; return }
    // 保存后 reload 落地时，草稿若已偏离基线（往返窗口期内有新键入），不整体覆盖：
    // 覆盖会静默丢掉窗口期编辑并把 dirty 复位为 false；保留草稿让「未保存」提示继续可见。
    if (
      draftRef.current !== null
      && appliedRef.current !== null
      && editableCharacterSnapshot(draftRef.current) !== editableCharacterSnapshot(appliedRef.current)
    ) return
    appliedRef.current = loaded
    setDraft(loaded)
  }, [loaded, setDraft])

  const close = () => {
    if (pending.current) return
    guard.request(() => {
      setDraft(null)
      props.onClose()
    })
  }

  const set = (patch: Partial<CharacterDetail>) => {
    if (!pending.current) setDraft(detail ? { ...detail, ...patch } : detail)
  }
  const interactiveHtml = typeof detail?.extensions?.interactiveHtml === 'string' ? (detail.extensions.interactiveHtml as string) : null
  const currentBoundLorebooks = detail?.boundLorebookIds ?? []
  const missingBoundLorebooks = useMemo(
    () => lorebooksLoader.state.status === 'ready'
      ? currentBoundLorebooks.filter((id) => !libraryLorebooks.includes(id))
      : [],
    [lorebooksLoader.state.status, currentBoundLorebooks, libraryLorebooks],
  )
  const customCssText = detail?.customCss ?? ''
  const customCssBytes = useMemo(() => new TextEncoder().encode(customCssText).byteLength, [customCssText])
  const customCssLimitKiB = Math.floor(MAX_CARD_CUSTOM_CSS_BYTES / 1024)

  const openEmbeddedLorebook = async () => {
    if (!detail || pending.current) return
    if (!detail.hasCharacterBook) {
      setEmbeddedEditor({ name: detail.name || cardId, entries: [], revision: undefined })
      return
    }
    pending.current = true
    try {
      await runAsync(setBusy, setError, async () => {
        const r = await remote.getCharacterLorebook({ cardId })
        if (!alive.current) return
        if (!r.ok) { setError(r.error.message); return }
        setEmbeddedEditor({
          name: r.value.name,
          revision: r.value.revision,
          entries: parseLorebook(r.value.json, { source: 'character', sourceRef: cardId }),
        })
      })
    } finally {
      pending.current = false
    }
  }

  const save = async () => {
    if (!detail || pending.current) return
    // 旧版恢复草稿没有基线版本，不能拿刚读取的版本替它授权覆盖。
    if (!detail.revision) { setError(t('characters.detail.missingRevision')); return }
    if (!detail.name.trim()) {
      setError(t('characters.detail.nameRequired'))
      return
    }
    const rawCss = (detail.customCss ?? '').replace(/^\uFEFF/, '')
    const normalizedCss = rawCss.trim() ? rawCss : ''
    if (new TextEncoder().encode(normalizedCss).byteLength > MAX_CARD_CUSTOM_CSS_BYTES) {
      setError(t('characters.detail.customCssTooLarge', { limit: customCssLimitKiB }))
      return
    }
    const normalizedGreetings = detail.alternateGreetings.map((s) => s.trim()).filter(Boolean)
    const normalizedBoundLorebooks = [...new Set((detail.boundLorebookIds ?? []).map((id) => id.trim()).filter(Boolean))]
    const sentSnapshot = editableCharacterSnapshot(detail)
    pending.current = true
    try {
      await runAsync(setBusy, setError, async () => {
        const r = await remote.saveCharacter({
          cardId,
          expectedRevision: detail.revision,
          name: detail.name,
          description: detail.description,
          personality: detail.personality,
          scenario: detail.scenario,
          firstMes: detail.firstMes,
          alternateGreetings: normalizedGreetings,
          mesExample: detail.mesExample,
          systemPrompt: detail.systemPrompt,
          postHistoryInstructions: detail.postHistoryInstructions,
          creatorNotes: detail.creatorNotes,
          creator: detail.creator,
          characterVersion: detail.characterVersion,
          tags: detail.tags,
          boundLorebookIds: normalizedBoundLorebooks,
          customCss: normalizedCss,
          depthPrompt: detail.depthPrompt ?? null,
        })
        const err = errOf(r)
        if (err) { setError(err); invalidateCharacter(cardId) }
        else if (r.ok) {
          // 保存回执推进版本并结束恢复态；若未出现往返期新键入，同步已裁剪字段，避免误报未保存。
          const revision = r.value.revision
          preserveRestored.current = false
          appliedRef.current = {
            ...detail,
            revision,
            alternateGreetings: normalizedGreetings,
            boundLorebookIds: normalizedBoundLorebooks,
            customCss: normalizedCss,
          }
          setDraft((current) => {
            if (!current) return current
            if (editableCharacterSnapshot(current) === sentSnapshot) {
              return {
                ...current,
                revision,
                alternateGreetings: normalizedGreetings,
                boundLorebookIds: normalizedBoundLorebooks,
                customCss: normalizedCss,
              }
            }
            return { ...current, revision }
          })
          toast.show(t('characters.detail.saved', { name: detail.name }))
          // 先失效详情/头像缓存再 reload，否则详情弹窗与聊天气泡继续吃旧值。
          notifyCharacterChanged(cardId)
          reload()
          props.onSaved()
        }
      })
    } finally {
      pending.current = false
    }
  }

  const exportCard = async (kind: 'json' | 'png') => {
    if (pending.current) return
    pending.current = true
    try {
      await runAsync(setBusy, setError, async () => {
        const r = await remote.exportCharacter({ cardId })
        if (!alive.current) return
        if (!r.ok) {
          setError(r.error.message)
          return
        }
        if (kind === 'json') downloadJson(`${r.value.name}.json`, r.value.json)
        else downloadBase64(`${r.value.name}.png`, r.value.pngBase64, 'image/png')
        toast.show(t('characters.detail.exported', { kind: kind.toUpperCase() }))
      })
    } finally {
      pending.current = false
    }
  }

  return (
    <Dialog open width="xl" title={t('characters.detail.title', { name: detail?.name ?? cardId })} onClose={close}
      footer={detail ? <div className="dsh-tavern-ui dsh-tavern-footActions">
        <span className="dsh-tavern-muted" role="status">{dirty ? t('draft.unsaved') : ''}</span>
        <span className="dsh-tavern-footSpacer" />
        <Btn size="md" disabled={busy} onClick={close}>{t('action.close')}</Btn>
        <Btn primary size="md" disabled={busy || !dirty} onClick={() => void save()}>{t(busy ? 'draft.saving' : 'action.save')}</Btn>
      </div> : undefined}>
      {toast.node}
      {guard.confirmation}
      {state.status === 'loading' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Skeleton height={48} />
          <Skeleton height={14} width="60%" />
          <Skeleton height={90} />
        </div>
      )}
      {state.status === 'error' && <div>
        <Err message={state.message} />
        <Btn disabled={busy} onClick={() => { invalidateCharacter(cardId); reload() }}>{t('action.retry')}</Btn>
      </div>}
      {detail && (
        <fieldset disabled={busy} className="dsh-tavern-editorFields dsh-tavern-dialogStack" style={{ fontSize: 13 }}>
          <div className="dsh-tavern-panelCard" style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <CardAvatar remote={remote} cardId={cardId} name={detail.name} size={52} enabled={detail.hasAvatar !== false} />
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <Field label={t('characters.detail.displayName')}>
                <input className="dsh-tavern-input" style={{ width: '100%' }} value={detail.name} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Muted>
                {detail.spec} · v{detail.characterVersion || '?'} · {detail.creator || t('characters.detail.unknownCreator')}
                {detail.hasCharacterBook
                  ? ` · ${detail.characterBookName ? t('characters.card.embeddedBookNamed', { name: detail.characterBookName }) : t('characters.card.embeddedBook')}`
                  : ''}
              </Muted>
            </div>
          </div>
          <div className="dsh-tavern-panelCard">
            <div className="dsh-tavern-groupHead">{t('characters.detail.groupPersona')}</div>
            <LabeledArea label={t('characters.detail.description')} minHeight={88} value={detail.description} onChange={(v) => set({ description: v })} />
            <LabeledArea label={t('characters.detail.personality')} value={detail.personality} onChange={(v) => set({ personality: v })} />
            <LabeledArea label={t('characters.detail.scenario')} value={detail.scenario} onChange={(v) => set({ scenario: v })} />
          </div>

          <div className="dsh-tavern-panelCard">
            <div className="dsh-tavern-groupHead">{t('characters.detail.groupGreetings')}</div>
            <LabeledArea label={t('characters.detail.greeting')} minHeight={88} value={detail.firstMes} onChange={(v) => set({ firstMes: v })} />
            <div className="dsh-tavern-field">
              <span className="dsh-tavern-fieldLabel">{t('characters.detail.altGreetings')}</span>
              {detail.alternateGreetings.map((greeting, index) => <div key={index} className="dsh-tavern-greetingEntry">
                <label className="dsh-tavern-field">
                  <span className="dsh-tavern-fieldLabel">{t('characters.detail.greetingNumber', { index: index + 1 })}</span>
                  <textarea className="dsh-tavern-input dsh-tavern-textarea" value={greeting} disabled={busy}
                    onChange={(e) => set({ alternateGreetings: detail.alternateGreetings.map((text, i) => i === index ? e.target.value : text) })} />
                </label>
                <Btn disabled={busy} onClick={() => set({ alternateGreetings: detail.alternateGreetings.filter((_, i) => i !== index) })}>{t('action.delete')}</Btn>
              </div>)}
              <Btn disabled={busy} onClick={() => set({ alternateGreetings: [...detail.alternateGreetings, ''] })}>{t('characters.detail.addGreeting')}</Btn>
            </div>
            <LabeledArea label={t('characters.detail.mesExample')} value={detail.mesExample} onChange={(v) => set({ mesExample: v })} />
          </div>

          <div className="dsh-tavern-panelCard">
            <div className="dsh-tavern-groupHead">{t('characters.detail.groupAdvanced')}</div>
            <LabeledArea label={t('characters.detail.systemPrompt')} value={detail.systemPrompt} onChange={(v) => set({ systemPrompt: v })} />
            <LabeledArea label={t('characters.detail.postHistory')} value={detail.postHistoryInstructions} onChange={(v) => set({ postHistoryInstructions: v })} />
            <Field label={t('characters.detail.depthPrompt')}>
              <textarea
                className="dsh-tavern-input dsh-tavern-textarea"
                style={{ minHeight: 64 }}
                value={detail.depthPrompt?.prompt ?? ''}
                onChange={(e) =>
                  set({
                    depthPrompt: e.target.value.trim()
                      ? {
                          prompt: e.target.value,
                          depth: detail.depthPrompt?.depth ?? lastDepthPromptMeta.current.depth,
                          role: detail.depthPrompt?.role ?? lastDepthPromptMeta.current.role,
                        }
                      : null,
                  })
                }
              />
              {detail.depthPrompt ? (
                <div className="dsh-tavern-fieldRow" style={{ marginTop: 6 }}>
                  <Field label={t('characters.detail.depth')}>
                    <NumInput
                      width="100%"
                      style={{ height: 36 }}
                      value={detail.depthPrompt.depth}
                      onChange={(depth) => {
                        const nextDepth = Math.max(0, Math.round(depth))
                        lastDepthPromptMeta.current = { ...lastDepthPromptMeta.current, depth: nextDepth }
                        set({ depthPrompt: { ...detail.depthPrompt!, depth: nextDepth } })
                      }}
                    />
                  </Field>
                  <Field label={t('characters.detail.role')}>
                    <Select
                      value={detail.depthPrompt.role}
                      onChange={(role) => {
                        const nextRole = role as 'system' | 'user' | 'assistant'
                        lastDepthPromptMeta.current = { ...lastDepthPromptMeta.current, role: nextRole }
                        set({ depthPrompt: { ...detail.depthPrompt!, role: nextRole } })
                      }}
                      options={[
                        { value: 'system', label: 'system' },
                        { value: 'user', label: 'user' },
                        { value: 'assistant', label: 'assistant' },
                      ]}
                    />
                  </Field>
                </div>
              ) : null}
            </Field>
          </div>

          <div className="dsh-tavern-panelCard">
            <div className="dsh-tavern-groupHead">{t('characters.detail.groupLorebooks')}</div>
            <Field label={t('characters.detail.embeddedBookLabel')}>
              <div className="dsh-tavern-row" style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <Muted>
                  {detail.hasCharacterBook
                    ? t('characters.detail.embeddedBookSummary', {
                        name: detail.characterBookName || detail.name,
                        count: detail.characterBookEntryCount,
                      })
                    : t('characters.detail.embeddedBookNone')}
                </Muted>
                {typeof remote.saveCharacterLorebook === 'function' && (
                  <Btn disabled={busy} onClick={() => void openEmbeddedLorebook()}>
                    {t(detail.hasCharacterBook ? 'characters.detail.editEmbeddedBook' : 'characters.detail.createEmbeddedBook')}
                  </Btn>
                )}
              </div>
            </Field>
            <Field label={t('characters.detail.boundBooksLabel')}>
              <Muted>{t('characters.detail.boundBooksHint')}</Muted>
              {lorebooksLoader.state.status === 'loading' ? (
                <Skeleton height={32} />
              ) : libraryLorebooks.length === 0 ? (
                <Muted>{t('characters.detail.boundBooksEmpty')}</Muted>
              ) : (
                <CheckChips
                  ariaLabel={t('characters.detail.boundBooksLabel')}
                  disabled={busy}
                  options={libraryLorebooks.map((name) => ({ value: name, label: name }))}
                  selected={currentBoundLorebooks.filter((id) => libraryLorebooks.includes(id))}
                  onChange={(selected) => set({ boundLorebookIds: [...selected, ...missingBoundLorebooks] })}
                />
              )}
              {missingBoundLorebooks.length > 0 && (
                <div className="dsh-tavern-row" style={{ alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6 }}>
                  <Muted>{t('characters.detail.boundBooksMissing', { names: missingBoundLorebooks.join('、') })}</Muted>
                  <Btn
                    disabled={busy}
                    onClick={() => set({ boundLorebookIds: currentBoundLorebooks.filter((id) => !missingBoundLorebooks.includes(id)) })}
                  >
                    {t('characters.detail.boundBooksClearMissing')}
                  </Btn>
                </div>
              )}
            </Field>
          </div>

          <div className="dsh-tavern-panelCard">
            <div className="dsh-tavern-groupHead">{t('characters.detail.groupCss')}</div>
            <Field label={t('characters.detail.customCss')}>
              <Muted>{t('characters.detail.customCssHint')}</Muted>
              <textarea
                className="dsh-tavern-input dsh-tavern-textarea"
                style={{ minHeight: 132, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12 }}
                spellCheck={false}
                placeholder={t('characters.detail.customCssPlaceholder')}
                value={customCssText}
                onChange={(e) => set({ customCss: e.target.value })}
              />
              <span
                className="dsh-tavern-muted"
                style={customCssBytes > MAX_CARD_CUSTOM_CSS_BYTES ? { color: 'var(--dsw-alias-state-error-primary, #ec1313)' } : undefined}
              >
                {t('characters.detail.customCssUsage', { used: (customCssBytes / 1024).toFixed(1), limit: customCssLimitKiB })}
              </span>
            </Field>
          </div>

          <div className="dsh-tavern-panelCard">
            <div className="dsh-tavern-groupHead">{t('characters.detail.groupMetadata')}</div>
            <LabeledArea label={t('characters.detail.creatorNotes')} value={detail.creatorNotes} onChange={(v) => set({ creatorNotes: v })} />
            <div className="dsh-tavern-fieldRow">
              <Field label={t('characters.detail.creator')}>
                <input className="dsh-tavern-input" value={detail.creator} onChange={(e) => set({ creator: e.target.value })} />
              </Field>
              <Field label={t('characters.detail.version')}>
                <input className="dsh-tavern-input" value={detail.characterVersion} onChange={(e) => set({ characterVersion: e.target.value })} />
              </Field>
            </div>
            <Field label={t('characters.detail.tags')}>
              <ListInput style={{ width: '100%' }} value={detail.tags} onChange={(tags) => set({ tags })} />
            </Field>
          </div>
          <Err message={error} />
          <div className="dsh-tavern-footActions" style={{ marginTop: 2 }}>
            <IconBtn label={t('characters.detail.exportPng')} disabled={busy} onClick={() => void exportCard('png')}>
              <IconDownloadOutlineMedium />
            </IconBtn>
            {interactiveHtml !== null && <Btn size="md" onClick={() => setCardOpen(true)}>{t('interactive.open')}</Btn>}
            <span className="dsh-tavern-footSpacer" />
            <Btn size="md" disabled={busy} onClick={() => void exportCard('json')}>{t('characters.detail.exportJson')}</Btn>
          </div>
        </fieldset>
      )}
      {cardOpen && interactiveHtml !== null && (
        <Dialog open width="lg" layer="sub" title={t('characters.detail.interactiveTitle', { name: detail?.name ?? '' })} onClose={() => setCardOpen(false)}>
          <CharacterInteractivePreview
            html={interactiveHtml}
            customCss={detail?.customCss}
            firstMes={detail?.firstMes ?? ''}
            alternateGreetings={detail?.alternateGreetings ?? []}
            name={detail?.name}
            macroName={detail?.characterName ?? detail?.name}
            title={t('characters.detail.interactiveFrame')}
          />
        </Dialog>
      )}
      {embeddedEditor && (
        <Dialog
          open
          width="xl"
          layer="sub"
          title={embeddedEditor.name}
          onClose={() => setEmbeddedEditor(null)}
        >
          <LorebookEditor
            remote={remote}
            target={{ kind: 'character', cardId, name: embeddedEditor.name }}
            entries={embeddedEditor.entries}
            revision={embeddedEditor.revision}
            onClose={() => setEmbeddedEditor(null)}
            onSaved={(savedEntries, nextRevision) => {
              notifyCharacterChanged(cardId)
              setEmbeddedEditor((prev) => prev ? { ...prev, entries: savedEntries, revision: nextRevision ?? prev.revision } : null)
              toast.show(t('characters.detail.embeddedBookSaved', { name: detail?.name ?? cardId }))
              reload()
              props.onSaved()
            }}
            save={(json, expectedRevision) => remote.saveCharacterLorebook({ cardId, json, expectedRevision })}
          />
        </Dialog>
      )}
    </Dialog>
  )
}

/** 详情页只读交互卡预览：缓存 srcDoc 并在宿主切换明暗主题时实时同步 `setColorScheme`。 */
export function CharacterInteractivePreview(props: {
  html: string
  customCss?: string
  firstMes: string
  alternateGreetings: string[]
  name?: string
  macroName?: string
  title: string
}) {
  const t = useT()
  const locale = getTavernLocale()
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const retiredRuntimes = useRef(new Set<string>())
  const greetingsKey = useMemo(() => JSON.stringify([props.firstMes, props.alternateGreetings]), [props.firstMes, props.alternateGreetings])
  const srcDoc = useMemo(() => buildCardSrcDoc(props.html, {
    greetings: cardGreetingVariants(props.firstMes, props.alternateGreetings),
    greetingIndex: 0,
    colorScheme: readHostColorScheme(),
    customCss: props.customCss,
    helperContext: { name: props.name, macroName: props.macroName, canSwipe: false },
    helperLabels: { diagnostics: t('speech.helperMessages'), unsupported: t('speech.helperUnsupported') },
    variableStyles: CARD_VARIABLE_STYLES,
    variableLabels: cardVariableLabels(t, t('speech.cardDataNote')),
  }), [props.html, props.customCss, greetingsKey, props.name, props.macroName, locale])

  useLayoutEffect(() => {
    let active = true
    const send = (message: Record<string, unknown>) => {
      if (active) iframeRef.current?.contentWindow?.postMessage(message, '*')
    }
    const eventEndpoint = attachCardBridgeRuntime(send, retiredRuntimes.current)
    let lastSentScheme: 'light' | 'dark' | undefined
    const syncColorScheme = (colorScheme = readHostColorScheme()) => {
      const runtimeId = eventEndpoint.runtimeId()
      if (!runtimeId || !colorScheme || colorScheme === lastSentScheme) return
      lastSentScheme = colorScheme
      eventEndpoint.post({ action: 'setColorScheme', colorScheme })
    }
    const stopTheme = subscribeHostColorScheme((scheme) => syncColorScheme(scheme))
    const onMsg = (e: MessageEvent) => {
      if (!iframeRef.current || e.source !== iframeRef.current.contentWindow) return
      const value: unknown = e.data
      if (helperRecord(value) && value.source === 'dsh-tavern-card' && typeof value.action === 'string' && value.action.startsWith('helperEvent')) {
        if (value.action === 'helperEventConnect' || value.action === 'helperEventDisconnect') {
          const before = eventEndpoint.runtimeId()
          eventEndpoint.receive(value)
          if (before !== eventEndpoint.runtimeId()) {
            lastSentScheme = undefined
            syncColorScheme()
          }
          return
        }
        if (eventEndpoint.matchesRuntime(value.runtimeId)) eventEndpoint.receive(value)
      }
    }
    const unsubscribe = subscribeWindowMessage(iframeRef.current?.contentWindow, onMsg)
    return () => {
      active = false
      stopTheme()
      eventEndpoint.dispose()
      unsubscribe()
    }
  }, [srcDoc])

  return (
    <iframe
      ref={iframeRef}
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      title={props.title}
      style={{ colorScheme: 'inherit', width: '100%', height: '60vh', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.25))', borderRadius: 16, background: 'var(--dsw-alias-bg-base, #111)' }}
    />
  )
}

export function CharactersSection(props: { remote: TavernRemote }) {
  return <PersistentEditor remote={props.remote} scope="characters"><CharactersSectionContent {...props} /></PersistentEditor>
}

/** 永久删除确认框正文：无绑定剧情随卡删除；仍有绑定或损坏绑定时展示细项并开放受二次确认保护的强制删除入口。 */
function CharacterDeletePlanView(props: {
  state: LoadState<CharacterDeletePlan>
  busy: boolean
  onRetry: () => void
  onRequestForceDelete?: () => void
}) {
  const t = useT()
  if (props.state.status === 'loading' || props.state.status === 'idle') return <Skeleton height={40} />
  if (props.state.status === 'error') {
    return <><Err message={props.state.message} /><Btn disabled={props.busy} onClick={props.onRetry}>{t('action.retry')}</Btn></>
  }
  const plan = props.state.value
  const openFloors = plan.openFloorSessionCount ?? 0
  const blocked = plan.boundSessionCount > 0 || plan.corruptBindingCount > 0 || openFloors > 0
  if (!blocked && plan.stories.length === 0) return null
  return (
    <div className="dsh-tavern-compatibility">
      {plan.boundSessionCount > 0 && <p className="dsh-tavern-compatibilityNote">{t('characters.deletePermanently.blocked', { count: plan.boundSessionCount })}</p>}
      {(plan.orphanSessionCount ?? 0) > 0 && <p className="dsh-tavern-compatibilityNote">{t('characters.deletePermanently.orphanSessions', { count: plan.orphanSessionCount! })}</p>}
      {(plan.archivedSessionCount ?? 0) > 0 && <p className="dsh-tavern-compatibilityNote">{t('characters.deletePermanently.archivedSessions', { count: plan.archivedSessionCount! })}</p>}
      {(plan.activeSessionCount ?? 0) > 0 && <p className="dsh-tavern-compatibilityNote">{t('characters.deletePermanently.activeSessions', { count: plan.activeSessionCount! })}</p>}
      {openFloors > 0 && <p className="dsh-tavern-compatibilityNote">{t('characters.deletePermanently.openFloors', { count: openFloors })}</p>}
      {plan.corruptBindingCount > 0 && <p className="dsh-tavern-compatibilityNote">{t('characters.deletePermanently.corrupt', { count: plan.corruptBindingCount })}</p>}
      {!blocked && <p className="dsh-tavern-compatibilityNote">{t('characters.deletePermanently.orphanStories', { count: plan.stories.length })}</p>}
      {plan.stories.length > 0 && (
        <ul>
          {plan.stories.map((story) => (
            <li key={story.id}>
              <span>{t(story.bound ? 'characters.deletePermanently.storyBound' : 'characters.deletePermanently.story', { date: new Date(story.createdAt).toLocaleString() })}</span>
              <small>{story.sessionId}</small>
            </li>
          ))}
        </ul>
      )}
      {blocked && openFloors === 0 && props.onRequestForceDelete && (
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <p className="dsh-tavern-compatibilityNote">{t('characters.deletePermanently.forceHint')}</p>
          <div>
            <Btn danger disabled={props.busy} onClick={props.onRequestForceDelete}>
              {t('characters.deletePermanently.forceAction')}
            </Btn>
          </div>
        </div>
      )}
    </div>
  )
}

function CharactersSectionContent(props: { remote: TavernRemote }) {
  const { remote } = props
  const t = useT()
  const [collection, setCollection] = useState<'active' | 'archived'>('active')
  const { state, reload } = useLoader(
    () => collection === 'active' ? remote.listCharacters({}) : remote.listArchivedCharacters({}),
    [collection],
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [detailId, setDetailId] = useDraftState<string | null>('characters:detailId', null)
  const [pending, setPending] = useState<{ name: string; dataBase64: string; preview: CharacterInspect } | null>(null)
  const [toDelete, setToDelete] = useState<CharacterSummary | null>(null)
  const [confirmForceDelete, setConfirmForceDelete] = useState(false)
  // 永久删除前的预检：列出全部剧情及绑定状态，确认时只提交用户看到的剧情 ID。
  const deletePlan = useLoader(() => remote.getCharacterDeletePlan({ cardId: toDelete?.cardId ?? '' }), [toDelete?.cardId], toDelete !== null)
  const deleteReady = deletePlan.state.status === 'ready'
    && deletePlan.state.value.boundSessionCount === 0
    && deletePlan.state.value.corruptBindingCount === 0
    && (deletePlan.state.value.openFloorSessionCount ?? 0) === 0
  const [creating, setCreating] = useDraftState('characters:creating', false)
  const [newName, setNewName] = useDraftState('characters:newName', '')
  const operationPending = useRef(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(CHARACTERS_PAGE_SIZE)
  const toast = useToast()
  const createGuard = useDraftGuard(creating && !!newName.trim(), busy)
  /** 预检与写操作共用同步屏障，防止确认连点、重选文件或其它操作提前解除 busy。 */
  const perform = async (operation: () => Promise<void>, failure = setError, onError?: (message: string) => void) => {
    if (operationPending.current) return
    operationPending.current = true
    try { await runAsync(setBusy, failure, operation, onError) } finally { operationPending.current = false }
  }
  const closeCreate = () => {
    if (operationPending.current) return
    createGuard.request(() => {
      setCreating(false)
      setNewName('')
      setCreateError(null)
    })
  }

  /** 创建回调在 React 更新前也必须互斥；等待时保留弹窗和输入，失败反馈留在弹窗内。 */
  const createCharacter = async () => {
    const name = newName.trim()
    if (!name || operationPending.current) return
    await perform(async () => {
      const result = await remote.createCharacter({ name })
      if (!result.ok) { setCreateError(result.error.message); return }
      toast.show(t('characters.created', { name: result.value.name }))
      setCreating(false)
      setNewName('')
      reload()
      setDetailId(result.value.cardId)
    }, setCreateError)
  }

  const doImport = async (name: string, dataBase64: string, importWorldBook: boolean) => {
    await perform(async () => {
      const r = await remote.importCharacter({ name, dataBase64, importWorldBook })
      const err = errOf(r)
      if (err) setError(err)
      else {
        setPending(null)
        toast.show(t(importWorldBook ? 'characters.importedWithBook' : 'characters.imported'))
        reload()
      }
    })
  }

  const onImportFile = async (file: File) => {
    await perform(async () => {
      if (file.size === 0) {
        throw new Error(t('characters.fileEmpty'))
      }
      const isPng = /\.png$/i.test(file.name)
      if (isPng && file.size > MAX_CARD_PNG_BYTES) {
        throw new Error(t('characters.pngFileTooLarge', { limit: MAX_CARD_PNG_BYTES / 1024 / 1024 }))
      }
      if (!isPng && file.size > MAX_CARD_JSON_BYTES) {
        throw new Error(t('characters.jsonFileTooLarge', { limit: MAX_CARD_JSON_BYTES / 1024 / 1024 }))
      }
      const dataBase64 = await fileToBase64(file)
      const inspected = await remote.inspectCharacter({ name: file.name, dataBase64 })
      if (!inspected.ok) {
        setError(inspected.error.message)
        return
      }
      setPending({ name: file.name, dataBase64, preview: inspected.value })
    })
  }

  // 写入失败可能只是回执丢失，也可能是另一窗口改了收纳状态；重读列表恢复真实状态，保留错误供重试判断。
  const refreshAfterError = (message: string) => {
    setError(message)
    reload()
  }

  const onDelete = async (force = false) => {
    if (!toDelete) return
    const failed = (message: string) => {
      // 引用保护和传输失败都关闭确认框，避免正文错误被模态框遮住。
      setConfirmForceDelete(false)
      setToDelete(null)
      refreshAfterError(message)
    }
    await perform(async () => {
      const plan = deletePlan.state.status === 'ready' ? deletePlan.state.value : null
      const r = await remote.deleteCharacter({
        cardId: toDelete.cardId,
        discardStoryIds: plan ? plan.stories.map((story) => story.id) : [],
        ...(force ? { force: true } : {}),
      })
      const err = errOf(r)
      if (err) failed(err)
      else {
        const cleared = r.ok ? (r.value.clearedBindingCount ?? 0) : 0
        const salvaged = r.ok ? r.value.salvagedLorebook : null
        toast.show(
          force && cleared > 0
            ? salvaged
              ? t('characters.deletedClearedSalvaged', { name: toDelete.name, count: cleared, book: salvaged })
              : t('characters.deletedCleared', { name: toDelete.name, count: cleared })
            : salvaged
              ? t('characters.deletedSalvaged', { name: toDelete.name, book: salvaged })
              : t('characters.deleted', { name: toDelete.name }),
        )
        invalidateCharacter(toDelete.cardId)
        notifyAllSessionBindingsChanged()
        setConfirmForceDelete(false)
        setToDelete(null)
        reload()
      }
    }, setError, failed)
  }

  const onArchive = async (item: CharacterSummary) => {
    await perform(async () => {
      const r = await remote.archiveCharacter({ cardId: item.cardId })
      const err = errOf(r)
      if (err) refreshAfterError(err)
      else {
        toast.show(t('characters.archived', { name: item.name }))
        if (detailId === item.cardId) setDetailId(null)
        reload()
      }
    }, setError, refreshAfterError)
  }

  const onRestore = async (item: CharacterSummary) => {
    await perform(async () => {
      const r = await remote.restoreCharacter({ cardId: item.cardId })
      const err = errOf(r)
      if (err) refreshAfterError(err)
      else {
        toast.show(t('characters.restored', { name: item.name }))
        reload()
      }
    }, setError, refreshAfterError)
  }

  const items = state.status === 'ready' ? state.value.items : []
  // 卡多或已有搜索内容时显示搜索框；删卡与刷新不能隐藏仍生效的筛选。
  const q = query.trim().toLowerCase()
  const filtered = useMemo(() => filterCharacters(items, query), [items, query])
  return (
    <Section title={t('section.characters')} description={t('characters.section.desc')}>
      {toast.node}
      {createGuard.confirmation}
      <Tabs
        value={collection}
        label={t('characters.collectionLabel')}
        onChange={(value) => {
          if (operationPending.current) return
          setCollection(value as 'active' | 'archived')
          setLimit(CHARACTERS_PAGE_SIZE)
          setError(null)
          setConfirmForceDelete(false)
          setToDelete(null)
        }}
        items={[
          { id: 'active', label: t('characters.collection.active') },
          { id: 'archived', label: t('characters.collection.archived') },
        ]}
      />
      <div className="dsh-tavern-toolbar">
        {collection === 'active' && <>
          <FileBtn accept=".png,.json" disabled={busy} onFile={(file) => void onImportFile(file)}>
            {t('characters.importFile')}
          </FileBtn>
          <Btn size="md" disabled={busy} onClick={() => { if (!operationPending.current) { setCreateError(null); setCreating(true) } }}>{t('characters.newCard')}</Btn>
        </>}
        <Btn size="md" onClick={reload} disabled={busy}>{t('action.refresh')}</Btn>
        {(items.length >= 5 || query !== '') && (
          <SearchInput
            label={t('characters.searchLabel')}
            value={query}
            onChange={(value) => { setQuery(value); setLimit(CHARACTERS_PAGE_SIZE) }}
            placeholder={t('characters.searchPlaceholder')}
            width={220}
          />
        )}
      </div>
      {state.status === 'loading' && (
        <div className="dsh-tavern-charGrid">
          <Skeleton height={198} radius={18} />
          <Skeleton height={198} radius={18} />
          <Skeleton height={198} radius={18} />
        </div>
      )}
      {state.status === 'error' && <Err message={state.message} />}
      <Err message={error} />
      {items.length === 0 && state.status === 'ready' && (
        <div className="dsh-tavern-empty">
          <div className="dsh-tavern-emptyIcon">
            {collection === 'active' ? <IconUserOutlineMedium size={32} /> : <IconArchiveOutlineMedium size={32} />}
          </div>
          <div className="dsh-tavern-emptyTitle">{t(collection === 'active' ? 'hero.noCharacters' : 'characters.archive.emptyTitle')}</div>
          <div className="dsh-tavern-emptyDesc">{t(collection === 'active' ? 'characters.emptyDesc' : 'characters.archive.emptyDesc')}</div>
        </div>
      )}
      {items.length > 0 && q !== '' && filtered.length === 0 && state.status === 'ready' && (
        <SearchEmpty what={t('characters.what')} query={query.trim()} onClear={() => { setQuery(''); setLimit(CHARACTERS_PAGE_SIZE) }} />
      )}
      <div className="dsh-tavern-charGrid">
        {filtered.slice(0, limit).map((item) => (
          <CharacterCard key={item.cardId} remote={remote} item={item} busy={busy} archived={collection === 'archived'}
            onOpen={collection === 'active' ? id => { if (!operationPending.current) setDetailId(id) } : undefined} onArchive={(card) => void onArchive(card)}
            onRestore={(card) => void onRestore(card)} onDelete={item => { if (!operationPending.current) { setConfirmForceDelete(false); setToDelete(item) } }} />
        ))}
      </div>
      {filtered.length > limit && (
        <div style={{ marginTop: 12 }}>
          <Btn disabled={busy} onClick={() => setLimit((current) => current + CHARACTERS_PAGE_SIZE)}>{t('hero.picker.more')}</Btn>
        </div>
      )}
      {detailId && (
        <CharacterDetailDialog
          key={detailId}
          remote={remote}
          cardId={detailId}
          onClose={() => setDetailId(null)}
          onSaved={reload}
        />
      )}
      {pending && (
        <Dialog
          open
          title={t('characters.importPreview.title')}
          description={
            !pending.preview.hasCharacterBook
              ? t('characters.importPreview.desc', { name: pending.preview.name })
              : pending.preview.characterBookName
              ? t('characters.importBook.descNamed', { name: pending.preview.name, book: pending.preview.characterBookName, count: pending.preview.entryCount })
              : t('characters.importBook.desc', { name: pending.preview.name, count: pending.preview.entryCount })
          }
          onClose={() => { if (!operationPending.current) { setPending(null); setError(null) } }}
          footer={
            <div className="dsh-tavern-importFooter">
              {pending.preview.hasCharacterBook && (
                <p className="dsh-tavern-compatibilityNote">
                  {t('characters.importBook.skipNote')}
                </p>
              )}
              <div className="dsh-tavern-modalActions">
                <Button type="button" variant="outline" size="md" disabled={busy} onClick={() => { if (!operationPending.current) { setPending(null); setError(null) } }}>
                  {t('action.cancel')}
                </Button>
                {pending.preview.hasCharacterBook && <Button type="button" variant="outline" size="md" disabled={busy} onClick={() => void doImport(pending.name, pending.dataBase64, false)}>
                  {t('characters.importBook.skip')}
                </Button>}
                <Button type="button" variant="primary" size="md" disabled={busy} onClick={() => void doImport(pending.name, pending.dataBase64, pending.preview.hasCharacterBook)}>
                  {t(pending.preview.hasCharacterBook ? 'characters.importBook.import' : 'characters.importPreview.import')}
                </Button>
              </div>
            </div>
          }
        >
          <Err message={error} />
          <section className="dsh-tavern-compatibility" aria-label={t('characters.compatibility.title')}>
            <p className="dsh-tavern-compatibilityNote">{t('characters.compatibility.note')}</p>
            {(['unsupported', 'review', 'supported'] as const).map(status => {
              const findings = pending.preview.compatibility.findings.filter(item => item.status === status)
              return findings.length > 0 && <div key={status} className={`dsh-tavern-compatGroup is-${status}`}>
                <h3 className="dsh-tavern-compatHeading">
                  <span className={`dsh-tavern-compatBadge is-${status}`}>{t(COMPATIBILITY_STATUS_KEYS[status])}</span>
                  <span className="dsh-tavern-compatCount">{findings.length}</span>
                </h3>
                <ul>{findings.map(item => {
                  const meta = Object.hasOwn(COMPATIBILITY_KEYS, item.code) ? COMPATIBILITY_KEYS[item.code] : undefined
                  return <li key={item.code}>
                    <strong>{meta ? t(meta.title) : item.code}</strong>
                    <span>{meta ? t(meta.desc) : ''}</span>
                    <small>{t('characters.compatibility.locations', { count: item.count, locations: item.locations.join(', ') })}</small>
                  </li>
                })}</ul>
              </div>
            })}
          </section>
        </Dialog>
      )}
      <ConfirmDialog
        open={toDelete !== null && !confirmForceDelete}
        title={t('characters.deletePermanently.title')}
        description={toDelete ? t('characters.deletePermanently.desc', { name: toDelete.name }) : ''}
        confirmLabel={t('characters.deletePermanently.confirm')}
        danger
        busy={busy}
        confirmDisabled={!deleteReady}
        onCancel={() => { if (!operationPending.current) { setConfirmForceDelete(false); setToDelete(null) } }}
        onConfirm={() => void onDelete(false)}
      >
        <CharacterDeletePlanView
          state={deletePlan.state}
          busy={busy}
          onRetry={deletePlan.reload}
          onRequestForceDelete={() => { if (!operationPending.current) setConfirmForceDelete(true) }}
        />
      </ConfirmDialog>
      <ConfirmDialog
        open={toDelete !== null && confirmForceDelete}
        title={t('characters.forceDelete.title')}
        description={toDelete
          ? t('characters.forceDelete.desc', {
              name: toDelete.name,
              bindings: deletePlan.state.status === 'ready' ? deletePlan.state.value.boundSessionCount : 0,
            })
          : ''}
        confirmLabel={t('characters.forceDelete.confirm')}
        danger
        busy={busy}
        onCancel={() => { if (!operationPending.current) setConfirmForceDelete(false) }}
        onConfirm={() => void onDelete(true)}
      >
        {deletePlan.state.status === 'ready' && ((deletePlan.state.value.activeSessionCount ?? 0) > 0 || deletePlan.state.value.corruptBindingCount > 0) ? (
          <div className="dsh-tavern-compatibility">
            {(deletePlan.state.value.activeSessionCount ?? 0) > 0 && (
              <p className="dsh-tavern-compatibilityNote">
                {t('characters.forceDelete.activeWarning', { count: deletePlan.state.value.activeSessionCount! })}
              </p>
            )}
            {deletePlan.state.value.corruptBindingCount > 0 && (
              <p className="dsh-tavern-compatibilityNote">
                {t('characters.forceDelete.corruptWarning', { count: deletePlan.state.value.corruptBindingCount })}
              </p>
            )}
          </div>
        ) : null}
      </ConfirmDialog>
      <Dialog
        open={creating}
        title={t('characters.create.title')}
        description={t('characters.create.desc')}
        onClose={closeCreate}
        footer={
          <div className="dsh-tavern-modalActions">
            <Btn size="md" disabled={busy} onClick={closeCreate}>{t('action.cancel')}</Btn>
            <Btn
              primary
              size="md"
              disabled={busy || !newName.trim()}
              onClick={() => { void createCharacter() }}
            >
              {t('characters.create.confirm')}
            </Btn>
          </div>
        }
      >
        <Err message={createError} />
        <Field label={t('characters.create.namePlaceholder')}>
          <input
            className="dsh-tavern-input"
            style={{ width: '100%', height: 36, borderRadius: 8, padding: '0 10px', fontSize: 13, boxSizing: 'border-box' }}
            disabled={busy}
            value={newName}
            placeholder={t('characters.create.namePlaceholder')}
            onChange={(e) => { if (!operationPending.current) setNewName(e.target.value) }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent?.isComposing && !busy && newName.trim()) {
                e.preventDefault?.()
                void createCharacter()
              }
            }}
          />
        </Field>
      </Dialog>
    </Section>
  )
}
