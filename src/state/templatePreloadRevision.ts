/** 预加载资产的稳定指纹。新模板和重放校验共用同一算法，计算指纹不依赖存档解析器。 */
import { createHash } from 'node:crypto'
import type { TemplateContext } from '../core/template.js'
import { templatePreloadAssets } from '../core/templateContinuation.js'

const canonicalCache = new WeakMap<object, unknown>()

function canonicalValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  const frozen = Object.isFrozen(value)
  if (frozen) {
    const cached = canonicalCache.get(value)
    if (cached !== undefined) return cached
  }
  const result = Array.isArray(value)
    ? value.map(canonicalValue)
    : Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalValue((value as Record<string, unknown>)[key])]))
  if (frozen) canonicalCache.set(value, result)
  return result
}

export function templatePreloadRevision(context: TemplateContext): string {
  return createHash('sha256').update(JSON.stringify(canonicalValue(templatePreloadAssets(context)))).digest('hex')
}
