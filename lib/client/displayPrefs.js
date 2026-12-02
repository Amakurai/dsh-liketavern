/**
 * 客户端消息显示偏好：模块级 store + React hook。
 *
 * 偏好落在 dsh-tavern 设置的 `speakerHeader`、`interactiveCards`、`greetingDisplayMode`
 * 与 `prompts.greetingHtmlMode` 键（见 node/config.ts）。
 * 入口 apply 时经 remote.getSettings 播种，设置页加载与保存后即时同步，已渲染组件随之重绘。
 */
import { useSyncExternalStore } from 'react';
let speakerHeader = false;
const listeners = new Set();
export function getSpeakerHeader() {
    return speakerHeader;
}
/** true：角色消息显示头像与卡名；false：按宿主原生回复样式只画正文。 */
export function setSpeakerHeader(value) {
    if (value === speakerHeader)
        return;
    speakerHeader = value;
    for (const fn of [...listeners])
        fn();
}
function subscribeSpeakerHeader(fn) {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
}
export function useSpeakerHeader() {
    return useSyncExternalStore(subscribeSpeakerHeader, getSpeakerHeader, getSpeakerHeader);
}
let globalInteractiveCards = true;
const interactiveCardsListeners = new Set();
export function getGlobalInteractiveCards() {
    return globalInteractiveCards;
}
/** 全局交互卡总开关镜像（默认开启）：未完成服务端渲染的流式与回退路径据此与全局设置保持一致。 */
export function setGlobalInteractiveCards(value) {
    if (value === globalInteractiveCards)
        return;
    globalInteractiveCards = value;
    for (const fn of [...interactiveCardsListeners])
        fn();
}
function subscribeGlobalInteractiveCards(fn) {
    interactiveCardsListeners.add(fn);
    return () => {
        interactiveCardsListeners.delete(fn);
    };
}
export function useGlobalInteractiveCards() {
    return useSyncExternalStore(subscribeGlobalInteractiveCards, getGlobalInteractiveCards, getGlobalInteractiveCards);
}
let displaySettingsRevision = 0;
const displayRevisionListeners = new Set();
export function getDisplaySettingsRevision() {
    return displaySettingsRevision;
}
/** 全局交互卡开关、网络白名单、展示正则或预设保存后递增，驱动已挂载气泡与后台脚本重读展示配置。 */
export function bumpDisplaySettingsRevision() {
    displaySettingsRevision += 1;
    for (const fn of [...displayRevisionListeners])
        fn();
}
function subscribeDisplaySettingsRevision(fn) {
    displayRevisionListeners.add(fn);
    return () => {
        displayRevisionListeners.delete(fn);
    };
}
export function useDisplaySettingsRevision() {
    return useSyncExternalStore(subscribeDisplaySettingsRevision, getDisplaySettingsRevision, getDisplaySettingsRevision);
}
let greetingDisplayMode = 'inline';
const greetingDisplayModeListeners = new Set();
export function getGreetingDisplayMode() {
    return greetingDisplayMode;
}
/** 开场白互动卡面展示位置：'inline' 对话内直接展开；'sidebar' 对话区显示按钮并在右侧边栏打开。 */
export function setGreetingDisplayMode(value) {
    const normalized = value === 'sidebar' ? 'sidebar' : 'inline';
    if (normalized === greetingDisplayMode)
        return;
    greetingDisplayMode = normalized;
    for (const fn of [...greetingDisplayModeListeners])
        fn();
}
function subscribeGreetingDisplayMode(fn) {
    greetingDisplayModeListeners.add(fn);
    return () => {
        greetingDisplayModeListeners.delete(fn);
    };
}
export function useGreetingDisplayMode() {
    return useSyncExternalStore(subscribeGreetingDisplayMode, getGreetingDisplayMode, getGreetingDisplayMode);
}
let greetingHtmlMode = 'off';
const greetingHtmlModeListeners = new Set();
export function getGreetingHtmlMode() {
    return greetingHtmlMode;
}
/** 开场白入模 HTML 净化模式镜像，供英雄区预览实时展示预计节省的 Token。 */
export function setGreetingHtmlMode(value) {
    const normalized = value === 'strip-code' || value === 'plain-text' ? value : 'off';
    if (normalized === greetingHtmlMode)
        return;
    greetingHtmlMode = normalized;
    for (const fn of [...greetingHtmlModeListeners])
        fn();
}
function subscribeGreetingHtmlMode(fn) {
    greetingHtmlModeListeners.add(fn);
    return () => {
        greetingHtmlModeListeners.delete(fn);
    };
}
export function useGreetingHtmlMode() {
    return useSyncExternalStore(subscribeGreetingHtmlMode, getGreetingHtmlMode, getGreetingHtmlMode);
}
/** 读取宿主当前主题明暗配色（优先 body[data-ds-dark-theme]，回退根节点 colorScheme、启动期 theme-source 与计算样式）。 */
export function readHostColorScheme() {
    if (typeof document === 'undefined')
        return undefined;
    if (document.body?.hasAttribute?.('data-ds-dark-theme'))
        return 'dark';
    const scheme = document.documentElement?.style?.colorScheme;
    if (scheme === 'dark' || scheme === 'light')
        return scheme;
    const source = document.documentElement?.getAttribute?.('data-ds-theme-source');
    if (source === 'dark' || source === 'light')
        return source;
    // boot-theme.ts 在 system 且深色时已先挂 body[data-ds-dark-theme]；走到这里说明 system 命中浅色。
    if (source === 'system')
        return 'light';
    if (typeof getComputedStyle === 'function' && document.documentElement) {
        try {
            const computed = getComputedStyle(document.documentElement)?.colorScheme?.trim();
            if (computed === 'dark' || computed === 'light')
                return computed;
        }
        catch {
            // 非真实 DOM 节点或样式表不可读时保守回退。
        }
    }
    return undefined;
}
const hostColorSchemeListeners = new Set();
let hostColorSchemeObserver;
let lastHostColorScheme;
/** 订阅宿主主题明暗变化：全页共享单一 MutationObserver，仅在明暗值实际变化时通知，零订阅时自动断开。 */
export function subscribeHostColorScheme(listener) {
    hostColorSchemeListeners.add(listener);
    if (!hostColorSchemeObserver
        && typeof MutationObserver !== 'undefined'
        && typeof document !== 'undefined') {
        lastHostColorScheme = readHostColorScheme();
        hostColorSchemeObserver = new MutationObserver(() => {
            const next = readHostColorScheme();
            if (next === lastHostColorScheme)
                return;
            lastHostColorScheme = next;
            for (const fn of [...hostColorSchemeListeners])
                fn(next);
        });
        if (document.documentElement) {
            hostColorSchemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-ds-theme-source'] });
        }
        if (document.body) {
            hostColorSchemeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] });
        }
    }
    return () => {
        hostColorSchemeListeners.delete(listener);
        if (hostColorSchemeListeners.size === 0 && hostColorSchemeObserver) {
            hostColorSchemeObserver.disconnect();
            hostColorSchemeObserver = undefined;
            lastHostColorScheme = undefined;
        }
    };
}
