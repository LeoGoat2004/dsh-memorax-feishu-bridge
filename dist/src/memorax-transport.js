import { normalizeBaseUrl } from './config.js';
export function errorDetail(value) {
    if (value == null)
        return '';
    if (typeof value === 'string')
        return value.slice(0, 500);
    if (typeof value === 'object' && typeof value.message === 'string')
        return value.message.slice(0, 500);
    try {
        return JSON.stringify(value).slice(0, 500);
    }
    catch {
        return String(value).slice(0, 500);
    }
}
export function delay(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason instanceof Error ? signal.reason : new Error('MemoraX 操作已取消'));
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason instanceof Error ? signal.reason : new Error('MemoraX 操作已取消'));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}
export function codedError(code, message, status = 502) {
    return Object.assign(new Error(message), { code, status });
}
export async function memoryxRequest({ baseUrl, apiKey, path, method = 'GET', body, signal, timeoutMs = 60000 }) {
    const timeoutMsSafe = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 60000;
    const timeoutSignal = AbortSignal.timeout(timeoutMsSafe);
    const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    let response;
    try {
        response = await fetch(normalizeBaseUrl(baseUrl) + path, {
            method,
            headers: {
                Authorization: `Token ${apiKey}`,
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: requestSignal,
        });
    }
    catch (error) {
        if (timeoutSignal.aborted)
            throw codedError('UNAVAILABLE', `MemoraX 请求超时（${timeoutMsSafe}ms）。`, 503);
        throw codedError('UNAVAILABLE', `MemoraX 请求失败：${errorDetail(error)}`, 503);
    }
    const text = await response.text();
    let payload = null;
    try {
        payload = text ? JSON.parse(text) : null;
    }
    catch {
        payload = null;
    }
    if (!response.ok) {
        const detail = errorDetail(payload?.error ?? payload?.message ?? payload ?? text);
        throw codedError('UNAVAILABLE', `MemoraX HTTP ${response.status}：${detail || '无错误详情'}`, response.status === 401 || response.status === 403 ? 403 : 502);
    }
    if (payload === null)
        throw codedError('UNAVAILABLE', 'MemoraX 返回了无法解析的响应。', 502);
    if (payload.success === false) {
        throw codedError('UNAVAILABLE', `MemoraX 请求失败：${errorDetail(payload.error ?? payload.message) || 'success=false'}`, 502);
    }
    return payload;
}
//# sourceMappingURL=memorax-transport.js.map