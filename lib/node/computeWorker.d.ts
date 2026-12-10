import { applyRegexRules } from '../core/regex.js';
import type { assemblePrompt } from '../core/assemble.js';
import type { evaluateWorldInfo } from '../core/worldbook.js';
import type { MacroContext } from '../core/types.js';
import type { TemplateContext, TemplateScopes, TemplateRegexDescriptor } from '../core/template.js';
import type { TemplateReplay } from '../core/templateReplay.js';
import type { TemplateMessageVariables } from '../core/templateMessageVariables.js';
import type { TemplateDisplayBodySlice, TemplateDisplayPart } from '../core/templateDisplay.js';
import type { presentTemplateDisplayResult } from './templateDisplay.js';
import type { TemplateContinuation } from '../core/templateContinuation.js';
type SerializableMacros = Omit<MacroContext, 'random' | 'onUnknown'>;
type AssembleTemplatesWire = Omit<TemplateContext, 'entries' | 'presets' | 'history'> & {
    cardDataOmitted?: true;
    entries?: TemplateContext['entries'];
    presets?: TemplateContext['presets'];
    history?: TemplateContext['history'];
};
type AssembleWiEvaluationWire = Omit<ComputeJobs['wi']['input'], 'messages'> & {
    messages?: ComputeJobs['wi']['input']['messages'];
};
export interface ComputeJobs {
    assemble: {
        input: Omit<Parameters<typeof assemblePrompt>[0], 'estimateTokens' | 'macroCtx' | 'renderTemplate' | 'transformPrompt'> & {
            macroCtx: SerializableMacros;
            seed: number;
            templates?: AssembleTemplatesWire;
            templateContinuation?: TemplateContinuation;
            wiEvaluation?: AssembleWiEvaluationWire;
        };
        output: ReturnType<typeof assemblePrompt> & {
            templateVariables?: TemplateScopes;
            templateMessageVariables?: TemplateMessageVariables;
            templateRegexRules?: TemplateRegexDescriptor[];
            templateHasMessageRegex?: boolean;
            templateReplay?: TemplateReplay;
            templateContinuation?: TemplateContinuation;
            evaluatedWi?: ReturnType<typeof evaluateWorldInfo>;
            deltaDropped?: number;
        };
    };
    wi: {
        input: Omit<Parameters<typeof evaluateWorldInfo>[0], 'estimateTokens' | 'random'> & {
            seed: number;
            templates?: TemplateContext;
        };
        output: ReturnType<typeof evaluateWorldInfo>;
    };
    render: {
        input: {
            text: string;
            rules: Parameters<typeof applyRegexRules>[1];
            macroCtx: SerializableMacros;
            depth?: number;
        };
        output: ReturnType<typeof applyRegexRules>;
    };
    template: {
        input: {
            texts: string[];
            context: TemplateContext;
            decorateOutput?: boolean;
            preserveCustomTags?: boolean;
            replay?: TemplateReplay;
            templateContinuation?: TemplateContinuation;
        };
        output: {
            texts: string[];
            parts: TemplateDisplayPart[][];
            bodySlices?: Array<TemplateDisplayBodySlice | undefined>;
            variables: TemplateScopes;
            messageVariables: TemplateMessageVariables;
            templateContinuation?: TemplateContinuation;
        };
    };
    display: {
        input: {
            parts: TemplateDisplayPart[];
            rules: Parameters<typeof applyRegexRules>[1];
            macroCtx: SerializableMacros;
            depth?: number;
            appendMvuPlaceholder?: boolean;
        };
        output: ReturnType<typeof presentTemplateDisplayResult>;
    };
    renderBatch: {
        input: {
            rules: Parameters<typeof applyRegexRules>[1];
            macroCtx: SerializableMacros;
            items: Array<{
                kind: 'render';
                text: string;
                depth?: number;
            } | {
                kind: 'display';
                parts: TemplateDisplayPart[];
                depth?: number;
                appendMvuPlaceholder?: boolean;
            }>;
        };
        output: Array<{
            ok: true;
            kind: 'render';
            value: ReturnType<typeof applyRegexRules>;
        } | {
            ok: true;
            kind: 'display';
            value: ReturnType<typeof presentTemplateDisplayResult>;
        } | {
            ok: false;
            error: string;
        }>;
    };
}
export {};
