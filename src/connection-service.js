import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { normalizeConfig } from './config.js'
import { searchProjectMemory, rememberProjectMemory } from './memorax-client.js'

/**
 * Host-facing capability of the Feishu↔Memorax bridge. It owns transport,
 * binding, credentials and message acknowledgements. Callers provide an opaque
 * projectId; this module knows nothing about roles, notes, graphs or workflows.
 */
export function createConnectionService(ctx, { stateDir, config: overrides = {}, isManagedBot = () => false, credentialPrefix = 'MEMORAX_BRIDGE_' } = {}) {
  if (!stateDir) throw new Error('连接服务需要 stateDir 保存项目到群的中立映射。')
  const config = normalizeConfig({ registryPath: path.join(homedir(), '.dsh', 'feishu-memorax-bindings.json'), ...overrides })
  const bindingFile = path.join(stateDir, 'integrations.json')
  const credentials = () => ctx.get('credentials')
  const connector = () => ctx.get('imConnector')
  const error = (code, message, status = 400) => Object.assign(new Error(message), { code, status })

  async function jsonRequest(url, { method = 'GET', token, body } = {}) {
    let response
    try {
      response = await fetch(url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12000) })
    } catch { throw error('UNAVAILABLE', '外部服务暂时无法连接，请稍后重试', 503) }
    const text = await response.text()
    let data = null
    try { data = JSON.parse(text) } catch { /* invalid external payload stays private */ }
    if (!response.ok || !data) throw error('UNAVAILABLE', `外部服务返回错误（HTTP ${response.status}）`, 502)
    return data
  }

  async function botSecret(botId) {
    const record = await credentials()?.readRecord(`im-connector/${botId}`)
    return record?.kind === 'grant' ? record.payload?.secret : undefined
  }

  async function feishuChats(bot) {
    if (bot.platform !== 'lark') return []
    const secret = await botSecret(bot.id)
    if (!secret) return []
    const token = await jsonRequest('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', { method: 'POST', body: { app_id: bot.appId, app_secret: secret } })
    if (!token.tenant_access_token) return []
    const data = await jsonRequest('https://open.feishu.cn/open-apis/im/v1/chats?page_size=100', { token: token.tenant_access_token })
    return (data.data?.items || []).map(item => ({ id: item.chat_id, name: item.name || '未命名群聊', botId: bot.id }))
  }

  async function readLocalBindings() {
    try { return JSON.parse(await fs.readFile(bindingFile, 'utf8')) } catch { return { version: 1, channels: {} } }
  }

  async function projectChannel(projectId) {
    const bindings = await readLocalBindings()
    const channel = Object.values(bindings.channels || {}).find(item => item.projectId === projectId)
    if (!channel) throw error('INVALID', '当前项目尚未连接飞书群与 Memorax 项目', 400)
    const registry = JSON.parse(await fs.readFile(config.registryPath, 'utf8'))
    const credentialRef = registry.bindings?.[channel.namespace]?.credentialRef
    const key = credentialRef ? (await credentials()?.resolve(credentialRef))?.value : undefined
    if (!key) throw error('INVALID', '项目尚未连接，请在设置中填写访问密钥', 400)
    return { channel, key }
  }

  async function memoraxStatus() {
    let bound = []
    let allNamespaces = []
    try {
      const raw = JSON.parse(await fs.readFile(config.registryPath, 'utf8'))
      allNamespaces = Object.keys(raw.bindings || {})
      bound = Object.entries(raw.bindings || {}).filter(([, value]) => String(value.credentialRef || '').startsWith(credentialPrefix)).map(([namespace, value]) => ({ namespace, projectName: value.projectName || '', credentialRef: value.credentialRef }))
    } catch { /* Missing registry simply means not configured. */ }
    let configured = false
    if (credentials()) for (const item of bound) if ((await credentials().describe(item.credentialRef).catch(() => null))?.configured) configured = true
    return { baseUrl: config.baseUrl, configured, bound, allNamespaces }
  }

  let larkToken = { value: '', expiresAt: 0 }

  return {
    readLocalBindings,
    async forProject(projectId) {
      const bindings = await readLocalBindings()
      const channel = Object.values(bindings.channels || {}).find(item => item.projectId === projectId)
      return channel ? { namespace: channel.namespace, chatName: channel.chatName, platform: channel.platform } : null
    },
    async searchMemories(projectId, query, topK = 10) {
      const { channel, key } = await projectChannel(projectId)
      const normalizedQuery = typeof query === 'string' ? query.trim() : ''
      if (!normalizedQuery) throw error('INVALID', 'query 不能为空', 400)
      const value = await searchProjectMemory({ baseUrl: config.baseUrl, apiKey: key, namespace: channel.namespace, query: normalizedQuery, topK: Math.min(10, Math.max(1, topK)), timeoutMs: 25000 })
      return { query: value.query, count: value.count, results: value.results.map(item => ({ id: item.id, memory: item.memory, created_at: item.created_at, source: item.source || '', kind: item.kind || '' })) }
    },
    async addMemory(projectId, { content, kind = 'note' } = {}) {
      const { channel, key } = await projectChannel(projectId)
      const value = await rememberProjectMemory({ baseUrl: config.baseUrl, apiKey: key, namespace: channel.namespace, kind, content, requestTimeoutMs: 30000, pollTimeoutMs: 30000, pollIntervalMs: 1400 })
      return { status: value.status, taskId: value.task_id, kind: value.kind }
    },
    async acknowledgeReceipt({ botId, messageId, emoji = 'OK' } = {}) {
      if (!botId || !messageId) return false
      try {
        const bot = connector()?.get(botId)
        if (!bot) return false
        if (larkToken.expiresAt <= Date.now()) {
          const secret = await botSecret(botId)
          if (!secret) return false
          const grant = await jsonRequest('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', { method: 'POST', body: { app_id: bot.appId, app_secret: secret } })
          if (!grant.tenant_access_token) return false
          larkToken = { value: grant.tenant_access_token, expiresAt: Date.now() + Math.max(60, (grant.expire || 7200) - 120) * 1000 }
        }
        const response = await fetch(`https://open.feishu.cn/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reactions`, { method: 'POST', headers: { authorization: `Bearer ${larkToken.value}`, 'content-type': 'application/json' }, body: JSON.stringify({ reaction_type: { emoji_type: emoji } }), signal: AbortSignal.timeout(8000) })
        return response.ok
      } catch { return false }
    },
    async status() {
      if (!connector()) return { messagingAvailable: false, bots: [], groups: [], memorax: await memoraxStatus() }
      const bots = []
      const groups = []
      for (const bot of connector().list()) {
        let state = 'unknown'
        try { state = connector().state(bot.id)?.kind || 'unknown' } catch { /* Keep status unknown. */ }
        bots.push({ id: bot.id, label: bot.label, platform: bot.platform, state, enabled: bot.enabled, allowedChats: bot.access?.chats?.length || 0, managed: !!isManagedBot(bot) })
        if (!isManagedBot(bot)) continue
        try {
          for (const chat of await feishuChats(bot)) if (!groups.some(item => item.id === chat.id)) groups.push(chat)
        } catch { /* An unreadable platform application is reported as no groups, never as success. */ }
      }
      const memorax = await memoraxStatus()
      for (const group of groups) {
        group.namespace = config.namespacePrefix + createHash('sha256').update(group.id).digest('hex').slice(0, 16)
        group.alreadyBound = memorax.allNamespaces.includes(group.namespace)
      }
      const local = await readLocalBindings()
      return { messagingAvailable: true, bots, groups, memorax, channels: Object.values(local.channels || {}).map(({ projectId, projectName, chatName, platform }) => ({ projectId, projectName, chatName, platform })) }
    },
    async bind({ apiKey, projectName = '', chatId, chatName, botIds, projectId }) {
      if (!connector()) throw error('UNAVAILABLE', 'DSH 消息渠道未启用', 503)
      if (!chatId) throw error('INVALID', '请选择一个飞书群', 400)
      if (!projectId) throw error('INVALID', '必须指定要连接的项目', 400)
      const bots = connector().list().filter(bot => Array.isArray(botIds) ? botIds.includes(bot.id) : isManagedBot(bot))
      if (!bots.length) throw error('INVALID', '没有找到可绑定的飞书 Bot', 400)
      const namespace = config.namespacePrefix + createHash('sha256').update(chatId).digest('hex').slice(0, 16)
      let registry = { version: 1, bindings: {} }
      try {
        const current = JSON.parse(await fs.readFile(config.registryPath, 'utf8'))
        if (current && typeof current.bindings === 'object') registry = current
      } catch { /* Create the first binding. */ }
      registry.version = 1
      const previous = registry.bindings[namespace]
      if (previous && !String(previous.credentialRef || '').startsWith(credentialPrefix)) throw error('INVALID', '该群已绑定到另一个 Memorax 项目，未覆盖原绑定', 400)
      const credentialRef = previous?.credentialRef || `${credentialPrefix}${namespace.slice(-16).toUpperCase()}`
      if (!credentials()) throw error('UNAVAILABLE', 'DSH 凭据服务未启用', 503)
      const key = typeof apiKey === 'string' ? apiKey.trim() : ''
      const existing = await credentials().describe(credentialRef).catch(() => null)
      if (key) {
        if (key.length < 20) throw error('INVALID', 'Memorax 项目 API Key 无效', 400)
        await credentials().set(credentialRef, key)
      } else if (!existing?.configured) throw error('INVALID', '请输入 Memorax 项目 API Key', 400)
      registry.bindings[namespace] = { projectId: projectName, projectName, credentialRef }
      await fs.mkdir(path.dirname(config.registryPath), { recursive: true })
      await fs.writeFile(config.registryPath, JSON.stringify(registry, null, 2) + '\n', 'utf8')
      for (const bot of bots) {
        const chats = [...new Set([...(bot.access?.chats || []), chatId])]
        await connector().update(bot.id, { access: { ...bot.access, chats } })
      }
      const bindings = await readLocalBindings()
      bindings.channels[namespace] = { namespace, platform: 'feishu', chatId, chatName: chatName || chatId, projectId, projectName, botIds: bots.map(bot => bot.id), updatedAt: new Date().toISOString() }
      await fs.mkdir(stateDir, { recursive: true })
      await fs.writeFile(bindingFile, JSON.stringify(bindings, null, 2) + '\n', 'utf8')
      return { ok: true, namespace, chatName: chatName || chatId, bots: bots.map(bot => bot.label), configured: true }
    },
  }
}
