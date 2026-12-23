/**
 * 回归 issue #45：宿主 Modal 样式晚于 Tavern 注入时，角色选择与角色详情等弹窗的
 * 宽度档仍覆盖外壳的 380px 默认宽度；未指定宽度档的弹窗继续沿用宿主默认值。
 */
import type { ComponentProps, ReactNode } from 'react'
import { act, create } from 'react-test-renderer'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: (_props: ComponentProps<'button'>) => null,
  IconChevronDownOutlineMedium: () => null,
  IconSearchOutlineMedium: () => null,
  IconUserOutlineMedium: () => null,
  Menu: () => null,
  Modal: (props: { open: boolean; title?: string; children?: ReactNode; footer?: ReactNode; className?: string }) =>
    props.open ? <div role="dialog" className={props.className}>{props.children}{props.footer}</div> : null,
  Toast: () => null,
  Tooltip: (props: { children?: ReactNode }) => <>{props.children}</>,
}))

import { ensureTavernStyles } from '../src/client/styles.js'
import { Dialog } from '../src/client/util.js'

const HOST_MODAL_WIDTH = '.dialog{box-sizing:border-box;width:min(380px,100%)}'

/** 在当前 JSDOM 文档内渲染真实 Dialog，并模拟宿主 CSS 后加载。 */
async function mountDialog(width?: 'md' | 'lg' | 'xl' | 'full') {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    beforeParse(window) {
      Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
    },
  })
  vi.stubGlobal('document', dom.window.document)
  ensureTavernStyles()
  const hostStyle = dom.window.document.createElement('style')
  hostStyle.textContent = HOST_MODAL_WIDTH
  dom.window.document.head.appendChild(hostStyle)

  let view: ReturnType<typeof create> | undefined
  await act(async () => {
    view = create(<Dialog open width={width} title="角色卡" onClose={() => {}}>正文</Dialog>)
  })
  const className = view!.root.findByProps({ role: 'dialog' }).props.className as string
  const shell = dom.window.document.createElement('div')
  shell.className = `dialog ${className}`
  dom.window.document.body.appendChild(shell)
  return { dom, view: view!, shell, className }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Dialog 宽度在宿主样式后加载时仍生效', () => {
  it.each([
    ['md', '520px'],
    ['lg', '680px'],
    ['xl', '880px'],
    ['full', '1280px'],
  ] as const)('%s 档覆盖宿主默认宽度', async (width, expectedWidth) => {
    const { dom, view, shell, className } = await mountDialog(width)
    expect(className).toContain(`dsh-tavern-modal-${width}`)
    expect(dom.window.getComputedStyle(shell).width).toBe(expectedWidth)
    await act(async () => view.unmount())
  })

  it('未指定宽度档时沿用宿主默认宽度', async () => {
    const { dom, view, shell, className } = await mountDialog()
    expect(className).not.toContain('dsh-tavern-modal-')
    const hostOnly = dom.window.document.createElement('div')
    hostOnly.className = 'dialog'
    dom.window.document.body.appendChild(hostOnly)
    expect(dom.window.getComputedStyle(shell).width).toBe(dom.window.getComputedStyle(hostOnly).width)
    await act(async () => view.unmount())
  })
})
