import { readFile } from 'node:fs/promises';
import { isFeishuGroupChat, teamNamespaceForChat } from './feishu-session.js';
/**
 * The registry is user-owned deployment data, kept outside the plugin package:
 *   { version: 1, defaultNamespace, bindings: { [namespace]: {
 *       projectId, projectName, credentialRef } } }
 * Only the reference (name) of an API key is stored here; the key itself is in
 * the DSH credential store.
 */
export async function readBindingRegistry(registryPath) {
    let text;
    let registry;
    try {
        text = await readFile(registryPath, 'utf8');
    }
    catch (error) {
        if (error?.code !== 'ENOENT')
            throw new Error(`记忆项目绑定注册表无法读取：${registryPath}。`);
        throw new Error(`找不到或无法读取记忆项目绑定注册表：${registryPath}。请按插件 README 的绑定步骤创建它。`);
    }
    try {
        registry = JSON.parse(text);
    }
    catch {
        throw new Error(`记忆项目绑定注册表不是合法 JSON：${registryPath}。`);
    }
    if (!registry || typeof registry !== 'object' || Array.isArray(registry)) {
        throw new Error('记忆项目绑定注册表格式无效：应为 JSON 对象。');
    }
    if (registry.version !== undefined && registry.version !== 1) {
        throw new Error(`不支持的绑定注册表版本：${String(registry.version)}。`);
    }
    if (!registry.bindings || typeof registry.bindings !== 'object' || Array.isArray(registry.bindings)) {
        throw new Error('记忆项目绑定注册表缺少 bindings 对象。');
    }
    return registry;
}
export const MANAGED_PROTOCOL_VERSION = 2;
export const MANAGED_CREDENTIAL_PREFIX = 'MEMORAX_MGMN_';
export function bindingLooksManaged(binding) {
    return Boolean(binding?.managed)
        || String(binding?.credentialRef || '').startsWith(MANAGED_CREDENTIAL_PREFIX);
}
/**
 * Managed domains are recognised by the shared registry, not by a caller's
 * naming or claimed project. Both the MGMN service and standalone bridge plugin
 * verify owner, protocol version, prefix and stable project ID against it.
 */
export function managedBindingIssue(binding, config) {
    if (!bindingLooksManaged(binding))
        return null;
    const managed = binding?.managed;
    if (!managed || typeof managed !== 'object' || Array.isArray(managed)
        || managed.owner !== 'mgmn'
        || managed.protocolVersion !== MANAGED_PROTOCOL_VERSION
        || typeof managed.namespacePrefix !== 'string'
        || managed.namespacePrefix !== config.namespacePrefix
        || typeof managed.projectId !== 'string'
        || managed.projectId !== binding.projectId) {
        return '受管群的绑定登记与服务协议不一致（owner、protocolVersion、namespacePrefix 或项目 ID），已停止该域操作；请由管理员迁移并核对绑定。';
    }
    return null;
}
function boundChatKeys(record) {
    if (!Array.isArray(record?.bindings))
        return [];
    return record.bindings
        .map((binding) => binding?.chat)
        .filter((chat) => typeof chat === 'string' && chat !== '');
}
/**
 * Accept either the full IM chat key (bot|chatId) or the bare platform chat id,
 * but only one this IM session is actually bound to.
 */
export function matchBoundChat(record, value) {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (raw === '')
        return undefined;
    const keys = boundChatKeys(record);
    if (keys.includes(raw))
        return raw;
    return keys.find((key) => key.slice(key.lastIndexOf('|') + 1) === raw);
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
    const registry = await readBindingRegistry(config.registryPath);
    let namespace;
    let source;
    const record = im?.sessions?.of?.(sessionId);
    let trigger;
    if (record) {
        trigger = im.sessions.trigger?.(sessionId);
        if (!trigger && record.sessionId !== sessionId)
            trigger = im.sessions.trigger?.(record.sessionId);
        let chatKey;
        if (typeof chat === 'string' && chat.trim() !== '') {
            chatKey = matchBoundChat(record, chat);
            if (!chatKey)
                throw new Error('指定的 chat 不是当前 IM 会话已绑定的群聊。');
        }
        else {
            chatKey = trigger?.chat?.key;
            if (typeof chatKey !== 'string' || chatKey === '') {
                throw new Error('无法确定当前飞书群：本回合没有可用的 IM 触发消息。请把本条消息头部 <im-chat key="…"> 的 key 作为 chat 参数传入。');
            }
        }
        const chatInfo = im.chat?.(chatKey) ?? (trigger?.chat?.key === chatKey ? trigger.chat : undefined);
        if (!chatInfo)
            throw new Error('找不到当前聊天信息，无法确定飞书群。');
        if (!isFeishuGroupChat(chatInfo)) {
            throw new Error('MemoraX 飞书团队记忆只对飞书/Lark 群聊开放；当前聊天不是飞书群聊。');
        }
        namespace = teamNamespaceForChat(chatInfo.ref.id, config.namespacePrefix);
        source = 'feishu-group';
    }
    else if (typeof registry.defaultNamespace === 'string' && registry.defaultNamespace.trim() !== '') {
        namespace = registry.defaultNamespace.trim();
        source = 'default';
    }
    else {
        throw new Error('未找到当前会话对应的飞书群，也没有配置 defaultNamespace；无法确定团队记忆域。');
    }
    const binding = registry.bindings[namespace];
    if (!binding || typeof binding !== 'object'
        || typeof binding.credentialRef !== 'string' || binding.credentialRef.trim() === ''
        || typeof binding.projectId !== 'string' || binding.projectId.trim() === '') {
        throw new Error(`当前团队记忆域 ${namespace} 尚未绑定 MemoraX 项目和该项目的专属 API Key，已拒绝读写，避免误用其他项目。请按 README 在绑定注册表中登记 projectId、projectName、credentialRef。`);
    }
    const issue = managedBindingIssue(binding, config);
    if (issue)
        throw new Error(issue);
    const managed = Boolean(bindingLooksManaged(binding));
    if (managed) {
        if (!record)
            throw new Error('受管项目只能在当前飞书群的触发轮次中操作，不能回落到 defaultNamespace。');
        const triggerKey = trigger?.chat?.key;
        if (typeof triggerKey !== 'string' || triggerKey === '') {
            throw new Error('受管项目缺少当前可信触发消息，不能确定工作域。');
        }
        if (!matchBoundChat(record, triggerKey)) {
            throw new Error('受管项目的当前触发群不属于该会话绑定，已拒绝跨群操作。');
        }
        if (typeof chat === 'string' && chat.trim() !== '') {
            const requested = matchBoundChat(record, chat);
            if (!requested || (requested !== triggerKey && requested !== trigger?.chat?.ref?.id)) {
                throw new Error('受管项目只接受与当前触发消息一致的 chat，不能用参数重定向工作域。');
            }
        }
        const chatInfo = im.chat?.(triggerKey) ?? trigger.chat;
        if (!isFeishuGroupChat(chatInfo))
            throw new Error('受管项目只对当前触发的飞书/Lark 群聊开放。');
        if (chatInfo.ref?.id && trigger?.chat?.ref?.id && chatInfo.ref.id !== trigger.chat.ref.id) {
            throw new Error('当前触发消息与聊天信息指向不同群聊，已停止该域操作。');
        }
    }
    return {
        namespace,
        source,
        projectId: binding.projectId.trim(),
        projectName: typeof binding.projectName === 'string' ? binding.projectName.trim() : '',
        projectRef: typeof binding.projectRef === 'string' ? binding.projectRef : null,
        credentialRef: binding.credentialRef.trim(),
        managed,
    };
}
//# sourceMappingURL=binding-registry.js.map