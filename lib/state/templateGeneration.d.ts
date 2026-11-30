/** 模板生成恢复描述：有界 JSON 校验与紧凑冻结计划；重放文本只能交给隔离器，不当作宿主代码。 */
import { z } from 'zod';
import type { TemplateContext } from '../core/template.js';
import { type TemplateReplay } from '../core/templateReplay.js';
declare const generation: z.ZodDiscriminatedUnion<[z.ZodObject<{
    version: z.ZodLiteral<1>;
    sessionId: z.ZodString;
    cardId: z.ZodString;
    storyId: z.ZodString;
    turn: z.ZodNumber;
    floor: z.ZodString;
    status: z.ZodLiteral<"prepared">;
    replay: z.ZodType<TemplateReplay, unknown, z.core.$ZodTypeInternals<TemplateReplay, unknown>>;
    plan: z.ZodObject<{
        standingKey: z.ZodString;
        standing: z.ZodString;
        turnContext: z.ZodString;
        messages: z.ZodArray<z.ZodObject<{
            role: z.ZodEnum<{
                user: "user";
                system: "system";
                assistant: "assistant";
            }>;
            content: z.ZodString;
            name: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>>;
        history: z.ZodArray<z.ZodObject<{
            role: z.ZodEnum<{
                user: "user";
                system: "system";
                assistant: "assistant";
            }>;
            content: z.ZodString;
            name: z.ZodOptional<z.ZodString>;
        }, z.core.$strict>>;
        logLines: z.ZodArray<z.ZodString>;
        layout: z.ZodOptional<z.ZodType<import("../core/promptLayout.js").PromptLayout, unknown, z.core.$ZodTypeInternals<import("../core/promptLayout.js").PromptLayout, unknown>>>;
        cacheFirstLayout: z.ZodOptional<z.ZodBoolean>;
        requestCleanup: z.ZodOptional<z.ZodObject<{
            hideHarnessIdentity: z.ZodBoolean;
            dropWorkspaceInstructions: z.ZodBoolean;
            greetingHtmlMode: z.ZodOptional<z.ZodEnum<{
                off: "off";
                "strip-code": "strip-code";
                "plain-text": "plain-text";
            }>>;
        }, z.core.$strict>>;
        userName: z.ZodString;
        personaDescription: z.ZodString;
        personaLorebookId: z.ZodNullable<z.ZodString>;
        wiBudget: z.ZodObject<{
            limit: z.ZodNumber;
            used: z.ZodNumber;
            overflowed: z.ZodBoolean;
        }, z.core.$strict>;
        sampling: z.ZodObject<{
            temperature: z.ZodNumber;
            topP: z.ZodNumber;
            maxTokens: z.ZodNullable<z.ZodNumber>;
            stop: z.ZodArray<z.ZodString>;
            presencePenalty: z.ZodNumber;
            frequencyPenalty: z.ZodNumber;
            thinking: z.ZodEnum<{
                disabled: "disabled";
                enabled: "enabled";
                low: "low";
                high: "high";
                max: "max";
            }>;
        }, z.core.$strict>;
        assembleLog: z.ZodArray<z.ZodObject<{
            kind: z.ZodEnum<{
                trim: "trim";
                "unknown-marker": "unknown-marker";
                "unknown-macro": "unknown-macro";
                "dropped-marker-content": "dropped-marker-content";
                "dropped-script": "dropped-script";
                "auto-marker": "auto-marker";
                "regex-error": "regex-error";
                "template-placement": "template-placement";
                "live-compatibility": "live-compatibility";
            }>;
            detail: z.ZodString;
        }, z.core.$strict>>;
        stats: z.ZodObject<{
            tokensBefore: z.ZodNumber;
            tokensAfter: z.ZodNumber;
            trimmedSections: z.ZodArray<z.ZodString>;
        }, z.core.$strict>;
    }, z.core.$strict>;
    regexRules: z.ZodOptional<z.ZodArray<z.ZodObject<{
        source: z.ZodString;
        flags: z.ZodString;
        replacement: z.ZodString;
        options: z.ZodRecord<z.ZodString, z.ZodUnion<readonly [z.ZodString, z.ZodNumber, z.ZodBoolean, z.ZodNull]>>;
    }, z.core.$strict>>>;
    hasMessageRegex: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>, z.ZodObject<{
    version: z.ZodLiteral<1>;
    sessionId: z.ZodString;
    cardId: z.ZodString;
    storyId: z.ZodString;
    turn: z.ZodNumber;
    floor: z.ZodString;
    status: z.ZodLiteral<"completed">;
}, z.core.$strict>, z.ZodObject<{
    version: z.ZodLiteral<1>;
    sessionId: z.ZodString;
    cardId: z.ZodString;
    storyId: z.ZodString;
    turn: z.ZodNumber;
    floor: z.ZodString;
    status: z.ZodLiteral<"terminated">;
}, z.core.$strict>], "status">;
export type TemplateGeneration = z.infer<typeof generation>;
export type PreparedTemplateGeneration = Extract<TemplateGeneration, {
    status: 'prepared';
}>;
/** 大型状态里 prepared 记录在根中的形状：只留归属与正文摘要，冻结计划与重放另存。 */
declare const detached: z.ZodObject<{
    version: z.ZodLiteral<1>;
    sessionId: z.ZodString;
    cardId: z.ZodString;
    storyId: z.ZodString;
    turn: z.ZodNumber;
    floor: z.ZodString;
    status: z.ZodLiteral<"prepared">;
    payload: z.ZodObject<{
        hash: z.ZodString;
        bytes: z.ZodNumber;
    }, z.core.$strict>;
}, z.core.$strict>;
export type DetachedTemplateGeneration = z.infer<typeof detached>;
export declare function parseTemplateReplay(value: unknown): TemplateReplay;
export declare function parseTemplateGeneration(value: unknown): TemplateGeneration;
export declare function isDetachedTemplateGeneration(value: unknown): boolean;
export declare function parseDetachedTemplateGeneration(value: unknown): DetachedTemplateGeneration;
/** 拆出每轮整体替换的正文；归属字段留在根里，随楼层日志提交与回滚。 */
export declare function detachTemplateGeneration(value: PreparedTemplateGeneration): {
    identity: Omit<DetachedTemplateGeneration, 'payload'>;
    body: Record<string, unknown>;
};
/** 正文来自单独的文件：归属以根为准，合并后按完整 prepared 记录重新校验。 */
export declare function attachTemplateGeneration(value: DetachedTemplateGeneration, body: unknown): PreparedTemplateGeneration;
/** 收口保留少量归属回执，删除大段闭包重放数据；中途重启也能幂等完成楼层提交。 */
export declare function closeTemplateGeneration(value: TemplateGeneration, status: 'completed' | 'terminated'): TemplateGeneration;
/** 最终回复选择标记与初始资产分别存一次；重建给隔离器的冻结上下文。 */
export declare function templateGenerationContext(value: PreparedTemplateGeneration): TemplateContext;
export {};
