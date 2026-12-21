import { normalizeConfig } from './config.js';
import { resolveProjectBinding } from './binding-registry.js';
import { KIND_LABELS, SEARCH_VIEWS, rememberProjectMemory, searchProjectMemory } from './memorax-client.js';
export const name = 'memorax-feishu-bridge';
export const inject = ['tools', 'credentials', 'im'];
function textBlock(text) {
    return [{ type: 'text', text }];
}
function projectTitle(value) {
    return value?.projectName || value?.projectId || '未命名项目';
}
function sessionIdOf(exec) {
    const id = exec?.agent?.id ?? exec?.agent?.session?.id;
    if (typeof id !== 'string' || id === '') {
        throw new Error('MemoraX 飞书团队记忆工具需要一个 DSH Agent 会话。');
    }
    return id;
}
const VIEW_LABELS = {
    summary: '检索摘要',
    facts: '细粒度线索',
    prefer_raw: '优先核对原文',
    raw: '请求原文投影',
};
function itemProjectionLabel(item) {
    if (item.rawMissing === true)
        return '原文缺失，已回退';
    if (item.projection === 'summary')
        return '摘要';
    if (item.projection === 'fact')
        return '细粒度线索';
    if (item.projection === 'raw')
        return '原文投影';
    return '内容粒度未确认';
}
const CHAT_PARAM = {
    type: 'string',
    description: '可选：本条消息头部 <im-chat key="…"> 的 key（也可只传聊天 ID oc_…）。同一轮次混入多个群聊的消息时用它指明要操作哪个飞书群；省略时使用触发本回合的消息所在群聊。',
};
export function apply(ctx, inputConfig) {
    const config = normalizeConfig(inputConfig);
    async function apiKey(credentialRef) {
        const resolved = await ctx.credentials.resolve(credentialRef);
        if (!resolved?.value) {
            throw new Error(`MemoraX 项目 API Key 未配置：请在 DSH 凭据文件 refs 中设置 ${credentialRef}。`);
        }
        return resolved.value;
    }
    async function scopeOf(exec, chat) {
        return resolveProjectBinding({ sessionId: sessionIdOf(exec), config, im: ctx.im, chat });
    }
    ctx.tools.register({
        name: 'memorax_feishu_search',
        description: '检索当前飞书群绑定的 MemoraX 项目中的团队记忆。'
            + '当群成员问及“之前/上次/谁决定的/为什么这么定/还有什么待办/交接”时，或要引用团队过去的决议、待办、踩坑记录时，必须先调用本工具检索，再根据返回的记忆作答。'
            + '返回记忆的 id、内容、记录时间和来源元数据。本次空结果只能说明本次未检索到，不能推断团队从来没有相关记录，不要编造历史。'
            + '可通过 view 按需选择摘要、细粒度线索、优先核对原文或原文投影；原文缺失或粒度未确认时必须如实说明，不能把摘要当完整原文。当前独立桥没有可信工作写入会话映射，不提供 workRef 定向核对，也不会把它静默改写为普通检索。'
            + '本工具只查询当前飞书群绑定的记忆域和项目，不能跨群或跨项目查询；私聊和 QQ 群聊会被拒绝。',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                query: { type: 'string', description: '要查找的团队历史，用自然语言描述，最多 1024 个字符。' },
                top_k: { type: 'integer', description: '返回的最相关记忆条数，默认 4，可设 1–10；宁少勿滥。' },
                view: { type: 'string', enum: SEARCH_VIEWS, description: '可选检索投影：summary 摘要（默认）、facts 细粒度线索、prefer_raw 优先核对原文、raw 请求原文投影。' },
                chat: CHAT_PARAM,
            },
            required: ['query'],
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: true,
                properties: {
                    namespace: { type: 'string' },
                    projectId: { type: 'string' },
                    projectName: { type: 'string' },
                    query: { type: 'string' },
                    requestedView: { type: 'string', enum: SEARCH_VIEWS },
                    count: { type: 'integer' },
                    truncated: { type: 'boolean' },
                    results: {
                        type: 'array',
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                id: { type: 'string' },
                                memory: { type: 'string' },
                                score: { type: 'number' },
                                created_at: { type: 'string' },
                                updated_at: { type: 'string' },
                                source: { type: 'string' },
                                kind: { type: 'string' },
                                projection: { type: 'string', enum: ['summary', 'fact', 'raw', 'unknown'] },
                                rawMissing: { oneOf: [{ type: 'boolean' }, { type: 'null' }] },
                                truncated: { type: 'boolean' },
                                evidenceRef: { type: 'string' },
                            },
                            required: ['memory', 'projection', 'rawMissing', 'truncated'],
                        },
                    },
                },
                required: ['namespace', 'query', 'requestedView', 'count', 'results', 'truncated'],
            },
            render(_args, value) {
                const project = projectTitle(value);
                if (!value || value.count === 0) {
                    return textBlock(`MemoraX 团队记忆（项目：${project}）：本次未检索到与「${value?.query ?? ''}」相关的记录（${VIEW_LABELS[value?.requestedView] || '检索摘要'}）。这只说明本次检索没有命中，不表示团队从未有过相关记录，不要编造历史。`);
                }
                const lines = [`MemoraX 团队记忆（项目：${project}）本次返回 ${value.count} 条（${VIEW_LABELS[value.requestedView] || '检索摘要'}）：`];
                value.results.forEach((item, index) => {
                    lines.push('');
                    lines.push(`[${index + 1}] ${item.memory}`);
                    lines.push(`内容粒度：${itemProjectionLabel(item)}${item.truncated ? '；内容已截断，不能当作完整原文' : ''}`);
                    if (item.id)
                        lines.push(`记忆 ID：${item.id}`);
                    if (item.evidenceRef)
                        lines.push(`短期证据引用：${item.evidenceRef}（仅同会话短期有效，不能替代团队确认）`);
                    if (item.created_at)
                        lines.push(`记录时间：${item.created_at}`);
                    if (item.updated_at && item.updated_at !== item.created_at)
                        lines.push(`更新时间：${item.updated_at}`);
                    if (item.kind)
                        lines.push(`类型：${item.kind}`);
                    if (item.source)
                        lines.push(`来源：${item.source}`);
                });
                lines.push('', '回答时请说明内容粒度与来源边界，并保留必要的记忆 ID 与时间；不要把摘要或截断内容当作完整原文。');
                lines.push('当前未提供工作定向检索映射；本次是普通域检索，不会自动附加工作过滤。');
                return textBlock(lines.join('\n'));
            },
        },
        async execute(args, exec) {
            const query = typeof args?.query === 'string' ? args.query.trim() : '';
            if (query === '' || query.length > 1024)
                throw new Error('query 去除首尾空白后需为 1–1024 个字符。');
            const topK = args?.top_k === undefined ? config.topK : args.top_k;
            if (!Number.isInteger(topK) || topK < 1 || topK > 10)
                throw new Error('top_k 必须是 1–10 的整数。');
            const view = args?.view === undefined ? 'summary' : args.view;
            if (!SEARCH_VIEWS.includes(view))
                throw new Error('view 必须是 summary、facts、prefer_raw 或 raw。');
            if (args && Object.hasOwn(args, 'workRef')) {
                if (typeof args.workRef !== 'string' || !args.workRef.trim())
                    throw new Error('workRef 必须是非空引用。');
                throw new Error('当前桥没有该工作的可信写入会话映射，不能定向核对；请省略 workRef，使用普通检索。');
            }
            const scope = await scopeOf(exec, args?.chat);
            const scopeKey = sessionIdOf(exec);
            const value = await searchProjectMemory({
                baseUrl: config.baseUrl,
                apiKey: await apiKey(scope.credentialRef),
                namespace: scope.namespace,
                query,
                topK,
                view,
                signal: exec.signal,
                timeoutMs: config.requestTimeoutMs,
                evidenceContext: { projectId: scope.projectId, scopeKey },
            });
            return { ...value, projectId: scope.projectId, projectName: scope.projectName };
        },
    });
    ctx.tools.register({
        name: 'memorax_feishu_remember',
        description: '把当前飞书群里已经确认、值得长期共享的团队记忆写入 MemoraX，保存到当前群所绑定的项目。'
            + '使用时机：群成员明确说“记住/记一下”，或讨论已形成明确决议、待办、踩坑时。'
            + 'kind=decision 时 content 要写清结论、理由、时间、决策人；kind=todo 要写清事项、负责人、截止时间；kind=pitfall 要写清问题与解决办法。'
            + 'content 应是一段自包含的中文陈述，保留群里给出的真实细节和提问者/决策人信息。'
            + '禁止写入 API Key、密码、手机号、身份证号、住址、私聊隐私或未经确认的猜测。'
            + '工具会等待 MemoraX 异步写入完成；只有返回 status=saved 才能告诉群友“已保存”。'
            + 'MGMN 受管的飞书群已关闭 Bot 自动直写：不会调用 Add，只提示由 DSH 本机所有者在 MGMN 控制台显式确认提交；传入 confirmed 等额外字段也无效。',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                kind: {
                    type: 'string',
                    enum: ['decision', 'todo', 'pitfall', 'note'],
                    description: '团队记忆类型：decision=决议，todo=待办，pitfall=踩坑，note=普通团队事实。',
                },
                content: {
                    type: 'string',
                    description: '要保存的团队记忆正文；写成自包含的陈述，至少 4 个字符，最多 10,000 个字符。',
                },
                chat: CHAT_PARAM,
            },
            required: ['kind', 'content'],
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: true,
                properties: {
                    status: { type: 'string', enum: ['saved', 'processing'] },
                    namespace: { type: 'string' },
                    projectId: { type: 'string' },
                    projectName: { type: 'string' },
                    kind: { type: 'string' },
                    task_id: { type: 'string' },
                    memory_count: { type: 'integer' },
                    last_status: { type: 'string' },
                },
                required: ['status', 'namespace', 'kind', 'task_id'],
            },
            render(_args, value) {
                const project = projectTitle(value);
                if (value?.status === 'saved') {
                    return textBlock(`已保存到 MemoraX 团队记忆（项目：${project}，类型：${KIND_LABELS[value.kind] ?? value.kind}）。task_id：${value.task_id}。可以告诉群友已经记下。`);
                }
                return textBlock(`已提交 MemoraX 团队记忆（项目：${project}，类型：${KIND_LABELS[value?.kind] ?? value?.kind}），但异步处理尚未完成，task_id：${value?.task_id}，最后状态：${value?.last_status ?? 'unknown'}。不要声称已经保存成功，可以稍后用 memorax_feishu_search 确认。`);
            },
        },
        async execute(args, exec) {
            const kind = args?.kind;
            if (!Object.hasOwn(KIND_LABELS, kind))
                throw new Error('kind 必须是 decision、todo、pitfall 或 note。');
            if (typeof args?.content !== 'string')
                throw new Error('content 必须是字符串。');
            const scope = await scopeOf(exec, args?.chat);
            if (scope.managed) {
                throw new Error('当前是 MGMN 受管飞书群，Bot 自动直写已关闭。请在 MGMN 控制台由 DSH 本机所有者核对内容并显式确认提交；本次没有调用 Memorax Add。');
            }
            const value = await rememberProjectMemory({
                baseUrl: config.baseUrl,
                apiKey: await apiKey(scope.credentialRef),
                namespace: scope.namespace,
                kind,
                content: args.content,
                signal: exec.signal,
                requestTimeoutMs: config.requestTimeoutMs,
                pollTimeoutMs: config.pollTimeoutMs,
                pollIntervalMs: config.pollIntervalMs,
            });
            return { ...value, projectId: scope.projectId, projectName: scope.projectName };
        },
    });
    ctx.tools.register({
        name: 'memorax_feishu_project_status',
        description: '返回当前飞书群绑定的 MemoraX 项目名称和项目 ID。当群成员想确认这个群的记忆写到哪个项目，或排查记忆归属时使用。只读，不访问飞书消息或 MemoraX 记忆内容。',
        parameters: { type: 'object', additionalProperties: false, properties: { chat: CHAT_PARAM } },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    namespace: { type: 'string' },
                    projectId: { type: 'string' },
                    projectName: { type: 'string' },
                },
                required: ['namespace', 'projectId', 'projectName'],
            },
            render(_args, value) {
                return textBlock(`当前飞书群绑定的 MemoraX 项目：${value.projectName || '未命名项目'}（项目 ID：${value.projectId}）。`);
            },
        },
        async execute(_args, exec) {
            const scope = await scopeOf(exec, _args?.chat);
            return { namespace: scope.namespace, projectId: scope.projectId, projectName: scope.projectName };
        },
    });
}
//# sourceMappingURL=index.js.map