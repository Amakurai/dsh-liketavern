import type { GreetingHtmlMode } from '../core/greetingSanitize.js';
import type { GreetingDisplayMode } from '../node/config.js';
export declare function getSpeakerHeader(): boolean;
/** true：角色消息显示头像与卡名；false：按宿主原生回复样式只画正文。 */
export declare function setSpeakerHeader(value: boolean): void;
export declare function useSpeakerHeader(): boolean;
export declare function getGlobalInteractiveCards(): boolean;
/** 全局交互卡总开关镜像（默认开启）：未完成服务端渲染的流式与回退路径据此与全局设置保持一致。 */
export declare function setGlobalInteractiveCards(value: boolean): void;
export declare function useGlobalInteractiveCards(): boolean;
export declare function getDisplaySettingsRevision(): number;
/** 全局交互卡开关、网络白名单、展示正则或预设保存后递增，驱动已挂载气泡与后台脚本重读展示配置。 */
export declare function bumpDisplaySettingsRevision(): void;
export declare function useDisplaySettingsRevision(): number;
export declare function getGreetingDisplayMode(): GreetingDisplayMode;
/** 开场白互动卡面展示位置：'inline' 对话内直接展开；'sidebar' 对话区显示按钮并在右侧边栏打开。 */
export declare function setGreetingDisplayMode(value: GreetingDisplayMode): void;
export declare function useGreetingDisplayMode(): GreetingDisplayMode;
export declare function getGreetingHtmlMode(): GreetingHtmlMode;
/** 开场白入模 HTML 净化模式镜像，供英雄区预览实时展示预计节省的 Token。 */
export declare function setGreetingHtmlMode(value: GreetingHtmlMode): void;
export declare function useGreetingHtmlMode(): GreetingHtmlMode;
/** 读取宿主当前主题明暗配色（优先 body[data-ds-dark-theme]，回退根节点 colorScheme、启动期 theme-source 与计算样式）。 */
export declare function readHostColorScheme(): 'light' | 'dark' | undefined;
/** 订阅宿主主题明暗变化：全页共享单一 MutationObserver，仅在明暗值实际变化时通知，零订阅时自动断开。 */
export declare function subscribeHostColorScheme(listener: (scheme: 'light' | 'dark' | undefined) => void): () => void;
