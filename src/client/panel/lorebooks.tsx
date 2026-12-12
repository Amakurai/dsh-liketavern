/**
 * 设置面板分区：世界书库与角色卡内嵌书。卡片网格展示，点开后按条目开关/编辑。
 * 卡片主区域使用原生按钮触发器（与操作按钮平级，避免嵌套可交互元素）；导入/保存等瞬时反馈走 useToast，上下文错误用 Err。
 */
import { describeError } from '../../core/guards.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { notifyCharacterChanged } from '../cache.js'
import { PersistentEditor, useDraftState } from '../draftPersistence.js'
import { useDraftGuard } from '../drafts.js'
import { IconDownloadOutlineMedium, IconEditOutlineMedium, IconFolderOpenOutlineMedium, IconTrashOutlineMedium, IconUserOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorldInfoEntry } from '../../core/types.js'
import { parseLorebook } from '../../core/lorebookFormat.js'
import { useT } from '../i18n.js'
import type { CharacterSummary, TavernRemote } from '../types.js'
import { Badge, Btn, CheckChips, ConfirmDialog, Dialog, Err, FileBtn, IconBtn, Muted, SearchEmpty, SearchInput, Section, Skeleton, downloadJson, errOf, readJsonFile, runAsync, useLoader, useToast } from '../util.js'
import { LorebookEditor, type LorebookTarget } from './lorebookEditor.js'

type Opened = { target: LorebookTarget; entries: WorldInfoEntry[]; revision?: string }

/** 按宿主连接缓存已知的独立世界书条目数（来自导入/新建/打开/保存），不额外增加列表加载时的 RPC。 */
const libraryEntryCounts = new WeakMap<TavernRemote, Map<string, number>>()
function countsFor(remote: TavernRemote): Map<string, number> {
  let map = libraryEntryCounts.get(remote)
  if (!map) { map = new Map(); libraryEntryCounts.set(remote, map) }
  return map
}

export function LorebooksSection(props: { remote: TavernRemote }) {
  return <PersistentEditor remote={props.remote} scope="lorebooks"><LorebooksSectionContent {...props} /></PersistentEditor>
}

function LorebooksSectionContent(props: { remote: TavernRemote }) {
  const { remote } = props
  const { state, reload } = useLoader(() => remote.listLorebooks({}), [remote])
  const chars = useLoader(() => remote.listCharacters({}), [remote])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [, setCountTick] = useState(0)
  const rememberLibraryCount = (name: string, count: number | null) => {
    const map = countsFor(remote)
    if (count === null) map.delete(name)
    else map.set(name, count)
    setCountTick((n) => n + 1)
  }
  const pending = useRef(false)
  const alive = useRef(true)
  const [opening, setOpening] = useState<string | null>(null)
  const openRequest = useRef(0)
  useEffect(() => { alive.current = true; return () => { alive.current = false; openRequest.current += 1 } }, [])
  const perform = async (operation: () => Promise<void>) => {
    if (pending.current) return
    pending.current = true
    try { await runAsync(setBusy, setError, operation) } finally { pending.current = false }
  }
  const [opened, setOpened] = useDraftState<Opened | null>('lorebooks:opened', null)
  const [toDelete, setToDelete] = useState<string | null>(null)
  const [toDeleteEmbedded, setToDeleteEmbedded] = useState<CharacterSummary | null>(null)
  const [bindingBook, setBindingBook] = useState<{ name: string; initialIds: string[]; selectedIds: string[] } | null>(null)
  const [bindQuery, setBindQuery] = useState('')
  const [bindError, setBindError] = useState<string | null>(null)
  const [creating, setCreating] = useDraftState('lorebooks:creating', false)
  const [newName, setNewName] = useDraftState('lorebooks:newName', '')
  const [createError, setCreateError] = useState<string | null>(null)
  const creatingPending = useRef(false)
  const toast = useToast()
  const t = useT()
  const createGuard = useDraftGuard(creating && !!newName.trim(), busy)
  const closeCreate = () => {
    if (creatingPending.current) return
    createGuard.request(() => {
      setCreating(false)
      setNewName('')
      setCreateError(null)
    })
  }

  const names = state.status === 'ready' ? state.value.items : []
  const charItems: CharacterSummary[] = chars.state.status === 'ready' ? chars.state.value.items : []
  const charBooks = charItems.filter((c) => c.hasCharacterBook)
  const boundCharsByBook = useMemo(() => {
    const map = new Map<string, CharacterSummary[]>()
    for (const ch of charItems) {
      for (const bookId of ch.boundLorebookIds ?? []) {
        const bucket = map.get(bookId)
        if (bucket) bucket.push(ch)
        else map.set(bookId, [ch])
      }
    }
    return map
  }, [charItems])
  // 关键词同时过滤「角色卡内嵌」与「世界书库」两组；书多到要滚动找时才出搜索框。
  const [query, setQuery] = useState('')
  const [charLimit, setCharLimit] = useState(40)
  const [libraryLimit, setLibraryLimit] = useState(40)
  const q = query.trim().toLowerCase()
  const matchBook = (label: string) => q === '' || label.toLowerCase().includes(q)
  const shownCharBooks = q === '' ? charBooks : charBooks.filter((c) => matchBook(c.characterBookName || c.name) || c.name.toLowerCase().includes(q))
  const shownNames = q === ''
    ? names
    : names.filter((name) => matchBook(name) || (boundCharsByBook.get(name)?.some((ch) => ch.name.toLowerCase().includes(q)) ?? false))
  const visibleCharBooks = shownCharBooks.slice(0, charLimit)
  const visibleNames = shownNames.slice(0, libraryLimit)
  const totalBooks = charBooks.length + names.length

  const openBindCharacters = (name: string) => {
    // 保存会覆盖整本书的角色选择，列表尚未加载时不能把已有绑定当成空列表。
    if (pending.current || chars.state.status !== 'ready') return
    const initialIds = (boundCharsByBook.get(name) ?? []).map((ch) => ch.cardId)
    setBindQuery('')
    setBindError(null)
    setBindingBook({ name, initialIds, selectedIds: [...initialIds] })
  }

  const saveBindCharacters = async () => {
    if (!bindingBook || pending.current) return
    const initialSet = new Set(bindingBook.initialIds)
    const selectedSet = new Set(bindingBook.selectedIds)
    const unchanged = initialSet.size === selectedSet.size && [...initialSet].every((id) => selectedSet.has(id))
    if (unchanged) {
      toast.show(t('lorebooks.bindUnchanged'))
      setBindingBook(null)
      return
    }
    pending.current = true
    try {
      await runAsync(setBusy, setBindError, async () => {
        const r = await remote.setLorebookCharacters({ name: bindingBook.name, cardIds: bindingBook.selectedIds })
        if (!alive.current) return
        if (!r.ok) {
          setBindError(r.error.message)
          return
        }
        for (const cardId of r.value.affectedCardIds) notifyCharacterChanged(cardId)
        toast.show(t('lorebooks.bindSaved', { name: bindingBook.name, count: r.value.updated }))
        setBindingBook(null)
        chars.reload()
      })
    } finally {
      pending.current = false
    }
  }

  /** 库文件与内嵌书共用请求身份；只有最后一次点选可以打开编辑器、报告错误或收起加载反馈。 */
  const openBook = async (name: string, load: () => Promise<Opened>) => {
    if (pending.current) return
    const request = ++openRequest.current
    setError(null)
    setOpening(name)
    try {
      const book = await load()
      if (openRequest.current === request && !pending.current) setOpened(book)
    } catch (err) {
      if (openRequest.current === request) setError(describeError(err))
    } finally {
      if (openRequest.current === request) setOpening(null)
    }
  }

  const openLibrary = (name: string) => openBook(name, async () => {
    const r = await remote.getLorebook({ name })
    if (!r.ok) throw new Error(r.error.message)
    const entries = parseLorebook(r.value.json, { source: 'global', sourceRef: name })
    rememberLibraryCount(name, entries.length)
    return {
      target: { kind: 'library', name },
      revision: r.value.revision,
      entries,
    }
  })

  const openCharacter = (item: CharacterSummary) => openBook(item.characterBookName || item.name, async () => {
    const r = await remote.getCharacterLorebook({ cardId: item.cardId })
    if (!r.ok) throw new Error(r.error.message)
    return {
      target: { kind: 'character', cardId: item.cardId, name: r.value.name },
      revision: r.value.revision,
      entries: parseLorebook(r.value.json, { source: 'character', sourceRef: item.cardId }),
    }
  })

  const cancelOpening = () => {
    openRequest.current += 1
    setOpening(null)
  }

  const remove = async () => {
    if (!toDelete || pending.current) return
    cancelOpening()
    await perform(async () => {
      const r = await remote.deleteLorebook({ name: toDelete })
      const err = errOf(r)
      if (err) setError(err)
      else {
        rememberLibraryCount(toDelete, null)
        if (opened?.target.kind === 'library' && opened.target.name === toDelete) setOpened(null)
        setToDelete(null)
        reload()
      }
    })
  }

  /** 删除角色卡内嵌世界书（保留角色卡本身）。 */
  const removeEmbedded = async () => {
    const target = toDeleteEmbedded
    if (!target || pending.current) return
    cancelOpening()
    await perform(async () => {
      const r = await remote.deleteEmbeddedLorebook({ cardId: target.cardId })
      const err = errOf(r)
      if (err) setError(err)
      else {
        notifyCharacterChanged(target.cardId)
        if (opened?.target.kind === 'character' && opened.target.cardId === target.cardId) setOpened(null)
        toast.show(t('lorebooks.embeddedDeleted', { name: target.name }))
        setToDeleteEmbedded(null)
        chars.reload()
      }
    })
  }

  const exportBook = async (name: string) => {
    await perform(async () => {
      const r = await remote.getLorebook({ name })
      if (!alive.current) return
      if (!r.ok) setError(r.error.message)
      else downloadJson(`${name}.json`, r.value.json)
    })
  }

  const onImportFile = async (file: File) => {
    await perform(async () => {
      const json = await readJsonFile(file)
      const name = file.name.replace(/\.json$/i, '')
      const r = await remote.importLorebook({ name, json })
      if (!r.ok) setError(r.error.message)
      else {
        rememberLibraryCount(r.value.name, r.value.entryCount)
        toast.show(t('lorebooks.imported', { name: r.value.name, count: r.value.entryCount }))
        reload()
      }
    })
  }

  const createEmpty = async () => {
    if (creatingPending.current) return
    const name = newName.trim()
    if (!name) {
      setCreateError(t('lorebooks.nameRequired'))
      return
    }
    creatingPending.current = true
    try {
      await runAsync(setBusy, setCreateError, async () => {
        // 新建只允许空缺身份；存储层在同一资产锁内复核，防止同名或迟到列表清空既有正文。
        const r = await remote.saveLorebook({ name, json: { entries: {} }, expectedRevision: null })
        if (!r.ok) {
          setCreateError(r.error.message)
          return
        }
        rememberLibraryCount(r.value.name, 0)
        setCreating(false)
        setNewName('')
        reload()
        await openLibrary(r.value.name)
      })
    } finally { creatingPending.current = false }
  }

  if (opened) {
    return (
      <Section
        title={t('section.lorebooks')}
        description={t('lorebooks.editorDesc')}
      >
        {toast.node}
        <LorebookEditor
          remote={remote}
          target={opened.target}
          entries={opened.entries}
          revision={opened.revision}
          onClose={() => setOpened(null)}
          onSaved={(savedEntries, nextRevision) => {
            if (opened.target.kind === 'character') notifyCharacterChanged(opened.target.cardId)
            else if (opened.target.kind === 'library') rememberLibraryCount(opened.target.name, savedEntries.length)
            setOpened((prev) => prev ? { ...prev, entries: savedEntries, revision: nextRevision ?? prev.revision } : null)
            toast.show(t('lorebooks.saved', { name: opened.target.name }))
            chars.reload()
            reload()
          }}
          save={(json, expectedRevision) =>
            opened.target.kind === 'library'
              ? remote.saveLorebook({ name: opened.target.name, json, expectedRevision })
              : remote.saveCharacterLorebook({ cardId: opened.target.cardId, json, expectedRevision })
          }
        />
      </Section>
    )
  }

  return (
    <Section title={t('section.lorebooks')} description={t('lorebooks.listDesc')}>
      {toast.node}
      {createGuard.confirmation}
      <div className="dsh-tavern-toolbar">
        <FileBtn accept=".json" disabled={busy || opening !== null} onFile={(file) => void onImportFile(file)}>
          {t('lorebooks.importJson')}
        </FileBtn>
        <Btn size="md" disabled={busy || opening !== null} onClick={() => { if (creatingPending.current) return; setCreateError(null); setCreating(true) }}>
          {t('lorebooks.newEmpty')}
        </Btn>
        <Btn
          size="md"
          onClick={() => {
            reload()
            chars.reload()
          }}
          disabled={busy}
        >
          {t('action.refresh')}
        </Btn>
        {(totalBooks >= 5 || query !== '') && (
          <SearchInput label={t('lorebooks.searchLabel')} value={query} onChange={(value) => { setQuery(value); setCharLimit(40); setLibraryLimit(40) }} placeholder={t('lorebooks.searchPlaceholder')} width={220} />
        )}
      </div>
      {opening !== null && <div className="dsh-tavern-toolbar" role="status">
        <span>{t('lorebooks.opening', { name: opening })}</span>
        <Btn disabled={busy} onClick={cancelOpening}>{t('action.cancel')}</Btn>
      </div>}
      {(state.status === 'loading' || opening !== null) && (
        <div className="dsh-tavern-list">
          <Skeleton height={70} radius={16} />
          <Skeleton height={70} radius={16} />
          <Skeleton height={70} radius={16} />
        </div>
      )}
      {state.status === 'error' && <Err message={state.message} />}
      {chars.state.status === 'error' && <Err message={chars.state.message} />}
      <Err message={error} />
      {q !== '' && shownCharBooks.length === 0 && shownNames.length === 0 && state.status === 'ready' && chars.state.status === 'ready' && (
        <SearchEmpty what={t('section.lorebooks')} query={query.trim()} onClear={() => { setQuery(''); setCharLimit(40); setLibraryLimit(40) }} />
      )}

      {shownCharBooks.length > 0 && (
        <>
          <div className="dsh-tavern-groupHead">{t('lorebooks.groupEmbedded')}</div>
          <div className="dsh-tavern-list">
            {visibleCharBooks.map((item) => (
              <div key={item.cardId} className="dsh-tavern-tile">
                <button type="button" className="dsh-tavern-tileTrigger" disabled={busy || opening !== null} onClick={() => void openCharacter(item)}>
                  <span className="dsh-tavern-tileIcon">
                    <IconFolderOpenOutlineMedium size={18} />
                  </span>
                  <span className="dsh-tavern-tileMain">
                    <span className="dsh-tavern-tileTitleRow">
                      <span className="dsh-tavern-tileName">{item.characterBookName || item.name}</span>
                      <Badge>{t('lorebooks.badgeEmbedded')}</Badge>
                    </span>
                    <span className="dsh-tavern-tileSub">
                      {typeof item.characterBookEntryCount === 'number' && item.characterBookEntryCount > 0
                        ? t('lorebooks.fromCharacterWithCount', { name: item.name, count: item.characterBookEntryCount })
                        : t('lorebooks.fromCharacter', { name: item.name })}
                    </span>
                  </span>
                </button>
                <div className="dsh-tavern-tileActions">
                  <IconBtn label={t('lorebooks.editEntries')} disabled={busy || opening !== null} onClick={() => void openCharacter(item)}>
                    <IconEditOutlineMedium />
                  </IconBtn>
                  <IconBtn label={t('lorebooks.deleteEmbedded')} danger disabled={busy || opening !== null} onClick={() => setToDeleteEmbedded(item)}>
                    <IconTrashOutlineMedium />
                  </IconBtn>
                </div>
              </div>
            ))}
          </div>
          {visibleCharBooks.length < shownCharBooks.length && (
            <div className="dsh-tavern-row" style={{ marginBottom: 8 }}>
              <Btn disabled={busy} onClick={() => setCharLimit((n) => n + 40)}>{t('common.loadMore')}</Btn>
            </div>
          )}
        </>
      )}

      <div className="dsh-tavern-groupHead">{t('lorebooks.groupLibrary')}</div>
      {shownNames.length === 0 && state.status === 'ready' ? (
        q === '' ? (
          <div className="dsh-tavern-empty">
            <div className="dsh-tavern-emptyIcon">
              <IconFolderOpenOutlineMedium size={32} />
            </div>
            <div className="dsh-tavern-emptyTitle">{t('lorebooks.emptyTitle')}</div>
            <div className="dsh-tavern-emptyDesc">
              {charBooks.length > 0 ? t('lorebooks.emptyDescEmbeddedAbove') : t('lorebooks.emptyDesc')}
            </div>
          </div>
        ) : null
      ) : (
        <>
          <div className="dsh-tavern-list">
            {visibleNames.map((name) => {
              const boundChars = boundCharsByBook.get(name) ?? []
              const boundSummary = boundChars.length > 0
                ? t('lorebooks.boundCharactersCount', {
                    count: boundChars.length,
                    names: boundChars.slice(0, 3).map((ch) => ch.name).join('、') + (boundChars.length > 3 ? '…' : ''),
                  })
                : ''
              const baseSub = countsFor(remote).has(name)
                ? t('lorebooks.libraryFileSubWithCount', { count: countsFor(remote).get(name)! })
                : t('lorebooks.libraryFileSub')
              return (
              <div key={name} className="dsh-tavern-tile">
                <button type="button" className="dsh-tavern-tileTrigger" disabled={busy || opening !== null} onClick={() => void openLibrary(name)}>
                  <span className="dsh-tavern-tileIcon">
                    <IconFolderOpenOutlineMedium size={18} />
                  </span>
                  <span className="dsh-tavern-tileMain">
                    <span className="dsh-tavern-tileTitleRow">
                      <span className="dsh-tavern-tileName">{name}</span>
                      <Badge>{t('lorebooks.badgeLibrary')}</Badge>
                    </span>
                    <span className="dsh-tavern-tileSub">
                      {boundSummary ? `${baseSub} · ${boundSummary}` : baseSub}
                    </span>
                  </span>
                </button>
                <div className="dsh-tavern-tileActions">
                  {typeof remote.setLorebookCharacters === 'function' && (
                    <IconBtn label={t('lorebooks.bindCharacters')} disabled={busy || opening !== null || chars.state.status !== 'ready'} onClick={() => openBindCharacters(name)}>
                      <IconUserOutlineMedium />
                    </IconBtn>
                  )}
                  <IconBtn label={t('lorebooks.editEntries')} disabled={busy || opening !== null} onClick={() => void openLibrary(name)}>
                    <IconEditOutlineMedium />
                  </IconBtn>
                  <IconBtn label={t('lorebooks.exportJson')} disabled={busy || opening !== null} onClick={() => void exportBook(name)}>
                    <IconDownloadOutlineMedium />
                  </IconBtn>
                  <IconBtn label={t('lorebooks.deleteBook')} danger disabled={busy || opening !== null} onClick={() => setToDelete(name)}>
                    <IconTrashOutlineMedium />
                  </IconBtn>
                </div>
              </div>
              )
            })}
          </div>
          {visibleNames.length < shownNames.length && (
            <div className="dsh-tavern-row" style={{ marginBottom: 8 }}>
              <Btn disabled={busy} onClick={() => setLibraryLimit((n) => n + 40)}>{t('common.loadMore')}</Btn>
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={toDelete !== null}
        title={t('lorebooks.confirmDeleteTitle')}
        description={toDelete ? t('lorebooks.confirmDeleteDesc', { name: toDelete }) : ''}
        confirmLabel={t('action.delete')}
        danger
        busy={busy}
        onCancel={() => setToDelete(null)}
        onConfirm={() => void remove()}
      />
      <ConfirmDialog
        open={toDeleteEmbedded !== null}
        title={t('lorebooks.confirmDeleteEmbeddedTitle')}
        description={
          toDeleteEmbedded
            ? t('lorebooks.confirmDeleteEmbeddedDesc', {
                name: toDeleteEmbedded.name,
                book: toDeleteEmbedded.characterBookName ? t('lorebooks.bookNameSuffix', { name: toDeleteEmbedded.characterBookName }) : '',
              })
            : ''
        }
        confirmLabel={t('action.delete')}
        danger
        busy={busy}
        onCancel={() => setToDeleteEmbedded(null)}
        onConfirm={() => void removeEmbedded()}
      />
      <Dialog
        open={bindingBook !== null}
        width="md"
        title={bindingBook ? t('lorebooks.bindDialogTitle', { name: bindingBook.name }) : ''}
        description={bindingBook ? t('lorebooks.bindDialogDesc', { name: bindingBook.name }) : ''}
        onClose={() => { if (!pending.current) setBindingBook(null) }}
        footer={
          <div className="dsh-tavern-modalActions">
            <Btn size="md" disabled={busy} onClick={() => { if (!pending.current) setBindingBook(null) }}>
              {t('action.cancel')}
            </Btn>
            <Btn primary size="md" disabled={busy} onClick={() => void saveBindCharacters()}>
              {t(busy ? 'draft.saving' : 'action.save')}
            </Btn>
          </div>
        }
      >
        <Err message={bindError} />
        {charItems.length === 0 ? (
          <Muted>{t('lorebooks.bindEmptyChars')}</Muted>
        ) : (
          <div className="dsh-tavern-dialogStack">
            {charItems.length >= 6 && (
              <SearchInput
                label={t('lorebooks.bindSearchLabel')}
                value={bindQuery}
                onChange={setBindQuery}
                placeholder={t('lorebooks.bindSearchPlaceholder')}
                width="100%"
              />
            )}
            <CheckChips
              ariaLabel={bindingBook ? t('lorebooks.bindDialogTitle', { name: bindingBook.name }) : ''}
              disabled={busy}
              options={charItems
                .filter((ch) => !bindQuery.trim() || ch.name.toLowerCase().includes(bindQuery.trim().toLowerCase()))
                .map((ch) => ({ value: ch.cardId, label: ch.name }))}
              selected={bindingBook?.selectedIds ?? []}
              onChange={(selectedIds) => {
                if (!bindingBook) return
                setBindingBook({ ...bindingBook, selectedIds })
              }}
            />
          </div>
        )}
      </Dialog>
      <Dialog
        open={creating}
        title={t('lorebooks.createTitle')}
        description={t('lorebooks.createDesc')}
        onClose={closeCreate}
        footer={
          <div className="dsh-tavern-modalActions">
            <Btn size="md" disabled={busy} onClick={closeCreate}>
              {t('action.cancel')}
            </Btn>
            <Btn primary size="md" disabled={busy || !newName.trim()} onClick={() => void createEmpty()}>
              {t('lorebooks.create')}
            </Btn>
          </div>
        }
      >
        <Err message={createError}/>
        <input
          className="dsh-tavern-input"
          style={{ width: '100%', height: 36, borderRadius: 8, padding: '0 10px', fontSize: 13, boxSizing: 'border-box' }}
          value={newName}
          disabled={busy}
          placeholder={t('lorebooks.namePlaceholder')}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent?.isComposing && !busy && newName.trim()) {
              e.preventDefault?.()
              void createEmpty()
            }
          }}
        />
      </Dialog>
    </Section>
  )
}
