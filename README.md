# dsh-liketavern

[English](./README.en.md) · [安装包 v0.7.0](https://github.com/Amakurai/dsh-liketavern/releases/tag/v0.7.0) · [更新日志](./CHANGELOG.md) · [架构说明](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/ARCHITECTURE.md) · [MIT](./LICENSE)

在 [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/)（`dsh`）里用 SillyTavern 角色卡开一段故事。导入 PNG 或 JSON，选好开场白，就能用宿主已经配置的模型对话。插件负责角色设定、世界书、长期记忆和互动卡面，消息历史与模型调用仍由 `dsh` 管理。

**同一张角色卡可以同时跑多条剧情。** 例如，你在港口告诉守夜人暗号，随后从更早的一轮重新生成。新分支会撤销那一轮起写下的暗号记忆，原会话仍然保留它。若把暗号直接写进共享角色卡，两个分支都会看到。

[安装](#安装) · [第一次对话](#第一次对话) · [分支与续写](#分支与续写) · [设置与生效范围](#设置与生效范围) · [数据与备份](#数据与备份) · [排查问题](#排查问题) · [开发](#开发)

## 安装

先确认 `dsh` 已经能正常聊天。插件要求 **Node.js 24 或以上**。使用下列新版宿主时，请选 Node.js 24.22.3 及以上的 24.x，或 26.13.1 及以上版本。命令行安装还需要 `pnpm`。仓库和发布包都带有编译好的 `lib/`。

以下示例固定到 **v0.7.0**。开发基线为 `dsh 0.3.0-rc.2`，同时验证了 `0.3.0-rc.1` 和上一基线 `0.2.2-rc.5`。宿主版本声明为 `*`，各版本的实测范围和 `0.2.3-alpha.1` 的安装限制见[宿主兼容记录](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/HOST_COMPATIBILITY.md)。

### 桌面端

在 **插件 → 添加插件** 中粘贴下面的地址，安装后完全退出并重新启动桌面端。

```text
https://github.com/Amakurai/dsh-liketavern.git#v0.7.0
```

### Web 端

在终端执行以下命令。若 Web 服务已经运行，请先停掉旧实例再启动。

```bash
dsh plugin --profile web add github:Amakurai/dsh-liketavern#v0.7.0
dsh plugin --profile web list --depth 0
dsh web
```

也可以从 [Release](https://github.com/Amakurai/dsh-liketavern/releases/tag/v0.7.0) 下载 `dsh-liketavern-0.7.0.tgz`，对照 `SHA256SUMS.txt` 校验后，在下载目录执行 `dsh plugin --profile web add ./dsh-liketavern-0.7.0.tgz`，然后启动 `dsh web`。安装依赖时仍可能需要联网。

**安装成功的标志**是设置中出现 **Tavern**，新建会话时能选择 **Tavern 模式**。升级前先[备份](#数据与备份)，再到 **设置 → Tavern → 关于** 查看新版本地址，用新标签重新安装并重启。v0.5.9 及更早版本的检查器无法识别新版宿主范围，可直接用上方地址升级。

## 第一次对话

1. 打开 **设置 → Tavern → 角色**，导入一张 SillyTavern V1、V2 或 V3 角色卡。没有现成文件也可以点 **新建空白卡**，填写角色描述和开场白。
2. 导入时先看兼容性预检。若卡片带世界书，选择是否一并保存。选 **仅导入角色卡** 会跳过内嵌世界书。
3. 新建会话，选择 **Tavern 模式**，在欢迎页点选角色。即使已经设置了默认预设或人设，也需要选卡。
4. 用 `‹ ›` 切换开场白，点 **开始对话**，再输入第一句台词。想换预设、人设或补充本局设定，打开会话顶部的角色入口。

## 分支与续写

在消息操作栏选择操作。**楼层**指一次对话轮次，可能包含多次工具调用。插件分支会保留来源会话，消息下方的 `‹ n/m ›` 可以切换同一楼层的不同版本。

| 想做什么 | 选择 | 结果 |
| --- | --- | --- |
| 换一种回答 | 重新生成 | 从该轮输入重开分支，撤销该轮及后续的剧情变化，再请求模型 |
| 改写自己的台词 | 编辑用户消息 | 在新分支里用修改后的输入重新生成 |
| 直接改一段回复 | 编辑回复 | 保留改写后的正文，撤销该轮及后续派生事实。模型不会自动重读并提取新事实 |
| 保留某轮，舍弃之后的情节 | 回退到这一层 | 在新分支中保留所选轮次，撤销后续楼层 |
| 接着最后一条回复写 | 续写 | 在当前会话继续生成 |
| 想一句玩家台词 | AI 代答 | 辅助调用生成草稿，优先填入输入框，无法填入时尝试复制或展示文本。由你确认发送 |

> **恢复失败的生成**　生成报错并且没有留下回复时，可在错误旁选 **重试本轮** 或 **回到本轮之前**。两者都在新分支撤销失败轮及后续变化。前者重发可恢复的输入，后者不发请求。若无法恢复输入，回退后手动重发。

## 设置与生效范围

| 要调整的内容 | 入口 | 影响范围 |
| --- | --- | --- |
| 角色、预设、世界书、用户人设、正则 | 设置 → Tavern → 对应页签 | 共享资产。引用它们的会话从下一轮使用新内容 |
| 默认预设和人设 | 设置 → Tavern → 设置 → 默认配置 | 新会话选卡时套用 |
| 当前预设、人设、作者注释 | 会话顶部角色入口 | 当前会话 |
| 本局专属设定 | 会话顶部角色入口 → 编辑本会话世界书 | 当前剧情，分支时复制 |
| 记忆、笔记和世界变化 | 设置 → Tavern → 记忆 | 先选择具体剧情。选「初始状态」只影响以后新开的剧情 |
| 界面语言、头像与名字、开场白侧边栏 | 设置 → Tavern → 设置 → 界面 | 显示偏好。宿主缺少侧边栏时回到对话内展示 |
| 脚本库和原生 MVU | 设置 → Tavern → 设置 → 脚本 | 脚本库按全局、预设或角色共享，变量保存在剧情内 |

**长期记忆和上下文压缩各管什么？** 世界书提供设定，世界变化层记录本局发生的变化。插件用 BM25 检索相关记忆，模型也可按需调用工具查找或写入事实。空闲时自动摘要会保留可追溯的来源原文。宿主的 `/compact` 和自动压缩处理对话上下文，两套机制相互独立。

**大型开场白占用太多上下文？** 在 **设置 → Tavern → 设置 → 提示词** 打开「开场白入模 HTML 净化」，选择去除样式、脚本与 SVG，或仅保留纯文本。默认关闭。新开局可以把精简文本写进历史，并单独保存完整卡面。旧会话保留原历史，具体请求效果取决于模型通道。点击净化徽标可查看处理结果。

**如何知道模型看到了什么？** 打开 **会话顶部角色入口 → 提示词预览 → 最近请求**。`host` 表示宿主交给模型适配器的请求，`tavern-adapter` 表示 Tavern 完成预设布局投影后的请求。记录可能截断，ST 模拟页只用于检查预设顺序。普通聊天使用 `output/render` 正则调整显示，历史改写规则用于模拟与代答。详见[提示词与请求诊断](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/architecture/PROMPTS.md)。

## 数据与备份

插件数据默认在 `~/.dsh/dsh-tavern/`。使用自定义 `DSH_HOME` 时，以设置中显示的目录为准。**同一个数据目录只允许一个宿主进程写入。**

```text
$DSH_HOME/dsh-tavern/
├── characters/
│   └── <cardId>/                 角色卡、头像、内嵌资产与新剧情初始状态
│       └── stories/<storyId>/    记忆、笔记、聊天世界书、变量与回滚日志
├── library/
│   ├── presets/                  提示词预设
│   ├── lorebooks/                世界书库
│   └── helper-scripts.json       全局脚本库
├── personas/                     用户人设
├── regex/                        全局正则
├── sessions/                     会话与剧情的绑定
└── editor-drafts/                编辑器暂存草稿
```

### 迁移一条会话

等待生成结束，在 **设置 → Tavern → 设置 → 卡片与数据** 选中角色和剧情，点 **导出所选会话**。在目标设备的同一页面选择工作区，导入导出的 JSON。文件含该会话的历史、附件、剧情和引用资产，不含其他分支。它与宿主 `/export` 的 ZIP 格式不同。

导入保留原会话和剧情 ID，遇到已有会话或内容冲突的共享资产会停止。中断后用**同一文件和工作区**重试。每份最多 20,000 个文件、20,000 个附件，内容上限 128 MiB，上传 JSON 上限 192 MiB。只导入可信文件，校验摘要只能发现损坏。

### 备份整个环境

要保留全部分支、宿主历史和配置，请备份整个 `DSH_HOME`。先退出使用源目录或目标目录的所有 `dsh` 进程。`--offline` 表示你已完成这一步。以下命令在插件目录执行，路径请换成自己的。备份和恢复的目标目录必须尚不存在，父目录必须已存在。

```bash
node lib/backup.js create --home "C:/data/dsh-home" --backup "D:/backups/tavern-copy" --offline
node lib/backup.js verify --backup "D:/backups/tavern-copy"
node lib/backup.js restore --backup "D:/backups/tavern-copy" --target "C:/data/dsh-restored" --offline
```

备份包含私人对话和配置，请妥善保存。工具会跳过 profile 的依赖目录，恢复后需按保留的清单重装依赖。`DSH_HOME` 外部的自定义存储需单独备份。

## 排查问题

Web 端可先运行只读诊断。需要结构化结果时，在命令末尾加 `--json`。

```bash
dsh --version
dsh plugin --profile web list --depth 0
dsh plugin --profile web exec dsh-tavern-doctor
```

| 现象 | 先检查 |
| --- | --- |
| 看不到 Tavern 模式 | 安装的 profile 是否与正在使用的宿主一致，重启后启动日志有无加载或兼容错误 |
| 设定或记忆没变化 | 是否修改了默认项或初始状态。检查当前会话绑定、所选剧情和下一轮的触发日志 |
| 卡面只有源码，或按钮没反应 | 检查全局交互卡渲染、会话开关、脚本和上级文件夹。卡面在隔离 iframe 中运行，依赖父窗口或任意联网的脚本可能不兼容 |
| MVU 状态栏不更新 | 保持会话页打开，确认原生 MVU 已启用。曾手动关闭时需显式开启，参阅[酒馆助手兼容范围](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/TAVERN_HELPER.md) |
| 编辑器提示暂存失败 | 暂存与正式保存分开。刷新前先保存或重试，单份自动草稿上限 2 MiB。只有宿主确认的草稿能跨刷新恢复 |

向 [Issues](https://github.com/Amakurai/dsh-liketavern/issues) 报告时请附插件和宿主版本、复现步骤与脱敏样本。请勿上传密钥、完整请求、私人存档或聊天记录。

## 开发

本地使用 Node.js 24.22.3 或更高的 24.x 版本和 npm，在仓库根目录运行以下命令。`lib/` 随源码提交，每次修改 `src/` 后都要重建。

```bash
npm ci
npm run host:check
npm run build
npm test
npm run package:check
```

- 从[架构地图](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/ARCHITECTURE.md)定位远程接口、剧情事务、提示词和展示代码。
- 编写角色卡可查 [EJS 模板](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/PROMPT_TEMPLATES.md)、[酒馆助手接口矩阵](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/TAVERN_HELPER_INTEGRATION.md)和 [ST 兼容审计](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/ST_COMPATIBILITY_AUDIT.md)。
- 贡献代码前请读[维护约定](https://github.com/Amakurai/dsh-liketavern/blob/main/AGENTS.md)、[本地调试与 CI](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/CI.md)和[发布清单](https://github.com/Amakurai/dsh-liketavern/blob/main/docs/RELEASING.md)。
