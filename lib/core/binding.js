/**
 * 会话绑定的纯函数：角色卡删除后，用名字或「库里只剩一张卡」把陈旧 cardId 接回新工作区。
 * 文件夹 ID（净化名 + hash）不能当展示名，回收失败则视为未绑定。
 * SessionBinding 数据形状也归这里（纯数据，core 层）；持久化在 node/bindings，remote 契约引用本文件。
 */
/**
 * {{pick}} 的聊天身份（对齐 ST 的 chat id hash）：取分支世系的根会话。重新生成、编辑与分支都会
 * 建子会话，但世系根不变，已抽定的设定不会随之改变；无世系的会话即自身。
 */
export function chatPickSeed(binding) {
    return binding.walLineage?.[0]?.sessionId ?? binding.sessionId;
}
/**
 * 合并全局默认世界书与角色卡默认绑定世界书，生成新会话/换卡时的角色世界书选择：
 * - 先过滤掉已从世界书库删除的失效 ID（提供 availableLorebooks 时），去重并保留顺序；
 * - 角色卡无绑定书时 100% 沿用全局默认（向后兼容）；
 * - 角色卡有内嵌书：主书维持全局默认主书（缺省 null → 内嵌书生效），角色绑定书全部挂入 characterLorebookIds（排除与主书重复者）；
 * - 角色卡无内嵌书且全局未指定默认主书：首本角色绑定书进入主书 characterLorebookId（兼容 ST 主书与助手 API），其余进入 characterLorebookIds；
 * - 角色卡无内嵌书但全局已指定默认主书：保留全局主书，并将全部角色绑定书并入 characterLorebookIds（排除与主书重复者），确保两边均不丢失。
 */
export function resolveCharacterLorebookSelection(defaults, cardLore, availableLorebooks) {
    const defaultMain = defaults.characterLorebookId || null;
    const validMain = defaultMain && (!availableLorebooks || availableLorebooks.has(defaultMain)) ? defaultMain : null;
    const rawBound = cardLore?.boundLorebookIds ?? [];
    const bound = [];
    const seen = new Set();
    for (const id of rawBound) {
        if (typeof id !== 'string' || !id || seen.has(id))
            continue;
        if (availableLorebooks && !availableLorebooks.has(id))
            continue;
        seen.add(id);
        bound.push(id);
        if (bound.length >= 64)
            break;
    }
    if (bound.length === 0) {
        return {
            characterLorebookId: validMain,
            useEmbeddedLorebook: undefined,
            characterLorebookIds: undefined,
        };
    }
    if (cardLore?.hasCharacterBook) {
        const additional = bound.filter((id) => id !== validMain);
        return {
            characterLorebookId: validMain,
            useEmbeddedLorebook: true,
            characterLorebookIds: additional.length > 0 ? additional : undefined,
        };
    }
    if (validMain) {
        const additional = bound.filter((id) => id !== validMain);
        return {
            characterLorebookId: validMain,
            useEmbeddedLorebook: undefined,
            characterLorebookIds: additional.length > 0 ? additional : undefined,
        };
    }
    const [primary, ...rest] = bound;
    return {
        characterLorebookId: primary ?? null,
        useEmbeddedLorebook: undefined,
        characterLorebookIds: rest.length > 0 ? rest : undefined,
    };
}
/**
 * 若 binding.cardId 仍在角色列表中则原样返回；否则按 cardName 或唯一剩余角色改写 cardId。
 * 无法回收时返回 null（调用方应丢掉绑定文件，避免 UI 把文件夹 ID 当成角色名）。
 */
export function resolveStaleBinding(binding, characters) {
    if (characters.some((c) => c.cardId === binding.cardId)) {
        const live = characters.find((c) => c.cardId === binding.cardId);
        if (live && binding.cardName !== live.name)
            return { ...binding, cardName: live.name };
        return binding;
    }
    // 按名接回只允许唯一命中：库里有多张同名卡时 find 会静默接错（工作区/记忆/WAL 都按 cardId）。
    const byName = binding.cardName ? characters.filter((c) => c.name === binding.cardName) : [];
    if (byName.length === 1)
        return { ...binding, cardId: byName[0].cardId, cardName: byName[0].name };
    if (characters.length === 1) {
        const only = characters[0];
        return { ...binding, cardId: only.cardId, cardName: only.name };
    }
    return null;
}
