/** 消息读写往返适配：合并完整页集合与旧别名，验证只读字段并拒绝矛盾的新值。 */
import { helperJson } from './helperRuntime.js';
import { parseHelperSwipes } from './helperSwipes.js';
import type { HelperMessageTextEdit } from './helperChatEdits.js';
/** 自包含无外部词法引用的核心归一化函数，供 iframe 桥接经 `.toString()` 注入（兼容标识符压缩）。 */
export declare function normalizeHelperMessageInputsCore(input: unknown, lookup: (id: number) => Record<string, unknown> | undefined, json: typeof helperJson, codec: (input: unknown, json: typeof helperJson) => ReturnType<typeof parseHelperSwipes>): HelperMessageTextEdit[];
export declare function normalizeHelperMessageInputs(input: unknown, lookup: (id: number) => Record<string, unknown> | undefined, json?: typeof helperJson, codec?: typeof parseHelperSwipes): HelperMessageTextEdit[];
