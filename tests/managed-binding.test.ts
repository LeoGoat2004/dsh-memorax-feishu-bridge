import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createConnectionService } from '../src/connection-service.js'
import { searchProjectMemory } from '../src/memorax-client.js'
import { teamNamespaceForChat } from '../src/feishu-session.js'

function fixture(t: any, { failConnector = false } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-bridge-managed-binding-'))
  const registryPath = path.join(temp, 'bindings.json')
  const stateDir = path.join(temp, 'state')
  const secrets = new Map()
  const credentials = {
    set: async (ref: any, value: any) => secrets.set(ref, value),
    resolve: async (ref: any) => ({ value: secrets.get(ref) }),
    describe: async (ref: any) => ({ configured: secrets.has(ref) }),
    readRecord: async () => undefined,
  }
  const bots = [
    { id: 'bot-a', platform: 'lark', label: 'A', enabled: true, access: { chats: [] } },
    { id: 'bot-b', platform: 'lark', label: 'B', enabled: true, access: { chats: ['oc_existing'] } },
    { id: 'bot-unmanaged', platform: 'lark', label: 'U', enabled: true, access: { chats: [] } },
  ]
  let shouldFail = failConnector
  const connector = {
    list: () => bots,
    get: (id: any) => bots.find(bot => bot.id === id),
    state: () => ({ kind: 'running' }),
    update: async (id: any, patch: any) => {
      if (shouldFail) { const failure: any = new Error('synthetic connector write failure'); failure.code = 'SYNTHETIC'; throw failure }
      Object.assign(bots.find(bot => bot.id === id)!, patch)
    },
  }
  const ctx: any = { get: (name: any) => ({ credentials, imConnector: connector } as Record<string, any>)[name] }
  const service = createConnectionService(ctx, {
    stateDir, config: { registryPath }, credentialPrefix: 'MEMORAX_MGMN_', managed: true,
    isManagedBot: (bot: any) => bot.platform === 'lark' && bot.id !== 'bot-unmanaged',
  })
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  return {
    temp, registryPath, stateDir, secrets, bots, connector, credentials, service,
    setFail(value: any) { shouldFail = value },
  }
}

test('managed bind stores stable project ID, display name and shared protocol metadata', async (t: any) => {
  const f = fixture(t)
  const key = 'synthetic-key-for-binding-test'
  const bound = await f.service.bind({
    apiKey: key, projectId: 'p-aaaaaaaaaaaa', projectName: 'Project Display', projectRef: 'external-ref-7',
    chatId: 'oc_chat_new', chatName: 'Synthetic Chat', botIds: ['bot-a'],
  })
  assert.equal(bound.projectId, 'p-aaaaaaaaaaaa')
  assert.equal(bound.ok, true)
  const registry = JSON.parse(fs.readFileSync(f.registryPath, 'utf8'))
  const binding = registry.bindings[bound.namespace]
  assert.equal(binding.projectId, 'p-aaaaaaaaaaaa')
  assert.equal(binding.projectName, 'Project Display')
  assert.equal(binding.projectRef, 'external-ref-7')
  assert.match(binding.credentialRef, /^MEMORAX_MGMN_/)
  assert.deepEqual(binding.managed, {
    owner: 'mgmn', protocolVersion: 2, namespacePrefix: 't4-feishugroup-', projectId: 'p-aaaaaaaaaaaa',
  })
  assert.equal(f.secrets.get(binding.credentialRef), key)
  assert.deepEqual(f.bots[0].access.chats, ['oc_chat_new'])
  assert.deepEqual(f.bots[1].access.chats, ['oc_existing'], 'unapproved managed bot is untouched')
  assert.deepEqual(f.bots[2].access.chats, [], 'unmanaged bot is untouched')
  const channel = await f.service.forProject('p-aaaaaaaaaaaa')
  assert.ok(channel)
  assert.equal(channel.managed, true)
  assert.equal(channel.namespace, bound.namespace)
  assert.equal(fs.existsSync(path.join(f.stateDir, 'binding-pending.json')), false)

  await assert.rejects(() => f.service.bind({
    apiKey: key, projectId: 'p-aaaaaaaaaaaa', projectName: 'Project Display',
    chatId: 'oc_other_chat', chatName: 'Other', botIds: ['bot-a'],
  }), /一个项目只连接一个群|另一个飞书群|一群一项目/)
  await assert.rejects(() => f.service.bind({
    apiKey: key, projectId: 'p-bbbbbbbbbbbb', projectName: 'Other Project',
    chatId: 'oc_chat_new', chatName: 'Synthetic Chat', botIds: ['bot-a'],
  }), /已绑定到另一个/)
  await assert.rejects(() => f.service.bind({
    apiKey: key, projectId: 'p-cccccccccccc', projectName: 'Forged',
    chatId: 'oc_forged', chatName: 'Forged', botIds: ['bot-unmanaged'],
  }), /未获本项目批准/)
  assert.equal(JSON.parse(fs.readFileSync(f.registryPath, 'utf8')).bindings[bound.namespace].projectId, 'p-aaaaaaaaaaaa')
  assert.deepEqual(f.bots[1].access.chats, ['oc_existing'])
})

test('serialised binds cannot overwrite the same chat and a half bind is reported then recoverable', async (t: any) => {
  const f = fixture(t)
  const results = await Promise.allSettled([
    f.service.bind({ apiKey: 'synthetic-key-one-for-race-0001', projectId: 'p-111111111111', projectName: 'One', chatId: 'oc_race', chatName: 'Race', botIds: ['bot-a'] }),
    f.service.bind({ apiKey: 'synthetic-key-two-for-race-0002', projectId: 'p-222222222222', projectName: 'Two', chatId: 'oc_race', chatName: 'Race', botIds: ['bot-a'] }),
  ])
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1)
  assert.equal(results.filter(item => item.status === 'rejected').length, 1)
  assert.match((results.find(item => item.status === 'rejected') as any).reason.message, /已绑定到另一个/)
  const registry = JSON.parse(fs.readFileSync(f.registryPath, 'utf8'))
  assert.equal(Object.keys(registry.bindings).length, 1)
    assert.ok(['p-111111111111', 'p-222222222222'].includes((Object.values(registry.bindings)[0] as any).projectId))

  const g = fixture(t, { failConnector: true })
  const key = 'synthetic-key-recoverable'
  const bindArgs = {
    apiKey: key, projectId: 'p-aaaaaaaaaaaa', projectName: 'Recover', chatId: 'oc_recover', chatName: 'Recover', botIds: ['bot-a'],
  }
    await assert.rejects(() => g.service.bind(bindArgs), (error: any) => error.code === 'UNAVAILABLE' && /绑定未完成（阶段：connector）/.test(error.message))
  const pending = JSON.parse(fs.readFileSync(path.join(g.stateDir, 'binding-pending.json'), 'utf8'))
  assert.equal(pending.needsReview, true)
  assert.equal(pending.step, 'connector')
  assert.deepEqual(await g.service.readLocalBindings(), { version: 1, channels: {} })
  assert.equal(JSON.parse(fs.readFileSync(g.registryPath, 'utf8')).bindings[pending.namespace].projectId, 'p-aaaaaaaaaaaa')

  g.setFail(false)
  const recovered = await g.service.bind({ ...bindArgs, apiKey: undefined })
  assert.equal(recovered.ok, true)
  assert.equal(g.secrets.get(JSON.parse(fs.readFileSync(g.registryPath, 'utf8')).bindings[recovered.namespace].credentialRef), key)
  assert.equal((await g.service.readLocalBindings()).channels[recovered.namespace].projectId, 'p-aaaaaaaaaaaa')
  assert.equal(fs.existsSync(path.join(g.stateDir, 'binding-pending.json')), false)
})

test('an old managed-looking binding without protocol metadata fails closed', async (t: any) => {
  const f = fixture(t)
  fs.writeFileSync(f.registryPath, JSON.stringify({
    version: 1,
    bindings: {
      't4-feishugroup-aaaaaaaaaaaaaaaa': {
        projectId: 'p-aaaaaaaaaaaa', projectName: 'Old', credentialRef: 'MEMORAX_MGMN_OLD',
      },
    },
  }))
  fs.mkdirSync(path.join(f.stateDir), { recursive: true })
  fs.writeFileSync(path.join(f.stateDir, 'integrations.json'), JSON.stringify({
    version: 1, channels: {
      't4-feishugroup-aaaaaaaaaaaaaaaa': {
        namespace: 't4-feishugroup-aaaaaaaaaaaaaaaa', projectId: 'p-aaaaaaaaaaaa', chatId: 'oc_old', chatName: 'Old',
      },
    },
  }))
  f.secrets.set('MEMORAX_MGMN_OLD', 'synthetic-old-key')
  await assert.rejects(() => f.service.searchMemories('p-aaaaaaaaaaaa', 'query'), /绑定登记与服务协议不一致/)
})

test('an old MGMN binding migrates only with one matching stable local channel and namespace', async (t: any) => {
  const f = fixture(t)
  const chatId = 'oc_legacy_migrate'
  const namespace = teamNamespaceForChat(chatId)
  fs.mkdirSync(f.stateDir, { recursive: true })
  fs.writeFileSync(f.registryPath, JSON.stringify({
    version: 1,
    bindings: {
      [namespace]: { projectId: 'Old Display-飞书', projectName: 'Old Display-飞书', credentialRef: 'MEMORAX_MGMN_LEGACY_MIGRATE' },
    },
  }))
  fs.writeFileSync(path.join(f.stateDir, 'integrations.json'), JSON.stringify({
    version: 1,
    channels: {
      [namespace]: { namespace, projectId: 'p-aaaaaaaaaaaa', projectName: 'Old Display-飞书', chatId, chatName: 'Legacy', platform: 'feishu', botIds: ['bot-a'] },
    },
  }))
  f.secrets.set('MEMORAX_MGMN_LEGACY_MIGRATE', 'synthetic-key-legacy-migrate')
  const migrated = await f.service.bind({
    projectId: 'p-aaaaaaaaaaaa', projectName: 'New Display-飞书',
    chatId, chatName: 'Legacy', botIds: ['bot-a'],
  })
  const binding = JSON.parse(fs.readFileSync(f.registryPath, 'utf8')).bindings[namespace]
  assert.equal(migrated.ok, true)
  assert.equal(binding.projectId, 'p-aaaaaaaaaaaa')
  assert.equal(binding.projectName, 'New Display-飞书')
  assert.equal(binding.credentialRef, 'MEMORAX_MGMN_LEGACY_MIGRATE')
  assert.equal(binding.managed.protocolVersion, 2)
  assert.equal((await f.service.readLocalBindings()).channels[namespace].managed, true)

  const g = fixture(t)
  const otherChat = 'oc_legacy_conflict'
  const otherNs = teamNamespaceForChat(otherChat)
  fs.mkdirSync(g.stateDir, { recursive: true })
  fs.writeFileSync(g.registryPath, JSON.stringify({
    version: 1, bindings: { [otherNs]: { projectId: 'Old', projectName: 'Old', credentialRef: 'MEMORAX_MGMN_OLD_CONFLICT' } },
  }))
  fs.writeFileSync(path.join(g.stateDir, 'integrations.json'), JSON.stringify({
    version: 1, channels: { [otherNs]: { namespace: otherNs, projectId: 'p-different', projectName: 'Old', chatId: otherChat, chatName: 'Old' } },
  }))
  g.secrets.set('MEMORAX_MGMN_OLD_CONFLICT', 'synthetic-key-old-conflict')
  await assert.rejects(() => g.service.bind({
    projectId: 'p-aaaaaaaaaaaa', projectName: 'Old', chatId: otherChat, chatName: 'Old', botIds: ['bot-a'],
  }), /绑定登记与服务协议不一致/)
  assert.equal(JSON.parse(fs.readFileSync(g.registryPath, 'utf8')).bindings[otherNs].projectId, 'Old', 'ambiguous legacy binding is not rewritten')
})

test('connection search records scoped evidence and rejects unmapped work filters without widening', async (t: any) => {
  const f = fixture(t)
  const key = 'synthetic-key-search-evidence'
  const bound = await f.service.bind({
    apiKey: key, projectId: 'p-aaaaaaaaaaaa', projectName: 'Search Evidence',
    chatId: 'oc_search', chatName: 'Search Evidence', botIds: ['bot-a'],
  })
  const originalFetch = globalThis.fetch
  const calls: any[] = []
  globalThis.fetch = async (url: any, options = {}) => {
      const body = options.body ? JSON.parse(options.body as string) : undefined
    calls.push({ url, body })
    return new Response(JSON.stringify({
      success: true,
      data: {
        status: 'completed',
        data: [body?.return_raw_text
          ? { id: 'M1', memory: 'synthetic basis content', raw_text: 'synthetic basis content' }
          : { id: 'M1', memory: 'synthetic basis content' }],
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  t.after(() => { globalThis.fetch = originalFetch })

  const result = await f.service.searchMemories('p-aaaaaaaaaaaa', 'synthetic query', 4, { view: 'facts', scopeKey: 'session-a' })
  assert.equal(result.requestedView, 'facts')
  assert.equal(result.count, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.user_id, bound.namespace)
  assert.equal(calls[0].body.output_mode, 'facts')
  assert.equal(calls[0].body.mode, 'fast')
  assert.equal(calls[0].body.top_k, 4)
  assert.equal(JSON.stringify(result).includes(bound.namespace), false)
  assert.match(result.results[0].evidenceRef, /^ev-/)
  const evidence = await f.service.verifySearchEvidence('p-aaaaaaaaaaaa', ['M1', 'missing'], { scopeKey: 'session-a' })
  assert.equal(evidence.find(item => item.id === 'M1')!.verified, true)
  assert.equal(evidence.find(item => item.id === 'M1')!.memory, 'synthetic basis content')
  assert.equal(evidence.find(item => item.id === 'missing')!.verified, false)
  assert.equal(evidence.find(item => item.id === 'missing')!.status, 'not_found')
  assert.equal(calls.length, 2, 'verification re-reads raw content in the same domain')

  await assert.rejects(() => f.service.searchMemories('p-aaaaaaaaaaaa', 'q', 4, { workRef: 'wk-1' }), /没有可用的工作写入会话映射/)
  await assert.rejects(() => f.service.searchMemories('p-aaaaaaaaaaaa', 'q', 4, { view: 'guess-raw' }), /不支持的检索视图/)
  assert.equal(calls.length, 2)
})

test('same-process standalone bridge search evidence is usable only for the matching project namespace', async (t: any) => {
  const f = fixture(t)
  const bound = await f.service.bind({
    apiKey: 'synthetic-key-shared-evidence', projectId: 'p-aaaaaaaaaaaa', projectName: 'Shared Evidence',
    chatId: 'oc_shared', chatName: 'Shared Evidence', botIds: ['bot-a'],
  })
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_url: any, options = {}) => {
      const body = options.body ? JSON.parse(options.body as string) : {}
    return new Response(JSON.stringify({
      success: true,
      data: {
        status: 'completed',
        data: [body.return_raw_text
          ? { id: 'SHARED1', memory: 'shared evidence synthetic memory', raw_text: 'shared evidence synthetic memory' }
          : { id: 'SHARED1', memory: 'shared evidence synthetic memory' }],
      },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  t.after(() => { globalThis.fetch = originalFetch })
  await searchProjectMemory({
    baseUrl: 'http://synthetic.invalid', apiKey: 'synthetic-key-shared-evidence',
    namespace: bound.namespace, query: 'shared', topK: 4, view: 'prefer_raw',
    evidenceContext: { projectId: 'p-aaaaaaaaaaaa', scopeKey: 'session-shared' },
  })
  const matched = await f.service.verifySearchEvidence('p-aaaaaaaaaaaa', ['SHARED1'], { scopeKey: 'session-shared' })
  assert.equal(matched.length, 1)
  assert.equal(matched[0].verified, true)
  assert.equal(matched[0].memory, 'shared evidence synthetic memory')
  assert.deepEqual(await f.service.verifySearchEvidence('p-bbbbbbbbbbbb', ['SHARED1'], { scopeKey: 'session-shared' }), [])
  const wrongScope = await f.service.verifySearchEvidence('p-aaaaaaaaaaaa', ['SHARED1'], { scopeKey: 'other-session' })
  assert.equal(wrongScope[0].verified, false)
  assert.equal(wrongScope[0].status, 'scope_mismatch')
})
