import { readFile } from 'node:fs/promises'
import { isFeishuGroupChat, teamNamespaceForChat } from './feishu-session.js'

/**
 * The registry is user-owned deployment data, kept outside the plugin package:
 *   { version: 1, defaultNamespace, bindings: { [namespace]: {
 *       projectId, projectName, credentialRef } } }
 * Only the reference (name) of an API key is stored here; the key itself is in
 * the DSH credential store.
 */
export async function readBindingRegistry(registryPath) {
  let registry
  try {
    registry = JSON.parse(await readFile(registryPath, 'utf8'))
  } catch {
    throw new Error(`找不到或无法读取记忆项目绑定注册表：${registryPath}。请按插件 README 的绑定步骤创建它。`)
  }
  if (!registry || typeof registry !== 'object' || Array.isArray(registry)) {
    throw new Error('记忆项目绑定注册表格式无效：应为 JSON 对象。')
  }
  if (registry.version !== undefined && registry.version !== 1) {
    throw new Error(`不支持的绑定注册表版本：${String(registry.version)}。`)
  }
  if (!registry.bindings || typeof registry.bindings !== 'object' || Array.isArray(registry.bindings)) {
    throw new Error('记忆项目绑定注册表缺少 bindings 对象。')
  }
  return registry
}

function boundChatKeys(record) {
  if (!Array.isArray(record?.bindings)) return []
  return record.bindings
    .map((binding) => binding?.chat)
    .filter((chat) => typeof chat === 'string' && chat !== '')
}

/**
 * Accept either the full IM chat key (bot|chatId) or the bare platform chat id,
 * but only one this IM session is actually bound to.
 */
export function matchBoundChat(record, value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw === '') return undefined
  const keys = boundChatKeys(record)
  if (keys.includes(raw)) return raw
  return keys.find((key) => key.slice(key.lastIndexOf('|') + 1) === raw)
}

/**
 * Resolve the one MemoraX project + credential that the current Feishu group
 * may use.
 *
 * A message delivered by the DSH IM host carries its chat on the turn's trigger
 * message. The namespace is derived from that chat's platform id. A caller may
 * also pass `chat` explicitly (the <im-chat key="…"> header from its message)
 * when a dispatcher turn contains messages from more than one chat.
 *
 * A DSH session that is not hosted by the IM host can only use the registry's
 * explicit defaultNamespace (for local inspection from the DSH Web UI). In all
 * cases the namespace must have a binding; an unbound namespace fails closed.
 */
export async function resolveProjectBinding({ sessionId, config, im, chat }) {
  const registry = await readBindingRegistry(config.registryPath)
  let namespace
  let source
  const record = im?.sessions?.of?.(sessionId)
  if (record) {
    let trigger = im.sessions.trigger?.(sessionId)
    if (!trigger && record.sessionId !== sessionId) trigger = im.sessions.trigger?.(record.sessionId)
    let chatKey
    if (typeof chat === 'string' && chat.trim() !== '') {
      chatKey = matchBoundChat(record, chat)
      if (!chatKey) throw new Error('指定的 chat 不是当前 IM 会话已绑定的群聊。')
    } else {
      chatKey = trigger?.chat?.key
      if (typeof chatKey !== 'string' || chatKey === '') {
        throw new Error('无法确定当前飞书群：本回合没有可用的 IM 触发消息。请把本条消息头部 <im-chat key="…"> 的 key 作为 chat 参数传入。')
      }
    }
    const chatInfo = im.chat?.(chatKey) ?? (trigger?.chat?.key === chatKey ? trigger.chat : undefined)
    if (!chatInfo) throw new Error('找不到当前聊天信息，无法确定飞书群。')
    if (!isFeishuGroupChat(chatInfo)) {
      throw new Error('MemoraX 飞书团队记忆只对飞书/Lark 群聊开放；当前聊天不是飞书群聊。')
    }
    namespace = teamNamespaceForChat(chatInfo.ref.id, config.namespacePrefix)
    source = 'feishu-group'
  } else if (typeof registry.defaultNamespace === 'string' && registry.defaultNamespace.trim() !== '') {
    namespace = registry.defaultNamespace.trim()
    source = 'default'
  } else {
    throw new Error('未找到当前会话对应的飞书群，也没有配置 defaultNamespace；无法确定团队记忆域。')
  }
  const binding = registry.bindings[namespace]
  if (!binding || typeof binding !== 'object'
    || typeof binding.credentialRef !== 'string' || binding.credentialRef.trim() === ''
    || typeof binding.projectId !== 'string' || binding.projectId.trim() === '') {
    throw new Error(`当前团队记忆域 ${namespace} 尚未绑定 MemoraX 项目和该项目的专属 API Key，已拒绝读写，避免误用其他项目。请按 README 在绑定注册表中登记 projectId、projectName、credentialRef。`)
  }
  return {
    namespace,
    source,
    projectId: binding.projectId.trim(),
    projectName: typeof binding.projectName === 'string' ? binding.projectName.trim() : '',
    credentialRef: binding.credentialRef.trim(),
  }
}
