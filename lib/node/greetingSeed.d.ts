/**
 * 开场白 seed：编成一轮完整 turn（start/step/message/end），seq 从 0 连续。
 * swipe 必须把这段放进 agents.create 的 seed；子会话发布后再 append 会和
 * 刚启动的 agent loop 抢号，客户端打开历史会出现 Failed to fetch。
 */
import { type AssistantMessage } from '@deepseek-ai/dsh-llm';
import { type Session, type SessionEvent } from '@deepseek-ai/dsh-session';
import type { SessionDataService } from '@deepseek-ai/dsh-session-data';
export declare function greetingMessage(text: string): AssistantMessage;
/** 脱离态编一轮开场白；调用方把返回值当作 agents.create 的 seed。不含 session/end-seed。 */
export declare function greetingTurnEvents(textOrMessage: string | AssistantMessage, service?: SessionDataService): SessionEvent[];
/** 开场白先保留空 system 首节点；宿主首次请求用真实完整提示词替换它，不伪造模型调用。 */
export declare function appendGreetingTurn(session: Session, textOrMessage: string | AssistantMessage): void;
