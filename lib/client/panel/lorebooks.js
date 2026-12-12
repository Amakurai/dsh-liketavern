import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/**
 * 设置面板分区：世界书库与角色卡内嵌书。卡片网格展示，点开后按条目开关/编辑。
 * 卡片主区域使用原生按钮触发器（与操作按钮平级，避免嵌套可交互元素）；导入/保存等瞬时反馈走 useToast，上下文错误用 Err。
 */
import { describeError } from '../../core/guards.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { notifyCharacterChanged } from '../cache.js';
import { PersistentEditor, useDraftState } from '../draftPersistence.js';
import { useDraftGuard } from '../drafts.js';
import { IconDownloadOutlineMedium, IconEditOutlineMedium, IconFolderOpenOutlineMedium, IconTrashOutlineMedium, IconUserOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives';
import { parseLorebook } from '../../core/lorebookFormat.js';
import { useT } from '../i18n.js';
import { Badge, Btn, CheckChips, ConfirmDialog, Dialog, Err, FileBtn, IconBtn, Muted, SearchEmpty, SearchInput, Section, Skeleton, downloadJson, errOf, readJsonFile, runAsync, useLoader, useToast } from '../util.js';
import { LorebookEditor } from './lorebookEditor.js';
/** 按宿主连接缓存已知的独立世界书条目数（来自导入/新建/打开/保存），不额外增加列表加载时的 RPC。 */
const libraryEntryCounts = new WeakMap();
function countsFor(remote) {
    let map = libraryEntryCounts.get(remote);
    if (!map) {
        map = new Map();
        libraryEntryCounts.set(remote, map);
    }
    return map;
}
export function LorebooksSection(props) {
    return _jsx(PersistentEditor, { remote: props.remote, scope: "lorebooks", children: _jsx(LorebooksSectionContent, { ...props }) });
}
function LorebooksSectionContent(props) {
    const { remote } = props;
    const { state, reload } = useLoader(() => remote.listLorebooks({}), [remote]);
    const chars = useLoader(() => remote.listCharacters({}), [remote]);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    const [, setCountTick] = useState(0);
    const rememberLibraryCount = (name, count) => {
        const map = countsFor(remote);
        if (count === null)
            map.delete(name);
        else
            map.set(name, count);
        setCountTick((n) => n + 1);
    };
    const pending = useRef(false);
    const alive = useRef(true);
    const [opening, setOpening] = useState(null);
    const openRequest = useRef(0);
    useEffect(() => { alive.current = true; return () => { alive.current = false; openRequest.current += 1; }; }, []);
    const perform = async (operation) => {
        if (pending.current)
            return;
        pending.current = true;
        try {
            await runAsync(setBusy, setError, operation);
        }
        finally {
            pending.current = false;
        }
    };
    const [opened, setOpened] = useDraftState('lorebooks:opened', null);
    const [toDelete, setToDelete] = useState(null);
    const [toDeleteEmbedded, setToDeleteEmbedded] = useState(null);
    const [bindingBook, setBindingBook] = useState(null);
    const [bindQuery, setBindQuery] = useState('');
    const [bindError, setBindError] = useState(null);
    const [creating, setCreating] = useDraftState('lorebooks:creating', false);
    const [newName, setNewName] = useDraftState('lorebooks:newName', '');
    const [createError, setCreateError] = useState(null);
    const creatingPending = useRef(false);
    const toast = useToast();
    const t = useT();
    const createGuard = useDraftGuard(creating && !!newName.trim(), busy);
    const closeCreate = () => {
        if (creatingPending.current)
            return;
        createGuard.request(() => {
            setCreating(false);
            setNewName('');
            setCreateError(null);
        });
    };
    const names = state.status === 'ready' ? state.value.items : [];
    const charItems = chars.state.status === 'ready' ? chars.state.value.items : [];
    const charBooks = charItems.filter((c) => c.hasCharacterBook);
    const boundCharsByBook = useMemo(() => {
        const map = new Map();
        for (const ch of charItems) {
            for (const bookId of ch.boundLorebookIds ?? []) {
                const bucket = map.get(bookId);
                if (bucket)
                    bucket.push(ch);
                else
                    map.set(bookId, [ch]);
            }
        }
        return map;
    }, [charItems]);
    // 关键词同时过滤「角色卡内嵌」与「世界书库」两组；书多到要滚动找时才出搜索框。
    const [query, setQuery] = useState('');
    const [charLimit, setCharLimit] = useState(40);
    const [libraryLimit, setLibraryLimit] = useState(40);
    const q = query.trim().toLowerCase();
    const matchBook = (label) => q === '' || label.toLowerCase().includes(q);
    const shownCharBooks = q === '' ? charBooks : charBooks.filter((c) => matchBook(c.characterBookName || c.name) || c.name.toLowerCase().includes(q));
    const shownNames = q === ''
        ? names
        : names.filter((name) => matchBook(name) || (boundCharsByBook.get(name)?.some((ch) => ch.name.toLowerCase().includes(q)) ?? false));
    const visibleCharBooks = shownCharBooks.slice(0, charLimit);
    const visibleNames = shownNames.slice(0, libraryLimit);
    const totalBooks = charBooks.length + names.length;
    const openBindCharacters = (name) => {
        // 保存会覆盖整本书的角色选择，列表尚未加载时不能把已有绑定当成空列表。
        if (pending.current || chars.state.status !== 'ready')
            return;
        const initialIds = (boundCharsByBook.get(name) ?? []).map((ch) => ch.cardId);
        setBindQuery('');
        setBindError(null);
        setBindingBook({ name, initialIds, selectedIds: [...initialIds] });
    };
    const saveBindCharacters = async () => {
        if (!bindingBook || pending.current)
            return;
        const initialSet = new Set(bindingBook.initialIds);
        const selectedSet = new Set(bindingBook.selectedIds);
        const unchanged = initialSet.size === selectedSet.size && [...initialSet].every((id) => selectedSet.has(id));
        if (unchanged) {
            toast.show(t('lorebooks.bindUnchanged'));
            setBindingBook(null);
            return;
        }
        pending.current = true;
        try {
            await runAsync(setBusy, setBindError, async () => {
                const r = await remote.setLorebookCharacters({ name: bindingBook.name, cardIds: bindingBook.selectedIds });
                if (!alive.current)
                    return;
                if (!r.ok) {
                    setBindError(r.error.message);
                    return;
                }
                for (const cardId of r.value.affectedCardIds)
                    notifyCharacterChanged(cardId);
                toast.show(t('lorebooks.bindSaved', { name: bindingBook.name, count: r.value.updated }));
                setBindingBook(null);
                chars.reload();
            });
        }
        finally {
            pending.current = false;
        }
    };
    /** 库文件与内嵌书共用请求身份；只有最后一次点选可以打开编辑器、报告错误或收起加载反馈。 */
    const openBook = async (name, load) => {
        if (pending.current)
            return;
        const request = ++openRequest.current;
        setError(null);
        setOpening(name);
        try {
            const book = await load();
            if (openRequest.current === request && !pending.current)
                setOpened(book);
        }
        catch (err) {
            if (openRequest.current === request)
                setError(describeError(err));
        }
        finally {
            if (openRequest.current === request)
                setOpening(null);
        }
    };
    const openLibrary = (name) => openBook(name, async () => {
        const r = await remote.getLorebook({ name });
        if (!r.ok)
            throw new Error(r.error.message);
        const entries = parseLorebook(r.value.json, { source: 'global', sourceRef: name });
        rememberLibraryCount(name, entries.length);
        return {
            target: { kind: 'library', name },
            revision: r.value.revision,
            entries,
        };
    });
    const openCharacter = (item) => openBook(item.characterBookName || item.name, async () => {
        const r = await remote.getCharacterLorebook({ cardId: item.cardId });
        if (!r.ok)
            throw new Error(r.error.message);
        return {
            target: { kind: 'character', cardId: item.cardId, name: r.value.name },
            revision: r.value.revision,
            entries: parseLorebook(r.value.json, { source: 'character', sourceRef: item.cardId }),
        };
    });
    const cancelOpening = () => {
        openRequest.current += 1;
        setOpening(null);
    };
    const remove = async () => {
        if (!toDelete || pending.current)
            return;
        cancelOpening();
        await perform(async () => {
            const r = await remote.deleteLorebook({ name: toDelete });
            const err = errOf(r);
            if (err)
                setError(err);
            else {
                rememberLibraryCount(toDelete, null);
                if (opened?.target.kind === 'library' && opened.target.name === toDelete)
                    setOpened(null);
                setToDelete(null);
                reload();
            }
        });
    };
    /** 删除角色卡内嵌世界书（保留角色卡本身）。 */
    const removeEmbedded = async () => {
        const target = toDeleteEmbedded;
        if (!target || pending.current)
            return;
        cancelOpening();
        await perform(async () => {
            const r = await remote.deleteEmbeddedLorebook({ cardId: target.cardId });
            const err = errOf(r);
            if (err)
                setError(err);
            else {
                notifyCharacterChanged(target.cardId);
                if (opened?.target.kind === 'character' && opened.target.cardId === target.cardId)
                    setOpened(null);
                toast.show(t('lorebooks.embeddedDeleted', { name: target.name }));
                setToDeleteEmbedded(null);
                chars.reload();
            }
        });
    };
    const exportBook = async (name) => {
        await perform(async () => {
            const r = await remote.getLorebook({ name });
            if (!alive.current)
                return;
            if (!r.ok)
                setError(r.error.message);
            else
                downloadJson(`${name}.json`, r.value.json);
        });
    };
    const onImportFile = async (file) => {
        await perform(async () => {
            const json = await readJsonFile(file);
            const name = file.name.replace(/\.json$/i, '');
            const r = await remote.importLorebook({ name, json });
            if (!r.ok)
                setError(r.error.message);
            else {
                rememberLibraryCount(r.value.name, r.value.entryCount);
                toast.show(t('lorebooks.imported', { name: r.value.name, count: r.value.entryCount }));
                reload();
            }
        });
    };
    const createEmpty = async () => {
        if (creatingPending.current)
            return;
        const name = newName.trim();
        if (!name) {
            setCreateError(t('lorebooks.nameRequired'));
            return;
        }
        creatingPending.current = true;
        try {
            await runAsync(setBusy, setCreateError, async () => {
                // 新建只允许空缺身份；存储层在同一资产锁内复核，防止同名或迟到列表清空既有正文。
                const r = await remote.saveLorebook({ name, json: { entries: {} }, expectedRevision: null });
                if (!r.ok) {
                    setCreateError(r.error.message);
                    return;
                }
                rememberLibraryCount(r.value.name, 0);
                setCreating(false);
                setNewName('');
                reload();
                await openLibrary(r.value.name);
            });
        }
        finally {
            creatingPending.current = false;
        }
    };
    if (opened) {
        return (_jsxs(Section, { title: t('section.lorebooks'), description: t('lorebooks.editorDesc'), children: [toast.node, _jsx(LorebookEditor, { remote: remote, target: opened.target, entries: opened.entries, revision: opened.revision, onClose: () => setOpened(null), onSaved: (savedEntries, nextRevision) => {
                        if (opened.target.kind === 'character')
                            notifyCharacterChanged(opened.target.cardId);
                        else if (opened.target.kind === 'library')
                            rememberLibraryCount(opened.target.name, savedEntries.length);
                        setOpened((prev) => prev ? { ...prev, entries: savedEntries, revision: nextRevision ?? prev.revision } : null);
                        toast.show(t('lorebooks.saved', { name: opened.target.name }));
                        chars.reload();
                        reload();
                    }, save: (json, expectedRevision) => opened.target.kind === 'library'
                        ? remote.saveLorebook({ name: opened.target.name, json, expectedRevision })
                        : remote.saveCharacterLorebook({ cardId: opened.target.cardId, json, expectedRevision }) })] }));
    }
    return (_jsxs(Section, { title: t('section.lorebooks'), description: t('lorebooks.listDesc'), children: [toast.node, createGuard.confirmation, _jsxs("div", { className: "dsh-tavern-toolbar", children: [_jsx(FileBtn, { accept: ".json", disabled: busy || opening !== null, onFile: (file) => void onImportFile(file), children: t('lorebooks.importJson') }), _jsx(Btn, { size: "md", disabled: busy || opening !== null, onClick: () => { if (creatingPending.current)
                            return; setCreateError(null); setCreating(true); }, children: t('lorebooks.newEmpty') }), _jsx(Btn, { size: "md", onClick: () => {
                            reload();
                            chars.reload();
                        }, disabled: busy, children: t('action.refresh') }), (totalBooks >= 5 || query !== '') && (_jsx(SearchInput, { label: t('lorebooks.searchLabel'), value: query, onChange: (value) => { setQuery(value); setCharLimit(40); setLibraryLimit(40); }, placeholder: t('lorebooks.searchPlaceholder'), width: 220 }))] }), opening !== null && _jsxs("div", { className: "dsh-tavern-toolbar", role: "status", children: [_jsx("span", { children: t('lorebooks.opening', { name: opening }) }), _jsx(Btn, { disabled: busy, onClick: cancelOpening, children: t('action.cancel') })] }), (state.status === 'loading' || opening !== null) && (_jsxs("div", { className: "dsh-tavern-list", children: [_jsx(Skeleton, { height: 70, radius: 16 }), _jsx(Skeleton, { height: 70, radius: 16 }), _jsx(Skeleton, { height: 70, radius: 16 })] })), state.status === 'error' && _jsx(Err, { message: state.message }), chars.state.status === 'error' && _jsx(Err, { message: chars.state.message }), _jsx(Err, { message: error }), q !== '' && shownCharBooks.length === 0 && shownNames.length === 0 && state.status === 'ready' && chars.state.status === 'ready' && (_jsx(SearchEmpty, { what: t('section.lorebooks'), query: query.trim(), onClear: () => { setQuery(''); setCharLimit(40); setLibraryLimit(40); } })), shownCharBooks.length > 0 && (_jsxs(_Fragment, { children: [_jsx("div", { className: "dsh-tavern-groupHead", children: t('lorebooks.groupEmbedded') }), _jsx("div", { className: "dsh-tavern-list", children: visibleCharBooks.map((item) => (_jsxs("div", { className: "dsh-tavern-tile", children: [_jsxs("button", { type: "button", className: "dsh-tavern-tileTrigger", disabled: busy || opening !== null, onClick: () => void openCharacter(item), children: [_jsx("span", { className: "dsh-tavern-tileIcon", children: _jsx(IconFolderOpenOutlineMedium, { size: 18 }) }), _jsxs("span", { className: "dsh-tavern-tileMain", children: [_jsxs("span", { className: "dsh-tavern-tileTitleRow", children: [_jsx("span", { className: "dsh-tavern-tileName", children: item.characterBookName || item.name }), _jsx(Badge, { children: t('lorebooks.badgeEmbedded') })] }), _jsx("span", { className: "dsh-tavern-tileSub", children: typeof item.characterBookEntryCount === 'number' && item.characterBookEntryCount > 0
                                                        ? t('lorebooks.fromCharacterWithCount', { name: item.name, count: item.characterBookEntryCount })
                                                        : t('lorebooks.fromCharacter', { name: item.name }) })] })] }), _jsxs("div", { className: "dsh-tavern-tileActions", children: [_jsx(IconBtn, { label: t('lorebooks.editEntries'), disabled: busy || opening !== null, onClick: () => void openCharacter(item), children: _jsx(IconEditOutlineMedium, {}) }), _jsx(IconBtn, { label: t('lorebooks.deleteEmbedded'), danger: true, disabled: busy || opening !== null, onClick: () => setToDeleteEmbedded(item), children: _jsx(IconTrashOutlineMedium, {}) })] })] }, item.cardId))) }), visibleCharBooks.length < shownCharBooks.length && (_jsx("div", { className: "dsh-tavern-row", style: { marginBottom: 8 }, children: _jsx(Btn, { disabled: busy, onClick: () => setCharLimit((n) => n + 40), children: t('common.loadMore') }) }))] })), _jsx("div", { className: "dsh-tavern-groupHead", children: t('lorebooks.groupLibrary') }), shownNames.length === 0 && state.status === 'ready' ? (q === '' ? (_jsxs("div", { className: "dsh-tavern-empty", children: [_jsx("div", { className: "dsh-tavern-emptyIcon", children: _jsx(IconFolderOpenOutlineMedium, { size: 32 }) }), _jsx("div", { className: "dsh-tavern-emptyTitle", children: t('lorebooks.emptyTitle') }), _jsx("div", { className: "dsh-tavern-emptyDesc", children: charBooks.length > 0 ? t('lorebooks.emptyDescEmbeddedAbove') : t('lorebooks.emptyDesc') })] })) : null) : (_jsxs(_Fragment, { children: [_jsx("div", { className: "dsh-tavern-list", children: visibleNames.map((name) => {
                            const boundChars = boundCharsByBook.get(name) ?? [];
                            const boundSummary = boundChars.length > 0
                                ? t('lorebooks.boundCharactersCount', {
                                    count: boundChars.length,
                                    names: boundChars.slice(0, 3).map((ch) => ch.name).join('、') + (boundChars.length > 3 ? '…' : ''),
                                })
                                : '';
                            const baseSub = countsFor(remote).has(name)
                                ? t('lorebooks.libraryFileSubWithCount', { count: countsFor(remote).get(name) })
                                : t('lorebooks.libraryFileSub');
                            return (_jsxs("div", { className: "dsh-tavern-tile", children: [_jsxs("button", { type: "button", className: "dsh-tavern-tileTrigger", disabled: busy || opening !== null, onClick: () => void openLibrary(name), children: [_jsx("span", { className: "dsh-tavern-tileIcon", children: _jsx(IconFolderOpenOutlineMedium, { size: 18 }) }), _jsxs("span", { className: "dsh-tavern-tileMain", children: [_jsxs("span", { className: "dsh-tavern-tileTitleRow", children: [_jsx("span", { className: "dsh-tavern-tileName", children: name }), _jsx(Badge, { children: t('lorebooks.badgeLibrary') })] }), _jsx("span", { className: "dsh-tavern-tileSub", children: boundSummary ? `${baseSub} · ${boundSummary}` : baseSub })] })] }), _jsxs("div", { className: "dsh-tavern-tileActions", children: [typeof remote.setLorebookCharacters === 'function' && (_jsx(IconBtn, { label: t('lorebooks.bindCharacters'), disabled: busy || opening !== null || chars.state.status !== 'ready', onClick: () => openBindCharacters(name), children: _jsx(IconUserOutlineMedium, {}) })), _jsx(IconBtn, { label: t('lorebooks.editEntries'), disabled: busy || opening !== null, onClick: () => void openLibrary(name), children: _jsx(IconEditOutlineMedium, {}) }), _jsx(IconBtn, { label: t('lorebooks.exportJson'), disabled: busy || opening !== null, onClick: () => void exportBook(name), children: _jsx(IconDownloadOutlineMedium, {}) }), _jsx(IconBtn, { label: t('lorebooks.deleteBook'), danger: true, disabled: busy || opening !== null, onClick: () => setToDelete(name), children: _jsx(IconTrashOutlineMedium, {}) })] })] }, name));
                        }) }), visibleNames.length < shownNames.length && (_jsx("div", { className: "dsh-tavern-row", style: { marginBottom: 8 }, children: _jsx(Btn, { disabled: busy, onClick: () => setLibraryLimit((n) => n + 40), children: t('common.loadMore') }) }))] })), _jsx(ConfirmDialog, { open: toDelete !== null, title: t('lorebooks.confirmDeleteTitle'), description: toDelete ? t('lorebooks.confirmDeleteDesc', { name: toDelete }) : '', confirmLabel: t('action.delete'), danger: true, busy: busy, onCancel: () => setToDelete(null), onConfirm: () => void remove() }), _jsx(ConfirmDialog, { open: toDeleteEmbedded !== null, title: t('lorebooks.confirmDeleteEmbeddedTitle'), description: toDeleteEmbedded
                    ? t('lorebooks.confirmDeleteEmbeddedDesc', {
                        name: toDeleteEmbedded.name,
                        book: toDeleteEmbedded.characterBookName ? t('lorebooks.bookNameSuffix', { name: toDeleteEmbedded.characterBookName }) : '',
                    })
                    : '', confirmLabel: t('action.delete'), danger: true, busy: busy, onCancel: () => setToDeleteEmbedded(null), onConfirm: () => void removeEmbedded() }), _jsxs(Dialog, { open: bindingBook !== null, width: "md", title: bindingBook ? t('lorebooks.bindDialogTitle', { name: bindingBook.name }) : '', description: bindingBook ? t('lorebooks.bindDialogDesc', { name: bindingBook.name }) : '', onClose: () => { if (!pending.current)
                    setBindingBook(null); }, footer: _jsxs("div", { className: "dsh-tavern-modalActions", children: [_jsx(Btn, { size: "md", disabled: busy, onClick: () => { if (!pending.current)
                                setBindingBook(null); }, children: t('action.cancel') }), _jsx(Btn, { primary: true, size: "md", disabled: busy, onClick: () => void saveBindCharacters(), children: t(busy ? 'draft.saving' : 'action.save') })] }), children: [_jsx(Err, { message: bindError }), charItems.length === 0 ? (_jsx(Muted, { children: t('lorebooks.bindEmptyChars') })) : (_jsxs("div", { className: "dsh-tavern-dialogStack", children: [charItems.length >= 6 && (_jsx(SearchInput, { label: t('lorebooks.bindSearchLabel'), value: bindQuery, onChange: setBindQuery, placeholder: t('lorebooks.bindSearchPlaceholder'), width: "100%" })), _jsx(CheckChips, { ariaLabel: bindingBook ? t('lorebooks.bindDialogTitle', { name: bindingBook.name }) : '', disabled: busy, options: charItems
                                    .filter((ch) => !bindQuery.trim() || ch.name.toLowerCase().includes(bindQuery.trim().toLowerCase()))
                                    .map((ch) => ({ value: ch.cardId, label: ch.name })), selected: bindingBook?.selectedIds ?? [], onChange: (selectedIds) => {
                                    if (!bindingBook)
                                        return;
                                    setBindingBook({ ...bindingBook, selectedIds });
                                } })] }))] }), _jsxs(Dialog, { open: creating, title: t('lorebooks.createTitle'), description: t('lorebooks.createDesc'), onClose: closeCreate, footer: _jsxs("div", { className: "dsh-tavern-modalActions", children: [_jsx(Btn, { size: "md", disabled: busy, onClick: closeCreate, children: t('action.cancel') }), _jsx(Btn, { primary: true, size: "md", disabled: busy || !newName.trim(), onClick: () => void createEmpty(), children: t('lorebooks.create') })] }), children: [_jsx(Err, { message: createError }), _jsx("input", { className: "dsh-tavern-input", style: { width: '100%', height: 36, borderRadius: 8, padding: '0 10px', fontSize: 13, boxSizing: 'border-box' }, value: newName, disabled: busy, placeholder: t('lorebooks.namePlaceholder'), onChange: (e) => setNewName(e.target.value), onKeyDown: (e) => {
                            if (e.key === 'Enter' && !e.nativeEvent?.isComposing && !busy && newName.trim()) {
                                e.preventDefault?.();
                                void createEmpty();
                            }
                        } })] })] }));
}
