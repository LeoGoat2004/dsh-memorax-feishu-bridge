import test from 'node:test'
import assert from 'node:assert/strict'
import { searchProjectMemory } from '../src/memorax-client.js'

function mockFetch(t: any, responder: any) {
  const original = globalThis.fetch
  const calls: any[] = []
  globalThis.fetch = async (url: any, options = {}) => {
    const body = options.body ? JSON.parse(options.body as string) : undefined
    calls.push({ url, method: options.method, body, headers: options.headers })
    return responder({ url, options, body })
  }
  t.after(() => { globalThis.fetch = original })
  return calls
}

function jsonResponse(payload: any, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

function completed(items: any, extra = {}) {
  return jsonResponse({ success: true, data: { status: 'completed', data: items, ...extra } })
}

const base = {
  baseUrl: 'http://synthetic.invalid', apiKey: 'synthetic-key-not-real',
  namespace: 'synthetic-domain', query: '  synthetic question  ', topK: 4,
}

test('each local view emits exactly one compatible fast Search request', async (t: any) => {
  const calls = mockFetch(t, () => completed([]))
  for (const view of ['summary', 'facts', 'prefer_raw', 'raw']) {
    const value = await searchProjectMemory({ ...base, view })
    assert.equal(value.count, 0)
    assert.equal(value.requestedView, view)
    assert.deepEqual(value.results, [])
    const body = calls.at(-1).body
    assert.equal(body.mode, 'fast')
    assert.equal(body.user_id, 'synthetic-domain')
    assert.equal(body.query, 'synthetic question')
    assert.equal(body.top_k, 4)
    if (view === 'summary') {
      assert.equal(body.output_mode, 'summary')
      assert.equal('return_raw_text' in body, false)
    } else if (view === 'facts') {
      assert.equal(body.output_mode, 'facts')
      assert.equal('return_raw_text' in body, false)
    } else if (view === 'prefer_raw') {
      assert.equal(body.output_mode, 'summary')
      assert.equal(body.return_raw_text, true)
    } else {
      assert.equal(body.output_mode, 'raw')
      assert.equal('return_raw_text' in body, false)
    }
  }
  assert.equal(calls.length, 4)
  await assert.rejects(() => searchProjectMemory({ ...base, view: 'automatic-raw-please' }), /不支持的检索视图/)
  await assert.rejects(() => searchProjectMemory({ ...base, topK: 11 }), /top_k/)
  await assert.rejects(() => searchProjectMemory({ ...base, topK: 2.5 }), /top_k/)
  await assert.rejects(() => searchProjectMemory({ ...base, query: '   ' }), /1–1024/)
  await assert.rejects(() => searchProjectMemory({ ...base, query: 'x'.repeat(1025) }), /1–1024/)
  assert.equal(calls.length, 4)
})

test('projection is labelled from response evidence and never assumed raw', async (t: any) => {
  let payload = completed([{ id: 'm1', memory: 'summary text', metadata: { source: 'synthetic', kind: 'note' } }])
  mockFetch(t, () => payload)
  let value = await searchProjectMemory({ ...base, view: 'summary' })
  assert.equal(value.results[0].projection, 'summary')
  assert.equal(value.results[0].rawMissing, null)
  assert.equal(value.results[0].truncated, false)
  assert.equal(value.results[0].memory, 'summary text')
  assert.equal(value.results[0].source, 'synthetic')

  payload = completed([{ id: 'm2', memory: 'one fact' }])
  value = await searchProjectMemory({ ...base, view: 'facts' })
  assert.equal(value.results[0].projection, 'fact')

  payload = completed([{ id: 'm3', memory: 'fallback summary', raw_text_missing: true }])
  value = await searchProjectMemory({ ...base, view: 'prefer_raw' })
  assert.equal(value.results[0].projection, 'summary')
  assert.equal(value.results[0].rawMissing, true)
  assert.equal(value.results[0].memory, 'fallback summary')

  payload = completed([{ id: 'm4', memory: 'summary fallback field', raw_text: 'verbatim projection' }])
  value = await searchProjectMemory({ ...base, view: 'prefer_raw' })
  assert.equal(value.results[0].projection, 'raw')
  assert.equal(value.results[0].memory, 'verbatim projection')
  assert.equal(value.results[0].rawMissing, null)

  payload = completed([{ id: 'm5', memory: 'shape not confirmed' }])
  value = await searchProjectMemory({ ...base, view: 'raw' })
  assert.equal(value.results[0].projection, 'unknown')
  assert.equal(value.results[0].memory, 'shape not confirmed')

  payload = completed([{ id: 'm6', memory: 'explicit raw field' }], { output_mode: 'raw' })
  value = await searchProjectMemory({ ...base, view: 'raw' })
  assert.equal(value.results[0].projection, 'raw')
  assert.equal(value.results[0].rawMissing, null)
})

test('missing structures are errors, empty arrays are valid, and truncation is explicit', async (t: any) => {
  let payload = completed([])
  mockFetch(t, () => payload)
  assert.equal((await searchProjectMemory(base)).count, 0)

  payload = jsonResponse({ success: true, data: { status: 'completed' } })
  await assert.rejects(() => searchProjectMemory(base), /缺少结果数组/)
  payload = completed([null])
  await assert.rejects(() => searchProjectMemory(base), /不是对象/)
  payload = completed([{ id: 'm', memory: 42 }])
  await assert.rejects(() => searchProjectMemory(base), /缺少可读文本/)
  payload = jsonResponse({ success: true, data: { status: 'processing', data: [] } })
  await assert.rejects(() => searchProjectMemory(base), /检索未完成/)

  payload = completed([
    { id: 'a', memory: '1234567' },
    { id: 'b', memory: 'abcdefg' },
    { id: 'c', memory: 'uvwxyz' },
  ])
  const value = await searchProjectMemory({ ...base, maxItemChars: 5, maxRoundChars: 8 })
  assert.equal(value.results[0].memory, '12345')
  assert.equal(value.results[0].truncated, true)
  assert.equal(value.results[1].memory, 'abc')
  assert.equal(value.results[1].truncated, true)
  assert.equal(value.results[2].memory, '')
  assert.equal(value.results[2].truncated, true)
  assert.equal(value.truncated, true)
})

test('trusted work filters are encoded narrowly and a timeout is not an empty result', async (t: any) => {
  const calls = mockFetch(t, () => completed([]))
  await searchProjectMemory({
    ...base,
    workFilter: { sessionId: 'synthetic-submission-1', createdAtGte: '2026-01-01T00:00:00Z' },
  })
  assert.deepEqual(calls.at(-1).body.filters, {
    and: [
      { session_id: { eq: 'synthetic-submission-1' } },
      { created_at: { gte: '2026-01-01T00:00:00Z' } },
    ],
  })
  await assert.rejects(() => searchProjectMemory({ ...base, workFilter: { sessionId: '  ' } }), /缺少合法的写入会话映射/)
  await assert.rejects(() => searchProjectMemory({ ...base, workFilter: { sessionId: 's', createdAtGte: 'not-a-date' } }), /起始时间/)
  assert.equal(calls.length, 1)

  globalThis.fetch = async (_url: any, options: any) => await new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
  })
  await assert.rejects(() => searchProjectMemory({ ...base, timeoutMs: 20 }), /请求超时/)
})
