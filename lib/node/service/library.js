import { parseLorebook } from '../../state/lorebook.js';
import { parseStoredPreset, parseStPreset } from '../../state/presetStore.js';
import { jsonEditRevision, personaEditRevision, presetEditRevision, regexEditRevision } from '../../state/characterRevision.js';
import { FloorError } from '../floors.js';
import { CharacterArchivedError } from '../state.js';
// ── 预设 ─────────────────────────────────────────────────────────────────
export async function listPresets(state) {
    return { items: await state.listPresetSummaries() };
}
export async function importPreset(state, request) {
    const { preset, warnings } = parseStPreset(request.json, request.name);
    if (request.name && preset.name === '未命名预设')
        preset.name = request.name;
    // 回显用落盘后的实际 id（identifier 含非法字符时会被净化），UI 按它打开才与磁盘一致。
    const id = await state.savePreset(preset);
    return { id, warnings };
}
export async function savePreset(state, request) {
    let preset;
    try {
        preset = parseStoredPreset(request.preset);
    }
    catch (error) {
        throw new FloorError('invalid-preset', error instanceof Error ? error.message : String(error));
    }
    // 回显用落盘后的实际 id（理由同 importPreset）。
    return state.savePresetSnapshot(preset, { id: request.id, preserveHelperSettings: true, expectedRevision: request.expectedRevision ?? null });
}
export async function deletePreset(state, request) {
    await state.deletePreset(request.id);
    return { deleted: true };
}
export async function getPreset(state, request) {
    const preset = await state.loadPreset(request.id, true);
    if (!preset)
        throw new FloorError('preset-not-found', `预设 ${request.id} 不存在`);
    return { preset, revision: presetEditRevision(preset) };
}
// ── 世界书库 ──────────────────────────────────────────────────────────────
export async function listLorebooks(state) {
    return { items: await state.listLorebooks() };
}
export async function getLorebook(state, request) {
    const json = await state.loadLorebookJson(request.name);
    if (json === null)
        throw new FloorError('lorebook-not-found', `世界书 ${request.name} 不存在`);
    return { json, revision: jsonEditRevision(json) };
}
export async function importLorebook(state, request) {
    // 先归一化验证可读性，再原样落盘；回显名以落盘后的实际 id 为准（原始名带非法字符会被净化）。
    const entries = parseLorebook(request.json, { source: 'global', sourceRef: request.name });
    const id = await state.saveLorebook(request.name, request.json);
    return { name: id, entryCount: entries.length };
}
export async function saveLorebook(state, request) {
    parseLorebook(request.json, { source: 'global', sourceRef: request.name });
    // 回显名以落盘后的实际 id 为准（同 importLorebook）。
    return state.saveLorebookSnapshot(request.name, request.json, request.expectedRevision ?? null);
}
export async function deleteLorebook(state, request) {
    await state.deleteLorebook(request.name);
    return { deleted: true };
}
export async function setLorebookCharacters(state, request) {
    try {
        return await state.setLorebookCharacters(request.name, request.cardIds);
    }
    catch (error) {
        if (error instanceof CharacterArchivedError)
            throw error;
        throw new FloorError('invalid-lorebook', error instanceof Error ? error.message : String(error));
    }
}
export async function getCharacterLorebook(state, request) {
    const book = await state.loadCharacterLorebookRaw(request.cardId);
    if (!book)
        throw new FloorError('lorebook-not-found', `角色 ${request.cardId} 没有内嵌世界书`);
    return { ...book, revision: jsonEditRevision(book.json) };
}
export async function saveCharacterLorebook(state, request) {
    parseLorebook(request.json, { source: 'character', sourceRef: request.cardId });
    return state.saveCharacterLorebook(request.cardId, request.json, request.expectedRevision ?? null);
}
export async function deleteEmbeddedLorebook(state, request) {
    await state.deleteCharacterLorebook(request.cardId);
    return { deleted: true };
}
// ── 人设 ─────────────────────────────────────────────────────────────────
export async function listPersonas(state) {
    return { items: (await state.listPersonas()).map(persona => ({ ...persona, revision: personaEditRevision(persona) })) };
}
/** 自动默认项必须由同一修订的判断授权；只在真实配置冲突后重读，不能覆盖排队期间的用户选择。 */
async function updateDefaultPersona(settingsScope, shouldUpdate, personaId) {
    for (let attempt = 0; attempt < 3; attempt++) {
        const revision = typeof settingsScope.revision === 'function' ? settingsScope.revision() : undefined;
        if (!shouldUpdate(settingsScope.get().defaults?.personaId ?? ''))
            return;
        try {
            await settingsScope.update({ defaults: { personaId } }, revision);
            return;
        }
        catch (cause) {
            if (attempt < 2 && cause !== null && typeof cause === 'object' && 'code' in cause && cause.code === 'SETTINGS_CONFLICT')
                continue;
            throw cause;
        }
    }
}
export async function savePersona(state, settingsScope, request) {
    if (!request.persona?.id)
        throw new FloorError('invalid-persona', '人设缺少 id');
    // 回显与默认页都用落盘后的实际 id：id 被净化过时磁盘 JSON 里的 id 也一并改写，
    // 若继续用原始 id，默认页指向的净化文件与这里回显的 id 会各说各话。
    // 未携带版本的旧客户端只允许新建，不能无条件覆盖已有资产。
    const id = await state.savePersona(request.persona, request.expectedRevision ?? null);
    let defaultWarning;
    // 人设已经写入成功；默认设置是另一项写入，失败应单独回报，不能让客户端误以为资产没保存。
    try {
        await updateDefaultPersona(settingsScope, current => !current, id);
    }
    catch (cause) {
        defaultWarning = cause instanceof Error ? cause.message : String(cause);
    }
    return { id, revision: personaEditRevision({ ...request.persona, id }), ...(defaultWarning ? { defaultWarning } : {}) };
}
export async function deletePersona(state, settingsScope, request) {
    const { id, aliases } = typeof state.deletePersonaWithAliases === 'function'
        ? await state.deletePersonaWithAliases(request.id)
        : { id: await state.deletePersona(request.id), aliases: [request.id] };
    const matchKey = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
    const aliasSet = new Set([request.id, id, ...aliases].map(matchKey));
    await updateDefaultPersona(settingsScope, current => Boolean(current) && aliasSet.has(matchKey(current)), '');
    return { deleted: true };
}
// ── 正则 ─────────────────────────────────────────────────────────────────
export async function listRegexRules(state) {
    return state.getRegexRulesSnapshot();
}
export async function saveRegexRules(state, request) {
    const revision = await state.saveRegexRules(request.rules, request.expectedRevision ?? regexEditRevision([]));
    return { count: request.rules.length, revision };
}
