import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeConfig } from '../src/config.js'
import { resolveProjectBinding } from '../src/binding-registry.js'
import { teamNamespaceForChat } from '../src/feishu-session.js'

const chatA = { key: 'lark:cli_test|oc_group_a', bot: 'lark:cli_test', ref: { id: 'oc_group_a', type: 'group' } }
const chatB = { key: 'lark:cli_test|oc_group_b', bot: 'lark:cli_test', ref: { id: 'oc_group_b', type: 'group' } }

function setup(t: any) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feishu-bridge-managed-domain-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const nsA = teamNamespaceForChat('oc_group_a')
  const nsB = teamNamespaceForChat('oc_group_b')
  const registryPath = path.join(dir, 'bindings.json')
  fs.writeFileSync(registryPath, JSON.stringify({
    version: 1,
    bindings: {
      [nsA]: {
        projectId: 'p-aaaaaaaaaaaa', projectName: 'A', credentialRef: 'MEMORAX_MGMN_A',
        managed: { owner: 'mgmn', protocolVersion: 2, namespacePrefix: 't4-feishugroup-', projectId: 'p-aaaaaaaaaaaa' },
      },
      [nsB]: {
        projectId: 'p-bbbbbbbbbbbb', projectName: 'B', credentialRef: 'MEMORAX_MGMN_B',
        managed: { owner: 'mgmn', protocolVersion: 2, namespacePrefix: 't4-feishugroup-', projectId: 'p-bbbbbbbbbbbb' },
      },
    },
  }))
  return { config: normalizeConfig({ registryPath }), registryPath, nsB }
}

function im({ trigger = { chat: chatA }, record = true } = {}) {
  const value = { key: 'im:dispatcher:test', sessionId: 'im-session-1', bindings: [{ chat: chatA.key, writable: true }, { chat: chatB.key, writable: true }] }
  return {
    sessions: {
      of: (id: any) => record && id === 'im-session-1' ? value : undefined,
      trigger: () => trigger,
    },
    chat: (key: any) => [chatA, chatB].find(chat => chat.key === key),
  }
}

test('managed domain only accepts the current bound trigger and matching protocol metadata', async (t: any) => {
  const { config, registryPath, nsB } = setup(t)
  const resolved = await resolveProjectBinding({ sessionId: 'im-session-1', config, im: im() })
  assert.equal(resolved.projectId, 'p-aaaaaaaaaaaa')
  assert.equal(resolved.managed, true)

  await assert.rejects(
    () => resolveProjectBinding({ sessionId: 'im-session-1', config, im: im(), chat: chatB.key }),
    /只接受与当前触发消息一致的 chat/
  )
  await assert.rejects(
    () => resolveProjectBinding({ sessionId: 'im-session-1', config, im: im({ record: false }) }),
    /defaultNamespace|尚不能|找不到|无法确定|尚未绑定/
  )
  const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'))
  registry.bindings[nsB].managed.namespacePrefix = 'wrong-prefix-'
  fs.writeFileSync(registryPath, JSON.stringify(registry))
  await assert.rejects(
    () => resolveProjectBinding({ sessionId: 'im-session-1', config, im: im({ trigger: { chat: chatB } }) }),
    /绑定登记与服务协议不一致/
  )
})
