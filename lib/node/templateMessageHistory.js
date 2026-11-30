import { deriveEventMessage } from '@deepseek-ai/dsh-session/surface';
import { isHostInjectedUserMessage, isHostSystemPromptMessage, isSyntheticUserText } from '../core/dshPrompt.js';
import { TAVERN_GREETING_SOURCE } from '../core/greetingLog.js';
import { sanitizeGreetingForPrompt } from '../core/greetingSanitize.js';
export function buildTemplateMessageHistory(messages, pending, charName, userName, events = [], greetingHtmlMode = 'off') {
    const visible = new Set(messages.map(message => String(message.id)));
    const seqs = new Map();
    for (const event of events) {
        const message = deriveEventMessage(event);
        if (message && visible.has(message.id))
            seqs.set(message.id, event.seq);
    }
    const history = [], identities = [];
    const seen = new Set();
    const add = (id, role, content, hasImage = false) => {
        if (!content.trim() && !hasImage || role === 'user' && isSyntheticUserText(content) || seen.has(id))
            return;
        seen.add(id);
        const name = role === 'assistant' ? charName : role === 'user' ? userName : undefined;
        history.push({ role, content, ...(name ? { name } : {}) });
        const seq = seqs.get(id);
        identities.push({ messageId: id, swipeId: 0, ...(seq !== undefined ? { hostMessageId: seq } : {}) });
    };
    for (const message of messages) {
        if (message.role === 'tool' || message.role === 'developer' || isHostSystemPromptMessage(message) || (isHostInjectedUserMessage(message) && message.source.kind !== 'compact-checkpoint'))
            continue;
        let content = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
        if (greetingHtmlMode !== 'off' && message.role === 'assistant' && message.source.kind === 'model'
            && message.source.provider === TAVERN_GREETING_SOURCE.provider && message.source.model === TAVERN_GREETING_SOURCE.model) {
            content = sanitizeGreetingForPrompt(content, greetingHtmlMode).promptText;
        }
        add(message.id, message.role, content, message.content.some(block => block.type === 'image'));
    }
    for (const message of pending)
        if (!visible.has(message.id))
            add(message.id, 'user', message.text, message.hasImage);
    return { history, identities };
}
