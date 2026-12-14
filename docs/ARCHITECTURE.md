# dsh-liketavern 架构地图

[使用指南](../README.md) · [维护约定](../AGENTS.md) · [宿主兼容记录](HOST_COMPATIBILITY.md) · [本地开发与 CI](CI.md)

插件在 DeepSeek Harness 的同一个 AgentLoop 中组装提示词、调用工具和接收回复。要理解一项改动的影响，先确定两件事。**这份数据属于角色、会话还是剧情？这次操作会写入楼层，还是只生成展示结果？**

| 需要排查的问题 | 从这里开始 |
| --- | --- |
| 编辑或分支后出现旧事实、导入中断、保存冲突 | [剧情存储、分支与故障恢复](architecture/STORY.md) |
| 记忆没有命中、摘要缺失、写入被去重 | [记忆检索、去重与归档](architecture/MEMORY.md) |
| 预设位置、工具历史、采样或实际请求与预览不同 | [提示词计划与请求诊断](architecture/PROMPTS.md) |
| 开场白、续写、批量气泡、原生折叠或卡面显示异常 | [消息展示与卡面隔离](architecture/DISPLAY.md) |
| EJS 超时、回复快照缺失、重启后闭包无法恢复 | [隔离计算、模板提交与检查点](architecture/RUNTIME.md) |

## 运行入口与依赖方向

```mermaid
flowchart TB
    Client["Web 客户端 · src/client/"] -->|Typert 请求| RPC["契约 · src/remote.ts"]
    RPC --> Service["TavernService · src/node/service.ts"]
    Host["宿主入口 · src/index.ts"] -->|注册| Service
    Host -->|创建| State["TavernState · src/node/state.ts"]
    Service --> Actions["角色、共享库、绑定、剧情、诊断"]
    Service --> Display["只读展示 · src/node/display/"]
    Service --> Floor["楼层与助手操作"]
    Agent["Agent 入口 · src/agent.ts"] --> Pipeline["管线、工具与空闲维护"]
    Actions --> State
    Floor --> State
    Pipeline --> State
    Display -->|仅加载器读状态| State
    State --> Storage["文件、索引与 WAL · src/state/"]
    Pipeline --> Worker["隔离 worker 与 QuickJS"]
    Display --> Worker
    Worker --> Core["计算与解析 · src/core/"]
```

图中箭头表示主要调用或注册关系。一个宿主实例持有一份 `TavernState`。Agent 与远程服务共用它，因此页面点击和模型工具必须遵守同一套绑定、锁和事务规则。

| 入口 | 职责与限制 |
| --- | --- |
| [src/index.ts](../src/index.ts) | 注册设置、预设、服务、会话生命周期、模型投影和诊断。可选服务由 [hostCompat.ts](../src/node/hostCompat.ts) 探测，局部失败独立降级 |
| [src/agent.ts](../src/agent.ts) | 维护每轮计划，合入采样，注册七个业务工具与空闲维护。普通扮演由宿主发信，AI 代答属于显式辅助调用 |
| [src/client/index.tsx](../src/client/index.tsx) | 注册设置、会话选择、消息操作、失败轮与展示等宿主插槽。界面只通过 Typert 访问插件业务状态 |
| [src/remote.ts](../src/remote.ts) | `METHODS` 定义请求 schema，`TavernMethodResults` 定义结果。由两者派生请求类型、服务契约和客户端调用 |
| [src/core/](../src/core/) 和 [src/state/](../src/state/) | 前者负责纯计算，后者负责文件格式、存储、索引与 WAL。宿主事件、配置和生命周期留在入口与 `src/node/` |

### 远程服务怎样分工

[TavernService](../src/node/service.ts) 显式保留原型方法并实现 `TavernServiceContract`。它接收调用时的宿主上下文，转交下列模块。业务方法返回裸值或抛错，由 gateway 生成 `{ ok, value }` 或 `{ ok, error }`。头像缓存和版本读取器属于服务实例，消息展示的缓存只活到一次调用结束。

| 模块 | 负责的决定 |
| --- | --- |
| [service/characters.ts](../src/node/service/characters.ts) | 上传预算、导入预检、角色详情与保存、删除计划和头像缓存失效 |
| [service/library.ts](../src/node/service/library.ts) | 预设、共享及内嵌世界书、人设、正则的校验和修订冲突 |
| [service/sessionBinding.ts](../src/node/service/sessionBinding.ts) | 校验会话归属、换卡与解除、MVU 激活条件、开场白和空白会话竞态 |
| [service/story.ts](../src/node/service/story.ts) | 手动维护所选剧情的笔记、聊天世界书、记忆、变化层与恢复游标 |
| [service/diagnostics.ts](../src/node/service/diagnostics.ts) | 查询提示词预览、实际请求记录与宿主上下文占用 |
| [display/render.ts](../src/node/display/render.ts) | 单条和批量读取入口，共用准备、隔离计算与展示逻辑 |
| [floors.ts](../src/node/floors.ts) 和 [helperRuntime.ts](../src/node/helperRuntime.ts) | 楼层操作和助手读写。远程入口保留队列调度与写入许可检查，详细约束见[卡面桥](TAVERN_HELPER.md#桥接维护约束) |

## 角色资产与剧情状态

以「同一个角色在两个会话分别加入不同阵营」为例。角色名字和原始设定保存在卡片中，两个会话都能读到。阵营变化写进各自剧情的变化层。一份绑定只把当前会话指向其中一份剧情。

| 身份 | 控制范围 | 何时变化 |
| --- | --- | --- |
| `cardId` | 共享卡片、内嵌设定和新剧情初始状态 | 选择或更换角色。界面展示 `card.name` |
| `sessionId` | 宿主消息日志、输入队列和插件绑定 | 创建或分支会话 |
| `storyId` | 记忆、笔记、聊天世界书、变化、定时器、变量、模板快照和 WAL | 新开剧情、换卡或创建子剧情 |
| `floor` | 一轮衍生写入的回滚边界 | 每次开层派生句柄，结束时提交 |
| 消息 ID 与 `seq` | 消息 ID 用于持久身份，`seq` 用于在宿主日志中定位消息 | 编辑和分支时按实际继承历史重新核对 |

`workspace(cardId)` 提供共享资产与新会话初值。运行中先按绑定读取 `storyWorkspace(cardId, storyId)`。楼层写入用 `fs.withFloor(floor)`，面板和维护使用无楼层文件句柄。更改初始状态不会重置已有剧情。

## 分支与回滚

插件发起的分支先在来源锁内复制剧情，随后在私有草稿中验证整批 WAL、撤销未继承楼层、校准定时器并重建索引。草稿发布成功后才创建并绑定宿主子会话。来源会话保留原状态。

宿主原生分支的子会话已经存在。插件先验证来源与继承前缀，准备独立剧情后再发布绑定。接管期间绑定读取等待完成。两条路径的差异、失败轮重放和 WAL 游标顺序见[剧情事务](architecture/STORY.md)。

## 记忆维护

记忆正文和归档来源属于剧情数据，摘要、索引和检索别名可以派生。搜索包含活跃摘要能追溯到的原文，写入去重只看活跃条目。自动摘要只接受正常 `stop` 结束的完整结果，先写摘要再归档。回滚先展开受影响来源链，再撤销事实。

## 提示词通道和诊断

1. `turn/start` 开层，宿主认领本轮输入。未认领的未来消息不参与世界书扫描。
2. 首次成功组装时冻结角色、预设、人设、资产修订、宏时钟、检索结果、采样与布局。工具步骤重放同一计划，工具写入另发确认。
3. 宿主保留工具系统前缀。稳定材料进入 `tavern:standing`，动态材料进入 `tavern:turn`。DeepSeek 官方 API Key 路由还可在同次 `prepareCall` 的能力约束下投影预设布局。
4. `turn/end` 处理正常结束的回复快照并提交楼层。空闲维护排在提交之后。中途失败的模板提交保留恢复所需的记录。

「最近请求」注明观察位置。ST 模拟用于检查布局和预算，不能代替对真实请求的检查。

## 消息展示投影与原生折叠

客户端按会话收集同一时刻的气泡请求。服务端等已排入的楼层提交，创建一次读取范围，逐条准备正文和模板快照。需要正则计算的任务按共享上下文合并，再按原顺序组装响应。坏快照只影响依赖它的气泡。

纯文本与安全的普通折叠由宿主界面显示。可执行卡面进入独立 iframe。刷新、预览和历史回放都不能提交变量。[展示专题](architecture/DISPLAY.md)列出每一步的输入、失败范围和回归用例。

## 第三方计算与类型检查

第三方正则与世界书计算进入可终止的 worker。EJS 在其中的 QuickJS/WASM 执行。检查点须核对引擎、布局、实现指纹和通信 ABI，旧堆保留原有闭包。交互卡只允许经过来源窗口、运行时和剧情归属校验的枚举接口。

新增远程能力时，在 `src/remote.ts` 同时补充请求 schema 与结果，在对应业务模块实现，再由 `TavernService` 显式转发。复杂资产在落盘前做运行时校验。界面复用真实宿主类型、原生组件和中英文词典。

### 改动后的验证

| 改动 | 优先运行的测试 |
| --- | --- |
| 绑定、分支、写入顺序 | `storyIsolation`、`transactionRecovery`、`floorConcurrency`、`hostForkAdoptionRecovery` |
| 计划、宿主请求、隔离边界 | `pipelineCache`、`requestPlanBinding`、`presetRequestProjection`、`robustBoundaries` |
| 远程服务与展示 | `serviceHardening`、`displayPipeline`、`templateDisplay`、`renderBatch` |
| UI、语言与草稿 | `i18n`、`draftDomLifecycle`、`draftRecoveryFilesystem` |

例如 `npm test -- displayPipeline serviceHardening`。合入前按 [CI 说明](CI.md)重建并检查 `lib/`、运行完整测试和包校验。宿主升级还要执行[安装和界面冒烟](HOST_COMPATIBILITY.md)。
