import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { normalizeBaseUrl, normalizeConfig } from '../src/config.js'
import { resolveProjectBinding } from '../src/binding-registry.js'
import { isFeishuGroupChat, teamNamespaceForChat } from '../src/feishu-session.js'

const BOT = 'lark:cli_test'
const chatA = {
  key: `${BOT}|oc_group_a`,
  bot: BOT,
  ref: { id: 'oc_group_a', type: 'group' },
  source: 'im-connector:bot-test',
}
const chatB = {
  key: `${BOT}|oc_group_b`,
  bot: BOT,
  ref: { id: 'oc_group_b', type: 'group' },
  source: 'im-connector:bot-test',
}
const directChat = {
  key: `${BOT}|oc_direct`,
  bot: BOT,
  ref: { id: 'oc_direct', type: 'direct' },
  source: 'im-connector:bot-test',
}
const qqGroup = {
  key: 'qq:123|group_1',
  bot: 'qq:123',
  ref: { id: 'group_1', type: 'group' },
  source: 'im-connector:bot-test',
}

function imWith({ trigger = { chat: chatA }, bound = [chatA], known = [chatA] } = {}) {
  const record = {
    key: 'im:dispatcher:test',
    sessionId: 'im-session-1',
    bindings: bound.map((chat) => ({ chat: chat.key, writable: true })),
  }
  return {
    sessions: {
      of: (id: any) => (id === 'im-session-1' ? record : undefined),
      trigger: (id: any) => (id === 'im-session-1' ? trigger : undefined),
    },
    chat: (key: any) => known.find((chat) => chat.key === key),
  }
}

async function setup({ bindSecond = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'memorax-feishu-bridge-'))
  const registryPath = join(dir, 'bindings.json')
  const nsA = teamNamespaceForChat('oc_group_a')
  const nsB = teamNamespaceForChat('oc_group_b')
  const bindings = {
    [nsA]: { projectId: 'project-a', projectName: 'Project A', credentialRef: 'KEY_A' },
  }
  if (bindSecond) {
    bindings[nsB] = { projectId: 'project-b', projectName: 'Project B', credentialRef: 'KEY_B' }
  }
  await writeFile(registryPath, JSON.stringify({ version: 1, defaultNamespace: nsA, bindings }))
  const config = normalizeConfig({ registryPath })
  return { dir, registryPath, config, nsA, nsB }
}

test('normalises the official base URL', () => {
  assert.equal(normalizeBaseUrl('https://platform.memoraxai.com/'), 'https://platform.memoraxai.com')
  assert.equal(normalizeBaseUrl('https://platform.memoraxai.com/v1/'), 'https://platform.memoraxai.com')
})

test('maps a Feishu group chat id deterministically to an opaque namespace', () => {
  const first = teamNamespaceForChat('oc_group_a')
  assert.equal(first, teamNamespaceForChat('oc_group_a'))
  assert.match(first, /^t4-feishugroup-[0-9a-f]{16}$/)
  assert.equal(first.includes('oc_group_a'), false)
  assert.notEqual(first, teamNamespaceForChat('oc_group_b'))
})

test('only Feishu group and topic chats count as Feishu group chats', () => {
  assert.equal(isFeishuGroupChat(chatA), true)
  assert.equal(isFeishuGroupChat({ ...chatA, ref: { id: 'oc_topic', type: 'topic' } }), true)
  assert.equal(isFeishuGroupChat(directChat), false)
  assert.equal(isFeishuGroupChat(qqGroup), false)
  assert.equal(isFeishuGroupChat(undefined), false)
})

test('the invoking turn resolves to its Feishu group project and credential reference', async () => {
  const { dir, config, nsA } = await setup()
  try {
    const target = await resolveProjectBinding({ sessionId: 'im-session-1', config, im: imWith() })
    assert.deepEqual(target, {
      namespace: nsA,
      source: 'feishu-group',
      projectId: 'project-a',
      projectName: 'Project A',
      projectRef: null,
      credentialRef: 'KEY_A',
      managed: false,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an explicit chat key or bare chat id selects another bound group in a mixed turn', async () => {
  const { dir, config, nsB } = await setup({ bindSecond: true })
  try {
    const im = imWith({ bound: [chatA, chatB], known: [chatA, chatB] })
    const byKey = await resolveProjectBinding({
      sessionId: 'im-session-1',
      config,
      im,
      chat: chatB.key,
    })
    assert.equal(byKey.namespace, nsB)
    assert.equal(byKey.projectId, 'project-b')

    const byId = await resolveProjectBinding({
      sessionId: 'im-session-1',
      config,
      im,
      chat: 'oc_group_b',
    })
    assert.equal(byId.namespace, nsB)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an unbound Feishu group fails closed instead of sharing Project A', async () => {
  const { dir, config } = await setup()
  try {
    await assert.rejects(
      () => resolveProjectBinding({
        sessionId: 'im-session-1',
        config,
        im: imWith({ trigger: { chat: chatB }, bound: [chatB], known: [chatB] }),
      }),
      /尚未绑定 MemoraX 项目和该项目的专属 API Key/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('direct chats and QQ groups are rejected by the Feishu bridge', async () => {
  const { dir, config } = await setup()
  try {
    await assert.rejects(
      () => resolveProjectBinding({
        sessionId: 'im-session-1',
        config,
        im: imWith({ trigger: { chat: directChat }, bound: [directChat], known: [directChat] }),
      }),
      /只对飞书\/Lark 群聊开放/,
    )
    await assert.rejects(
      () => resolveProjectBinding({
        sessionId: 'im-session-1',
        config,
        im: imWith({ trigger: { chat: qqGroup }, bound: [qqGroup], known: [qqGroup] }),
      }),
      /只对飞书\/Lark 群聊开放/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a chat passed by the caller must already be bound to this IM session', async () => {
  const { dir, config } = await setup()
  try {
    await assert.rejects(
      () => resolveProjectBinding({
        sessionId: 'im-session-1',
        config,
        im: imWith(),
        chat: chatB.key,
      }),
      /不是当前 IM 会话已绑定的群聊/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the local Web fallback uses the registry defaultNamespace, not a hard-coded group', async () => {
  const { dir, config, nsA } = await setup()
  try {
    const target = await resolveProjectBinding({ sessionId: 'web-session', config })
    assert.equal(target.namespace, nsA)
    assert.equal(target.source, 'default')
    assert.equal(target.projectId, 'project-a')
    assert.equal(target.credentialRef, 'KEY_A')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a binding registry missing a credential ref is rejected', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'memorax-feishu-bridge-'))
  try {
    const registryPath = join(dir, 'bindings.json')
    await writeFile(registryPath, JSON.stringify({
      version: 1,
      defaultNamespace: 't4-feishugroup-0000000000000000',
      bindings: {
        't4-feishugroup-0000000000000000': { projectId: 'project-a', projectName: 'Project A' },
      },
    }))
    const config = normalizeConfig({ registryPath })
    await assert.rejects(
      () => resolveProjectBinding({ sessionId: 'web-session', config }),
      /尚未绑定 MemoraX 项目和该项目的专属 API Key/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
