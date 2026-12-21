import test from 'node:test'
import assert from 'node:assert/strict'
import { SearchEvidenceStore } from '../src/evidence-store.js'

test('SearchEvidenceStore hides local record, eviction and verification behind one interface', () => {
  const store = new SearchEvidenceStore()
  store.record('p-contract', {
    query: 'synthetic query',
    requestedView: 'prefer_raw',
    results: [
      { id: 'm-contract-good', projection: 'raw', rawMissing: null, truncated: false, memory: 'verbatim' },
      { id: 'm-contract-unknown', projection: 'unknown', rawMissing: null, truncated: false, memory: 'unclear' },
      { id: 'm-contract-truncated', projection: 'summary', rawMissing: null, truncated: true, memory: 'short' },
    ],
  })
  const verified = store.verify('p-contract', null, [
    'm-contract-good', 'm-contract-unknown', 'm-contract-truncated', 'm-contract-missing',
  ])
  assert.deepEqual(verified.map(item => item.id), [
    'm-contract-good', 'm-contract-unknown', 'm-contract-truncated',
  ])
  assert.equal(verified[0].verified, true)
  assert.equal(verified[0].memory, 'verbatim')
  assert.equal(verified[0].truncated, false)
  assert.equal(verified[1].verified, false)
  assert.equal('memory' in verified[1], false)
  assert.equal(verified[2].verified, true, 'refactor preserves existing verification semantics')
  assert.equal(verified[2].truncated, true)
})
