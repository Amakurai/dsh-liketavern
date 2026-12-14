import { hasApplicableOrMalformedRegex, hasDepthScopedRegex } from '../../core/regex.js';
import { expandIdentityMacros } from '../../core/macros.js';
import { chatPickSeed } from '../../core/binding.js';
import { DEFAULT_USER_NAME } from '../../core/persona.js';
import { cardGreetingVariants, isTavernGreetingEvent } from '../../core/greetingLog.js';
import { CHAT_BOOK_CORRUPT_MESSAGE, loadBoundLoreEntries } from '../pipeline.js';
import { templateCardData } from '../../core/templateAssets.js';
import { characterPromptName } from '../../core/characterData.js';
import { loadTemplateMetadata, loadTemplateOutputs } from '../../state/template.js';
import { loadGreetingDisplaySafe } from '../../state/greetingDisplay.js';
import { loadTemplateAvatars } from '../templateAvatar.js';
import { displaySessionHasUserMessage, readDisplaySessionEvents } from '../sessionEvents.js';
import { continuationDisplaySources } from '../../core/continuationDisplay.js';
import { getHelperWorldbookContext } from '../helperWorldbook.js';
import { loadHelperDisplaySet } from '../helperRuntime.js';
function once(load) {
    let value;
    return () => value ??= load();
}
/** 调用方先等待楼层提交，随后整批固定同一份配置、绑定和在线事件。惰性读取只活到这次 RPC 结束。 */
export function createDisplayScope(ctx, state, settings, sessionId, items) {
    const liveEvents = ctx.sessions.get(sessionId)?.snapshotEvents();
    const binding = once(() => state.loadBinding(sessionId));
    const displayEvents = once(async () => liveEvents ?? readDisplaySessionEvents(ctx, sessionId));
    const continuationCache = new Map();
    const continuationSources = (events, messageId, text) => {
        const key = `${messageId}\0${text}`;
        const hit = continuationCache.get(key);
        if (hit !== undefined)
            return hit;
        const computed = continuationDisplaySources(events, messageId, text);
        continuationCache.set(key, computed);
        return computed;
    };
    const firstGreeting = once(async () => {
        const events = await displayEvents().catch(() => null);
        if (!events)
            return null;
        for (const event of events) {
            if (event.type !== 'assistant/message')
                continue;
            if ('surfaceOp' in event && event.surfaceOp !== undefined && event.surfaceOp !== 'append')
                continue;
            if (isTavernGreetingEvent(event)) {
                return { seq: event.seq, messageId: String(event.data.message.id) };
            }
        }
        return null;
    });
    const assets = once(async () => {
        const current = await binding();
        if (!current?.storyId)
            throw new Error('展示请求缺少剧情绑定');
        const [rules, ws, persona, story, cardCss] = await Promise.all([
            state.rulesFor(current),
            state.loadCharacter(current.cardId),
            state.resolvePersona(current.personaId),
            state.storyWorkspace(current.cardId, current.storyId),
            state.loadCharacterCustomCss(current.cardId),
        ]);
        const names = { char: ws ? characterPromptName(ws.card) : 'Assistant', user: persona?.name.trim() || DEFAULT_USER_NAME };
        const greetings = (ws ? cardGreetingVariants(ws.card.firstMes, ws.card.alternateGreetings) : []).map((g) => expandIdentityMacros(g, names));
        const hasRenderRegex = hasApplicableOrMalformedRegex(rules, { scope: 'output', timing: 'render' });
        const hasDepthRenderRegex = hasRenderRegex && hasDepthScopedRegex(rules, { scope: 'output', timing: 'render' });
        const renderContext = { rules, macroCtx: { ...names, outlets: {}, pickSeed: chatPickSeed(current) } };
        const view = { renderContext, hasRenderRegex, hasDepthRenderRegex, names, greetings, cardCss };
        return { view, ws, persona, story };
    });
    const greetingDisplay = once(async () => {
        const { story } = await assets();
        return loadGreetingDisplaySafe(story.fs, (error) => {
            try {
                ctx.logger.warn(`dsh-tavern: 开场白展示原稿读取失败，降级使用宿主消息正文：${error instanceof Error ? error.message : String(error)}`);
            }
            catch { /* 日志失败不阻断展示 */ }
        });
    });
    const validId = (id) => id !== undefined && Number.isSafeInteger(id) && id >= 0;
    const prefetchedOutputs = once(async () => {
        const validItems = items.filter((item) => validId(item.messageId));
        if (validItems.length === 0)
            return { covered: new Set(), outputs: {} };
        const { story } = await assets();
        const events = await displayEvents().catch(() => null);
        if (!events)
            return null;
        const covered = new Set();
        for (const item of validItems) {
            covered.add(item.messageId);
            for (const src of continuationSources(events, item.messageId, item.text ?? '')) {
                if (validId(src.seq))
                    covered.add(src.seq);
            }
        }
        try {
            const outputs = await loadTemplateOutputs(story.fs, [...covered]);
            return { covered, outputs };
        }
        catch {
            // 某一条历史快照若损坏，退回逐条读取以保持「单项失败只影响该项」。
            return null;
        }
    });
    // 只有开场白和独立预览会读取模板环境。整批复用输入，实际计算仍为每条消息创建独立副本。
    const previewContext = once(async () => {
        const current = await binding();
        if (!current)
            throw new Error('展示请求缺少角色绑定');
        const { story, persona, ws, view: { names } } = await assets();
        const [preset, templates, lore, avatars] = await Promise.all([
            current.presetId ? state.loadPreset(current.presetId) : null,
            loadTemplateMetadata(story.fs),
            loadBoundLoreEntries(state, current, { onCorruptChatBook: 'report', persona }),
            loadTemplateAvatars(state, current.cardId, persona),
        ]);
        const chatBookCorrupt = lore.chatBookCorrupt;
        if (chatBookCorrupt) {
            try {
                ctx.logger.warn(`dsh-tavern: 展示渲染降级：${CHAT_BOOK_CORRUPT_MESSAGE}`);
            }
            catch { /* 日志失败不阻断展示 */ }
        }
        return {
            chatBookCorrupt,
            context: {
                variables: templates.variables,
                ...names,
                card: ws ? templateCardData(ws.card) : { name: names.char },
                ...avatars,
                entries: lore.entries,
                presets: preset?.entries.filter(e => e.enabled) ?? [],
                sessionId,
                cardId: current.cardId,
            },
        };
    });
    return {
        previewContext,
        settings, liveEvents,
        canSwipeGreeting: Boolean(liveEvents && !displaySessionHasUserMessage(liveEvents)),
        binding,
        assets: async () => (await assets()).view,
        displayEvents,
        firstGreeting,
        greetingDisplay,
        templateOutputs: async (ids) => {
            if (ids.length === 0)
                return {};
            if (ids.every(validId)) {
                const batch = await prefetchedOutputs();
                if (batch && ids.every((id) => batch.covered.has(id)))
                    return batch.outputs;
            }
            const { story } = await assets();
            return loadTemplateOutputs(story.fs, ids);
        },
        continuationSources,
        helperSet: (withSnapshot, storyId) => loadHelperDisplaySet(ctx, state, sessionId, withSnapshot, storyId),
        helperExtras: once(async () => {
            const storyId = (await binding())?.storyId;
            if (!storyId)
                throw new Error('展示请求缺少剧情绑定');
            const [helperScripts, helperWorldbooks] = await Promise.all([
                state.getSessionHelperScripts(sessionId, storyId),
                getHelperWorldbookContext(state, sessionId, storyId),
            ]);
            return { helperScripts, helperWorldbooks };
        }),
    };
}
