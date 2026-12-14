/**
 * Issue #35 需求 1：角色卡前端 CSS 注入（仅渲染层）单元与集成测试。
 * 覆盖：
 * - cardCss 纯函数：上限校验、</style> 逃逸防闭合、选择器提取（含 @media / 嵌套 / 跳过颜色与小数）、
 *   轻量标签按声明 class/id 升格且跳过代码块与未声明标签、details 样式感知；
 * - cardFrame 沙箱注入：CSP 始终优先、<style data-dsh-tavern-card-css> 位于 baseStyle 之后并在 document.write 后保留；
 * - 真实文件系统集成：CSS 存于 assets/custom.css 而非 card.json，严禁进入 runTavernPipeline / previewPrompt /
 *   templateCardData / tavern_asset_list / tavern_asset_read，改 CSS 不破坏 standingRevTags 前缀缓存；
 * - renderOutputText / renderOutputTexts 批处理共享 cardCss、关闭 interactiveCards 时不注入、导出导入 PNG/JSON 往返迁移。
 */
import { Session } from './hostSessionFixture.js'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { webcrypto } from 'node:crypto'
import { createContext, runInContext } from 'node:vm'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  buildCardCustomCssTag,
  CARD_CUSTOM_CSS_FILE,
  cardCssAffectsPlainDetails,
  enhancePartsForCardCss,
  escapeStyleTagContent,
  extractCssTargetTokens,
  MAX_CARD_CUSTOM_CSS_BYTES,
  normalizeCardCustomCss,
} from '../src/core/cardCss.js'
import { buildCardSrcDoc, tavernCardBridgeScript } from '../src/core/cardFrame.js'
import { resolveReadableAssetPath } from '../src/core/assetRead.js'
import { templateCardData } from '../src/core/templateAssets.js'
import { expandRenderedOutputBatch } from '../src/client/renderBatch.js'
import { DisplayProjection, renderedHasIframeHtml } from '../src/client/speech.js'
import type { TavernRemote } from '../src/client/types.js'
import { TavernConfigSchema, resolveConfig, type TavernConfigRaw, type TavernSettingsScope } from '../src/node/config.js'
import type { TavernPaths } from '../src/node/paths.js'
import { runTavernPipeline } from '../src/node/pipeline.js'
import { TavernService } from '../src/node/service.js'
import { TavernState } from '../src/node/state.js'
import { WorkspaceFs } from '../src/state/workspaceFs.js'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  MarkdownText: ({ text }: { text: string }) => createElement('p', null, text),
}))

describe('core/cardCss 纯函数边界', () => {
  it('校验大小上限、剥离 BOM 并将纯空白归零', () => {
    expect(normalizeCardCustomCss('   \n\t  ')).toBe('')
    expect(normalizeCardCustomCss('\uFEFF.bg { color: red; }')).toBe('.bg { color: red; }')
    const oversized = 'a'.repeat(MAX_CARD_CUSTOM_CSS_BYTES + 1)
    expect(() => normalizeCardCustomCss(oversized)).toThrow(/超过大小上限/)
  })

  it('转义 </style> 防止逃逸 HTML5 RAWTEXT 状态', () => {
    const malicious = '.x { content: "</style><script>alert(1)</script>"; } /* </STYLE> */'
    const escaped = escapeStyleTagContent(malicious)
    expect(escaped.toLowerCase()).not.toContain('</style')
    const tag = buildCardCustomCssTag(malicious)
    expect(tag).toMatch(/^<style data-dsh-tavern-card-css>[\s\S]*<\/style>$/)
    // 除末尾闭合标签外，中间绝不出现 </style
    expect(tag.slice(0, -'</style>'.length).toLowerCase()).not.toContain('</style')
  })

  it('仅从选择器区提取 class/id，忽略颜色值、小数、注释与字符串', () => {
    const css = `
      /* .comment-class #comment-id */
      .bg-forest, #hero-portrait {
        color: #ff00aa;
        font-size: .85rem;
        background-image: url("https://cdn.example/forest.png");
        content: ".string-class #string-id";
      }
      @media (max-width: 600px) {
        .cg-mobile[class~="alt-badge"] { display: block; }
      }
      .card-shell {
        .nested-icon { width: 16px; }
      }
    `
    const tokens = extractCssTargetTokens(css)
    expect([...tokens.classes].sort()).toEqual(['alt-badge', 'bg-forest', 'card-shell', 'cg-mobile', 'nested-icon'])
    expect([...tokens.ids]).toEqual(['hero-portrait'])
    expect(tokens.classes.has('comment-class')).toBe(false)
    expect(tokens.classes.has('string-class')).toBe(false)
    expect(tokens.classes.has('png')).toBe(false)
    expect(tokens.ids.has('ff00aa')).toBe(false)
  })

  it('仅将命中角色卡 CSS 选择器的轻量标签升格为 HTML，跳过代码块与普通标签', () => {
    const css = '.bg-forest { height: 200px; } .portrait-a { width: 64px; } #scene-top { padding: 8px; }'
    const markdown = [
      '林间起雾了。',
      '<span class="bg-forest"></span>',
      '普通文字里的 <span style="color:red">红字</span> 保持 Markdown。',
      '代码示例：`<span class="bg-forest"></span>`',
      '```html',
      '<div class="bg-forest"></div>',
      '```',
      '    <span class="bg-forest"></span>',
      '<img class="portrait-a"> <div id="scene-top"/>',
    ].join('\n')

    const parts = enhancePartsForCardCss([{ kind: 'markdown', text: markdown }], css)
    const htmlParts = parts.filter((p) => p.kind === 'html').map((p) => p.text)
    expect(htmlParts).toEqual([
      '<span class="bg-forest"></span>',
      '<img class="portrait-a"> <div id="scene-top"></div>',
    ])
    const mdCombined = parts.filter((p) => p.kind === 'markdown').map((p) => p.text).join('\n')
    expect(mdCombined).toContain('<span style="color:red">红字</span>')
    expect(mdCombined).toContain('`<span class="bg-forest"></span>`')
    expect(mdCombined).toContain('```html\n<div class="bg-forest"></div>\n```')
  })

  it('识别作用于 details/summary 的角色卡 CSS', () => {
    expect(cardCssAffectsPlainDetails('.bg-forest { background: #000; }')).toBe(false)
    expect(cardCssAffectsPlainDetails('details { border: 1px solid #888; }')).toBe(true)
    expect(cardCssAffectsPlainDetails('summary { font-weight: bold; }')).toBe(true)
  })

  it('未闭合与嵌套标签线性匹配且同一 CSS 复用缓存结果稳定', () => {
    const css = '.hl { color: gold; } .tag-b { padding: 2px; }'
    const nested = '前导 <span class="hl">外层 <span class="hl">内层</span> 尾声'
    const nestedParts = enhancePartsForCardCss([{ kind: 'markdown', text: nested }], css)
    expect(nestedParts).toEqual([
      { kind: 'markdown', text: '前导 <span class="hl">外层 ' },
      { kind: 'html', text: '<span class="hl">内层</span>' },
      { kind: 'markdown', text: ' 尾声' },
    ])

    const unclosedMany = '<span class="hl">未闭合 '.repeat(300) + '<span class="tag-b">闭合</span>'
    const unclosedParts = enhancePartsForCardCss([{ kind: 'markdown', text: unclosedMany }], css)
    expect(unclosedParts.filter((p) => p.kind === 'html')).toEqual([{ kind: 'html', text: '<span class="tag-b">闭合</span>' }])

    expect([...extractCssTargetTokens(css).classes].sort()).toEqual(['hl', 'tag-b'])
    expect([...extractCssTargetTokens('.other-only { display: flex; }').classes]).toEqual(['other-only'])
    expect([...extractCssTargetTokens(css).classes].sort()).toEqual(['hl', 'tag-b'])
  })
})

describe('core/cardFrame 注入角色卡 CSS 与 document.write 保留', () => {
  it('把自定义 CSS 注入在 CSP 和 :where 基线之后、正文之前', () => {
    const css = '.bg-forest { background-image: url("https://img.example/f.png"); }'
    const doc = buildCardSrcDoc('<div class="bg-forest"></div>', {
      greetings: [],
      greetingIndex: 0,
      customCss: css,
    })
    const cspPos = doc.indexOf('http-equiv="Content-Security-Policy"')
    const basePos = doc.lastIndexOf('data-dsh-tavern-base')
    const cssPos = doc.lastIndexOf('<style data-dsh-tavern-card-css>')
    const bodyPos = doc.lastIndexOf('</head><body>')
    expect(cspPos).toBeGreaterThan(-1)
    expect(basePos).toBeGreaterThan(cspPos)
    expect(cssPos).toBeGreaterThan(basePos)
    expect(bodyPos).toBeGreaterThan(cssPos)
    expect(doc).toContain(css)
  })

  it('document.write 重写文档时同步保留可信角色卡 CSS 标签', () => {
    const nativeWrite = vi.fn()
    const trustedCsp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">'
    const trustedBridge = '<script data-dsh-tavern-bridge>/* bridge */</script>'
    const trustedCss = '<style data-dsh-tavern-card-css>.bg-forest{height:240px}</style>'
    const window = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
    const document = {
      open: vi.fn(),
      write: nativeWrite,
      close: vi.fn(),
      currentScript: { outerHTML: trustedBridge },
      querySelector: (selector: string) => {
        if (selector.includes('Content-Security-Policy')) return { outerHTML: trustedCsp }
        if (selector.includes('data-dsh-tavern-card-css')) return { outerHTML: trustedCss }
        return null
      },
      readyState: 'loading',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }
    const context = createContext({ crypto: webcrypto, window, document, parent: { postMessage: vi.fn() }, TextEncoder, clearTimeout, setTimeout })
    const script = tavernCardBridgeScript({ greetings: [], greetingIndex: 0 }).replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '')
    runInContext(script, context)
    document.open()
    document.write('<html><body><div class="bg-forest"></div></body></html>')
    document.close()
    const written = nativeWrite.mock.lastCall?.[0] as string
    expect(written).toContain(trustedCsp)
    expect(written).toContain(trustedCss)
    expect(written.indexOf(trustedCsp)).toBeLessThan(written.indexOf(trustedCss))
    expect(written.indexOf(trustedCss)).toBeLessThan(written.indexOf('<div class="bg-forest">'))
  })
})

describe('角色卡 CSS 注入端到端集成（存储、Prompt/工具绝对隔离、渲染批处理与导入导出）', () => {
  let root: string
  let paths: TavernPaths
  let state: TavernState
  let service: TavernService
  let settingsRaw: TavernConfigRaw
  const sessions = new Map<string, Session>()

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tavern-card-css-'))
    paths = {
      root,
      characters: join(root, 'characters'),
      lorebooks: join(root, 'library', 'lorebooks'),
      presets: join(root, 'library', 'presets'),
      personas: join(root, 'personas'),
      regexDir: join(root, 'regex'),
      sessions: join(root, 'sessions'),
    }
    state = new TavernState(paths, () => resolveConfig(settingsRaw))
    await state.init()
    settingsRaw = (TavernConfigSchema as (input: unknown) => TavernConfigRaw)({ interactiveCards: true })
    const settingsScope = {
      get: () => settingsRaw,
      revision: () => 0,
      update: async (patch: object) => {
        const values = patch as Partial<TavernConfigRaw>
        settingsRaw = { ...settingsRaw, ...values, defaults: { ...settingsRaw.defaults, ...values.defaults } }
      },
    } as unknown as TavernSettingsScope
    sessions.clear()
    const ctx = {
      reflect: { provide: () => {} },
      get: () => undefined,
      sessions: { get: (id: string) => sessions.get(id) },
      agents: { get: () => undefined },
      logger: { warn: () => {}, info: () => {}, error: () => {} },
    } as unknown as Context
    service = new TavernService(ctx, state, settingsScope)
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('CSS 单独存放在 assets/custom.css，绝不进入模型 Prompt、模板数据、工具读取，且不破坏 standing 缓存', async () => {
    const { cardId } = await service.createCharacter({ name: '森林精灵' })
    const initial = await service.getCharacterDetail({ cardId })
    expect(initial.customCss).toBe('')

    const cssSecret = '.cg-secret-forest { width: 100%; height: 320px; background-image: url("https://cdn.example/secret-cg-999.webp"); }'
    const sessionId = 's-css-isolation'
    await service.setSessionBinding({
      binding: {
        sessionId,
        cardId,
        presetId: null,
        personaId: null,
        lorebookIds: [],
        characterLorebookId: null,
        interactiveCards: true,
        greetingIndex: 0,
        createdAt: new Date(0).toISOString(),
      },
    })
    const binding = (await state.loadBinding(sessionId))!
    const standingTagsBefore = state.standingRevTags(binding)

    const saved = await service.saveCharacter({
      cardId,
      expectedRevision: initial.revision,
      customCss: cssSecret,
    })
    expect(saved.revision).not.toBe(initial.revision)

    // 1. 磁盘校验：CSS 在 assets/custom.css，绝不在 card.json 中
    const cssOnDisk = await readFile(join(paths.characters, cardId, CARD_CUSTOM_CSS_FILE), 'utf8')
    expect(cssOnDisk).toBe(cssSecret)
    const cardJsonOnDisk = await readFile(join(paths.characters, cardId, 'card.json'), 'utf8')
    expect(cardJsonOnDisk).not.toContain('cg-secret-forest')
    expect(cardJsonOnDisk).not.toContain('secret-cg-999')

    // 2. 改 CSS 不应破坏 standingRevTags（避免打穿 KV-cache）
    expect(state.standingRevTags(binding)).toEqual(standingTagsBefore)

    // 3. 提示词组装与预览绝不包含 CSS
    const pipe = await runTavernPipeline({
      state,
      sessionId,
      agent: null,
      mode: 'preview',
      historyOverride: [{ role: 'user', content: '看看森林风景' }],
    })
    const allPromptText = [
      pipe.standing,
      pipe.turnContext,
      pipe.assembled.system,
      ...pipe.assembled.messages.map((m) => m.content),
    ].join('\n')
    expect(allPromptText).not.toContain('cg-secret-forest')
    expect(allPromptText).not.toContain('secret-cg-999')

    // 4. 模板卡快照绝不包含 CSS
    const ws = (await state.loadCharacter(cardId))!
    expect(JSON.stringify(templateCardData(ws.card))).not.toContain('cg-secret-forest')

    // 5. 工具 asset_read 拒绝读取 .css 文件
    expect(resolveReadableAssetPath(CARD_CUSTOM_CSS_FILE).ok).toBe(false)
    const assetFs = new WorkspaceFs(join(paths.characters, cardId), null)
    const readableFiles = (await assetFs.list('', { skipDir: (rel) => /^(?:stories|state|memory)$/.test(rel) })).filter((p) => resolveReadableAssetPath(p).ok)
    expect(readableFiles).not.toContain(CARD_CUSTOM_CSS_FILE)

    // 6. 乐观锁冲突检测：拿旧 revision 再次保存被拒绝
    await expect(service.saveCharacter({
      cardId,
      expectedRevision: initial.revision,
      customCss: '.other {}',
    })).rejects.toThrow(/已被其他编辑器修改/)

    // 7. 清空 CSS 删除磁盘文件
    const cleared = await service.saveCharacter({ cardId, expectedRevision: saved.revision, customCss: '   ' })
    expect((await service.getCharacterDetail({ cardId })).customCss).toBe('')
    expect(await assetFs.exists(CARD_CUSTOM_CSS_FILE)).toBe(false)
    expect(cleared.revision).toBe(initial.revision)
  })

  it.runIf(process.platform === 'win32')('通过 Windows 大小写别名保存 CSS 与世界书后，原卡立即看到新修订且拒绝旧编辑器覆盖', async () => {
    const { cardId } = await service.createCharacter({ name: 'alias-card' })
    const initial = await service.getCharacterDetail({ cardId })
    const customCss = '.forest { background-image: url("https://cdn.example/forest.jpg"); }'
    const book = await service.importLorebook({ name: 'forest', json: { entries: {} } })
    const saved = await service.saveCharacter({
      cardId: cardId.toUpperCase(), expectedRevision: initial.revision, customCss, boundLorebookIds: [book.name],
    })
    expect(await service.getCharacterDetail({ cardId })).toMatchObject({
      revision: saved.revision, customCss, boundLorebookIds: [book.name],
    })
    await expect(service.saveCharacter({ cardId, expectedRevision: initial.revision, customCss: '' })).rejects.toThrow(/已被其他编辑器修改/)
  })

  it('前端渲染附带 cardCss、批处理去重、自动升格命中标签，关闭交互卡时不注入', async () => {
    const { cardId } = await service.createCharacter({ name: '画廊向导' })
    const detail = await service.getCharacterDetail({ cardId })
    const css = '.cg-forest { display: block; height: 280px; background-image: url("https://cdn.example/f.jpg"); }\ndetails { border: 1px solid #999; }'
    await service.saveCharacter({ cardId, expectedRevision: detail.revision, customCss: css })

    const sessionId = 's-css-render'
    await service.setSessionBinding({
      binding: {
        sessionId,
        cardId,
        presetId: null,
        personaId: null,
        lorebookIds: [],
        characterLorebookId: null,
        interactiveCards: true,
        greetingIndex: 0,
        createdAt: new Date(0).toISOString(),
      },
    })

    // 单条渲染：轻量化 <span class="cg-forest"></span> 自动升格为 HTML 片段并携带 cardCss
    const text = '前方是一片密林。\n<span class="cg-forest"></span>\n微风拂过。'
    const single = await service.renderOutputText({ sessionId, text })
    expect(single.cardCss).toBe(css)
    expect(single.htmls).toEqual(['<span class="cg-forest"></span>'])
    expect(single.parts?.map((p) => p.kind)).toEqual(['markdown', 'html', 'markdown'])
    expect(renderedHasIframeHtml(single, true)).toBe(true)

    // 命中 details 样式时，纯 <details> 也应进入 iframe 而非被宿主原生折叠吞掉样式
    const detailsRendered = await service.renderOutputText({
      sessionId,
      text: '<details><summary>展开画卷</summary>内容</details>',
    })
    expect(renderedHasIframeHtml(detailsRendered, true)).toBe(true)

    // 模拟宿主已写入的 assistant 消息，按真实 seq 渲染带前后文的轻量卡面。
    const session = Session.create(SessionId(sessionId))
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '前面是什么？' }] }), { surfaceOp: 'append' })
    const reply = session.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: createAssistantMessage({ source: { provider: 'factory', model: 'factory' }, content: [{ type: 'text', text }] }),
    }, { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    sessions.set(sessionId, session)

    // 批量渲染：cardCss 只在 batch 顶层出现一次，由客户端重组回每一项
    const batch = await service.renderOutputTexts({
      sessionId,
      items: [
        { text, messageId: reply.seq },
        { text: '普通纯文本' },
        { text: '<div class="cg-forest"></div>' },
      ],
    })
    expect(batch.cardCss).toBe(css)
    expect('cardCss' in (batch.items[0]!.ok ? batch.items[0]!.value : {})).toBe(false)
    const expanded = expandRenderedOutputBatch(batch)
    expect(expanded[0]?.ok && expanded[0].value.cardCss).toBe(css)
    expect(expanded[1]?.ok && expanded[1].value.cardCss).toBe(css)
    expect(expanded[2]?.ok && expanded[2].value.htmls).toEqual(['<div class="cg-forest"></div>'])
    const rendered = expanded[0]!
    if (!rendered.ok) throw new Error(rendered.error.message)
    expect(rendered.value.parts?.map(p => p.kind)).toEqual(['markdown', 'html', 'markdown'])
    expect(rendered.value.helper?.messages[rendered.value.helper.currentMessageId]?.message).toBe(text)
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
    let view!: ReactTestRenderer
    try {
      await act(async () => {
        view = create(createElement(DisplayProjection, {
          remote: {} as TavernRemote, sessionId, cardId, name: detail.name, rawText: text, messageId: reply.seq,
          value: rendered.value, staging: false, registerDisplayGuard: () => () => {}, isCurrent: () => true,
          onComplete: vi.fn(), onFailure: vi.fn(), onSwipe: vi.fn(),
        }))
      })
      const frame = view.root.findByType('iframe')
      expect(frame.props.sandbox).toBe('allow-scripts')
      expect(frame.props.srcDoc).toContain(buildCardCustomCssTag(css))
      expect(frame.props.srcDoc).toContain('<span class="cg-forest"></span>')
      expect(view.root.findAllByType('p').map(p => p.children.join('').trim())).toEqual(['前方是一片密林。', '微风拂过。'])
    } finally {
      await act(async () => { view?.unmount() })
      vi.unstubAllGlobals()
    }

    // 关闭交互卡：不返回 cardCss，也不升格轻量标签
    settingsRaw = { ...settingsRaw, interactiveCards: false }
    const disabled = await service.renderOutputText({
      sessionId,
      text: '前方密林：<span class="cg-forest"></span>',
    })
    expect(disabled.cardCss).toBeUndefined()
    expect(disabled.htmls).toEqual([])
  })

  it('导出角色卡 JSON/PNG 与重新导入无损往返 customCss，落盘后 card.json 仍不含 CSS', async () => {
    const { cardId } = await service.createCharacter({ name: '导出测试角色' })
    const detail = await service.getCharacterDetail({ cardId })
    const css = '.cg-castle { background: #123; height: 240px; }'
    await service.saveCharacter({ cardId, expectedRevision: detail.revision, customCss: css })

    const exported = await service.exportCharacter({ cardId })
    expect(JSON.stringify(exported.json)).toContain('cg-castle')

    const reimportedJson = await service.importCharacter({
      name: 'reimported.json',
      dataBase64: Buffer.from(JSON.stringify(exported.json), 'utf8').toString('base64'),
    })
    expect((await service.getCharacterDetail({ cardId: reimportedJson.cardId })).customCss).toBe(css)
    const importedCardJson = await readFile(join(paths.characters, reimportedJson.cardId, 'card.json'), 'utf8')
    expect(importedCardJson).not.toContain('cg-castle')

    const reimportedPng = await service.importCharacter({
      name: 'reimported.png',
      dataBase64: exported.pngBase64,
    })
    expect((await service.getCharacterDetail({ cardId: reimportedPng.cardId })).customCss).toBe(css)
  })
})
