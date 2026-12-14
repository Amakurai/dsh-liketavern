/** Tavern 提示词投影适配器：复用宿主 DeepSeek 配置、凭证与传输，在同一 AgentLoop 请求内投影消息。 */
import { symbols, type Context } from '@deepseek-ai/cordis'
import { getOrCreateAnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import * as credentialApi from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import * as llmApi from '@deepseek-ai/dsh-llm'
import { callConfigEquals, LlmAdapter, LlmError, resolveImageAttachmentAccess,
  type AdapterRegistrationHandle, type GenerateOptions, type LlmModelInfo, type LlmResolvedModelInfo,
  type PreparedAdapterCall, type ResolvedRetryPolicy, type StreamChunk } from '@deepseek-ai/dsh-llm'
import * as deepSeekCatalog from '@deepseek-ai/dsh-llm-deepseek'
import { DeepSeekAdapter, DeepSeekFileStore, catalogModelInfo, type DeepSeekRequestAuth, type ListingView } from '@deepseek-ai/dsh-llm-deepseek'
import * as apiKeyRoute from '@deepseek-ai/dsh-llm-deepseek-api-key'
import type { ResolvedDeepSeekOptions } from '@deepseek-ai/dsh-llm-deepseek-api-key'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import type { ImageAttachmentRef, ImageRequestTarget } from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-deepseek-llm-api-extensions'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-settings'
import { optionalService } from './hostCompat.js'
import { admitPresetModel, withPresetCatalog, type PresetConnection } from './presetModelCatalog.js'

export const PRESET_ADAPTER_PROVIDER = 'tavern-deepseek'
export const PRESET_ADAPTER_SOURCE_PROVIDER = 'deepseek-official'
const SETTINGS_NS = 'llm-deepseek-api-key'

type LaunchEnvironment = ReturnType<typeof launchEnvironmentOf>
type ApiKeyConfig = ReturnType<typeof apiKeyRoute.Config>
type ProtocolOptions = ReturnType<typeof deepSeekCatalog.plainOptions>
const legacyOptions = apiKeyRoute as {
  plainOptions?: (config: ApiKeyConfig) => ProtocolOptions
  resolveAdapterOptions?: (config: ProtocolOptions, environment: LaunchEnvironment) => ResolvedDeepSeekOptions
}
const legacyKeyCheck = (llmApi as { assertUsableApiKey?: (value: string, source: string, ref: string) => string }).assertUsableApiKey
const normalizeApiKey = (credentialApi as {
  normalizeApiKey?: (value: string) => { ok: true; value: string } | { ok: false }
}).normalizeApiKey

/** 新宿主按请求目标决定能否释放 API 密钥；Tavern 路由不使用账号计费。 */
interface HostDeepSeekAuth {
  authorize(request: {
    consumer: string; accepts: ['api-key']; billing: 'api-key'; destination: { url: string }
    connections: { 'api-key': { baseURL: string; reference: ResolvedDeepSeekOptions['apiKeyEnv'] } }
    apiKeyHeaders: ['x-api-key']
  }): Promise<DeepSeekRequestAuth | undefined>
}

export function resolvePresetConnection(config: ApiKeyConfig, environment: LaunchEnvironment): ResolvedDeepSeekOptions {
  if (legacyOptions.plainOptions && legacyOptions.resolveAdapterOptions) {
    return legacyOptions.resolveAdapterOptions(legacyOptions.plainOptions(config), environment)
  }
  // 新宿主的公开协议解析器读取 volatile 字段；API-key 路由自己的连接解析器不再公开。
  const options = deepSeekCatalog.plainOptions(config)
  const connection = deepSeekCatalog.resolveAdapterOptions(options, environment)
  const apiKeyEnv = credentialApi.credentialRef(config.apiKeyEnv.get() ?? 'DEEPSEEK_API_KEY')
  const listing = new URL(connection.baseURL).origin === new URL(deepSeekCatalog.PUBLIC_BASE_URL).origin
    && deepSeekCatalog.isBuiltInCatalog(connection.models)
    ? { url: deepSeekCatalog.modelListingURL(connection.baseURL), ...deepSeekCatalog.resolveListingTiming({
      modelsTimeoutMs: config.modelsTimeoutMs.get(), modelsMaxAgeMs: config.modelsMaxAgeMs.get(),
    }, SETTINGS_NS) }
    : undefined
  return { ...connection, apiKeyEnv, ...(listing ? { listing } : {}) }
}

export interface PresetAdapterController {
  /** 在选择 Tavern 路由前准备注册；宿主配置未就绪时明确失败，不猜测 endpoint 或凭证。 */
  ensureRegistered(): void
}

/** 插件私有失败码不能传给只接受内置码的 LlmError 构造器，统一经 fromFailure 保留原码。 */
function presetAdapterError(message: string, code: string): LlmError {
  return LlmError.fromFailure({ message, code })
}

/** 投影依据本次已准备的模型能力；单参数投影回调仍可直接使用。 */
export type PresetRequestProjection = (options: GenerateOptions, model: Readonly<LlmResolvedModelInfo>) => GenerateOptions

/** 只装饰自己持有的正式适配器；不重新进入 llm/stream，不访问宿主私有注册表。 */
class PresetAdapter extends LlmAdapter {
  constructor(private readonly delegate: DeepSeekAdapter<PresetConnection>, private readonly project: PresetRequestProjection) { super() }

  override providerInfo(provider: string) { return { id: provider, name: 'DeepSeek (Tavern)' } }
  override providerRetryPolicy(): ResolvedRetryPolicy { return this.delegate.providerRetryPolicy(PRESET_ADAPTER_SOURCE_PROVIDER) }
  override imageRequestPricing(_provider: string, model: string) { return this.delegate.imageRequestPricing(PRESET_ADAPTER_SOURCE_PROVIDER, model) }
  override imageRequestTarget(_provider: string, model: string, image: ImageAttachmentRef): ImageRequestTarget {
    return this.delegate.imageRequestTarget(PRESET_ADAPTER_SOURCE_PROVIDER, model, image)
  }
  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return (await this.delegate.listModels(PRESET_ADAPTER_SOURCE_PROVIDER)).map(model => ({ ...model, provider }))
  }
  override async resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return { ...await this.delegate.resolveModel(PRESET_ADAPTER_SOURCE_PROVIDER, model, signal), provider }
  }
  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const call = await this.delegate.prepareCall(PRESET_ADAPTER_SOURCE_PROVIDER, model, signal)
    // 模型能力与连接取自同一次 prepareCall，流开始时不再读取可能更新的设置。
    const modelInfo = deepFreeze(structuredClone({ ...call.model, provider }))
    return { model: modelInfo, stream: options => {
      // 先校验取消，投影只处理当前不可变快照；已准备的连接事实一直保留到真正传输。
      options.signal?.throwIfAborted()
      const projected = this.project(options, modelInfo)
      if (!callConfigEquals(options, projected) || projected.signal !== options.signal || projected.sessionId !== options.sessionId
        || projected.purpose !== options.purpose || projected.tools !== options.tools || projected.system !== options.system) {
        throw presetAdapterError('Tavern request projection may only replace the message list.', 'INVALID_PRESET_PROJECTION')
      }
      return call.stream({ ...projected, provider: PRESET_ADAPTER_SOURCE_PROVIDER })
    } }
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield* (await this.prepareCall(options.provider, options.model, options.signal)).stream(options)
  }
}

/** 懒注册避免与宿主 namespace 安装顺序竞争；配置和密钥始终来自原有公开服务。 */
export function registerPresetAdapter(ctx: Context, project: PresetRequestProjection): PresetAdapterController {
  let lastRaw: unknown, connection: ResolvedDeepSeekOptions | undefined
  /** 宿主 `llm-deepseek-api-key` 的当前设置快照；同一对象复用上一次解析结果。 */
  const settingsConnection = (): ResolvedDeepSeekOptions => {
    const llmService = ctx.get('llm')
    const directory = typeof llmService?.listConfigurableProviders === 'function'
      ? llmService.listConfigurableProviders().find(item => item.provider === PRESET_ADAPTER_SOURCE_PROVIDER)
      : undefined
    const descriptor = ctx.get('settings')?.describe().find(item => item.ns === (directory?.settingsNs ?? SETTINGS_NS))
    const raw = (directory?.settingsPath ?? []).reduce<unknown>((value, key) => value && typeof value === 'object' ? Reflect.get(value, key) : undefined, descriptor?.value)
    if (raw === undefined) throw presetAdapterError('Tavern DeepSeek adapter is waiting for the host llm-deepseek-api-key settings namespace.', 'PRESET_ADAPTER_UNAVAILABLE')
    if (raw !== lastRaw || connection === undefined) {
      const next = resolvePresetConnection(apiKeyRoute.Config(raw), launchEnvironmentOf(ctx))
      lastRaw = raw; connection = next
    }
    return connection
  }
  /** 新宿主由统一授权服务控制目标与凭证。服务拒绝或尚未挂载时不能退回原始密钥。 */
  const resolveAuth = async (snapshot: ResolvedDeepSeekOptions, endpoint = snapshot.baseURL): Promise<DeepSeekRequestAuth | undefined> => {
    const auth = optionalService<HostDeepSeekAuth>(ctx, 'deepseekAuth')
    if (auth || apiKeyRoute.inject?.includes('deepseekAuth')) {
      if (typeof auth?.authorize !== 'function') throw presetAdapterError('DeepSeek authorization is unavailable.', 'PRESET_ADAPTER_UNAVAILABLE')
      try {
        return await auth.authorize({
          consumer: 'dsh-tavern', accepts: ['api-key'], billing: 'api-key', destination: { url: endpoint },
          connections: { 'api-key': { baseURL: snapshot.baseURL, reference: snapshot.apiKeyEnv } },
          apiKeyHeaders: ['x-api-key'],
        })
      } catch (error) {
        if (error instanceof Error && Reflect.get(error, 'code') === 'INVALID_CREDENTIAL') {
          throw new LlmError(error.message, 'INVALID_CREDENTIAL', { cause: error })
        }
        throw error
      }
    }
    // 旧宿主按原 API-key 路由从 credentials 服务或启动环境读取。
    const credentials = ctx.get('credentials')
    const value = credentials === undefined ? launchEnvironmentOf(ctx).get(snapshot.apiKeyEnv)?.value
      : (await credentials.resolve(snapshot.apiKeyEnv))?.value
    if (value === undefined || value.length === 0) return undefined
    if (legacyKeyCheck) return { headers: { 'x-api-key': legacyKeyCheck(value, 'dsh-tavern', snapshot.apiKeyEnv) } }
    if (!normalizeApiKey) throw presetAdapterError('The host cannot validate DeepSeek API keys.', 'PRESET_ADAPTER_UNAVAILABLE')
    const checked = normalizeApiKey(value)
    if (!checked.ok) throw new LlmError(`Invalid DeepSeek API key (${snapshot.apiKeyEnv})`, 'INVALID_CREDENTIAL')
    return { headers: { 'x-api-key': checked.value } }
  }
  // 列表缓存与宿主同源：只请求公开 `/models`，凭证仍来自 credentials 服务；失败退回内置目录。
  let lastListingChange = 0
  let listingChangeTimer: ReturnType<typeof setTimeout> | undefined
  const notifyListingChanged = () => {
    lastListingChange = Date.now()
    ctx.emit('llm/models-updated', PRESET_ADAPTER_PROVIDER)
  }
  const onListingChanged = () => {
    const now = Date.now()
    const elapsed = now - lastListingChange
    if (elapsed < 50) {
      if (listingChangeTimer === undefined) {
        listingChangeTimer = setTimeout(() => {
          listingChangeTimer = undefined
          notifyListingChanged()
        }, 50 - elapsed)
      }
      return
    }
    if (listingChangeTimer !== undefined) {
      clearTimeout(listingChangeTimer)
      listingChangeTimer = undefined
    }
    notifyListingChanged()
  }
  ctx.effect(() => () => {
    if (listingChangeTimer !== undefined) {
      clearTimeout(listingChangeTimer)
      listingChangeTimer = undefined
    }
  }, 'preset listing throttle')
  const listings = typeof deepSeekCatalog.ModelListingCache === 'function' && typeof deepSeekCatalog.requestModelListing === 'function'
    ? new deepSeekCatalog.ModelListingCache({
    // 新宿主的缓存通过这两个回调读取最新设置并通知目录变化；旧版构造器会忽略额外字段。
    settings: () => settingsConnection().listing,
    changed: onListingChanged,
    credential: async (url: string) => {
      const headers = (await resolveAuth(settingsConnection(), url))?.headers
      return legacyOptions.resolveAdapterOptions ? headers?.['x-api-key'] : headers
    },
    load: (url, auth, signal) => deepSeekCatalog.requestModelListing(url, typeof auth === 'string' ? { 'x-api-key': auth } : auth, signal),
    now: () => Date.now(),
    info: message => ctx.logger.info(`dsh-tavern: DeepSeek 模型列表：${message}`),
    warn: message => ctx.logger.warn(`dsh-tavern: DeepSeek 模型列表：${message}`),
  } as ConstructorParameters<typeof deepSeekCatalog.ModelListingCache>[0]) : undefined
  const listingCache = () => {
    if (!listings) throw presetAdapterError('The host cannot provide its configured DeepSeek model listing.', 'PRESET_ADAPTER_UNAVAILABLE')
    return listings
  }
  /** 无 I/O 的同步视图：请求解析与图片投影读它，保证已冻结的 prepareCall 不再取设置。 */
  const options = (): PresetConnection => {
    const base = settingsConnection()
    return withPresetCatalog(base, base.listing === undefined ? undefined : listingCache().current())
  }
  /** 首次访问或过期时加载列表；取消原样上抛，其它故障与宿主一致退回内置目录。 */
  const connect = async (signal?: AbortSignal): Promise<PresetConnection> => {
    const base = settingsConnection()
    if (base.listing === undefined) return withPresetCatalog(base, undefined)
    // 缺少宿主接口不是列表请求故障；不能把它吞掉后绕过列表声明的拒绝项。
    const cache = listingCache()
    let view: ListingView
    try { view = await cache.view(base.listing, signal) }
    catch (error) {
      if (signal?.aborted === true) throw error
      return withPresetCatalog(base, undefined)
    }
    return withPresetCatalog(base, view)
  }
  // 与官方适配器一样使用公开的持久上传索引；同一实例保留上传复用和并发等待状态。
  const files = new DeepSeekFileStore()
  const delegate = new DeepSeekAdapter<PresetConnection>({
    // 目录广告跟随列表：宿主只在有凭证时展示模型，Tavern 分组保持同一口径。
    discoverModels: async provider => {
      const base = settingsConnection()
      if (base.listing === undefined) {
        return (await resolveAuth(base)) === undefined ? [] : base.models.map(model => catalogModelInfo(provider, model))
      }
      const view = await listingCache().view(base.listing)
      if (!view.authenticated) return []
      const catalog = withPresetCatalog(base, view)
      // 新宿主支持第三个徽标参数；旧宿主的公开函数忽略额外参数。
      return catalog.offered.map(model => Reflect.apply(catalogModelInfo, undefined, [provider, model, catalog.badges?.get(model.id)]) as LlmModelInfo)
    },
    options,
    connect,
    // 需要升级或不支持的 listed 模型在发出请求前失败，与宿主官方路由同款错误码。
    admit: admitPresetModel,
    resolveAuth: async (snapshot, endpoint?: string) => {
      const auth = await resolveAuth(snapshot, endpoint)
      if (!auth) throw new LlmError(
        `未配置 DeepSeek API 密钥（环境变量 ${snapshot.apiKeyEnv}）：请前往「设置 → 模型」填写并保存密钥后重试。`, 'MISSING_CREDENTIAL')
      return auth
    },
    resolveUserId: () => getOrCreateAnonymousUserId(),
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments,
      hostPath => ctx.get('fs')?.processPathFromHostPath(hostPath), ref),
    resolveFiles: () => files,
    prepareExtensions: request => ctx.get('deepseekLlmApiExtensions')?.prepare(request)
      ?? Promise.resolve({ fields: {}, accept: async () => {} }),
    // 新协议将请求头扩展与正文扩展分开。头名称和值仍由宿主注册表校验。
    ...{ resolveHeaders: (request: unknown) => optionalService<{
      headers?(identity: unknown): Readonly<Record<string, string>>
    }>(ctx, 'deepseekLlmApiExtensions')?.headers?.(request) ?? {} },
  })
  const adapter = new PresetAdapter(delegate, project)
  let registration: AdapterRegistrationHandle | undefined, registeredPolicy: string | undefined, registeredLlm: object | undefined
  let disposed = false, releasing = false
  const releaseRegistration = () => {
    const prev = registration
    registration = undefined
    registeredPolicy = undefined
    registeredLlm = undefined
    if (!prev) return
    releasing = true
    try {
      if (typeof prev === 'function') prev()
      else (prev as { dispose?: () => void }).dispose?.()
    } catch { /* 宿主已提前卸载该句柄时忽略重复释放 */ }
    finally { releasing = false }
  }
  const unwrapLlm = (service: object): object => {
    const original = (service as Record<PropertyKey, unknown>)[symbols.original]
    return original && typeof original === 'object' ? original : service
  }
  const ensureRegistered = () => {
    if (disposed) throw presetAdapterError('Tavern DeepSeek adapter has been disposed.', 'PRESET_ADAPTER_UNAVAILABLE')
    if (releasing) return
    const policy = JSON.stringify(options().retryPolicy)
    const llm = ctx.get('llm')
    if (!llm) throw presetAdapterError('Tavern DeepSeek adapter is waiting for the host LLM service.', 'PRESET_ADAPTER_UNAVAILABLE')
    const rawLlm = unwrapLlm(llm as unknown as object)
    const isProviderPresent = () => typeof llm.listProviders === 'function'
      ? llm.listProviders().some(provider => provider.id === PRESET_ADAPTER_PROVIDER)
      : true
    if (!registration || registeredLlm !== rawLlm || !isProviderPresent()) {
      if (registration) releaseRegistration()
      if (disposed) throw presetAdapterError('Tavern DeepSeek adapter has been disposed.', 'PRESET_ADAPTER_UNAVAILABLE')
      // releaseRegistration 会同步触发宿主的 llm/adapters-updated 通知；复核最新状态避免重入双注册。
      if (!registration || registeredLlm !== rawLlm || !isProviderPresent()) {
        registration = llm.registerAdapter([PRESET_ADAPTER_PROVIDER], adapter)
        registeredLlm = rawLlm
      } else if (registeredPolicy !== policy) {
        registration.replace([PRESET_ADAPTER_PROVIDER])
      }
    } else if (registeredPolicy !== policy) {
      registration.replace([PRESET_ADAPTER_PROVIDER])
    }
    registeredPolicy = policy
  }
  /** 设置里「是否跟随列表」变化时丢弃旧列表；endpoint 与凭证变化由缓存作用域自行处理。 */
  let following = false
  const followListing = () => {
    let next: boolean
    try { next = settingsConnection().listing !== undefined } catch { return }
    if (next !== following) listings?.invalidate()
    following = next
  }
  followListing()
  ctx.on('settings/document-updated', () => {
    if (disposed) return
    // 设置对象可能原地更新：先丢弃解析缓存，再按新快照判断跟随状态与重试策略。
    lastRaw = undefined; connection = undefined
    followListing()
    if (!registration) return
    // 非法设置只应影响下一次请求，不能让设置页的重注册失败中断整次更新。
    try { ensureRegistered() }
    catch (error) { ctx.logger.warn(`dsh-tavern: DeepSeek 布局通道设置暂不可用：${String(error)}`) }
  })
  ctx.effect(() => () => {
    disposed = true
    releaseRegistration()
    listings?.dispose()
  }, 'dsh-tavern: DeepSeek model listing')
  return { ensureRegistered }
}
