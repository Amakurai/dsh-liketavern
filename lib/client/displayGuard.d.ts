/** 跨 worker 和 remote 后只保留错误消息，业务错误须精确命中，不能吞掉普通连接失败。 */
export declare function isDisplayMetaLimitMessage(message: string): boolean;
export declare function guardDisplay<T>(read: () => T): T | undefined;
