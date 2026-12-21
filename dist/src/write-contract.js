import { codedError, delay, errorDetail, memoryxRequest } from './memorax-transport.js';
export const KIND_LABELS = Object.freeze({
    decision: '决议',
    todo: '待办',
    pitfall: '踩坑',
    note: '团队事实',
});
/** Accept one Add request and return its task handle; never polls here. */
export async function startAddProjectMemory({ baseUrl, apiKey, namespace, kind, content, signal, requestTimeoutMs = 60000, }) {
    const label = KIND_LABELS[kind];
    if (!label)
        throw new Error('kind 必须是 decision、todo、pitfall 或 note。');
    const text = typeof content === 'string' ? content.trim() : '';
    if (text.length < 4)
        throw new Error('content 太短，至少需要 4 个字符。');
    if (text.length > 10000)
        throw new Error('content 超过 10,000 字符，请压缩为自包含的记忆后再写入。');
    const now = Date.now();
    const accepted = await memoryxRequest({
        baseUrl,
        apiKey,
        path: '/v1/memories/add',
        method: 'POST',
        signal,
        timeoutMs: requestTimeoutMs,
        body: {
            user_id: namespace,
            async_mode: true,
            content_type: 'work',
            mode: 'default',
            messages: [{
                    role: 'user',
                    content: `【团队记忆 · ${label}】\n${text}`,
                    timestamp: now,
                }],
            metadata: {
                source: 'dsh-feishu-team-memory',
                kind,
            },
            timestamp: now,
        },
    });
    const taskId = accepted?.data?.task_id ?? accepted?.task_id;
    if (typeof taskId !== 'string' || taskId === '') {
        throw new Error('MemoraX 已受理写入请求，但没有返回 task_id，结果未知；不要自动重发。');
    }
    return {
        status: 'processing',
        namespace, kind, task_id: taskId,
        last_status: String(accepted?.data?.status ?? 'accepted'),
    };
}
/** Query one known Add task. Never submits another write. */
export async function getAddStatus({ baseUrl, apiKey, namespace, kind, taskId, signal, requestTimeoutMs = 60000, }) {
    if (typeof taskId !== 'string' || taskId.trim() === '')
        throw new Error('缺少 Add task_id，结果未知，需要人工对账。');
    const raw = await memoryxRequest({
        baseUrl,
        apiKey,
        path: `/v1/memories/add/status/${encodeURIComponent(taskId)}`,
        method: 'GET',
        signal,
        timeoutMs: Math.min(requestTimeoutMs, 30000),
    });
    const state = raw?.data && typeof raw.data === 'object' && typeof raw.data.status === 'string'
        ? raw.data
        : raw;
    const lastStatus = String(state?.status ?? 'unknown');
    if (lastStatus === 'success') {
        const value = { status: 'saved', namespace, kind, task_id: taskId };
        if (typeof state?.memory?.total === 'number')
            value.memory_count = state.memory.total;
        return value;
    }
    if (lastStatus === 'failed') {
        throw codedError('UNAVAILABLE', `MemoraX 写入失败（task_id ${taskId}）：${errorDetail(state?.error) || '未提供错误原因'}`, 502);
    }
    return { status: 'processing', namespace, kind, task_id: taskId, last_status: lastStatus };
}
/**
 * Legacy convenience wrapper. It polls an already accepted task and never
 * resubmits after a timeout or connection failure.
 */
export async function rememberProjectMemory({ baseUrl, apiKey, namespace, kind, content, signal, requestTimeoutMs = 60000, pollTimeoutMs = 45000, pollIntervalMs = 1500, }) {
    const accepted = await startAddProjectMemory({
        baseUrl, apiKey, namespace, kind, content, signal, requestTimeoutMs,
    });
    const taskId = accepted.task_id;
    const pollBudget = Number.isFinite(pollTimeoutMs) && pollTimeoutMs >= 0 ? pollTimeoutMs : 45000;
    const pollEvery = Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : 1500;
    const deadline = Date.now() + pollBudget;
    let lastStatus = accepted.last_status;
    while (Date.now() < deadline) {
        const waitMs = Math.max(250, Math.min(pollEvery, deadline - Date.now()));
        await delay(waitMs, signal);
        const value = await getAddStatus({
            baseUrl, apiKey, namespace, kind, taskId, signal, requestTimeoutMs,
        });
        if (value.status === 'saved')
            return value;
        lastStatus = value.last_status;
    }
    return { status: 'processing', namespace, kind, task_id: taskId, last_status: lastStatus };
}
//# sourceMappingURL=write-contract.js.map