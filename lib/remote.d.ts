import type { infer as Infer } from 'zod/mini';
import type { AssembledPrompt } from './core/assemble.js';
import { FLOOR_ACTION_BATCH_MAX, RENDER_OUTPUT_BATCH_MAX } from './core/remoteLimits.js';
import type { CharacterCompatibilityReport } from './core/characterCompatibility.js';
import type { SessionBinding } from './core/binding.js';
import type { GreetingFloorState } from './core/greetingLog.js';
import type { TemplateDisplayPart } from './core/templateDisplay.js';
import type { HelperMessageEditResult } from './core/helperChatEdits.js';
import type { HelperDisplayContext, HelperSnapshot, HelperSnapshotBase } from './core/helperRuntime.js';
import type { HelperMvuWork } from './core/helperMvu.js';
import type { HelperWorldbookContext, HelperWorldbookResult } from './core/helperWorldbook.js';
import type { HelperScriptBundle, HelperScriptLibrary, HelperScriptAsset, HelperScriptContext, HelperScriptView } from './core/helperScripts.js';
import type { Persona } from './core/persona.js';
import type { SiblingSwipe } from './core/siblings.js';
import type { CharacterCard, ChatMessage, MemoryEntry, PromptPreset, RegexRule, WIEngineResult, WorldDelta } from './core/types.js';
import type { CacheUsageSummary } from './core/cacheUsage.js';
import type { TavernConfigRaw } from './node/config.js';
import type { ForkResult } from './node/floors.js';
import type { PluginAbout, PluginUpdate } from './node/pluginAbout.js';
import type { ArchivedCharacterSummary, CharacterSummary } from './state/workspace.js';
/**
 * Tavern 资产生命周期的稳定远程错误词汇。details 只携带可公开的计数，
 * 会话 ID、story 元数据和损坏文件名只留在 host 内部诊断，不穿过 typert 边界。
 */
declare module '@deepseek-ai/dsh-typert-protocol' {
    interface RemoteErrorDetailsMap {
        'tavern/character-not-archived': Record<string, never>;
        'tavern/character-archived': Record<string, never>;
        'tavern/character-in-use': {
            readonly sessionCount: number;
            readonly storyCount: number;
            readonly corruptBindingCount: number;
        };
    }
}
export { FLOOR_ACTION_BATCH_MAX, RENDER_OUTPUT_BATCH_MAX };
/** method → [request shape, value schema, 简介] */
export declare const METHODS: {
    listSessionImportWorkspaces: {
        req: import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    exportSessionArchive: {
        req: import("zod/mini").ZodMiniObject<{
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    importSessionArchive: {
        req: import("zod/mini").ZodMiniObject<{
            workspaceId: import("zod/mini").ZodMiniString<string>;
            archiveJson: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    abandonHelperMvu: {
        req: import("zod/mini").ZodMiniObject<{
            sessionId: import("zod/mini").ZodMiniString<string>;
            storyId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    enableHelperMvu: {
        req: import("zod/mini").ZodMiniObject<{
            sessionId: import("zod/mini").ZodMiniString<string>;
            storyId: import("zod/mini").ZodMiniString<string>;
            mode: import("zod/mini").ZodMiniEnum<{
                follow: "follow";
                explicit: "explicit";
            }>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    prepareHelperMvuJob: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniString<string>;
            runtimeId: import("zod/mini").ZodMiniString<string>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    commitHelperMvuJob: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniString<string>;
            runtimeId: import("zod/mini").ZodMiniString<string>;
            jobId: import("zod/mini").ZodMiniString<string>;
            token: import("zod/mini").ZodMiniString<string>;
            data: import("zod/mini").ZodMiniUnknown;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getEditorDraft: {
        req: import("zod/mini").ZodMiniObject<{
            owner: import("zod/mini").ZodMiniString<string>;
            key: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    saveEditorDraft: {
        req: import("zod/mini").ZodMiniObject<{
            value: import("zod/mini").ZodMiniUnknown;
            owner: import("zod/mini").ZodMiniString<string>;
            key: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    deleteEditorDraft: {
        req: import("zod/mini").ZodMiniObject<{
            owner: import("zod/mini").ZodMiniString<string>;
            key: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    listStories: {
        req: import("zod/mini").ZodMiniObject<{
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    listCharacters: {
        req: import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    listArchivedCharacters: {
        req: import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    archiveCharacter: {
        req: import("zod/mini").ZodMiniObject<{
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    restoreCharacter: {
        req: import("zod/mini").ZodMiniObject<{
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    inspectCharacter: {
        req: import("zod/mini").ZodMiniObject<{
            name: import("zod/mini").ZodMiniString<string>;
            dataBase64: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    importCharacter: {
        req: import("zod/mini").ZodMiniObject<{
            name: import("zod/mini").ZodMiniString<string>;
            dataBase64: import("zod/mini").ZodMiniString<string>;
            importWorldBook: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getCharacterDeletePlan: {
        req: import("zod/mini").ZodMiniObject<{
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    deleteCharacter: {
        req: import("zod/mini").ZodMiniObject<{
            discardStoryIds: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
            force: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getCharacterDetail: {
        req: import("zod/mini").ZodMiniObject<{
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    saveCharacter: {
        req: import("zod/mini").ZodMiniObject<{
            expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            name: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            description: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            personality: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            scenario: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            firstMes: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            alternateGreetings: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
            mesExample: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            systemPrompt: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            postHistoryInstructions: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            creatorNotes: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            creator: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            characterVersion: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            tags: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
            boundLorebookIds: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
            customCss: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            depthPrompt: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniObject<{
                prompt: import("zod/mini").ZodMiniString<string>;
                depth: import("zod/mini").ZodMiniInt;
                role: import("zod/mini").ZodMiniEnum<{
                    user: "user";
                    system: "system";
                    assistant: "assistant";
                }>;
            }, import("zod/v4/core").$strip>>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    createCharacter: {
        req: import("zod/mini").ZodMiniObject<{
            name: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    exportCharacter: {
        req: import("zod/mini").ZodMiniObject<{
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    listPresets: {
        req: import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    importPreset: {
        req: import("zod/mini").ZodMiniObject<{
            name: import("zod/mini").ZodMiniString<string>;
            json: import("zod/mini").ZodMiniUnknown;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    savePreset: {
        req: import("zod/mini").ZodMiniObject<{
            preset: import("zod/mini").ZodMiniUnknown;
            id: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    deletePreset: {
        req: import("zod/mini").ZodMiniObject<{
            id: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getPreset: {
        req: import("zod/mini").ZodMiniObject<{
            id: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    listLorebooks: {
        req: import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getLorebook: {
        req: import("zod/mini").ZodMiniObject<{
            name: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    importLorebook: {
        req: import("zod/mini").ZodMiniObject<{
            name: import("zod/mini").ZodMiniString<string>;
            json: import("zod/mini").ZodMiniUnknown;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    saveLorebook: {
        req: import("zod/mini").ZodMiniObject<{
            name: import("zod/mini").ZodMiniString<string>;
            json: import("zod/mini").ZodMiniUnknown;
            expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    deleteLorebook: {
        req: import("zod/mini").ZodMiniObject<{
            name: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    setLorebookCharacters: {
        req: import("zod/mini").ZodMiniObject<{
            name: import("zod/mini").ZodMiniString<string>;
            cardIds: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getCharacterLorebook: {
        req: import("zod/mini").ZodMiniObject<{
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    saveCharacterLorebook: {
        req: import("zod/mini").ZodMiniObject<{
            json: import("zod/mini").ZodMiniUnknown;
            expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    deleteEmbeddedLorebook: {
        req: import("zod/mini").ZodMiniObject<{
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getChatLorebook: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    saveChatLorebook: {
        req: import("zod/mini").ZodMiniObject<{
            json: import("zod/mini").ZodMiniUnknown;
            expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getJournal: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    saveJournal: {
        req: import("zod/mini").ZodMiniObject<{
            text: import("zod/mini").ZodMiniString<string>;
            expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    listPersonas: {
        req: import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    savePersona: {
        req: import("zod/mini").ZodMiniObject<{
            persona: import("zod/mini").ZodMiniObject<{
                id: import("zod/mini").ZodMiniString<string>;
                name: import("zod/mini").ZodMiniString<string>;
                description: import("zod/mini").ZodMiniString<string>;
                avatar: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                lorebookId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
            }, import("zod/v4/core").$strip>;
            expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    deletePersona: {
        req: import("zod/mini").ZodMiniObject<{
            id: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    listRegexRules: {
        req: import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    saveRegexRules: {
        req: import("zod/mini").ZodMiniObject<{
            rules: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniObject<{
                id: import("zod/mini").ZodMiniString<string>;
                name: import("zod/mini").ZodMiniString<string>;
                find: import("zod/mini").ZodMiniString<string>;
                replace: import("zod/mini").ZodMiniString<string>;
                enabled: import("zod/mini").ZodMiniBoolean<boolean>;
                scopes: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniEnum<{
                    input: "input";
                    output: "output";
                    prompt: "prompt";
                }>>;
                timing: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniEnum<{
                    assemble: "assemble";
                    send: "send";
                    render: "render";
                }>>;
                minDepth: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniNumber<number>>;
                maxDepth: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniNumber<number>>;
                substituteRegex: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniLiteral<0>, import("zod/mini").ZodMiniLiteral<1>, import("zod/mini").ZodMiniLiteral<2>]>;
                source: import("zod/mini").ZodMiniEnum<{
                    user: "user";
                    card: "card";
                    preset: "preset";
                }>;
                roles: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniEnum<{
                    user: "user";
                    system: "system";
                    assistant: "assistant";
                }>>>;
                trimStrings: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                trimStringsRegex: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
            }, import("zod/v4/core").$strip>>;
            expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getSessionBinding: {
        req: import("zod/mini").ZodMiniObject<{
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    setSessionBinding: {
        req: import("zod/mini").ZodMiniObject<{
            binding: import("zod/mini").ZodMiniObject<{
                sessionId: import("zod/mini").ZodMiniString<string>;
                cardId: import("zod/mini").ZodMiniString<string>;
                cardName: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                presetId: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                personaId: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                lorebookIds: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
                characterLorebookId: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                useEmbeddedLorebook: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                characterLorebookIds: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                worldInfo: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                    scanDepth: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                    minActivations: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                    maxScanDepth: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                    contextPercent: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                    tokenBudget: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                    recursiveScan: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                    maxRecursionSteps: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                    caseSensitive: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                    matchWholeWords: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                    includeNames: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                    overflowWarning: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                    characterStrategy: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniLiteral<0>, import("zod/mini").ZodMiniLiteral<1>, import("zod/mini").ZodMiniLiteral<2>]>>;
                    useGroupScoring: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                }, import("zod/v4/core").$strip>>;
                interactiveCards: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniBoolean<boolean>>;
                helperMvu: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                greetingIndex: import("zod/mini").ZodMiniInt;
                authorNote: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                injectJournal: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                walLineage: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                    throughTurn: import("zod/mini").ZodMiniInt;
                }, import("zod/v4/core").$strip>>>;
                createdAt: import("zod/mini").ZodMiniString<string>;
            }, import("zod/v4/core").$strip>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    clearSessionBinding: {
        req: import("zod/mini").ZodMiniObject<{
            onlyIfBlank: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    ensureGreeting: {
        req: import("zod/mini").ZodMiniObject<{
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getGreetingSwipe: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniString<string>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    renderOutputText: {
        req: import("zod/mini").ZodMiniObject<{
            text: import("zod/mini").ZodMiniString<string>;
            messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    renderOutputTexts: {
        req: import("zod/mini").ZodMiniObject<{
            items: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniObject<{
                text: import("zod/mini").ZodMiniString<string>;
                messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
            }, import("zod/v4/core").$strip>>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getHelperEventState: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            closedSeq: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getHelperSnapshot: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniInt;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getHelperScriptBundle: {
        req: import("zod/mini").ZodMiniObject<{
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getCharacterHelperScripts: {
        req: import("zod/mini").ZodMiniObject<{
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    openHelperFrame: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniInt;
            storyId: import("zod/mini").ZodMiniString<string>;
            frameId: import("zod/mini").ZodMiniString<string>;
            runtimeId: import("zod/mini").ZodMiniString<string>;
            epoch: import("zod/mini").ZodMiniInt;
            readOnly: import("zod/mini").ZodMiniBoolean<boolean>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    closeHelperFrame: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniInt;
            frameId: import("zod/mini").ZodMiniString<string>;
            runtimeId: import("zod/mini").ZodMiniString<string>;
            epoch: import("zod/mini").ZodMiniInt;
            token: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    editHelperMessages: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniInt;
            storyId: import("zod/mini").ZodMiniString<string>;
            historyRevision: import("zod/mini").ZodMiniString<string>;
            edits: import("zod/mini").ZodMiniUnknown;
            before: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniUnknown>;
            frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                frameId: import("zod/mini").ZodMiniString<string>;
                runtimeId: import("zod/mini").ZodMiniString<string>;
                epoch: import("zod/mini").ZodMiniInt;
                token: import("zod/mini").ZodMiniString<string>;
            }, import("zod/v4/core").$strip>>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    rebindHelperWorldbooks: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniInt;
            storyId: import("zod/mini").ZodMiniString<string>;
            bindingRevision: import("zod/mini").ZodMiniString<string>;
            kind: import("zod/mini").ZodMiniEnum<{
                chat: "chat";
                character: "character";
                global: "global";
                "ensure-chat": "ensure-chat";
                settings: "settings";
            }>;
            selection: import("zod/mini").ZodMiniUnknown;
            frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                frameId: import("zod/mini").ZodMiniString<string>;
                runtimeId: import("zod/mini").ZodMiniString<string>;
                epoch: import("zod/mini").ZodMiniInt;
                token: import("zod/mini").ZodMiniString<string>;
            }, import("zod/v4/core").$strip>>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getHelperWorldbookContext: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniString<string>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    helperWorldbookOperation: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniInt;
            storyId: import("zod/mini").ZodMiniString<string>;
            bindingRevision: import("zod/mini").ZodMiniString<string>;
            name: import("zod/mini").ZodMiniString<string>;
            operation: import("zod/mini").ZodMiniEnum<{
                delete: "delete";
                replace: "replace";
                get: "get";
                create: "create";
                upsert: "upsert";
            }>;
            revision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            entries: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniUnknown>;
            label: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                frameId: import("zod/mini").ZodMiniString<string>;
                runtimeId: import("zod/mini").ZodMiniString<string>;
                epoch: import("zod/mini").ZodMiniInt;
                token: import("zod/mini").ZodMiniString<string>;
            }, import("zod/v4/core").$strip>>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getSessionHelperScripts: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniString<string>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    commitSessionHelperScripts: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniString<string>;
            bindingRevision: import("zod/mini").ZodMiniString<string>;
            type: import("zod/mini").ZodMiniEnum<{
                preset: "preset";
                character: "character";
                global: "global";
            }>;
            revision: import("zod/mini").ZodMiniString<string>;
            trees: import("zod/mini").ZodMiniUnknown;
            frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                frameId: import("zod/mini").ZodMiniString<string>;
                runtimeId: import("zod/mini").ZodMiniString<string>;
                epoch: import("zod/mini").ZodMiniInt;
                token: import("zod/mini").ZodMiniString<string>;
            }, import("zod/v4/core").$strip>>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getHelperScriptLibrary: {
        req: import("zod/mini").ZodMiniObject<{
            target: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniObject<{
                type: import("zod/mini").ZodMiniLiteral<"global">;
            }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                type: import("zod/mini").ZodMiniLiteral<"preset">;
                presetId: import("zod/mini").ZodMiniString<string>;
            }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                type: import("zod/mini").ZodMiniLiteral<"character">;
                cardId: import("zod/mini").ZodMiniString<string>;
            }, import("zod/v4/core").$strip>]>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    saveHelperScriptLibrary: {
        req: import("zod/mini").ZodMiniObject<{
            target: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniObject<{
                type: import("zod/mini").ZodMiniLiteral<"global">;
            }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                type: import("zod/mini").ZodMiniLiteral<"preset">;
                presetId: import("zod/mini").ZodMiniString<string>;
            }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                type: import("zod/mini").ZodMiniLiteral<"character">;
                cardId: import("zod/mini").ZodMiniString<string>;
            }, import("zod/v4/core").$strip>]>;
            revision: import("zod/mini").ZodMiniString<string>;
            trees: import("zod/mini").ZodMiniUnknown;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    saveCharacterHelperScripts: {
        req: import("zod/mini").ZodMiniObject<{
            cardId: import("zod/mini").ZodMiniString<string>;
            revision: import("zod/mini").ZodMiniString<string>;
            trees: import("zod/mini").ZodMiniUnknown;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    commitHelperVariables: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniInt;
            storyId: import("zod/mini").ZodMiniString<string>;
            historyRevision: import("zod/mini").ZodMiniString<string>;
            changes: import("zod/mini").ZodMiniUnknown;
            frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                frameId: import("zod/mini").ZodMiniString<string>;
                runtimeId: import("zod/mini").ZodMiniString<string>;
                epoch: import("zod/mini").ZodMiniInt;
                token: import("zod/mini").ZodMiniString<string>;
            }, import("zod/v4/core").$strip>>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    swipeGreeting: {
        req: import("zod/mini").ZodMiniObject<{
            index: import("zod/mini").ZodMiniInt;
            frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                frameId: import("zod/mini").ZodMiniString<string>;
                runtimeId: import("zod/mini").ZodMiniString<string>;
                epoch: import("zod/mini").ZodMiniInt;
                token: import("zod/mini").ZodMiniString<string>;
            }, import("zod/v4/core").$strip>>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    regenerate: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            turn: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    recoverFailedTurn: {
        req: import("zod/mini").ZodMiniObject<{
            turn: import("zod/mini").ZodMiniInt;
            endSeq: import("zod/mini").ZodMiniInt;
            action: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniLiteral<"retry">, import("zod/mini").ZodMiniLiteral<"discard">]>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    rollbackToFloor: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            turn: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getFloorUserMessage: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniString<string>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    editUserMessage: {
        req: import("zod/mini").ZodMiniObject<{
            text: import("zod/mini").ZodMiniString<string>;
            messageId: import("zod/mini").ZodMiniString<string>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getFloorAssistantMessage: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniString<string>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    editAssistantMessage: {
        req: import("zod/mini").ZodMiniObject<{
            text: import("zod/mini").ZodMiniString<string>;
            messageId: import("zod/mini").ZodMiniString<string>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    continueFloor: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniString<string>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getFloorSiblings: {
        req: import("zod/mini").ZodMiniObject<{
            messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            turn: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniObject<{
            swipe: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniObject<{
                turn: import("zod/mini").ZodMiniInt;
                index: import("zod/mini").ZodMiniInt;
                total: import("zod/mini").ZodMiniInt;
                siblings: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
            }, import("zod/v4/core").$strip>>;
        }, import("zod/v4/core").$strip>;
        summary: string;
    };
    getFloorActionStates: {
        req: import("zod/mini").ZodMiniObject<{
            messageIds: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    impersonate: {
        req: import("zod/mini").ZodMiniObject<{
            hint: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getMemories: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    saveMemory: {
        req: import("zod/mini").ZodMiniObject<{
            id: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            body: import("zod/mini").ZodMiniString<string>;
            tags: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
            keys: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    deleteMemory: {
        req: import("zod/mini").ZodMiniObject<{
            id: import("zod/mini").ZodMiniString<string>;
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    compressMemories: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getStoryRecovery: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    resetStoryRecovery: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getWorldDeltas: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    revokeWorldDelta: {
        req: import("zod/mini").ZodMiniObject<{
            id: import("zod/mini").ZodMiniString<string>;
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    addWorldDelta: {
        req: import("zod/mini").ZodMiniObject<{
            type: import("zod/mini").ZodMiniEnum<{
                update: "update";
                add: "add";
                invalidate: "invalidate";
            }>;
            content: import("zod/mini").ZodMiniString<string>;
            ref: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
            keys: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
            order: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    exportMergedLorebook: {
        req: import("zod/mini").ZodMiniObject<{
            storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getTriggerLog: {
        req: import("zod/mini").ZodMiniObject<{
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    previewPrompt: {
        req: import("zod/mini").ZodMiniObject<{
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getContextUsage: {
        req: import("zod/mini").ZodMiniObject<{
            sessionId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getDataInfo: {
        req: import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getPluginAbout: {
        req: import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    checkPluginUpdate: {
        req: import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getAvatar: {
        req: import("zod/mini").ZodMiniObject<{
            cardId: import("zod/mini").ZodMiniString<string>;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    getSettings: {
        req: import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
    updateSettings: {
        req: import("zod/mini").ZodMiniObject<{
            patch: import("zod/mini").ZodMiniUnknown;
        }, import("zod/v4/core").$strip>;
        value: import("zod/mini").ZodMiniUnknown;
        summary: string;
    };
};
export type TavernServiceContract = {
    [K in keyof TavernMethodResults]: (request: TavernMethodRequests[K]) => TavernMethodResults[K] | Promise<TavernMethodResults[K]>;
};
export type TavernMethodRequests = {
    [K in keyof typeof METHODS]: Infer<typeof METHODS[K]['req']>;
};
/** inspectCharacter 的导入前预览（不落盘）。 */
export interface CharacterInspect {
    name: string;
    hasAvatar: boolean;
    hasCharacterBook: boolean;
    characterBookName: string | null;
    entryCount: number;
    compatibility: CharacterCompatibilityReport;
}
/** getCharacterDetail 的角色卡详情（归一化卡的扁平字段 + 世界书/头像元信息）。 */
export interface CharacterDetail {
    cardId: string;
    revision: string;
    name: string;
    description: string;
    personality: string;
    scenario: string;
    firstMes: string;
    alternateGreetings: string[];
    mesExample: string;
    systemPrompt: string;
    postHistoryInstructions: string;
    creatorNotes: string;
    creator: string;
    characterVersion: string;
    tags: string[];
    spec: CharacterCard['spec'];
    hasCharacterBook: boolean;
    characterBookName: string | null;
    characterBookEntryCount: number;
    hasAvatar: boolean;
    depthPrompt: CharacterCard['depthPrompt'];
    extensions: CharacterCard['extensions'];
    /** 角色卡默认绑定的公共库世界书 ID 列表（可选以兼容旧宿主响应）。 */
    boundLorebookIds?: string[];
    /** 角色卡前端自定义 CSS（仅注入前端沙箱 iframe，绝不进入模型上下文）。 */
    customCss?: string;
    /** CCv3 nickname 生效后的提示词身份；列表、标题与头像仍使用 name。 */
    characterName?: string;
}
/** listPresets 的预设摘要。 */
export interface PresetSummary {
    id: string;
    name: string;
    regexCount: number;
}
/** 展示正则的去重诊断；仅传前 64 条，total 保留实际去重条数以标明截断。 */
export interface DisplayRegexDiagnostics {
    errors: Array<{
        ruleId: string;
        ruleName: string;
        message: string;
    }>;
    total: number;
}
/** 开场白入模净化后的展示统计（支持新会话宿主日志分离与旧会话请求副本兜底两种口径）。 */
export interface GreetingOptimizationInfo {
    mode: 'strip-code' | 'plain-text';
    /** 'host-history'：写入宿主日志前已分离，全供应商与宿主上下文计量均受益；'request-copy'：旧会话在发信副本与扫描中剥离。 */
    scope?: 'host-history' | 'request-copy';
    rawChars: number;
    promptChars: number;
    rawTokensEst: number;
    promptTokensEst: number;
    placeholderFallback?: boolean;
    /** 旧会话仅在请求副本中净化时附带的有界预览文本（最多 128 KiB），供前端检视弹窗对照实际入模内容。 */
    promptPreview?: string;
}
/** renderOutputText：展示文本经 output/render 正则与 HTML 抽取后的形态。 */
export interface RenderedOutput {
    /** 原文包含未闭合卡面；显示待续写提示，保持源码在原始消息中。 */
    pendingHtml?: true;
    /** 当前消息是否为本插件写入的开场白。 */
    isGreeting?: boolean;
    /** 若开场白写入时已与入模纯文本分离，标明净化模式与体积压缩对比。 */
    greetingOptimization?: GreetingOptimizationInfo;
    /** iframe 卡面需要的完整历史与变量快照；纯文本不携带。 */
    helper?: HelperSnapshot;
    /** 纯文本匹配脚本选项和展示事件所需的有界只读身份。 */
    helperContext?: HelperDisplayContext;
    helperScripts?: HelperScriptContext;
    helperWorldbooks?: HelperWorldbookContext;
    userName?: string;
    /** 交互卡 {{char}} 宏使用的有效角色身份；气泡标题与 name2 仍使用资产 name。 */
    characterName?: string;
    /** 角色卡前端自定义 CSS（仅在允许 HTML 渲染时附带；绝不进入提示词）。 */
    cardCss?: string;
    parts?: TemplateDisplayPart[];
    regexDiagnostics?: DisplayRegexDiagnostics;
    text: string;
    html: string | null;
    htmls: string[];
    interactiveCards: boolean;
    whitelist: string[];
    greetings: string[];
    greetingIndex: number;
    canSwipeGreeting: boolean;
}
/** renderOutputTexts 的单项：卡面快照、脚本库、世界书、角色卡 CSS 与开场白列表改为引用批次共享部分。 */
export type RenderedOutputBatchItem = Omit<RenderedOutput, 'helper' | 'helperScripts' | 'helperWorldbooks' | 'cardCss' | 'greetings'> & {
    /** 存在时该项带卡面快照：批次 helperBase 加上这个 currentMessageId。 */
    helperMessageId?: number;
    /** 存在时该项带批次共享的 helperScripts 与 helperWorldbooks。 */
    helperExtras?: true;
    /** 存在时该项使用批次共享的 cardCss。 */
    cardCssRef?: true;
    /** 存在时该项使用批次共享的 greetings。 */
    greetingsRef?: true;
    /** 旧宿主或单批内不同开场白列表时的兼容直出字段。 */
    greetings?: string[];
};
/** renderOutputTexts：同一会话一批气泡的展示结果；单项失败只携带该项错误。 */
export interface RenderedOutputBatch {
    items: Array<{
        ok: true;
        value: RenderedOutputBatchItem;
    } | {
        ok: false;
        error: string;
    }>;
    helperBase?: HelperSnapshotBase;
    helperScripts?: HelperScriptContext;
    helperWorldbooks?: HelperWorldbookContext;
    cardCss?: string;
    greetings?: string[];
}
/** previewPrompt 的完整提示词预览（仅预览通道，live 插不进会话日志中间）。 */
export interface PromptPreview {
    actualRequest: {
        text: string;
        truncated: boolean;
    } | null;
    /** 本会话自有步骤的宿主 usage 汇总（不含分支继承的父会话步骤）。 */
    cacheUsage: CacheUsageSummary;
    standing: string;
    turnContext: string;
    system: string;
    messages: ChatMessage[];
    logLines: string[];
    worldInfoBudget: WIEngineResult['budget'];
    assembleBudget: AssembledPrompt['stats'];
}
/** getContextUsage 的 token-meter 投影快照；宿主未挂投影时整体为 null。 */
export interface ContextUsage {
    surfaceTokens: number;
    pressureTokens: number | null;
    contextWindow: number | null;
    percent: number | null;
    systemTokens: number | null;
    toolsTokens: number | null;
    messageTokens: number | null;
}
/**
 * 历史里仍在模型可见面上的旧 tavern:turn 快照（token 为本地估算）。projected=true 表示本会话走
 * DeepSeek 预设投影，这些旧快照在发信前已被剔除，不占实际请求。
 */
export interface StaleTurnContextUsage {
    snapshots: number;
    tokens: number;
    projected: boolean;
}
/** 单条消息操作栏的聚合只读状态（开场白 swipe、同层分支兄弟导航与是否可续写）。 */
export interface FloorActionStateItem {
    greeting: GreetingFloorState;
    siblings: {
        swipe: (SiblingSwipe & {
            turn: number;
        }) | null;
    };
    canContinue: boolean;
    failedTurn?: {
        turn: number;
        endSeq: number;
    };
}
/** 方法名 → 裸业务结果类型。加/改 remote 方法时必须与 METHODS、service 实现、client 镜像同步。 */
export interface TavernMethodResults {
    listSessionImportWorkspaces: {
        items: Array<{
            id: string;
            title: string;
        }>;
    };
    exportSessionArchive: {
        archive: unknown;
    };
    importSessionArchive: {
        sessionId: string;
    };
    getPluginAbout: PluginAbout;
    checkPluginUpdate: PluginUpdate;
    abandonHelperMvu: {
        disabled: true;
        abandoned: number;
    };
    enableHelperMvu: {
        enabled: boolean;
        changed: boolean;
    };
    prepareHelperMvuJob: HelperMvuWork;
    commitHelperMvuJob: HelperMvuWork;
    getEditorDraft: {
        draft: {
            value: unknown;
            updatedAt: string;
        } | null;
    };
    saveEditorDraft: {
        saved: true;
    };
    deleteEditorDraft: {
        deleted: true;
    };
    listStories: {
        items: import('./state/story.js').StorySummary[];
    };
    listCharacters: {
        items: CharacterSummary[];
    };
    listArchivedCharacters: {
        items: ArchivedCharacterSummary[];
    };
    archiveCharacter: {
        archived: boolean;
    };
    restoreCharacter: {
        restored: boolean;
    };
    inspectCharacter: CharacterInspect;
    importCharacter: {
        cardId: string;
        name: string;
    };
    getCharacterDeletePlan: import('./node/state.js').CharacterDeletePlan;
    deleteCharacter: {
        deleted: boolean;
        salvagedLorebook: string | null;
        clearedBindingCount?: number;
    };
    getCharacterDetail: CharacterDetail;
    saveCharacter: {
        cardId: string;
        name: string;
        revision: string;
    };
    createCharacter: {
        cardId: string;
        name: string;
    };
    exportCharacter: {
        json: unknown;
        pngBase64: string;
        name: string;
    };
    getAvatar: {
        dataUrl: string | null;
    };
    listPresets: {
        items: PresetSummary[];
    };
    importPreset: {
        id: string;
        warnings: string[];
    };
    savePreset: {
        id: string;
        revision: string;
    };
    deletePreset: {
        deleted: boolean;
    };
    getPreset: {
        preset: PromptPreset;
        revision: string;
    };
    listLorebooks: {
        items: string[];
    };
    getLorebook: {
        json: unknown;
        revision: string;
    };
    importLorebook: {
        name: string;
        entryCount: number;
    };
    saveLorebook: {
        name: string;
        revision: string;
    };
    deleteLorebook: {
        deleted: boolean;
    };
    setLorebookCharacters: {
        updated: number;
        affectedCardIds: string[];
    };
    getCharacterLorebook: {
        name: string;
        json: unknown;
        entryCount: number;
        revision: string;
    };
    saveCharacterLorebook: {
        name: string;
        entryCount: number;
        revision: string;
    };
    deleteEmbeddedLorebook: {
        deleted: boolean;
    };
    getChatLorebook: {
        json: unknown;
        revision: string;
    };
    saveChatLorebook: {
        saved: boolean;
        revision: string;
    };
    getJournal: {
        text: string;
        revision: string;
    };
    saveJournal: {
        saved: boolean;
        revision: string;
    };
    listPersonas: {
        items: Array<Persona & {
            revision: string;
        }>;
    };
    savePersona: {
        id: string;
        revision: string;
        defaultWarning?: string;
    };
    deletePersona: {
        deleted: boolean;
    };
    listRegexRules: {
        rules: RegexRule[];
        revision: string;
    };
    saveRegexRules: {
        count: number;
        revision: string;
    };
    getSessionBinding: {
        binding: SessionBinding | null;
        userName: string;
        canSwipeGreeting: boolean;
        conversationStarted: boolean;
    };
    setSessionBinding: {
        saved: boolean;
    };
    clearSessionBinding: {
        cleared: boolean;
    };
    ensureGreeting: {
        created: boolean;
        conversationStarted: boolean;
    };
    getGreetingSwipe: GreetingFloorState;
    renderOutputText: RenderedOutput;
    renderOutputTexts: RenderedOutputBatch;
    getHelperEventState: {
        storyId: string;
        historyRevision: string;
        messages: {
            seq: number;
            message_id: number;
            role: 'user' | 'assistant';
        }[];
        writable: boolean;
        closedThrough: number;
    };
    getHelperSnapshot: HelperSnapshot;
    openHelperFrame: {
        token: string;
    };
    closeHelperFrame: void;
    getHelperScriptBundle: HelperScriptBundle;
    getCharacterHelperScripts: HelperScriptLibrary;
    editHelperMessages: HelperMessageEditResult;
    rebindHelperWorldbooks: HelperWorldbookContext;
    getHelperWorldbookContext: HelperWorldbookContext;
    helperWorldbookOperation: HelperWorldbookResult;
    getSessionHelperScripts: HelperScriptContext;
    commitSessionHelperScripts: HelperScriptView;
    getHelperScriptLibrary: HelperScriptAsset;
    saveHelperScriptLibrary: HelperScriptAsset;
    saveCharacterHelperScripts: HelperScriptLibrary;
    commitHelperVariables: HelperSnapshot;
    swipeGreeting: {
        childSessionId: string;
        index: number;
        title: string;
    };
    regenerate: ForkResult;
    recoverFailedTurn: ForkResult;
    rollbackToFloor: ForkResult;
    getFloorUserMessage: {
        turn: number;
        text: string;
    };
    editUserMessage: ForkResult;
    getFloorAssistantMessage: {
        turn: number;
        text: string;
    };
    editAssistantMessage: ForkResult;
    continueFloor: {
        continued: boolean;
    };
    getFloorSiblings: {
        swipe: (SiblingSwipe & {
            turn: number;
        }) | null;
    };
    getFloorActionStates: {
        items: FloorActionStateItem[];
    };
    impersonate: {
        text: string;
    };
    getMemories: {
        items: MemoryEntry[];
    };
    saveMemory: {
        id: string;
    };
    deleteMemory: {
        deleted: boolean;
    };
    compressMemories: {
        merged: number;
    };
    getStoryRecovery: {
        floors: string[];
    };
    resetStoryRecovery: {
        reset: string[];
    };
    getWorldDeltas: {
        items: WorldDelta[];
    };
    revokeWorldDelta: {
        revoked: boolean;
    };
    addWorldDelta: {
        id: string;
    };
    exportMergedLorebook: {
        json: unknown;
    };
    getTriggerLog: {
        log: {
            at: string;
            lines: string[];
        } | null;
    };
    previewPrompt: PromptPreview;
    getContextUsage: {
        usage: ContextUsage | null;
        staleTurnContext: StaleTurnContextUsage | null;
    };
    getDataInfo: {
        dataHome: string;
    };
    getSettings: {
        settings: TavernConfigRaw;
    };
    updateSettings: {
        settings: TavernConfigRaw;
    };
}
/** host 侧贡献：注册进 ctx.typert（gateway 以 strict codec 校验出入参）。 */
export declare const TYPERT_HOST: {
    package: string;
    face: "host";
    schemas: never[];
    invocations: {
        id: string;
        service: string;
        namespace: string;
        method: string;
        invocation: {
            kind: "direct";
        };
        parameters: {
            name: string;
            wire: string;
            source: "json";
            codec: {
                mode: "strict";
                typeSymbol: string;
                create: () => import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    workspaceId: import("zod/mini").ZodMiniString<string>;
                    archiveJson: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                    storyId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    mode: import("zod/mini").ZodMiniEnum<{
                        follow: "follow";
                        explicit: "explicit";
                    }>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniString<string>;
                    runtimeId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniString<string>;
                    runtimeId: import("zod/mini").ZodMiniString<string>;
                    jobId: import("zod/mini").ZodMiniString<string>;
                    token: import("zod/mini").ZodMiniString<string>;
                    data: import("zod/mini").ZodMiniUnknown;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    owner: import("zod/mini").ZodMiniString<string>;
                    key: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    value: import("zod/mini").ZodMiniUnknown;
                    owner: import("zod/mini").ZodMiniString<string>;
                    key: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    dataBase64: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    dataBase64: import("zod/mini").ZodMiniString<string>;
                    importWorldBook: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    discardStoryIds: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    force: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    name: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    description: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    personality: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    scenario: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    firstMes: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    alternateGreetings: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    mesExample: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    systemPrompt: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    postHistoryInstructions: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    creatorNotes: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    creator: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    characterVersion: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    tags: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    boundLorebookIds: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    customCss: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    depthPrompt: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniObject<{
                        prompt: import("zod/mini").ZodMiniString<string>;
                        depth: import("zod/mini").ZodMiniInt;
                        role: import("zod/mini").ZodMiniEnum<{
                            user: "user";
                            system: "system";
                            assistant: "assistant";
                        }>;
                    }, import("zod/v4/core").$strip>>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    json: import("zod/mini").ZodMiniUnknown;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    preset: import("zod/mini").ZodMiniUnknown;
                    id: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    json: import("zod/mini").ZodMiniUnknown;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    json: import("zod/mini").ZodMiniUnknown;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    cardIds: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    json: import("zod/mini").ZodMiniUnknown;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    json: import("zod/mini").ZodMiniUnknown;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    text: import("zod/mini").ZodMiniString<string>;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    persona: import("zod/mini").ZodMiniObject<{
                        id: import("zod/mini").ZodMiniString<string>;
                        name: import("zod/mini").ZodMiniString<string>;
                        description: import("zod/mini").ZodMiniString<string>;
                        avatar: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                        lorebookId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                    }, import("zod/v4/core").$strip>;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    rules: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniObject<{
                        id: import("zod/mini").ZodMiniString<string>;
                        name: import("zod/mini").ZodMiniString<string>;
                        find: import("zod/mini").ZodMiniString<string>;
                        replace: import("zod/mini").ZodMiniString<string>;
                        enabled: import("zod/mini").ZodMiniBoolean<boolean>;
                        scopes: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniEnum<{
                            input: "input";
                            output: "output";
                            prompt: "prompt";
                        }>>;
                        timing: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniEnum<{
                            assemble: "assemble";
                            send: "send";
                            render: "render";
                        }>>;
                        minDepth: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniNumber<number>>;
                        maxDepth: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniNumber<number>>;
                        substituteRegex: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniLiteral<0>, import("zod/mini").ZodMiniLiteral<1>, import("zod/mini").ZodMiniLiteral<2>]>;
                        source: import("zod/mini").ZodMiniEnum<{
                            user: "user";
                            card: "card";
                            preset: "preset";
                        }>;
                        roles: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniEnum<{
                            user: "user";
                            system: "system";
                            assistant: "assistant";
                        }>>>;
                        trimStrings: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                        trimStringsRegex: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    }, import("zod/v4/core").$strip>>;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    binding: import("zod/mini").ZodMiniObject<{
                        sessionId: import("zod/mini").ZodMiniString<string>;
                        cardId: import("zod/mini").ZodMiniString<string>;
                        cardName: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                        storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                        presetId: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                        personaId: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                        lorebookIds: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
                        characterLorebookId: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                        useEmbeddedLorebook: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                        characterLorebookIds: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                        worldInfo: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                            scanDepth: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            minActivations: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            maxScanDepth: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            contextPercent: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            tokenBudget: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            recursiveScan: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                            maxRecursionSteps: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            caseSensitive: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                            matchWholeWords: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                            includeNames: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                            overflowWarning: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                            characterStrategy: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniLiteral<0>, import("zod/mini").ZodMiniLiteral<1>, import("zod/mini").ZodMiniLiteral<2>]>>;
                            useGroupScoring: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                        }, import("zod/v4/core").$strip>>;
                        interactiveCards: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniBoolean<boolean>>;
                        helperMvu: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                        greetingIndex: import("zod/mini").ZodMiniInt;
                        authorNote: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                        injectJournal: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                        walLineage: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniObject<{
                            sessionId: import("zod/mini").ZodMiniString<string>;
                            throughTurn: import("zod/mini").ZodMiniInt;
                        }, import("zod/v4/core").$strip>>>;
                        createdAt: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    onlyIfBlank: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    text: import("zod/mini").ZodMiniString<string>;
                    messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    items: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniObject<{
                        text: import("zod/mini").ZodMiniString<string>;
                        messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    closedSeq: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    frameId: import("zod/mini").ZodMiniString<string>;
                    runtimeId: import("zod/mini").ZodMiniString<string>;
                    epoch: import("zod/mini").ZodMiniInt;
                    readOnly: import("zod/mini").ZodMiniBoolean<boolean>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    frameId: import("zod/mini").ZodMiniString<string>;
                    runtimeId: import("zod/mini").ZodMiniString<string>;
                    epoch: import("zod/mini").ZodMiniInt;
                    token: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    historyRevision: import("zod/mini").ZodMiniString<string>;
                    edits: import("zod/mini").ZodMiniUnknown;
                    before: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniUnknown>;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    bindingRevision: import("zod/mini").ZodMiniString<string>;
                    kind: import("zod/mini").ZodMiniEnum<{
                        chat: "chat";
                        character: "character";
                        global: "global";
                        "ensure-chat": "ensure-chat";
                        settings: "settings";
                    }>;
                    selection: import("zod/mini").ZodMiniUnknown;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    bindingRevision: import("zod/mini").ZodMiniString<string>;
                    name: import("zod/mini").ZodMiniString<string>;
                    operation: import("zod/mini").ZodMiniEnum<{
                        delete: "delete";
                        replace: "replace";
                        get: "get";
                        create: "create";
                        upsert: "upsert";
                    }>;
                    revision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    entries: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniUnknown>;
                    label: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniString<string>;
                    bindingRevision: import("zod/mini").ZodMiniString<string>;
                    type: import("zod/mini").ZodMiniEnum<{
                        preset: "preset";
                        character: "character";
                        global: "global";
                    }>;
                    revision: import("zod/mini").ZodMiniString<string>;
                    trees: import("zod/mini").ZodMiniUnknown;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    target: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"global">;
                    }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"preset">;
                        presetId: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"character">;
                        cardId: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>]>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    target: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"global">;
                    }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"preset">;
                        presetId: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"character">;
                        cardId: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>]>;
                    revision: import("zod/mini").ZodMiniString<string>;
                    trees: import("zod/mini").ZodMiniUnknown;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                    revision: import("zod/mini").ZodMiniString<string>;
                    trees: import("zod/mini").ZodMiniUnknown;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    historyRevision: import("zod/mini").ZodMiniString<string>;
                    changes: import("zod/mini").ZodMiniUnknown;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    index: import("zod/mini").ZodMiniInt;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    turn: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    turn: import("zod/mini").ZodMiniInt;
                    endSeq: import("zod/mini").ZodMiniInt;
                    action: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniLiteral<"retry">, import("zod/mini").ZodMiniLiteral<"discard">]>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    turn: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    text: import("zod/mini").ZodMiniString<string>;
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    text: import("zod/mini").ZodMiniString<string>;
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    turn: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageIds: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    hint: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    body: import("zod/mini").ZodMiniString<string>;
                    tags: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    keys: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniString<string>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniString<string>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    type: import("zod/mini").ZodMiniEnum<{
                        update: "update";
                        add: "add";
                        invalidate: "invalidate";
                    }>;
                    content: import("zod/mini").ZodMiniString<string>;
                    ref: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                    keys: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    order: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    patch: import("zod/mini").ZodMiniUnknown;
                }, import("zod/v4/core").$strip>;
            };
        }[];
        result: {
            mode: "strict";
            typeSymbol: string;
            create: () => import("zod/mini").ZodMiniUnknown | import("zod/mini").ZodMiniObject<{
                swipe: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniObject<{
                    turn: import("zod/mini").ZodMiniInt;
                    index: import("zod/mini").ZodMiniInt;
                    total: import("zod/mini").ZodMiniInt;
                    siblings: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
                }, import("zod/v4/core").$strip>>;
            }, import("zod/v4/core").$strip>;
        };
    }[];
    model: {
        services: {
            description: string;
            summary: string;
            tags: never[];
            jsDoc: string;
            key: string;
            exportName: string;
            members: {
                kind: "method";
                name: string;
                signature: string;
                summary: string;
                jsDoc: string;
            }[];
            types: never[];
        }[];
        events: never[];
        objects: never[];
    };
};
/** client 侧贡献：ctx.remote.$mount(TYPERT_REMOTE) 后以 ctx.remote.tavern.<method>(request) 调用。 */
export declare const TYPERT_REMOTE: {
    package: string;
    descriptors: {
        id: string;
        service: string;
        namespace: string;
        method: string;
        invocation: {
            kind: "direct";
        };
        parameters: {
            name: string;
            wire: string;
            source: "json";
            codec: {
                mode: "strict";
                typeSymbol: string;
                create: () => import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    workspaceId: import("zod/mini").ZodMiniString<string>;
                    archiveJson: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                    storyId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    mode: import("zod/mini").ZodMiniEnum<{
                        follow: "follow";
                        explicit: "explicit";
                    }>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniString<string>;
                    runtimeId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniString<string>;
                    runtimeId: import("zod/mini").ZodMiniString<string>;
                    jobId: import("zod/mini").ZodMiniString<string>;
                    token: import("zod/mini").ZodMiniString<string>;
                    data: import("zod/mini").ZodMiniUnknown;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    owner: import("zod/mini").ZodMiniString<string>;
                    key: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    value: import("zod/mini").ZodMiniUnknown;
                    owner: import("zod/mini").ZodMiniString<string>;
                    key: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    dataBase64: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    dataBase64: import("zod/mini").ZodMiniString<string>;
                    importWorldBook: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    discardStoryIds: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    force: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    name: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    description: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    personality: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    scenario: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    firstMes: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    alternateGreetings: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    mesExample: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    systemPrompt: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    postHistoryInstructions: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    creatorNotes: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    creator: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    characterVersion: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    tags: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    boundLorebookIds: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    customCss: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    depthPrompt: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniObject<{
                        prompt: import("zod/mini").ZodMiniString<string>;
                        depth: import("zod/mini").ZodMiniInt;
                        role: import("zod/mini").ZodMiniEnum<{
                            user: "user";
                            system: "system";
                            assistant: "assistant";
                        }>;
                    }, import("zod/v4/core").$strip>>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    json: import("zod/mini").ZodMiniUnknown;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    preset: import("zod/mini").ZodMiniUnknown;
                    id: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    json: import("zod/mini").ZodMiniUnknown;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    json: import("zod/mini").ZodMiniUnknown;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    name: import("zod/mini").ZodMiniString<string>;
                    cardIds: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    json: import("zod/mini").ZodMiniUnknown;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    json: import("zod/mini").ZodMiniUnknown;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    text: import("zod/mini").ZodMiniString<string>;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    persona: import("zod/mini").ZodMiniObject<{
                        id: import("zod/mini").ZodMiniString<string>;
                        name: import("zod/mini").ZodMiniString<string>;
                        description: import("zod/mini").ZodMiniString<string>;
                        avatar: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                        lorebookId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                    }, import("zod/v4/core").$strip>;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    rules: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniObject<{
                        id: import("zod/mini").ZodMiniString<string>;
                        name: import("zod/mini").ZodMiniString<string>;
                        find: import("zod/mini").ZodMiniString<string>;
                        replace: import("zod/mini").ZodMiniString<string>;
                        enabled: import("zod/mini").ZodMiniBoolean<boolean>;
                        scopes: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniEnum<{
                            input: "input";
                            output: "output";
                            prompt: "prompt";
                        }>>;
                        timing: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniEnum<{
                            assemble: "assemble";
                            send: "send";
                            render: "render";
                        }>>;
                        minDepth: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniNumber<number>>;
                        maxDepth: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniNumber<number>>;
                        substituteRegex: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniLiteral<0>, import("zod/mini").ZodMiniLiteral<1>, import("zod/mini").ZodMiniLiteral<2>]>;
                        source: import("zod/mini").ZodMiniEnum<{
                            user: "user";
                            card: "card";
                            preset: "preset";
                        }>;
                        roles: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniEnum<{
                            user: "user";
                            system: "system";
                            assistant: "assistant";
                        }>>>;
                        trimStrings: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                        trimStringsRegex: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    }, import("zod/v4/core").$strip>>;
                    expectedRevision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    binding: import("zod/mini").ZodMiniObject<{
                        sessionId: import("zod/mini").ZodMiniString<string>;
                        cardId: import("zod/mini").ZodMiniString<string>;
                        cardName: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                        storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                        presetId: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                        personaId: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                        lorebookIds: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
                        characterLorebookId: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>;
                        useEmbeddedLorebook: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                        characterLorebookIds: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                        worldInfo: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                            scanDepth: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            minActivations: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            maxScanDepth: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            contextPercent: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            tokenBudget: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            recursiveScan: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                            maxRecursionSteps: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                            caseSensitive: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                            matchWholeWords: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                            includeNames: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                            overflowWarning: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                            characterStrategy: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniLiteral<0>, import("zod/mini").ZodMiniLiteral<1>, import("zod/mini").ZodMiniLiteral<2>]>>;
                            useGroupScoring: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                        }, import("zod/v4/core").$strip>>;
                        interactiveCards: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniBoolean<boolean>>;
                        helperMvu: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                        greetingIndex: import("zod/mini").ZodMiniInt;
                        authorNote: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                        injectJournal: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                        walLineage: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniObject<{
                            sessionId: import("zod/mini").ZodMiniString<string>;
                            throughTurn: import("zod/mini").ZodMiniInt;
                        }, import("zod/v4/core").$strip>>>;
                        createdAt: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    onlyIfBlank: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniBoolean<boolean>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    text: import("zod/mini").ZodMiniString<string>;
                    messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    items: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniObject<{
                        text: import("zod/mini").ZodMiniString<string>;
                        messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    closedSeq: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    frameId: import("zod/mini").ZodMiniString<string>;
                    runtimeId: import("zod/mini").ZodMiniString<string>;
                    epoch: import("zod/mini").ZodMiniInt;
                    readOnly: import("zod/mini").ZodMiniBoolean<boolean>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    frameId: import("zod/mini").ZodMiniString<string>;
                    runtimeId: import("zod/mini").ZodMiniString<string>;
                    epoch: import("zod/mini").ZodMiniInt;
                    token: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    historyRevision: import("zod/mini").ZodMiniString<string>;
                    edits: import("zod/mini").ZodMiniUnknown;
                    before: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniUnknown>;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    bindingRevision: import("zod/mini").ZodMiniString<string>;
                    kind: import("zod/mini").ZodMiniEnum<{
                        chat: "chat";
                        character: "character";
                        global: "global";
                        "ensure-chat": "ensure-chat";
                        settings: "settings";
                    }>;
                    selection: import("zod/mini").ZodMiniUnknown;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    bindingRevision: import("zod/mini").ZodMiniString<string>;
                    name: import("zod/mini").ZodMiniString<string>;
                    operation: import("zod/mini").ZodMiniEnum<{
                        delete: "delete";
                        replace: "replace";
                        get: "get";
                        create: "create";
                        upsert: "upsert";
                    }>;
                    revision: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    entries: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniUnknown>;
                    label: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniString<string>;
                    bindingRevision: import("zod/mini").ZodMiniString<string>;
                    type: import("zod/mini").ZodMiniEnum<{
                        preset: "preset";
                        character: "character";
                        global: "global";
                    }>;
                    revision: import("zod/mini").ZodMiniString<string>;
                    trees: import("zod/mini").ZodMiniUnknown;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    target: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"global">;
                    }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"preset">;
                        presetId: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"character">;
                        cardId: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>]>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    target: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"global">;
                    }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"preset">;
                        presetId: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>, import("zod/mini").ZodMiniObject<{
                        type: import("zod/mini").ZodMiniLiteral<"character">;
                        cardId: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>]>;
                    revision: import("zod/mini").ZodMiniString<string>;
                    trees: import("zod/mini").ZodMiniUnknown;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                    revision: import("zod/mini").ZodMiniString<string>;
                    trees: import("zod/mini").ZodMiniUnknown;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniInt;
                    storyId: import("zod/mini").ZodMiniString<string>;
                    historyRevision: import("zod/mini").ZodMiniString<string>;
                    changes: import("zod/mini").ZodMiniUnknown;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    index: import("zod/mini").ZodMiniInt;
                    frameLease: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniObject<{
                        frameId: import("zod/mini").ZodMiniString<string>;
                        runtimeId: import("zod/mini").ZodMiniString<string>;
                        epoch: import("zod/mini").ZodMiniInt;
                        token: import("zod/mini").ZodMiniString<string>;
                    }, import("zod/v4/core").$strip>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    turn: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    turn: import("zod/mini").ZodMiniInt;
                    endSeq: import("zod/mini").ZodMiniInt;
                    action: import("zod/mini").ZodMiniUnion<readonly [import("zod/mini").ZodMiniLiteral<"retry">, import("zod/mini").ZodMiniLiteral<"discard">]>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    turn: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    text: import("zod/mini").ZodMiniString<string>;
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    text: import("zod/mini").ZodMiniString<string>;
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniString<string>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    turn: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniInt>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    messageIds: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    hint: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    body: import("zod/mini").ZodMiniString<string>;
                    tags: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    keys: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniString<string>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    id: import("zod/mini").ZodMiniString<string>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    type: import("zod/mini").ZodMiniEnum<{
                        update: "update";
                        add: "add";
                        invalidate: "invalidate";
                    }>;
                    content: import("zod/mini").ZodMiniString<string>;
                    ref: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniString<string>>>;
                    keys: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>>;
                    order: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniNumber<number>>;
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    storyId: import("zod/mini").ZodMiniOptional<import("zod/mini").ZodMiniString<string>>;
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    sessionId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    cardId: import("zod/mini").ZodMiniString<string>;
                }, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{}, import("zod/v4/core").$strip> | import("zod/mini").ZodMiniObject<{
                    patch: import("zod/mini").ZodMiniUnknown;
                }, import("zod/v4/core").$strip>;
            };
        }[];
        result: {
            mode: "strict";
            typeSymbol: string;
            create: () => import("zod/mini").ZodMiniUnknown | import("zod/mini").ZodMiniObject<{
                swipe: import("zod/mini").ZodMiniNullable<import("zod/mini").ZodMiniObject<{
                    turn: import("zod/mini").ZodMiniInt;
                    index: import("zod/mini").ZodMiniInt;
                    total: import("zod/mini").ZodMiniInt;
                    siblings: import("zod/mini").ZodMiniArray<import("zod/mini").ZodMiniString<string>>;
                }, import("zod/v4/core").$strip>>;
            }, import("zod/v4/core").$strip>;
        };
    }[];
};
