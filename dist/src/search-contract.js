import { rememberSharedEvidence } from './evidence-store.js';
import { codedError, memoryxRequest } from './memorax-transport.js';
export const SEARCH_VIEWS = Object.freeze(['summary', 'facts', 'prefer_raw', 'raw']);
export const MAX_RESULT_CHARS = 2000;
export const MAX_ROUND_CHARS = 8000;
function chars(value) {
    return Array.from(value);
}
function truncateText(value, limit) {
    const all = chars(value);
    if (all.length <= limit)
        return { text: value, truncated: false };
    return { text: all.slice(0, limit).join(''), truncated: true };
}
function validProjection(value) {
    return value === 'summary' || value === 'fact' || value === 'raw' || value === 'unknown';
}
function explicitProjection(value) {
    if (value === 'facts')
        return 'fact';
    return validProjection(value) ? value : null;
}
/**
 * Determine what the response actually contains, not merely what was requested.
 * Summary and Fact results share the documented `data.data[].memory` layout.
 * Raw content is trusted only with an explicit service marker or a raw text
 * field; an unknown shape stays unknown and is never presented as verified raw.
 */
function classifyProjection(item, data, payload, requestedView) {
    const marker = explicitProjection(item?.projection)
        ?? explicitProjection(item?.output_mode)
        ?? explicitProjection(data?.projection)
        ?? explicitProjection(data?.output_mode)
        ?? explicitProjection(payload?.projection)
        ?? explicitProjection(payload?.output_mode);
    const hasRawField = typeof item?.raw_text === 'string' || typeof item?.original_text === 'string';
    const rawMissing = item?.raw_text_missing === true || item?.rawMissing === true
        || data?.raw_text_missing === true || data?.rawMissing === true;
    if (rawMissing)
        return { projection: 'summary', contentField: 'memory' };
    if ((requestedView === 'raw' || requestedView === 'prefer_raw') && hasRawField) {
        return { projection: 'raw', contentField: 'raw_text' };
    }
    if (marker)
        return { projection: marker, contentField: 'memory' };
    if (requestedView === 'summary' || requestedView === 'prefer_raw')
        return { projection: 'summary', contentField: 'memory' };
    if (requestedView === 'facts')
        return { projection: 'fact', contentField: 'memory' };
    return { projection: 'unknown', contentField: 'memory' };
}
function rawMissingFlag(item, data) {
    for (const candidate of [item?.raw_text_missing, item?.rawMissing, data?.raw_text_missing, data?.rawMissing]) {
        if (candidate === true || candidate === false)
            return candidate;
    }
    return null;
}
function normalizeWorkFilter(filter) {
    if (filter === undefined || filter === null)
        return undefined;
    if (typeof filter !== 'object' || Array.isArray(filter))
        throw new Error('工作检索过滤条件格式无效。');
    const sessionId = typeof filter.sessionId === 'string' ? filter.sessionId.trim() : '';
    if (!sessionId || sessionId.length > 255)
        throw new Error('工作检索过滤缺少合法的写入会话映射。');
    const terms = [{ session_id: { eq: sessionId } }];
    if (filter.createdAtGte !== undefined) {
        const stamp = typeof filter.createdAtGte === 'string' ? filter.createdAtGte.trim() : '';
        if (!stamp || Number.isNaN(Date.parse(stamp)))
            throw new Error('工作检索的起始时间格式无效。');
        terms.push({ created_at: { gte: stamp } });
    }
    return { and: terms };
}
/**
 * Search one namespace inside the project selected by the API key.
 *
 * Existing `searchProjectMemory(baseUrl, apiKey, namespace, query, topK)` call
 * sites remain valid. `view` selects exactly one documented projection per
 * request; raw text is never inferred from the request alone.
 */
export async function searchProjectMemory({ baseUrl, apiKey, namespace, query, topK = 4, view = 'summary', options = {}, workFilter, signal, timeoutMs = 60000, maxItemChars = MAX_RESULT_CHARS, maxRoundChars = MAX_ROUND_CHARS, evidenceContext = {}, }) {
    const normalizedQuery = typeof query === 'string' ? query.trim() : '';
    if (normalizedQuery === '' || normalizedQuery.length > 1024)
        throw new Error('query 去除首尾空白后需为 1–1024 个字符。');
    const k = topK === undefined ? 4 : topK;
    if (!Number.isInteger(k) || k < 1 || k > 10)
        throw new Error('top_k 必须是 1–10 的整数。');
    const requestedView = options?.view ?? view ?? 'summary';
    if (!SEARCH_VIEWS.includes(requestedView))
        throw new Error(`不支持的检索视图：${String(requestedView)}。`);
    const filters = normalizeWorkFilter(options?.workFilter ?? workFilter);
    if (filters && options?.rawFilters !== undefined)
        throw new Error('不接受调用方直接提供的原始过滤条件。');
    const body = {
        user_id: namespace,
        query: normalizedQuery,
        mode: 'fast',
        output_mode: 'summary',
        top_k: k,
    };
    if (requestedView === 'facts')
        body.output_mode = 'facts';
    else if (requestedView === 'raw')
        body.output_mode = 'raw';
    else if (requestedView === 'prefer_raw')
        body.return_raw_text = true;
    if (filters)
        body.filters = filters;
    const payload = await memoryxRequest({
        baseUrl,
        apiKey,
        path: '/v1/memories/search',
        method: 'POST',
        signal,
        timeoutMs,
        body,
    });
    const data = payload.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw codedError('UNAVAILABLE', 'MemoraX 检索响应缺少 data 对象，结果未核实。', 502);
    }
    if (data.status !== undefined && data.status !== 'completed') {
        throw codedError('UNAVAILABLE', `MemoraX 检索未完成（status=${String(data.status)}），请稍后重试。`, 503);
    }
    if (!Array.isArray(data.data)) {
        throw codedError('UNAVAILABLE', 'MemoraX 检索响应缺少结果数组，不能当作空结果。', 502);
    }
    const itemLimit = Number.isInteger(maxItemChars) && maxItemChars > 0 ? maxItemChars : MAX_RESULT_CHARS;
    const roundLimit = Number.isInteger(maxRoundChars) && maxRoundChars > 0 ? maxRoundChars : MAX_ROUND_CHARS;
    let remaining = roundLimit;
    let roundTruncated = false;
    const results = data.data.map((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            throw codedError('UNAVAILABLE', `MemoraX 检索响应第 ${index + 1} 项不是对象，结果未核实。`, 502);
        }
        const { projection, contentField } = classifyProjection(item, data, payload, requestedView);
        const rawContent = contentField === 'raw_text'
            ? item.raw_text ?? item.original_text
            : item.memory;
        if (projection !== 'unknown' && typeof rawContent !== 'string') {
            throw codedError('UNAVAILABLE', `MemoraX 检索响应第 ${index + 1} 项缺少可读文本，结果未核实。`, 502);
        }
        const sourceText = typeof rawContent === 'string' ? rawContent : '';
        const local = truncateText(sourceText, Math.min(itemLimit, Math.max(0, remaining)));
        remaining = Math.max(0, remaining - chars(local.text).length);
        if (local.truncated)
            roundTruncated = true;
        const result = { projection, rawMissing: rawMissingFlag(item, data), truncated: local.truncated };
        if (typeof item.id === 'string' && item.id)
            result.id = item.id;
        result.memory = local.text;
        if (typeof item.score === 'number')
            result.score = item.score;
        if (typeof item.created_at === 'string')
            result.created_at = item.created_at;
        if (typeof item.updated_at === 'string')
            result.updated_at = item.updated_at;
        if (typeof item.metadata?.source === 'string')
            result.source = item.metadata.source;
        if (typeof item.metadata?.kind === 'string')
            result.kind = item.metadata.kind;
        return result;
    });
    const value = {
        namespace,
        query: normalizedQuery,
        requestedView,
        count: results.length,
        results,
        truncated: roundTruncated || results.some(item => item.truncated),
    };
    rememberSharedEvidence(namespace, value, evidenceContext);
    return value;
}
//# sourceMappingURL=search-contract.js.map