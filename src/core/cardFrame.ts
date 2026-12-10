/**
 * 交互卡 iframe srcDoc 组装：CSP + SillyTavern / JS-Slash-Runner 窄桥脚本 +
 * 内存版 localStorage/sessionStorage shim（opaque origin 下原生访问会抛 SecurityError）。
 * 卡内 JS 不能碰主窗口；通过枚举业务消息切换开场白或提交当前剧情变量。
 */
import { installCardVariables, type CardVariableLabels } from './cardVariables.js'
import { installCardEvents } from './cardEvents.js'
import { installCardHelper, type CardHelperContext, type CardHelperLabels } from './cardHelper.js'
import { CARD_LIBRARIES } from '../../lib/vendor/card-libraries.js'
import { installCardPersistence, type CardPersistenceLabels } from './cardPersistence.js'
import type { HelperSnapshot } from './helperRuntime.js'
import {createHelperWorldbookSettingsCodec} from './helperWorldbookSettings.js'
import {installCardDisplay} from './cardDisplay.js'
import {installCardLegacyChat} from './cardLegacyChat.js'
import {installCardMvuRunner} from './cardMvuRunner.js'
import {createHelperMvuInitialData} from './helperMvuInitial.js'
import {installCardMvu} from './cardMvu.js'
import {createHelperMvuCommandCodec} from './helperMvuCommands.js'
import {markdownCodeScanner} from './markdownCode.js'
import {installCardChatEdits} from './cardChatEdits.js'
import {parseHelperSwipesCore} from './helperSwipes.js'
import {normalizeHelperMessageInputsCore} from './helperMessageInputs.js'
import {parseHelperMessageEditsCore} from './helperChatEdits.js'
import {installCardWorldbook} from './cardWorldbook.js'
import {installCardLorebook} from './cardLorebook.js'
import {createHelperLorebookCodec} from './helperLorebook.js'
import type {HelperWorldbookContext} from './helperWorldbook.js'
import { installCardScriptLibraries } from './cardScriptLibraries.js'
import { helperJson,helperRecord } from './helperRuntime.js'
import { parseHelperScriptTreesCore,type HelperScriptContext } from './helperScripts.js'
import { installCardScript,type CardScriptContext } from './cardScript.js'
import { isFullHtmlDocument } from './htmlFragment.js'
import { buildCardCustomCssTag } from './cardCss.js'
import { escapeScriptJson } from './scriptJson.js'

export const CARD_BRIDGE_SOURCE = 'dsh-tavern-card'

let cardLibraryTagCache: string | undefined
function getCardLibraryTag(): string {
  if (cardLibraryTagCache !== undefined) return cardLibraryTagCache
  const safe = /<\/script/i.test(CARD_LIBRARIES) ? CARD_LIBRARIES.replace(/<\/script/gi, '<\\/script') : CARD_LIBRARIES
  return (cardLibraryTagCache = `<script data-dsh-tavern-libraries>${safe}</script>`)
}

// 桥接安装函数在进程内恒定：首次构建交互卡时才执行一次 Function.toString() 并缓存，避免冷启动及每个历史卡面重复序列化。
let bridgeSrcCache: {
  helperRecord: string; helperJson: string; installEvents: string; installPersistence: string
  installVariables: string; installHelper: string; installMvu: string; createMvuCodec: string
  markdownScanner: string; installMvuRunner: string; createMvuInitial: string; parseScriptTrees: string
  installScriptLibs: string; installWorldbook: string; createWbSettingsCodec: string; installLorebook: string
  createLorebookCodec: string; parseSwipes: string; parseMsgEdits: string; normalizeMsgInputs: string
  installChatEdits: string; installDisplay: string; installLegacyChat: string; installCardScript: string
  wrapDoc: string; hasShell: string
} | undefined

function getBridgeSources() {
  return (bridgeSrcCache ??= {
    helperRecord: helperRecord.toString(),
    helperJson: helperJson.toString(),
    installEvents: installCardEvents.toString(),
    installPersistence: installCardPersistence.toString(),
    installVariables: installCardVariables.toString(),
    installHelper: installCardHelper.toString(),
    installMvu: installCardMvu.toString(),
    createMvuCodec: createHelperMvuCommandCodec.toString(),
    markdownScanner: markdownCodeScanner.toString(),
    installMvuRunner: installCardMvuRunner.toString(),
    createMvuInitial: createHelperMvuInitialData.toString(),
    parseScriptTrees: parseHelperScriptTreesCore.toString(),
    installScriptLibs: installCardScriptLibraries.toString(),
    installWorldbook: installCardWorldbook.toString(),
    createWbSettingsCodec: createHelperWorldbookSettingsCodec.toString(),
    installLorebook: installCardLorebook.toString(),
    createLorebookCodec: createHelperLorebookCodec.toString(),
    parseSwipes: parseHelperSwipesCore.toString(),
    parseMsgEdits: parseHelperMessageEditsCore.toString(),
    normalizeMsgInputs: normalizeHelperMessageInputsCore.toString(),
    installChatEdits: installCardChatEdits.toString(),
    installDisplay: installCardDisplay.toString(),
    installLegacyChat: installCardLegacyChat.toString(),
    installCardScript: installCardScript.toString(),
    wrapDoc: wrapCardDocument.toString(),
    hasShell: hasCardDocumentShell.toString(),
  })
}

export interface CardFrameOptions {
  /** 开场白变体（0 = first_mes）。供 getChatMessages / swipe_id 使用。 */
  greetings: string[]
  greetingIndex: number
  colorScheme?: 'light' | 'dark'
  variableLabels?: CardVariableLabels
  variableStyles?: string
  helperContext?: CardHelperContext
  helperLabels?: CardHelperLabels
  helperSnapshot?: HelperSnapshot
  mvuRunner?:boolean
  scriptContext?: CardScriptContext
  scriptLibraries?:HelperScriptContext
  worldbooks?:HelperWorldbookContext
  scriptLibraryLabels?:CardPersistenceLabels
  persistenceLabels?: CardPersistenceLabels
  /** 角色卡前端自定义 CSS（仅注入沙箱 iframe `<head>`，绝不进入模型提示词）。 */
  customCss?: string
  /**
   * 额外信任的主机：放宽 connect-src 与 script-src（img/font/style 已默认放行 https）。
   * 空数组 = 脚本不能 fetch/XHR，也不能加载外部脚本；`*` = 全部放行。
   */
  connectHosts?: string[]
}

/**
 * \u957f\u5386\u53f2\u91cc\u6bcf\u4e2a\u5361\u9762\u90fd\u5185\u5d4c\u540c\u4e00\u4efd\u5386\u53f2\u5feb\u7167\u3001\u811a\u672c\u5e93\u4e0e\u4e16\u754c\u4e66\uff1b\u6279\u91cf\u5c55\u793a\u8ba9\u5b83\u4eec\u5171\u7528\u540c\u4e00\u5bf9\u8c61\uff0c
 * \u8fd9\u91cc\u6309\u5bf9\u8c61\u8eab\u4efd\u7f13\u5b58\u8f6c\u4e49\u540e\u7684 JSON\uff0cN \u4e2a\u5361\u9762\u53ea\u5e8f\u5217\u5316\u4e00\u6b21\u3002\u7f13\u5b58\u524d\u63d0\u662f\u8fd9\u4e9b\u5c55\u793a\u5feb\u7167
 * \u521b\u5efa\u540e\u4e0d\u518d\u539f\u5730\u4fee\u6539\uff08\u5ba2\u6237\u7aef\u53ea\u8bfb\uff0c\u5237\u65b0\u603b\u662f\u6362\u65b0\u5bf9\u8c61\uff09\u3002
 */
const scriptJsonCache = new WeakMap<object, string>()
function cachedScriptJson(value: object, encode: () => string): string {
  let json = scriptJsonCache.get(value)
  if (json === undefined) { json = encode(); scriptJsonCache.set(value, json) }
  return json
}

/** \u9875\u96c6\u5408\u53ea\u6709\u5f53\u524d\u9875\u4e14\u4e0e\u6d88\u606f\u672c\u8eab\u4e00\u81f4\uff1aiframe \u5185\u53ef\u7531\u6d88\u606f\u5b57\u6bb5\u539f\u6837\u91cd\u5efa\u3002 */
function isDefaultSwipe(message: HelperSnapshot['messages'][number]): boolean {
  const swipe = message.swipe, page = swipe?.pages[0]
  if (!swipe || !page || swipe.active !== 0 || swipe.pages.length !== 1 || Object.keys(swipe).join() !== 'active,pages' || Object.keys(page).join() !== 'message,data,extra') return false
  if (page.message !== message.message) return false
  const same = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right)
  return same(page.data, message.data) && same(page.extra, message.extra)
}

/**
 * \u5feb\u7167\u7684\u811a\u672c\u5185\u5d4c\u5f62\u5f0f\uff1a\u9ed8\u8ba4\u9875\u96c6\u5408\u4e0d\u518d\u628a\u6b63\u6587\u548c\u53d8\u91cf\u5404\u5199\u4e00\u904d\uff0c\u6539\u8bb0 swipeDefaults \u4e0b\u6807\uff0c
 * \u7531\u6865\u63a5\u811a\u672c\u5728\u4efb\u4f55\u5361\u9762\u4ee3\u7801\u8fd0\u884c\u524d\u8fd8\u539f\u6210\u4e0e\u539f\u5feb\u7167\u9010\u5b57\u6bb5\u76f8\u540c\u7684\u72ec\u7acb\u526f\u672c\u3002
 */
function snapshotScriptJson(input: HelperSnapshot): string {
  // 与 JSON.stringify 同口径：先取 toJSON 结果，跳过 undefined、函数与 symbol 字段。
  const custom = (input as { toJSON?: unknown }).toJSON
  const snapshot = typeof custom === 'function' ? (custom.call(input) as HelperSnapshot) : input
  const fields = Object.entries(snapshot).filter(([, value]) => value !== undefined && typeof value !== 'function' && typeof value !== 'symbol').map(([key, value]) => {
    if (key === 'messages' && Array.isArray(value)) {
      return '"messages":' + cachedScriptJson(snapshot.messages, () => {
        const defaults: number[] = []
        const messages = snapshot.messages.map((message, index) => {
          if (!isDefaultSwipe(message)) return message
          defaults.push(index)
          const { swipe: _swipe, ...rest } = message
          return rest
        })
        return escapeScriptJson(messages) + ',"swipeDefaults":' + escapeScriptJson(defaults)
      })
    }
    if (key === 'scopes' && value && typeof value === 'object') return '"scopes":' + cachedScriptJson(snapshot.scopes, () => escapeScriptJson(snapshot.scopes))
    return escapeScriptJson(key) + ':' + escapeScriptJson(value)
  })
  return '{' + fields.join(',') + '}'
}

// 白名单条目的合法形态：主机名[:端口]，或带 https?:// 前缀。含引号/空白等字符的条目会
// 截断 meta content 属性注入 HTML、或让整条 CSP 失效，一律丢弃。
const CSP_HOST_RE = /^(?:https?:\/\/)?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/i

function cspContent(connectHosts: string[]): string {
  const raw = connectHosts.map((h) => h.trim()).filter((h) => h === '*' || CSP_HOST_RE.test(h))
  // `*` = 全部放行（一劳永逸开关）：connect-src/script-src 放开到 https/http。
  // iframe 无 allow-same-origin（opaque origin），卡内脚本仍够不到主窗口。
  const allowAll = raw.includes('*')
  const hosts = raw.filter((h) => h !== '*').map((h) => (h.includes('://') ? h : `https://${h}`))
  const connect = allowAll ? 'https: http:' : hosts.length > 0 ? hosts.join(' ') : "'none'"
  // 白名单主机同时进 script-src：有的封面会 fetch 外部 HTML 再 document.write，
  // 拉回的页面常带 <script src>，只放行 connect-src 仍然跑不起来。
  // Vue 等模板编译器依赖 Function；仅在 opaque-origin 沙箱内允许动态编译，
  // 不改变外部主机白名单、connect-src 或主页面权限。
  const localScript = "'unsafe-inline' 'unsafe-eval'"
  const script = allowAll ? `${localScript} https: http:` : [localScript, ...hosts].join(' ')
  return [
    "default-src 'none'",
    `script-src ${script}`,
    "style-src 'unsafe-inline' https:",
    'img-src https: http: data: blob:',
    'font-src https: http: data:',
    'media-src https: http: data: blob:',
    `connect-src ${connect}`,
  ].join('; ')
}

/** SillyTavern / tavernhelper 常用入口的 stub；卡内按钮经 postMessage 请求 swipeGreeting。 */
export function tavernCardBridgeScript(options: Omit<CardFrameOptions, 'connectHosts'>): string {
  // 小字段照常序列化（缺省字段同样省略），只把可缓存的大快照拼接进去；source 恒在，对象不为空。
  const src = getBridgeSources()
  const initialColorScheme = options.colorScheme === 'light' || options.colorScheme === 'dark' ? options.colorScheme : 'light dark'
  const head = escapeScriptJson({ greetings: options.greetings, greetingIndex: options.greetingIndex, source: CARD_BRIDGE_SOURCE })
  const payload = options.helperSnapshot ? head.slice(0, -1) + ',"helperSnapshot":' + snapshotScriptJson(options.helperSnapshot) + '}' : head
  return `<script data-dsh-tavern-bridge>
(function () {
  if (typeof window.__dshTavernBridgeCleanup === 'function') window.__dshTavernBridgeCleanup();
  // 沙箱无 allow-same-origin（opaque origin）：访问 localStorage/sessionStorage 会抛
  // SecurityError。依赖存储的封面脚本在启动时就会整页崩成空白。
  // 装内存版 shim——挂在 window 上，document.write 重写文档后依然生效；刷新即失，不落盘。
  function memStorage() {
    var map = {};
    return {
      getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null; },
      setItem: function (k, v) { map[String(k)] = String(v); },
      removeItem: function (k) { delete map[String(k)]; },
      clear: function () { map = {}; },
      key: function (i) { var ks = Object.keys(map); return i >= 0 && i < ks.length ? ks[i] : null; },
      get length() { return Object.keys(map).length; }
    };
  }
  // 局域网 http 打开宿主时 iframe 也不是安全上下文，crypto.randomUUID 不存在；桥接代码与卡片脚本
  // 都会调用它。getRandomValues 不受限制，用它补一个 v4 实现。
  (function () {
    var c = window.crypto;
    if (!c || typeof c.randomUUID === 'function' || typeof c.getRandomValues !== 'function') return;
    try {
      Object.defineProperty(c, 'randomUUID', { configurable: true, writable: true, value: function () {
        var b = c.getRandomValues(new Uint8Array(16)), h = '';
        b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
        for (var i = 0; i < 16; i++) h += (b[i] + 256).toString(16).slice(1);
        return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
      } });
    } catch (e) {}
  })();
  function shimStorage(name) {
    try {
      var nativeStore = window[name];
      nativeStore.getItem('__dsh_tavern_probe__');
    } catch (e) {
      try {
        Object.defineProperty(window, name, { configurable: true, enumerable: true, value: memStorage() });
      } catch (e2) {}
    }
  }
  shimStorage('localStorage');
  shimStorage('sessionStorage');
  var cfg = ${payload};
  // 还原内嵌时省去的默认页集合：每页数据是独立副本，与逐字段内嵌的旧快照行为一致。
  (function (snapshot) {
    if (!snapshot || !snapshot.swipeDefaults) return;
    var list = snapshot.swipeDefaults;
    delete snapshot.swipeDefaults;
    for (var i = 0; i < list.length; i++) {
      var m = snapshot.messages[list[i]];
      if (m) m.swipe = { active: 0, pages: [{ message: m.message, data: JSON.parse(JSON.stringify(m.data)), extra: JSON.parse(JSON.stringify(m.extra)) }] };
    }
  })(cfg.helperSnapshot);
  // 先固定本次运行时，所有业务桥随后捕获它；document.write 重建后旧异步任务不能认领新身份。
  var HELPER_MAX_BYTES = 1024 * 1024, helperRecord = (${src.helperRecord}), helperJson = (${src.helperJson});
  var cleanupEvents = (${src.installEvents})(Boolean(cfg.helperSnapshot));
  var runtimeId = window.__dshTavernEventRuntimeId;
  var cleanupPersistence = ${options.helperSnapshot ? `(${src.installPersistence})(cfg.helperSnapshot,cfg.source,${escapeScriptJson(options.persistenceLabels ?? {saving:'Saving story variables…',saved:'Story variables saved',failed:'Story variable save failed; keep a backup and refresh'})})` : 'function () {}'};
  (${src.installVariables})(${escapeScriptJson(options.variableLabels ?? {
    title: 'Card variables / backup', note: options.helperSnapshot ? 'Variables save to this story. Wait for the saved status before leaving; keep a backup if saving fails. Restoring also updates story variables.' : 'Card variables stay in this preview only. Copy a backup before leaving or refreshing.',
    backup: 'Select backup text', text: 'Card variable backup',
  })}, ${escapeScriptJson(options.variableStyles ?? '')}, cfg.helperSnapshot ? cfg.helperSnapshot.currentMessageId : ${escapeScriptJson(options.helperContext?.messageId ?? 0)}, cfg.helperSnapshot ? cfg.helperSnapshot.messages.length : undefined);
  var hostScheme = window.__dshTavernColorScheme;
  var colorSchemeFromHost = hostScheme === 'light' || hostScheme === 'dark' || hostScheme === 'light dark';
  var currentColorScheme = colorSchemeFromHost ? hostScheme : ${escapeScriptJson(initialColorScheme)};
  function findColorSchemeMeta() {
    if (!document.querySelector) return null;
    return document.querySelector('meta[data-dsh-tavern-color-scheme]') || document.querySelector('meta[name="color-scheme"]');
  }
  function tagColorSchemeMeta(node) {
    if (node && typeof node.setAttribute === 'function') node.setAttribute('data-dsh-tavern-color-scheme', '');
  }
  function readColorSchemeMeta() {
    var node = findColorSchemeMeta();
    tagColorSchemeMeta(node);
    if (!colorSchemeFromHost && node && (node.content === 'light' || node.content === 'dark')) {
      currentColorScheme = node.content;
    }
  }
  function applyColorScheme(scheme, allowCreate) {
    if (scheme !== 'light' && scheme !== 'dark' && scheme !== 'light dark') return;
    colorSchemeFromHost = true;
    currentColorScheme = scheme;
    window.__dshTavernColorScheme = scheme;
    var node = findColorSchemeMeta();
    if (node) {
      tagColorSchemeMeta(node);
      node.content = scheme;
    } else if (allowCreate && document.head && typeof document.createElement === 'function') {
      var created = document.createElement('meta');
      created.name = 'color-scheme';
      tagColorSchemeMeta(created);
      created.content = scheme;
      if (typeof document.head.prepend === 'function') document.head.prepend(created);
      else if (typeof document.head.insertBefore === 'function') document.head.insertBefore(created, document.head.firstChild || null);
      else if (typeof document.head.appendChild === 'function') document.head.appendChild(created);
    }
  }
  function syncColorSchemeMeta(allowCreate) {
    if (colorSchemeFromHost) applyColorScheme(currentColorScheme, allowCreate);
    else readColorSchemeMeta();
  }
  function onHostColorScheme(event) {
    var data = event && event.data;
    if (!data || event.source !== parent || data.source !== cfg.source || data.runtimeId !== runtimeId || data.action !== 'setColorScheme') return;
    applyColorScheme(data.colorScheme, true);
  }
  syncColorSchemeMeta(false);
  if (typeof window.addEventListener === 'function') window.addEventListener('message', onHostColorScheme);
  function post(action, extra) {
    var msg = { source: cfg.source, action: action, runtimeId: runtimeId };
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) msg[k] = extra[k];
    try { parent.postMessage(msg, '*'); } catch (e) {}
  }
  var cleanupHelper = (${src.installHelper})(Object.assign(${escapeScriptJson(options.helperContext ?? {})},{snapshot:cfg.helperSnapshot}), cfg.greetings, cfg.greetingIndex, cfg.source,
    ${escapeScriptJson(options.helperLabels ?? { diagnostics: "Card script messages", unsupported: "Not available in this card sandbox" })});
  var cleanupMvu = (${src.installMvu})((${src.createMvuCodec})(helperJson,(${src.markdownScanner})),helperJson);
  var cleanupMvuRunner = ${options.mvuRunner ? `(${src.installMvuRunner})((${src.createMvuInitial}),helperJson)` : 'function(){}'};
  var ro = null, mo = null, timers = [], lastHeight = 0;
  var lastClientHeight = 0, lastClientWidth = 0, viewportGrowStreak = 0, contentTrigger = true, viewportLocked = null;
  var viewportTracked = typeof WeakMap === 'function' ? new WeakMap() : null;
  var heightFrame = null, heightFrameKind = '', heightActive = true;
  var scriptContext=${escapeScriptJson(options.scriptContext??null)};
  var scriptLibraries=${options.scriptLibraries?cachedScriptJson(options.scriptLibraries,()=>escapeScriptJson(options.scriptLibraries)):'null'};
  var cleanupScriptLibraries=${options.scriptLibraries ? `(function(){
    var parseScriptTrees=(${src.parseScriptTrees});
    var normalize=function(input){return parseScriptTrees(input,helperJson,helperRecord);};
    return (${src.installScriptLibs})(scriptLibraries,normalize,helperJson,${escapeScriptJson(options.scriptLibraryLabels??{saving:'Saving script library…',saved:'Script library saved',failed:'Script library save failed; keep your edits and refresh'})});
  })()` : 'function(){}'};
  var worldbooks=${options.worldbooks?cachedScriptJson(options.worldbooks,()=>escapeScriptJson(options.worldbooks)):'null'};
  var cleanupWorldbooks=${options.worldbooks ? `(function(){
    var cleanup=(${src.installWorldbook})(worldbooks,helperJson,(${src.createWbSettingsCodec})(helperJson));
    (${src.installLorebook})(window.TavernHelper,(${src.createLorebookCodec})(helperJson));
    return cleanup;
  })()` : 'function(){}'};
  var cleanupChatEdits=${options.helperSnapshot ? `(function(){
    var parseHelperSwipes=(${src.parseSwipes});
    var parseHelperMessageEdits=(${src.parseMsgEdits});
    var normalizeHelperMessageInputs=(${src.normalizeMsgInputs});
    var cleanup=(${src.installChatEdits})(function(input,lookup){return parseHelperMessageEdits(normalizeHelperMessageInputs(input,lookup,helperJson,parseHelperSwipes),helperJson,parseHelperSwipes);},helperJson);
    var cleanupDisplay=(${src.installDisplay})();
    var cleanupLegacy=(${src.installLegacyChat})(helperJson);
    return function(){cleanupDisplay();cleanupLegacy();cleanup();};
  })()` : 'function(){}'};
  var cleanupScript=${options.scriptContext ? `(${src.installCardScript})(scriptContext)` : 'function(){}'};
  var SKIP_MEASURE_TAGS = { script: 1, style: 1, template: 1, link: 1, meta: 1, title: 1, noscript: 1 };
  function reportHeight() {
    var triggeredByContent = contentTrigger;
    contentTrigger = false;
    try {
      var h = 0;
      var el = document.documentElement;
      var body = document.body;
      var scrollY = window.scrollY || 0;
      var clientH = el && typeof el.clientHeight === 'number' ? el.clientHeight : 0;
      var clientW = el && typeof el.clientWidth === 'number' ? el.clientWidth : 0;
      var hasComputedStyle = typeof getComputedStyle === 'function';
      var styleCache = new Map();
      var rectCache = new Map();
      var stateCache = new Map();
      function styleOf(node) {
        if (!hasComputedStyle) return null;
        var cached = styleCache.get(node);
        if (cached !== undefined) return cached;
        var st = getComputedStyle(node);
        styleCache.set(node, st);
        return st;
      }
      function rectOf(node) {
        if (rectCache.has(node)) return rectCache.get(node);
        var rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
        rectCache.set(node, rect);
        return rect;
      }
      // 根元素至少等于 iframe 视口，不能作为折叠后的内容高度下限。
      // 用实际边界及外边距测量，避免根 scrollHeight 在有/无滚动条之间反复撑高和缩小。
      function bottomWithMargin(node) {
        var rect = rectOf(node);
        if (!rect || (rect.width === 0 && rect.height === 0 && rect.bottom === 0)) return 0;
        var st = styleOf(node);
        var margin = st ? parseFloat(st.marginBottom) || 0 : 0;
        return rect.bottom + scrollY + Math.max(0, margin);
      }
      function closedSummaryOf(detailsNode) {
        var summary = null;
        var children = detailsNode.children || [];
        for (var j = 0; j < children.length; j++) {
          if (children[j].tagName === 'SUMMARY') { summary = children[j]; break; }
        }
        return summary;
      }
      function ancestorState(ancestor, child) {
        if (!ancestor || ancestor === body) return { hidden: false, clippedBottom: Infinity };
        var base = stateCache.get(ancestor);
        if (!base) {
          var parentState = ancestorState(ancestor.parentElement, ancestor);
          if (parentState.hidden) {
            base = { hidden: true, clippedBottom: Infinity };
          } else {
            var clip = parentState.clippedBottom;
            var st = styleOf(ancestor);
            if (st && (st.display === 'none' || st.position === 'fixed')) {
              base = { hidden: true, clippedBottom: Infinity };
            } else {
              if (st && /^(auto|scroll|hidden|clip)$/.test(st.overflowY)) {
                var rect = rectOf(ancestor);
                if (rect) clip = Math.min(clip, rect.bottom + scrollY);
              }
              base = { hidden: false, clippedBottom: clip };
            }
          }
          stateCache.set(ancestor, base);
        }
        if (base.hidden) return base;
        if (ancestor.tagName === 'DETAILS' && !ancestor.open) {
          var summary = closedSummaryOf(ancestor);
          if (!summary || (child !== summary && !summary.contains(child))) {
            return { hidden: true, clippedBottom: base.clippedBottom };
          }
        }
        return base;
      }
      var widthChanged = lastClientWidth > 0 && clientW > 0 && clientW !== lastClientWidth;
      var sameWidth = !widthChanged;
      var innerH = typeof window.innerHeight === 'number' && window.innerHeight > 0 ? window.innerHeight : clientH;
      var bodyViewportLocked = false;
      var hasLockedWrapperWithChildren = false;
      var bodyScrollSlack = 32;
      var rootScrollSlack = 32;
      var childMax = 0;
      if (body) {
        var bodyStyle = styleOf(body);
        var bodyMinH = bodyStyle && bodyStyle.minHeight ? parseFloat(bodyStyle.minHeight) || 0 : 0;
        var bodyH = bodyStyle && bodyStyle.height ? parseFloat(bodyStyle.height) || 0 : 0;
        var matchedViewportRef = function (val) {
          if (val <= 0) return 0;
          if (clientH > 0 && Math.abs(val - clientH) <= 2) return clientH;
          if (innerH > 0 && innerH !== clientH && Math.abs(val - innerH) <= 2) return innerH;
          return 0;
        };
        bodyViewportLocked = matchedViewportRef(bodyMinH) > 0 || matchedViewportRef(bodyH) > 0;
        var lockedWrappers = [];
        var lockedByNode = new Map();
        var nodes = body.querySelectorAll('*');
        var scanned = 0;
        for (var i = 0; i < nodes.length && scanned < 2000; i++) {
          var node = nodes[i];
          var tag = node.tagName ? String(node.tagName).toLowerCase() : '';
          if (Object.prototype.hasOwnProperty.call(SKIP_MEASURE_TAGS, tag) || (node.namespaceURI === 'http://www.w3.org/2000/svg' && tag !== 'svg')) continue;
          scanned++;
          var nodeStyle = styleOf(node);
          if (nodeStyle && (nodeStyle.display === 'none' || nodeStyle.position === 'fixed')) continue;
          // Chromium 仍可返回收起 details 内部的旧矩形，不能把不可见内容撑回 iframe。
          var state = ancestorState(node.parentElement, node);
          if (state.hidden) continue;
          var nodeBottom = Math.min(state.clippedBottom, bottomWithMargin(node));
          var nodeViewportLocked = false;
          if (nodeStyle && viewportTracked) {
            var nodeMinH = nodeStyle.minHeight ? parseFloat(nodeStyle.minHeight) || 0 : 0;
            var nodeH = nodeStyle.height ? parseFloat(nodeStyle.height) || 0 : 0;
            var nodeViewportRef = matchedViewportRef(nodeMinH) || matchedViewportRef(nodeH);
            if (nodeViewportRef > 0) {
              var tracked = viewportTracked.get(node);
              if (!tracked) {
                viewportTracked.set(node, { lastRef: nodeViewportRef, distinct: 1 });
              } else {
                if (Math.abs(nodeViewportRef - tracked.lastRef) > 2) {
                  tracked.lastRef = nodeViewportRef;
                  tracked.distinct++;
                }
                nodeViewportLocked = tracked.distinct >= 2;
              }
            }
          }
          if (nodeViewportLocked) {
            var wPadTop = Math.max(0, parseFloat(nodeStyle.paddingTop) || 0);
            var wPadBottom = Math.max(0, parseFloat(nodeStyle.paddingBottom) || 0);
            var wMarginTop = Math.max(0, parseFloat(nodeStyle.marginTop) || 0);
            var wMarginBottom = Math.max(0, parseFloat(nodeStyle.marginBottom) || 0);
            var wBorderTop = Math.max(0, parseFloat(nodeStyle.borderTopWidth) || 0);
            var wBorderBottom = Math.max(0, parseFloat(nodeStyle.borderBottomWidth) || 0);
            var wBorderBox = nodeStyle.boxSizing === 'border-box';
            var wrapperInfo = {
              node: node,
              bottom: nodeBottom,
              descendantMax: 0,
              padBottom: wPadBottom,
              borderBottom: wBorderBottom,
              marginTop: wMarginTop,
              marginBottom: wMarginBottom,
              innerExtra: wBorderBox ? 0 : wPadTop + wPadBottom,
              borderExtra: wBorderBox ? 0 : wBorderTop + wBorderBottom,
            };
            lockedWrappers.push(wrapperInfo);
            lockedByNode.set(node, wrapperInfo);
            continue;
          }
          childMax = Math.max(childMax, nodeBottom);
          if (lockedByNode.size > 0 && nodeBottom > 0) {
            var anc = node.parentElement;
            while (anc && anc !== body) {
              var ancInfo = lockedByNode.get(anc);
              if (ancInfo) ancInfo.descendantMax = Math.max(ancInfo.descendantMax, nodeBottom);
              anc = anc.parentElement;
            }
          }
        }
        var wrapperInnerExtra = 0;
        var wrapperBorderExtra = 0;
        var wrapperMarginExtra = 0;
        // 按由内到外回填跨视口证实为 100vh 的包装容器，仅排除其自身被视口撑开的盒高而保留真实后代与底部留白；
        // 固定像素高度（如 height:300px）至多匹配一次视口高度，永远不会被误排除。
        for (var lw = lockedWrappers.length - 1; lw >= 0; lw--) {
          var info = lockedWrappers[lw];
          var adjusted = info.descendantMax > 0
            ? info.descendantMax + info.padBottom + info.borderBottom + info.marginBottom
            : info.bottom;
          if (info.descendantMax > 0) {
            hasLockedWrapperWithChildren = true;
            wrapperInnerExtra += info.innerExtra;
            wrapperBorderExtra += info.borderExtra;
            wrapperMarginExtra += info.marginTop + info.marginBottom;
            var outerAnc = info.node.parentElement;
            while (outerAnc && outerAnc !== body) {
              var outerInfo = lockedByNode.get(outerAnc);
              if (outerInfo) outerInfo.descendantMax = Math.max(outerInfo.descendantMax, adjusted);
              outerAnc = outerAnc.parentElement;
            }
          }
          childMax = Math.max(childMax, adjusted);
        }
        var viewportHeightLocked = bodyViewportLocked || hasLockedWrapperWithChildren;
        h = Math.max(h, childMax);
        if (viewportHeightLocked && childMax > 0) {
          // body 或包装容器写 min-height: 100vh / height: 100vh 时 offsetHeight 永远卡在旧视口高度，
          // 优先按实际可见子节点底部 + 容器/body 底部留白计算，展开与收起都能准确贴合内容；
          // 同时按实际 box-sizing 与垂直外边距/内边距/边框计算视口余量，避免 padding+margin>32px 反复抬高。
          var padTop = bodyStyle ? Math.max(0, parseFloat(bodyStyle.paddingTop) || 0) : 0;
          var padBottom = bodyStyle ? Math.max(0, parseFloat(bodyStyle.paddingBottom) || 0) : 0;
          var marginTop = bodyStyle ? Math.max(0, parseFloat(bodyStyle.marginTop) || 0) : 0;
          var marginBottom = bodyStyle ? Math.max(0, parseFloat(bodyStyle.marginBottom) || 0) : 0;
          var borderTop = bodyStyle ? Math.max(0, parseFloat(bodyStyle.borderTopWidth) || 0) : 0;
          var borderBottom = bodyStyle ? Math.max(0, parseFloat(bodyStyle.borderBottomWidth) || 0) : 0;
          var isBorderBox = Boolean(bodyStyle && bodyStyle.boxSizing === 'border-box');
          var bodyInnerExtra = bodyViewportLocked ? (isBorderBox ? 0 : padTop + padBottom) : (padTop + padBottom);
          var bodyBorderExtra = bodyViewportLocked ? (isBorderBox ? 0 : borderTop + borderBottom) : (borderTop + borderBottom);
          bodyScrollSlack = Math.min(512, Math.max(32, bodyInnerExtra + wrapperInnerExtra + wrapperBorderExtra + wrapperMarginExtra + 8));
          rootScrollSlack = Math.min(512, Math.max(32, marginTop + marginBottom + bodyInnerExtra + bodyBorderExtra + wrapperInnerExtra + wrapperBorderExtra + wrapperMarginExtra + 8));
          h = Math.max(h, childMax + padBottom + borderBottom + marginBottom);
        } else {
          h = Math.max(h, body.offsetHeight || 0, bottomWithMargin(body));
        }
        if (body.scrollHeight > clientH && !(sameWidth && viewportHeightLocked && childMax > 0 && body.scrollHeight <= clientH + bodyScrollSlack)) {
          h = Math.max(h, body.scrollHeight);
        }
      }
      var anyViewportLocked = bodyViewportLocked || hasLockedWrapperWithChildren;
      // 窄屏折行导致根文档溢出当前视口时纳入根 scrollHeight，避免 iframe 内出现生硬垂直滚动条；
      // 仅在真正溢出（scrollHeight > clientH）时生效，不影响折叠后缩小。
      if (el && el.scrollHeight > clientH && !(sameWidth && anyViewportLocked && childMax > 0 && el.scrollHeight <= clientH + rootScrollSlack)) {
        h = Math.max(h, el.scrollHeight);
      }
      // 宽表格/代码块触发横向滚动条时补偿滚动条高度（有界），防止底部被遮挡并衍生多余垂直滚动条；
      // 当 body 以 100vh 撑满且无子节点测量基准时不重复叠加，避免与 innerHeight 形成正反馈。
      if (el && el.scrollWidth > clientW && clientW > 0 && typeof window.innerHeight === 'number' && window.innerHeight > clientH && (!bodyViewportLocked || childMax > 0) && h > 0) {
        h += Math.min(32, window.innerHeight - clientH);
      }
      var nextHeight = Math.ceil(h);
      var deltaClient = clientH - lastClientHeight;
      var deltaHeight = nextHeight - lastHeight;
      if (viewportLocked && sameWidth && Math.abs(nextHeight - viewportLocked.height) <= 2 && nextHeight > lastHeight) {
        lastClientHeight = clientH;
        lastClientWidth = clientW;
        return;
      }
      if (triggeredByContent || !sameWidth || deltaHeight <= 0) {
        viewportGrowStreak = 0;
        viewportLocked = null;
      } else if (lastHeight > 0 && deltaClient > 0 && deltaHeight <= deltaClient + 4) {
        // 卡片使用 min-height: 100vh / height: 100vh 叠加外边距或内边距时，
        // 宿主按回执拉高 iframe 会反过来拉高视口形成 8000px 正反馈循环；识别反弹并锁定高度。
        var lockstep = Math.abs(deltaHeight - deltaClient) <= 4;
        if (anyViewportLocked || lockstep) {
          viewportGrowStreak++;
          if (anyViewportLocked || viewportGrowStreak >= 2) {
            viewportLocked = { width: clientW, height: nextHeight };
            lastClientHeight = clientH;
            lastClientWidth = clientW;
            return;
          }
        } else {
          viewportGrowStreak = 0;
        }
      } else {
        viewportGrowStreak = 0;
      }
      lastClientHeight = clientH;
      lastClientWidth = clientW;
      if (h > 0 && nextHeight !== lastHeight) {
        viewportLocked = null;
        lastHeight = nextHeight;
        post('resize', { height: lastHeight });
      }
    } catch (e) {}
  }
  // DOM 库常在一个任务内连续改多处节点；观察器、资源事件与兜底定时器都只预约
  // 下一帧的一次布局读取，避免同一帧反复 query/getComputedStyle 强制回流。
  function scheduleHeightFrom(isContent) {
    if (isContent) contentTrigger = true;
    if (!heightActive || heightFrame !== null) return;
    var flush = function () {
      heightFrame = null;
      heightFrameKind = '';
      if (heightActive) reportHeight();
    };
    if (typeof window.requestAnimationFrame === 'function' && typeof window.cancelAnimationFrame === 'function') {
      heightFrameKind = 'raf';
      heightFrame = window.requestAnimationFrame(flush);
    } else {
      heightFrameKind = 'timeout';
      heightFrame = setTimeout(flush, 0);
    }
  }
  function scheduleHeight() { scheduleHeightFrom(true); }
  function scheduleResizeHeight() { scheduleHeightFrom(false); }
  function watchHeight() {
    scheduleHeight();
    if (typeof ResizeObserver !== 'undefined') {
      try {
        ro = new ResizeObserver(function () { scheduleResizeHeight(); });
        if (document.documentElement) ro.observe(document.documentElement);
        if (document.body) ro.observe(document.body);
      } catch (e2) {}
    }
    // 绝对定位组件、延迟脚本和图片的尺寸变化不一定改变 body/root 的 content box，
    // ResizeObserver 因而可能完全不触发。观察 DOM 变更并捕获资源 load，保证旧卡后续展开仍能自适应。
    if (typeof MutationObserver !== 'undefined' && document.documentElement) {
      try {
        mo = new MutationObserver(function () { scheduleHeight(); });
        mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
      } catch (e3) {}
    }
    window.addEventListener('load', scheduleHeight);
    window.addEventListener('resize', scheduleResizeHeight);
    document.addEventListener('load', scheduleHeight, true);
    document.addEventListener('toggle', scheduleHeight, true);
    document.addEventListener('transitionend', scheduleHeight, true);
    document.addEventListener('animationend', scheduleHeight, true);
    var fonts = document.fonts;
    if (fonts) {
      try {
        if (fonts.ready && typeof fonts.ready.then === 'function') {
          fonts.ready.then(function () { if (heightActive) scheduleHeight(); }, function () {});
        }
        if (typeof fonts.addEventListener === 'function') {
          fonts.addEventListener('loadingdone', scheduleHeight);
        }
      } catch (e4) {}
    }
    timers.push(setTimeout(scheduleResizeHeight, 300), setTimeout(scheduleResizeHeight, 1200));
  }
  function onDomReady() {
    syncColorSchemeMeta(true);
    watchHeight();
  }
  var writeBuf = null;
  var flushTimer = null;
  var streamOpen = false;
  window.__dshTavernBridgeCleanup = function () {
    heightActive = false;
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    writeBuf = null;
    streamOpen = false;
    if (heightFrame !== null) {
      if (heightFrameKind === 'raf') window.cancelAnimationFrame(heightFrame);
      else clearTimeout(heightFrame);
      heightFrame = null;
      heightFrameKind = '';
    }
    cleanupScript();
    cleanupScriptLibraries();
    cleanupWorldbooks();
    cleanupChatEdits();
    cleanupMvuRunner();
    cleanupMvu();
    cleanupPersistence();
    cleanupHelper();
    cleanupEvents();
    if (ro) ro.disconnect();
    if (mo) mo.disconnect();
    timers.forEach(clearTimeout);
    window.removeEventListener('load', scheduleHeight);
    window.removeEventListener('resize', scheduleResizeHeight);
    if (typeof window.removeEventListener === 'function') window.removeEventListener('message', onHostColorScheme);
    document.removeEventListener('load', scheduleHeight, true);
    document.removeEventListener('toggle', scheduleHeight, true);
    document.removeEventListener('transitionend', scheduleHeight, true);
    document.removeEventListener('animationend', scheduleHeight, true);
    if (document.fonts && typeof document.fonts.removeEventListener === 'function') {
      try { document.fonts.removeEventListener('loadingdone', scheduleHeight); } catch (e5) {}
    }
    document.removeEventListener('DOMContentLoaded', onDomReady);
  };
  // 封面常 document.write 整页 HTML，解析完成后的片段 document.write 也会触发隐式 document.open 冲掉 head 里的 CSP 与桥。
  var nativeDocument = window.__dshTavernNativeDocument || (window.__dshTavernNativeDocument = {
    open: document.open.bind(document), write: document.write.bind(document), close: document.close.bind(document)
  });
  var origOpen = nativeDocument.open;
  var origWrite = nativeDocument.write;
  var origClose = nativeDocument.close;
  var stubNode = document.currentScript;
  var stubHtml = stubNode && stubNode.outerHTML ? stubNode.outerHTML : '';
  var cspNode = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
  var cspHtml = cspNode && cspNode.outerHTML ? cspNode.outerHTML : '';
  var libraryNode = document.querySelector('script[data-dsh-tavern-libraries]');
  var libraryHtml = libraryNode && libraryNode.outerHTML ? libraryNode.outerHTML : '';
  function injectBridge(html) {
    // 不信任第三方 head、注释或伪造的 bridge 标记；重新解析前先建立有效策略，同时保留宿主注入的角色卡自定义 CSS。
    var cardCssNode = document.querySelector('style[data-dsh-tavern-card-css]');
    var cardCssHtml = cardCssNode && typeof cardCssNode.outerHTML === 'string' && /^<style\\b[^>]*data-dsh-tavern-card-css/i.test(cardCssNode.outerHTML)
      ? cardCssNode.outerHTML : '';
    return (${src.wrapDoc})(html, cspHtml + libraryHtml + stubHtml, (${src.hasShell})(html), currentColorScheme, cardCssHtml);
  }
  // 浏览器里 document.write 后不调用 close 仍会渲染（文档保持打开）。缓冲整页时若同一任务内
  // 没等到 close，就在下一任务补写并保持打开；否则只写不关的封面会整页空白。
  function flushBuffered(close) {
    if (flushTimer !== null) { clearTimeout(flushTimer); flushTimer = null; }
    if (writeBuf === null) return false;
    var html = injectBridge(writeBuf);
    writeBuf = null;
    streamOpen = !close;
    origOpen();
    origWrite(html);
    if (close) origClose();
    return true;
  }
  function deferFlush() {
    if (flushTimer === null) flushTimer = setTimeout(function () { flushTimer = null; flushBuffered(false); }, 0);
  }
  document.open = function () {
    streamOpen = false;
    writeBuf = '';
    deferFlush();
    return document;
  };
  document.write = function () {
    var chunk = Array.prototype.join.call(arguments, '');
    if (writeBuf === null) {
      var postLoad = !streamOpen && (document.readyState === 'interactive' || document.readyState === 'complete');
      if (postLoad || /<!DOCTYPE/i.test(chunk) || /<body[\\s>]/i.test(chunk) || /<(?:html|head|body)(?=[\\s>\\/]|$)/i.test(chunk)) {
        writeBuf = chunk;
        deferFlush();
        return;
      }
      return origWrite(chunk);
    }
    writeBuf += chunk;
  };
  document.writeln = function () {
    document.write(Array.prototype.join.call(arguments, '') + '\\n');
  };
  document.close = function () {
    streamOpen = false;
    if (!flushBuffered(true)) return origClose();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onDomReady);
  else onDomReady();
})();
</script>`
}

/**
 * 所有第三方字节之前先建立真实 head；不能用正则在不可信 HTML 中找插入点。
 * 完整卡不预建 body：原有 html/body start tag 会由 HTML 解析器把
 * lang/dir/class/style/onload 等属性投影到真实根节点。普通片段仍预建 body，保证
 * 放在首位的旧卡脚本立即访问 document.body。初次加载和 document.write 共用此包装。
 */
function wrapCardDocument(html: string, trustedHead: string, fullDocument: boolean, colorScheme = 'light dark', cardCssHtml = ''): string {
  const scheme = colorScheme === 'light' || colorScheme === 'dark' ? colorScheme : 'light dark'
  // 仅对无文档外壳的片段卡注入零特异性基线样式（清除默认 8px 边距、宋体 16px 与非指针摘要光标），
  // :where(...) 权重为 (0,0,0)，任意作者规则或内联 style 均可直接覆盖；完整文档保持原始字节布局。
  const baseStyle = fullDocument
    ? ''
    : '<style data-dsh-tavern-base>:where(html,body){margin:0;font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.6;overflow-wrap:break-word}:where(summary){cursor:pointer}</style>'
  const head=`<!DOCTYPE html><html><head><meta charset="utf-8">${trustedHead}${baseStyle}${cardCssHtml}<meta name="color-scheme" content="${scheme}"></head>`
  if (!fullDocument) return `${head}<body>${html}</body></html>`
  // 完整文档已包含末尾 </html> 闭标签时不再重复拼接；旧卡省略闭合标签时补齐 </html>。
  return /<\/html\s*>(?:\s|<!--[\s\S]*?-->)*$/i.test(html) ? `${head}${html}` : `${head}${html}</html>`
}

/** document.write 运行时的独立文档壳识别；可安全 toString 注入，不依赖宿主模块。 */
function hasCardDocumentShell(html:string):boolean {
  const tokens=/<!--[\s\S]*?(?:-->|$)|<!doctype\s+html\b(?:[^"'<>]|"[^"]*"|'[^']*')*>|<\/?([A-Za-z][A-Za-z0-9:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi
  const noClose:Record<string,boolean>={}
  for(let token=tokens.exec(html);token;token=tokens.exec(html)){
    const raw=token[0]
    if(raw.startsWith('<!--'))continue
    if(/^<!doctype/i.test(raw))return true
    const tag=token[1]?.toLowerCase(),closing=raw.startsWith('</')
    if(!closing&&(tag==='html'||tag==='body'))return true
    if(!closing&&['script','style','textarea','title','pre','code','template'].includes(tag??'')){
      if(tag&&noClose[tag])continue
      const close=new RegExp('</'+tag+'\\s*>','gi');close.lastIndex=tokens.lastIndex
      const found=close.exec(html)
      // code/pre 在浏览器中是普通元素，未闭合时只跳过该开标签，与宿主侧识别口径一致；记录已缺失闭合避免 O(N^2) 重复扫描。
      if(!found){
        if(tag==='code'||tag==='pre'){noClose[tag]=true;continue}
        return false
      }
      tokens.lastIndex=close.lastIndex
    }
  }
  return false
}

/**
 * 只在卡面可能执行自有 JavaScript 时注入兼容库。误判为 true 只多加载库；只有完全
 * 没有 script、内联事件或 javascript: URL 的静态标记才会走轻量路径。后台脚本和
 * MVU runner 即使正文为空也依赖库，必须强制保留。
 */
function needsCardLibraries(html:string,options:CardFrameOptions):boolean {
  return Boolean(options.mvuRunner||options.scriptContext)
    || /<script\b|\bon[a-z][\w:-]*\s*=|javascript\s*:/i.test(html)
}

/** 把 CSP 与 ST 桥接脚本注入交互卡 HTML，得到 iframe srcDoc。 */
export function buildCardSrcDoc(html: string, options: CardFrameOptions): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${cspContent(options.connectHosts ?? [])}">`
  const stub = tavernCardBridgeScript(options)
  const libraries = needsCardLibraries(html,options) ? getCardLibraryTag() : ''
  const cardCssTag = buildCardCustomCssTag(options.customCss)
  return wrapCardDocument(html, meta + libraries + stub, isFullHtmlDocument(html), options.colorScheme, cardCssTag)
}

export interface CardBridgeMessage {
  source: string
  action: string
  index?: number
  height?: number
}

export function parseCardBridgeMessage(data: unknown): CardBridgeMessage | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const rec = data as Record<string, unknown>
  if (rec.source !== CARD_BRIDGE_SOURCE || typeof rec.action !== 'string') return null
  if (rec.action !== 'swipeGreeting' && rec.action !== 'resize') return null
  if (rec.action === 'swipeGreeting' && (typeof rec.index !== 'number' || !Number.isSafeInteger(rec.index) || rec.index < 0)) return null
  const index = typeof rec.index === 'number' && Number.isFinite(rec.index) ? rec.index : undefined
  const height = typeof rec.height === 'number' && Number.isFinite(rec.height) ? rec.height : undefined
  return {
    source: rec.source,
    action: rec.action,
    ...(index !== undefined ? { index } : {}),
    ...(height !== undefined ? { height } : {}),
  }
}
