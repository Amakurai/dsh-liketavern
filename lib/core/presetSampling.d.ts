/**
 * 预设采样的数据边界与 ST 字段映射。
 * 只解析明确支持的字段；停止序列有界，非法值明确拒绝；不把任意预设字段透传给模型。
 * top_p 与惩罚值保留供展示/导出，是否透传仍由 callConfig 的宿主契约决定。
 */
import type { PresetSamplingSettings, SamplingSettings } from './types.js';
export declare const MAX_PRESET_STOP_SEQUENCES = 16;
export declare const MAX_PRESET_STOP_CHARS = 1024;
/** 导入、存储、导出共用严格校验；不靠 TypeScript 类型信任外部 JSON。 */
export declare function parsePresetSampling(value: unknown): PresetSamplingSettings;
/** 顶层 stop 是兼容扩展；也接收随文件附带的 ST custom_stopping_strings JSON 数组字符串。 */
export declare function importStPresetSampling(raw: Record<string, unknown>, warnings: string[]): PresetSamplingSettings | undefined;
/** 导出只包含实际定义的字段，避免给旧预设补上默认值从而意外覆盖全局配置。 */
export declare function exportStPresetSampling(value: PresetSamplingSettings | undefined): Record<string, unknown>;
/** 每轮首次组装合并并复制一次；冻结计划之后沿用这份采样快照。 */
export declare function resolvePresetSampling(global: SamplingSettings, preset: PresetSamplingSettings | undefined): SamplingSettings;
