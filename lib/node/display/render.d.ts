/** 单条和批量气泡的读取入口。共享计算链路，分别返回完整卡面或带公共快照引用的批次。 */
import type { Context } from '@deepseek-ai/cordis';
import type { TavernSettingsScope } from '../config.js';
import type { TavernState } from '../state.js';
import type { TavernMethodResults, TavernMethodRequests } from '../../remote.js';
export declare function renderOutputText(ctx: Context, state: TavernState, settings: TavernSettingsScope, request: TavernMethodRequests['renderOutputText']): Promise<TavernMethodResults['renderOutputText']>;
/**
 * 长历史首屏一次挂载几十个气泡：合并为一批共享绑定、资产、历史与变量的读取，卡面快照、
 * 脚本库与世界书在响应中只出现一次，由客户端按引用重组。单项失败只影响该项。
 */
export declare function renderOutputTexts(ctx: Context, state: TavernState, settings: TavernSettingsScope, request: TavernMethodRequests['renderOutputTexts']): Promise<TavernMethodResults['renderOutputTexts']>;
