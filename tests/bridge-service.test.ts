import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createConnectionService } from '../src/connection-service.js'
import { registerStandaloneTools } from '../src/standalone-tools.js'

function harness(t: any) {
  const credentials = new Map<string, string>()
  const ctx = {
    get(name: string) {
      if (name === 'credentials') {
        return {
          describe: async (ref: string) => ({ configured: credentials.has(ref) }),
          resolve: async (ref: string) => credentials.has(ref) ? { value: credentials.get(ref) } : null,
          set: async (ref: string, value: string) => { credentials.set(ref, value) },
          unset: async (ref: string) => { credentials.delete(ref) },
        }
      }
      if (name === 'dshIm') {
        return {
          listBots: async () => [{ botId: 'bot-demo', channel: 'feishu', label: 'Demo Bot' }],
          describeConversation: async (sessionId: string) => sessionId === 'session-demo' ? {
            channel: 'feishu', botId: 'bot-demo', chatId: 'oc_demo', chatType: 'group',
            conversationKey: 'group:oc_demo:managed:root-demo', senderIsBot: false, chatTitle: 'Demo Group',
          } : null,
        }
      }
      return undefined
    },
  }
  const dir = fs.mkdtemp(path.join(os.tmpdir(), 'feishu-bridge-test-'))
  return { ctx, credentials, dir }
}

test('neutral bridge binds, reads and unbinds without host project fields', async (t: any) => {
  const { ctx, credentials, dir } = harness(t)
  const root = await dir
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = createConnectionService(ctx, {
    config: { baseUrl: 'http://synthetic.invalid', namespacePrefix: 'test-feishu-', registryPath: path.join(root, 'bindings.json') },
    credentialPrefix: 'MEMORAX_BRIDGE_',
  })
  const bound = await service.bind({
    bindingId: 'b-demo', apiKey: 'synthetic-key-1234567890', label: 'Demo Memory',
    chatId: 'oc_demo', chatName: 'Demo Group', botIds: ['bot-demo'],
  })
  assert.equal(bound.bindingId, 'b-demo')
  assert.match(bound.namespace, /^test-feishu-[0-9a-f]{16}$/)
  assert.equal((await service.getBinding('b-demo')).chatId, 'oc_demo')
  assert.equal((await service.bindingForChat('oc_demo'))?.bindingId, 'b-demo')
  assert.equal((await service.status()).memorax.configured, true)

  const raw = await fs.readFile(path.join(root, 'bindings.json'), 'utf8')
  assert.equal(/\b(projectId|projectName|managed|owner|mgmn|MEMORAX_MGMN_)\b/.test(raw), false)
  const stored = JSON.parse(raw)
  assert.equal(stored.version, 1)
  assert.equal(Object.keys(stored.bindings).length, 1)
  assert.equal(stored.bindings['b-demo'].credentialRef.startsWith('MEMORAX_BRIDGE_'), true)

  const removed = await service.unbind('b-demo')
  assert.deepEqual(removed, { ok: true, removed: 1 })
  assert.equal(await service.getBinding('b-demo'), null)
  assert.equal(credentials.size, 0)
})

test('a chat conflict requires explicit replacement and host-owned credentials survive unbind', async (t: any) => {
  const { ctx, credentials, dir } = harness(t)
  const root = await dir
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = createConnectionService(ctx, {
    config: { baseUrl: 'http://synthetic.invalid', namespacePrefix: 'test-feishu-', registryPath: path.join(root, 'bindings.json') },
  })
  credentials.set('USER_OWNED_REF', 'synthetic-key-1234567890')
  await service.bind({
    bindingId: 'b-first', credentialRef: 'USER_OWNED_REF', label: 'First',
    chatId: 'oc_demo', chatName: 'Demo Group', botIds: ['bot-demo'],
  })
  await assert.rejects(
    service.bind({ bindingId: 'b-second', credentialRef: 'USER_OWNED_REF', chatId: 'oc_demo', chatName: 'Demo Group', botIds: ['bot-demo'] }),
    (error: any) => error.code === 'ALREADY_BOUND' && error.status === 409,
  )
  const replaced = await service.bind({
    bindingId: 'b-second', credentialRef: 'USER_OWNED_REF', label: 'Second',
    chatId: 'oc_demo', chatName: 'Demo Group', botIds: ['bot-demo'], replaceExisting: true,
  })
  assert.equal(replaced.bindingId, 'b-second')
  const all = await service.listBindings()
  assert.deepEqual(all.map(binding => binding.bindingId), ['b-second'])
  await service.unbind('b-second')
  assert.equal(credentials.get('USER_OWNED_REF'), 'synthetic-key-1234567890')
})

test('standalone tools can bind and inspect the current Feishu chat without another plugin', async (t: any) => {
  const { ctx, credentials, dir } = harness(t)
  const root = await dir
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  credentials.set('USER_OWNED_REF', 'synthetic-key-1234567890')
  const definitions = new Map<string, any>()
  const toolsCtx = {
    ...ctx,
    tools: { register: (definition: any) => { definitions.set(definition.name, definition); return () => {} } },
  }
  const service = createConnectionService(toolsCtx, {
    config: { baseUrl: 'http://synthetic.invalid', namespacePrefix: 'test-feishu-', registryPath: path.join(root, 'bindings.json') },
  })
  const dispose = registerStandaloneTools(toolsCtx, service)
  const exec = { agent: { id: 'session-demo' } }
  assert.ok(definitions.has('memorax_feishu_bind'))
  assert.ok(definitions.has('memorax_feishu_search'))
  const bound = await definitions.get('memorax_feishu_bind').execute(
    { credentialRef: 'USER_OWNED_REF', label: 'Standalone' }, exec,
  )
  assert.equal(bound.chatId, 'oc_demo')
  assert.equal(bound.bindingId.startsWith('feishu-'), true)
  const status = await definitions.get('memorax_feishu_status').execute({}, exec)
  assert.equal(status.bound, true)
  assert.equal(status.label, 'Standalone')
  assert.equal(service.status() instanceof Promise, true)
  dispose()
})
