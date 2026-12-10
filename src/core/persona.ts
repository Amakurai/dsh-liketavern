/**
 * 人设解析：会话绑定未指定时，用默认页或「库里只剩一条」接上，避免 {{user}} 落成 User。
 * Persona 数据形状也归这里（纯数据，core 层）；存储在 node/state，remote 契约引用本文件。
 */

/** 无人设时 {{user}} 的展示名（对齐 SillyTavern 缺省 User）。 */
export const DEFAULT_USER_NAME = 'User'

/** 人设（personas/<id>.json）的纯数据形状。 */
export interface Persona {
  id: string
  name: string
  description: string
  /** 头像文件名（personas/<id>.png），无则 null。 */
  avatar: string | null
  /** 挂接的世界书库文件名；空/缺省 = 无人设书。 */
  lorebookId?: string | null
}

/** 人设存储边界：合法 JSON 也要验证字段，避免坏资产进入列表、默认人设解析与提示词。 */
export function parsePersona(value: unknown): Persona {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('人设必须是对象')
  }
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== 'string' || raw.id.length === 0) throw new Error('人设 id 必须是非空字符串')
  if (!raw.id.trim()) throw new Error('人设 id 不能为空白')
  if (typeof raw.name !== 'string') throw new Error('人设 name 必须是字符串')
  if (typeof raw.description !== 'string') throw new Error('人设 description 必须是字符串')
  if (raw.avatar !== null && typeof raw.avatar !== 'string') throw new Error('人设 avatar 必须是字符串或 null')
  if (raw.lorebookId !== undefined && raw.lorebookId !== null && typeof raw.lorebookId !== 'string') {
    throw new Error('人设 lorebookId 必须是字符串、null 或省略')
  }
  const { sourceId: _sourceId, ...persona } = raw
  return persona as unknown as Persona
}

/**
 * 绑定指定 > 默认页 > 库里只剩一条。
 * 绑定为空且库里有多条、默认也未选时返回 null（调用方回退展示名 User）。
 */
export function pickPersona<T>(bound: T | null, fallback: T | null, all: T[]): T | null {
  if (bound) return bound
  if (fallback) return fallback
  return all.length === 1 ? all[0]! : null
}
