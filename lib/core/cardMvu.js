/** 自包含函数注入 opaque iframe；不加载原版主窗口脚本，不自动改写正文或发起模型请求。 */
export function installCardMvu(codec, json) {
    const root = window;
    let active = true, parsing = 0;
    const events = Object.freeze({
        // 与官方 MVU variable_events 同名；缺项会让 eventOn(Mvu.events.X) 在卡面脚本顶层抛错。
        SINGLE_VARIABLE_UPDATED: 'mag_variable_updated',
        VARIABLE_INITIALIZED: 'mag_variable_initialized', VARIABLE_UPDATE_STARTED: 'mag_variable_update_started',
        COMMAND_PARSED: 'mag_command_parsed', VARIABLE_UPDATE_ENDED: 'mag_variable_update_ended',
        BEFORE_MESSAGE_UPDATE: 'mag_before_message_update',
    });
    const check = () => { if (!active)
        throw new Error('MVU 卡面已关闭或重写'); };
    function table(value) {
        const result = json(value);
        if (!result || typeof result !== 'object' || Array.isArray(result))
            throw new Error('MVU 数据必须是普通 JSON 对象');
        return result;
    }
    function data(value) {
        const result = table(value);
        if (!result.stat_data || typeof result.stat_data !== 'object' || Array.isArray(result.stat_data))
            throw new Error('MVU 数据缺少 stat_data 对象');
        if (Object.hasOwn(result.stat_data, '$internal'))
            throw new Error('MVU 临时 $internal 数据不能保存或返回');
        return result;
    }
    function supported(value) {
        if (value.schema !== undefined && value.schema !== '没有用别管这个')
            throw new Error('当前 MVU 适配尚不支持 classic schema 或未知 schema；请使用 Zod 命令处理或普通变量数据');
        function walk(item) {
            if (item === '$__META_EXTENSIBLE__$')
                throw new Error('当前 MVU 适配尚不支持 classic schema 元数据');
            if (!item || typeof item !== 'object')
                return;
            for (const [key, child] of Object.entries(item)) {
                if (['$internal', '$meta', '$arrayMeta'].includes(key))
                    throw new Error('当前 MVU 适配尚不支持 classic schema 元数据或临时字段');
                walk(child);
            }
        }
        walk(value.stat_data);
    }
    function getMvuData(option) {
        check();
        return root.getVariables(option);
    }
    async function replaceMvuData(value, option) {
        check();
        const next = data(value);
        root.replaceVariables(next, option);
        const flush = root.flushHelperVariables;
        if (typeof flush === 'function')
            await flush();
        check();
    }
    /** 合并单条命令的变更日志；数组下标的 null 只是占位，不能覆盖前面命令写下的日志。 */
    function mergeLog(target, source) {
        if (Array.isArray(target) && Array.isArray(source)) {
            for (let i = 0; i < source.length; i++) {
                const value = source[i];
                if (value === null)
                    continue;
                while (target.length <= i)
                    target.push(null);
                const current = target[i];
                if (value && typeof value === 'object' && current && typeof current === 'object' && Array.isArray(value) === Array.isArray(current))
                    mergeLog(current, value);
                else
                    target[i] = value && typeof value === 'object' ? json(value) : value;
            }
            return;
        }
        for (const [key, value] of Object.entries(source)) {
            if (value === null && Array.isArray(source))
                continue;
            const current = target[key];
            if (value && typeof value === 'object' && current && typeof current === 'object' && Array.isArray(value) === Array.isArray(current))
                mergeLog(current, value);
            else
                target[key] = value && typeof value === 'object' ? json(value) : value;
        }
    }
    // MVU 单次事件会同时携带 next（含 stat_data + display_data + delta_data）、before 与回复正文；
    // 预算按 1 MiB 状态上限对齐为 4 MiB，避免中等规模状态在普通 256 KiB 事件上限下必崩。
    const MVU_EVENT_MAX_BYTES = 4 * 1024 * 1024;
    async function emit(name, ...args) {
        check();
        json(args, MVU_EVENT_MAX_BYTES);
        await root.eventEmit(name, ...args);
        check();
        json(args, MVU_EVENT_MAX_BYTES);
    }
    const MAX_COMMANDS = 256, INPUT_MAX_BYTES = 256 * 1024;
    const utf8Bytes = (text) => {
        let bytes = 0;
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            if (code < 0x80)
                bytes++;
            else if (code < 0x800)
                bytes += 2;
            else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
                bytes += 4;
                i++;
            }
            else
                bytes += 3;
        }
        return bytes;
    };
    /** 逐条套用与 Zod 校验前统一核对整批命令数与累计参数字节上限，防止监听器追加命令绕过预算。 */
    function assertCommandBudget(list) {
        if (list.length > MAX_COMMANDS)
            throw new Error('MVU 单次最多 256 个命令');
        let argumentBytes = 0;
        for (const item of list) {
            if (!item || typeof item !== 'object' || Array.isArray(item))
                continue;
            const row = item;
            if (typeof row.reason === 'string')
                argumentBytes += utf8Bytes(row.reason);
            if (Array.isArray(row.args)) {
                for (const arg of row.args)
                    argumentBytes += utf8Bytes(typeof arg === 'string' ? arg : (JSON.stringify(arg) ?? ''));
            }
            if (argumentBytes > INPUT_MAX_BYTES)
                throw new Error('MVU 命令参数超过 256 KiB');
        }
    }
    async function parseMessage(message, oldData) {
        check();
        if (parsing >= 8)
            throw new Error('MVU 解析超过并发预算');
        const before = data(oldData), next = data(before), commands = codec.parse(message);
        parsing++;
        try {
            // Zod 扩展可在命令阶段处理并移除命令；每个异步事件的原对象修改都在下一阶段可见。
            next.display_data = table(next.stat_data);
            next.delta_data = {};
            await emit(events.VARIABLE_UPDATE_STARTED, next);
            await emit(events.COMMAND_PARSED, next, commands, message);
            await emit('mag_command_parsed_for_zod', next, commands, message);
            await emit('mag_command_parsed_ended_for_zod', next, commands, message);
            if (commands.length) {
                assertCommandBudget(commands);
                const validated = data(next);
                supported(validated);
                let stat = validated.stat_data;
                let display = validated.display_data && typeof validated.display_data === 'object' && !Array.isArray(validated.display_data) ? table(validated.display_data) : table(stat);
                const delta = validated.delta_data && typeof validated.delta_data === 'object' && !Array.isArray(validated.delta_data) ? table(validated.delta_data) : {};
                const hasSetOrAdd = commands.some(command => command && typeof command === 'object' && (command.type === 'set' || command.type === 'add'));
                const canBatch = !hasSetOrAdd || (root.__dshTavernSharedEvents !== true && typeof root.__dshTavernHasLocalListeners === 'function' && !root.__dshTavernHasLocalListeners(events.SINGLE_VARIABLE_UPDATED));
                if (canBatch) {
                    // 无 SINGLE_VARIABLE_UPDATED 监听或无 set/add 时整批执行，命中 codec 内部增量预算缓存并保留前序 delta_data。
                    const applied = codec.apply(stat, commands, display);
                    display = applied.display_data;
                    mergeLog(delta, applied.delta_data);
                    next.stat_data = applied.stat_data;
                    next.display_data = display;
                    next.delta_data = delta;
                }
                else {
                    // 逐条应用：每条 set/add 后按官方 MVU 发出 SINGLE_VARIABLE_UPDATED(stat_data, 路径, 旧值, 新值)，
                    // 监听器对 stat_data 的修改在下一条命令前生效；任一条失败整体拒绝。
                    for (const command of commands) {
                        const notify = command.type === 'set' || command.type === 'add';
                        const prevValue = notify ? codec.read(stat, command.args[0]) : null;
                        const applied = codec.apply(stat, [command], display);
                        stat = applied.stat_data;
                        display = applied.display_data;
                        mergeLog(delta, applied.delta_data);
                        next.stat_data = stat;
                        next.display_data = display;
                        next.delta_data = delta;
                        if (notify) {
                            const raw = String(command.args[0]).trim(), quoted = /^(['"])([\s\S]*)\1$/.exec(raw);
                            await emit(events.SINGLE_VARIABLE_UPDATED, next.stat_data, quoted ? quoted[2] : raw, prevValue, codec.read(stat, command.args[0]));
                            stat = data(next).stat_data;
                        }
                    }
                }
                next.delta_data = table(delta);
            }
            await emit(events.VARIABLE_UPDATE_ENDED, next, before);
            await emit('mag_variable_update_ended_for_zod', next, before);
            // 与当前 MVU 实现一致，无命令也返回独立副本；解析本身不落盘。
            const result = data(next);
            supported(result);
            return result;
        }
        finally {
            parsing--;
        }
    }
    async function initialize(value, swipeId) {
        const next = data(value);
        await emit(events.VARIABLE_INITIALIZED, next, swipeId);
        const result = data(next);
        supported(result);
        return result;
    }
    root.__dshTavernMvuInitialize = initialize;
    /**
     * 与 StageDog tavern_resource 的 mvu_zod 同名同行为的本地实现（原文件许可证不明，不随包分发）：
     * 开局按 schema 校验并补全 stat_data；更新时逐条套用命令，只保留通过 schema 的结果，
     * 以 `_` 开头的路径视为只读；命令全部由这里消化，最后写入原生 MVU 认可的 schema 标记。
     */
    function registerMvuSchema(input) {
        check();
        const z = root.z?.z ?? root.z;
        const zod = z;
        const on = root.eventOn;
        if (!zod || typeof on !== 'function')
            throw new Error('registerMvuSchema 需要沙箱内的 zod 与 eventOn');
        const resolve = () => {
            const raw = (typeof input === 'function' ? input() : input);
            if (!raw || typeof raw.safeParse !== 'function')
                throw new Error('registerMvuSchema 需要 zod schema');
            // Zod v4 的 .refine/.superRefine 附着在 ZodObject 自身；优先调用 raw.loose() 保留顶层约束。
            const schema = zod.ZodObject && raw instanceof zod.ZodObject
                ? (typeof raw.loose === 'function' ? raw.loose() : typeof zod.looseObject === 'function' ? zod.looseObject(raw.shape) : raw)
                : raw;
            const registerSchema = root.registerVariableSchema;
            if (typeof registerSchema === 'function' && typeof zod.object === 'function')
                registerSchema(zod.object({ stat_data: schema }), { type: 'message' });
            return schema;
        };
        resolve();
        const report = (level, title, error) => {
            const detail = error && typeof error === 'object' && 'issues' in error ? JSON.stringify(error.issues) : String(error);
            console[level]('[MVU zod] ' + title + '\n' + detail.slice(0, 4000));
        };
        // 比较命令应用后的真实 JSON 键，覆盖转义路径、复制目标、对象合并及父节点替换。
        // schema 自身仍可计算派生字段；只读规则限制的是模型命令，不是 schema 转换。
        const changesReadOnly = (before, after) => {
            if (before === after)
                return false;
            const leftObj = before !== null && typeof before === 'object';
            const rightObj = after !== null && typeof after === 'object';
            if (!leftObj && !rightObj)
                return false;
            const left = leftObj ? before : undefined;
            const right = rightObj ? after : undefined;
            if (left) {
                for (const key of Object.keys(left)) {
                    const lv = left[key], rv = right ? right[key] : undefined;
                    if (key.startsWith('_')) {
                        if (lv !== rv && JSON.stringify(lv) !== JSON.stringify(rv))
                            return true;
                    }
                    else if (changesReadOnly(lv, rv))
                        return true;
                }
            }
            if (right) {
                for (const key of Object.keys(right)) {
                    if (left && Object.hasOwn(left, key))
                        continue;
                    const rv = right[key];
                    if (key.startsWith('_')) {
                        if (JSON.stringify(rv) !== undefined)
                            return true;
                    }
                    else if (changesReadOnly(undefined, rv))
                        return true;
                }
            }
            return false;
        };
        on(events.VARIABLE_INITIALIZED, (variables, swipeId) => {
            if (!active)
                return;
            const target = variables;
            const result = resolve().safeParse(target.stat_data ?? {});
            if (result.success)
                target.stat_data = { ...target.stat_data, ...result.data };
            else
                report('error', `第 ${Number(swipeId) + 1} 条开场白的变量初始化失败`, result.error);
        });
        on('mag_command_parsed_for_zod', (variables, commands) => {
            if (!active || !Array.isArray(commands))
                return;
            assertCommandBudget(commands);
            const target = variables, schema = resolve();
            let currentStat;
            for (const command of commands) {
                let baseline, candidate;
                try {
                    baseline = (currentStat ??= table(target.stat_data));
                    candidate = codec.apply(baseline, [command]).stat_data;
                }
                catch (error) {
                    report('warn', '变量更新命令无法套用，可能需要重 Roll：' + String(command.full_match ?? command.type), error);
                    continue;
                }
                if (changesReadOnly(baseline, candidate))
                    continue;
                const result = schema.safeParse(candidate);
                if (result.success) {
                    currentStat = table(result.data);
                    target.stat_data = currentStat;
                }
                else
                    report('warn', '变量更新不符合 schema，已忽略：' + String(command.full_match ?? command.type), result.error);
            }
        });
        // 命令已按 schema 逐条处理；清空后原生 MVU 不再重复套用。
        on('mag_command_parsed_ended_for_zod', (_variables, commands) => { if (active && Array.isArray(commands))
            commands.length = 0; });
        on('mag_variable_update_ended_for_zod', (variables) => {
            if (!active)
                return;
            const target = variables;
            target.schema = '没有用别管这个';
            delete target.display_data;
            delete target.delta_data;
        });
    }
    root.__dshTavernMvuZod = Object.freeze({ registerMvuSchema });
    const mvu = Object.freeze({ events, getMvuData, replaceMvuData, parseMessage, isDuringExtraAnalysis: () => { check(); return false; } });
    root.Mvu = mvu;
    // 原版依赖 parent.Mvu 的发布方式不适用于不透明源；内置对象在每个沙箱独立安装。
    async function waitGlobalInitialized(name) {
        check();
        if (name !== 'Mvu')
            throw new Error('跨沙箱全局接口尚未适配：' + String(name).slice(0, 128));
        return mvu;
    }
    root.waitGlobalInitialized = waitGlobalInitialized;
    root.TavernHelper = Object.assign(root.TavernHelper ?? {}, { waitGlobalInitialized });
    return () => {
        active = false;
        if (root.Mvu === mvu)
            delete root.Mvu;
        if (root.__dshTavernMvuInitialize === initialize)
            delete root.__dshTavernMvuInitialize;
        if (root.__dshTavernMvuZod?.registerMvuSchema === registerMvuSchema)
            delete root.__dshTavernMvuZod;
        if (root.waitGlobalInitialized === waitGlobalInitialized)
            delete root.waitGlobalInitialized;
        const helper = root.TavernHelper;
        if (helper?.waitGlobalInitialized === waitGlobalInitialized)
            delete helper.waitGlobalInitialized;
    };
}
