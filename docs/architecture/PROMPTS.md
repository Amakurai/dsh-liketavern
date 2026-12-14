# 提示词计划与请求诊断

[返回架构地图](../ARCHITECTURE.md) · [模板运行时](RUNTIME.md) · [开场白与展示](DISPLAY.md) · [宿主兼容记录](../HOST_COMPATIBILITY.md)

定位一次请求时，先看「最近请求」中的 `stage`、轮次和步骤，再比对同一轮的触发日志。预览按当前设置重新计算，可能已经和请求发出时的角色卡、世界书或时钟不同。

## 三种观察位置

| 位置 | 能确认什么 | 限制 |
| --- | --- | --- |
| `stage=host` | 宿主在 `llm/stream` 交给适配器的系统提示、消息、工具和采样 | 供应商仍可能转换协议 |
| `stage=tavern-adapter` | Tavern 对 DeepSeek 官方路由应用布局后的消息和兼容说明 | 供应商仍负责工具与图片的最终编码 |
| ST 模拟 | 模拟消息顺序、历史正则、预算裁剪 | 不能作为线上发送记录 |

[requestDiagnostics.ts](../../src/node/requestDiagnostics.ts) 只在内存中保留最近八个会话各一份记录。序列化时去掉私有计划和取消信号，超过 2 × 1024 × 1024 个字符串码元则标记截断。重启或淘汰后无法查回。诊断可能含对话内容。

## 一轮只组装一次

```mermaid
sequenceDiagram
    participant H as 宿主
    participant A as agent.ts
    participant P as pipeline.ts
    participant W as 隔离 worker
    H->>A: turn/start 与 inbox 认领
    A->>P: 首次 pre-step
    P->>W: 冻结资产、宏时钟与检索输入
    W-->>P: 世界书、模板结果与布局
    P->>P: 提交本轮状态后发布计划
    P-->>A: standing、turn、布局、采样
    A-->>H: 交回同一 AgentLoop
    opt 本轮还有工具步骤
        H->>A: 再次 pre-step
        A-->>H: 重放计划，工具写入另发确认
    end
```

本轮输入从 `agent/inbox/claimed` 追踪：宿主先发 turn/start，再认领 inbox，随后组装请求，user/message 要到准备完成后才持久化。认领与楼层收口共用会话队列，按当前 turn 校验；尚未认领的未来消息和图片不参与宏、世界书或模板快照。取消后保留于宿主队列的未认领输入，以及 MVU 延迟后归还队列的输入，在下一次认领时按原消息 ID 重新登记。

每轮首次成功组装冻结完整计划与 standing 指纹，后续 step 每次重放同样的通道。设置、资产与时钟中途变化下一轮生效。失败不发布计划、不提交 WI 定时器，也不静默改成缺设定的请求。工具同轮写入通过 notice 确认，下一轮才重新检索。

`pendingTurnPlans` 存放已组装但尚未提交的绝对快照。提交成功才发布到 `turnPlans`，收口后清理。修改工具纪律或段布局时同步递增 `STANDING_PIN_VERSION`。冻结计划的存储和失败恢复见[模板运行时](RUNTIME.md)。

## 提示词的去向

| 数据 | 实际路径 |
| --- | --- |
| 历史前角色定义、稳定预设、确定常驻 WI、非零深度静态注入 | system 段 tavern:standing，工具说明之后 |
| 本轮宏、触发 WI、记忆、世界变化、AN、笔记、历史后条目与 depth=0 内容 | runtime context tavern:turn；历史后条目与 depth=0 保留尾部顺序 |
| 历史消息、图片、工具调用、工具结果 | 宿主 deriveMessages 与 agent-loop |
| DeepSeek API-key 官方通道的预设角色、顺序、深度与模板位置 | 同一 AgentLoop 的 Tavern 适配器，在原始 Message[] 上按冻结身份插入 |
| 历史正则、历史裁剪 | ST 模拟序列与辅助代答 |

`tavern:standing` 位于 `getSectionOrder('TOOLS_SDK') + 10`，保留宿主的工具说明。禁止用 complete 段覆盖系统前缀。`tavern:turn` 承载动态内容，历史后条目与深度零注入排在当轮尾部。

live standing 在模拟预算裁剪前构造，历史增长不再导致角色定义被裁掉并钉死。只有确定常驻条目可进 standing：概率、组竞争、sticky/cooldown/delay、递归门槛或本轮宏都走 turn；probability=0 必须尊重。turn 层世界书受固定预算约束（默认 8192），被裁条目在快照尾部留 uid 清单，模型可按需补读。因此预算决定的是哪些条目完整注入：主键命中最新一条消息（玩家本句）的条目优先于作者 order，更早消息、递归或 sticky 带出的条目先退到清单。插件通道有独立体积检查，宿主历史/system/tools 的最终窗口与压缩由宿主负责，模拟 token 数不能代替实际请求计量。

宿主对 runtime context 跨轮也按字节去重。有尾部指令的 live 计划加入固定本轮编号，使相同 PHI 每轮重新落在新输入后，同轮多步与恢复仍重放同一字节。卡级 main/jailbreak 覆盖在原启用槽位替换，保留角色、顺序与深度；原文只有被 `{{original}}` 引用时才求值。宏变量共用一次组装的顺序值表，另追踪动态来源与传递读取，禁止动态值进入跨轮 standing 钉位。导入采样按字段覆盖插件设置，并同样随整轮计划冻结。

角色覆盖额外受全局 `prompts.preferCharacterPrompt` / `preferCharacterInstructions` 控制，默认开启并计入 standing 指纹；不是 ST 预设字段。同 order 的 relative 条目按原栈稳定排列；深度条目按 order、assistant/user/system 顺序排列，来源仍独立保留以供隔离模板与正则处理，不提前合并不同来源正文。`system_prompt` 仅作为 ST 内建身份往返，与消息 role 分开。三个格式字段存于预设 formatting，正文在 worker 内展开；动态包装进入 turn，空串恢复原字段。

### 布局怎样跟随历史

另保存结构化 `PromptLayout`，在 `agent/pre-step` 给接收批次末条 user/message 附加有界 `source.tavernPromptPlan` 元数据，保留原 ID、source.kind、角色与正文；仅在空批次时创建独立合成载体。元数据保存布局、轮次、会话身份和精确宿主段文本，不作为提示词文本发送。因此最终路由在 agent/request 改变时也可使用同一计划，无需提前猜路由。布局仅含已求值的插件内容与原始消息 ID，不复制经正则改写的历史。预设、世界书、GENERATE、INSERT 和延迟 outlet 的最终结果一起冻结。旧版本未完成轮缺少布局时继续完成旧映射，下一轮才切换。

`agent/request` 将已绑定会话的 `deepseek-official` 路由映射到 `tavern-deepseek`。自持有的公开 `DeepSeekAdapter` 复用已注册设置 namespace 的最终配置、凭证、附件、Files 与 API 扩展；`prepareCall` 委托保持同代连接事实，不另开模型请求或重复进入 llm/stream。适配器在副本中保留宿主工具系统前缀，移除 Tavern 两段内容，再按原角色与身份锚点插入布局条目。当前轮载体固定历史后边界，后续工具步骤不移动它；工具调用与结果不能被插入项拆开。历史锚点被合法摘要替代时，只映射至摘要边界，不恢复旧正文；任意丢失或不明来源拒绝。其它供应商路由暂使用上表的 standing/turn 映射。

assistant 预设条目只存在于请求副本，携带 tavernProjection 标记，绝不写入持久 assistant/message 或伪造历史模型输出；末尾 assistant 不代表供应商专用 prefill/prefix，当前未实现该协议。代答仍使用独立的 system/history 请求，采用历史正则结果，不等同于模拟完整角色序列。

投影默认还清理请求副本：删除宿主身份句（`You are an AI agent powered by DeepSeek Harness.`）与宿主注入的工作区指令消息（`source.kind='agent-instructions'`，即 AGENTS.md 基线），让角色卡与预设独占扮演框架。两项都可分别关闭（设置「隐藏宿主身份句」「剔除工作区指令」，默认开启），只作用于本次请求副本：宿主段注册、Session 历史与会话日志一律不动，清理量记在 `request-cleanup` 诊断里。两个开关与缓存优先布局一样随本轮计划冻结（`cleanup`），同轮中途改设置下一轮才生效，缺少该字段的旧计划不清理。身份句按精确原文连同段间 `\n\n` 删除，宿主改文案时自动退化为 no-op，其余字节不做任何清洗。工作区指令仍在冻结历史里，可能是模板片段的锚点，因此定位与插入阶段照常保留，只在最终输出时跳过，锚在它前后的条目按原间隙落位。

开场白可能同时有面向模型的正文和用于渲染的完整 HTML。如何核对原稿、旧历史和请求副本见[展示路径](DISPLAY.md#开场白的两份正文)。

### 系统消息与模型能力

投影前先按宿主的写入方式还原当前有效的系统提示。旧版使用最近一条完整快照。自 `0.2.3-alpha.1` 起，宿主还会按段记录正文、替换通知和撤销通知。`effectiveHostSystem` 只重放当前请求可见的系统消息，按名称更新或撤销段，遇到 `reset` 则从头建立。重建后只移除和冻结计划匹配的 `tavern:standing` 角色内容，保留纪律、工具 SDK 和其他有效段。段归属损坏、索引重复或冻结内容不符都会停止投影，原始日志保持不变。

新版 `runtime-context` 可以带有 `<system-reminder>` 包装。移除 `tavern:turn` 后，若仍有其他插件的内容，保留原有的首轮或替换说明，并按宿主格式转义正文中的结束标签。

投影同时读取本次 `prepareCall` 冻结的模型能力。`systemPromptUpdate=in-history` 表示最新 system 完整生效，先合并相邻的 Tavern 系统条目，再使每条中途 system 包含宿主 SDK 和截至该位置的全部系统条目，不能只发送增量预设。合并不跨真实 user/assistant 或其它来源的 system。未声明该能力的模型只读首条 system，因此系统条目合并到首条并记录兼容诊断，user/assistant 的位置不变。完整快照在拼接前逐项计数，累计超过 16 MiB 明确拒绝，避免深度条目放大输出；逻辑布局和宿主历史均不被改写。DeepSeek Messages 协议还要求中途 system 位于 user/tool 之后、assistant 或结束之前；不满足时系统条目合并到首条并显示 `messages-system-layout` 诊断。供应商可能合并相邻同角色消息，因此该投影仍不是任意 ST 布局的有线等价物。实际请求可能比两段映射更长，诊断提供处理前后的文本估算和同代模型窗口；估算不含图片与工具编码，不替代供应商实际计量。

预设与模板条目在冻结布局与请求投影两处都跑控制标记检查：`<｜…｜>`、`<|im_start|>`、`[INST]`、`<start_of_turn>` 等模型控制标记一旦出现即明确失败，并点名条目角色与来源；不提供静默剥离，因为改写过的正文若不出现在轨迹里比拒绝更难排查。普通 Markdown、HTML 与 `<think>` 不受影响。投影还会断言宿主 system 仍是请求首条：适配器靠“开头连续的 system”识别系统提示，插件条目一旦把它挤进历史中段，system 会降级成普通 system 更新或历史消息——请求照样发得出去，行为却已改变，因此当场失败而不是降级。

### 缓存优先布局

`缓存优先布局` 默认关闭，按 ST 原位置投影。开启时，静态历史前条目留在原位，动态历史前内容和深度注入移到本轮输入之后，与原有历史后指令组成尾块。尾块以 `turnTailHeader` 标明系统材料，块内的 system 条目按 user 发出，避免改变请求开头或重复发送完整系统快照。

该选项随轮次计划冻结。旧轮次在原消息位置按原 ID 和顺序重放其尾块，直到载体被宿主压缩。丢弃旧尾块会打断可缓存前缀。代价是历史中保留了更多上下文，宿主仍计入每轮 runtime context 的占用。没有该标记的旧计划按原位置投影。

## 路由、采样和资产故障

仅透传 `temperature`、`maxTokens`、`stop` 和模型公开的 `reasoningEffort`。`top_p` 与惩罚项仅用于记录和兼容提示。部署锁定关闭思考时，插件不强行开启。

组装预算使用的模型元数据缓存按 provider/model 保留五分钟；过期或时钟回拨使年龄为负时重新解析，失败不驻留，旧悬挂解析只能返回给原等待者，不能覆盖或删除新缓存。普通聊天与 AI 代答选择 reasoning 档位时重新读取当前公开能力，不能用预算缓存授权已经停用的档位；异步查询后仍复核剧情绑定。代答的能力查询与生成共用现有 60 秒终止信号，取消后不继续发信。宿主随后仍在 `prepareCall` 校验并冻结能力，实际预设投影只使用同次冻结快照，不把辅助缓存当作供应商能力快照。

请求钩子在异步等待后复核当前 turn、cardId、storyId 与冻结结果。绑定服务还在会话锁内完成身份和剧情归属校验后、实际发布变更前，同步调用宿主公开 cancel 并保留 inbox，封闭钩子之后 prepareCall 的等待窗口。旧楼层按原句柄收口；同剧情的预设和人设编辑不取消当前轮。保存比较严格区分临时 I/O 故障与缺失绑定，读盘不确定时拒绝保存，不能丢失 WAL 祖先或误判为换绑。

人设解析也区分缺失与损坏：明确绑定或真正使用的默认人设文件损坏时拒绝读取，不把它当成已删除而改写绑定；修复文件后保留原剧情继续使用。有效的明确人设优先返回，不读取无关默认项。普通人设列表仍可跳过坏文件；容错读取缓存的空结果不能授权严格的绑定恢复。真正删除的人设沿用默认项、唯一人设的回退规则。

人设列表与读取以实际文件 ID 为操作身份，旧 JSON 内残留的 `id` 不能把选择、编辑或删除改指另一份文件。目录只列可直接定位的单层合法文件，备份子目录不进入列表。读取不改写旧文件；带修订的编辑明确定位所选文件、按规范化内容核对 CAS，保存时固化正确 ID 并保留旧原始别名。原始别名匹配多份时继续拒绝猜选，真正删除或并发编辑仍拒绝旧修订。

运行时通过 `loadStoryBinding` 复核剧情归属并保留绑定的人设选择，不在请求、工具或收口路径重新解析人设。首次提示词组装仍严格读取人设；成功冻结后，即使资产文件随后损坏，本轮及重启后的持久计划恢复仍按原快照完成。面板的普通绑定读取继续校验和自愈人设，下一轮首次组装也会明确拒绝坏文件。

绑定预设的首次提示词组装与显式正文读取同样拒绝坏文件，不能把其条目、采样静默替换为内建默认计划。目录列表可保留坏文件的入口以便重新导入修复；真正缺失时保留原有默认回退。资产工具对坏预设返回有界业务错误，不向模型回显本机路径；独立剧情文件读取仍可用。已经成功冻结或持久化的轮次按原快照重放，下一轮首次组装才读取当前预设。

## 工具与宿主压缩

Tavern 模式经 `dsh-agent-preset-registry` 注册和撤销，不再生成 `.agent-presets` 文件。设置通过宿主 volatile Config 与 SettingsForms 更新当前 profile；固定 entry id `dsh-tavern` 让宿主可迁移旧 settings.yaml 的同名节。`presets/tavern/agent.cordis.yml` 同时挂载宿主官方 `@deepseek-ai/dsh-compaction-tool-result-pruner`、`@deepseek-ai/dsh-compaction-basic` 与 `@deepseek-ai/dsh-command-compact`，为 Tavern 会话提供宿主 `/compact` 手动与自动上下文压缩（会话窗口压缩与插件自身的 `memory/archive/` 剧情事实归档相互独立）。

Tavern 预设挂载官方 `dsh-agent-tool-presentation` 的 `mode: ptc`。七个业务工具由宿主生成 SDK，模型只直接调用 `run_code`；工具规范输出由 schema 验证。独立只读工具声明 `isConcurrencySafe`，可在同一程序内并行；写工具不声明并行，使用宿主独占屏障。依赖前项结果的操作依次 await，中间结果只有程序返回/打印的部分进入模型历史，子调用仍由宿主记录。步骤 notice 按模型 step 去重，不按 PTC 子调用累加；写入确认仍保留。模型编写的 PTC 程序使用宿主 `dsh-ptc-runtime-node` 的子进程运行时，第三方卡片/EJS 继续使用原有隔离边界，不能把第三方脚本转交 PTC 执行。

| 调度 | 工具 |
| --- | --- |
| 独立读取可并行 | `tavern_memory_search`、`tavern_lore_read`、`tavern_asset_list`、`tavern_asset_read` |
| 写入独占 | `tavern_memory_write`、`tavern_memory_update`、`tavern_worldstate_update` |

预设目录返回的 identifier 是完整存储身份。`tavern_asset_read({ presetIdentifier: identifier })` 精确读取该条目，保留空白，并允许 `list`、`catalog`、`*` 这样的合法同名条目。旧 `preset` 参数仍接受目录令牌，其它值先精确匹配、未命中才去除前后空白兼容查询；两个定位参数同时传入会明确拒绝。完整定位字段与输出仍共同遵守工具预算，不生成截断后的假身份。

PTC 输出遵循当次 `run_code` 的工具声明。新版持久 REPL 和脚本通过 `inspect(r)` 输出结果，禁止顶层 `return`。旧版需要返回值的函数体仍可使用 `return r`。传递结构化数据时保留无损 JSON，省略 SDK 中缺省的可选项或使用 `?? null`。外层程序报错不会自动撤销已经完成的子工具写入。写入确认仍有效，修复输出格式时不要重复执行已经确认的操作。无回执时先只读核实。写入仍属于原楼层 WAL，可由正常楼层回滚撤销。

当前 dsh 深度冻结 GenerateOptions；agent/request 只变更路由和采样，llm/stream 的 next() 不接收替换消息。结构化预设由适配器转换实现，原始历史和冻结请求不被修改。新正则默认 output/render；input/send、prompt/assemble、prompt/send 仍为模拟与代答用途。

## 回归入口

```bash
npm test -- pipelineCache requestPlanBinding presetRequestProjection ptcTools toolWriteReceipt
```
