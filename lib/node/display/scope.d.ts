/** 单次消息展示的读取范围。按需合并历史与模板快照读取，不缓存跨请求的剧情状态。 */
import type { Context } from '@deepseek-ai/cordis';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { TavernConfigRaw } from '../config.js';
import { loadTemplateOutputs } from '../../state/template.js';
import { type GreetingDisplayRecord } from '../../state/greetingDisplay.js';
import { continuationDisplaySources } from '../../core/continuationDisplay.js';
import { getHelperWorldbookContext } from '../helperWorldbook.js';
import { loadHelperDisplaySet } from '../helperRuntime.js';
import type { TavernState } from '../state.js';
import type { ComputeJobs } from '../computeWorker.js';
import type { TemplateContext } from '../../core/template.js';
import type { TavernMethodRequests } from '../../remote.js';
export type DisplayItem = TavernMethodRequests['renderOutputTexts']['items'][number];
/** 后续步骤只拿到展示用的值和读取函数，工作区句柄留在加载器内部。 */
export interface DisplayScope {
    settings: TavernConfigRaw;
    liveEvents: readonly SessionEvent[] | undefined;
    canSwipeGreeting: boolean;
    binding(): ReturnType<TavernState['loadBinding']>;
    displayEvents(): Promise<readonly SessionEvent[]>;
    firstGreeting(): Promise<{
        seq: number;
        messageId: string;
    } | null>;
    greetingDisplay(): Promise<GreetingDisplayRecord | null>;
    continuationSources: typeof continuationDisplaySources;
    templateOutputs(ids: readonly number[]): ReturnType<typeof loadTemplateOutputs>;
    assets(): Promise<{
        renderContext: {
            rules: Awaited<ReturnType<TavernState['rulesFor']>>;
            macroCtx: ComputeJobs['renderBatch']['input']['macroCtx'];
        };
        hasRenderRegex: boolean;
        hasDepthRenderRegex: boolean;
        names: {
            char: string;
            user: string;
        };
        greetings: string[];
        cardCss: string;
    }>;
    previewContext(): Promise<{
        chatBookCorrupt: boolean;
        context: Omit<TemplateContext, 'history' | 'now' | 'seed' | 'phase'>;
    }>;
    helperSet(withSnapshot: boolean, storyId: string): ReturnType<typeof loadHelperDisplaySet>;
    helperExtras(): Promise<{
        helperScripts: Awaited<ReturnType<TavernState['getSessionHelperScripts']>>;
        helperWorldbooks: Awaited<ReturnType<typeof getHelperWorldbookContext>>;
    }>;
}
/** 调用方先等待楼层提交，随后整批固定同一份配置、绑定和在线事件。惰性读取只活到这次 RPC 结束。 */
export declare function createDisplayScope(ctx: Context, state: TavernState, settings: TavernConfigRaw, sessionId: string, items: readonly DisplayItem[]): DisplayScope;
