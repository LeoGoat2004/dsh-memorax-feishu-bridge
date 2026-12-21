import { homedir } from 'node:os';
import { join } from 'node:path';
export const DEFAULT_BASE_URL = 'https://platform.memoraxai.com';
export const DEFAULT_NAMESPACE_PREFIX = 't4-feishugroup-';
export const DEFAULT_REGISTRY_PATH = join(homedir(), '.dsh', 'feishu-memorax-bindings.json');
function expandHome(value) {
    if (typeof value !== 'string' || value.trim() === '')
        return undefined;
    return value.trim().replace(/^~(?=$|[\\/])/, homedir());
}
export function normalizeBaseUrl(value) {
    const base = String(value || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
    return base.endsWith('/v1') ? base.slice(0, -3) : base;
}
export function normalizeConfig(input = {}) {
    const registryPath = expandHome(input.registryPath) || DEFAULT_REGISTRY_PATH;
    return {
        baseUrl: normalizeBaseUrl(input.baseUrl),
        registryPath,
        namespacePrefix: typeof input.namespacePrefix === 'string' && input.namespacePrefix !== ''
            ? input.namespacePrefix
            : DEFAULT_NAMESPACE_PREFIX,
        topK: Number.isInteger(input.topK) ? input.topK : 4,
        pollTimeoutMs: Number.isFinite(input.pollTimeoutMs) ? input.pollTimeoutMs : 45000,
        pollIntervalMs: Number.isFinite(input.pollIntervalMs) ? input.pollIntervalMs : 1500,
        requestTimeoutMs: Number.isFinite(input.requestTimeoutMs) ? input.requestTimeoutMs : 60000,
    };
}
//# sourceMappingURL=config.js.map