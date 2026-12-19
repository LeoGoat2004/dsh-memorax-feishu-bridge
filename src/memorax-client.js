import { normalizeBaseUrl } from './config.js'

export const KIND_LABELS = Object.freeze({
  decision: '决议',
  todo: '待办',
  pitfall: '踩坑',
  note: '团队事实',
})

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
    if (timeoutSignal.aborted) throw new Error(`MemoraX 请求超时（${timeoutMsSafe}ms）。`)
    throw new Error(`MemoraX 请求失败：${errorDetail(error)}`)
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
    throw new Error(`MemoraX HTTP ${response.status}：${detail || '无错误详情'}`)
  }
  if (payload === null) throw new Error('MemoraX 返回了无法解析的响应。')
  if (payload.success === false) {
    throw new Error(`MemoraX 请求失败：${errorDetail(payload.error ?? payload.message) || 'success=false'}`)
  }
  return payload
}

/** Search one namespace inside the project selected by the API key. */
export async function searchProjectMemory({
  baseUrl,
  apiKey,
  namespace,
  query,
  topK = 4,
  signal,
  timeoutMs = 60000,
}) {
  const normalizedQuery = typeof query === 'string' ? query.trim() : ''
  if (normalizedQuery === '') throw new Error('query 不能为空。')
  const k = Math.min(10, Math.max(1, Number.isInteger(topK) ? topK : 4))
  const payload = await memoryxRequest({
    baseUrl,
    apiKey,
    path: '/v1/memories/search',
    method: 'POST',
    signal,
    timeoutMs,
    body: {
      user_id: namespace,
      query: normalizedQuery,
      mode: 'fast',
      output_mode: 'summary',
      top_k: k,
    },
  })
  const data = payload.data ?? {}
  if (data.status !== undefined && data.status !== 'completed') {
    throw new Error(`MemoraX 检索未完成（status=${String(data.status)}）。`)
  }
  const items = Array.isArray(data.data) ? data.data : []
  const results = items.map((item) => {
    const result = { id: item.id, memory: item.memory }
    if (typeof item.score === 'number') result.score = item.score
    if (typeof item.created_at === 'string') result.created_at = item.created_at
    if (typeof item.updated_at === 'string') result.updated_at = item.updated_at
    if (typeof item.metadata?.source === 'string') result.source = item.metadata.source
    if (typeof item.metadata?.kind === 'string') result.kind = item.metadata.kind
    return result
  })
  return { namespace, query: normalizedQuery, count: results.length, results }
}

/**
 * Submit one explicit team memory through POST /v1/memories/add, then poll
 * GET /v1/memories/add/status/{task_id}. MemoraX is the only memory store;
 * no prompt transcript is kept by this plugin.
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
    throw new Error('MemoraX 已受理写入请求，但没有返回 task_id。')
  }
  const pollBudget = Number.isFinite(pollTimeoutMs) && pollTimeoutMs >= 0 ? pollTimeoutMs : 45000
  const pollEvery = Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : 1500
  const deadline = Date.now() + pollBudget
  let lastStatus = String(accepted?.data?.status ?? 'accepted')
  while (Date.now() < deadline) {
    const waitMs = Math.max(250, Math.min(pollEvery, deadline - Date.now()))
    await delay(waitMs, signal)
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
    lastStatus = String(state?.status ?? 'unknown')
    if (lastStatus === 'success') {
      const value = { status: 'saved', namespace, kind, task_id: taskId }
      if (typeof state?.memory?.total === 'number') value.memory_count = state.memory.total
      return value
    }
    if (lastStatus === 'failed') {
      throw new Error(`MemoraX 写入失败（task_id ${taskId}）：${errorDetail(state?.error) || '未提供错误原因'}`)
    }
  }
  return { status: 'processing', namespace, kind, task_id: taskId, last_status: lastStatus }
}
