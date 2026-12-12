/** 宿主文本历史的稳定身份投影：只遍历 deriveMessages 的可见消息，pending 按原始 Message.id 抵消。 */
import type { Message } from '@deepseek-ai/dsh-llm';
import { type SessionEvent } from '@deepseek-ai/dsh-session';
import type { ChatMessage } from '../core/types.js';
import type { TemplateMessageIdentity } from '../core/templateMessageVariables.js';
import { type GreetingHtmlMode } from '../core/greetingSanitize.js';
export declare function buildTemplateMessageHistory(messages: readonly Message[], pending: readonly {
    id: string;
    text: string;
    hasImage?: boolean;
}[], charName: string, userName: string, events?: readonly SessionEvent[], greetingHtmlMode?: GreetingHtmlMode): {
    history: ChatMessage[];
    identities: TemplateMessageIdentity[];
};
