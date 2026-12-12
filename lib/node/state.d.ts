import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { type HelperScriptLibrary, type HelperScriptAsset, type HelperScriptTarget, type HelperScriptContext, type HelperScriptCommit, type HelperScriptView } from '../core/helperScripts.js';
import type { LlmResolvedModelInfo, LlmRuntime } from '@deepseek-ai/dsh-llm';
import { type MemoryEntry, type PromptPreset, type RegexRule, type WITimerState, type WorldDelta, type WorldInfoEntry } from '../core/types.js';
import { applyCharacterPatch } from '../state/card.js';
import { MemoryStore } from '../state/memory.js';
import type { PipelineResult } from './pipeline.js';
import type { PresetAdapterController } from './presetAdapter.js';
import { Wal } from '../state/wal.js';
import { WorldDeltaStore } from '../state/worlddelta.js';
import { type ArchivedCharacterSummary, type CharacterWorkspace } from '../state/workspace.js';
import { WorkspaceFs } from '../state/workspaceFs.js';
import { type Persona } from '../core/persona.js';
import { type StandingPin } from '../core/standingPin.js';
import { type SessionBinding } from './bindings.js';
import type { TavernConfig } from './config.js';
import { type TavernPaths } from './paths.js';
import { type StorySummary } from '../state/story.js';
export type { Persona } from '../core/persona.js';
/** 永久删除前的持久化引用快照；普通删除须无绑定/损坏引用，强制删除可定向清理目标卡绑定。 */
export interface CharacterDeletePlan {
    stories: Array<StorySummary & {
        bound: boolean;
    }>;
    boundSessionCount: number;
    corruptBindingCount: number;
    /** 宿主中已确认不存在（非活跃且持久化无记录）的孤儿绑定会话数；宿主未提供探测能力时省略。 */
    orphanSessionCount?: number;
    /** 在宿主侧边栏已归档隐藏的绑定会话数。 */
    archivedSessionCount?: number;
    /** 仍在宿主中存在且未归档的绑定会话数。 */
    activeSessionCount?: number;
    /** 当前正有未结束生成楼层的绑定会话数（进行中时禁止强制删除）。 */
    openFloorSessionCount?: number;
}
export type CharacterDeleteSessionStatus = 'active' | 'archived' | 'orphan' | 'unknown';
export interface CharacterReferences {
    sessionIds: string[];
    stories: StorySummary[];
    corruptBindingFiles: string[];
}
/** 真正的 typert 业务错误：内部保留引用身份供测试/诊断，线上 details 只穿透计数。 */
export declare class CharacterInUseError extends RemoteError<'tavern/character-in-use'> {
    readonly references: CharacterReferences;
    constructor(references: CharacterReferences);
}
/** 收纳后只允许原会话原 story 更新选项，不允许新绑定绕过活动列表、导入会话或修改角色资产。 */
export declare class CharacterArchivedError extends RemoteError<'tavern/character-archived'> {
    constructor(message?: string);
}
/** 规范化共享资产文件名：避免空串、相对目录、尾点/空白、Windows 保留设备名与超长 UTF-8 文件名。 */
export declare function safeAssetFileId(name: string): string;
interface WorkspaceHandle {
    fs: WorkspaceFs;
    plainFs: WorkspaceFs;
    wal: Wal;
    memory: MemoryStore;
    deltas: WorldDeltaStore;
    plain: {
        fs: WorkspaceFs;
        memory: MemoryStore;
        deltas: WorldDeltaStore;
    };
    storyStat?: {
        mtimeMs: number;
        size: number;
        revision: number;
        epoch: number;
    };
    chatLoreCache?: {
        rev: number;
        stat: {
            mtimeMs: number;
            size: number;
        } | null;
        revision: number;
        epoch: number;
        entries: WorldInfoEntry[];
    };
}
export declare class TavernState {
    readonly paths: TavernPaths;
    private readonly getConfig;
    private readonly warn;
    /** 宿主作用域持有的布局适配器；agent 销毁不影响其它剧情的注册。 */
    presetAdapter?: PresetAdapterController;
    private readonly workspaces;
    private readonly openingWorkspaces;
    private readonly sweptRoots;
    readonly triggerLogs: Map<string, {
        at: string;
        lines: string[];
    }>;
    /** 会话当前 turn 号（session/event 的 turn/start 维护；WI/记忆检索按 turn 缓存）。 */
    readonly requestDiagnostics: Map<string, {
        text: string;
        truncated: boolean;
    }>;
    readonly turnPlans: Map<string, {
        turn: number;
        cardId: string;
        storyId?: string;
        result: PipelineResult;
    }>;
    /** 已成功组装但尚未完成持久化的计划；失败重试只提交快照，不再次执行模板或推进 WI。 */
    readonly pendingTurnPlans: Map<string, {
        turn: number;
        cardId: string;
        storyId?: string;
        floor: string;
        publish: () => Promise<PipelineResult>;
    }>;
    readonly currentTurns: Map<string, number>;
    /** 当前 turn 内的 step（pre-step / step/start 维护；turn 开始时为 1）。 */
    readonly currentSteps: Map<string, number>;
    /**
     * 步骤收口通知去重标记（sessionId → `turn:nextStep`）：工具执行时注入的【Tavern 步骤】
     * 通知按下一步号去重，防并行工具调用重复注入；turn/end 清除。
     */
    readonly stepNoticeMarks: Map<string, string>;
    /**
     * 会话 → 本轮 beginFloor 实际开的楼层（turn/start 记，turn/end 取走）。
     * 同一张卡的并发会话各有独立楼层（`sessionId#tN`），turn 内写入经
     * `WorkspaceFs.withFloor(entry.floor)` 派生实例隔离，互不覆盖（问题1修复）。
     * 不变式：楼层必须由开层那张卡提交。turn 中途换绑/解绑后当前绑定已经是另一张卡，
     * 若按当前绑定提交，开层那张卡的楼层会永远悬在未提交状态；工具写路径也凭
     * entry.cardId 与当前绑定比对，不一致即拒绝写入（见 tools.ts resolveCtx）。
     */
    readonly openFloors: Map<string, {
        cardId: string;
        storyId?: string;
        floor: string;
        endedWithError?: boolean;
    }>;
    /** 本轮已认领尚未入日志的输入（agent/inbox/claimed 按 turn 经会话队列发布；turn/end 清除）。 */
    readonly pendingInputs: Map<string, string[]>;
    readonly pendingTemplateInputs: Map<string, {
        id: string;
        text: string;
        hasImage?: boolean;
        chat?: boolean;
    }[]>;
    /** 会话 standing 钉死（键 = 会话 × 生成场景；绑定指纹不变则复用第一次写入的字节）。 */
    readonly standingPins: Map<string, StandingPin>;
    /**
     * 本步 system-prompt/assemble 实际写入宿主 system 的 standing（宿主在同一步先组装、后 pre-step）。
     * 布局载体必须记录这份字节；钉位复用旧文本而当轮重算不同（如手改文件未触发修订号）时，
     * 按重算结果建计划会让投影每轮都找不到 standing 而失败。
     */
    readonly appliedStanding: Map<string, string>;
    /**
     * 本步 system-prompt/assemble 实际组装的 runtime context `tavern:turn` 文本。
     * 0.2.1-rc.1 起 ReactLoopAgent.step 在 pre-step 后调用 SystemPrompt.refreshContext 重新求值已注册的
     * context provider（不重跑 assemble waterfall）；provider 函数直接返回该文本以保持字节一致。
     */
    readonly appliedTurnContext: Map<string, string>;
    /** standing 依赖资产的进程内修订号：经本类写方法编辑/删除即 bump，standing 指纹随内容变化失效重算。 */
    private readonly assetRevs;
    /**
     * 库资产解析缓存（热路径读盘放大治理）：key 与 assetRevs 的修订号键对应，
     * 写方法 bump 修订号时 tag 变化即失效。绕开 TavernState 手改文件不会被捕获
     * （与 standing 钉死同一语义，重启即清）。返回值视为只读，调用方不得原地修改。
     */
    private readonly presetCache;
    private readonly loreCache;
    private readonly cardCache;
    private readonly cardCssCache;
    private readonly charLoreCache;
    private readonly personaCache;
    private personaListRev;
    private personaListCache;
    /** 按会话索引的 MVU 状态变更唤醒等待器，供门控维护零延迟响应提交/放弃/换绑。 */
    private readonly mvuWaiters;
    private readonly charScriptCache;
    private readonly presetScriptCache;
    private globalScriptCache;
    /** 全局正则规则解析缓存（rulesFor 每 step 调一次；saveRegexRules bump `regex:global`）。 */
    private globalRegexCache;
    /** 预设内嵌正则编译缓存：以 loadPreset 返回的预设对象为弱引用键，预设修订更新或删除后随旧对象自动释放。 */
    private readonly presetRegexCache;
    /**
     * 卡级正则解析缓存（assets/regex-scripts.json），按 mtime+size 的 stat 指纹失效。
     * 为什么不用 assetRevs 修订号：该文件的写入点都绕开本类写方法——导入走 workspace.ts 的
     * plainFs 直写；指纹能捕获（同 MemoryStore 的指纹缓存思路）。楼层 WAL 回滚只写剧情
     * 草稿根，本缓存读取的是共享卡根（rulesFor → workspace(cardId)），回滚不触及；
     * 旧架构（0.1.8 前回滚写卡根）遗留的 floors.ts 回滚后调用已随重构移除。
     * invalidateCardRegex 保留给同尺寸同刻度的极端直写场景手动兜底。
     */
    private readonly cardRegexCache;
    /** 模型元数据进程内缓存：resolveModelInfo 每步被调（reasoningEffort / 上下文窗口），带 TTL 防配置热更后拿到旧值。 */
    private readonly modelInfoCache;
    /** 待异步压缩的角色工作区（memory_write 超容量时标记；idle 期 runMaintenance 消费，见 memoryMaintenance.ts）。 */
    readonly pendingMemoryCompress: Set<string>;
    /**
     * 会话事件副作用串行队列。session/event 与 inbox 回调本身不能阻塞平台事件派发，
     * 但 beginFloor / 开场白 / commitFloor / idle maintenance 必须保持事件发生顺序。
     */
    private readonly sessionTaskTails;
    /** 最近一个非后台任务的队尾；它在队列中也等待之前的全部任务，但不等之后排入的后台维护。 */
    private readonly sessionCommitTails;
    private readonly activeTaskPromises;
    /** 轮次进行中请求清理运行态的标记；待当前开层在 finishTurn 收口后再彻底清空。 */
    readonly pendingRuntimeClear: Set<string>;
    /** 暂缓开层只标记当前宿主轮，不能用它收口旧 MVU 楼层或抹掉待恢复输入。 */
    readonly deferredTurns: Map<string, number>;
    /** 实时助手事件的收口回执；只保留最近 256 轮，历史加载不依赖或回放这些回执。 */
    readonly helperTurnClosures: Map<string, {
        seq: number;
        storyId: string | undefined;
        error?: string;
        deferred?: boolean;
    }>;
    /** warn 是非致命维护问题的日志出口；host 传入 ctx.logger.warn，测试缺省静默。 */
    constructor(paths: TavernPaths, getConfig: () => TavernConfig, warn?: (message: string) => void);
    init(): Promise<void>;
    /** 清理崩溃遗留的原子写临时文件与草稿目录；只是回收空间，失败不能阻断启动或打开剧情。 */
    private sweepTemps;
    worldInfoFor(binding: SessionBinding): {
        scanDepth: number;
        minActivations: number;
        maxScanDepth: number;
        contextPercent: number;
        tokenBudget: number;
        recursiveScan: boolean;
        maxRecursionSteps: number;
        caseSensitive: boolean;
        matchWholeWords: boolean;
        includeNames: boolean;
        overflowWarning: boolean;
        characterStrategy: 0 | 1 | 2;
        useGroupScoring: boolean;
    };
    get config(): TavernConfig;
    /**
     * 把一个副作用接到同会话队尾；前一任务失败不会毒死后续队列，调用方仍会收到本次异常。
     * 不同会话互不等待，避免把全局运行时退化成单线程。
     */
    enqueueSessionTask<T>(sessionId: string, task: () => Promise<T> | T, options?: {
        background?: boolean;
    }): Promise<T>;
    /** 等待调用时已经排入该会话的副作用完成。 */
    waitForSessionTasks(sessionId: string): Promise<void>;
    /**
     * 只读展示用的屏障：等待调用时已排入的楼层提交、开场白与编辑等非后台任务落定，
     * 不等待其后排入的后台维护。维护的模型请求可能持续数十秒，展示正文不应被它挡住。
     */
    waitForSessionCommits(sessionId: string): Promise<void>;
    private markSweptRoot;
    workspace(cardId: string): Promise<WorkspaceHandle>;
    private evictInactiveCardWorkspaces;
    private evictInactiveStoryWorkspaces;
    /** 资产初始状态与独立剧情状态共用文件面；storyId 缺省仅供初始状态面板及旧数据迁移。 */
    storyWorkspace(cardId: string, storyId?: string): Promise<WorkspaceHandle>;
    discardUnboundStory(cardId: string, storyId: string, sessionId: string): Promise<void>;
    listStories(cardId: string): Promise<StorySummary[]>;
    /** 准备子剧情，在副本内撤销未继承楼层；准备失败不改变源剧情，也不发布半成品。 */
    forkStory(binding: SessionBinding, sessionId: string, prepare: (fs: WorkspaceFs) => Promise<void>, beforePublish?: () => void): Promise<string>;
    listCharacters(): Promise<import("../state/workspace.js").CharacterSummary[]>;
    /** 收纳箱是角色资产视图；卡目录不搬动，已绑定剧情仍可按原 ID 继续读写。 */
    listArchivedCharacters(): Promise<ArchivedCharacterSummary[]>;
    archiveCharacter(cardId: string): Promise<void>;
    restoreCharacter(cardId: string): Promise<void>;
    /** 收纳箱存在性判定（fail-closed：标记文件存在即视为已收纳，即使内容损坏也不放行写操作）。 */
    isCharacterArchived(cardId: string): Promise<boolean>;
    /**
     * 面板写入临界区：按 storyRoot → cardRoot 锁序串行化，与 deleteCharacter（sessions → cardRoot）
     * 互斥且严格遵守全仓 storyRoot → sessions → cardRoot 锁序（无死锁）。
     * 持有两级锁后再复核磁盘上的 card.json 与 story.json 存在性，阻止与 deleteCharacter 竞态时
     * 通过 mkdir({ recursive: true }) 复活已删角色/剧情的僵尸目录。
     */
    withPanelWorkspaceLock<T>(cardId: string, storyId: string | undefined, task: (ws: {
        fs: WorkspaceFs;
        memory: MemoryStore;
        deltas: WorldDeltaStore;
    }) => Promise<T>, onMissingCard?: () => Error): Promise<T>;
    loadCharacter(cardId: string): Promise<CharacterWorkspace | null>;
    /** 读取角色卡前端自定义 CSS（assets/custom.css）；仅用于前端沙箱 iframe 渲染，绝不进入模型提示词或 standing 指纹。 */
    loadCharacterCustomCss(cardId: string): Promise<string>;
    private openFloorSessionsForCard;
    /**
     * 永久删除前的只读预检：列出角色的全部剧情并标注是否仍被会话绑定。
     * 当调用方提供宿主会话状态探测回调时，额外区分孤儿会话、宿主已归档会话与活跃会话。
     */
    characterDeletePlan(cardId: string, classifySession?: (sessionId: string) => Promise<CharacterDeleteSessionStatus>): Promise<CharacterDeletePlan>;
    /**
     * 永久删除角色。会话锁先于卡锁，与 saveBinding（绑定 → 剧情快照）同序；
     * 有效收纳标记、引用检查与 rm 处在同一临界区，避免恢复后旧确认或预检后新绑定插入。
     * - 普通模式（force 未启用）：任一绑定、损坏 session JSON 或未确认剧情均拒绝（CharacterInUseError）。
     * - 强制模式（force=true）：仍要求有效收纳标记且当前无该卡进行中的生成楼层；
     *   先抢救内嵌书（若配置保留），定向清理确认归属该卡的会话绑定文件与运行态（不触碰无关损坏文件），
     *   再永久删除角色卡工作区与全部剧情。
     */
    deleteCharacter(cardId: string, options?: {
        discardStoryIds?: readonly string[];
        force?: boolean;
    }): Promise<{
        salvagedLorebook: string | null;
        clearedBindingCount?: number;
    }>;
    /** 抢救的分配与写入共用资产锁；按实际路径探测占位，不复用同身份旧后缀或 Windows 别名。 */
    private salvageLorebook;
    /** 资产锁内按目录占位选择数字后缀，跳过已有文件后复核候选；不依赖时钟，也不重复读取占位正文。 */
    private probeAvailableAssetId;
    private readAssetCandidates;
    /**
     * assetFileId 多对一净化的冲突检测（问题5修复）：不同显示名可能净化成同一文件 id
     * （「主线 设定」/「主线?设定」→「主线_设定」），后保存者会静默覆盖前者。
     * 先在 base 与数字后缀中定位既有身份，再为新资产寻找空槽；不能让较早的空槽
     * 截断身份查找。同身份多份时无法凭修订推断用户选择，必须显式指定文件 ID。
     * 返回目录中的实际拼写，身份字符串仍严格比较；调用方持有整个资产读改写锁。
     */
    private resolveAssetWriteId;
    private resolveExistingAssetId;
    /** 会话迁移只收集绑定实际引用的共享资产；调用方持有根资产锁直到快照完成。 */
    sessionArchiveAssetPaths(binding: SessionBinding): Promise<string[]>;
    /** 迁移发布新共享文件后作废已缓存的缺失资产；既有资产从不被导入覆盖。 */
    invalidateSessionArchiveAssets(paths: readonly string[]): void;
    /** 角色目录可能此前被查询并缓存为缺失；迁移发布后必须使该缓存和卡级正则失效。 */
    invalidateSessionArchiveCard(cardId: string): void;
    /** 文件名比较遵守宿主文件系统，目录清单保留实际拼写以便修订号与缓存定位一致。 */
    private assetFileKey;
    private assetFileIds;
    /** 删除角色卡内嵌世界书（规范字段、兼容别名、独立资产与 PNG 元数据一并清理）。非楼层写入，不记 WAL。 */
    deleteCharacterLorebook(cardId: string, beforeWrite?: () => void): Promise<void>;
    /** 将导入角色卡扩展里的世界书线索（dsh_tavern.boundLorebookIds / ST extensions.world）按精确 ID 或唯一内部书名匹配到现有公共库。 */
    private resolveImportedLorebookHints;
    /** 导入角色卡（PNG/JSON 字节），落盘工作区并初始化索引。 */
    importCharacter(fileName: string, bytes: Uint8Array, opts?: {
        importWorldBook?: boolean;
    }): Promise<CharacterWorkspace>;
    /**
     * 读取角色卡内嵌世界书原文（card.characterBook 优先，否则 assets/character-book.json）。
     * 供组装管线、工具与设置面板共用，避免只认 library/lorebooks 而漏掉卡内书。
     */
    loadCharacterLorebookRaw(cardId: string): Promise<{
        name: string;
        json: unknown;
        entryCount: number;
    } | null>;
    /** 读取并缓存角色卡内嵌世界书归一化条目（card:/charlore: 修订号变化即失效重算）。 */
    loadCharacterLorebookEntries(cardId: string): Promise<WorldInfoEntry[]>;
    saveCharacterLorebook(cardId: string, json: unknown, expectedRevision?: string | null, beforeWrite?: () => void): Promise<{
        name: string;
        entryCount: number;
        revision: string;
    }>;
    saveCharacter(cardId: string, patch: Parameters<typeof applyCharacterPatch>[1] & {
        customCss?: string;
    }, expectedRevision?: string): Promise<{
        cardId: string;
        name: string;
        revision: string;
    }>;
    /**
     * 从世界书侧批量维护某本公共库世界书与多张活跃角色卡的默认绑定关系。
     * 仅修改绑定状态真正变化的角色卡，且只 bump `cardmeta:` 不打穿 standing 缓存。
     */
    setLorebookCharacters(lorebookName: string, cardIds: readonly string[]): Promise<{
        updated: number;
        affectedCardIds: string[];
    }>;
    createCharacter(name: string): Promise<CharacterWorkspace>;
    /** 脚本树修订只覆盖脚本资产；用户同时修改描述等其它字段时，保存脚本不得覆盖它们。 */
    getCharacterHelperScripts(cardId: string): Promise<HelperScriptLibrary>;
    saveCharacterHelperScripts(cardId: string, revision: string, input: unknown, beforeWrite?: () => void): Promise<HelperScriptLibrary>;
    exportCharacter(cardId: string): Promise<{
        json: unknown;
        pngBase64: string;
        name: string;
    }>;
    /** 全局脚本与预设脚本是共享资产；运行变量继续归属当前剧情，不在此处初始化。 */
    getHelperScriptLibrary(target: HelperScriptTarget): Promise<HelperScriptAsset>;
    saveHelperScriptLibrary(target: HelperScriptTarget, revision: string, input: unknown, beforeWrite?: () => void): Promise<HelperScriptAsset>;
    /** 沙箱只选择库类型，资产身份始终从绑定中派生；绑定锁覆盖校验到资产落盘。 */
    private helperScriptBinding;
    /** 仅读取当前脚本库修订号（复核磁盘/缓存），与 getHelperScriptLibrary 复用同一缓存但不深拷贝整棵脚本树。 */
    private getHelperScriptRevision;
    getSessionHelperScripts(sessionId: string, storyId: string, options?: {
        waitForAdoption?: boolean;
        knownLibraries?: readonly HelperScriptAsset[];
    }): Promise<HelperScriptContext>;
    commitSessionHelperScripts(sessionId: string, request: HelperScriptCommit, beforeWrite?: (binding: SessionBinding) => void): Promise<HelperScriptView>;
    getJournal(cardId: string, storyId?: string): Promise<string>;
    /** 面板保存核对实际读取的正文版本；检查、正文与索引共用剧情/卡锁，内部明确覆盖仍可省略版本。 */
    saveJournal(cardId: string, text: string, storyId?: string, expectedRevision?: string | null, onMissingCard?: () => Error): Promise<string>;
    getChatLorebook(cardId: string, storyId?: string): Promise<unknown>;
    invalidateChatLorebook(cardId: string, storyId: string): void;
    /**
     * 读取并缓存剧情聊天世界书归一化条目（结合修订号、WriteLedger 与 stat 指纹，捕获面板保存、卡面桥与 WAL 回滚）。
     * 损坏文件不进缓存，直接抛出供上层决定报错或降级。
     */
    loadChatLorebookEntries(cardId: string, storyId?: string, existingHandle?: WorkspaceHandle): Promise<WorldInfoEntry[]>;
    saveChatLorebook(cardId: string, json: unknown, storyId?: string, expectedRevision?: string, onMissingCard?: () => Error): Promise<string>;
    listLorebooks(): Promise<string[]>;
    /** 读取世界书原始 JSON（供设置面板编辑）；不存在或损坏返回 null。 */
    loadLorebookJson(name: string): Promise<unknown | null>;
    /** 解析世界书在磁盘上的实际文件 ID（兼容未净化原名与 Windows 大小写别名）；不存在返回 null。 */
    resolveLorebookFileId(name: string): Promise<string | null>;
    loadLorebookEntries(name: string, source: WorldInfoEntry['source']): Promise<WorldInfoEntry[]>;
    /** 落盘并 bump 修订号，返回磁盘上的 id：调用方（服务层/客户端）之后要按这个 id 打开，不能用原始名。 */
    saveLorebook(name: string, json: unknown, beforeWrite?: () => void, expectedRevision?: string | null): Promise<string>;
    /** 编辑按实际文件 ID 核对版本并写回同一文件；导入与新建仍按内部名称分配身份。 */
    saveLorebookSnapshot(name: string, json: unknown, expectedRevision?: string | null, beforeWrite?: () => void): Promise<{
        name: string;
        revision: string;
    }>;
    deleteLorebook(name: string, beforeWrite?: () => void): Promise<void>;
    listPresets(): Promise<string[]>;
    listPresetSummaries(): Promise<Array<{
        id: string;
        name: string;
        regexCount: number;
    }>>;
    /** 库目录允许跳过坏内容；实际选中预设的读取须拒绝损坏，不能冒充内建默认条目。 */
    loadPreset(id: string, strictRead?: boolean): Promise<PromptPreset | null>;
    /** 落盘并 bump 修订号，返回磁盘上的 id（identifier 含非法字符时与 preset.identifier 不同）。 */
    savePreset(preset: PromptPreset, options?: {
        preserveHelperSettings?: boolean;
    }): Promise<string>;
    savePresetSnapshot(preset: PromptPreset, options?: {
        id?: string;
        preserveHelperSettings?: boolean;
        expectedRevision?: string | null;
    }): Promise<{
        id: string;
        revision: string;
    }>;
    deletePreset(id: string): Promise<void>;
    listPersonas(): Promise<Persona[]>;
    /** 列表等普通读取保留坏资产容错；绑定/默认项解析须区分损坏与缺失，不能凭空换成人设回写。 */
    loadPersona(id: string | null, strictRead?: boolean): Promise<Persona | null>;
    /**
     * 本会话实际用人设：绑定指定 > 默认页 > 库里只剩一条。
     * 只建了人设、没在芯片/默认页勾选时，{{user}} 仍应展开成人设名而不是 User。
     */
    resolvePersona(personaId: string | null): Promise<Persona | null>;
    /** 落盘并返回磁盘上的 id；id 被净化过（含冲突后缀）时连同 JSON 里的 id 一起改写，避免文件名和内容各说各话。 */
    savePersona(persona: Persona, expectedRevision?: string | null): Promise<string>;
    deletePersonaWithAliases(id: string): Promise<{
        id: string;
        aliases: string[];
    }>;
    deletePersona(id: string): Promise<string>;
    listRegexRules(): Promise<RegexRule[]>;
    /** 编辑读取不使用热缓存的损坏容错：不能把损坏文件伪装成空列表并授权覆盖。 */
    getRegexRulesSnapshot(): Promise<{
        rules: RegexRule[];
        revision: string;
    }>;
    saveRegexRules(rules: RegexRule[], expectedRevision?: string): Promise<string>;
    /** 某会话生效的全部正则（全局 + 当前角色卡内嵌 + 当前预设内嵌）。 */
    rulesFor(binding: SessionBinding): Promise<RegexRule[]>;
    /** 作废卡级正则缓存：绕过写路径的同尺寸同刻度直写（如外部工具改文件）后手动调用；WAL 回滚不触及共享卡根，无需调用。 */
    invalidateCardRegex(cardId: string): void;
    /**
     * 卡级正则（assets/regex-scripts.json）带 stat 指纹缓存的读取。
     * rulesFor 每 step 调一次；缓存把每步的全文读 + 解析降成一次 stat。
     */
    private cardRegexRules;
    /**
     * 读会话绑定；若 cardId 对应工作区已删，按名字或「库里只剩一张卡」改写到新 ID。
     * 人设未绑定时，接到默认页或库里唯一一条，避免 {{user}} 落成 User。
     * 回收失败则删除绑定文件并返回 null，避免 UI 把文件夹 ID 当成角色名。
     */
    loadBinding(sessionId: string, strictRead?: boolean, personaSelection?: 'resolve' | 'preserve' | 'resolve-tolerant'): Promise<SessionBinding | null>;
    /** 运行时只复核剧情归属并保留人设选择；首次组装自行解析，冻结后的请求、工具和收口不重读人设。 */
    loadStoryBinding(sessionId: string, options?: {
        strictRead?: boolean;
        waitForAdoption?: boolean;
    }): Promise<SessionBinding | null>;
    /** 绑定接管须在工作区锁外等待；调用方随后可在 sessions 锁内复核，避免子分支等待父分支时互锁。 */
    waitForBindingAdoption(sessionId: string): Promise<void>;
    /** 仅等待已在途的绑定接管并取消待重试任务，供解除绑定与会话销毁使用，避免清理前反向触发新接管。 */
    drainBindingAdoption(sessionId: string): Promise<void>;
    /** 不等待绑定接管的锁内复核，避免接管流程等待自己；写入比较用 strictRead 拒绝不确定的 I/O 结果。 */
    loadBindingUnwaited(sessionId: string, strictRead?: boolean, personaSelection?: 'resolve' | 'preserve' | 'resolve-tolerant'): Promise<SessionBinding | null>;
    private readonly bindingAdoptions;
    private readonly bindingAdoptionRetries;
    private readonly terminalBindingAdoptions;
    private readonly clearedAdoptions;
    /** 登记宿主原生分支的绑定接管；同步登记，使随后任何 loadBinding 都先等它结束。 */
    trackBindingAdoption<T>(sessionId: string, work: () => Promise<T>): Promise<T>;
    private loadBindingNow;
    /** Windows 下将请求中的 cardId 规范化为 characters/ 磁盘上的实际目录拼写，与 listCharacters 保持一致。 */
    private resolveCanonicalCardId;
    saveBinding(binding: SessionBinding, beforePublish?: (previous: SessionBinding | null, next: SessionBinding) => void, afterPublish?: (previous: SessionBinding | null, next: SessionBinding) => void): Promise<void>;
    /**
     * 绑定不变时复用第一次 standing，避免组装抖动打穿 KV。钉位按会话 × 生成场景（standingPinKey）。
     * 返回 `reused` 供调用方记观测日志（[standing:pin] hit/recompute）。
     */
    pinStanding(sessionId: string, generationType: string, fingerprint: string, computed: string): {
        text: string;
        reused: boolean;
    };
    /**
     * 组装失败兜底用：只读地取本会话同场景已钉死的 standing，且仅当钉位属于同一张卡才返回。
     * 宁可穿旧同卡钉位也不回退 UNBOUND_STANDING——换段文案会把整个 system 前缀打穿成 0% 缓存。
     * 指纹第三段是 cardId（standingFingerprint 布局），\0 分隔不会出现在字段值里。
     */
    peekStanding(sessionId: string, generationType: string, cardId: string): string | undefined;
    /** 清掉会话全部场景的 standing 钉位（换绑/回收绑定时）。 */
    clearStandingPins(sessionId: string): void;
    /** 共享库资产的 Windows 别名共享修订；缓存与展示继续保留各自请求/实际文件拼写。 */
    private assetRevisionKey;
    private assetRevision;
    private bumpAssetRev;
    /** 按文件 ID 及其原始名称（净化前键）联动失效修订，确保 standing 指纹与冲突后缀副本保持一致。 */
    private bumpNamedAssetRev;
    /**
     * standing 指纹的资产修订标记（稳定顺序）：绑定预设 + 全局世界书 + 主世界书（库书或卡内嵌书）
     * + 卡 + 会话书 + 人设书，末尾再加一个 config 标记。
     * 编辑/删除经本类写方法 bump；运行期绕开 TavernState 手改文件不捕获（standingPins 进程内，重启即清）。
     * 资产键一律走 assetFileId：绑定里可能存着原始名，与写方法 bump 的键必须是同一个。
     */
    standingRevTags(binding: SessionBinding, extra?: {
        personaLorebookId?: string | null;
    }): string[];
    /**
     * 模型元数据解析缓存：同 provider+model 复用一次解析结果（含 reasoning 档与上下文窗口），
     * TTL 过期或时钟回拨后重解析（provider 配置热更后不再拿旧窗口）。失败不缓存（删掉条目让下次重试）；
     * signal 只作用于首次真实解析。
     */
    resolveModelInfoCached(llm: LlmRuntime, provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo>;
    /** 清理会话在内存中的全部运行期状态与缓存。 */
    clearSessionRuntime(sessionId: string): void;
    /** 解除绑定时，换卡前已开启的楼层仍须由 turn/end 按原剧情收口。 */
    private clearOrDeferSessionRuntime;
    /** 清掉会话绑定文件与运行期内存状态；空白新对话复用旧会话时用来去掉上次留下的角色卡与状态。 */
    clearBinding(sessionId: string): Promise<void>;
    /** 唤醒正在等待该会话 MVU 任务收口的门控维护；缺省时唤醒全部会话。 */
    notifyMvuChanged(sessionId?: string): void;
    /** 等待该会话的 MVU 状态变更信号或兜底超时（可随 AbortSignal 立即取消）。 */
    waitForMvuSignal(sessionId: string, signal: AbortSignal, fallbackMs?: number): Promise<void>;
    loadTimers(cardId: string, sessionId: string, storyId?: string): Promise<WITimerState>;
    saveTimers(cardId: string, sessionId: string, state: WITimerState, floor?: string | null, storyId?: string): Promise<void>;
    recordTriggerLog(sessionId: string, lines: string[]): void;
    /**
     * 库资产（世界书 / 预设 / 人设）显示名 → 磁盘文件 id。
     * 写盘路径、删除路径、读取路径和修订号键必须共用这一个 id：
     * 曾经出现过「按净化名写文件、按原始名 bump 修订号」，绑定里存的是净化名，
     * standing 指纹于是一直读一个没人 bump 的键，编辑世界书后钉死永不失效。
     */
    private assetFileId;
    private rootFsPromise;
    /** 数据目录根的 WorkspaceFs（library/personas/regex 等，非角色工作区，无 WAL）。 */
    private rootFs;
    /**
     * 面板/服务层非会话写入专用的角色工作区文件面：floor 恒为 null，绝不记 WAL。
     * 共享句柄 workspace(cardId).fs 不再携带楼层（楼层由 withFloor 派生实例持有），
     * 生成进行中用户在面板的编辑若复用楼层实例，会被记进当前楼层 WAL，回退楼层时把编辑静默改回旧值。
     * turn 流程内的工具写路径仍走 withFloor 派生实例（快照必须进 WAL），这里只供非会话写路径使用。
     */
    private plainFs;
    /**
     * 面板/服务层写路径专用的工作区句柄：floor 恒为 null 的文件面（绝不记 WAL），
     * memory/deltas 建在这个无楼层文件面上并随工作区句柄缓存复用，避免面板编辑与后台维护每次丢失解析缓存；
     * turn 流程内的写路径仍走 workspace(cardId) + withFloor(openFloors 的 entry.floor)。
     */
    plainWorkspace(cardId: string, storyId?: string): Promise<{
        fs: WorkspaceFs;
        memory: MemoryStore;
        deltas: WorldDeltaStore;
    }>;
}
export type { MemoryEntry, WorldDelta };
