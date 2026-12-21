const SHARED_EVIDENCE = Symbol.for('@memorax-hackathon/feishu-bridge/search-evidence-v1')

function sharedEvidence() {
  if (!(globalThis[SHARED_EVIDENCE] instanceof Map)) globalThis[SHARED_EVIDENCE] = new Map()
  return globalThis[SHARED_EVIDENCE]
}

function evictOldest(map, limit) {
  while (map.size > limit) map.delete(map.keys().next().value)
}

/**
 * Keep verified Search hits in memory for same-process bridge instances.
 * The shared half is intentionally discovered through a process symbol so the
 * standalone plugin and MGMN's installed connection-service see one store.
 */
export function rememberSharedEvidence(namespace, value) {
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
  evictOldest(evidence, 2000)
}

export class SearchEvidenceStore {
  #local = new Map()

  record(projectId, value) {
    for (const item of value.results) {
      if (!item.id) continue
      this.#local.set(`${projectId}:${item.id}`, {
        projectId, id: item.id, query: value.query, requestedView: value.requestedView,
        projection: item.projection, rawMissing: item.rawMissing,
        truncated: item.truncated === true, memory: item.memory,
      })
    }
    evictOldest(this.#local, 1000)
  }

  verify(projectId, namespace, ids) {
    const shared = globalThis[SHARED_EVIDENCE]
    const sharedEvidence = shared instanceof Map ? shared : null
    const verified = []
    for (const id of ids) {
      if (typeof id !== 'string' || !id) continue
      const entry = this.#local.get(`${projectId}:${id}`)
        ?? (namespace && sharedEvidence ? sharedEvidence.get(`${namespace}:${id}`) : undefined)
      if (!entry) continue
      const usable = entry.projection !== 'unknown' && entry.rawMissing !== true
      verified.push({
        id: entry.id, query: entry.query, requestedView: entry.requestedView,
        projection: entry.projection, rawMissing: entry.rawMissing,
        truncated: entry.truncated, verified: usable,
        ...(usable ? { memory: entry.memory } : {}),
      })
    }
    return verified
  }
}
