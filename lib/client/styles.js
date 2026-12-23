/**
 * 全局样式层：单一注入式样式表，收敛组件的 STYLE 块。
 * 底色/文字/阴影/动效走宿主 --dsw-* / --ds-* 令牌（每条带字面量兜底，防旧版宿主缺变量），
 * 其上是 Tavern 自己的识别层：蓝色 accent（--tavern-accent-*）、更松的间距尺度、更大的圆角、
 * 分段控件式导航。accent 只落在开关/选中态/分组刻度/图标座上，正文与控件本体仍是 dsh 的。
 * 模块加载即注入一次（幂等）；组件文件 import './styles.js' 即可。
 */
const STYLE_ID = 'dsh-tavern-ui-style';
/** 仅注入卡内沙箱的备份工具；不依赖主页面样式继承，也不覆盖卡片自身控件。 */
export const CARD_VARIABLE_STYLES = `
#dsh-tavern-variable-backup,#dsh-tavern-helper-errors{box-sizing:border-box;margin:8px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,GrayText);
  border-radius:8px;font:13px/1.5 system-ui;background:var(--dsw-alias-bg-layer-2,Canvas);color:var(--dsw-alias-label-primary,CanvasText);position:relative;z-index:1}
#dsh-tavern-variable-backup summary{cursor:pointer;min-height:28px}
#dsh-tavern-variable-backup textarea{box-sizing:border-box;display:block;width:100%;min-height:90px;margin:8px 0;font:12px/1.5 monospace}
#dsh-tavern-variable-backup button{min-height:32px;margin:4px 8px 4px 0;cursor:pointer}
#dsh-tavern-variable-editor{min-width:0;margin-top:12px;border:1px solid var(--dsw-alias-border-l2,GrayText);border-radius:6px}
#dsh-tavern-variable-editor label{display:inline-flex;align-items:center;gap:5px;margin:4px 10px 4px 0}
#dsh-tavern-variable-editor [hidden]{display:none}
#dsh-tavern-variable-editor input{max-width:100%;box-sizing:border-box}
#dsh-tavern-variable-editor [role=alert]{overflow-wrap:anywhere;white-space:pre-wrap}
#dsh-tavern-helper-errors summary{cursor:pointer}
#dsh-tavern-helper-errors pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:240px;overflow:auto;font:12px/1.5 monospace}
#dsh-tavern-helper-save{margin:8px;font:12px/1.5 system-ui;color:var(--dsw-alias-label-secondary,GrayText)}
#dsh-tavern-helper-refresh{margin:0 8px 8px;padding:4px 8px;border:1px solid var(--dsw-alias-border-l2,GrayText);border-radius:6px;background:var(--dsw-alias-bg-base,Canvas);color:var(--dsw-alias-label-primary,CanvasText);font:12px/1.5 system-ui;cursor:pointer}
`;
const STYLE = `
.dsh-tavern-scriptHost[hidden]{display:none}

/* 脚本资产页与编辑器复用宿主颜色、控件高度及分组节奏；容器宽度决定布局。 */
.dsh-tavern-messageChoices{margin-top:12px}.dsh-tavern-messageChoices>div:first-child{display:flex;flex-wrap:wrap;gap:8px}
.dsh-tavern-scriptRuntime{padding:16px;margin-bottom:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);}
.dsh-tavern-scriptRuntime h4{margin:0 0 12px;}
.dsh-tavern-scriptRuntime>div>strong,.dsh-tavern-scriptRuntime>div>span{display:block;margin-top:4px;line-height:1.6;}
.dsh-tavern-scriptRuntime ul{list-style:none;padding:0;margin:12px 0 0;}
.dsh-tavern-scriptRuntime li{padding:10px 0;border-top:1px solid var(--dsw-alias-border-l2);overflow-wrap:anywhere;}
.dsh-tavern-scriptRuntimeStatus{float:right;margin-left:12px;color:var(--dsw-alias-label-tertiary);font-size:12px;}
.dsh-tavern-scriptLibraries{display:grid;gap:12px;container-type:inline-size}
.dsh-tavern-scriptLibrary{display:grid;grid-template-columns:minmax(0,1fr) minmax(180px,230px);gap:24px;align-items:center;padding:20px;
  border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-2)}
.dsh-tavern-scriptLibraryIntro{display:grid;gap:8px;min-width:0}
.dsh-tavern-scriptLibraryIntro h4{margin:0;font-size:15px;line-height:22px;font-weight:600}
.dsh-tavern-scriptLibraryActions{display:flex;flex-direction:column;align-items:stretch;gap:10px;min-width:0}
.dsh-tavern-scriptLibraryActions>.dsh-tavern-btn{width:100%;min-height:36px}
.dsh-tavern-scriptToolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin:16px 0}
.dsh-tavern-scriptTools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;min-width:0}
.dsh-tavern-scriptTools>input{flex:1;min-width:120px}
.dsh-tavern-scriptEditor{display:grid;grid-template-columns:210px minmax(0,1fr);gap:24px;min-height:380px;container-type:inline-size}
.dsh-tavern-scriptSidebar{display:flex;flex-direction:column;align-self:start;gap:12px;min-width:0;padding:14px;
  border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2)}
.dsh-tavern-scriptListHead{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px}
.dsh-tavern-scriptTree{max-height:52vh;overflow:auto;display:flex;flex-direction:column;gap:4px}
.dsh-tavern-scriptItem{display:flex;align-items:center;gap:6px;border-radius:8px;padding:4px 6px;border:1px solid transparent;min-width:0}
.dsh-tavern-scriptItem>.dsh-tavern-btn{flex:1;min-width:0;padding:6px 2px;justify-content:flex-start;text-align:left;border:0;border-radius:0;
  box-shadow:none;background:transparent;font-size:13px;height:auto;white-space:normal;overflow-wrap:anywhere}
.dsh-tavern-scriptItem:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-tavern-scriptItem[data-selected="true"]{border-color:var(--tavern-accent-border);background:var(--tavern-accent-softer)}
.dsh-tavern-scriptItem[data-selected="true"]>.dsh-tavern-btn{color:var(--tavern-accent-strong)}
.dsh-tavern-scriptItem[data-folder="true"]>.dsh-tavern-btn{font-weight:600}
.dsh-tavern-scriptChild{margin-left:12px;border-left-color:var(--dsw-alias-border-l2)}
.dsh-tavern-scriptState{flex:none;font-size:10px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dsh-tavern-scriptDetail{min-width:0;display:flex;flex-direction:column;gap:12px}
.dsh-tavern-scriptDetail [hidden]{display:none}
.dsh-tavern-scriptDetail .dsh-tavern-navPills{align-self:flex-start;margin:8px 0 0}
.dsh-tavern-scriptDetail .dsh-tavern-input{max-width:100%;box-sizing:border-box;font-size:13px}
.dsh-tavern-scriptDetail .dsh-tavern-row{padding:10px 0;gap:12px}
.dsh-tavern-scriptDetail .dsh-tavern-rowText{padding-right:12px}
.dsh-tavern-scriptDetail .dsh-tavern-rowControl:has(>input){width:240px;max-width:60%}
.dsh-tavern-scriptDetail .dsh-tavern-rowControl>input{width:100%;min-height:36px}
.dsh-tavern-scriptDetail textarea{display:block;width:100%;min-height:100px;padding:12px;resize:vertical;font-family:inherit}
.dsh-tavern-scriptDetail textarea.dsh-tavern-scriptCode{min-height:240px;font-family:ui-monospace,Consolas,monospace}
.dsh-tavern-scriptDetail details{margin-top:12px}
.dsh-tavern-scriptDetail summary{cursor:pointer;font-size:13px;color:var(--dsw-alias-label-secondary);padding:8px 0}
.dsh-tavern-saveBar:has(.dsh-tavern-scriptSaveStatus){width:100%;box-sizing:border-box}
.dsh-tavern-scriptEditor[data-empty="true"]{min-height:280px}
.dsh-tavern-scriptCode{min-height:300px;font:13px/1.7 ui-monospace,Consolas,monospace;tab-size:2;resize:vertical}
.dsh-tavern-scriptFolderNote{display:flex;flex-direction:column;align-items:flex-start;gap:16px;padding:20px 0}
.dsh-tavern-scriptSaveStatus{margin-right:auto;font-size:12px;color:var(--dsw-alias-label-secondary);align-self:center}
@container (max-width:440px){.dsh-tavern-scriptLibrary{grid-template-columns:1fr;gap:16px;padding:16px}}
@media(max-width:680px){.dsh-tavern-scriptDetail .dsh-tavern-rowControl:has(>input){width:100%;max-width:100%}.dsh-tavern-scriptEditor{grid-template-columns:1fr;gap:16px}.dsh-tavern-scriptTree{max-height:150px}.dsh-tavern-scriptCode{min-height:220px}.dsh-tavern-scriptSaveStatus{flex-basis:100%}}
/* 编辑器与剧情上下文：边界信息持续可见，正文与操作在窄容器内自然换行。 */
.dsh-tavern-editorFields{border:0;margin:0;padding:0;min-width:0}
.dsh-tavern-draftStatus{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 14px;padding:7px 12px;border-radius:12px;
  font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary, inherit);
  background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.08));
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18))}
.dsh-tavern-draftStatusText{flex:1;min-width:0}
.dsh-tavern-draftStatus .dsh-tavern-errText{margin:0}
.dsh-tavern-cardBackupBar{display:flex;justify-content:flex-end;margin:6px 0 12px}
.dsh-tavern-storyContext{display:flex;flex-direction:column;gap:8px;padding:16px;border-radius:14px;
  background:var(--tavern-accent-softer);border:1px solid var(--tavern-accent-border);font-size:13px;line-height:21px;overflow-wrap:anywhere}
.dsh-tavern-storyContextTitle{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.dsh-tavern-pickerList{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(250px,100%),1fr));gap:10px}
.dsh-tavern-pickerItem{appearance:none;display:flex;align-items:center;gap:12px;padding:14px;min-width:0;text-align:left;
  font:inherit;color:var(--dsw-alias-label-primary, CanvasText);background:var(--dsw-alias-bg-layer-2, Canvas);
  border:1px solid var(--dsw-alias-border-l2, GrayText);border-radius:14px;cursor:pointer}
.dsh-tavern-pickerItem:hover,.dsh-tavern-pickerItem[aria-pressed="true"]{border-color:var(--tavern-accent-border);background:var(--tavern-accent-softer)}
.dsh-tavern-pickerItem:disabled{opacity:.6;cursor:wait}
.dsh-tavern-pickerText{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}
.dsh-tavern-pickerText strong{font-size:15px;overflow-wrap:anywhere}
.dsh-tavern-pickerText>span{font-size:12px;color:var(--dsw-alias-label-secondary, inherit);overflow-wrap:anywhere}
.dsh-tavern-greetingEntry{display:flex;flex-direction:column;gap:8px;padding:12px 0;border-bottom:1px solid var(--dsw-alias-border-l1, GrayText)}
.dsh-tavern-greetingEntry>button{align-self:flex-end}

/* ========== 基础 ========== */
.dsh-tavern-ui,.dsh-tavern-speech,.dsh-tavern-actionGroup{
  /* Tavern 识别色：蓝（solid/strong 跟随宿主 business-primary 令牌，深浅色自适应）。
     solid 用于开关/刻度等小面积；soft 系用于选中底色与图标座。 */
  --tavern-accent:var(--dsw-alias-state-business-primary, #4176e6);
  --tavern-accent-strong:var(--dsw-alias-state-business-primary, #4176e6);
  --tavern-accent-soft:rgba(65,118,230,.12);
  --tavern-accent-softer:rgba(65,118,230,.07);
  --tavern-accent-border:rgba(65,118,230,.32);
}
.dsh-tavern-ui{color:var(--dsw-alias-label-primary, inherit);color-scheme:inherit}
.dsh-tavern-panel{max-width:880px;container-type:inline-size;container-name:tavern-panel}
/* 宿主设置弹窗右侧滚动区预留稳定滚动条槽位（兼容 0.1.2 两子项与 0.2.2+ 四子项网格壳），避免短/长页签切换时容器宽度跳变 */
[role="dialog"][aria-modal="true"]:has(>nav:first-child):has(>nav+div:last-child):has(.dsh-tavern-panel)>nav+div>div:last-child,
[role="dialog"][aria-modal="true"]:has(>nav+div+div):has(.dsh-tavern-panel)>nav+div+div:last-child{scrollbar-gutter:stable}
.dsh-tavern-ui ::selection{background:var(--dsw-alias-bg-multi-select, rgba(84,85,87,.55));color:var(--dsw-alias-label-primary, #fff)}
.dsh-tavern-ui input,.dsh-tavern-ui textarea,.dsh-tavern-ui select{
  color:var(--dsw-alias-label-primary, CanvasText);
  background:var(--dsw-alias-bg-layer-2, Field);
  color-scheme:inherit;
}
.dsh-tavern-ui select option,.dsh-tavern-ui option{
  color:var(--dsw-alias-label-primary, CanvasText);
  background:var(--dsw-alias-bg-layer-2, Field);
}

/* ========== 动效（时长/曲线走宿主档位） ========== */
@keyframes dsh-tavern-fade-up{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@keyframes dsh-tavern-spin{to{transform:rotate(360deg)}}
@keyframes dsh-tavern-shimmer{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
.dsh-tavern-rise{animation:dsh-tavern-fade-up var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease)}
.dsh-tavern-spin{display:inline-flex;animation:dsh-tavern-spin .9s linear infinite}
.dsh-tavern-btnLoading{display:inline-flex;align-items:center;gap:6px}
.dsh-tavern-spinner{width:12px;height:12px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;
  box-sizing:border-box;display:inline-block;flex:none;animation:dsh-tavern-spin .8s linear infinite}
@media (prefers-reduced-motion: reduce){
  .dsh-tavern-rise,.dsh-tavern-spin,.dsh-tavern-spinner,
  .dsh-tavern-skeleton,.dsh-tavern-skeleton::after,
  .dsh-tavern-reason,.dsh-tavern-reason *,.dsh-tavern-reason *::before,.dsh-tavern-reason *::after,
  .dsh-tavern-fold,.dsh-tavern-fold *,.dsh-tavern-fold *::before,.dsh-tavern-fold *::after,.dsh-tavern-speechHtml,
  .dsh-tavern-ui,.dsh-tavern-ui *,.dsh-tavern-ui *::before,.dsh-tavern-ui *::after,
  .dsh-tavern-speech,.dsh-tavern-speech *,.dsh-tavern-speech *::before,.dsh-tavern-speech *::after,
  .dsh-tavern-actionGroup,.dsh-tavern-actionGroup *,.dsh-tavern-actionGroup *::before,.dsh-tavern-actionGroup *::after{
    animation-duration:.01ms !important;animation-iteration-count:1 !important;transition-duration:.01ms !important}
}

/* ========== 可访问性 ========== */
.dsh-tavern-ui button:focus-visible,.dsh-tavern-ui [role="button"]:focus-visible,.dsh-tavern-ui summary:focus-visible,
.dsh-tavern-speech button:focus-visible,.dsh-tavern-speech summary:focus-visible,
.dsh-tavern-reason>summary:focus-visible,.dsh-tavern-actionGroup button:focus-visible{
  outline:2px solid var(--dsw-alias-state-business-primary, #4176e6);outline-offset:2px}
.dsh-tavern-ui input:focus-visible,.dsh-tavern-ui textarea:focus-visible{
  outline:2px solid var(--dsw-alias-state-business-primary, #4176e6);outline-offset:-1px;border-color:transparent}

/* ========== 滚动区（对齐宿主 8px 滚动条皮肤） ========== */
.dsh-tavern-scroll{scrollbar-width:thin;
  scrollbar-color:var(--dsh-scrollbar-thumb, var(--dsw-alias-border-l3, rgba(128,128,128,.4))) transparent}
.dsh-tavern-scroll::-webkit-scrollbar{width:8px;height:8px}
.dsh-tavern-scroll::-webkit-scrollbar-thumb{
  background:var(--dsh-scrollbar-thumb, var(--dsw-alias-border-l3, rgba(128,128,128,.4)));border-radius:4px}
.dsh-tavern-scroll::-webkit-scrollbar-thumb:hover{
  background:var(--dsh-scrollbar-thumb-hover, var(--dsw-alias-border-l4, rgba(128,128,128,.55)))}
.dsh-tavern-scroll::-webkit-scrollbar-track{background:transparent}

/* ========== 面板骨架 ========== */
.dsh-tavern-section{display:flex;flex-direction:column;gap:16px;min-width:0}
.dsh-tavern-section+.dsh-tavern-section{margin-top:28px}
.dsh-tavern-aboutProject{border:1px solid var(--dsw-alias-border-l2);border-radius:16px;padding:20px;min-width:0}
.dsh-tavern-aboutName{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:20px;font-weight:600;margin-bottom:12px}
.dsh-tavern-aboutLink{color:var(--tavern-accent-strong);text-underline-offset:4px;overflow-wrap:anywhere}
.dsh-tavern-aboutLink:focus-visible{outline:2px solid var(--tavern-accent-strong);outline-offset:4px;border-radius:3px}
.dsh-tavern-aboutNote{margin:12px 0 0;line-height:1.6}
.dsh-tavern-aboutSource{display:flex;align-items:flex-start;gap:10px;flex-wrap:wrap;line-height:1.6;margin-top:14px}
.dsh-tavern-aboutStatus{margin:0;line-height:1.6}
.dsh-tavern-aboutInstructions{display:flex;flex-direction:column;align-items:flex-start;gap:12px;min-width:0;line-height:1.6}
.dsh-tavern-aboutInstructions h4,.dsh-tavern-aboutInstructions p{margin:0}
.dsh-tavern-aboutCommand{box-sizing:border-box;width:100%;margin:0;padding:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;
  background:var(--dsw-alias-bg-base);white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;font-size:12px}
/* 页面头：标题 + 一句话简介，和内容之间留足距离，不再挤在一起 */
.dsh-tavern-pageHead{display:flex;flex-direction:column;gap:7px;margin:2px 0 6px;max-width:68ch}
.dsh-tavern-pageTitle{margin:0;font-size:19px;font-weight:600;line-height:27px;letter-spacing:.01em;
  color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-pageIntro{margin:0;font-size:13px;line-height:21px;color:var(--dsw-alias-label-tertiary, inherit)}
.dsh-tavern-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-bottom:10px}
/* 分组小标题：左侧蓝色小刻度是 Tavern 的签名元素 */
.dsh-tavern-groupHead{display:flex;align-items:center;gap:8px;margin:22px 0 10px;
  font-size:13px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-secondary, inherit)}
.dsh-tavern-groupHead:before{content:"";flex:none;width:3px;height:12px;border-radius:2px;
  background:var(--tavern-accent, #4176e6)}
.dsh-tavern-groupHead:first-child{margin-top:0}

/* 页签导航：圆角分段控件（pill track），区别于宿主通用设置的下划线页签 */
.dsh-tavern-navPills{box-sizing:border-box;display:inline-flex;align-self:flex-start;flex-wrap:wrap;gap:2px;max-width:100%;padding:4px;margin:2px 0 20px;
  border-radius:19px;border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22));
  background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.1))}
.dsh-tavern-navPill{appearance:none;height:30px;padding:0 9px;border:1px solid transparent;border-radius:999px;background:transparent;
  font:inherit;font-size:12.5px;font-weight:500;line-height:20px;white-space:nowrap;cursor:pointer;
  color:var(--dsw-alias-label-secondary, var(--dsw-alias-label-tertiary, inherit));
  transition:color var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    background var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease),
    border-color var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease),
    box-shadow var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease)}
.dsh-tavern-navPill:hover{color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-navPill[data-active="true"]{color:var(--dsw-alias-label-primary, inherit);
  background:var(--dsw-alias-bg-base, #fff);
  border-color:var(--tavern-accent-border, rgba(65,118,230,.32));
  box-shadow:var(--dsw-shadow-lv1, 0 1px 3px rgba(0,0,0,.14))}
/* 子导航（设置页内的第二级）：单行横向滚动防英文折两行，隐藏原生滚动条 */
.dsh-tavern-navPills.is-sub{display:flex;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;-ms-overflow-style:none;
  padding:3px;margin:-4px 0 18px;border-radius:16px}
.dsh-tavern-navPills.is-sub::-webkit-scrollbar{display:none}
.dsh-tavern-navPills.is-sub .dsh-tavern-navPill{flex:none;height:26px;padding:0 10px;font-size:12px;line-height:18px}

/* ========== 设置行（标题 + 说明 + 右侧胶囊控件；行间留高、分隔线压淡） ========== */
.dsh-tavern-row{display:flex;align-items:center;gap:16px;padding:18px 2px;
  border-bottom:1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.14))}
.dsh-tavern-row:last-child{border-bottom:none}
.dsh-tavern-rowText{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px;padding-right:48px}
.dsh-tavern-rowTitle{font-size:14px;font-weight:400;line-height:22px;color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-rowDesc{font-size:12px;line-height:19px;color:var(--dsw-alias-label-tertiary, inherit)}
.dsh-tavern-rowControl{flex:none;min-width:0}
.dsh-tavern-rowControl .dsh-tavern-select{width:240px}
.dsh-tavern-row.is-stacked{flex-direction:column;align-items:stretch}
.dsh-tavern-row.is-stacked .dsh-tavern-rowText{padding-right:0}
.dsh-tavern-row.is-stacked .dsh-tavern-rowControl{width:100%}
.dsh-tavern-row.is-stacked .dsh-tavern-rowControl .dsh-tavern-select{width:100%}
/* 双列紧凑设置行（如采样数值对）：两项并排，每项独立底部分隔线且空余尾格不画悬空线 */
.dsh-tavern-rowGrid{display:grid;grid-template-columns:repeat(2, minmax(0, 1fr));column-gap:24px;row-gap:4px}
.dsh-tavern-rowGrid>.dsh-tavern-row{padding:14px 2px;gap:12px;
  border-bottom:1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.14))}
.dsh-tavern-rowGrid .dsh-tavern-rowText{padding-right:0}
/* 分组保存行：与上方表单一条淡分隔，操作左齐 */
/* 设置和编辑弹窗有不同的表面底色；保存行随内容排布，避免吸底遮挡以及跨主题黑色块。 */
.dsh-tavern-saveBar{position:static;background:transparent;display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:6px;padding:16px 0 12px;
  border-top:1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.14))}
.dsh-tavern-saveBar.is-inline{margin:0;padding:12px 0 0}
.dsh-tavern-regexCustom{display:flex;flex-direction:column;gap:12px;min-width:0;padding:16px;
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));border-radius:14px}
.dsh-tavern-regexCustom>.dsh-tavern-groupHead,.dsh-tavern-regexPresets>.dsh-tavern-groupHead{margin:0}
.dsh-tavern-regexEmpty{display:flex;flex-direction:column;gap:4px;align-items:flex-start;padding:4px 0 8px}
.dsh-tavern-regexPresets{display:flex;flex-direction:column;gap:14px;min-width:0;margin-top:4px}
.dsh-tavern-regexPreset{display:flex;flex-direction:column;gap:8px;min-width:0}
.dsh-tavern-regexPreset>.dsh-tavern-fieldLabel{line-height:19px;overflow-wrap:anywhere}

/* ========== 卡片与列表 ========== */
/* 通用卡片容器（预设/人设的内联编辑卡等）；网格版海报卡与瓦片行见后文专节 */
.dsh-tavern-card{display:flex;flex-direction:column;gap:12px;padding:18px 20px;border-radius:16px;
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));
  background:var(--dsw-alias-bg-layer-3, transparent);min-width:0;
  transition:border-color var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease),
    background var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease),
    transform var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    box-shadow var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-card:hover{border-color:var(--dsw-alias-label-dimmed, #888)}
.dsh-tavern-cardName{flex:1;min-width:0;font-size:14px;font-weight:500;line-height:22px;
  color:var(--dsw-alias-label-primary, inherit);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tavern-badge{display:inline-flex;align-items:center;flex:none;height:20px;padding:0 8px;border-radius:999px;
  font-size:11px;line-height:20px;color:var(--dsw-alias-label-secondary, inherit);
  background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.12));
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.25))}
.dsh-tavern-badge.is-accent{color:var(--tavern-accent-strong, #4176e6);
  background:var(--tavern-accent-softer, rgba(65,118,230,.07));
  border-color:var(--tavern-accent-border, rgba(65,118,230,.32))}
.dsh-tavern-badge.is-danger{color:var(--dsw-alias-state-error-primary, #ec1313);
  border-color:var(--dsw-alias-state-error-primary, #ec1313)}
.dsh-tavern-list{display:flex;flex-direction:column;gap:10px}

/* 空态（圆底图标 + 标题 + 说明）；图标座用蓝色 soft，是空页里唯一的色彩点 */
.dsh-tavern-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:52px 20px;text-align:center}
.dsh-tavern-empty.is-compact{padding:28px 14px}
.dsh-tavern-emptyIcon{display:flex;align-items:center;justify-content:center;width:64px;height:64px;margin-bottom:6px;
  border-radius:50%;background:var(--tavern-accent-soft, rgba(65,118,230,.12));
  color:var(--tavern-accent-strong, #4176e6)}
.dsh-tavern-emptyTitle{font-size:14px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-secondary, inherit)}
.dsh-tavern-emptyDesc{font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary, inherit);max-width:44ch}

/* ========== 头像（img 或首字符 fallback，不再是灰块） ========== */
.dsh-tavern-avatar{width:var(--tavern-avatar-s, 40px);height:var(--tavern-avatar-s, 40px);flex:none;
  border-radius:28%;overflow:hidden;display:inline-flex;align-items:center;justify-content:center;
  background:var(--tavern-accent-soft, rgba(65,118,230,.12));color:var(--tavern-accent-strong, #4176e6);
  font-size:calc(var(--tavern-avatar-s, 40px) * .42);font-weight:500;line-height:1;user-select:none}
.dsh-tavern-avatar>img{width:100%;height:100%;object-fit:cover;display:block}

/* ========== 控件 ========== */
/* 宿主 Button 只设置字号，显式继承字体以免 Windows 的表单默认字体混入正文。 */
.dsh-tavern-btn{font-family:inherit}
.dsh-tavern-file{display:inline-flex}
.dsh-tavern-select{display:block;width:100%;min-width:0;max-width:100%}
.dsh-tavern-select > span{display:block;width:100%}
/* 36px 胶囊选择器（对齐通用设置的 .selector） */
.dsh-tavern-pillSelect{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:space-between;gap:12px;
  width:100%;min-width:0;height:36px;padding:0 15px;border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.2));border-radius:18px;cursor:pointer;text-align:left;
  background:var(--dsw-alias-bg-module-platform, rgba(128,128,128,.14));
  color:var(--dsw-alias-label-primary, inherit);font:inherit;font-size:14px;line-height:22px;
  transition:background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-pillSelect:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.18))}
.dsh-tavern-pillSelect:disabled{opacity:.4;cursor:default}
.dsh-tavern-pillSelect.is-sm{height:28px;padding:0 10px;border-radius:14px;font-size:13px;line-height:20px}
.dsh-tavern-pillSelectLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tavern-pillSelectChevron{flex:none;color:var(--dsw-alias-label-caption, #888);
  transition:transform var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-pillSelect[aria-expanded="true"] .dsh-tavern-pillSelectChevron{transform:rotate(180deg)}

/* 开关：开启态落蓝色 accent，是控件层唯一的品牌色出口 */
.dsh-tavern-toggle{appearance:none;flex:none;width:36px;height:20px;padding:2px;border:0;border-radius:20px;
  background:var(--dsw-alias-border-l4, rgba(128,128,128,.35));cursor:pointer;
  transition:background var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease)}
.dsh-tavern-toggle.is-on{background:var(--tavern-accent, #4176e6)}
.dsh-tavern-toggle:disabled{opacity:.4;cursor:default}
.dsh-tavern-toggle:after{content:"";display:block;width:16px;height:16px;border-radius:50%;
  background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.18);
  transition:transform var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease)}
.dsh-tavern-toggle.is-on:after{transform:translateX(16px)}

/* 28px 圆形幽灵图标钮（对齐宿主消息操作钮） */
.dsh-tavern-iconBtn{width:28px;height:28px;padding:6px;border:none;border-radius:28px;display:inline-flex;
  align-items:center;justify-content:center;background:0 0;cursor:pointer;
  color:var(--dsw-alias-label-tertiary, inherit);
  transition:background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    color var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-iconBtn:hover{background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.16));
  color:var(--dsw-alias-label-secondary, inherit)}
.dsh-tavern-iconBtn.is-danger:hover{color:var(--dsw-alias-state-error-primary, #ec1313);
  background:var(--dsw-alias-interactive-bg-hover-danger, rgba(236,19,19,.06))}
.dsh-tavern-iconBtn:disabled{opacity:.4;cursor:default;background:0 0}

/* 搜索框（38px 胶囊 + 前导图标） */
.dsh-tavern-search{box-sizing:border-box;max-width:100%;display:flex;align-items:center;gap:8px;width:100%;min-width:0;height:38px;padding:0 14px;
  border-radius:19px;border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.25));
  background:var(--dsw-alias-bg-layer-2, transparent)}
.dsh-tavern-search:focus-within{border-color:var(--dsw-alias-state-business-primary, #4176e6)}
.dsh-tavern-search input{flex:1;min-width:0;border:0;background:transparent;padding:0;font:inherit;font-size:13px;
  outline:none;color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-search input:focus-visible{outline:none}
.dsh-tavern-search input::placeholder{color:var(--dsw-alias-label-caption, #888)}
.dsh-tavern-searchIcon{flex:none;color:var(--dsw-alias-label-tertiary, inherit)}
.dsh-tavern-searchClear{appearance:none;flex:none;width:22px;height:22px;padding:0;margin-right:-4px;border:0;border-radius:999px;
  display:inline-flex;align-items:center;justify-content:center;background:transparent;cursor:pointer;
  color:var(--dsw-alias-label-tertiary, inherit);
  transition:background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    color var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-searchClear:hover{background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.16));
  color:var(--dsw-alias-label-primary, inherit)}
/* 行内文字按钮（空结果态的「清空搜索」等）：继承正文色 + 下划线提示可点 */
.dsh-tavern-linkBtn{appearance:none;border:0;background:0 0;padding:0;font:inherit;font-size:inherit;line-height:inherit;
  color:var(--dsw-alias-label-secondary, inherit);cursor:pointer;text-decoration:underline;
  text-underline-offset:2px}
.dsh-tavern-linkBtn:hover{color:var(--dsw-alias-label-primary, inherit)}

/* 筛选 chip 行 */
.dsh-tavern-filters{display:flex;flex-wrap:wrap;gap:8px}
.dsh-tavern-chip{appearance:none;height:28px;padding:0 13px;border-radius:999px;
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.25));
  background:transparent;color:var(--dsw-alias-label-secondary, inherit);font:inherit;font-size:12px;cursor:pointer;
  transition:background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    border-color var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    color var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-chip:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.14))}
.dsh-tavern-chip:disabled{opacity:.4;cursor:default}
.dsh-tavern-chip[data-active="true"]{background:var(--tavern-accent-soft, rgba(65,118,230,.12));
  color:var(--dsw-alias-label-primary, inherit);
  border-color:var(--tavern-accent-border, rgba(65,118,230,.32))}
/* 多选 chip（CheckChips）：选中时前缀对勾，与单选筛选 chip 区分 */
.dsh-tavern-chip.is-check[data-active="true"]:before{content:'✓ ';font-weight:600;
  color:var(--tavern-accent-strong, #4176e6)}

/* ========== 角色海报卡（封面 + 底部渐变名条） ========== */
.dsh-tavern-charGrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(208px,100%),1fr));gap:16px;margin:0;padding:0;list-style:none}
.dsh-tavern-charCard{position:relative;display:flex;flex-direction:column;border-radius:18px;overflow:hidden;min-width:0;
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));
  background:var(--dsw-alias-bg-layer-3, transparent);
  transition:border-color var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease),
    transform var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    box-shadow var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-charCard:hover,.dsh-tavern-charCard:has(>.dsh-tavern-charCardBody:focus-visible){
  border-color:var(--tavern-accent-border, rgba(65,118,230,.32));
  transform:translateY(-2px);box-shadow:var(--dsw-shadow-lv2, 0 4px 12px rgba(0,0,0,.04))}
.dsh-tavern-charCard:active{transform:none;box-shadow:none}
.dsh-tavern-charCardBody{appearance:none;border:0;padding:0;margin:0;background:transparent;font:inherit;color:inherit;text-align:left;
  width:100%;height:100%;display:block;position:relative;box-sizing:border-box;border-radius:inherit}
button.dsh-tavern-charCardBody{cursor:pointer}
button.dsh-tavern-charCardBody:disabled{cursor:default}
/* overflow:hidden 会裁掉全局 focus 轮廓，内缩到卡内 */
.dsh-tavern-ui button.dsh-tavern-charCardBody:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary, #4176e6);outline-offset:-2px}
.dsh-tavern-charCardCover{display:block;position:relative;height:168px;flex:none;overflow:hidden;
  background:linear-gradient(135deg,
    var(--tavern-accent-softer, rgba(65,118,230,.07)),
    var(--dsw-alias-bg-layer-3, rgba(128,128,128,.2)))}
.dsh-tavern-charCardCover>img{width:100%;height:100%;object-fit:cover;display:block;
  transition:transform .3s var(--ds-ease-in-out, ease)}
.dsh-tavern-charCard:hover .dsh-tavern-charCardCover>img,.dsh-tavern-charCardBody:focus-visible .dsh-tavern-charCardCover>img{transform:scale(1.04)}
.dsh-tavern-charCardInitial{width:100%;height:100%;display:flex;align-items:center;justify-content:center;padding-bottom:30px;
  font-size:46px;font-weight:600;color:var(--tavern-accent-strong, #4176e6);user-select:none}
/* 名条压在封面底部渐变上；渐变同时压暗图片和浅色兜底封面，明暗主题下白字都可读 */
.dsh-tavern-charCardBar{position:absolute;left:0;right:0;bottom:0;padding:32px 14px 12px;min-width:0;
  display:flex;flex-direction:column;gap:2px;
  background:linear-gradient(to top, rgba(15,15,15,.82), rgba(15,15,15,0))}
.dsh-tavern-charCardName{display:block;font-size:15px;font-weight:600;line-height:22px;color:#fff;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tavern-charCardMeta{display:block;font-size:12px;line-height:17px;color:rgba(255,255,255,.78);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tavern-charCardActions{position:absolute;top:10px;right:10px;z-index:2;display:flex;gap:4px;opacity:.78;
  transition:opacity var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-charCard.is-archived .dsh-tavern-charCardActions{opacity:.92}
.dsh-tavern-charCard:hover .dsh-tavern-charCardActions,.dsh-tavern-charCard:focus-within .dsh-tavern-charCardActions{opacity:1}
/* 封面上的操作钮：暗底玻璃感，图片与浅色封面上都可读 */
.dsh-tavern-coverBtn{width:28px;height:28px;padding:6px;border:none;border-radius:999px;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;
  background:rgba(20,20,20,.55);color:#fff;
  transition:background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-coverBtn:hover{background:rgba(20,20,20,.78)}
.dsh-tavern-coverBtn.is-danger:hover{background:var(--dsw-alias-state-error-primary, #ec1313)}
.dsh-tavern-coverBtn:disabled{opacity:.4;cursor:default}

/* ========== 资产瓦片（世界书 / 预设 / 人设的一行式条目） ========== */
.dsh-tavern-tile{display:flex;align-items:center;gap:14px;padding:14px 16px;border-radius:16px;min-width:0;cursor:pointer;
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));
  background:var(--dsw-alias-bg-layer-3, transparent);
  transition:border-color var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease),
    transform var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    box-shadow var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-tile:has(>.dsh-tavern-tileTrigger){cursor:default}
.dsh-tavern-tile:hover,.dsh-tavern-tile:focus-visible,.dsh-tavern-tile:has(>.dsh-tavern-tileTrigger:focus-visible){
  border-color:var(--tavern-accent-border, rgba(65,118,230,.32));
  transform:translateY(-1px);box-shadow:var(--dsw-shadow-lv1, 0 2px 4px rgba(0,0,0,.05))}
.dsh-tavern-tile:active{transform:none;box-shadow:none}
.dsh-tavern-tileTrigger{appearance:none;border:0;padding:0;margin:0;background:transparent;color:inherit;font:inherit;text-align:left;
  display:flex;align-items:center;gap:12px;flex:1;min-width:0;cursor:pointer;border-radius:10px}
.dsh-tavern-tileTrigger:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary, #4176e6);outline-offset:2px}
.dsh-tavern-tileTrigger:disabled{opacity:.6;cursor:default}
/* 图标座：蓝色 soft 底，是列表行的识别点 */
.dsh-tavern-tileIcon{width:42px;height:42px;flex:none;border-radius:12px;
  display:inline-flex;align-items:center;justify-content:center;
  background:var(--tavern-accent-soft, rgba(65,118,230,.12));
  color:var(--tavern-accent-strong, #4176e6)}
.dsh-tavern-tileMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.dsh-tavern-tileTitleRow{display:flex;align-items:center;gap:8px;min-width:0}
.dsh-tavern-tileName{min-width:0;font-size:14px;font-weight:500;line-height:21px;
  color:var(--dsw-alias-label-primary, inherit);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tavern-tileSub{font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary, inherit);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tavern-tileActions{display:flex;flex:none;align-items:center;gap:4px}

/* ========== 输入类 ========== */
.dsh-tavern-input{box-sizing:border-box;min-height:32px;border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.3));
  background:var(--dsw-alias-bg-layer-2, transparent);color:var(--dsw-alias-label-primary, inherit);
  border-radius:10px;padding:4px 10px;font-size:12px;color-scheme:inherit}
.dsh-tavern-textarea{width:100%;box-sizing:border-box;resize:vertical;min-height:96px;padding:10px 12px;
  font-size:13px;line-height:21px;font-family:inherit}
.dsh-tavern-codeFont{font-family:var(--ds-font-family-code, 'SF Mono', Consolas, monospace)}

/* ========== 世界书条目 accordion ========== */
.dsh-tavern-entry{border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));
  background:var(--dsw-alias-bg-layer-3, transparent);border-radius:14px;overflow:hidden;
  transition:border-color var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease),
    background var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease),
    opacity var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease)}
.dsh-tavern-entry.is-open{background:var(--dsw-alias-bg-layer-2, transparent);
  border-color:var(--dsw-alias-label-dimmed, #888)}
.dsh-tavern-entry.is-off .dsh-tavern-entryTitle{opacity:.55}
.dsh-tavern-entryHead{box-sizing:border-box;display:flex;align-items:center;gap:12px;width:100%;padding:13px 16px;border:0;
  background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer;
  transition:background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-entryHead:hover{background:var(--dsw-alias-interactive-bg-hover, transparent)}
.dsh-tavern-entryTrigger{appearance:none;display:flex;align-items:center;gap:12px;flex:1;min-width:0;padding:0;border:0;
  background:0 0;color:inherit;font:inherit;text-align:left;cursor:pointer;border-radius:8px}
.dsh-tavern-entryMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.dsh-tavern-entryTitle{font-size:14px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary, inherit);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tavern-entrySub{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary, inherit);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tavern-entryBadges{display:flex;flex:none;align-items:center;gap:6px}
.dsh-tavern-chevron{flex:none;color:var(--dsw-alias-label-tertiary, inherit);
  transition:transform var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease)}
.dsh-tavern-chevron.is-open{transform:rotate(180deg)}
.dsh-tavern-entryBody{display:flex;flex-direction:column;gap:12px;padding:2px 16px 16px}
/* 展开/收起动画容器（grid-rows 手法，内容始终渲染） */
.dsh-tavern-collapse{display:grid;grid-template-rows:0fr;
  transition:grid-template-rows var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease)}
.dsh-tavern-collapse.is-open{grid-template-rows:1fr}
.dsh-tavern-collapseInner{overflow:hidden;min-height:0}

/* ========== 表单 ========== */
.dsh-tavern-field{display:flex;flex-direction:column;gap:7px;min-width:0;margin-bottom:14px}
.dsh-tavern-fieldLabel{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary, inherit)}
/* 编辑器头部的元信息行：说明文字 + 状态徽标（如「未保存」）并排 */
.dsh-tavern-editorMeta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.dsh-tavern-field .dsh-tavern-input,.dsh-tavern-field .dsh-tavern-select,.dsh-tavern-field textarea{
  width:100%;min-width:0;max-width:100%;box-sizing:border-box}
.dsh-tavern-fieldRow{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px 14px}
.dsh-tavern-fieldRow .dsh-tavern-field{margin-bottom:0}
.dsh-tavern-inlineChecks{display:flex;flex-wrap:wrap;gap:10px 18px;font-size:13px;color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-inlineChecks label{display:inline-flex;align-items:center;gap:9px;padding:4px 0;cursor:pointer}
.dsh-tavern-pager{display:flex;align-items:center;justify-content:center;gap:14px;padding:8px 0}
.dsh-tavern-stickyBar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:14px 0 6px;
  border-top:1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12))}
/* 与 .dsh-tavern-saveBar 一致：随内容排布且背景透明，避免在设置页/弹窗内浮出深色块遮挡输入框。 */
.dsh-tavern-stickyBar.is-sticky{position:static;padding:14px 0 6px;
  background:transparent;
  border-top:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22))}

/* ========== 弹窗 ========== */
.dsh-tavern-modalActions{display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap}
.dsh-tavern-floorEditor{min-height:240px;height:40vh;max-height:55vh}
/* 宿主 Modal 的 .dialog 外壳自带 width:min(380px,100%)，且宿主 CSS 可能晚于插件样式注入。
   宽度档必须用同元素双类选择器提高优先级，单类选择器会在加载次序变化时退回 380px。 */
.dsh-tavern-ui.dsh-tavern-modal-md{width:min(520px, calc(100vw - 32px));max-width:100%}
.dsh-tavern-ui.dsh-tavern-modal-lg{width:min(680px, calc(100vw - 32px));max-width:100%}
.dsh-tavern-ui.dsh-tavern-modal-xl{width:min(880px, calc(100vw - 32px));max-width:100%}
.dsh-tavern-ui.dsh-tavern-modal-full{width:min(1280px, calc(100vw - 64px));max-width:100%}
/* 宿主 Modal 均以 z-index:1000 挂在 body 层；子弹窗与确认框逐级抬高，且低于宿主 Menu/Toast/Tooltip(1100)。 */
div:has(>.dsh-tavern-modal-sub){z-index:1010}
div:has(>.dsh-tavern-modal-confirm){z-index:1020}
/* 弹窗内的分组面板卡：给密集表单一个有呼吸感的区块结构 */
.dsh-tavern-dialogStack{display:flex;flex-direction:column;gap:16px;min-width:0}
.dsh-tavern-panelCard{display:flex;flex-direction:column;gap:14px;padding:16px 18px;border-radius:16px;
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));
  background:var(--dsw-alias-bg-layer-3, transparent)}
.dsh-tavern-panelCard>.dsh-tavern-groupHead{margin:0}
.dsh-tavern-panelCard .dsh-tavern-field{margin-bottom:0}
.dsh-tavern-panelCard .dsh-tavern-bindingActions{margin-bottom:0}
/* 弹窗底部主操作行：危险/次要靠左，主操作靠右，撑满弹窗宽 */
.dsh-tavern-footActions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;width:100%}
.dsh-tavern-footSpacer{flex:1}
/* footer 不在正文查询容器内；按钮组自身限宽并换行，避免窄屏裁掉保存按钮。 */
.dsh-tavern-footGroup{display:inline-flex;align-items:center;justify-content:flex-end;gap:10px;flex:none;max-width:100%;flex-wrap:wrap}
/* 上下文用量信息条：弱底色条带，进度条 + 文字 */
.dsh-tavern-usageBar{display:flex;flex-direction:column;gap:6px;padding:12px 16px;border-radius:14px;
  background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.12))}
.dsh-tavern-usageBar .dsh-tavern-meter{margin:0}
/* 滚动区在 content 层（Modal 指定的 scrollable content region），钉在视口内；
   100vh - 72px = 视口减 root 上下 padding(48) 与 dialog 底部 padding(24)。
   body 不再各自限高，避免嵌套滚动。 */
.dsh-tavern-modalContent{max-height:calc(100vh - 72px);overflow:auto}
/* 带 footer 的弹窗：滚动区再让出 footer 高度（窄宽时按钮两行 ≈116px），否则整个弹窗被顶出视口、footer 被裁 */
.dsh-tavern-modalContent.dsh-tavern-modalHasFooter{max-height:calc(100vh - 188px)}
/* 弹窗头部吸顶：长弹窗（绑定、记忆、世界书等）滚动正文时标题与关闭按钮保持可见，不干扰宿主原生其它弹窗。 */
.dsh-tavern-modalContent>div:first-child:has(>h2){position:sticky;top:0;z-index:5;flex:none;
  background:var(--dsw-alias-bg-layer-2, Canvas)}
.dsh-tavern-modalBody{min-width:0;container-type:inline-size;container-name:tavern-panel}
.dsh-tavern-modalPre{white-space:pre-wrap;font-size:12px;line-height:19px;max-height:60vh;overflow:auto;margin:0}
.dsh-tavern-binding{display:flex;flex-direction:column;gap:16px;min-width:0}
/* 绑定弹窗：分组卡双栏排布；恢复操作在网格外，避免按钮占满一个表单格。 */
.dsh-tavern-bindingWide{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}
.dsh-tavern-bindingColumn{display:flex;flex-direction:column;gap:16px;min-width:0}
.dsh-tavern-bindingWide>.dsh-tavern-errText,.dsh-tavern-bindingWide>.dsh-tavern-usageBar{grid-column:1/-1}
@media (max-width:860px){.dsh-tavern-bindingWide{grid-template-columns:minmax(0,1fr)}}
.dsh-tavern-bindingActions{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.dsh-tavern-mvuRecovery{display:flex;flex-direction:column;align-items:flex-start;gap:8px;min-width:0;margin-top:16px;padding-top:14px;
  border-top:1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12))}
.dsh-tavern-mvuRecovery>.dsh-tavern-btn{max-width:100%;height:auto;min-height:32px;white-space:normal;text-align:left}

/* ========== 文本反馈 ========== */
.dsh-tavern-errText{color:var(--dsw-alias-state-error-primary, #ec1313);font-size:12px;line-height:18px;margin:6px 0}
.dsh-tavern-muted{color:var(--dsw-alias-label-tertiary, inherit);opacity:.85;font-size:12px;line-height:19px}
.dsh-tavern-notice{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary, inherit);padding:4px 0}
/* 上下文用量细进度条：轨道用二层底，填充默认 accent，≥90% 转错误色提示接近打满 */
.dsh-tavern-meter{height:4px;border-radius:2px;overflow:hidden;margin:2px 0 6px;
  background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.12))}
.dsh-tavern-meterFill{display:block;height:100%;border-radius:2px;min-width:2px;
  background:var(--tavern-accent, #4176e6);
  transition:width var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease)}
.dsh-tavern-meterFill[data-warn="true"]{background:var(--dsw-alias-state-error-primary, #ec1313)}

/* ========== 骨架屏 ========== */
.dsh-tavern-skeleton{position:relative;overflow:hidden;border-radius:8px;
  background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.12))}
.dsh-tavern-skeleton::after{content:"";position:absolute;inset:0;
  background:linear-gradient(90deg,transparent,var(--dsw-alias-bg-layer-3, rgba(128,128,128,.2)),transparent);
  transform:translateX(-100%);animation:dsh-tavern-shimmer 1.4s linear infinite;will-change:transform}

/* ========== 记忆 / 世界状态条目 ========== */
.dsh-tavern-memo{display:flex;flex-direction:column;gap:8px;padding:12px 16px;border-radius:14px;
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));
  background:var(--dsw-alias-bg-layer-3, transparent);
  transition:border-color var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease)}
.dsh-tavern-memo:hover{border-color:var(--dsw-alias-label-dimmed, #888)}
/* 已撤销的世界状态整体压暗，只留可读性 */
.dsh-tavern-memo.is-revoked{opacity:.62}
/* 新增表单卡：虚线边框示意「往里添东西」 */
.dsh-tavern-memo.is-compose{border-style:dashed;background:transparent}
.dsh-tavern-memo.is-compose:hover{border-color:var(--tavern-accent-border, rgba(65,118,230,.32))}
.dsh-tavern-memoHead{display:flex;align-items:center;gap:8px;min-width:0}
.dsh-tavern-memoMeta{flex:1;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary, inherit);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tavern-memoBody{margin:0;font-size:13px;line-height:21px;white-space:pre-wrap;word-break:break-word;
  max-height:160px;overflow:auto;color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-memoActions{display:flex;align-items:center;gap:4px}

/* ========== 聊天发言条 ========== */
.dsh-tavern-speech{display:flex;gap:14px;align-items:flex-start;width:100%;min-width:0;position:relative;
  color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-speech.is-plain-settled{content-visibility:auto;contain-intrinsic-size:auto 140px}
/* 气泡右上角复制钮：默认收起，hover / 键盘聚焦时浮现 */
.dsh-tavern-speechCopy{position:absolute;top:-2px;right:0;opacity:0;
  transition:opacity var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-speech:hover .dsh-tavern-speechCopy,.dsh-tavern-speech:focus-within .dsh-tavern-speechCopy{opacity:1}
.dsh-tavern-speechAvatar{border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.2));box-sizing:border-box}
.dsh-tavern-speechBody{position:relative;min-width:0;flex:1;display:flex;flex-direction:column;gap:6px}
.dsh-tavern-displayProjection{min-width:0;display:flex;flex-direction:column;gap:6px}
.dsh-tavern-displayProjection.is-staging{position:absolute;top:0;left:0;width:100%;visibility:hidden;pointer-events:none}
.dsh-tavern-speechName{font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-secondary, inherit)}
/* 统一 content-box + calc(100% - 2px)：水平含 1px 左右边框恰好占满容器，垂直 style.height 直接等于内容视口 clientH，
   避免桌面或 <=560px 窄屏因 2px 上下边框挤出 1px 溢出并触发原生垂直滚动条。 */
.dsh-tavern-speechHtml{box-sizing:content-box;color-scheme:inherit;width:calc(100% - 2px);min-height:120px;height:min(32vh,220px);overflow:auto;
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.25));border-radius:18px;
  background:var(--dsw-alias-bg-base, transparent);display:block;box-shadow:var(--dsw-shadow-lv1, 0 2px 4px rgba(0,0,0,.05));
  transition:height var(--ds-transition-duration, .2s) var(--ds-ease-in-out, ease)}
.dsh-tavern-speechHtml[data-loading="true"]{background:var(--dsw-alias-bg-skeleton, var(--dsw-alias-card-fill, rgba(128,128,128,.08)))}
.dsh-tavern-speechHtml.is-widget{width:100%;min-height:0;height:160px;overflow:auto;background:transparent;border:none;border-radius:0;box-shadow:none}
.dsh-tavern-reason{margin:0 0 10px;font-size:13px;color:var(--dsw-alias-label-secondary, inherit);min-width:0}
.dsh-tavern-reason>summary{cursor:pointer;user-select:none;list-style:none;padding:5px 0;border-radius:6px;
  transition:color var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-reason>summary:hover{color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-trigger{margin:4px 0 8px;font-size:12px;color:var(--dsw-alias-label-secondary, inherit)}
.dsh-tavern-reason>summary::-webkit-details-marker{display:none}
.dsh-tavern-reason>summary::before{content:'▸ ';opacity:.7}
.dsh-tavern-reason[open]>summary::before{content:'▾ '}
.dsh-tavern-reason pre{white-space:pre-wrap;margin:6px 0 0;font-size:12px;line-height:19px;opacity:.9;
  max-height:40vh;overflow:auto}
.dsh-tavern-fold{margin:0;min-width:0;border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22));border-radius:12px;
  background:var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-2, rgba(128,128,128,.06)));overflow:clip}
.dsh-tavern-fold>summary{cursor:pointer;user-select:none;list-style:none;display:flex;align-items:flex-start;gap:8px;
  padding:9px 14px;border-radius:11px;font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary, inherit);
  overflow-wrap:anywhere;transition:background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-fold[open]>summary{border-radius:11px 11px 0 0}
.dsh-tavern-fold>summary:hover{background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.08))}
.dsh-tavern-fold>summary:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary, #4176e6);outline-offset:-2px}
.dsh-tavern-fold>summary::-webkit-details-marker{display:none}
.dsh-tavern-fold>summary::before{content:'▸';flex:none;display:inline-flex;align-items:center;justify-content:center;
  width:12px;height:20px;line-height:1;opacity:.7;transform-origin:center;
  transition:transform var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-fold[open]>summary::before{transform:rotate(90deg)}
.dsh-tavern-foldSummaryText{flex:1;min-width:0;overflow-wrap:anywhere}
.dsh-tavern-foldSummaryText strong{font-weight:600}
.dsh-tavern-foldSummaryText code{font-family:var(--ds-font-family-code, ui-monospace, Consolas, monospace);font-size:.9em;
  padding:1px 5px;border-radius:var(--dsw-radius-xs, 4px);
  background:var(--dsw-alias-markdown-inline-code, rgba(128,128,128,.12));
  border:.5px solid var(--dsw-alias-border-l1, rgba(128,128,128,.14));box-decoration-break:clone}
.dsh-tavern-foldBody{display:flex;flex-direction:column;gap:8px;padding:10px 14px 12px;min-width:0;
  background:var(--dsw-alias-bg-base, transparent);
  border-top:1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.14))}
.dsh-tavern-foldBody p,.dsh-tavern-foldBody li:not(:has(> p,> ul,> ol,> blockquote,> pre,> div,> h1,> h2,> h3,> h4,> h5,> h6,> hr,> .katex-display,> .katex-error)){white-space:pre-line}
.dsh-tavern-foldBody p br,.dsh-tavern-foldBody li:not(:has(> p,> ul,> ol,> blockquote,> pre,> div,> h1,> h2,> h3,> h4,> h5,> h6,> hr,> .katex-display,> .katex-error)) br{display:none}
.dsh-tavern-foldBody>div>:is(h1,h2,h3){margin:16px 0 8px}
.dsh-tavern-foldBody>div>:is(h4,h5,h6,p,blockquote,pre){margin:8px 0}
.dsh-tavern-foldBody>div>hr{margin:12px 0}
.dsh-tavern-foldBody :is(ul,ol){padding-left:1.75em;margin:8px 0}
.dsh-tavern-foldBody li>:is(ul,ol){margin:4px 0 0}
.dsh-tavern-foldBody :is(ul,ol) ol{padding-left:0}
.dsh-tavern-fold .dsh-tavern-foldBody .md-code-block{border:1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.12))}
.dsh-tavern-fold .dsh-tavern-foldBody>div>:is(.md-code-block,div:has(.md-code-block)),
.dsh-tavern-fold .dsh-tavern-foldBody :is(blockquote,li)>:is(.md-code-block,div:has(.md-code-block)):not(:first-child){margin:8px 0}
.dsh-tavern-fold .dsh-tavern-foldBody :is(blockquote,li)>:is(.md-code-block,div:has(.md-code-block)):first-child{margin:0 0 8px}
.dsh-tavern-fold .dsh-tavern-foldBody blockquote>:is(.md-code-block,div:has(.md-code-block)):last-child{margin-bottom:0}
.dsh-tavern-foldBody .dsh-tavern-fold{border-radius:10px}
.dsh-tavern-foldBody .dsh-tavern-fold>summary{padding:7px 10px;border-radius:9px}
.dsh-tavern-foldBody .dsh-tavern-fold[open]>summary{border-radius:9px 9px 0 0}
.dsh-tavern-foldBody .dsh-tavern-foldBody{padding:8px 10px 10px}

/* ========== 楼层操作条 ========== */
.dsh-tavern-action{width:28px;height:28px;padding:6px;border:none;border-radius:28px;display:inline-flex;
  align-items:center;justify-content:center;background:0 0;cursor:pointer;
  color:var(--dsw-alias-label-tertiary, inherit);
  transition:background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    color var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-action:hover{background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.16));
  color:var(--dsw-alias-label-secondary, inherit)}
.dsh-tavern-action:disabled{cursor:default;opacity:.4;background:0 0}
.dsh-tavern-actionGroup{margin-left:auto;display:inline-flex;align-items:center;gap:2px}
/* 中断楼层的操作组挂在消息节点内（宿主操作行不出现），取消靠右、与正文左对齐 */
.dsh-tavern-actionGroup-interrupted{margin-left:0;margin-top:4px}
/* 组间细竖线：兄弟导航 ‹ n/m ›、开场白 swipe、楼层操作三组之间的视觉分界 */
.dsh-tavern-actionDivider{flex:none;width:1px;height:16px;margin:0 8px;
  background:var(--dsw-alias-border-l2, rgba(128,128,128,.25))}
.dsh-tavern-swipeIdx{font-size:12px;line-height:18px;padding:2px 10px;border-radius:999px;text-align:center;
  color:var(--dsw-alias-label-tertiary, inherit);background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.12))}

/* ========== 座位芯片（会话头部 + 英雄区选角） ========== */
.dsh-tavern-seat{max-width:min(100%,240px);min-height:28px;color:var(--dsw-alias-label-primary, inherit);
  white-space:nowrap;text-overflow:ellipsis;cursor:pointer;background:0 0;border:none;border-radius:16px;
  align-items:center;gap:4px;padding:0 8px;font-size:13px;font-weight:500;line-height:20px;display:inline-flex;overflow:hidden;
  transition:background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-seat:not(:disabled):hover,.dsh-tavern-seat[aria-expanded=true]{
  background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.16))}
.dsh-tavern-seat:disabled{cursor:default;color:var(--dsw-alias-label-dimmed, #888)}
.dsh-tavern-seatIcon{color:var(--dsw-alias-label-primary, inherit);flex:none;display:inline-flex;align-items:center}
.dsh-tavern-seatLabel{text-overflow:ellipsis;white-space:nowrap;min-width:0;overflow:hidden}
.dsh-tavern-seatChevron{color:var(--dsw-alias-label-caption, #888);flex:none;
  transition:transform var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-seat[aria-expanded=true] .dsh-tavern-seatChevron{transform:rotate(180deg)}

/* ========== 英雄区（新会话选卡 + 开场白预览） ========== */
[data-tavern-hero-seat]{display:inline-flex;flex:none;align-items:center}
.dsh-tavern-hero-preview{box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance, 16px) * 2);
  max-width:var(--dsh-chat-content-width, 748px);margin:8px auto 0;padding:16px 18px;border-radius:18px;
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));
  background:var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1, transparent));
  box-shadow:var(--dsw-shadow-lv2, 0 4px 12px rgba(0,0,0,.04));
  color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-hero-preview:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary, #4176e6);outline-offset:2px}
.dsh-tavern-hero-previewHead{display:flex;align-items:center;gap:12px;min-width:0}
.dsh-tavern-hero-previewHeadText{min-width:0;display:flex;flex-direction:column;gap:2px}
.dsh-tavern-hero-previewName{font-size:14px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary, inherit);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tavern-hero-previewMeta{font-size:12px;line-height:18px;color:var(--dsw-alias-label-caption, #888);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-tavern-hero-previewText{margin-top:10px;font-size:13px;line-height:22px;color:var(--dsw-alias-label-tertiary, inherit);
  display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
/* 开场白正文：左侧蓝色引用竖线 + 保留换行，读起来像角色在说话 */
.dsh-tavern-hero-quote{margin-top:12px;padding-left:14px;
  border-left:3px solid var(--tavern-accent-border, rgba(65,118,230,.32));
  font-size:13px;line-height:22px;color:var(--dsw-alias-label-secondary, inherit);white-space:pre-wrap;
  display:-webkit-box;-webkit-line-clamp:6;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.dsh-tavern-hero-quote.is-rich{display:flex;flex-direction:column;gap:8px;max-height:220px;overflow:auto;
  min-width:0;padding-right:4px;white-space:normal;-webkit-line-clamp:unset;overscroll-behavior-y:contain}
.dsh-tavern-hero-quote.is-rich>*{flex-shrink:0}
.dsh-tavern-hero-quote.is-rich>div>:is(h1,h2,h3){margin:12px 0 6px}
.dsh-tavern-hero-quote.is-rich>div>:is(h4,h5,h6,p,blockquote,pre){margin:8px 0}
.dsh-tavern-hero-quote.is-rich>div>hr{margin:12px 0}
.dsh-tavern-hero-quote.is-rich :is(ul,ol){padding-left:1.75em;margin:8px 0}
.dsh-tavern-hero-quote.is-rich li>:is(ul,ol){margin:4px 0 0}
.dsh-tavern-hero-quote.is-rich :is(ul,ol) ol{padding-left:0}
.dsh-tavern-hero-quote.is-rich .md-code-block{border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18))}
.dsh-tavern-hero-quote.is-rich .md-code-block>:has(>[data-code-block-banner]){position:static;z-index:auto;background:transparent}
.dsh-tavern-hero-quote.is-rich>div>:is(.md-code-block,div:has(.md-code-block)){margin:8px 0}
.dsh-tavern-hero-interactiveHint{display:inline-flex;align-items:center;margin-top:10px;padding:4px 10px;max-width:100%;box-sizing:border-box;
  border-radius:999px;font-size:12px;line-height:18px;color:var(--tavern-accent-strong, #4176e6);
  background:var(--tavern-accent-softer, rgba(65,118,230,.07));
  border:1px solid var(--tavern-accent-border, rgba(65,118,230,.32))}
.dsh-tavern-hero-swipe{display:inline-flex;align-items:center;gap:4px;margin-top:8px}
.dsh-tavern-hero-swipeHint{margin-left:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-caption, #888)}
.dsh-tavern-hero-swipeBtn{width:24px;height:24px;color:var(--dsw-alias-label-tertiary, inherit);cursor:pointer;
  background:0 0;border:none;border-radius:24px;padding:0;display:inline-flex;align-items:center;justify-content:center;
  transition:background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    color var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-hero-swipeBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.16));
  color:var(--dsw-alias-label-secondary, inherit)}
.dsh-tavern-hero-swipeBtn:disabled{cursor:default;opacity:.4}
.dsh-tavern-hero-swipeIdx{font-size:12px;color:var(--dsw-alias-label-caption, #888);min-width:32px;text-align:center}
.dsh-tavern-hero-actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:14px}
.dsh-tavern-hero-actions .dsh-tavern-hero-swipe{margin-left:auto;margin-top:0}
.dsh-tavern-hero-error{color:var(--dsw-alias-state-error-primary, #ec1313);font-size:12px;
  max-width:var(--dsh-chat-content-width, 748px);margin:0 auto 8px;padding:0 var(--dsh-composer-side-clearance, 16px)}
/* 根据宿主分配的面板宽度而非整个窗口调整；弹窗和设置页共用规则。 */
@container tavern-panel (max-width:480px){
  .dsh-tavern-rowGrid{grid-template-columns:minmax(0,1fr)}
  .dsh-tavern-row{flex-direction:column;align-items:stretch;gap:10px;padding:14px 0}
  .dsh-tavern-rowText{padding-right:0}
  .dsh-tavern-rowControl,.dsh-tavern-rowControl .dsh-tavern-select{width:100%}
  .dsh-tavern-fieldRow{grid-template-columns:minmax(0,1fr);gap:12px}
  .dsh-tavern-navPills{display:flex;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;-ms-overflow-style:none;border-radius:14px}
  .dsh-tavern-navPills::-webkit-scrollbar{display:none}
  .dsh-tavern-navPill{flex:none;padding:0 12px;min-height:36px}
  .dsh-tavern-tile{flex-wrap:wrap}
  .dsh-tavern-tileActions{flex-wrap:wrap;margin-left:auto}
  .dsh-tavern-footGroup{flex-wrap:wrap;flex:1;justify-content:flex-end}
  .dsh-tavern-panelCard{padding:14px;min-width:0}
  .dsh-tavern-bindingWide{grid-template-columns:minmax(0,1fr)}
  .dsh-tavern-memoHead{flex-wrap:wrap}
  .dsh-tavern-memoMeta{white-space:normal}
  .dsh-tavern-toolbar .dsh-tavern-search{width:100% !important}
  .dsh-tavern-pickerItem{flex-wrap:wrap}
}
/* 0.1.2 的设置外壳为两子项（<nav> + <div>）且固定保留 188px 侧栏，手机上会挤掉 Tavern 正文；
   0.2.2+ 宿主已改为四子项网格壳（title / nav / header / options）并自带 <=767px 响应式布局，
   因此旧壳接管规则仅匹配 :has(>nav:first-child):has(>nav+div:last-child)，避免把 0.2.2+ 顶栏动作区绝对定位盖住关闭按钮。 */
@media (max-width:560px){
  [role="dialog"][aria-modal="true"]:has(>nav:first-child):has(>nav+div:last-child):has(.dsh-tavern-panel){
    flex-direction:column;width:100%;max-width:calc(100vw - 16px);
    height:calc(100vh - 16px);height:calc(100dvh - 16px);border-radius:20px}
  [role="dialog"][aria-modal="true"]:has(>nav:first-child):has(>nav+div:last-child):has(.dsh-tavern-panel)>nav{
    width:100%;min-width:0;gap:8px;padding:12px 12px 0}
  [role="dialog"][aria-modal="true"]:has(>nav:first-child):has(>nav+div:last-child):has(.dsh-tavern-panel)>nav>div:first-child{
    min-height:36px;box-sizing:border-box;padding:4px 88px 4px 4px}
  [role="dialog"][aria-modal="true"]:has(>nav:first-child):has(>nav+div:last-child):has(.dsh-tavern-panel)>nav>div:last-child{
    flex-direction:row;min-width:0;overflow-x:auto;scrollbar-width:none;-ms-overflow-style:none;padding-bottom:8px;overscroll-behavior-x:contain}
  [role="dialog"][aria-modal="true"]:has(>nav:first-child):has(>nav+div:last-child):has(.dsh-tavern-panel)>nav>div:last-child::-webkit-scrollbar{display:none}
  [role="dialog"][aria-modal="true"]:has(>nav:first-child):has(>nav+div:last-child):has(.dsh-tavern-panel)>nav button{
    flex:none;min-height:44px;white-space:nowrap;padding:10px 12px}
  [role="dialog"][aria-modal="true"]:has(>nav:first-child):has(>nav+div:last-child):has(.dsh-tavern-panel)>nav+div{min-height:0}
  [role="dialog"][aria-modal="true"]:has(>nav:first-child):has(>nav+div:last-child):has(.dsh-tavern-panel)>nav+div>div:first-child{
    position:absolute;top:8px;right:8px;height:36px;padding:0;display:flex;align-items:center;gap:6px}
  [role="dialog"][aria-modal="true"]:has(>nav:first-child):has(>nav+div:last-child):has(.dsh-tavern-panel)>nav+div>div:first-child>button:last-child{
    width:36px;height:36px;flex:none}
  [role="dialog"][aria-modal="true"]:has(>nav:first-child):has(>nav+div:last-child):has(.dsh-tavern-panel)>nav+div>div:last-child{
    padding:8px 16px max(16px,env(safe-area-inset-bottom));overscroll-behavior-y:contain}
  /* 0.2.2+ 四子项网格设置壳：保留宿主顶部标题与右侧动作/关闭按钮正常并排流式布局，仅对齐顶栏间距与仅放大关闭图标触控热区。 */
  [role="dialog"][aria-modal="true"]:has(>nav+div+div):has(.dsh-tavern-panel)>nav+div{
    align-items:center;gap:6px}
  [role="dialog"][aria-modal="true"]:has(>nav+div+div):has(.dsh-tavern-panel)>nav+div>button:last-child{
    width:36px;height:36px;flex:none}
  [role="dialog"][aria-modal="true"]:has(>nav+div+div):has(.dsh-tavern-panel)>nav+div+div:last-child{
    padding:0 16px max(16px,env(safe-area-inset-bottom));overscroll-behavior-y:contain}

  /* 原生 Modal 用 flex 分配正文和 footer，避免估算两行按钮高度导致短屏裁切。 */
  [role="dialog"]:has(>.dsh-tavern-modalContent){
    max-height:calc(100vh - 48px);max-height:calc(100dvh - 48px);gap:12px;padding-bottom:16px}
  .dsh-tavern-modalContent,.dsh-tavern-modalContent.dsh-tavern-modalHasFooter{
    flex:1 1 auto;min-height:0;max-height:none;overscroll-behavior-y:contain}
  .dsh-tavern-modalContent>div:first-child{padding:16px 12px 10px 16px}
  .dsh-tavern-modalContent>div:first-child>button{width:36px;height:36px;flex:none}
  .dsh-tavern-modalContent>div:last-child{padding-left:16px;padding-right:16px}
  .dsh-tavern-modalContent+div{flex:none;padding-left:16px;padding-right:16px;flex-wrap:wrap}
  .dsh-tavern-card{padding:14px}
  .dsh-tavern-hero-preview{padding:14px;border-radius:14px}
  .dsh-tavern-hero-swipeHint{display:none}
  .dsh-tavern-hero-swipeBtn,.dsh-tavern-iconBtn,.dsh-tavern-action{min-width:40px;min-height:40px}
  .dsh-tavern-speech{display:block}
  .dsh-tavern-speechAvatar{position:absolute;top:0;left:0;width:32px;height:32px}
  .dsh-tavern-speechBody{gap:8px}
  .dsh-tavern-displayProjection{gap:8px}
  .dsh-tavern-speechName{box-sizing:border-box;min-height:32px;padding:4px 44px 4px 40px;overflow-wrap:anywhere}
  .dsh-tavern-speechCopy{opacity:1}
  .dsh-tavern-speechHtml:not(.is-widget){border-radius:12px}
  .dsh-tavern-fold>summary{padding:8px 10px}
  .dsh-tavern-foldBody{padding:8px 10px 10px}
}
/* 导入前兼容报告：长字段位置在窄屏换行，三档状态同时由文本与语义色徽标表达。 */
.dsh-tavern-importFooter{display:flex;flex-direction:column;gap:10px;width:100%}
.dsh-tavern-compatibility{display:flex;flex-direction:column;gap:12px;margin-bottom:4px}
.dsh-tavern-compatGroup{padding:12px 14px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));
  border-left-width:3px;background:var(--dsw-alias-bg-layer-3, transparent)}
.dsh-tavern-compatGroup.is-unsupported{border-left-color:var(--dsw-alias-state-error-primary, #ec1313)}
.dsh-tavern-compatGroup.is-review{border-left-color:var(--dsw-alias-state-warn-primary, #d97706)}
.dsh-tavern-compatGroup.is-supported{border-left-color:var(--dsw-alias-state-success-primary, var(--tavern-accent, #4176e6))}
.dsh-tavern-compatHeading{display:flex;align-items:center;gap:8px;margin:0 0 8px;font-size:13px;color:var(--dsw-alias-label-primary)}
.dsh-tavern-compatBadge{display:inline-flex;align-items:center;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:600;line-height:18px}
.dsh-tavern-compatBadge.is-unsupported{color:var(--dsw-alias-state-error-primary, #ec1313);
  background:var(--dsw-alias-interactive-bg-hover-danger, rgba(236,19,19,.08));
  border:1px solid var(--dsw-alias-state-error-primary, #ec1313)}
.dsh-tavern-compatBadge.is-review{color:var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, #b45309));
  background:var(--dsw-alias-state-warn-tertiary, rgba(217,119,6,.1));
  border:1px solid var(--dsw-alias-state-warn-primary, rgba(217,119,6,.45))}
.dsh-tavern-compatBadge.is-supported{color:var(--dsw-alias-state-success-primary, var(--tavern-accent-strong, #4176e6));
  background:var(--dsw-alias-state-success-tertiary, var(--tavern-accent-softer, rgba(65,118,230,.08)));
  border:1px solid var(--dsw-alias-state-success-primary, var(--tavern-accent-border, rgba(65,118,230,.32)))}
.dsh-tavern-compatCount{font-size:11px;font-weight:500;color:var(--dsw-alias-label-tertiary, inherit)}
.dsh-tavern-compatibility ul{margin:0;padding-left:20px}
.dsh-tavern-compatibility li{margin-bottom:10px;line-height:20px;font-size:13px}
.dsh-tavern-compatibility li:last-child{margin-bottom:0}
.dsh-tavern-compatibility li>span,.dsh-tavern-compatibility li>small{display:block}
.dsh-tavern-compatibility li>small{overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary);font-size:11px}
.dsh-tavern-compatibilityNote{margin:0;font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-secondary)}

/* ========== 开场白入模净化与右侧边栏卡面 ========== */
.dsh-tavern-inlineIcon{display:inline-block;flex:none;vertical-align:-2px;margin-right:5px}
.dsh-tavern-greetingBar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:2px}
.dsh-tavern-optBadge{display:inline-flex;align-items:center;gap:4px;max-width:100%;box-sizing:border-box;
  padding:2px 9px;border-radius:999px;font:inherit;font-size:11.5px;line-height:18px;text-align:left;
  color:var(--dsw-alias-state-success-primary, var(--tavern-accent-strong, #4176e6));
  background:var(--dsw-alias-state-success-tertiary, var(--tavern-accent-softer, rgba(65,118,230,.08)));
  border:1px solid var(--dsw-alias-state-success-primary, var(--tavern-accent-border, rgba(65,118,230,.32)))}
button.dsh-tavern-optBadge{appearance:none;cursor:pointer;
  transition:filter var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
button.dsh-tavern-optBadge:hover{filter:brightness(1.08)}
button.dsh-tavern-optBadge:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary, #4176e6);outline-offset:1px}
.dsh-tavern-optBadge.is-request-copy{color:var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, #b45309));
  background:var(--dsw-alias-state-warn-tertiary, rgba(217,119,6,.1));
  border-color:var(--dsw-alias-state-warn-primary, rgba(217,119,6,.45))}
.dsh-tavern-optInspect{display:flex;flex-direction:column;gap:12px;min-width:0}
.dsh-tavern-optInspectNote{margin:0;font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-secondary, inherit)}
.dsh-tavern-optInspectGrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.dsh-tavern-optInspectCell{display:flex;flex-direction:column;gap:2px;padding:8px 10px;border-radius:10px;
  background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.08));
  border:1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.16))}
.dsh-tavern-optInspectLabel{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary, inherit)}
.dsh-tavern-optInspectValue{font-size:12.5px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-optInspectPre{margin:0;padding:12px 14px;border-radius:12px;max-height:42vh;overflow:auto;
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.2));
  background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.08));
  color:var(--dsw-alias-label-primary, inherit);font-family:inherit;font-size:13px;line-height:21px;
  white-space:pre-wrap;word-break:break-word;overscroll-behavior-y:contain}
.dsh-tavern-hero-optHint.is-clickable{appearance:none;font:inherit;font-size:12px;line-height:18px;cursor:pointer;
  transition:filter var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-hero-optHint.is-clickable:hover{filter:brightness(1.08)}
.dsh-tavern-hero-optHint.is-clickable:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary, #4176e6);outline-offset:1px}
.dsh-tavern-greetingChipBtn{appearance:none;display:inline-flex;align-items:center;height:24px;padding:0 10px;
  border-radius:999px;border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.24));
  background:var(--dsw-alias-bg-layer-2, transparent);color:var(--dsw-alias-label-secondary, inherit);
  font:inherit;font-size:11.5px;line-height:18px;cursor:pointer;
  transition:background var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    border-color var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease),
    color var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease)}
.dsh-tavern-greetingChipBtn:hover{background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.14));
  border-color:var(--tavern-accent-border, rgba(65,118,230,.36));color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-greetingChipBtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary, #4176e6);outline-offset:1px}
.dsh-tavern-greetingLauncher{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border-radius:16px;
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22));
  background:var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-2, rgba(128,128,128,.06)));
  box-shadow:var(--dsw-shadow-lv1, 0 2px 4px rgba(0,0,0,.04));min-width:0}
.dsh-tavern-greetingLauncher.is-hosted{border-color:var(--tavern-accent-border, rgba(65,118,230,.32));
  background:var(--tavern-accent-softer, rgba(65,118,230,.05))}
.dsh-tavern-greetingLauncherHead{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.dsh-tavern-greetingLauncherTitle{font-size:13.5px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-greetingLauncherExcerpt,.dsh-tavern-greetingLauncherHint{margin:0;font-size:12.5px;line-height:20px;
  color:var(--dsw-alias-label-secondary, inherit);word-break:break-word}
.dsh-tavern-greetingLauncherExcerpt{padding-left:10px;border-left:2px solid var(--tavern-accent-border, rgba(65,118,230,.32))}
.dsh-tavern-greetingLauncherActions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.dsh-tavern-hero-hints{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px}
.dsh-tavern-hero-hints>.dsh-tavern-hero-interactiveHint{margin-top:0}
.dsh-tavern-hero-optHint{display:inline-flex;align-items:center;padding:4px 10px;max-width:100%;box-sizing:border-box;
  border-radius:999px;font-size:12px;line-height:18px;
  color:var(--dsw-alias-label-secondary, inherit);
  background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.1));
  border:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.22))}
.dsh-tavern-hero-optHint.is-active{color:var(--dsw-alias-state-success-primary, var(--tavern-accent-strong, #4176e6));
  background:var(--dsw-alias-state-success-tertiary, var(--tavern-accent-softer, rgba(65,118,230,.08)));
  border-color:var(--dsw-alias-state-success-primary, var(--tavern-accent-border, rgba(65,118,230,.32)))}

/* DSH 原生右侧边栏卡面容器（匹配 .tabBody flex column 100% 高度） */
.dsh-tavern-sidebarPane{display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;
  background:var(--dsw-alias-bg-base, transparent);color:var(--dsw-alias-label-primary, inherit)}
.dsh-tavern-sidebarHeader{flex:none;display:flex;flex-direction:column;gap:6px;
  padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18));
  background:var(--dsw-alias-bg-layer-1, transparent)}
.dsh-tavern-sidebarHeaderRow{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.dsh-tavern-sidebarHeaderMain{display:flex;align-items:center;gap:8px;min-width:0;flex:1}
.dsh-tavern-sidebarHeaderMeta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
.dsh-tavern-sidebarTitle{font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary, inherit);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px}
.dsh-tavern-sidebarHeaderActions{display:flex;align-items:center;gap:6px;flex:none}
.dsh-tavern-sidebarSwipe{display:inline-flex;align-items:center;gap:2px}
.dsh-tavern-sidebarBody{flex:1 1 auto;min-height:0;overflow:auto;padding:12px;overscroll-behavior-y:contain}
.dsh-tavern-speechHtml.is-sidebar{min-height:360px;height:min(76vh,680px);border-radius:14px}

@media (hover:none), (pointer:coarse){
  .dsh-tavern-charCardActions,.dsh-tavern-charCard.is-archived .dsh-tavern-charCardActions,.dsh-tavern-speechCopy{opacity:1}
  .dsh-tavern-iconBtn,.dsh-tavern-action,.dsh-tavern-hero-swipeBtn{width:40px;height:40px}
  .dsh-tavern-fold>summary{min-height:40px;padding:10px 14px;box-sizing:border-box}
  .dsh-tavern-foldBody .dsh-tavern-fold>summary{padding:10px}
}
`;
/** 幂等注入全局样式表（模块加载即执行一次）。 */
export function ensureTavernStyles() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID))
        return;
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = STYLE;
    document.head.appendChild(el);
}
ensureTavernStyles();
