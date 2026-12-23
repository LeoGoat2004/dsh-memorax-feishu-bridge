import { createHash, randomUUID } from 'node:crypto'

export const EVIDENCE_TTL_MS = 10 * 60 * 1000
export const EVIDENCE_MAX_PER_BINDING = 200

/** Test seam: production always reads the wall clock. */
export const evidenceClock = { now: () => Date.now() }

const LEDGER = Symbol.for('@memorax-hackathon/feishu-bridge/search-evidence-v2')

function ledger() {
  const holder = globalThis as any
  if (!(holder[LEDGER] && typeof holder[LEDGER] === 'object')) {
    holder[LEDGER] = {
      entries: new Map(),
      latest: new Map(),
      byBinding: new Map(),
    }
  }
  return holder[LEDGER]
}

function memoryKey(bindingId: any, namespace: any, memoryId: any) {
  return `${bindingId || ''}\0${namespace || ''}\0${memoryId}`
}

function bindingKey(bindingId: any) {
  return bindingId || '__no_binding__'
}

function contentVersion(memory: any) {
  return `sha256:${createHash('sha256').update(String(memory)).digest('hex')}`
}

function prune(now: any) {
  const state = ledger()
  for (const [ref, entry] of state.entries) {
    if (entry.expiresAt <= now) {
      state.entries.delete(ref)
      const latestRef = state.latest.get(memoryKey(entry.bindingId, entry.namespace, entry.memoryId))
      if (latestRef === ref) state.latest.delete(memoryKey(entry.bindingId, entry.namespace, entry.memoryId))
      state.byBinding.get(bindingKey(entry.bindingId))?.delete(ref)
    }
  }
}

function evictBinding(bindingId: any, limit: any) {
  const state = ledger()
  const key = bindingKey(bindingId)
  const refs = state.byBinding.get(key)
  if (!refs) return
  while (refs.size > limit) {
    const oldest = refs.values().next().value
    refs.delete(oldest)
    const entry = state.entries.get(oldest)
    state.entries.delete(oldest)
    if (entry && state.latest.get(memoryKey(entry.bindingId, entry.namespace, entry.memoryId)) === oldest) {
      state.latest.delete(memoryKey(entry.bindingId, entry.namespace, entry.memoryId))
    }
  }
}

function issue({
  bindingId = null, namespace = null, scopeKey = null, query, requestedView, results,
  filter = null, ttlMs = EVIDENCE_TTL_MS, maxPerBinding = EVIDENCE_MAX_PER_BINDING,
}: any) {
  const now = evidenceClock.now()
  prune(now)
  const state = ledger()
  const refs = state.byBinding.get(bindingKey(bindingId)) || new Set()
  state.byBinding.set(bindingKey(bindingId), refs)
  for (const item of results || []) {
    if (!item?.id) continue
    const ref = `ev-${randomUUID()}`
    const entry = {
      ref,
      bindingId,
      namespace,
      scopeKey,
      memoryId: item.id,
      query,
      requestedView,
      projection: item.projection,
      rawMissing: item.rawMissing,
      truncated: item.truncated === true,
      contentVersion: contentVersion(item.memory ?? ''),
      readAt: new Date(now).toISOString(),
      expiresAt: now + ttlMs,
      memory: item.memory,
      filter: filter ? JSON.parse(JSON.stringify(filter)) : null,
    }
    state.entries.set(ref, entry)
    state.latest.set(memoryKey(bindingId, namespace, item.id), ref)
    refs.add(ref)
    item.evidenceRef = ref
  }
  evictBinding(bindingId, maxPerBinding)
  return results
}

export function rememberSharedEvidence(namespace: any, value: any, context: any = {}) {
  return issue({
    bindingId: context.bindingId ?? null,
    namespace,
    scopeKey: context.scopeKey ?? null,
    query: value.query,
    requestedView: value.requestedView,
    results: value.results,
    filter: context.filter ?? null,
    ttlMs: context.ttlMs,
    maxPerBinding: context.maxPerBinding,
  })
}

function verdict(entry: any) {
  if (!entry.bindingId || !entry.namespace || !entry.scopeKey) return 'unknown_source'
  if (entry.projection !== 'raw') return 'not_raw'
  if (entry.rawMissing === true) return 'raw_missing'
  if (entry.truncated === true) return 'truncated'
  if (!entry.contentVersion) return 'unknown_version'
  return 'verified'
}

export class SearchEvidenceStore {
  ttlMs: number
  maxPerBinding: number

  constructor({ ttlMs = EVIDENCE_TTL_MS, maxPerBinding = EVIDENCE_MAX_PER_BINDING }: any = {}) {
    this.ttlMs = ttlMs
    this.maxPerBinding = maxPerBinding
  }

  record(bindingId: any, value: any, { scopeKey = null, filter = null }: any = {}) {
    issue({
      bindingId,
      namespace: value.namespace ?? null,
      scopeKey,
      query: value.query,
      requestedView: value.requestedView,
      results: value.results,
      filter,
      ttlMs: this.ttlMs,
      maxPerBinding: this.maxPerBinding,
    })
    return value
  }

  lookup(bindingId: any, namespace: any, locator: any, { scopeKey = null }: any = {}) {
    const now = evidenceClock.now()
    const state = ledger()
    const entry = typeof locator !== 'string' || !locator ? null
      : locator.startsWith('ev-')
        ? state.entries.get(locator)
        : state.entries.get(state.latest.get(memoryKey(bindingId, namespace, locator)) || '')
    if (!entry) return { status: 'not_found' }
    if (entry.bindingId !== bindingId || entry.namespace !== namespace) return { status: 'unknown_source' }
    if (!scopeKey || entry.scopeKey !== scopeKey) return { status: 'scope_mismatch' }
    if (entry.expiresAt <= now) return { status: 'expired', entry }
    const status = verdict(entry)
    if (status !== 'verified') return { status, entry }
    return { status: 'verified', entry }
  }

  verify(bindingId: any, namespace: any, ids: any, options = {}) {
    const verified = []
    for (const locator of ids) {
      if (typeof locator !== 'string' || !locator) continue
      const lookup = this.lookup(bindingId, namespace, locator, options)
      if (lookup.status !== 'verified') continue
      const entry = lookup.entry
      verified.push({
        id: entry.memoryId,
        evidenceRef: entry.ref,
        query: entry.query,
        requestedView: entry.requestedView,
        projection: entry.projection,
        rawMissing: entry.rawMissing,
        truncated: entry.truncated,
        contentVersion: entry.contentVersion,
        readAt: entry.readAt,
        expiresAt: entry.expiresAt,
        verified: true,
        memory: entry.memory,
      })
    }
    return verified
  }

  /** Remove one entry after a controlled scope revocation or session reset. */
  invalidate(bindingId: any, namespace: any, locator: any) {
    const state = ledger()
    const ref = typeof locator === 'string' && locator.startsWith('ev-')
      ? locator
      : state.latest.get(memoryKey(bindingId, namespace, locator)) || null
    if (!ref) return false
    const entry = state.entries.get(ref)
    state.entries.delete(ref)
    if (entry) {
      const key = memoryKey(entry.bindingId, entry.namespace, entry.memoryId)
      if (state.latest.get(key) === ref) state.latest.delete(key)
      state.byBinding.get(bindingKey(entry.bindingId))?.delete(ref)
    }
    return Boolean(entry)
  }
}

export function resetSharedEvidenceForTests() {
  const state = ledger()
  state.entries.clear()
  state.latest.clear()
  state.byBinding.clear()
}
