import path from 'node:path';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { normalizeConfig } from './config.js';
import { readBindingRegistry, bindingLooksManaged, managedBindingIssue, MANAGED_PROTOCOL_VERSION, MANAGED_CREDENTIAL_PREFIX, } from './binding-registry.js';
import { searchProjectMemory, rememberProjectMemory, SEARCH_VIEWS, } from './memorax-client.js';
import { SEARCH_EVIDENCE_VERSION, SearchEvidenceStore } from './evidence-store.js';
import { createBindingState } from './binding-state.js';
import { createFeishuClient } from './feishu-client.js';
/**
 * Host-facing capability of the Feishu↔Memorax bridge. It owns transport,
 * binding, credentials, scoped search evidence and message acknowledgements.
 * Callers provide an opaque projectId; this module knows nothing about roles,
 * notes, graphs or workflows.
 */
export function createConnectionService(ctx, { stateDir, config: overrides = {}, isManagedBot = () => false, credentialPrefix = 'MEMORAX_BRIDGE_', managed = credentialPrefix === MANAGED_CREDENTIAL_PREFIX, resolveWorkFilter = null, } = {}) {
    if (!stateDir)
        throw new Error('连接服务需要 stateDir 保存项目到群的中立映射。');
    const config = normalizeConfig({ registryPath: path.join(homedir(), '.dsh', 'feishu-memorax-bindings.json'), ...overrides });
    const credentials = () => ctx.get('credentials');
    const connector = () => ctx.get('imConnector');
    const error = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
    const evidenceStore = new SearchEvidenceStore();
    const bindingState = createBindingState({ stateDir, registryPath: config.registryPath, error });
    const feishu = createFeishuClient({ ctx, error });
    const { readLocalBindings, readBindingsForWrite, readRegistryForWrite } = bindingState;
    let bindChain = Promise.resolve();
    function withBindLock(operation) {
        const next = bindChain.then(operation, operation);
        bindChain = next.catch(() => { });
        return next;
    }
    async function projectChannel(projectId) {
        if (typeof projectId !== 'string' || !projectId)
            throw error('INVALID', '必须明确指定项目', 400);
        const bindings = await readLocalBindings();
        const channels = Object.values(bindings.channels || {}).filter((item) => item?.projectId === projectId);
        if (!channels.length)
            throw error('INVALID', '当前项目尚未连接飞书群与 Memorax 项目', 400);
        if (channels.length > 1)
            throw error('SCOPE_CHANGED', '一个项目存在多个群绑定，首发隔离要求唯一群，请由管理员处理', 409);
        const channel = channels[0];
        let registry;
        try {
            registry = await readBindingRegistry(config.registryPath);
        }
        catch (failure) {
            throw error('INVALID', failure?.message || '绑定注册表不可用', 400);
        }
        const binding = registry.bindings?.[channel.namespace];
        if (!binding || typeof binding !== 'object'
            || typeof binding.credentialRef !== 'string' || !binding.credentialRef.trim()
            || typeof binding.projectId !== 'string' || !binding.projectId.trim()) {
            throw error('INVALID', '群绑定登记不完整，已拒绝读写', 400);
        }
        const issue = managedBindingIssue(binding, config);
        if (issue)
            throw error('SCOPE_CHANGED', issue, 409);
        const isManaged = Boolean(bindingLooksManaged(binding));
        if (isManaged && binding.projectId !== projectId) {
            throw error('SCOPE_CHANGED', '受管群的注册表项目 ID 与本地项目不一致，已停止该域操作', 409);
        }
        if (isManaged && channel.managed !== true) {
            throw error('SCOPE_CHANGED', '受管群的项目映射缺少受管标记，已停止该域操作', 409);
        }
        const credentialRef = binding.credentialRef.trim();
        if (isManaged && !credentialRef.startsWith(credentialPrefix)) {
            throw error('SCOPE_CHANGED', '受管群的凭据引用前缀与本实例不一致，已停止该域操作', 409);
        }
        let key;
        try {
            key = (await credentials()?.resolve(credentialRef))?.value;
        }
        catch {
            key = undefined;
        }
        if (!key)
            throw error('INVALID', '项目尚未连接，请在设置中填写访问密钥', 400);
        return { channel, binding, key, credentialRef, isManaged };
    }
    async function memoraxStatus() {
        let bound = [];
        let allNamespaces = [];
        try {
            const raw = await bindingState.readRegistryForStatus();
            if (raw) {
                allNamespaces = Object.keys(raw.bindings || {});
                bound = Object.entries(raw.bindings || {})
                    .filter(([, value]) => String(value.credentialRef || '').startsWith(credentialPrefix))
                    .map(([namespace, value]) => ({ namespace, projectName: value.projectName || '' }));
            }
        }
        catch { /* Missing registry simply means not configured. */ }
        let configured = false;
        if (credentials() && bound.length) {
            const raw = await bindingState.readRegistryForStatus();
            for (const [namespace] of Object.entries(raw?.bindings || {})) {
                const stored = raw.bindings[namespace];
                if (!String(stored.credentialRef || '').startsWith(credentialPrefix))
                    continue;
                if ((await credentials().describe(stored.credentialRef).catch(() => null))?.configured)
                    configured = true;
            }
        }
        return { baseUrl: config.baseUrl, configured, bound, allNamespaces };
    }
    return {
        protocolVersion: MANAGED_PROTOCOL_VERSION,
        evidenceProtocolVersion: SEARCH_EVIDENCE_VERSION,
        readLocalBindings,
        async forProject(projectId) {
            const bindings = await readLocalBindings();
            const channels = Object.values(bindings.channels || {}).filter((item) => item?.projectId === projectId);
            if (channels.length > 1)
                throw error('SCOPE_CHANGED', '一个项目存在多个群绑定，请由管理员处理', 409);
            const channel = channels[0];
            return channel ? {
                namespace: channel.namespace, chatName: channel.chatName,
                platform: channel.platform, managed: channel.managed === true,
            } : null;
        },
        async searchMemories(projectId, query, topK = 10, options = {}) {
            const { channel, key } = await projectChannel(projectId);
            const normalizedQuery = typeof query === 'string' ? query.trim() : '';
            if (!normalizedQuery)
                throw error('INVALID', 'query 不能为空', 400);
            if (normalizedQuery.length > 1024)
                throw error('INVALID', 'query 最多 1024 个字符', 400);
            if (!Number.isInteger(topK) || topK < 1 || topK > 10)
                throw error('INVALID', 'top_k 必须是 1–10 的整数', 400);
            const view = options?.view ?? 'summary';
            if (!SEARCH_VIEWS.includes(view))
                throw error('INVALID', '不支持的检索视图', 400);
            const scopeKey = typeof options?.scopeKey === 'string' && options.scopeKey.trim()
                ? options.scopeKey.trim() : null;
            let workFilter;
            if (options?.workRef !== undefined) {
                const workRef = typeof options.workRef === 'string' ? options.workRef.trim() : '';
                if (!workRef)
                    throw error('INVALID', 'workRef 必须是非空引用', 400);
                if (typeof resolveWorkFilter !== 'function') {
                    throw error('INVALID', '当前宿主没有可用的工作写入会话映射，不能定向核对；请改用普通检索。', 400);
                }
                let mapped;
                try {
                    mapped = await resolveWorkFilter(projectId, workRef);
                }
                catch (failure) {
                    throw error(failure?.code || 'UNAVAILABLE', failure?.message || '工作引用核对失败', failure?.status || 502);
                }
                if (!mapped || typeof mapped.sessionId !== 'string' || !mapped.sessionId.trim()) {
                    throw error('INVALID', '该工作没有可核对的提交会话映射，不能把宽查询当成定向结果；请改用普通检索。', 400);
                }
                workFilter = {
                    sessionId: mapped.sessionId,
                    ...(mapped.createdAtGte ? { createdAtGte: mapped.createdAtGte } : {}),
                };
            }
            const value = await searchProjectMemory({
                baseUrl: config.baseUrl, apiKey: key, namespace: channel.namespace,
                query: normalizedQuery, topK, view, workFilter, timeoutMs: 25000,
                evidenceContext: { projectId, scopeKey, workFilter },
            });
            return {
                query: value.query, requestedView: value.requestedView,
                count: value.count, results: value.results, truncated: value.truncated,
            };
        },
        async verifySearchEvidence(projectId, ids = [], options = {}) {
            if (!Array.isArray(ids) || ids.length > 10)
                return [];
            let project;
            try {
                project = await projectChannel(projectId);
            }
            catch {
                return [];
            }
            const namespace = project.channel.namespace;
            const scopeKey = typeof options?.scopeKey === 'string' ? options.scopeKey.trim() : '';
            const verified = [];
            for (const locator of ids) {
                if (typeof locator !== 'string' || !locator)
                    continue;
                const lookup = evidenceStore.lookup(projectId, namespace, locator, { scopeKey });
                if (lookup.status === 'scope_mismatch' || lookup.status === 'unknown_source') {
                    verified.push({
                        id: lookup.entry?.memoryId || locator, verified: false, status: lookup.status,
                        reason: lookup.status === 'scope_mismatch'
                            ? '证据属于其他会话或范围，不能跨范围采用' : '证据来源域不明确，不能核实',
                    });
                    continue;
                }
                const previous = lookup.entry || null;
                if (!previous || typeof previous.query !== 'string' || !previous.query) {
                    verified.push({ id: previous?.memoryId || locator, verified: false, status: 'not_found', reason: '没有可回查的同域检索证据' });
                    continue;
                }
                // A hit is only a lead. Re-read inside the same bound domain and use
                // the server's current content; never trust the local cached value.
                try {
                    const fresh = await searchProjectMemory({
                        baseUrl: config.baseUrl, apiKey: project.key, namespace,
                        query: previous.query, topK: 10, view: 'prefer_raw',
                        workFilter: previous.workFilter || undefined, timeoutMs: 25000,
                        evidenceContext: {
                            projectId, scopeKey, workFilter: previous.workFilter,
                            ttlMs: evidenceStore.ttlMs, maxPerProject: evidenceStore.maxPerProject,
                        },
                    });
                    const item = fresh.results.find(candidate => candidate.id === previous.memoryId);
                    if (!item) {
                        verified.push({ id: previous.memoryId, verified: false, status: 'not_found', reason: '同域回查未找到该记忆，不能确认原缓存' });
                        continue;
                    }
                    const freshLookup = evidenceStore.lookup(projectId, namespace, item.evidenceRef, { scopeKey });
                    if (freshLookup.status !== 'verified') {
                        verified.push({
                            id: previous.memoryId, evidenceRef: item.evidenceRef, verified: false,
                            status: `reread_${freshLookup.status}`,
                            projection: item.projection, rawMissing: item.rawMissing, truncated: item.truncated === true,
                            reason: '回查结果不是未截断的原文投影，不能作为正式决定',
                        });
                        continue;
                    }
                    const current = freshLookup.entry;
                    const previousWasComplete = previous.projection === 'raw' && previous.truncated !== true
                        && previous.rawMissing !== true && typeof previous.contentVersion === 'string';
                    if (previousWasComplete && previous.contentVersion !== current.contentVersion) {
                        verified.push({
                            id: previous.memoryId, evidenceRef: current.ref, verified: false, status: 'version_conflict',
                            projection: 'raw', rawMissing: current.rawMissing, truncated: false,
                            contentVersion: current.contentVersion, previousVersion: previous.contentVersion,
                            reason: '同一记忆内容版本已变化，原确认不能自动继承，请重新核实',
                        });
                        continue;
                    }
                    verified.push({
                        id: current.memoryId, evidenceRef: current.ref, query: current.query,
                        requestedView: current.requestedView, projection: current.projection,
                        rawMissing: current.rawMissing, truncated: current.truncated,
                        contentVersion: current.contentVersion, readAt: current.readAt, expiresAt: current.expiresAt,
                        verified: true, memory: current.memory,
                    });
                }
                catch {
                    verified.push({ id: previous.memoryId, verified: false, status: 'reread_failed', reason: '同域回查失败，暂待核实' });
                }
            }
            return verified;
        },
        async addMemory(projectId, { content, kind = 'note' } = {}) {
            const { channel, key } = await projectChannel(projectId);
            const value = await rememberProjectMemory({
                baseUrl: config.baseUrl, apiKey: key, namespace: channel.namespace, kind, content,
                requestTimeoutMs: 30000, pollTimeoutMs: 30000, pollIntervalMs: 1400,
            });
            return { status: value.status, taskId: value.task_id, kind: value.kind };
        },
        async acknowledgeReceipt({ botId, messageId, emoji = 'OK' } = {}) {
            return feishu.acknowledge({ botId, messageId, emoji });
        },
        async status() {
            if (!connector())
                return { messagingAvailable: false, bots: [], groups: [], memorax: await memoraxStatus() };
            const bots = [];
            const groups = [];
            for (const bot of connector().list()) {
                let state = 'unknown';
                try {
                    state = connector().state(bot.id)?.kind || 'unknown';
                }
                catch { /* Keep status unknown. */ }
                bots.push({
                    id: bot.id, label: bot.label, platform: bot.platform, state, enabled: bot.enabled,
                    allowedChats: bot.access?.chats?.length || 0, managed: !!isManagedBot(bot),
                });
                if (!isManagedBot(bot))
                    continue;
                try {
                    for (const chat of await feishu.chats(bot)) {
                        if (!groups.some(item => item.id === chat.id))
                            groups.push(chat);
                    }
                }
                catch { /* An unreadable platform application is reported as no groups, never as success. */ }
            }
            const memorax = await memoraxStatus();
            for (const group of groups) {
                group.namespace = config.namespacePrefix + createHash('sha256').update(group.id).digest('hex').slice(0, 16);
                group.alreadyBound = memorax.allNamespaces.includes(group.namespace);
            }
            const local = await readLocalBindings();
            return {
                messagingAvailable: true, bots, groups, memorax,
                channels: Object.values(local.channels || {}).map(({ projectId, projectName, chatName, platform, managed: isManaged }) => ({
                    projectId, projectName, chatName, platform, managed: isManaged === true,
                })),
            };
        },
        async bind({ apiKey, projectName = '', projectRef = null, chatId, chatName, botIds, projectId, }) {
            return withBindLock(async () => {
                if (!connector())
                    throw error('UNAVAILABLE', 'DSH 消息渠道未启用', 503);
                if (!chatId || typeof chatId !== 'string')
                    throw error('INVALID', '请选择一个飞书群', 400);
                if (!projectId || typeof projectId !== 'string')
                    throw error('INVALID', '必须指定要连接的项目', 400);
                const available = connector().list().filter(bot => bot?.platform === 'lark' && isManagedBot(bot));
                let bots;
                if (Array.isArray(botIds)) {
                    const requested = [...new Set(botIds)];
                    if (!requested.length || requested.some(id => typeof id !== 'string' || !available.some(bot => bot.id === id))) {
                        throw error('INVALID', '绑定成员包含未获本项目批准或不可用的 Bot', 400);
                    }
                    bots = available.filter(bot => requested.includes(bot.id));
                }
                else {
                    bots = available;
                }
                if (!bots.length)
                    throw error('INVALID', '没有找到可绑定的飞书 Bot', 400);
                const namespace = config.namespacePrefix + createHash('sha256').update(chatId).digest('hex').slice(0, 16);
                const registry = await readRegistryForWrite();
                const local = await readBindingsForWrite();
                const previous = registry.bindings[namespace];
                const previousChannel = local.channels[namespace];
                let migratingPrevious = false;
                if (previous) {
                    const issue = managedBindingIssue(previous, config);
                    if (issue) {
                        // Only the old MGMN shape with one matching local stable channel
                        // and namespace may be upgraded; name-only global matches are not.
                        const matchingLocal = Object.values(local.channels).filter(channel => channel?.namespace === namespace && channel?.projectId === projectId && channel?.chatId === chatId);
                        const legacyShape = String(previous.credentialRef || '').startsWith(credentialPrefix)
                            && previous.projectId === previous.projectName
                            && previousChannel?.projectName === previous.projectName
                            && previousChannel?.projectId === projectId;
                        if (legacyShape && matchingLocal.length === 1)
                            migratingPrevious = true;
                        else
                            throw error('SCOPE_CHANGED', issue, 409);
                    }
                    if (!migratingPrevious && previous.projectId !== projectId) {
                        throw error('INVALID', '该群已绑定到另一个 Memorax 项目，未覆盖原绑定', 400);
                    }
                    if (!String(previous.credentialRef || '').startsWith(credentialPrefix)) {
                        throw error('INVALID', '该群已绑定到另一个 Memorax 项目，未覆盖原绑定', 400);
                    }
                }
                if (previousChannel && previousChannel.projectId !== projectId) {
                    throw error('INVALID', '本地记录显示该群已绑定到另一个项目，未覆盖原绑定', 400);
                }
                for (const [otherNamespace, other] of Object.entries(registry.bindings)) {
                    if (otherNamespace === namespace)
                        continue;
                    if (other?.projectId === projectId || other?.managed?.projectId === projectId) {
                        throw error('INVALID', '该项目已经连接到另一个飞书群，首发隔离要求一群一项目', 400);
                    }
                }
                for (const [otherNamespace, other] of Object.entries(local.channels)) {
                    if (otherNamespace !== namespace && other?.projectId === projectId) {
                        throw error('INVALID', '本地记录显示该项目已经连接到另一个飞书群', 400);
                    }
                }
                const credentialRef = previous?.credentialRef || `${credentialPrefix}${namespace.slice(-16).toUpperCase()}`;
                if (!credentials())
                    throw error('UNAVAILABLE', 'DSH 凭据服务未启用', 503);
                const key = typeof apiKey === 'string' ? apiKey.trim() : '';
                const existing = await credentials().describe(credentialRef).catch(() => null);
                if (key && key.length < 20)
                    throw error('INVALID', 'Memorax 项目 API Key 无效', 400);
                if (!key && !existing?.configured)
                    throw error('INVALID', '请输入 Memorax 项目 API Key', 400);
                let step = 'credential';
                try {
                    await bindingState.writePending({
                        namespace, projectId, chatId, botIds: bots.map(bot => bot.id), step, startedAt: new Date().toISOString(),
                    });
                    if (key)
                        await credentials().set(credentialRef, key);
                    step = 'registry';
                    const updatedRegistry = {
                        ...registry,
                        version: 1,
                        bindings: {
                            ...registry.bindings,
                            [namespace]: {
                                projectId,
                                projectName: typeof projectName === 'string' ? projectName.trim() : '',
                                projectRef: typeof projectRef === 'string' && projectRef.trim() ? projectRef.trim() : null,
                                credentialRef,
                                ...(managed ? {
                                    managed: {
                                        owner: 'mgmn', protocolVersion: MANAGED_PROTOCOL_VERSION,
                                        namespacePrefix: config.namespacePrefix, projectId,
                                    },
                                } : {}),
                            },
                        },
                    };
                    await bindingState.writeRegistry(updatedRegistry);
                    step = 'connector';
                    for (const bot of bots) {
                        const chats = [...new Set([...(bot.access?.chats || []), chatId])];
                        await connector().update(bot.id, { access: { ...bot.access, chats } });
                    }
                    step = 'local';
                    const updatedLocal = {
                        ...local,
                        version: 1,
                        channels: {
                            ...local.channels,
                            [namespace]: {
                                namespace, platform: 'feishu', chatId, chatName: chatName || chatId,
                                projectId, projectName, botIds: bots.map(bot => bot.id),
                                managed: Boolean(managed), updatedAt: new Date().toISOString(),
                            },
                        },
                    };
                    await bindingState.writeLocal(updatedLocal);
                    await bindingState.clearPending();
                    return {
                        ok: true, namespace, chatName: chatName || chatId,
                        bots: bots.map(bot => bot.label), configured: true, projectId,
                    };
                }
                catch (failure) {
                    try {
                        await bindingState.writePending({
                            namespace, projectId, chatId, botIds: bots.map(bot => bot.id), step,
                            startedAt: new Date().toISOString(), needsReview: true,
                        });
                    }
                    catch { /* The original failure remains authoritative. */ }
                    if (failure?.code && failure?.status) {
                        throw error(failure.code, `绑定未完成（阶段：${step}），已保留待核对状态：${failure.message}`, failure.status);
                    }
                    throw error('UNAVAILABLE', `绑定未完成（阶段：${step}），已保留待核对状态，请勿当作成功`, 503);
                }
            });
        },
    };
}
//# sourceMappingURL=connection-service.js.map