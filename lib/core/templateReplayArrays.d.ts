/** 重放数组的严格前缀索引：按调用方提供的 JSON 指纹复用只增历史，不改动入参或跨键共享可变状态。 */
export interface TemplateReplayArrayPrefixMatch {
    index: number;
    length: number;
    suffix: unknown[];
}
export declare class TemplateReplayArrayPrefixes {
    private readonly prefixes;
    private readonly frozenFingerprints;
    private readonly fingerprint;
    /** 指纹必须反映实际 JSON 字节，包括对象键顺序；只对已确认深度冻结的入参缓存指纹。 */
    constructor(fingerprint: (value: unknown) => string);
    private elementFingerprint;
    /** 检查点已包含旧入参，后续日志重新建立仅覆盖尾部的共享索引。 */
    clear(): void;
    has(key: string): boolean;
    /** 首次登记时的前缀基线长度；未登记时返回 Infinity。 */
    baseLength(key: string): number;
    remember(key: string, index: number, values: readonly unknown[], frozenSource?: readonly unknown[]): void;
    match(key: string, values: readonly unknown[]): TemplateReplayArrayPrefixMatch | undefined;
}
