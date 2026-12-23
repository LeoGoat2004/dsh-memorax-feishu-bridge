import { currentFeishuChat } from './feishu-chat.js'

const VIEW_LABELS: Record<string, string> = {
  summary: '检索摘要', facts: '细粒度线索', prefer_raw: '优先核对原文', raw: '请求原文投影',
}
const KIND_LABELS: Record<string, string> = {
  note: '团队事实', decision: '决议', todo: '待办', pitfall: '踩坑经验',
}
const VIEWS = ['summary', 'facts', 'prefer_raw', 'raw']
const KINDS = ['note', 'decision', 'todo', 'pitfall']
const textBlock = (text: string) => [{ type: 'text', text }]
const object = (properties: any = {}, required: string[] = []) => ({
  type: 'object', properties, required, additionalProperties: false,
})
const searchOutput = object({
  namespace: { type: 'string' },
  query: { type: 'string' },
  requestedView: { type: 'string' },
  count: { type: 'integer' },
  truncated: { type: 'boolean' },
  results: { type: 'array', items: { type: 'object', additionalProperties: true } },
}, ['namespace', 'query', 'requestedView', 'count', 'truncated', 'results'])

/** Tools that make the Feishu bridge usable without any other memory-network plugin. */
export function registerStandaloneTools(ctx: any, service: any) {
  const disposers: any[] = []
  const register = (definition: any) => {
    const dispose = ctx.tools.register(definition)
    if (typeof dispose === 'function') disposers.push(dispose)
  }
  async function chatOf(exec: any) {
    return currentFeishuChat(ctx, exec)
  }
  async function bindingOf(exec: any) {
    const chat = await chatOf(exec)
    const binding = await service.bindingForChat(chat.chatId)
    if (!binding) {
      throw Object.assign(new Error('当前飞书群尚未绑定 Memorax namespace。请先配置 DSH 凭据，再调用 memorax_feishu_bind。'), {
        code: 'INVALID', status: 400,
      })
    }
    return { chat, binding }
  }

  register({
    name: 'memorax_feishu_bind',
    description: '把当前飞书群绑定到一个 Memorax namespace。API Key 必须已由用户在 DSH Credentials 中以引用保存；本工具只接收 credentialRef，不接收或输出密钥。仅支持飞书群/话题。',
    parameters: object({
      credentialRef: { type: 'string', description: 'DSH Credentials 中已有的引用名，不是 API Key 本身。' },
      label: { type: 'string', description: '可选的显示名称。' },
      replaceExisting: { type: 'boolean', description: '当前群已有另一绑定时，是否由用户明确确认覆盖。' },
    }, ['credentialRef']),
    output: {
      schema: object({
        ok: { type: 'boolean' }, bindingId: { type: 'string' }, namespace: { type: 'string' },
        label: { type: 'string' }, chatId: { type: 'string' }, chatName: { type: 'string' },
        botIds: { type: 'array', items: { type: 'string' } }, configured: { type: 'boolean' },
      }),
      render: (_args: any, value: any) => textBlock(`已把 ${value.label || value.bindingId} 绑定到当前飞书群（namespace：${value.namespace}）。`),
    },
    async execute(args: any, exec: any) {
      const chat = await chatOf(exec)
      return service.bind({
        credentialRef: args.credentialRef, label: args.label || '', chatId: chat.chatId,
        chatName: chat.chatName, botIds: [chat.botId], replaceExisting: args.replaceExisting === true,
      })
    },
  })

  register({
    name: 'memorax_feishu_unbind',
    description: '解除当前飞书群的 Memorax namespace 绑定。不会删除 Memorax 中的记忆。',
    parameters: object(),
    output: {
      schema: object({ ok: { type: 'boolean' }, removed: { type: 'integer' } }),
      render: (_args: any, value: any) => textBlock(value.removed
        ? '已解除当前飞书群与 Memorax namespace 的绑定；云端记忆未删除。'
        : '当前飞书群没有 Memorax 绑定。'),
    },
    async execute(_args: any, exec: any) {
      const chat = await chatOf(exec)
      const binding = await service.bindingForChat(chat.chatId)
      if (!binding) return { ok: true, removed: 0 }
      const result = await service.unbind(binding.bindingId)
      return { ok: result.ok, removed: result.removed }
    },
  })

  register({
    name: 'memorax_feishu_status',
    description: '查看当前飞书群绑定的 Memorax namespace、显示名称和连接状态。此工具只读，不访问云端记忆正文。',
    parameters: object(),
    output: {
      schema: object({ chatId: { type: 'string' }, bound: { type: 'boolean' }, namespace: { type: 'string' }, label: { type: 'string' }, memoraxConfigured: { type: 'boolean' } }, ['chatId', 'bound', 'memoraxConfigured']),
      render: (_args: any, value: any) => textBlock(value.bound
        ? `当前飞书群已绑定 Memorax namespace：${value.namespace}（${value.label || '未命名连接'}）；${value.memoraxConfigured ? '访问凭据已配置' : '访问凭据尚未配置'}。`
        : '当前飞书群尚未绑定 Memorax namespace。'),
    },
    async execute(_args: any, exec: any) {
      const chat = await chatOf(exec)
      const binding = await service.bindingForChat(chat.chatId)
      const status = await service.status()
      return {
        chatId: chat.chatId, bound: Boolean(binding),
        ...(binding ? { namespace: binding.namespace, label: binding.label } : {}),
        memoraxConfigured: status.memorax?.configured === true,
      }
    },
  })

  register({
    name: 'memorax_feishu_search',
    description: '检索当前飞书群已绑定的 Memorax team memory。查询只在绑定的 namespace 内执行；未绑定或私聊会被拒绝。',
    parameters: object({
      query: { type: 'string', description: '要查找的团队记忆，最多 1024 个字符。' },
      top_k: { type: 'integer', description: '返回条数 1–10，默认 4。' },
      view: { type: 'string', enum: VIEWS, description: '检索投影，默认 summary。' },
    }, ['query']),
    output: {
      schema: searchOutput,
      render: (_args: any, value: any) => {
        const label = VIEW_LABELS[value.requestedView] || value.requestedView
        if (!value.count) return textBlock(`本次在绑定的 Memorax namespace 中未检索到相关记忆（${label}）。这只说明本次没有命中。`)
        const lines = [`Memorax 团队记忆：返回 ${value.count} 条（${label}）。`]
        for (const item of value.results) lines.push(`- ${item.id || '无 ID'}：${item.memory || ''}`)
        if (value.truncated) lines.push('结果有截断，不能当作完整原文。')
        return textBlock(lines.join('\n'))
      },
    },
    async execute(args: any, exec: any) {
      const { chat, binding } = await bindingOf(exec)
      const topK = Number.isInteger(args.top_k) ? args.top_k : 4
      const value = await service.searchMemories(binding.bindingId, args.query, topK, {
        view: args.view || 'summary',
        scopeKey: `chat:${chat.chatId}:session:${chat.sessionRef}`,
      })
      return { ...value, namespace: binding.namespace }
    },
  })

  register({
    name: 'memorax_feishu_remember',
    description: '把一条内容写入当前飞书群绑定的 Memorax namespace，属于团队共享记忆。写入是异步的；只有 status=saved 才能说保存完成，processing 只能说明已受理。',
    parameters: object({
      content: { type: 'string', description: '要记住的自包含内容，4–10000 字符。' },
      kind: { type: 'string', enum: KINDS, description: '记忆类型，默认 note。' },
    }, ['content']),
    output: {
      schema: object({ status: { type: 'string' }, taskId: { type: 'string' }, kind: { type: 'string' } }, ['status', 'kind']),
      render: (_args: any, value: any) => textBlock(value.status === 'saved'
        ? `Memorax 写入成功，类型：${KIND_LABELS[value.kind] || value.kind}。请检索确认显示内容。`
        : `Memorax 已受理写入，当前状态：${value.status}，任务：${value.taskId || '未知'}。不要当作已保存成功。`),
    },
    async execute(args: any, exec: any) {
      const { binding } = await bindingOf(exec)
      const value = await service.addMemory(binding.bindingId, { content: args.content, kind: args.kind || 'note' })
      return { status: value.status, ...(value.taskId ? { taskId: value.taskId } : {}), kind: value.kind }
    },
  })

  register({
    name: 'memorax_feishu_task_status',
    description: '查询当前群一次已受理 Memorax 写入的状态；不会重发写入。',
    parameters: object({ taskId: { type: 'string', description: 'memorax_feishu_remember 返回的任务 ID。' } }, ['taskId']),
    output: {
      schema: object({ status: { type: 'string' } }),
      render: (_args: any, value: any) => textBlock(`Memorax 写入任务状态：${value.status}。`),
    },
    async execute(args: any, exec: any) {
      const { binding } = await bindingOf(exec)
      return service.memoryStatus(binding.bindingId, args.taskId, binding.namespace)
    },
  })

  return () => {
    for (const dispose of disposers.splice(0)) {
      try { dispose() } catch { /* already disposed by the host */ }
    }
  }
}
