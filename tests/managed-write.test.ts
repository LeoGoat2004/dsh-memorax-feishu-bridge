import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../src/index.js'
import { teamNamespaceForChat } from '../src/feishu-session.js'

const SCHEMA_KEYS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items',
  'enum', 'const', 'description', 'title', 'default', 'examples',
])
function assertHostSchema(node: any, where: any) {
  if (node === undefined) return
  assert.equal(typeof node, 'object', `${where} must be an object`)
  assert.ok(!Array.isArray(node), `${where} must not be an array`)
  for (const key of Object.keys(node)) {
    assert.ok(SCHEMA_KEYS.has(key), `${where} uses unsupported JSON Schema keyword ${key}`)
  }
  if (node.properties) for (const [key, schema] of Object.entries(node.properties)) assertHostSchema(schema, `${where}.properties.${key}`)
  if (node.items !== undefined) assertHostSchema(node.items, `${where}.items`)
  if (node.oneOf !== undefined) {
    assert.ok(Array.isArray(node.oneOf) && node.oneOf.length > 0, `${where}.oneOf must be a non-empty array`)
    node.oneOf.forEach((schema: any, index: any) => assertHostSchema(schema, `${where}.oneOf[${index}]`))
  }
}

function jsonResponse(payload: any, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

test('managed bot direct write is blocked before Add and view parameters stay narrow', async (t: any) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-bridge-managed-write-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const registryPath = path.join(temp, 'bindings.json')
  const namespace = teamNamespaceForChat('oc_group_a')
  const projectId = 'p-aaaaaaaaaaaa'
  fs.writeFileSync(registryPath, JSON.stringify({
    version: 1,
    bindings: {
      [namespace]: {
        projectId, projectName: 'Synthetic Project', projectRef: null,
        credentialRef: 'MEMORAX_MGMN_SYNTHETIC',
        managed: { owner: 'mgmn', protocolVersion: 2, namespacePrefix: 't4-feishugroup-', projectId },
      },
    },
  }))
  const tools = new Map()
  let resolvedCredentials = 0
  const chat = { key: 'lark:cli_test|oc_group_a', bot: 'lark:cli_test', ref: { id: 'oc_group_a', type: 'group' } }
  const record = { key: 'im:dispatcher:im-connector:bot-a', bindings: [{ chat: chat.key, writable: true }] }
  const trigger = { key: 'lark:cli_test|om_synthetic_1', chat, sender: { self: false } }
  const ctx = {
    tools: { register(definition: any) { tools.set(definition.name, definition); return () => tools.delete(definition.name) } },
    credentials: {
      async resolve() { resolvedCredentials += 1; return { value: 'synthetic-key-not-real' } },
    },
    im: { sessions: { of: (id: any) => id === 's1' ? record : undefined, trigger: () => trigger } },
  }
  apply(ctx, { registryPath })
  assert.deepEqual([...tools.keys()].sort(), ['memorax_feishu_project_status', 'memorax_feishu_remember', 'memorax_feishu_search'])
  for (const [name, definition] of tools) {
    assertHostSchema(definition.parameters, `${name}.parameters`)
    assertHostSchema(definition.output.schema, `${name}.output.schema`)
  }
  assert.equal(Object.hasOwn(tools.get('memorax_feishu_search').parameters.properties, 'workRef'), false,
    'without a trusted work-session mapping the standalone tool does not offer a workRef option')
  assert.match(tools.get('memorax_feishu_search').description, /没有可信工作写入会话映射/)

  const originalFetch = globalThis.fetch
  const calls: any[] = []
  globalThis.fetch = async (url: any, options = {}) => {
    calls.push({ url, body: options.body ? JSON.parse(options.body as string) : undefined })
    return jsonResponse({ success: true, data: { status: 'completed', output_mode: 'raw', data: [{ id: 'm-raw', memory: 'verbatim synthetic text' }] } })
  }
  t.after(() => { globalThis.fetch = originalFetch })

  const searched = await tools.get('memorax_feishu_search').execute({ query: 'synthetic', view: 'raw' }, { agent: { id: 's1' } })
  assert.equal(searched.requestedView, 'raw')
  assert.equal(searched.results[0].projection, 'raw')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.output_mode, 'raw')
  assert.equal(calls[0].body.mode, 'fast')
  assert.equal('return_raw_text' in calls[0].body, false)
  assert.equal(resolvedCredentials, 1)

  await assert.rejects(() => tools.get('memorax_feishu_search').execute({ query: 'synthetic', workRef: 'wk-synthetic' }, { agent: { id: 's1' } }), /没有该工作的可信写入会话映射/)
  await assert.rejects(() => tools.get('memorax_feishu_search').execute({ query: 'synthetic', top_k: 11 }, { agent: { id: 's1' } }), /top_k/)
  await assert.rejects(() => tools.get('memorax_feishu_search').execute({ query: 'synthetic', top_k: 0 }, { agent: { id: 's1' } }), /top_k/)
  assert.equal(calls.length, 1)

  const before = calls.length
  await assert.rejects(
    () => tools.get('memorax_feishu_remember').execute({ kind: 'decision', content: 'synthetic proposal', confirmed: true }, { agent: { id: 's1' } }),
    /Bot 自动直写已关闭/
  )
  assert.equal(calls.length, before, 'no Memorax request is sent for a managed bot direct write')
  assert.equal(resolvedCredentials, 1, 'credential resolution is not reached for a blocked managed write')
  assert.equal(JSON.parse(fs.readFileSync(registryPath, 'utf8')).bindings[namespace].managed.owner, 'mgmn')

  const emptyText = tools.get('memorax_feishu_search').output.render({}, {
    query: 'q', requestedView: 'summary', count: 0, results: [], truncated: false, projectName: 'Synthetic Project',
  })[0].text
  assert.match(emptyText, /本次未检索到/)
  assert.doesNotMatch(emptyText, /团队记忆里没有/)
})
