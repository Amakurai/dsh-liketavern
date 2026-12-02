import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** 脚本只能提交有界文本选项；可信按钮经宿主公开草稿接口填入，第三方代码不接触主页面。 */
import { describeError } from '../core/guards.js';
import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { Btn, Err } from './util.js';
import { useT } from './i18n.js';
const EMPTY_CHOICES = Object.freeze([]);
const entriesByKey = new Map();
const choicesByKey = new Map();
const ownerToKey = new Map();
const listenersByKey = new Map();
const choiceKey = (sessionId, storyId, historyRevision, messageId) => JSON.stringify([sessionId, storyId, historyRevision, messageId]);
const rebuildKey = (key) => {
    const list = entriesByKey.get(key);
    if (!list || !list.length) {
        entriesByKey.delete(key);
        choicesByKey.delete(key);
        return;
    }
    choicesByKey.set(key, list.flatMap(entry => entry.choices));
};
const notifyKey = (key) => { const set = listenersByKey.get(key); if (!set)
    return; for (const listener of [...set])
    listener(); };
let inputFor;
export function installChoiceInput(resolve) { inputFor = resolve; return () => { if (inputFor === resolve)
    inputFor = undefined; }; }
export function resolveSessionInput(sessionId) { return inputFor?.(sessionId); }
export function parseScriptChoices(value) {
    if (!Array.isArray(value) || value.length > 32)
        throw new Error('选项需为至多 32 项的数组');
    return value.map(item => { if (!item || typeof item !== 'object' || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 128 || typeof item.text !== 'string' || !item.text.trim() || item.text.length > 1024 || Object.keys(item).some(key => !['label', 'text'].includes(key)))
        throw new Error('选项文本无效或超出预算'); return { label: item.label, text: item.text }; });
}
export function publishScriptChoices(owner, sessionId, context, messageId, choices) {
    if (!Number.isSafeInteger(messageId) || !context.messages.some(message => message.message_id === messageId && message.role === 'assistant' && !message.is_hidden))
        throw new Error('选项目标消息无效');
    const parsed = parseScriptChoices(choices);
    const prevKey = ownerToKey.get(owner);
    const nextKey = choiceKey(sessionId, context.storyId, context.historyRevision, messageId);
    if (prevKey !== undefined && prevKey !== nextKey) {
        const prevList = entriesByKey.get(prevKey);
        if (prevList) {
            const kept = prevList.filter(entry => entry.owner !== owner);
            if (kept.length)
                entriesByKey.set(prevKey, kept);
            else
                entriesByKey.delete(prevKey);
            rebuildKey(prevKey);
        }
    }
    const nextList = (entriesByKey.get(nextKey) ?? []).filter(entry => entry.owner !== owner);
    nextList.push({ owner, sessionId, storyId: context.storyId, historyRevision: context.historyRevision, messageId, choices: parsed });
    entriesByKey.set(nextKey, nextList);
    ownerToKey.set(owner, nextKey);
    rebuildKey(nextKey);
    if (prevKey !== undefined && prevKey !== nextKey)
        notifyKey(prevKey);
    notifyKey(nextKey);
}
export function clearScriptChoices(owner) {
    const key = ownerToKey.get(owner);
    if (key === undefined)
        return;
    ownerToKey.delete(owner);
    const list = entriesByKey.get(key);
    if (list) {
        const kept = list.filter(entry => entry.owner !== owner);
        if (kept.length)
            entriesByKey.set(key, kept);
        else
            entriesByKey.delete(key);
        rebuildKey(key);
    }
    notifyKey(key);
}
export function choiceDraft(draft, text, previous) { return previous && draft.endsWith(previous) ? draft.slice(0, -previous.length) + text : draft + (draft && !draft.endsWith('\n') ? '\n' : '') + text; }
export function ScriptChoices(props) {
    const { sessionId, context } = props;
    return _jsx(ScriptChoicesMessage, { ...props }, choiceKey(sessionId, context.storyId, context.historyRevision, context.currentMessageId));
}
function ScriptChoicesMessage({ sessionId, context }) {
    const t = useT();
    const messageKey = choiceKey(sessionId, context.storyId, context.historyRevision, context.currentMessageId);
    const subscribe = useCallback((listener) => {
        let set = listenersByKey.get(messageKey);
        if (!set) {
            set = new Set();
            listenersByKey.set(messageKey, set);
        }
        set.add(listener);
        return () => { set.delete(listener); if (!set.size)
            listenersByKey.delete(messageKey); };
    }, [messageKey]);
    const getSnapshot = useCallback(() => choicesByKey.get(messageKey) ?? EMPTY_CHOICES, [messageKey]);
    const choices = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const [error, setError] = useState(null);
    const previous = useRef(null);
    if (!choices.length)
        return null;
    const pick = (choice) => {
        try {
            const input = inputFor?.(sessionId);
            if (!input)
                throw new Error(t('speech.choiceUnavailable'));
            const state = input.state.getSnapshot();
            if (state.phase !== 'plain' || state.occurrences.length)
                throw new Error(t('speech.choiceBusy'));
            // 宿主 draftRev 可区分手动改回同文；只替换本消息上次写入且从未被编辑的完整结果。
            const last = previous.current;
            const replace = last && last.draft === state.draft && last.revision === state.draftRev;
            input.setDraft(choiceDraft(state.draft, choice.text, replace ? last.text : ''));
            const written = input.state.getSnapshot();
            previous.current = { draft: written.draft, revision: written.draftRev, text: choice.text };
            setError(null);
        }
        catch (value) {
            setError(describeError(value));
        }
    };
    return _jsxs("div", { className: "dsh-tavern-messageChoices", "aria-label": t('speech.scriptChoices'), children: [_jsx("div", { children: choices.map((choice, index) => _jsx(Btn, { title: choice.text, onClick: () => pick(choice), children: choice.label }, index)) }), _jsx(Err, { message: error })] });
}
