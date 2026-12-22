import { readFile } from 'node:fs/promises'
import { teamNamespaceForChat } from './feishu-session.js'

/**
 * The registry is user-owned deployment data, kept outside the plugin package:
 *   { version: 1, defaultNamespace, bindings: { [namespace]: {
 *       projectId, projectName, credentialRef } } }
 * Only the reference (name) of an API key is stored here; the key itself is in
 * the DSH credential store.
 */
export async function readBindingRegistry(registryPath: any) {
  let text
  let registry
  try {
    text = await readFile(registryPath, 'utf8')
  } catch (error: any) {
    if (error?.code !== 'ENOENT') throw new Error(`记忆项目绑定注册表无法读取：${registryPath}。`)
    throw new Error(`找不到或无法读取记忆项目绑定注册表：${registryPath}。请按插件 README 的绑定步骤创建它。`)
  }
  try {
    registry = JSON.parse(text)
  } catch {
    throw new Error(`记忆项目绑定注册表不是合法 JSON：${registryPath}。`)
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

export const MANAGED_PROTOCOL_VERSION = 2
export const MANAGED_CREDENTIAL_PREFIX = 'MEMORAX_MGMN_'

export function bindingLooksManaged(binding: any) {
  return Boolean(binding?.managed)
    || String(binding?.credentialRef || '').startsWith(MANAGED_CREDENTIAL_PREFIX)
}

/**
 * Managed domains are recognised by the shared registry, not by a caller's
 * naming or claimed project. Both the MGMN service and standalone bridge plugin
 * verify owner, protocol version, prefix and stable project ID against it.
 */
export function managedBindingIssue(binding: any, config: any) {
  if (!bindingLooksManaged(binding)) return null
  const managed = binding?.managed
  if (!managed || typeof managed !== 'object' || Array.isArray(managed)
    || managed.owner !== 'mgmn'
    || managed.protocolVersion !== MANAGED_PROTOCOL_VERSION
    || typeof managed.namespacePrefix !== 'string'
    || managed.namespacePrefix !== config.namespacePrefix
    || typeof managed.projectId !== 'string'
    || managed.projectId !== binding.projectId) {
    return '受管群的绑定登记与服务协议不一致（owner、protocolVersion、namespacePrefix 或项目 ID），已停止该域操作；请由管理员迁移并核对绑定。'
  }
  return null
}
