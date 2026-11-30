/** 拆开 remote 信封：失败时抛出携带原 error.message 的 Error，成功返回业务值。 */
export function unwrap(result) {
    if (!result.ok)
        throw new Error(result.error.message);
    return result.value;
}
/** 兼容旧版保存的设置草稿；字段与宿主 schema 同名，默认遵循 ST 的卡级提示词偏好。 */
export const DEFAULT_PROMPT_PREFERENCES = {
    preferCharacterPrompt: true,
    preferCharacterInstructions: true,
    cacheFirstLayout: false,
    hideHarnessIdentity: true,
    dropWorkspaceInstructions: true,
    greetingHtmlMode: 'off',
};
export const EMPTY_SESSION_DEFAULTS = {
    cardId: '',
    presetId: '',
    personaId: '',
    lorebookIds: [],
    characterLorebookId: '',
};
