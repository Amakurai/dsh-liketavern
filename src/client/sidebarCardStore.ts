/**
 * 开场白互动卡面与 DSH 原生右侧边栏之间的单活宿主协调存储。
 *
 * 同一条开场白卡面在任意时刻只允许存在一个活跃 iframe（要么在对话流内，要么在右侧边栏），
 * 避免脚本双重执行、`openHelperFrame` 租约争抢或变量重复提交。
 * - `cardsBySession` 缓存当前会话已就绪的开场白卡面描述符（随气泡挂载/刷新同步）；
 * - `hostedBySession` 记录当前已移交到右侧边栏呈现的消息身份；
 * - 无右侧边栏服务的旧宿主下 `hasRightSidebar` 恒为 false，所有打开请求回退为对话内展开。
 */
import { useSyncExternalStore } from 'react'
import type { RenderedOutput } from '../remote.js'
import type { HelperFrameLease } from '../core/helperFrame.js'
import type { HelperMessageEditResult } from '../core/helperChatEdits.js'
import type { HelperDisplayLease, HelperDisplayRequest } from './helperDisplay.js'
import type { SidebarRightLike, TavernRemote } from './types.js'

export const TAVERN_SIDEBAR_TAB_ID = 'dsh-liketavern:card-viewer'
export const TAVERN_SIDEBAR_TAB_KIND = 'tavern-card'

export interface SidebarCardDescriptor {
  sessionId: string
  messageId?: number
  /** 来源区分：'bubble' 表示对话流中活跃挂载的气泡注册；'sidebar' 表示侧边栏自恢复写入，仅同步标题不替代气泡驱动。 */
  source?: 'bubble' | 'sidebar'
  cardId: string
  name: string
  rawText: string
  value: RenderedOutput
  interactiveCards?: boolean | null
  remote: TavernRemote
  onSwipe?: (index: number, frameLease?: HelperFrameLease) => Promise<void>
  onMessageBranch?: (branch: NonNullable<HelperMessageEditResult['branch']>) => Promise<void>
  /** 将侧边栏活跃 iframe 的显示刷新守卫并入气泡侧 `displayGuards`，保证 `refreshDisplay()` 事务一致。 */
  registerDisplayGuard?: (guard: (request: HelperDisplayRequest) => Promise<HelperDisplayLease>) => () => void
  /** 从侧边栏点击「移回对话内」时通知对话气泡展开内联卡面（侧边栏模式下也会立刻展开）。 */
  onReturnInline?: () => void
}

type HostedKey = number | 'greeting'

let controller: SidebarRightLike | null = null
const cardsBySession = new Map<string, SidebarCardDescriptor>()
const hostedBySession = new Map<string, HostedKey>()
const pendingSidebarOpens = new Map<string, number>()
const PENDING_SIDEBAR_OPEN_TTL_MS = 15_000
const PENDING_SIDEBAR_OPEN_MAX = 32
const listeners = new Set<() => void>()

function emit(): void {
  for (const fn of [...listeners]) fn()
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function keyOf(messageId?: number): HostedKey {
  return messageId !== undefined ? messageId : 'greeting'
}

/** 由 `installTavernSidebarCard` 在宿主右侧边栏就绪/卸载时绑定控制器。 */
export function setSidebarRightController(next: SidebarRightLike | null): void {
  if (next === controller) return
  controller = next
  if (!next) hostedBySession.clear()
  emit()
}

export function getHasRightSidebar(): boolean {
  return controller !== null
}

export function useHasRightSidebar(): boolean {
  return useSyncExternalStore(subscribe, getHasRightSidebar, getHasRightSidebar)
}

/** 气泡渲染出互动开场白后同步最新描述符，供侧边栏标签直接接管渲染；若宿主已恢复该会话标签，自动标为侧边栏托管。 */
export function registerSessionGreetingCard(sessionId: string, descriptor: SidebarCardDescriptor): void {
  const prev = cardsBySession.get(sessionId)
  cardsBySession.set(sessionId, descriptor)
  // 页面刷新后 DSH 可能已先恢复持久化的右侧边栏标签页；检测到对应标签时同步接管单活状态。
  if (controller?.tabsIn && !hostedBySession.has(sessionId)) {
    try {
      const open = controller.tabsIn(sessionId).some((tab) => tab.kind === TAVERN_SIDEBAR_TAB_KIND)
      if (open) hostedBySession.set(sessionId, keyOf(descriptor.messageId))
    } catch {
      // 只读探测失败不阻断正常内联显示。
    }
  }
  if (
    prev?.value !== descriptor.value
    || prev?.name !== descriptor.name
    || prev?.messageId !== descriptor.messageId
    || prev?.source !== descriptor.source
    || prev?.rawText !== descriptor.rawText
    || prev?.cardId !== descriptor.cardId
    || prev?.interactiveCards !== descriptor.interactiveCards
  ) {
    emit()
  }
}

/** 气泡卸载时只注销自己登记的描述符，不误伤新挂载气泡或侧边栏自恢复标题。 */
export function unregisterSessionGreetingCard(sessionId: string, messageId?: number): void {
  const prev = cardsBySession.get(sessionId)
  if (!prev || prev.source === 'sidebar') return
  if (messageId !== undefined && prev.messageId !== messageId) return
  cardsBySession.delete(sessionId)
  emit()
}

export function getSessionGreetingCard(sessionId: string): SidebarCardDescriptor | undefined {
  return cardsBySession.get(sessionId)
}

export function useSessionGreetingCard(sessionId: string): SidebarCardDescriptor | undefined {
  return useSyncExternalStore(
    subscribe,
    () => cardsBySession.get(sessionId),
    () => cardsBySession.get(sessionId),
  )
}

export function isCardHostedInSidebar(sessionId: string, messageId?: number): boolean {
  const hosted = hostedBySession.get(sessionId)
  if (hosted === undefined) return false
  return messageId === undefined ? true : hosted === messageId || hosted === 'greeting'
}

export function useIsCardHostedInSidebar(sessionId: string, messageId?: number): boolean {
  return useSyncExternalStore(
    subscribe,
    () => isCardHostedInSidebar(sessionId, messageId),
    () => isCardHostedInSidebar(sessionId, messageId),
  )
}

/** 侧边栏标签体挂载时通知单活存储（覆盖刷新恢复后先挂载标签体、后挂载气泡的顺序）。 */
export function markSidebarCardOpened(sessionId: string, messageId?: number): void {
  const target = keyOf(messageId ?? cardsBySession.get(sessionId)?.messageId)
  if (hostedBySession.get(sessionId) === target) return
  hostedBySession.set(sessionId, target)
  emit()
}

/** 侧边栏标签被宿主关闭（×、快捷键、菜单等）时解除单活接管。 */
export function markSidebarCardClosed(sessionId: string): void {
  if (!hostedBySession.delete(sessionId)) return
  emit()
}

/** 在 DSH 原生右侧边栏打开或聚焦当前会话的开场白卡面；不可用或失败时返回 false，由调用方回退内联展开。 */
export function openGreetingInSidebar(sessionId: string, messageId?: number): boolean {
  if (!controller) return false
  const prev = hostedBySession.get(sessionId)
  hostedBySession.set(sessionId, keyOf(messageId))
  emit()
  try {
    if (typeof controller.openTabIn === 'function') {
      controller.openTabIn(sessionId, TAVERN_SIDEBAR_TAB_KIND)
    } else if (typeof controller.openTab === 'function') {
      controller.openTab(TAVERN_SIDEBAR_TAB_KIND)
    } else {
      throw new Error('sidebarRight controller does not expose openTab')
    }
    return true
  } catch {
    if (prev === undefined) hostedBySession.delete(sessionId)
    else hostedBySession.set(sessionId, prev)
    emit()
    return false
  }
}

/** 关闭指定会话的右侧边栏开场白标签并解除单活托管；可选触发移回对话内回调。 */
export function closeGreetingInSidebar(sessionId: string, returnInline = false): void {
  const card = cardsBySession.get(sessionId)
  if (returnInline) card?.onReturnInline?.()
  const hadHosted = hostedBySession.delete(sessionId)
  if (controller) {
    try {
      const tabs = controller.tabsIn?.(sessionId) ?? []
      for (const tab of tabs) {
        if (tab.kind !== TAVERN_SIDEBAR_TAB_KIND) continue
        if (typeof controller.closeIn === 'function') controller.closeIn(sessionId, tab.id)
        else controller.close?.(tab.id)
      }
    } catch {
      // 宿主已关闭或未挂载该会话时忽略。
    }
  }
  if (hadHosted) emit()
}

/** 从侧边栏内或侧边栏托管期间切换开场白时，登记新子会话自动接续打开右侧边栏（15 秒一次性有效）。 */
export function markPendingSidebarOpen(sessionId: string): void {
  const now = Date.now()
  for (const [id, expiresAt] of pendingSidebarOpens) {
    if (expiresAt <= now) pendingSidebarOpens.delete(id)
  }
  pendingSidebarOpens.delete(sessionId)
  pendingSidebarOpens.set(sessionId, now + PENDING_SIDEBAR_OPEN_TTL_MS)
  while (pendingSidebarOpens.size > PENDING_SIDEBAR_OPEN_MAX) {
    const oldest = pendingSidebarOpens.keys().next().value
    if (oldest === undefined) break
    pendingSidebarOpens.delete(oldest)
  }
}

/** 新子会话的互动开场白就绪后消费一次性接续标记；纯文本开场白不消费也不会空开侧边栏。 */
export function consumePendingSidebarOpen(sessionId: string): boolean {
  const expiresAt = pendingSidebarOpens.get(sessionId)
  if (expiresAt === undefined) return false
  pendingSidebarOpens.delete(sessionId)
  return expiresAt > Date.now()
}

/** 仅测试隔离重置模块级状态，避免跨用例泄漏。 */
export function resetSidebarCardStoreForTest(): void {
  controller = null
  cardsBySession.clear()
  hostedBySession.clear()
  pendingSidebarOpens.clear()
  emit()
}
