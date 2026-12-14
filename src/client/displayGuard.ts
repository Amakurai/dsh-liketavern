/** 只拦截展示净化超限。调用方显示本地化错误，不能把尚未清理的原文当作回退结果。 */
import { DisplayMetaLimitError } from '../core/displaySanitize.js'

/** 跨 worker 和 remote 后只保留错误消息，业务错误须精确命中，不能吞掉普通连接失败。 */
export function isDisplayMetaLimitMessage(message: string): boolean {
  return message === DisplayMetaLimitError.detail
}

export function guardDisplay<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch (error) {
    if (error instanceof DisplayMetaLimitError) return undefined
    throw error
  }
}
