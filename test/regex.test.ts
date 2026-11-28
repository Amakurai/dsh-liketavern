/**
 * 正则引擎单测。
 * 覆盖：裸 find 语义（区分大小写、只替换首个）、/pattern/flags 字面形式、
 * 替换串 $1/$<name>/{{match}}/宏展开（含宏值里的 $ 保护）、find 中宏的 substituteRegex 0/1/2
 *（转义在展开后逐值进行，覆盖 getvar/persona 等非 char/user 宏）、
 * minDepth/maxDepth 深度过滤、规则编译失败容错、trim 路径的越界 $N 与 '0'/'' 组值、
 * compileCardRegexScripts / compilePresetRegexScripts 归一化（含 md/po 改写 scopes 后 roles 复核）、
 * 消息角色过滤、封面 HTML 与正文拆分
 *（含无 doctype 的 style 片段、卡内 markdownOnly+promptOnly 仍启用展示向）、
 * DoS 防护（超长 pattern、嵌套量词/交叠分支灾难回溯拒绝——含宏展开后才出现构造的情况、
 * trimStringsRegex 同口径、缺 scopes/timing 的畸形规则跳过并记录）。
 */
import { describe, expect, it } from 'vitest'
import {
  applyRegexRules,
  applyRegexToMessages,
  compileCardRegexScripts,
  compilePresetRegexScripts,
  splitRenderedHtml,
  collectRenderedHtml,
  type MacroContext,
} from '../src/core/regex.js'
import { expandIdentityMacros } from '../src/core/macros.js'
import type { CardRegexScript, ChatMessage, RegexFilter, RegexRule } from '../src/core/types.js'

const FILTER: RegexFilter = { scope: 'prompt', timing: 'assemble' }
const CTX: MacroContext = { char: 'Alice', user: 'Bob' }

function makeRule(partial: Partial<RegexRule> & Pick<RegexRule, 'id' | 'find' | 'replace'>): RegexRule {
  return {
    name: partial.id,
    enabled: true,
    scopes: ['prompt'],
    timing: ['assemble'],
    minDepth: null,
    maxDepth: null,
    substituteRegex: 1,
    source: 'user',
    ...partial,
  }
}

function run(text: string, rules: RegexRule[], ctx: MacroContext = CTX) {
  return applyRegexRules(text, rules, FILTER, ctx)
}

describe('find 形式', () => {
  it('裸源码：区分大小写、只替换首个匹配', () => {
    const res = run('cat Cat cat', [makeRule({ id: 'r', find: 'cat', replace: 'dog' })])
    expect(res.text).toBe('dog Cat cat')
    expect(res.applied).toEqual(['r'])
  })

  it('/pattern/gi 字面形式：flags 生效（全量 + 忽略大小写）', () => {
    const res = run('cat Cat CAT', [makeRule({ id: 'r', find: '/cat/gi', replace: 'dog' })])
    expect(res.text).toBe('dog dog dog')
  })

  it('规则未命中时不计入 applied', () => {
    const res = run('nothing', [makeRule({ id: 'r', find: 'cat', replace: 'dog' })])
    expect(res.applied).toEqual([])
  })
})

describe('替换串', () => {
  it('$1 捕获组', () => {
    const res = run('foobar', [makeRule({ id: 'r', find: '/(foo)(bar)/', replace: '$2$1' })])
    expect(res.text).toBe('barfoo')
  })

  it('$<name> 命名捕获组', () => {
    const res = run('2024 年', [makeRule({ id: 'r', find: '/(?<year>\\d{4})/', replace: '[$<year>]' })])
    expect(res.text).toBe('[2024] 年')
  })

  it('{{match}} 等价 $0', () => {
    const res = run('a cat b', [makeRule({ id: 'r', find: 'cat', replace: '<{{match}}>' })])
    expect(res.text).toBe('a <cat> b')
  })

  it('replace 中 {{char}}/{{user}} 宏展开', () => {
    const res = run('greet', [makeRule({ id: 'r', find: 'greet', replace: 'hi {{char}} & {{user}}' })])
    expect(res.text).toBe('hi Alice & Bob')
  })

  it('宏值里的 $& / $1 / $$ 是字面文本，不被 String.replace 再解释一次', () => {
    const res = run('NAME', [makeRule({ id: 'r', find: 'NAME', replace: '{{user}}' })], {
      ...CTX,
      user: 'Cash$$Money $& $1',
    })
    expect(res.text).toBe('Cash$$Money $& $1')
  })

  it('宏值里的 $& 与 {{match}} 各归各：{{match}} 仍是整体匹配', () => {
    const res = run('a cat b', [makeRule({ id: 'r', find: 'cat', replace: '<{{match}}|{{user}}>' })], {
      ...CTX,
      user: '$&',
    })
    expect(res.text).toBe('a <cat|$&> b')
  })

  it('带 trimStrings 时 $& 代入修剪后的整体匹配，无命名组正则保留字面 $<name>', () => {
    const res = run('a [cat] b', [
      makeRule({ id: 'r', find: '/\\[cat\\]/', replace: '<$&|$<literal>|{{user}}>', trimStrings: ['[', ']'] }),
    ], { ...CTX, user: '$&' })
    expect(res.text).toBe('a <cat|$<literal>|$&> b')
  })

  it('先展开身份宏再匹配：开场白里的 {{user}} 才能被人设名命中', () => {
    const named = expandIdentityMacros('{{user}}，你好。', CTX)
    const res = applyRegexRules(
      named,
      [makeRule({ id: 'r', find: 'Bob', replace: 'test', scopes: ['output'], timing: ['render'] })],
      { scope: 'output', timing: 'render' },
      CTX,
    )
    expect(named).toBe('Bob，你好。')
    expect(res.text).toBe('test，你好。')
  })
})

describe('find 中宏展开（substituteRegex）', () => {
  it('0 = 不展开：只匹配字面 {{char}}，不匹配角色名', () => {
    const rule = makeRule({ id: 'r', find: '{{char}}', replace: 'X', substituteRegex: 0 })
    expect(run('Alice left', [rule]).text).toBe('Alice left')
    expect(run('{{char}} left', [rule]).text).toBe('X left')
  })

  it('1 = 原样代入：用户名片中的正则元字符按正则语义生效', () => {
    // char = 'A.B' 原样代入后 `.` 匹配任意字符，故先命中 'AXB'
    const res = run('AXB and A.B', [makeRule({ id: 'r', find: '{{char}}', replace: 'X', substituteRegex: 1 })], {
      ...CTX,
      char: 'A.B',
    })
    expect(res.text).toBe('X and A.B')
  })

  it('2 = 转义代入：正则元字符被转义，只匹配字面量', () => {
    const res = run('AXB and A.B', [makeRule({ id: 'r', find: '{{char}}', replace: 'X', substituteRegex: 2 })], {
      ...CTX,
      char: 'A.B',
    })
    expect(res.text).toBe('AXB and X')
  })

  it('2 = 转义代入对 char/user 以外的宏同样生效（{{getvar}} 带元字符不再编译失败）', () => {
    const ctx: MacroContext = { ...CTX, store: new Map([['topic', 'C++ (advanced)']]) }
    const res = run(
      '课程 C++ (advanced) 结束',
      [makeRule({ id: 'r', find: '{{getvar::topic}}', replace: 'X', substituteRegex: 2 })],
      ctx,
    )
    expect(res.text).toBe('课程 X 结束')
    expect(res.errors).toEqual([])
  })

  it('2 = 转义代入：{{persona}} 里的 .* 不再匹配一切', () => {
    const ctx: MacroContext = { ...CTX, persona: '.*' }
    const res = run('随便什么 .* 文本', [
      makeRule({ id: 'r', find: '{{persona}}', replace: '<X>', substituteRegex: 2 }),
    ], ctx)
    expect(res.text).toBe('随便什么 <X> 文本')
  })

  it('1 = 原样代入时元字符仍按正则语义生效（记录未转义路径的差异）', () => {
    const ctx: MacroContext = { ...CTX, store: new Map([['topic', 'C++ (advanced)']]) }
    const res = run(
      '课程 C++ (advanced) 结束',
      [makeRule({ id: 'r', find: '{{getvar::topic}}', replace: 'X', substituteRegex: 1 })],
      ctx,
    )
    expect(res.text).toBe('课程 C++ (advanced) 结束')
    expect(res.errors).toHaveLength(1)
  })
})

describe('深度过滤（applyRegexToMessages，depth 0 = 数组末尾）', () => {
  const messages: ChatMessage[] = [
    { role: 'user', content: 'cat' }, // depth 2
    { role: 'assistant', content: 'cat' }, // depth 1
    { role: 'user', content: 'cat' }, // depth 0
  ]

  it('maxDepth=0 只作用于最后一条', () => {
    const res = applyRegexToMessages(
      messages,
      [makeRule({ id: 'r', find: 'cat', replace: 'dog', maxDepth: 0 })],
      FILTER,
      CTX,
    )
    expect(res.messages.map((m) => m.content)).toEqual(['cat', 'cat', 'dog'])
  })

  it('对齐 ST：负数 maxDepth / minDepth 表示不限，导入的 -1 不会让规则对所有消息失效', () => {
    const res = applyRegexToMessages(
      messages,
      [makeRule({ id: 'r', find: 'cat', replace: 'dog', minDepth: -1, maxDepth: -1 })],
      FILTER,
      CTX,
    )
    expect(res.messages.map((m) => m.content)).toEqual(['dog', 'dog', 'dog'])
  })

  it('minDepth=1 跳过 depth 0 的最新消息', () => {
    const res = applyRegexToMessages(
      messages,
      [makeRule({ id: 'r', find: '/cat/g', replace: 'dog', minDepth: 1 })],
      FILTER,
      CTX,
    )
    expect(res.messages.map((m) => m.content)).toEqual(['dog', 'dog', 'cat'])
  })

  it('null = 不限深度', () => {
    const res = applyRegexToMessages(
      messages,
      [makeRule({ id: 'r', find: '/cat/g', replace: 'dog' })],
      FILTER,
      CTX,
    )
    expect(res.messages.map((m) => m.content)).toEqual(['dog', 'dog', 'dog'])
  })

  it('未命中的消息保持原对象（不复制），命中的返回新对象', () => {
    const res = applyRegexToMessages(
      messages,
      [makeRule({ id: 'r', find: 'cat', replace: 'dog', maxDepth: 0 })],
      FILTER,
      CTX,
    )
    expect(res.messages[0]).toBe(messages[0])
    expect(res.messages[2]).not.toBe(messages[2])
    expect(messages[2]!.content).toBe('cat') // 输入不被改写
  })

  it('runtime context 快照不占 depth，maxDepth=1 仍包真实最新用户句', () => {
    const snapshot: ChatMessage = {
      role: 'user',
      content: 'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\nWIB',
    }
    const withSnap: ChatMessage[] = [
      { role: 'user', content: '旧的' },
      { role: 'assistant', content: '回' },
      { role: 'user', content: '新的' },
      snapshot,
    ]
    const res = applyRegexToMessages(
      withSnap,
      [makeRule({ id: 'r', find: '^([\\s\\S]*)$', replace: '<最新互动>\n$1\n</最新互动>', maxDepth: 1, roles: ['user'] })],
      FILTER,
      CTX,
    )
    expect(res.messages.map((m) => m.content)).toEqual([
      '旧的',
      '回',
      '<最新互动>\n新的\n</最新互动>',
      snapshot.content,
    ])
  })
})

describe('批级预编译（RegExp 编译一次，替换串宏展开仍逐消息）', () => {
  it('{{random}} 在替换串里逐消息重新掷骰（ST 语义），随机流消费次数与逐消息展开一致', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: 'cat' },
      { role: 'assistant', content: 'cat' },
    ]
    // 确定性随机流：{{random:1,10}} = 1 + floor(r * 10)，0 → 1，0.9 → 10
    const rolls = [0, 0.9]
    const ctx: MacroContext = { ...CTX, random: () => rolls.shift() ?? 0 }
    const res = applyRegexToMessages(
      messages,
      [makeRule({ id: 'r', find: 'cat', replace: '{{random:1,10}}' })],
      FILTER,
      ctx,
    )
    // 两条消息各掷一次、拿到流里连续两个值；批级只展开一次的话两条会相同
    expect(res.messages.map((m) => m.content)).toEqual(['1', '10'])
  })

  it.each([false, true])('sticky 正则在每条消息前归零 lastIndex（trim=%s）', trim => {
    const messages: ChatMessage[] = Array.from({ length: 3 }, () => ({ role: 'user', content: 'cat' }))
    const rule = makeRule({
      id: 'sticky', find: '/(cat)/y', replace: 'dog',
      ...(trim ? { trimStrings: ['#'] } : {}),
    })
    const result = applyRegexToMessages(messages, [rule], FILTER, CTX)
    expect(result.messages.map(message => message.content)).toEqual(['dog', 'dog', 'dog'])
    expect(result.applied).toEqual(['sticky', 'sticky', 'sticky'])
  })
})

describe('规则容错', () => {
  it('单条规则编译失败不中断后续规则，记入 errors', () => {
    const res = run('cat', [
      makeRule({ id: 'bad', find: '/(unclosed/gi', replace: 'x' }),
      makeRule({ id: 'good', find: 'cat', replace: 'dog' }),
    ])
    expect(res.text).toBe('dog')
    expect(res.applied).toEqual(['good'])
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]!.ruleId).toBe('bad')
  })

  it('disabled / scope / timing 不匹配的规则被跳过', () => {
    const res = run('cat', [
      makeRule({ id: 'off', find: 'cat', replace: 'dog', enabled: false }),
      makeRule({ id: 'scope', find: 'cat', replace: 'dog', scopes: ['input'] }),
      makeRule({ id: 'timing', find: 'cat', replace: 'dog', timing: ['send'] }),
    ])
    expect(res.text).toBe('cat')
    expect(res.applied).toEqual([])
  })

  it('畸形规则（缺 scopes/timing，如手改的 rules.json）跳过并记录，不炸在 .includes()', () => {
    const broken = { id: 'broken', find: 'cat', replace: 'dog' } as unknown as RegexRule
    const res = run('cat', [broken, makeRule({ id: 'good', find: 'cat', replace: 'dog' })])
    expect(res.text).toBe('dog')
    expect(res.applied).toEqual(['good'])
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]!.ruleId).toBe('broken')
    expect(res.errors[0]!.message).toContain('结构非法')
  })

  it('applyRegexToMessages 同样挡畸形规则（连 id 都没有也能记录）', () => {
    const broken = { find: 'cat' } as unknown as RegexRule
    const res = applyRegexToMessages(
      [{ role: 'user', content: 'cat' }],
      [broken, makeRule({ id: 'good', find: 'cat', replace: 'dog' })],
      FILTER,
      CTX,
    )
    expect(res.messages.map((m) => m.content)).toEqual(['dog'])
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]!.ruleId).toBe('(未知规则)')
  })
})

describe('正则 DoS 防护（必然指数回溯的构造编译前拒绝，其余由 worker 期限兜底）', () => {
  const EVIL_INPUT = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaab'

  it('嵌套量词 (a+)+ / (a*)* / (a+)* / (\\d{2,})+ 一律拒绝：规则跳过、记 errors、文本不动', () => {
    for (const find of ['/(a+)+$/', '/(a*)*/', '/(a+)*/', '/(\\d{2,})+$/']) {
      const res = run(EVIL_INPUT, [makeRule({ id: 'evil', find, replace: 'x' })])
      expect(res.text).toBe(EVIL_INPUT)
      expect(res.applied).toEqual([])
      expect(res.errors).toHaveLength(1)
      expect(res.errors[0]!.ruleId).toBe('evil')
      expect(res.errors[0]!.message).toContain('灾难性回溯')
    }
  })

  it('多层嵌套 ((a+)+)+ 与交叠分支 (a|a)+ / (a|aa)+ 同样拒绝', () => {
    for (const find of ['/((a+)+)+$/', '/(a|a)+$/', '/(a|aa)+$/']) {
      const res = run(EVIL_INPUT, [makeRule({ id: 'evil', find, replace: 'x' })])
      expect(res.errors).toHaveLength(1)
      expect(res.errors[0]!.message).toContain('灾难性回溯')
    }
  })

  it('超长 pattern（>2000 字符）拒绝', () => {
    const res = run('cat', [makeRule({ id: 'long', find: `/${'a'.repeat(2001)}/`, replace: 'x' })])
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]!.message).toContain('上限')
    // 恰好 2000 字符不超上限，可正常编译
    const ok = run('cat', [makeRule({ id: 'ok', find: `/${'a'.repeat(1999)}c/`, replace: 'x' })])
    expect(ok.errors).toEqual([])
  })

  it('宏展开（substituteRegex=1 原样代入）后才出现的灾难构造同样被拒', () => {
    const ctx: MacroContext = { ...CTX, store: new Map([['p', '(a+)+$']]) }
    const res = run(EVIL_INPUT, [makeRule({ id: 'macro', find: '/{{getvar::p}}/', replace: 'x', substituteRegex: 1 })], ctx)
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]!.message).toContain('灾难性回溯')
    expect(res.text).toBe(EVIL_INPUT)
  })

  it('trimStringsRegex 的灾难构造同口径拒绝（整条规则记 error）', () => {
    const res = run('cat', [makeRule({ id: 't', find: 'cat', replace: '[$0]', trimStringsRegex: ['(a+)+'] })])
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]!.ruleId).toBe('t')
    expect(res.text).toBe('cat')
  })

  it('保守口径不误伤常用构造：无交叠交替 (cat|dog)+、组后 ?、字符类里的量词字符', () => {
    const alternation = run('catdogcat', [makeRule({ id: 'alt', find: '/(cat|dog)+/g', replace: '<P>' })])
    expect(alternation.text).toBe('<P>')
    expect(alternation.errors).toEqual([])
    // (a+)? 组后仅 ?（至多一次），放行
    const optional = run('aaab', [makeRule({ id: 'opt', find: '/(a+)?b/', replace: 'x' })])
    expect(optional.errors).toEqual([])
    expect(optional.text).toBe('x')
    // ([+])+ 的 + 在字符类里，是字面量不是嵌套量词
    const klass = run('a++b', [makeRule({ id: 'cls', find: '/([+])+b/', replace: 'x' })])
    expect(klass.errors).toEqual([])
    expect(klass.text).toBe('ax')
  })

  it('迭代边界由必需内容固定的常见展示正则照常生效', () => {
    const cases: Array<[find: string, replace: string, input: string, expected: string]> = [
      ['/(<br>\\s*)+/g', '<br>', '甲<br> <br>\n<br>乙', '甲<br>乙'],
      ['/(\\s*\\n){3,}/g', '\n\n', '甲\n\n\n \n乙', '甲\n\n乙'],
      ['/(<p>.*?<\\/p>)+/g', '[P]', '<p>a</p><p>b</p>尾', '[P]尾'],
      ['/(\\w+\\s+)+/g', '#', 'ab cd 尾', '#尾'],
      ['/(?:cat|c)+/g', '!', 'catccat-', '!-'],
    ]
    for (const [find, replace, input, expected] of cases) {
      const res = run(input, [makeRule({ id: 'ok', find, replace })])
      expect(res.errors, find).toEqual([])
      expect(res.text, find).toBe(expected)
    }
  })
})

describe('trimStrings / trimStringsRegex（ST 语义：从代入的捕获组值里删除）', () => {
  it('trimStrings 从 $1 组值里删字面串；替换结果其余部分不动', () => {
    const res = run('秘密[foo]尾巴[foo]', [
      makeRule({ id: 'r', find: '/秘密\\[(.*?)\\]/', replace: '<$1>', trimStrings: ['foo'] }),
    ])
    // 组值 'foo' 被删空；「尾巴[foo]」不在捕获组里，保留
    expect(res.text).toBe('<>尾巴[foo]')
    expect(res.applied).toEqual(['r'])
  })

  it('trimStrings 作用于 {{match}}（$0 整体匹配）', () => {
    const res = run('ab[noise]cd', [
      makeRule({ id: 'r', find: '/\\[noise\\]/', replace: '<{{match}}>', trimStrings: ['[', ']'] }),
    ])
    // $0 = '[noise]'，trims 删掉方括号后代入
    expect(res.text).toBe('ab<noise>cd')
  })

  it('trimStrings 先宏展开再删（{{char}}）', () => {
    const res = run('Alice 说 AliceAlice 走了', [
      makeRule({ id: 'r', find: '/Alice 说 (.*?) 走了/', replace: '$1', trimStrings: ['{{char}}'] }),
    ])
    expect(res.text).toBe('')
  })

  it('trimStringsRegex 与 trimStrings 同口径先宏展开，单文本与预编译两条路径一致', () => {
    const rule = makeRule({ id: 'r', find: '/Alice 说 (.*?) 走了/', replace: '$1', trimStringsRegex: ['/{{char}}/'] })
    expect(run('Alice 说 AliceAlice 走了', [rule]).text).toBe('')
    const batched = applyRegexToMessages([{ role: 'assistant', content: 'Alice 说 AliceAlice 走了' }], [rule], FILTER, CTX)
    expect(batched.messages.map(message => message.content)).toEqual([''])
  })

  it('trimStringsRegex 从组值里删正则命中片段，缺省全局', () => {
    const res = run('数据 hp12mp34', [
      makeRule({ id: 'r', find: '/数据 (\\w+)/', replace: '[$1]', trimStringsRegex: ['\\d+'] }),
    ])
    expect(res.text).toBe('[hpmp]')
  })

  it('trimStringsRegex 支持 /pattern/flags 形式', () => {
    const res = run('x AB ab', [
      makeRule({ id: 'r', find: '/x (\\w+ \\w+)/', replace: '$1', trimStringsRegex: ['/ab/i'] }),
    ])
    expect(res.text).toBe(' ')
  })

  it('find 未命中时 trim 不影响文本', () => {
    const res = run('foo bar', [makeRule({ id: 'r', find: 'zzz', replace: '$0', trimStrings: ['foo'] })])
    expect(res.text).toBe('foo bar')
    expect(res.applied).toEqual([])
  })

  it('越界的 $N 原样输出（对齐原生 replace），不泄露 offset 与整段原文', () => {
    const res = run('a [foo] b', [
      makeRule({ id: 'r', find: '/\\[(\\w+)\\]/g', replace: '[$1|$2|$3]', trimStrings: ['zzz'] }),
    ])
    // $2 是 offset、$3 是整段原文；越界 $N 必须留字面量
    expect(res.text).toBe('a [foo|$2|$3] b')
    expect(res.errors).toEqual([])
  })

  it("组值 '0' / 空串不被当成未命中：零值统计不会消失", () => {
    const res = run('HP:0', [makeRule({ id: 'r', find: '/HP:(\\d+)/', replace: 'HP=$1', trimStrings: ['x'] })])
    expect(res.text).toBe('HP=0')
    const empty = run('[]尾', [makeRule({ id: 'e', find: '/\\[(\\w*)\\]/', replace: '<$1>', trimStrings: ['x'] })])
    expect(empty.text).toBe('<>尾')
  })

  it('未参与匹配的可选组仍代入空串', () => {
    const res = run('ab', [makeRule({ id: 'r', find: '/a(x)?b/', replace: '<$1>', trimStrings: ['x'] })])
    expect(res.text).toBe('<>')
  })

  it('非法 trimStringsRegex 记 errors，整条规则失败但不中断后续规则', () => {
    const res = run('cat', [
      makeRule({ id: 'bad-trim', find: 'cat', replace: '[$0]', trimStringsRegex: ['/(unclosed/'] }),
      makeRule({ id: 'good', find: 'cat', replace: 'dog' }),
    ])
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]!.ruleId).toBe('bad-trim')
    expect(res.text).toBe('dog')
  })

  it('compileRegexScripts 透传 trimStrings / trimStringsRegex 并过滤空串', () => {
    const rules = compilePresetRegexScripts(
      [{ findRegex: 'a', replaceString: 'b', trimStrings: ['x', ''], trimStringsRegex: ['\\d+'] }],
      'p',
    )
    expect(rules[0]!.trimStrings).toEqual(['x'])
    expect(rules[0]!.trimStringsRegex).toEqual(['\\d+'])
    const bare = compilePresetRegexScripts([{ findRegex: 'a', replaceString: 'b' }], 'p')
    expect(bare[0]!.trimStrings).toBeUndefined()
    expect(bare[0]!.trimStringsRegex).toBeUndefined()
  })
})

describe('compileCardRegexScripts', () => {
  const base: CardRegexScript = { findRegex: 'cat', replaceString: 'dog' }

  it('placement [1]/[2]/[5] 分别映射 input/send、output/render、prompt/assemble', () => {
    const rules = compileCardRegexScripts(
      [
        { ...base, scriptName: 'p1', placement: [1] },
        { ...base, scriptName: 'p2', placement: [2] },
        { ...base, scriptName: 'p5', placement: [5] },
      ],
      'card1',
    )
    expect(rules).toHaveLength(3)
    expect(rules[0]!.scopes).toEqual(['input'])
    expect(rules[0]!.timing).toEqual(['send'])
    expect(rules[0]!.roles).toEqual(['user'])
    expect(rules[1]!.scopes).toEqual(['output'])
    expect(rules[1]!.timing).toEqual(['render'])
    expect(rules[1]!.roles).toEqual(['assistant'])
    expect(rules[2]!.scopes).toEqual(['prompt'])
    expect(rules[2]!.timing).toEqual(['assemble'])
    expect(rules[2]!.roles).toBeUndefined()
  })

  it('无对应物的 placement（0/3/4/6）整条忽略', () => {
    expect(compileCardRegexScripts([{ ...base, placement: [0, 3, 4, 6] }], 'c')).toEqual([])
  })

  it('兼容字符串化数字 placement（如 ["2"]）', () => {
    const rules = compileCardRegexScripts(
      [{ ...base, scriptName: 'str-p2', placement: ['2' as unknown as number] }],
      'card1',
    )
    expect(rules).toHaveLength(1)
    expect(rules[0]!.scopes).toEqual(['output'])
    expect(rules[0]!.timing).toEqual(['render'])
    expect(rules[0]!.roles).toEqual(['assistant'])
    expect(rules[0]!.enabled).toBe(true)
  })

  it('markdownOnly 覆盖为仅 output/render，作用楼层仍随 placement', () => {
    const rules = compileCardRegexScripts([{ ...base, placement: [1, 5], markdownOnly: true }], 'c')
    expect(rules).toHaveLength(1)
    expect(rules[0]!.scopes).toEqual(['output'])
    expect(rules[0]!.timing).toEqual(['render'])
    expect(rules[0]!.roles).toEqual(['user'])
  })

  it('对齐 ST：placement:[1] + markdownOnly 是用户楼层显示美化，不改写 AI 回复', () => {
    // 社区卡常见的用户气泡包裹正则；旧实现把 roles 改成 assistant，每条回复都被整段包裹。
    const wrap = { ...base, findRegex: '/^([\\s\\S]*)$/', replaceString: '<div class="user-bubble">$1</div>' }
    for (const source of ['card', 'preset'] as const) {
      const rules = source === 'card'
        ? compileCardRegexScripts([{ ...wrap, placement: [1], markdownOnly: true }], 'c')
        : compilePresetRegexScripts([{ ...wrap, placement: [1], markdownOnly: true }], 'p')
      expect(rules[0]!.roles).toEqual(['user'])
      expect(applyRegexRules('cat', rules, { scope: 'output', timing: 'render' }, CTX).text).toBe('cat')
      expect(applyRegexToMessages([{ role: 'assistant', content: 'cat' }], rules, { scope: 'output', timing: 'render' }, CTX)
        .messages[0]!.content).toBe('cat')
    }
  })

  it('对齐 ST：仅世界书 placement 的 markdownOnly 不作用于任何气泡', () => {
    expect(compileCardRegexScripts([{ ...base, placement: [5], markdownOnly: true }], 'c')).toEqual([])
    const both = compilePresetRegexScripts([{ ...base, placement: [5], markdownOnly: true, promptOnly: true }], 'p')
    expect(both[0]!.scopes).toEqual(['prompt'])
    expect(applyRegexRules('cat', both, { scope: 'output', timing: 'render' }, CTX).text).toBe('cat')
  })

  it('placement:[1,2] + markdownOnly 仍改写 AI 回复显示', () => {
    const rules = compileCardRegexScripts([{ ...base, placement: [1, 2], markdownOnly: true }], 'c')
    expect(applyRegexRules('cat', rules, { scope: 'output', timing: 'render' }, CTX).text).toBe('dog')
  })

  it('promptOnly 覆盖为 prompt 作用域（assemble + send）', () => {
    const rules = compileCardRegexScripts([{ ...base, placement: [2], promptOnly: true }], 'c')
    expect(rules).toHaveLength(1)
    expect(rules[0]!.scopes).toEqual(['prompt'])
    expect(rules[0]!.timing).toEqual(['assemble', 'send'])
  })

  it('缺省 placement [2] 为展示规则，默认启用', () => {
    const rules = compileCardRegexScripts([base], 'c')
    expect(rules).toHaveLength(1)
    expect(rules[0]!.enabled).toBe(true)
    expect(rules[0]!.scopes).toEqual(['output'])
  })

  it('prompt/input 规则默认关闭；卡内 disabled 的展示规则也关闭', () => {
    const prompt = compileCardRegexScripts([{ findRegex: 'a', replaceString: 'b', placement: [5] }], 'c')
    expect(prompt[0]!.enabled).toBe(false)
    const off = compileCardRegexScripts([{ findRegex: 'a', replaceString: 'b', placement: [2], disabled: true }], 'c')
    expect(off[0]!.enabled).toBe(false)
  })

  it('卡内 markdownOnly+promptOnly 仍启用展示向，不把封面正则整条关掉', () => {
    const rules = compileCardRegexScripts(
      [{ findRegex: '<widget>', replaceString: '<style></style><div>ui</div>', placement: [2], markdownOnly: true, promptOnly: true }],
      'c',
    )
    expect(rules).toHaveLength(1)
    expect(rules[0]!.enabled).toBe(true)
    expect(rules[0]!.scopes).toEqual(['output'])
    expect(rules[0]!.timing).toEqual(['render'])
  })

  it('卡内 placement 同时含输入和输出时只启用展示向', () => {
    const rules = compileCardRegexScripts([{ findRegex: 'a', replaceString: 'b', placement: [1, 2] }], 'c')
    expect(rules[0]!.enabled).toBe(true)
    expect(rules[0]!.scopes).toEqual(['output'])
    expect(rules[0]!.timing).toEqual(['render'])
    expect(rules[0]!.roles).toEqual(['user', 'assistant'])
    expect(applyRegexRules('a', rules, { scope: 'output', timing: 'render' }, CTX).text).toBe('b')
  })

  it('substituteRegex 按 ST 的 Number() 口径：0/1/2 保留，旧版布尔 true/false 为 1/0，缺省与未知值不代入', () => {
    const legacy = (value: unknown) => ({ ...base, substituteRegex: value as number })
    const rules = compileCardRegexScripts(
      [
        { ...base, scriptName: 's0', substituteRegex: 0 },
        { ...base, scriptName: 's2', substituteRegex: 2 },
        { ...base, scriptName: 's1', substituteRegex: 1 },
        { ...base, scriptName: 's9', substituteRegex: 9 },
        { ...base, scriptName: 'sd' },
        legacy(true), legacy(false), legacy('2'),
      ],
      'c',
    )
    expect(rules.map((r) => r.substituteRegex)).toEqual([0, 2, 1, 0, 0, 1, 0, 2])
  })

  it('substituteRegex=false 的旧脚本不把 <char> 标签模式替换成角色名', () => {
    const [rule] = compileCardRegexScripts([{ findRegex: '/<char>(.*?)<\\/char>/g', replaceString: '[$1]', placement: [2], substituteRegex: false as unknown as number }], 'c')
    const res = applyRegexRules('<char>状态</char>', [rule!], { scope: 'output', timing: 'render' }, { char: 'Alice', user: 'Bob' })
    expect(res.text).toBe('[状态]')
  })

  it('空 findRegex 的脚本被跳过；id/名称/深度按缺省填充', () => {
    const rules = compileCardRegexScripts([{ replaceString: 'x' }, { ...base, minDepth: 1, maxDepth: 3 }], 'c9')
    expect(rules).toHaveLength(1)
    expect(rules[0]!.id).toBe('card:c9:regex:1')
    expect(rules[0]!.minDepth).toBe(1)
    expect(rules[0]!.maxDepth).toBe(3)
    expect(rules[0]!.source).toBe('card')
  })
})

describe('compilePresetRegexScripts', () => {
  const wrap: CardRegexScript = {
    id: 'wrap-1',
    scriptName: '包裹最新指示',
    findRegex: '^([\\s\\S]*)$',
    replaceString: '<最新互动>\n$1\n</最新互动>',
    placement: [1],
    disabled: false,
    markdownOnly: false,
    promptOnly: true,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: 1,
  }

  it('promptOnly + placement 1：入模、仅 user、跟 disabled 启用', () => {
    const rules = compilePresetRegexScripts([wrap], 'xiajin')
    expect(rules).toHaveLength(1)
    expect(rules[0]!.enabled).toBe(true)
    expect(rules[0]!.source).toBe('preset')
    expect(rules[0]!.id).toBe('wrap-1')
    expect(rules[0]!.scopes).toEqual(['prompt'])
    expect(rules[0]!.timing).toEqual(['assemble', 'send'])
    expect(rules[0]!.roles).toEqual(['user'])
    expect(rules[0]!.maxDepth).toBe(1)
  })

  it('disabled: true 的预设正则保持关闭', () => {
    const rules = compilePresetRegexScripts([{ ...wrap, disabled: true }], 'p')
    expect(rules[0]!.enabled).toBe(false)
  })

  it('markdownOnly 与 promptOnly 同时勾选 → 展示 + 入模', () => {
    const rules = compilePresetRegexScripts(
      [{ findRegex: '突然', replaceString: '', placement: [2], markdownOnly: true, promptOnly: true }],
      'p',
    )
    expect(rules[0]!.enabled).toBe(true)
    expect(rules[0]!.scopes.sort()).toEqual(['output', 'prompt'])
    expect(rules[0]!.timing.sort()).toEqual(['assemble', 'render', 'send'])
    expect(rules[0]!.roles).toEqual(['assistant'])
  })
})

describe('消息角色过滤', () => {
  const messages: ChatMessage[] = [
    { role: 'user', content: 'cat' },
    { role: 'assistant', content: 'cat' },
    { role: 'user', content: 'cat' },
  ]

  it('roles: user 不改 assistant', () => {
    const res = applyRegexToMessages(
      messages,
      [makeRule({ id: 'r', find: 'cat', replace: 'dog', roles: ['user'] })],
      FILTER,
      CTX,
    )
    expect(res.messages.map((m) => m.content)).toEqual(['dog', 'cat', 'dog'])
  })

  it('input 作用域跳过 assistant 消息', () => {
    const res = applyRegexToMessages(
      messages,
      [makeRule({ id: 'r', find: 'cat', replace: 'dog', scopes: ['input'], timing: ['send'] })],
      { scope: 'input', timing: 'send' },
      CTX,
    )
    expect(res.messages.map((m) => m.content)).toEqual(['dog', 'cat', 'dog'])
  })
})

describe('splitRenderedHtml', () => {
  it('抽出 ```text 围栏里的完整 HTML', () => {
    const { html } = splitRenderedHtml('```text\n<!DOCTYPE html>\n<html><body>封面</body></html>\n```')
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('封面')
  })

  it('普通开场白返回 null', () => {
    expect(splitRenderedHtml('你好，旅人。')).toEqual({ html: null, rest: '你好，旅人。' })
  })

  it('无 doctype 的 style+div 小部件也抽进 html', () => {
    const { html } = splitRenderedHtml('<style>.x{color:red}</style><div class="x">封面</div>')
    expect(html).toContain('<style>')
    expect(html).toContain('封面')
  })

  it('```html 围栏里无 doctype 的片段也抽出', () => {
    const { html } = splitRenderedHtml('```html\n<style>.a{}</style><div>player</div>\n```\n后面正文')
    expect(html).toContain('<style>')
    expect(html).toContain('player')
  })

  it('围栏 HTML 后面的正文留在 rest', () => {
    const split = splitRenderedHtml(
      '```html\n<!DOCTYPE html>\n<html><body>player</body></html>\n```\n<!--meta: 0,4-->\n后面还有正文',
    )
    expect(split.html).toContain('<!DOCTYPE html>')
    expect(split.html).toContain('player')
    expect(split.rest).toContain('后面还有正文')
    expect(split.rest).toContain('<!--meta: 0,4-->')
    expect(split.rest).not.toContain('<!DOCTYPE')
  })

  it('无围栏时 </html> 之后的正文留在 rest', () => {
    const split = splitRenderedHtml('<!DOCTYPE html><html><body>ui</body></html>\n正文还在')
    expect(split.html).toContain('<body>ui</body>')
    expect(split.rest).toBe('正文还在')
  })

  it('协议标签在 HTML 小部件之前时进 rest，不挡抽取', () => {
    const split = splitRenderedHtml('<customize_HCI><now_plot><style>.w{}</style><div class="w">world</div>')
    expect(split.html).toContain('<style>')
    expect(split.html).toContain('world')
    expect(split.rest).toContain('customize_HCI')
  })

  it('小部件后面的正文拆进 rest', () => {
    const split = splitRenderedHtml('<style>.x{}</style><div class="x">ui</div>\n可见正文')
    expect(split.html).toContain('<style>')
    expect(split.html).not.toContain('可见正文')
    expect(split.rest).toBe('可见正文')
  })

  it('整页封面没有 rest', () => {
    const split = splitRenderedHtml('<!DOCTYPE html><html><body>封面</body></html>')
    expect(split.html).toContain('封面')
    expect(split.rest).toBe('')
  })

  it('标记被正则换成 HTML 后正文仍可拆出', () => {
    const rendered = applyRegexRules(
      '<widget>\n<!--meta: 0,4-->\n后面还有正文',
      [
        makeRule({
          id: 'player',
          find: '<widget>',
          replace: '```html\n<!DOCTYPE html>\n<html><body>WIDGET</body></html>\n```\n',
          scopes: ['output'],
          timing: ['render'],
        }),
      ],
      { scope: 'output', timing: 'render' },
      CTX,
    )
    const split = splitRenderedHtml(rendered.text)
    expect(split.html).toContain('WIDGET')
    expect(split.rest).toContain('后面还有正文')
    expect(split.rest).not.toContain('WIDGET')
  })

  it('连续两段围栏 HTML 都能抽出，正文不进第一段', () => {
    const split = collectRenderedHtml(
      '```html\n<!DOCTYPE html>\n<html><body>cover</body></html>\n```\n```html\n<!DOCTYPE html>\n<html><body>player</body></html>\n```\n正文',
    )
    expect(split.htmls).toHaveLength(2)
    expect(split.htmls[0]).toContain('cover')
    expect(split.htmls[1]).toContain('player')
    expect(split.rest).toBe('正文')
  })

  it('stripLeadingHtmlQuote 线性剥离引用前缀，海量前导引用行不回溯且保留正文引用', () => {
    const quoted = '> 前文引用\n>\n> <div class="card">状态</div>\n后文'
    expect(splitRenderedHtml(quoted)).toEqual({
      html: '<div class="card">状态</div>',
      rest: '> 前文引用\n后文',
    })

    const t0 = performance.now()
    const stress = `${' >\n'.repeat(20000)}> <div class="card">ok</div>`
    const res = splitRenderedHtml(stress)
    expect(res).toEqual({ html: '<div class="card">ok</div>', rest: '' })
    expect(performance.now() - t0).toBeLessThan(500)
  })

  it('splitRenderedHtml 正确处理列表 4 空格续行折叠块、无语言示例围栏与闭卡内 Tier 2 伪标签', () => {
    const listFold = '- 列表项\n\n    <details><summary>子折叠</summary>\n    正文\n    </details>\n\n后续正文'
    expect(splitRenderedHtml(listFold)).toEqual({
      html: '<details><summary>子折叠</summary>\n    正文\n    </details>',
      rest: '- 列表项\n后续正文',
    })

    const exampleFence = '```text\n<details><summary>标题</summary>\n内容\n</details>\n上面是折叠块语法示例\n```'
    expect(splitRenderedHtml(exampleFence)).toEqual({ html: null, rest: exampleFence })

    const styleGuideFold = '<details><summary>档案</summary>\n<Style Guide>\n说明\n</Style Guide>\n</details>'
    expect(splitRenderedHtml(`${styleGuideFold}\n\n后续正文`)).toEqual({
      html: styleGuideFold,
      rest: '后续正文',
    })
  })
})


/** 审查修复回归：trim 与非 trim 路径都把宏美元符号视为字面值。 */
describe('审查修复回归：正则宏值', () => {
  it.each(['Cash$1', '$<name>', 'Cash$$Money', '$0/$9', '$$1'])('保留宏值 %s，单文本与历史路径一致', user => {
    const rule = makeRule({ id: 'review-trim', find: '/(?<name>foo)/g', replace: '{{user}}:$1:$<name>:{{match}}' })
    const context = { char: '角色', user }
    const expected = `${user}:foo:foo:foo`
    const plain = run('foo', [rule], context)
    const trimmed = { ...rule, trimStrings: ['#'] }
    expect(plain.text).toBe(expected)
    const single = run('foo', [trimmed], context)
    const history = applyRegexToMessages([{ role: 'assistant', content: 'foo' }], [trimmed], FILTER, context)
    expect(single.errors).toEqual([]); expect(history.errors).toEqual([])
    expect(single.text).toBe(expected); expect(history.messages[0]?.content).toBe(expected)
  })
  it('显式 $$1 是字面量，捕获组仍按 trim 规则过滤', () => {
    const rule = makeRule({ id: 'review-escape', find: '/(f#oo)/g', replace: '$$1:$1', trimStrings: ['#'] })
    expect(run('f#oo', [rule]).text).toBe('$1:foo')
    const unknowns: string[] = []
    const onUnknown = (name: string) => { unknowns.push(name) }
    const context: MacroContext = { char: '角色', user: 'Alice', onUnknown }
    const literalMatchContext: MacroContext = { char: '角色', user: '字面{{match}}' }
    const plainRule = makeRule({ id: 'dollar-match', find: '/(\\d+)/g', replace: '{{user}}={{match}}=>${{match}}' })
    const trimRule = { ...plainRule, trimStrings: ['0'] }
    expect(run('100', [plainRule], context).text).toBe('Alice=100=>$100')
    expect(run('100', [trimRule], context).text).toBe('Alice=1=>$1')
    expect(run('100', [plainRule], literalMatchContext).text).toBe('字面{{match}}=100=>$100')
    expect(run('100', [trimRule], literalMatchContext).text).toBe('字面{{match}}=1=>$1')
    expect(applyRegexToMessages([{ role: 'assistant', content: '100' }], [plainRule], FILTER, literalMatchContext).messages[0]?.content)
      .toBe('字面{{match}}=100=>$100')
    expect(applyRegexToMessages([{ role: 'assistant', content: '100' }], [trimRule], FILTER, literalMatchContext).messages[0]?.content)
      .toBe('字面{{match}}=1=>$1')
    expect(unknowns).toEqual([])
    const matchDigitRule = makeRule({ find: '/foo/g', replace: '{{match}}1', trimStrings: ['o'] })
    expect(run('foo', [matchDigitRule], literalMatchContext).text).toBe('f1')
    expect(applyRegexToMessages([{ role: 'assistant', content: 'foo' }], [matchDigitRule], FILTER, literalMatchContext).messages[0]?.content).toBe('f1')
  })

  it('replace 含 {{match}} 时避开 readonlyStatData 中的私用区占位符，且无有效规则时保留原消息并汇报错误', () => {
    const statCtx: MacroContext = {
      char: 'Alice',
      user: 'Bob',
      readonlyStatData: { icon: '\uE000tavernMatch0\uE001' },
    }
    const rule = makeRule({ id: 'mvu-match', find: '/cat/g', replace: '[{{match}}|{{getvar::stat_data.icon}}]' })
    expect(run('cat', [rule], statCtx).text).toBe('[cat|\uE000tavernMatch0\uE001]')

    const badRule = makeRule({ id: 'bad-re', find: '/[unclosed/', replace: 'x' })
    const res = applyRegexToMessages([{ role: 'user', content: 'hello' }], [badRule], FILTER, statCtx)
    expect(res.messages).toEqual([{ role: 'user', content: 'hello' }])
    expect(res.applied).toEqual([])
    expect(res.errors).toHaveLength(1)
    expect(res.errors[0]?.ruleId).toBe('bad-re')
  })

  it('output/render 单文本与批量展示正则在提供 depth 时遵守 minDepth/maxDepth，未提供时保持兼容', () => {
    const hideOld = makeRule({
      id: 'hide-old',
      find: '/<status>[\\s\\S]*?<\\/status>/g',
      replace: '',
      scopes: ['output'],
      timing: ['render'],
      minDepth: 1,
      maxDepth: null,
    })
    const showLatest = makeRule({
      id: 'show-latest',
      find: '/<status>([\\s\\S]*?)<\\/status>/g',
      replace: '<div class="st">$1</div>',
      scopes: ['output'],
      timing: ['render'],
      minDepth: 0,
      maxDepth: 0,
    })
    const input = '正文\n<status>HP 100</status>'
    // depth=0（最新楼层）：跳过 hide-old，命中 show-latest。
    expect(applyRegexRules(input, [hideOld, showLatest], { scope: 'output', timing: 'render', depth: 0 }, CTX)).toEqual({
      text: '正文\n<div class="st">HP 100</div>',
      applied: ['show-latest'],
      errors: [],
    })
    // depth=2（历史楼层）：命中 hide-old，跳过 show-latest。
    expect(applyRegexRules(input, [hideOld, showLatest], { scope: 'output', timing: 'render', depth: 2 }, CTX)).toEqual({
      text: '正文\n',
      applied: ['hide-old'],
      errors: [],
    })
    // 负数 minDepth/maxDepth 按不限处理；不传 depth 时维持原有无过滤语义。
    const unlimited = makeRule({ id: 'neg', find: 'cat', replace: 'dog', scopes: ['output'], timing: ['render'], minDepth: -1, maxDepth: -1 })
    expect(applyRegexRules('cat', [unlimited], { scope: 'output', timing: 'render', depth: 5 }, CTX).text).toBe('dog')
    expect(applyRegexRules(input, [showLatest], { scope: 'output', timing: 'render' }, CTX).text).toBe('正文\n<div class="st">HP 100</div>')
  })
})
