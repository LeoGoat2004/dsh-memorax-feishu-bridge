import { createHash, randomUUID } from 'node:crypto';
export const SEARCH_EVIDENCE_VERSION = 2;
export const EVIDENCE_TTL_MS = 10 * 60 * 1000;
export const EVIDENCE_MAX_PER_PROJECT = 200;
/** Test seam: production always reads the wall clock. */
export const evidenceClock = { now: () => Date.now() };
const LEDGER = Symbol.for('@memorax-hackathon/feishu-bridge/search-evidence-v2');
function ledger() {
    if (!(globalThis[LEDGER] && typeof globalThis[LEDGER] === 'object')) {
        globalThis[LEDGER] = {
            entries: new Map(),
            latest: new Map(),
            byProject: new Map(),
        };
    }
    return globalThis[LEDGER];
}
function memoryKey(projectId, namespace, memoryId) {
    return `${projectId || ''}\0${namespace || ''}\0${memoryId}`;
}
function projectKey(projectId) {
    return projectId || '__no_project__';
}
function contentVersion(memory) {
    return `sha256:${createHash('sha256').update(String(memory)).digest('hex')}`;
}
function prune(now) {
    const state = ledger();
    for (const [ref, entry] of state.entries) {
        if (entry.expiresAt <= now) {
            state.entries.delete(ref);
            const latestRef = state.latest.get(memoryKey(entry.projectId, entry.namespace, entry.memoryId));
            if (latestRef === ref)
                state.latest.delete(memoryKey(entry.projectId, entry.namespace, entry.memoryId));
            state.byProject.get(projectKey(entry.projectId))?.delete(ref);
        }
    }
}
function evictProject(projectId, limit) {
    const state = ledger();
    const key = projectKey(projectId);
    const refs = state.byProject.get(key);
    if (!refs)
        return;
    while (refs.size > limit) {
        const oldest = refs.values().next().value;
        refs.delete(oldest);
        const entry = state.entries.get(oldest);
        state.entries.delete(oldest);
        if (entry && state.latest.get(memoryKey(entry.projectId, entry.namespace, entry.memoryId)) === oldest) {
            state.latest.delete(memoryKey(entry.projectId, entry.namespace, entry.memoryId));
        }
    }
}
function issue({ projectId = null, namespace = null, scopeKey = null, query, requestedView, results, workFilter = null, ttlMs = EVIDENCE_TTL_MS, maxPerProject = EVIDENCE_MAX_PER_PROJECT, }) {
    const now = evidenceClock.now();
    prune(now);
    const state = ledger();
    const refs = state.byProject.get(projectKey(projectId)) || new Set();
    state.byProject.set(projectKey(projectId), refs);
    for (const item of results || []) {
        if (!item?.id)
            continue;
        const ref = `ev-${randomUUID()}`;
        const entry = {
            ref,
            projectId,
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
            workFilter: workFilter ? JSON.parse(JSON.stringify(workFilter)) : null,
        };
        state.entries.set(ref, entry);
        state.latest.set(memoryKey(projectId, namespace, item.id), ref);
        refs.add(ref);
        item.evidenceRef = ref;
    }
    evictProject(projectId, maxPerProject);
    return results;
}
export function rememberSharedEvidence(namespace, value, context = {}) {
    return issue({
        projectId: context.projectId ?? null,
        namespace,
        scopeKey: context.scopeKey ?? null,
        query: value.query,
        requestedView: value.requestedView,
        results: value.results,
        workFilter: context.workFilter ?? null,
        ttlMs: context.ttlMs,
        maxPerProject: context.maxPerProject,
    });
}
function verdict(entry) {
    if (!entry.projectId || !entry.namespace || !entry.scopeKey)
        return 'unknown_source';
    if (entry.projection !== 'raw')
        return 'not_raw';
    if (entry.rawMissing === true)
        return 'raw_missing';
    if (entry.truncated === true)
        return 'truncated';
    if (!entry.contentVersion)
        return 'unknown_version';
    return 'verified';
}
export class SearchEvidenceStore {
    ttlMs;
    maxPerProject;
    constructor({ ttlMs = EVIDENCE_TTL_MS, maxPerProject = EVIDENCE_MAX_PER_PROJECT } = {}) {
        this.ttlMs = ttlMs;
        this.maxPerProject = maxPerProject;
    }
    record(projectId, value, { scopeKey = null, workFilter = null } = {}) {
        issue({
            projectId,
            namespace: value.namespace ?? null,
            scopeKey,
            query: value.query,
            requestedView: value.requestedView,
            results: value.results,
            workFilter,
            ttlMs: this.ttlMs,
            maxPerProject: this.maxPerProject,
        });
        return value;
    }
    lookup(projectId, namespace, locator, { scopeKey = null } = {}) {
        const now = evidenceClock.now();
        const state = ledger();
        const entry = typeof locator !== 'string' || !locator ? null
            : locator.startsWith('ev-')
                ? state.entries.get(locator)
                : state.entries.get(state.latest.get(memoryKey(projectId, namespace, locator)) || '');
        if (!entry)
            return { status: 'not_found' };
        if (entry.projectId !== projectId || entry.namespace !== namespace)
            return { status: 'unknown_source' };
        if (!scopeKey || entry.scopeKey !== scopeKey)
            return { status: 'scope_mismatch' };
        if (entry.expiresAt <= now)
            return { status: 'expired', entry };
        const status = verdict(entry);
        if (status !== 'verified')
            return { status, entry };
        return { status: 'verified', entry };
    }
    verify(projectId, namespace, ids, options = {}) {
        const verified = [];
        for (const locator of ids) {
            if (typeof locator !== 'string' || !locator)
                continue;
            const lookup = this.lookup(projectId, namespace, locator, options);
            if (lookup.status !== 'verified')
                continue;
            const entry = lookup.entry;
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
            });
        }
        return verified;
    }
    /** Remove one entry after a controlled scope revocation or session reset. */
    invalidate(projectId, namespace, locator) {
        const state = ledger();
        const ref = typeof locator === 'string' && locator.startsWith('ev-')
            ? locator
            : state.latest.get(memoryKey(projectId, namespace, locator)) || null;
        if (!ref)
            return false;
        const entry = state.entries.get(ref);
        state.entries.delete(ref);
        if (entry) {
            const key = memoryKey(entry.projectId, entry.namespace, entry.memoryId);
            if (state.latest.get(key) === ref)
                state.latest.delete(key);
            state.byProject.get(projectKey(entry.projectId))?.delete(ref);
        }
        return Boolean(entry);
    }
}
export function resetSharedEvidenceForTests() {
    const state = ledger();
    state.entries.clear();
    state.latest.clear();
    state.byProject.clear();
}
//# sourceMappingURL=evidence-store.js.map