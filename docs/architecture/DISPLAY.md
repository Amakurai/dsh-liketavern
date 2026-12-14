# 消息展示与卡面隔离

[返回架构地图](../ARCHITECTURE.md) · [桥接维护约束](../TAVERN_HELPER.md#桥接维护约束) · [模板执行与恢复](RUNTIME.md)

显示一条回复时，宿主历史、模板提交快照和用户看到的气泡可能各有一份不同的正文。编辑使用持久正文，历史模板读取匹配的提交快照，展示正则和 HTML 净化只影响当前渲染。**重绘不能重新提交模板变量，也不能改写模型历史。**

## 从消息到气泡

```mermaid
flowchart TD
    UI["客户端按会话合批"] --> Read["render.ts 等待已排入的楼层提交"]
    Read --> Scope["scope.ts 固定请求范围"]
    Scope --> Prep["prepare.ts 逐条核对原稿、快照与续写来源"]
    Prep -->|准备失败| Error["保留原位置的单项错误"]
    Prep -->|没有展示正则| View["present.ts 整理只读草稿"]
    Prep -->|需要展示正则| Jobs["compute.ts 合并同一上下文的任务"]
    Jobs --> Worker["隔离 worker"]
    Worker -->|成功| View
    Worker -->|单项失败| Error
    View --> Shared["render.ts 按需读取助手数据"]
    Error --> Output["返回有序批次"]
    Shared --> Output
```

| 模块 | 它做的决定 |
| --- | --- |
| [client/renderBatch.ts](../../src/client/renderBatch.ts) | 同一时刻的请求按会话分组，每批最多 64 条。单条、显示刷新和重绘可直接走 `renderOutputText` |
| [display/scope.ts](../../src/node/display/scope.ts) | 每次调用建立独立的 `DisplayScope`。绑定、在线事件、规则、名称和模板预览输入按需复用，工作区句柄留在加载器内。已绑定却缺少 `storyId` 时拒绝读取 |
| [display/prepare.ts](../../src/node/display/prepare.ts) | 校验正文摘要，按真实助手深度选择 `output/render` 规则。预览与开场白可在隔离副本求值，历史回复缺少匹配的 EJS 快照则报错 |
| [display/continuationBody.ts](../../src/node/display/continuationBody.ts) | 优先按持久化切片从未展开宏的正文中分离装饰。旧快照用行边界和片段比对恢复，涉及跨片段机读边界时保留完整语境 |
| [display/compute.ts](../../src/node/display/compute.ts) | 区分已经完成的草稿和待执行的文本或片段任务。只合并共享同一个规则与宏上下文对象的任务 |
| [display/present.ts](../../src/node/display/present.ts) | 保留消息中 HTML 和 Markdown 的相对位置，识别未完成卡面、角色 CSS、原生折叠和需要 iframe 的片段 |
| [display/render.ts](../../src/node/display/render.ts) | 根据草稿决定是否读取助手快照，并为单条或批量接口组装响应。客户端按引用还原共享数据 |

### 聚合正文和有序片段

[presentOrderedOutput](../../src/core/templateDisplay.ts) 先在整条消息里隐藏机读块，再定位 HTML 卡面和 Markdown 围栏。聚合字段 `htmls`、`text` 和有序片段 `parts` 共用这些位置。位置只对本次扫描的文本有效。遇到未闭合的尾部，或再次清理改变了文本，就按新的边界拆分。围栏内的代码示例和引用标记仍按各自的语法处理。

删除内层标签可能把两侧残片拼成新的 `<think>` 等标签。[展示清理器](../../src/core/displaySanitize.ts) 只在正文缩短后复查，先保留可能配对的闭标签，以免误删隐藏块之后的台词。配对结束后再移除孤立闭标签。每次清理最多执行 8 轮删除，互相独立的同类标签一起处理。仍未清理完时，该条消息报错，客户端不会回退显示未净化的原文。刷新中的候选卡面也会报告失败，保留原卡。

### 批量计算怎样隔离失败

每条消息独立进入准备阶段。`Promise.allSettled` 保留输入顺序，只有成功准备且需要展示正则的消息占用 worker 结果下标。准备失败和直接完成的消息都不占这个下标。例如，三条消息中第二条缺少快照时，worker 的第二份结果应交给第三个气泡。

- 只有一项需要计算时，直接送入 `render` 或 `display`。多项共享上下文时走 `renderBatch`。上下文不同则分开执行。
- 整次 worker 调用被拒绝，例如批量输入超限或 worker 终止，退回逐条隔离执行。单项错误、结果缺失或类型不匹配只令对应气泡失败，已完成项不重复执行。
- 模板快照预取覆盖当前消息和真实续写来源。预取失败时回到逐条读取，避免一份损坏文件影响整屏。
- 助手数据由 [loadHelperDisplaySet](../../src/node/helperRuntime.ts) 在剧情锁内重新确认绑定与历史。纯文本和原生折叠只取轻量上下文。真实 iframe 才需要完整变量快照、脚本和世界书。快照损坏时仍可展示同批纯文本。
- 本批数据只在本次 RPC 有效。下一次重绘重新读取规则，已经提交的模板仍然按正文摘要匹配历史结果。

## 开场白的两份正文

`prompts.greetingHtmlMode` 默认 `off`。`strip-code` 保留 HTML 结构，移除样式、脚本、SVG 等内容。`plain-text` 只留可读文本。处理入口在 [greetingSanitize.ts](../../src/core/greetingSanitize.ts)，原稿身份校验在 [greetingDisplay.ts](../../src/state/greetingDisplay.ts)。

| 场景 | 模型与宿主历史 | 展示 |
| --- | --- | --- |
| 启用净化后开局或切换开场白 | 精简文本写入 `assistant/message`，各模型通道与宿主计量都使用它 | 完整原稿保存为 `state/greeting-display.json`，按消息 ID 和 `promptHash` 还原，标记 `host-history` |
| 已有的完整 HTML 历史 | 不重写日志。世界书扫描、记忆检索、模板消息历史、代答与模拟使用净化结果。DeepSeek 布局投影可在请求副本清理 | 仍显示原稿。`request-copy` 只描述请求副本层面的处理 |
| 编辑或删除开场白 | 在子分支按当前设置重新分离，绑定新消息身份，必要时清理旧记录 | 原稿摘要不匹配时回到宿主正文 |

原稿上限为 4 MiB，超限保留原文。净化器保护代码围栏和普通文本中的尖括号，并处理非输出 EJS、长 `data:` 图片和注释。纯脚本界面没有可读文字时可使用标题占位。原稿随剧情快照和单会话迁移继承，资产工具不能枚举或读取它。

`greetingDisplayMode` 决定开场白放在对话内还是右侧边栏，与入模净化独立。[sidebarCard.tsx](../../src/client/sidebarCard.tsx) 探测 `sidebar.right.pane.tab`，[sidebarCardStore.ts](../../src/client/sidebarCardStore.ts) 管理同一开场白唯一的活跃 iframe。切换位置、刷新、滚出视口或切换开场白时都要避免重复运行脚本。旧宿主缺少该位置时回到对话内展开。

## 续写和流式展示

只有真实 Tavern 续写通知才能连接消息。`continuationDisplaySources` 核对 seq 和原文，`continuationDisplayText` 只接续未完成的单元。完成的卡面和旧台词留在原气泡。代码围栏、行内代码、脚本和属性的上下文需要跨消息保持，避免把代码示例解释为新卡面。

`presentStreamingParts` 可以提前展示完整的纯折叠和 Markdown。真实卡面在完整前显示占位，避免执行残缺脚本。关闭交互卡时，流式和最终结果都应显示安全源码。

## Markdown、原生折叠与 iframe

### 保护代码与隐藏机读块

- **代码保护与哨兵隔离**：展示净化全程通过 `markdownCodeScanner` 与 `markdownCodeRanges` 保护围栏代码块、行内代码与 CommonMark 四列缩进代码块，不改写其中的标签示例；代码掩码采用在当前文本中未出现的单字符 PUA 哨兵（`pickUnusedSentinel`），避免占位符冲突。
- **机读元数据隐私边界**：`<think>`、`<UpdateVariable>`、`<JsonPatch>` 等不透明机读块经 `stripDisplayOpaqueMeta` / `stripDisplayOpaqueMetaParts`（以及续写跨段 `stripContinuedDisplayMetaParts`）先于正文展示与 HTML 卡片提取剥离，防止思考过程或状态更新指令泄漏至气泡或卡面；ST 注释宏 `{{// ...}}` 先于自定义标签和空壳判定清理。
- **独立与多词自定义伪标签清理**：`stripCustomTags`、`stripProtocolTags` 与两档多词伪标签判定剥离独立成行（含引用块/列表前缀）及跨段配对的非标准伪标签（如 `<Adventurer Profile>`、`<status1>`）与协议壳。第一档 `isMultiWordPseudoTagToken` 覆盖非 raw-text/RCDATA 的常见 HTML 前缀（要求无 `=`、至少两词、非全布尔属性并满足首词大小写约束），保留标准 HTML/SVG/MathML 元素（如 `<details open>`、`<video autoplay muted>`）、带属性自定义元素与合法自动链接；第二档 `isRawTextMultiWordPseudoTagToken` 仅匹配严格首词 Title-Case 的 raw-text/RCDATA/特殊前缀多词伪标签（如 `<Style Guide>`、`<Title Card>`、`<Summary Info>`），在 `<details>` 内部绝不放行进原生折叠（留在 `<iframe>` 中，同时避免在已闭合 `<details>` 内因找不到闭标签而误截断），在顶层忽略卡片提取并仅在按完整标签名严格配对时由 `stripCustomTags` 剥离。
- **`allowHtml=false` 安全源码回退与流式分片投影**：关闭交互卡时，已完成的 HTML 卡片与 `<details>` 经 `presentRenderedOutput(..., false)` 与 `disableInteractiveParts`（`src/core/templateDisplay.ts`）转为 ```` ```html ```` 围栏源码展示，并跨拆分段共享自定义伪标签名清理尾标签；流式输出（`presentStreamingOutput(..., false)`）、续写与客户端未就绪/错误回退路径同样保留 HTML 源码而不删除 `<details>`，并经 `src/client/displayPrefs.ts` 的全局 `interactiveCards` 镜像与服务端口径保持一致。开启交互卡的流式阶段另提供 `presentStreamingParts`，在向后兼容 `presentStreamingOutput` 的前提下输出结构化分片（`markdown` / `plain-details` / `pending-card`）：仅当后续正文已到达时，将已完整闭合的纯 `<details>` 提前以只读 `PlainDetailsFoldView` 展示，真实 HTML 卡片保持 `pending-card` 占位而不提前挂载 `<iframe>`，避免前置折叠块隐藏后续流式正文。

### 纯文本折叠

- **原生折叠、安全行内格式与严格沙箱回退**：仅包含纯文本、Markdown 及安全无属性行内格式子集的 `<details>` 块（支持 `open="true|1"` 与有限无害 `<summary>` 属性，无内联样式/脚本、无标准块级 HTML/SVG/MathML 或自定义元素，且在 256 KiB、8 层嵌套与 64 块预算内）由 `src/client/speech.tsx` 的 `PlainDetailsFoldView` 渲染为原生 `<details class="dsh-tavern-fold">` 并内嵌宿主 `MarkdownText`，避免落入突兀的空白 `<iframe>`。正文中的无属性安全行内格式（`<b>`/`<strong>`/`<i>`/`<em>`/`<s>`/`<del>`/`<code>`/`<kbd>`/`<ruby>` 及纯 `http(s)` `<a href>` 等）在 fail-closed 残余标签校验前转为纯 Markdown；`<summary>` 内的无属性安全行内格式与 Markdown 行内记号以纯 React 节点（`<strong>`/`<em>`/`<code>`/`<del>`，包裹在 `.dsh-tavern-foldSummaryText` 内）渲染，零原始 HTML 进入主页面。与真实 HTML 卡片或宿主 CSS 相邻时，经 `cssTargetsPlainDetails` 与 `mergeDetachedCardStyles` 分离无关 `<style>`，并按块数与字符上限拆分超量纯折叠批次；凡含样式、越界属性、脚本、无法无损转换的标签或任意真实 HTML 标签均返回 `null`，严格回退至 `sandbox="allow-scripts"` 隔离 `<iframe>`（`src/core/cardFrame.ts` 仅对无文档外壳的片段注入零特异性 `:where(...)` 基线排版，不改写第三方 HTML 字节）。
- **未闭合 `<summary>` 退化拆分**：`scanPlainSummary` 对缺少 `</summary>` 的块检查明确边界——除空行、独立 `<br>` 行与标准 Markdown 块起点（ATX 标题、列表、有效代码围栏、嵌套 `<details>`、`<hr>` 等）外，在已有可见摘要文本时亦识别常见软块起点（独立粗体小节、无空格 `#` 标题、`【…】` 标题、装饰横线与中文项目符号/编号）及常见闭合拼写变体，拆分摘要与正文并继续校验正文安全性；无分隔且仅有普通文本续行，或摘要/正文含不安全 HTML 时保守返回 `null` 回退 `<iframe>`。
- **判定与解析的单一真源**：HTML 拆分/样式归并（`isPlainDetailsStructure`、`countPlainDetailsBlocks`）与客户端折叠解析（`parsePlainDetailsBlocks`）共用 `collectPlainDetailsBodyChildren`（封装 `scanPlainDetailsBody`、同级伪标签收集与 `sanitizePlainDetailsChunk`），维持严格的数学等价 `isPlainDetailsStructure(html) === (countPlainDetailsBlocks(html) !== null) === (parsePlainDetailsBlocks(html) !== null)`，消除两侧口径漂移。

### 宿主 Markdown

- **CommonMark / GFM 展示归一化**：宿主 `MarkdownText` 基于 `mdast` / `micromark`（开启 GFM 与 CJK 粗体扩展），默认按字面文本输出原始 HTML 节点。`normalizeHostMarkdown` 在保护代码区与 GFM 表格的前提下，线性转换安全展示子集（`<pre>`、`<code>`、安全 `http(s)` `<img>`/`<a>`、`<ruby>`、纯样式包装与标题/引用/行内格式），剥离孤立闭合块标签与展开后暴露的伪标签，并在保留的 Type-6/7 HTML 块紧邻代码围栏前补齐空行分隔（必要时对未闭合 Type-1/3/4/5 起点转义），避免吞掉后续围栏。

卡面 HTML 只能交给 `sandbox="allow-scripts"` 的隔离 iframe。禁止 `allow-same-origin`、任意 remote 调用和主窗口 DOM 访问。网络连接默认关闭，图片和字体可使用 http、https 和 data。脚本许可、变量提交、刷新回执与运行时失效规则以[桥接维护约束](../TAVERN_HELPER.md#桥接维护约束)为准。

## 回归入口

```bash
npm test -- orderedDisplay displayPipeline renderBatch templateDisplay serviceHardening swarmNodeAudit cardCustomCss greetingOptimization issue28_31_serviceDisplay speechInteraction assistantBinding
```

改动共享的 `src/core/` 展示逻辑后，运行完整构建，同时更新 Node 模块和 `lib/client.js`。

构建后可运行 `node scripts/benchmark-display.mjs`，用相同的样例比较分步扫描与复用位置的结果。传入旧版 `lib` 目录可跨版本比较。脚本先断言展示字段一致，再交替计时并报告 9 轮的中位数。计时只包含本地文本处理，不含模型、网络、宿主调用和浏览器绘制。
