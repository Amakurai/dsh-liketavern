/** 新会话英雄区（hero.tsx）界面文案。zh 为键全集源；en 必须同键齐全（test/i18n.test.ts 校验）。 */
export declare const zh: {
    readonly 'hero.picker.embeddedBook': "内嵌世界书";
    readonly 'hero.picker.recent': "最近使用";
    readonly 'hero.picker.selected': "已选择";
    readonly 'hero.picker.back': "返回角色选择";
    readonly 'hero.picker.manage': "导入 / 创建角色";
    readonly 'hero.picker.empty': "添加一张角色卡，选择开场白，就可以开始故事。";
    readonly 'hero.picker.more': "显示更多角色";
    readonly 'hero.characterFallback': "角色";
    readonly 'hero.creator': "作者 {name}";
    readonly 'hero.start': "开始对话";
    readonly 'hero.interactiveGreeting': "此开场白包含互动卡面，开始对话后显示。";
    readonly 'hero.greetingOptimizationActive': "入模净化已开启（{mode}）：{raw} → {prompt} 字符，省约 {pct}% Token（点击查看入模正文）";
    readonly 'hero.greetingOptimizationTip': "开场白含较多 HTML/样式代码（约 {rawTokens} tokens），可在「设置 → 提示词」开启净化，预计省约 {pct}% Token";
    readonly 'hero.prevGreeting': "上一条开场白";
    readonly 'hero.nextGreeting': "下一条开场白";
    readonly 'hero.swipeHint': "← → 切换";
    readonly 'hero.error.emptyGreetingVariant': "当前开场白为空，请先切换变体";
    readonly 'hero.error.noGreetingInput': "该角色没有开场白，请直接在下方输入";
    readonly 'hero.error.enterFailed': "未能写入开场白。会话里已有内容时请直接继续对话。";
    readonly 'hero.detailLoadFailed': "角色详情加载失败。可重新选择角色，或直接在下方输入。";
    readonly 'hero.emptyVariantHint': "当前这条开场白为空，可切换变体。";
    readonly 'hero.noGreetingHint': "该角色没有开场白。可以直接在下方输入。";
};
export declare const en: Record<keyof typeof zh, string>;
