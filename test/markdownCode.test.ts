/**
 * Markdown 代码扫描器测试：
 * 验证 CommonMark 块级边界对行内代码配对的阻断（引用空行、引用层级变化、ATX 标题、分隔线，
 * 同时保留跨行反引号与列表围栏内 HTML 代码示例的安全防提升契约）、制表符与列表围栏边界、
 * 以及 `.toString()` 无外部闭包注入沙箱执行契约。
 */
import { createContext, runInContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { stripDisplayMeta, stripDisplayOpaqueMeta } from '../src/core/displaySanitize.js'
import { findGfmTableLines, markdownCodeScanner } from '../src/core/markdownCode.js'
import { splitRenderedHtml } from '../src/core/regex.js'

describe('markdownCodeScanner 行内代码块级边界', () => {
  it.each(['\r', '\u2028', '\u2029'])('表格单元格含行内分隔符 %j 时保留引用深度和表格范围', separator => {
    const table = `> > | 甲${separator}乙 | 丙 |\r\n> > | --- | --- |\n> > | 一 | 二${separator}三 |\n> | 引用外 | 正文 |`
    expect(findGfmTableLines(table)).toEqual(new Set([0, 1, 2]))
    expect(findGfmTableLines(`普通${separator}文本\n| 甲 | 乙 |\n| - | - |`)).toEqual(new Set([1, 2]))
  })

  it('引用块空行与引用层级切换阻断未闭合反引号，避免泄漏机读块或破坏后段行内代码', () => {
    const leakSample = '> note `\n> <think>SECRET</think>\n>\n> `code`'
    const leakScanner = markdownCodeScanner(leakSample)
    expect(leakScanner.inlineEnd(leakSample.indexOf('`'))).toBeNull()
    const codeTick = leakSample.indexOf('`code`')
    expect(leakScanner.inlineEnd(codeTick)).toBe(leakSample.length)
    expect(stripDisplayOpaqueMeta(leakSample)).toBe('> note `\n> \n>\n> `code`')

    const exposedSample = '> First para with stray `\n>\n> Second para with `<think>example</think>` and `<MyProtocol>`'
    expect(stripDisplayMeta(exposedSample)).toBe(exposedSample)

    const nestedBlank = '> > first `\n> >   \t\n> > `<status1>`'
    const nestedScanner = markdownCodeScanner(nestedBlank)
    expect(nestedScanner.inlineEnd(nestedBlank.indexOf('`'))).toBeNull()
    expect(nestedScanner.inlineEnd(nestedBlank.indexOf('`<status1>`'))).toBe(nestedBlank.length)

    // 引用层级进入、退出与嵌套变化均清除 waiting。
    const enterQuote = 'stray `\n> `inside`'
    expect(markdownCodeScanner(enterQuote).inlineEnd(enterQuote.indexOf('`'))).toBeNull()
    expect(markdownCodeScanner(enterQuote).inlineEnd(enterQuote.indexOf('`inside`'))).toBe(enterQuote.length)

    const exitQuote = '> stray `\n`outside`'
    expect(markdownCodeScanner(exitQuote).inlineEnd(exitQuote.indexOf('`'))).toBeNull()
    expect(markdownCodeScanner(exitQuote).inlineEnd(exitQuote.indexOf('`outside`'))).toBe(exitQuote.length)

    const deepenQuote = '> stray `\n> > `deeper`'
    expect(markdownCodeScanner(deepenQuote).inlineEnd(deepenQuote.indexOf('`'))).toBeNull()
    expect(markdownCodeScanner(deepenQuote).inlineEnd(deepenQuote.indexOf('`deeper`'))).toBe(deepenQuote.length)

    // 同层引用内无空行的跨行行内代码仍正常配对。
    const multilineInQuote = '> start `line 1\n> line 2` end'
    expect(markdownCodeScanner(multilineInQuote).inlineEnd(multilineInQuote.indexOf('`')))
      .toBe(multilineInQuote.lastIndexOf('`') + 1)
  })

  it('ATX 标题与分隔线阻断跨块行内代码配对，普通井号词与多行 HTML 代码示例保持保护', () => {
    const beforeHeading = 'Stray ` in para\n# Heading\n`<think>example</think>`'
    const beforeScanner = markdownCodeScanner(beforeHeading)
    expect(beforeScanner.inlineEnd(beforeHeading.indexOf('`'))).toBeNull()
    expect(beforeScanner.inlineEnd(beforeHeading.indexOf('`<think>'))).toBe(beforeHeading.length)
    expect(stripDisplayMeta(beforeHeading)).toBe(beforeHeading)

    const headingWithCode = 'Stray ` in para\n## Heading `ok`\nnext'
    const hScanner = markdownCodeScanner(headingWithCode)
    expect(hScanner.inlineEnd(headingWithCode.indexOf('`'))).toBeNull()
    expect(hScanner.inlineEnd(headingWithCode.indexOf('`ok`'))).toBe(headingWithCode.indexOf('`ok`') + 4)

    // ATX 标题本身是单行块，标题内孤立反引号不得跨入下一段。
    const strayInHeading = '# Heading `\nNext `code`'
    const strayHScanner = markdownCodeScanner(strayInHeading)
    expect(strayHScanner.inlineEnd(strayInHeading.indexOf('`'))).toBeNull()
    expect(strayHScanner.inlineEnd(strayInHeading.indexOf('`code`'))).toBe(strayInHeading.length)

    // #hashtag 与 7 个 # 不是 ATX 标题，允许跨行行内代码。
    const hashtag = 'start `a\n#hashtag\nb` end'
    expect(markdownCodeScanner(hashtag).inlineEnd(hashtag.indexOf('`'))).toBe(hashtag.lastIndexOf('`') + 1)
    const sevenHashes = 'start `a\n####### not heading\nb` end'
    expect(markdownCodeScanner(sevenHashes).inlineEnd(sevenHashes.indexOf('`'))).toBe(sevenHashes.lastIndexOf('`') + 1)

    // 分隔线（--- / * * * / ___）阻断跨块配对。
    for (const hr of ['---', '  * * *  ', '___\t']) {
      const sample = `Stray \`\n${hr}\n\`code\``
      const scanner = markdownCodeScanner(sample)
      expect(scanner.inlineEnd(sample.indexOf('`'))).toBeNull()
      expect(scanner.inlineEnd(sample.indexOf('`code`'))).toBe(sample.length)
    }

    // 跨行行内代码中的伪标签与 HTML 示例均不被拆断或提升为可执行 iframe。
    for (const midLine of ['<Adventurer Profile>', '<status1>', '<div class="demo"><script>alert(1)</script></div>', '<html><body>demo</body></html>']) {
      const sample = `Use \`foo\n${midLine}\nbar\``
      const scanner = markdownCodeScanner(sample)
      expect(scanner.inlineEnd(sample.indexOf('`'))).toBe(sample.length)
      expect(splitRenderedHtml(sample)).toEqual({ html: null, rest: sample })
    }
  })

  it('列表项打断与 Setext ===/-- 下划线清除 waiting，防止 <think> 泄漏或破坏列表内行内代码', () => {
    // 隐私边界：段落内或高缩进列表项内孤立反引号不得跨过列表项或 Setext 下划线吞入 <think>SECRET</think>。
    for (const leak of [
      'note `\n<think>SECRET</think>\n- `code`',
      'note `\n<think>SECRET</think>\n* `code`',
      'note `\n<think>SECRET</think>\n+ `code`',
      'note `\n<think>SECRET</think>\n1. `code`',
      'note `\n<think>SECRET</think>\n1) `code`',
      'note `\n<think>SECRET</think>\n===\n`code`',
      'note `\n<think>SECRET</think>\n--\n`code`',
      '1. note `\n   <think>SECRET</think>\n2. `code`',
      '1. note `\nlazy line\n<think>SECRET</think>\n2. `code`',
      '10. `unclosed\n    ===\n    <think>SECRET</think> `code`',
      '10. `unclosed\n    --\n    <think>SECRET</think> `code`',
      '10. a\n    - `unclosed\n      ===\n      <think>SECRET</think> `code`',
    ]) {
      const scanner = markdownCodeScanner(leak)
      expect(scanner.inlineEnd(leak.indexOf('`'))).toBeNull()
      expect(scanner.inlineEnd(leak.indexOf('`code`'))).toBe(leak.length)
      const stripped = stripDisplayOpaqueMeta(leak)
      expect(stripped).not.toContain('SECRET')
      expect(stripped).toContain('`code`')
    }

    // 列表项与 Setext 下划线后的合法行内代码不被前段孤立反引号破坏。
    for (const valid of [
      'Stray ` in para\n- `<think>example</think>`',
      'Stray ` in para\n1. `<think>example</think>`',
      'Stray ` in heading\n===\n`<think>example</think>`',
      '1. Stray ` in item 1\n2. `<think>example</think>`',
      '10. Stray ` in heading\n    ===\n    `<think>example</think>`',
    ]) {
      expect(stripDisplayMeta(valid)).toBe(valid)
    }

    // CommonMark §4.3/§5.2：非 1 开头的有序项（含段落中连续 2./3.）、空无序项、懒续行或 >=4 相对缩进的 === 不打断段落。
    for (const nonInterrupt of [
      'The count is `a\n2. not a list`',
      'Paragraph line 1\n2. `open\n3. close`',
      'Paragraph line 1\n    cont\n2. `open\n3. close`',
      '> Paragraph\n> 2. `open\n> 3. close`',
      '- item\n  2. `open\n  3. close`',
      '10. `unclosed\n        ===\n    still code`',
      '10. `item\n===\nstill code`',
      'Start `a\n* \nb`',
      'Start `a\n+ \nb`',
      'Start `a\n=== not setext\nb`',
    ]) {
      const scanner = markdownCodeScanner(nonInterrupt)
      expect(scanner.inlineEnd(nonInterrupt.indexOf('`'))).toBe(nonInterrupt.length)
    }

    // 段落续行里的 2. ```html 不是列表项，不得误开 html 围栏；而块边界后或子列表同级后的 2. 仍正常进入列表。
    for (const nonFence of [
      'Paragraph line 1\n2. ```html\n<div>x</div>\n```',
      '- item\n  2. ```html\n  <div>x</div>\n  ```',
    ]) {
      expect(markdownCodeScanner(nonFence).fence(nonFence.indexOf('```html'))).toBeNull()
    }
    for (const validListAfterBlock of [
      '# Heading\n2. ```html\n   <div>x</div>\n   ```',
      '```js\nx\n```\n2. ```html\n   <div>x</div>\n   ```',
      '    code\n2. ```html\n   <div>x</div>\n   ```',
    ]) {
      expect(markdownCodeScanner(validListAfterBlock).fence(validListAfterBlock.indexOf('```html')))
        .toMatchObject({ closed: true, standalone: false })
    }
    const nestedOrderedSibling = '1. a\n   1. b\n   2. `open\n   3. close`'
    expect(markdownCodeScanner(nestedOrderedSibling).inlineEnd(nestedOrderedSibling.indexOf('`open'))).toBeNull()
  })
})

describe('markdownCodeScanner 制表符、列表围栏与沙箱自包含边界', () => {
  it('按四列制表位准确计算引用后缩进，区分有效围栏与四列缩进代码', () => {
    // >\t = 1(>) + 1(可选空白) + 2(缩进)；再加 1 空格 = 3 有效；再加 2 空格 = 4 缩进代码无效。
    const validTab = '>\t```json\n> {"a": 1}\n>\t```'
    const validTabFence = markdownCodeScanner(validTab).fence(validTab.indexOf('```'))
    expect(validTabFence).not.toBeNull()
    expect(validTabFence?.closed).toBe(true)

    const validTabOneSpace = '>\t ```json\n> {"a": 1}\n>    ```'
    expect(markdownCodeScanner(validTabOneSpace).fence(validTabOneSpace.indexOf('```'))?.closed).toBe(true)

    const invalidTabTwoSpaces = '>\t  ```json\n> <status1>\n> ```'
    expect(markdownCodeScanner(invalidTabTwoSpaces).fence(invalidTabTwoSpaces.indexOf('```'))).toBeNull()

    // 闭合围栏若在引用后展开达到 4 列缩进则不得提前闭合。
    const overIndentedClose = '> ```json\n>\t  ```\n> still code\n> ```'
    const overFence = markdownCodeScanner(overIndentedClose).fence(overIndentedClose.indexOf('```'))
    expect(overFence?.closed).toBe(true)
    expect(overIndentedClose.slice(overFence!.contentStart, overFence!.contentEnd)).toContain('still code')

    // > + 4 空格 = 1 可选空白 + 3 缩进（可闭合）；> + 5 空格 = 4 缩进（不可闭合）。
    const fiveSpaceClose = '> ```json\n>     ```\n> still code\n>    ```'
    const fiveFence = markdownCodeScanner(fiveSpaceClose).fence(fiveSpaceClose.indexOf('```'))
    expect(fiveFence?.closed).toBe(true)
    expect(fiveSpaceClose.slice(fiveFence!.contentStart, fiveFence!.contentEnd)).toContain('still code')
  })

  it('列表标记后空白上限为 4 列，保留浅缩进伪闭符防提升边界并支持高缩进列表续行围栏', () => {
    const fourSpacesAfterBullet = '-    ```json\n     {"a": 1}\n     ```'
    expect(markdownCodeScanner(fourSpacesAfterBullet).fence(fourSpacesAfterBullet.indexOf('```'))?.closed).toBe(true)

    const fiveSpacesAfterBullet = '-     ```json\n      {"a": 1}\n      ```'
    expect(markdownCodeScanner(fiveSpacesAfterBullet).fence(fiveSpacesAfterBullet.indexOf('```'))).toBeNull()

    const tabAfterBullet = '-\t```json\n    {"a": 1}\n\t```'
    expect(markdownCodeScanner(tabAfterBullet).fence(tabAfterBullet.indexOf('```'))?.closed).toBe(true)

    const tabPlusTwoAfterBullet = '-\t  ```json\n      {"a": 1}\n      ```'
    expect(markdownCodeScanner(tabPlusTwoAfterBullet).fence(tabPlusTwoAfterBullet.indexOf('```'))).toBeNull()

    // 较浅缩进的伪闭符不得提前结束列表围栏把示例 HTML 提升成 iframe（与 htmlFragment.test.ts 安全契约一致）。
    const shallowFakeClose = '-\t```javascript\n  ```\n<div>demo</div>\n  ```'
    expect(splitRenderedHtml(shallowFakeClose)).toEqual({ html: null, rest: shallowFakeClose })

    const blankInsideListFence = '- ```json\n  {"a": 1,\n\n  "b": 2}\n  ```\noutside'
    const blankFence = markdownCodeScanner(blankInsideListFence).fence(blankInsideListFence.indexOf('```'))
    expect(blankFence?.closed).toBe(true)
    expect(blankInsideListFence.slice(blankFence!.contentStart, blankFence!.contentEnd)).toContain('"b": 2')

    // 10. Item: 后的 4 空格续行围栏属于列表项内容而非缩进代码，跨空行仍完整保护。
    const list10Fence = '10. Item:\n    ```json\n    a\n\n    <AdventurerProfile>\n    <think>example</think>\n    ```'
    const l10 = markdownCodeScanner(list10Fence).fence(list10Fence.indexOf('```'))
    expect(l10).toMatchObject({ closed: true, standalone: false })
    expect(stripDisplayMeta(list10Fence)).toBe(list10Fence)
    expect(findGfmTableLines('10. Item:\n    ```md\n    | a | b |\n    | - | - |\n    ```').size).toBe(0)

    // 嵌套列表内围栏（含 >=4 缩进子列表与同层弹栈回到外层列表）完整识别且保留防提升契约。
    const nestedShallow = '- outer\n  - ```json\n    a\n\n    <think>example</think>\n    ```'
    expect(markdownCodeScanner(nestedShallow).fence(nestedShallow.indexOf('```')))
      .toMatchObject({ closed: true, standalone: false })
    expect(stripDisplayMeta(nestedShallow)).toBe(nestedShallow)

    const nestedDeep = '10. a\n    - ```json\n      a\n\n      <think>example</think>\n      <status1>\n      ```'
    expect(markdownCodeScanner(nestedDeep).fence(nestedDeep.indexOf('```')))
      .toMatchObject({ closed: true, standalone: false })
    expect(stripDisplayMeta(nestedDeep)).toBe(nestedDeep)

    const nestedPopToOuter = '10. outer\n    - inner\n    ```json\n    a\n\n    <think>example</think>\n    ```'
    expect(markdownCodeScanner(nestedPopToOuter).fence(nestedPopToOuter.indexOf('```')))
      .toMatchObject({ closed: true, standalone: false })
    expect(stripDisplayMeta(nestedPopToOuter)).toBe(nestedPopToOuter)

    const chainedListFence = '- - ```json\n    <status1>\n    ```'
    expect(markdownCodeScanner(chainedListFence).fence(chainedListFence.indexOf('```')))
      .toMatchObject({ closed: true, standalone: false })

    // 空列表标记行（如剥离 `10. <status1>` 后残留 `10.`）按 CommonMark §5.2 使用 +1 续行缩进保护后续围栏。
    for (const emptyListFence of [
      '10.\n    ```json\n    {"a":1}\n\n    <think>example</think>\n    ```',
      '10.     \n    ```json\n    {"a":1}\n    <think>example</think>\n    ```',
      '10.\n\t```json\n\t{"a":1}\n\t<think>example</think>\n\t```',
      '> 10.\n>     ```json\n>     {"a":1}\n>     <think>example</think>\n>     ```',
      '10. -\n      ```json\n      {"a":1}\n      <think>example</think>\n      ```',
      '- item\n-\n  ```json\n  {"a":1}\n  <think>example</think>\n  ```',
      '1. item\n2.\n   ```json\n   {"a":1}\n   <think>example</think>\n   ```',
    ]) {
      expect(markdownCodeScanner(emptyListFence).fence(emptyListFence.indexOf('```')))
        .toMatchObject({ closed: true, standalone: false })
      expect(stripDisplayMeta(emptyListFence)).toContain('<think>example</think>')
    }

    // 段落续行里的空 `10.` 不打断段落，空列表项后的空行也会结束列表项，4 空格缩进围栏不得误判为列表围栏。
    for (const rejectedEmptyListFence of [
      'Paragraph line 1\n10.\n    ```json\n    {"a":1}\n    ```',
      '10.\n\n    ```json\n    {"a":1}\n    ```',
    ]) {
      expect(markdownCodeScanner(rejectedEmptyListFence).fence(rejectedEmptyListFence.indexOf('```'))).toBeNull()
    }
  })

  it('markdownCodeScanner.toString() 在空 VM 上下文中零外部依赖正常运行且无二次复杂度退化', () => {
    const vmCtx = createContext({})
    const result = runInContext(
      `const scan = ${markdownCodeScanner.toString()};
       const t1 = '> a \`\\n>\\n> \`b\`';
       const t2 = '-\t\`\`\`js\\n    ok\\n\t\`\`\`';
       const t3 = '>\t  \`\`\`js\\n> x\\n> \`\`\`';
       const t4 = 'note \`\\n<think>S</think>\\n- \`ok\`';
       const t5 = '10. \`unclosed\\n    ===\\n    <think>S</think> \`ok\`';
       const t6 = '10. a\\n    - \`\`\`json\\n      x\\n      \`\`\`';
       const t7 = 'Paragraph line 1\\n2. \`open\\n3. close\`';
       const t8 = 'Paragraph line 1\\n2. \`\`\`html\\n<div>x</div>\\n\`\`\`';
       const t9 = '10.\\n    \`\`\`json\\n    {"a":1}\\n    \`\`\`';
       const s1 = scan(t1), s2 = scan(t2), s3 = scan(t3), s4 = scan(t4), s5 = scan(t5), s6 = scan(t6), s7 = scan(t7), s8 = scan(t8), s9 = scan(t9);
       ({
         cleared: s1.inlineEnd(t1.indexOf('\`')) === null && s1.inlineEnd(t1.indexOf('\`b\`')) === t1.length,
         tabFence: Boolean(s2.fence(t2.indexOf('\`\`\`'))?.closed),
         overIndentRejected: s3.fence(t3.indexOf('\`\`\`')) === null,
         listReset: s4.inlineEnd(t4.indexOf('\`')) === null && s4.inlineEnd(t4.indexOf('\`ok\`')) === t4.length,
         listSetextReset: s5.inlineEnd(t5.indexOf('\`')) === null && s5.inlineEnd(t5.indexOf('\`ok\`')) === t5.length,
         nestedListFence: Boolean(s6.fence(t6.indexOf('\`\`\`'))?.closed),
         nonInterruptInline: s7.inlineEnd(t7.indexOf('\`open')) === t7.length,
         nonInterruptFence: s8.fence(t8.indexOf('\`\`\`html')) === null,
         emptyListFence: Boolean(s9.fence(t9.indexOf('\`\`\`'))?.closed),
       })`,
      vmCtx,
    )
    expect(result).toEqual({
      cleared: true,
      tabFence: true,
      overIndentRejected: true,
      listReset: true,
      listSetextReset: true,
      nestedListFence: true,
      nonInterruptInline: true,
      nonInterruptFence: true,
      emptyListFence: true,
    })

    // 大量孤立反引号 + 引用空行 + 标题/分隔线/列表/Setext 保持 O(n) 线性耗时。
    const huge = '> a `\n>\n# H\n---\n- item `\n===\n'.repeat(4000) + '`tail`'
    const started = performance.now()
    const scanner = markdownCodeScanner(huge)
    expect(scanner.inlineEnd(huge.lastIndexOf('`tail`'))).toBe(huge.length)
    expect(performance.now() - started).toBeLessThan(300)
  })
})
