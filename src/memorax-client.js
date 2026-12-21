import { normalizeBaseUrl } from './config.js'

export const KIND_LABELS = Object.freeze({
  decision: '决议',
  todo: '待办',
  pitfall: '踩坑',
  note: '团队事实',
})

export const SEARCH_VIEWS = Object.freeze(['summary', 'facts', 'prefer_raw', 'raw'])
export const MAX_RESULT_CHARS = 2000
export const MAX_ROUND_CHARS = 8000

const SHARED_EVIDENCE = Symbol.for('@memorax-hackathon/feishu-bridge/search-evidence-v1')

function sharedEvidence() {
  if (!(globalThis[SHARED_EVIDENCE] instanceof Map)) globalThis[SHARED_EVIDENCE] = new Map()
  return globalThis[SHARED_EVIDENCE]
}

/**
 * Keep the most recent in-process verified Search hits for same-process bridge
 * instances (the standalone tool plugin and MGMN's connection service). This
 * is memory only: team text is never persisted, logged, or exposed as a lookup
 * API. Entries are keyed by the opaque namespace and drop after 2,000 hits.
 */
function rememberSharedEvidence(namespace, value) {
  const evidence = sharedEvidence()
  for (const item of value.results) {
    if (!item.id) continue
    evidence.set(`${namespace}:${item.id}`, {
      namespace, id: item.id, query: value.query,
      requestedView: value.requestedView,
      projection: item.projection, rawMissing: item.rawMissing,
      truncated: item.truncated === true, memory: item.memory,
    })
  }
  while (evidence.size > 2000) evidence.delete(evidence.keys().next().value)
}

function errorDetail(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value.slice(0, 500)
  if (typeof value === 'object' && typeof value.message === 'string') return value.message.slice(0, 500)
  try {
    return JSON.stringify(value).slice(0, 500)
  } catch {
    return String(value).slice(0, 500)
  }
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('MemoraX 操作已取消'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error('MemoraX 操作已取消'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function codedError(code, message, status = 502) {
  return Object.assign(new Error(message), { code, status })
}

async function memoryxRequest({ baseUrl, apiKey, path, method = 'GET', body, signal, timeoutMs = 60000 }) {
  const timeoutMsSafe = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 60000
  const timeoutSignal = AbortSignal.timeout(timeoutMsSafe)
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
  let response
  try {
    response = await fetch(normalizeBaseUrl(baseUrl) + path, {
      method,
      headers: {
        Authorization: `Token ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: requestSignal,
    })
  } catch (error) {
    if (timeoutSignal.aborted) throw codedError('UNAVAILABLE', `MemoraX 请求超时（${timeoutMsSafe}ms）。`, 503)
    throw codedError('UNAVAILABLE', `MemoraX 请求失败：${errorDetail(error)}`, 503)
  }
  const text = await response.text()
  let payload = null
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    payload = null
  }
  if (!response.ok) {
    const detail = errorDetail(payload?.error ?? payload?.message ?? payload ?? text)
    throw codedError('UNAVAILABLE', `MemoraX HTTP ${response.status}：${detail || '无错误详情'}`, response.status === 401 || response.status === 403 ? 403 : 502)
  }
  if (payload === null) throw codedError('UNAVAILABLE', 'MemoraX 返回了无法解析的响应。', 502)
  if (payload.success === false) {
    throw codedError('UNAVAILABLE', `MemoraX 请求失败：${errorDetail(payload.error ?? payload.message) || 'success=false'}`, 502)
  }
  return payload
}

function chars(value) {
  return Array.from(value)
}

function truncateText(value, limit) {
  const all = chars(value)
  if (all.length <= limit) return { text: value, truncated: false }
  return { text: all.slice(0, limit).join(''), truncated: true }
}

function validProjection(value) {
  return value === 'summary' || value === 'fact' || value === 'raw' || value === 'unknown'
}

function explicitProjection(value) {
  if (value === 'facts') return 'fact'
  return validProjection(value) ? value : null
}

/**
 * Determine what the response actually contains, not merely what was requested.
 * Summary and Fact results share the documented `data.data[].memory` layout.
 * Raw content is trusted only with an explicit service marker or a raw text
 * field; an unknown shape stays unknown and is never presented as verified raw.
 */
function classifyProjection(item, data, payload, requestedView) {
  const marker = explicitProjection(item?.projection)
    ?? explicitProjection(item?.output_mode)
    ?? explicitProjection(data?.projection)
    ?? explicitProjection(data?.output_mode)
    ?? explicitProjection(payload?.projection)
    ?? explicitProjection(payload?.output_mode)
  const hasRawField = typeof item?.raw_text === 'string' || typeof item?.original_text === 'string'
  const rawMissing = item?.raw_text_missing === true || item?.rawMissing === true
    || data?.raw_text_missing === true || data?.rawMissing === true
  if (rawMissing) return { projection: 'summary', contentField: 'memory' }
  if ((requestedView === 'raw' || requestedView === 'prefer_raw') && hasRawField) {
    return { projection: 'raw', contentField: 'raw_text' }
  }
  if (marker) return { projection: marker, contentField: 'memory' }
  if (requestedView === 'summary' || requestedView === 'prefer_raw') return { projection: 'summary', contentField: 'memory' }
  if (requestedView === 'facts') return { projection: 'fact', contentField: 'memory' }
  return { projection: 'unknown', contentField: 'memory' }
}

function rawMissingFlag(item, data) {
  for (const candidate of [item?.raw_text_missing, item?.rawMissing, data?.raw_text_missing, data?.rawMissing]) {
    if (candidate === true || candidate === false) return candidate
  }
  return null
}

function normalizeWorkFilter(filter) {
  if (filter === undefined || filter === null) return undefined
  if (typeof filter !== 'object' || Array.isArray(filter)) throw new Error('工作检索过滤条件格式无效。')
  const sessionId = typeof filter.sessionId === 'string' ? filter.sessionId.trim() : ''
  if (!sessionId || sessionId.length > 255) throw new Error('工作检索过滤缺少合法的写入会话映射。')
  const terms = [{ session_id: { eq: sessionId } }]
  if (filter.createdAtGte !== undefined) {
    const stamp = typeof filter.createdAtGte === 'string' ? filter.createdAtGte.trim() : ''
    if (!stamp || Number.isNaN(Date.parse(stamp))) throw new Error('工作检索的起始时间格式无效。')
    terms.push({ created_at: { gte: stamp } })
  }
  return { and: terms }
}

/**
 * Search one namespace inside the project selected by the API key.
 *
 * Existing `searchProjectMemory(baseUrl, apiKey, namespace, query, topK)` call
 * sites remain valid. `view` selects exactly one documented projection per
 * request; raw text is never inferred from the request alone.
 */
export async function searchProjectMemory({
  baseUrl,
  apiKey,
  namespace,
  query,
  topK = 4,
  view = 'summary',
  options = {},
  workFilter,
  signal,
  timeoutMs = 60000,
  maxItemChars = MAX_RESULT_CHARS,
  maxRoundChars = MAX_ROUND_CHARS,
}) {
  const normalizedQuery = typeof query === 'string' ? query.trim() : ''
  if (normalizedQuery === '' || normalizedQuery.length > 1024) throw new Error('query 去除首尾空白后需为 1–1024 个字符。')
  const k = topK === undefined ? 4 : topK
  if (!Number.isInteger(k) || k < 1 || k > 10) throw new Error('top_k 必须是 1–10 的整数。')
  const requestedView = options?.view ?? view ?? 'summary'
  if (!SEARCH_VIEWS.includes(requestedView)) throw new Error(`不支持的检索视图：${String(requestedView)}。`)
  const filters = normalizeWorkFilter(options?.workFilter ?? workFilter)
  if (filters && options?.rawFilters !== undefined) throw new Error('不接受调用方直接提供的原始过滤条件。')
  const body = {
    user_id: namespace,
    query: normalizedQuery,
    mode: 'fast',
    output_mode: 'summary',
    top_k: k,
  }
  if (requestedView === 'facts') body.output_mode = 'facts'
  else if (requestedView === 'raw') body.output_mode = 'raw'
  else if (requestedView === 'prefer_raw') body.return_raw_text = true
  if (filters) body.filters = filters

  const payload = await memoryxRequest({
    baseUrl,
    apiKey,
    path: '/v1/memories/search',
    method: 'POST',
    signal,
    timeoutMs,
    body,
  })
  const data = payload.data
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw codedError('UNAVAILABLE', 'MemoraX 检索响应缺少 data 对象，结果未核实。', 502)
  }
  if (data.status !== undefined && data.status !== 'completed') {
    throw codedError('UNAVAILABLE', `MemoraX 检索未完成（status=${String(data.status)}），请稍后重试。`, 503)
  }
  if (!Array.isArray(data.data)) {
    throw codedError('UNAVAILABLE', 'MemoraX 检索响应缺少结果数组，不能当作空结果。', 502)
  }
  const itemLimit = Number.isInteger(maxItemChars) && maxItemChars > 0 ? maxItemChars : MAX_RESULT_CHARS
  const roundLimit = Number.isInteger(maxRoundChars) && maxRoundChars > 0 ? maxRoundChars : MAX_ROUND_CHARS
  let remaining = roundLimit
  let roundTruncated = false
  const results = data.data.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw codedError('UNAVAILABLE', `MemoraX 检索响应第 ${index + 1} 项不是对象，结果未核实。`, 502)
    }
    const { projection, contentField } = classifyProjection(item, data, payload, requestedView)
    const rawContent = contentField === 'raw_text'
      ? item.raw_text ?? item.original_text
      : item.memory
    if (projection !== 'unknown' && typeof rawContent !== 'string') {
      throw codedError('UNAVAILABLE', `MemoraX 检索响应第 ${index + 1} 项缺少可读文本，结果未核实。`, 502)
    }
    const sourceText = typeof rawContent === 'string' ? rawContent : ''
    const local = truncateText(sourceText, Math.min(itemLimit, Math.max(0, remaining)))
    remaining = Math.max(0, remaining - chars(local.text).length)
    if (local.truncated) roundTruncated = true
    const result = { projection, rawMissing: rawMissingFlag(item, data), truncated: local.truncated }
    if (typeof item.id === 'string' && item.id) result.id = item.id
    result.memory = local.text
    if (typeof item.score === 'number') result.score = item.score
    if (typeof item.created_at === 'string') result.created_at = item.created_at
    if (typeof item.updated_at === 'string') result.updated_at = item.updated_at
    if (typeof item.metadata?.source === 'string') result.source = item.metadata.source
    if (typeof item.metadata?.kind === 'string') result.kind = item.metadata.kind
    return result
  })
  const value = {
    namespace,
    query: normalizedQuery,
    requestedView,
    count: results.length,
    results,
    truncated: roundTruncated || results.some(item => item.truncated),
  }
  rememberSharedEvidence(namespace, value)
  return value
}

/** Accept one Add request and return its task handle; never polls here. */
export async function startAddProjectMemory({
  baseUrl,
  apiKey,
  namespace,
  kind,
  content,
  signal,
  requestTimeoutMs = 60000,
}) {
  const label = KIND_LABELS[kind]
  if (!label) throw new Error('kind 必须是 decision、todo、pitfall 或 note。')
  const text = typeof content === 'string' ? content.trim() : ''
  if (text.length < 4) throw new Error('content 太短，至少需要 4 个字符。')
  if (text.length > 10000) throw new Error('content 超过 10,000 字符，请压缩为自包含的记忆后再写入。')
  const now = Date.now()
  const accepted = await memoryxRequest({
    baseUrl,
    apiKey,
    path: '/v1/memories/add',
    method: 'POST',
    signal,
    timeoutMs: requestTimeoutMs,
    body: {
      user_id: namespace,
      async_mode: true,
      content_type: 'work',
      mode: 'default',
      messages: [{
        role: 'user',
        content: `【团队记忆 · ${label}】\n${text}`,
        timestamp: now,
      }],
      metadata: {
        source: 'dsh-feishu-team-memory',
        kind,
      },
      timestamp: now,
    },
  })
  const taskId = accepted?.data?.task_id ?? accepted?.task_id
  if (typeof taskId !== 'string' || taskId === '') {
    throw new Error('MemoraX 已受理写入请求，但没有返回 task_id，结果未知；不要自动重发。')
  }
  return {
    status: 'processing',
    namespace, kind, task_id: taskId,
    last_status: String(accepted?.data?.status ?? 'accepted'),
  }
}

/** Query one known Add task. Never submits another write. */
export async function getAddStatus({
  baseUrl,
  apiKey,
  namespace,
  kind,
  taskId,
  signal,
  requestTimeoutMs = 60000,
}) {
  if (typeof taskId !== 'string' || taskId.trim() === '') throw new Error('缺少 Add task_id，结果未知，需要人工对账。')
  const raw = await memoryxRequest({
    baseUrl,
    apiKey,
    path: `/v1/memories/add/status/${encodeURIComponent(taskId)}`,
    method: 'GET',
    signal,
    timeoutMs: Math.min(requestTimeoutMs, 30000),
  })
  const state = raw?.data && typeof raw.data === 'object' && typeof raw.data.status === 'string'
    ? raw.data
    : raw
  const lastStatus = String(state?.status ?? 'unknown')
  if (lastStatus === 'success') {
    const value = { status: 'saved', namespace, kind, task_id: taskId }
    if (typeof state?.memory?.total === 'number') value.memory_count = state.memory.total
    return value
  }
  if (lastStatus === 'failed') {
    throw codedError('UNAVAILABLE', `MemoraX 写入失败（task_id ${taskId}）：${errorDetail(state?.error) || '未提供错误原因'}`, 502)
  }
  return { status: 'processing', namespace, kind, task_id: taskId, last_status: lastStatus }
}

/**
 * Legacy convenience wrapper. It polls an already accepted task and never
 * resubmits after a timeout or connection failure.
 */
export async function rememberProjectMemory({
  baseUrl,
  apiKey,
  namespace,
  kind,
  content,
  signal,
  requestTimeoutMs = 60000,
  pollTimeoutMs = 45000,
  pollIntervalMs = 1500,
}) {
  const accepted = await startAddProjectMemory({
    baseUrl, apiKey, namespace, kind, content, signal, requestTimeoutMs,
  })
  const taskId = accepted.task_id
  const pollBudget = Number.isFinite(pollTimeoutMs) && pollTimeoutMs >= 0 ? pollTimeoutMs : 45000
  const pollEvery = Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : 1500
  const deadline = Date.now() + pollBudget
  let lastStatus = accepted.last_status
  while (Date.now() < deadline) {
    const waitMs = Math.max(250, Math.min(pollEvery, deadline - Date.now()))
    await delay(waitMs, signal)
    const value = await getAddStatus({
      baseUrl, apiKey, namespace, kind, taskId, signal, requestTimeoutMs,
    })
    if (value.status === 'saved') return value
    lastStatus = value.last_status
  }
  return { status: 'processing', namespace, kind, task_id: taskId, last_status: lastStatus }
}
