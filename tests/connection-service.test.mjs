import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createConnectionService } from '../dist/src/connection-service.js'

test('connection service binds and routes projects without touching unrelated bots', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-bridge-service-'))
  try {
    const registryPath = path.join(temp, 'bindings.json')
    fs.writeFileSync(registryPath, JSON.stringify({ version: 1, bindings: {} }))
    const secrets = new Map()
    const credentials = { set: async (ref, value) => secrets.set(ref, value), get: ref => secrets.get(ref), describe: async ref => ({ configured: secrets.has(ref) }), readRecord: async () => undefined }
    const bots = [
      { id: 'managed-1', platform: 'lark', label: 'managed-agent', appId: 'cli_one', enabled: true, access: { chats: ['oc_existing'] } },
      { id: 'other-1', platform: 'lark', label: 'unrelated-agent', appId: 'cli_other', enabled: true, access: { chats: ['oc_other'] } }
    ]
    const connector = { list: () => bots, get: id => bots.find(bot => bot.id === id), update: async (id, patch) => { Object.assign(bots.find(bot => bot.id === id), patch) }, state: () => ({ kind: 'ready' }) }
    const ctx = { get: name => ({ credentials, imConnector: connector }[name]) }
    const service = createConnectionService(ctx, {
      stateDir: path.join(temp, 'state'),
      config: { registryPath },
      credentialPrefix: 'SCOPED_PREFIX_',
      isManagedBot: bot => bot.label.startsWith('managed-')
    })
    const key = 'synthetic-key-value-not-a-real-secret'
    const bound = await service.bind({ apiKey: key, projectName: 'Project One', projectId: 'p-external-1', chatId: 'oc_new', chatName: 'Team Chat' })
    assert.equal(bound.chatName, 'Team Chat')
    assert.deepEqual(bots[0].access.chats, ['oc_existing', 'oc_new'])
    assert.deepEqual(bots[1].access.chats, ['oc_other'], 'unmanaged bot keeps its own state')
    const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'))
    const record = Object.values(registry.bindings)[0]
    assert.match(record.credentialRef, /^SCOPED_PREFIX_/)
    assert.equal(secrets.get(record.credentialRef), key)
    const channel = await service.forProject('p-external-1')
    assert.equal(channel.namespace, bound.namespace)
    assert.equal(channel.chatName, 'Team Chat')
    const status = await service.status()
    assert.equal(status.channels.length, 1)
    assert.equal(status.bots.find(bot => bot.id === 'other-1').managed, false)
    assert.equal(status.bots.find(bot => bot.id === 'managed-1').managed, true)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
})
