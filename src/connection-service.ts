import { createHash } from 'node:crypto'
import { normalizeConfig } from './config.js'
import { createBindingStore, type StoredBinding } from './binding-store.js'
import {
  searchProjectMemory, rememberProjectMemory, startAddProjectMemory, getAddStatus, SEARCH_VIEWS,
} from './memorax-client.js'
import { SearchEvidenceStore } from './evidence-store.js'

/**
 * Neutral Feishu ↔ Memorax connection module.
 *
 * It owns group bindings, credential references, scoped search evidence and
 * approved writes. It knows nothing about host project/model concepts:
 * callers provide an opaque bindingId and their own labels.
 */
export function createConnectionService(ctx: any, {
  config: overrides = {},
  registryPath = undefined,
  credentialPrefix = 'MEMORAX_BRIDGE_',
}: any = {}) {
  const config = normalizeConfig({ ...overrides, ...(registryPath ? { registryPath } : {}) })
  const credentials = () => ctx.get('credentials')
  const channelService = () => ctx.get('dshIm')
  const error = (code: any, message: any, status = 400) => Object.assign(new Error(message), { code, status })
  const store = createBindingStore(config.registryPath, error)
  const evidenceStore = new SearchEvidenceStore()
  let bindChain = Promise.resolve()

  function withBindLock(operation: any) {
    const next = bindChain.then(operation, operation)
    bindChain = next.catch(() => {})
    return next
  }

  async function resolveKey(binding: StoredBinding) {
    const credentialsService = credentials()
    if (!credentialsService) throw error('UNAVAILABLE', 'DSH 凭据服务未启用', 503)
    let key
    try { key = (await credentialsService.resolve(binding.credentialRef))?.value } catch { key = undefined }
    if (!key) throw error('INVALID', '群绑定尚未配置 Memorax 访问凭据', 400)
    return key
  }

  async function bindingForCall(bindingId: any) {
    if (typeof bindingId !== 'string' || !bindingId.trim()) throw error('INVALID', '必须提供绑定 ID', 400)
    const doc = await store.read()
    const binding = doc.bindings[bindingId]
    if (!binding) throw error('INVALID', '当前绑定尚未连接飞书群与 Memorax 记忆域', 400)
    return { binding, key: await resolveKey(binding) }
  }

  async function listBindings(): Promise<StoredBinding[]> {
    const doc = await store.read()
    return Object.values(doc.bindings)
  }

  async function bindingForChat(chatId: any): Promise<StoredBinding | null> {
    const doc = await store.read()
    return Object.values(doc.bindings).find(binding => binding.chatId === chatId) || null
  }

  async function memoraxStatus() {
    const bindings = await listBindings()
    let configured = false
    if (credentials() && bindings.length) {
      for (const binding of bindings) {
        if ((await credentials().describe(binding.credentialRef).catch(() => null))?.configured) {
          configured = true
          break
        }
      }
    }
    return {
      baseUrl: config.baseUrl,
      configured,
      bound: bindings.map(({ bindingId, namespace, label }) => ({ bindingId, namespace, label })),
      allNamespaces: bindings.map(binding => binding.namespace),
    }
  }

  async function unbind(bindingId: any) {
    return withBindLock(async () => {
      if (typeof bindingId !== 'string' || !bindingId) throw error('INVALID', '必须明确指定要解绑的绑定', 400)
      const doc = await store.read()
      const binding = doc.bindings[bindingId]
      if (!binding) return { ok: true, removed: 0 }
      const remaining = { ...doc.bindings }
      delete remaining[bindingId]
      await store.write({ ...doc, bindings: remaining })
      // A host-supplied credential reference may be shared with another
      // application. Only remove a credential this bridge generated/manages.
      if (binding.credentialRef.startsWith(credentialPrefix)) {
        const stillUsed = Object.values(remaining).some(other => other.credentialRef === binding.credentialRef)
        if (!stillUsed) {
          try { await credentials()?.unset?.(binding.credentialRef) } catch { /* binding is gone; cleanup is best effort */ }
        }
      }
      return { ok: true, removed: 1 }
    })
  }

  return {
    listBindings,
    bindingForChat,
    getBinding: async (bindingId: any) => (await store.read()).bindings[bindingId] || null,
    unbind,

    async searchMemories(bindingId: any, query: any, topK = 10, options: any = {}) {
      const { binding, key } = await bindingForCall(bindingId)
      const normalizedQuery = typeof query === 'string' ? query.trim() : ''
      if (!normalizedQuery) throw error('INVALID', 'query 不能为空', 400)
      if (normalizedQuery.length > 1024) throw error('INVALID', 'query 最多 1024 个字符', 400)
      if (!Number.isInteger(topK) || topK < 1 || topK > 10) throw error('INVALID', 'top_k 必须是 1–10 的整数', 400)
      const view = options?.view ?? 'summary'
      if (!SEARCH_VIEWS.includes(view)) throw error('INVALID', '不支持的检索视图', 400)
      const scopeKey = typeof options?.scopeKey === 'string' && options.scopeKey.trim()
        ? options.scopeKey.trim() : null
      const filter = options?.filter ?? undefined
      const value = await searchProjectMemory({
        baseUrl: config.baseUrl, apiKey: key, namespace: binding.namespace,
        query: normalizedQuery, topK, view, filter, timeoutMs: 25000,
        evidenceContext: { bindingId, scopeKey, filter },
      })
      return {
        query: value.query, requestedView: value.requestedView,
        count: value.count, results: value.results, truncated: value.truncated,
      }
    },

    async verifySearchEvidence(bindingId: any, ids: any[] = [], options: any = {}): Promise<any[]> {
      if (!Array.isArray(ids) || ids.length > 10) return []
      let resolved
      try { resolved = await bindingForCall(bindingId) } catch { return [] }
      const { binding, key } = resolved
      const namespace = binding.namespace
      const scopeKey = typeof options?.scopeKey === 'string' ? options.scopeKey.trim() : ''
      const verified: any[] = []
      for (const locator of ids) {
        if (typeof locator !== 'string' || !locator) continue
        const lookup = evidenceStore.lookup(bindingId, namespace, locator, { scopeKey })
        if (lookup.status === 'scope_mismatch' || lookup.status === 'unknown_source') {
          verified.push({
            id: lookup.entry?.memoryId || locator, verified: false, status: lookup.status,
            reason: lookup.status === 'scope_mismatch'
              ? '证据属于其他会话或范围，不能跨范围采用' : '证据来源域不明确，不能核实',
          })
          continue
        }
        const previous: any = lookup.entry || null
        if (!previous || typeof previous.query !== 'string' || !previous.query) {
          verified.push({ id: previous?.memoryId || locator, verified: false, status: 'not_found', reason: '没有可回查的同域检索证据' })
          continue
        }
        // A hit is only a lead. Re-read inside the same bound domain and use
        // server-current content; never trust a local cached value.
        try {
          const fresh = await searchProjectMemory({
            baseUrl: config.baseUrl, apiKey: key, namespace,
            query: previous.query, topK: 10, view: 'prefer_raw',
            filter: previous.filter || undefined, timeoutMs: 25000,
            evidenceContext: {
              bindingId, scopeKey, filter: previous.filter,
              ttlMs: evidenceStore.ttlMs, maxPerBinding: evidenceStore.maxPerBinding,
            },
          })
          const item = fresh.results.find((candidate: any) => candidate.id === previous.memoryId)
          if (!item) {
            verified.push({ id: previous.memoryId, verified: false, status: 'not_found', reason: '同域回查未找到该记忆，不能确认原缓存' })
            continue
          }
          const freshLookup = evidenceStore.lookup(bindingId, namespace, item.evidenceRef, { scopeKey })
          if (freshLookup.status !== 'verified') {
            verified.push({
              id: previous.memoryId, evidenceRef: item.evidenceRef, verified: false,
              status: `reread_${freshLookup.status}`,
              projection: item.projection, rawMissing: item.rawMissing, truncated: item.truncated === true,
              reason: '回查结果不是未截断的原文投影，不能作为正式决定',
            })
            continue
          }
          const current = freshLookup.entry
          const previousWasComplete = previous.projection === 'raw' && previous.truncated !== true
            && previous.rawMissing !== true && typeof previous.contentVersion === 'string'
          if (previousWasComplete && previous.contentVersion !== current.contentVersion) {
            verified.push({
              id: previous.memoryId, evidenceRef: current.ref, verified: false, status: 'version_conflict',
              projection: 'raw', rawMissing: current.rawMissing, truncated: false,
              contentVersion: current.contentVersion, previousVersion: previous.contentVersion,
              reason: '同一记忆内容版本已变化，原确认不能自动继承，请重新核实',
            })
            continue
          }
          verified.push({
            id: current.memoryId, evidenceRef: current.ref, query: current.query,
            requestedView: current.requestedView, projection: current.projection,
            rawMissing: current.rawMissing, truncated: current.truncated,
            contentVersion: current.contentVersion, readAt: current.readAt, expiresAt: current.expiresAt,
            verified: true, memory: current.memory,
          })
        } catch {
          verified.push({ id: previous.memoryId, verified: false, status: 'reread_failed', reason: '同域回查失败，暂待核实' })
        }
      }
      return verified
    },

    // The caller persists the task handle before polling. Never retry Add here.
    async startMemory(bindingId: string, content: string, expectedNamespace: string) {
      const { binding, key } = await bindingForCall(bindingId)
      if (!expectedNamespace || binding.namespace !== expectedNamespace) throw error('SCOPE_CHANGED', '群绑定已变化', 409)
      const value = await startAddProjectMemory({
        baseUrl: config.baseUrl, apiKey: key, namespace: binding.namespace, kind: 'note', content, requestTimeoutMs: 30000,
      })
      return { status: value.status, taskId: value.task_id }
    },

    async memoryStatus(bindingId: string, taskId: string, expectedNamespace: string) {
      const { binding, key } = await bindingForCall(bindingId)
      if (!expectedNamespace || binding.namespace !== expectedNamespace) throw error('SCOPE_CHANGED', '群绑定已变化', 409)
      const value = await getAddStatus({
        baseUrl: config.baseUrl, apiKey: key, namespace: binding.namespace, kind: 'note', taskId,
        requestTimeoutMs: 15000, reportFailure: true,
      })
      return { status: value.status }
    },

    async addMemory(bindingId: any, { content, kind = 'note' }: any = {}) {
      const { binding, key } = await bindingForCall(bindingId)
      const value = await rememberProjectMemory({
        baseUrl: config.baseUrl, apiKey: key, namespace: binding.namespace, kind, content,
        requestTimeoutMs: 30000, pollTimeoutMs: 30000, pollIntervalMs: 1400,
      })
      return { status: value.status, taskId: value.task_id, kind: value.kind }
    },

    async status(): Promise<any> {
      return {
        messagingAvailable: Boolean(channelService()),
        memorax: await memoraxStatus(),
        bindings: await listBindings(),
      }
    },

    async bind({
      apiKey, credentialRef, label = '', bindingId, chatId, chatName, botIds, replaceExisting = false,
    }: any): Promise<any> {
      return withBindLock(async () => {
        const directory = channelService()
        if (!directory || typeof directory.listBots !== 'function') throw error('UNAVAILABLE', 'DSH 渠道插件未启用', 503)
        if (!chatId || typeof chatId !== 'string') throw error('INVALID', '请选择一个飞书群', 400)
        if (bindingId !== undefined && (typeof bindingId !== 'string' || !bindingId.trim())) {
          throw error('INVALID', 'bindingId 必须是非空字符串', 400)
        }
        if (credentialRef !== undefined && (typeof credentialRef !== 'string' || !credentialRef.trim())) {
          throw error('INVALID', 'credentialRef 必须是非空字符串', 400)
        }
        const listed = await directory.listBots() || []
        const available = listed.filter((bot: any) => (bot?.channel || bot?.platform) === 'feishu')
          .map((bot: any) => ({ id: String(bot.botId || bot.id), label: bot.label || String(bot.botId || bot.id) }))
        let bots
        if (Array.isArray(botIds)) {
          const requested = [...new Set(botIds)]
          if (!requested.length || requested.some(id => typeof id !== 'string' || !available.some((bot: any) => bot.id === id))) {
            throw error('INVALID', '绑定的 Bot 不属于可用的飞书渠道', 400)
          }
          bots = available.filter((bot: any) => requested.includes(bot.id))
        } else {
          bots = available
        }
        if (!bots.length) throw error('INVALID', '没有找到可绑定的飞书 Bot', 400)
        const namespace = config.namespacePrefix + createHash('sha256').update(chatId).digest('hex').slice(0, 16)
        const doc = await store.read()
        const previousByChat = Object.values(doc.bindings).find(binding => binding.chatId === chatId)
        const requestedId = typeof bindingId === 'string' ? bindingId.trim() : null
        const effectiveId = requestedId || previousByChat?.bindingId
          || `feishu-${namespace.slice(-16).toUpperCase()}`
        const previousById = doc.bindings[effectiveId]
        if (previousById && previousById.chatId !== chatId) {
          throw error('ALREADY_BOUND', '该绑定 ID 已连接到另一个飞书群，请先解绑原群', 409)
        }
        if (previousByChat && previousByChat.bindingId !== effectiveId && replaceExisting !== true) {
          throw error('ALREADY_BOUND', '该群已绑定到另一个 Memorax 连接，需要确认后才能覆盖', 409)
        }
        for (const other of Object.values(doc.bindings)) {
          if (other.bindingId === effectiveId || other.chatId === chatId) continue
          if (other.namespace === namespace) {
            throw error('ALREADY_BOUND', '该群已有另一种绑定，请先解绑或明确覆盖', 409)
          }
        }
        const providedRef = typeof credentialRef === 'string' ? credentialRef.trim() : ''
        const ref = providedRef || previousByChat?.credentialRef
          || `${credentialPrefix}${namespace.slice(-16).toUpperCase()}`
        const key = typeof apiKey === 'string' ? apiKey.trim() : ''
        if (key && key.length < 20) throw error('INVALID', 'Memorax API Key 无效', 400)
        if (!credentials()) throw error('UNAVAILABLE', 'DSH 凭据服务未启用', 503)
        const existingCredential = await credentials().describe(ref).catch(() => null)
        if (!key && !existingCredential?.configured) {
          throw error('INVALID', '绑定需要已配置的 Memorax 凭据，或提供新的 API Key', 400)
        }
        const previous = previousById || previousByChat
        const stamp = new Date().toISOString()
        const record: StoredBinding = {
          bindingId: effectiveId, namespace, platform: 'feishu', chatId,
          chatName: typeof chatName === 'string' && chatName ? chatName : chatId,
          label: typeof label === 'string' ? label.trim() : '',
          credentialRef: ref, botIds: bots.map((bot: any) => bot.id),
          createdAt: previous?.createdAt || stamp, updatedAt: stamp,
        }
        let step = 'credential'
        try {
          await store.writePending({
            bindingId: effectiveId, namespace, chatId, botIds: record.botIds, step, startedAt: stamp,
          })
          if (key) await credentials().set(ref, key)
          step = 'binding'
          const next = { ...doc.bindings }
          if (previousByChat && previousByChat.bindingId !== effectiveId) delete next[previousByChat.bindingId]
          next[effectiveId] = record
          await store.write({ version: 1, bindings: next })
          await store.clearPending()
          return {
            ok: true, bindingId: effectiveId, namespace, chatId, chatName: record.chatName,
            label: record.label, botIds: record.botIds, configured: true,
          }
        } catch (failure: any) {
          try {
            await store.writePending({
              bindingId: effectiveId, namespace, chatId, botIds: record.botIds, step,
              startedAt: stamp, needsReview: true,
            })
          } catch { /* original failure remains authoritative */ }
          if (failure?.code && failure?.status) {
            throw error(failure.code, `绑定未完成（阶段：${step}），已保留待核对状态：${failure.message}`, failure.status)
          }
          throw error('UNAVAILABLE', `绑定未完成（阶段：${step}），已保留待核对状态，请勿当作成功`, 503)
        }
      })
    },
  }
}
