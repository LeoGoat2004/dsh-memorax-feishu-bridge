import test from 'node:test'
import assert from 'node:assert/strict'
import { EVIDENCE_TTL_MS, SearchEvidenceStore, evidenceClock, resetSharedEvidenceForTests } from '../dist/src/evidence-store.js'

test('SearchEvidenceStore issues scoped refs and verifies only untruncated raw evidence', () => {
  resetSharedEvidenceForTests()
  const originalNow = evidenceClock.now
  let now = Date.parse('2026-12-21T01:00:00.000Z')
  evidenceClock.now = () => now
  const store = new SearchEvidenceStore()
  store.record('p-contract', {
    namespace: 'ns-contract',
    query: 'synthetic query',
    requestedView: 'prefer_raw',
    results: [
      { id: 'm-contract-good', projection: 'raw', rawMissing: null, truncated: false, memory: 'verbatim' },
      { id: 'm-contract-unknown', projection: 'unknown', rawMissing: null, truncated: false, memory: 'unclear' },
      { id: 'm-contract-truncated', projection: 'summary', rawMissing: null, truncated: true, memory: 'short' },
    ],
  }, { scopeKey: 'scope-a' })
  const verified = store.verify('p-contract', 'ns-contract', [
    'm-contract-good', 'm-contract-unknown', 'm-contract-truncated', 'm-contract-missing',
  ], { scopeKey: 'scope-a' })
  assert.deepEqual(verified.map(item => item.id), ['m-contract-good'])
  assert.equal(verified[0].verified, true)
  assert.equal(verified[0].memory, 'verbatim')
  assert.equal(verified[0].truncated, false)
  assert.equal(store.lookup('p-contract', 'ns-contract', 'm-contract-truncated', { scopeKey: 'scope-a' }).status, 'not_raw')
  assert.equal(store.lookup('p-contract', 'ns-contract', 'm-contract-unknown', { scopeKey: 'scope-a' }).status, 'not_raw')
  assert.equal(store.lookup('p-contract', 'ns-contract', 'm-contract-good', { scopeKey: 'other' }).status, 'scope_mismatch')
  now += EVIDENCE_TTL_MS + 1
  assert.equal(store.lookup('p-contract', 'ns-contract', 'm-contract-good', { scopeKey: 'scope-a' }).status, 'expired')
  assert.equal(store.verify('p-contract', 'ns-contract', ['m-contract-good'], { scopeKey: 'scope-a' }).length, 0)
  evidenceClock.now = originalNow
  resetSharedEvidenceForTests()
})
