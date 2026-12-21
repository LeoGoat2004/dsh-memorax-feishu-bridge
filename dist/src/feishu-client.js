/**
 * Small Feishu API adapter: only outbound JSON calls, chat discovery and
 * message reactions. It deliberately knows nothing about Memorax bindings.
 */
export function createFeishuClient({ ctx, error }) {
    const credentials = () => ctx.get('credentials');
    const connector = () => ctx.get('imConnector');
    let larkToken = { value: '', expiresAt: 0 };
    async function jsonRequest(url, { method = 'GET', token, body } = {}) {
        let response;
        try {
            response = await fetch(url, {
                method,
                headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
                body: body ? JSON.stringify(body) : undefined,
                signal: AbortSignal.timeout(12000),
            });
        }
        catch {
            throw error('UNAVAILABLE', '外部服务暂时无法连接，请稍后重试', 503);
        }
        const text = await response.text();
        let data = null;
        try {
            data = JSON.parse(text);
        }
        catch { /* invalid external payload stays private */ }
        if (!response.ok || !data)
            throw error('UNAVAILABLE', `外部服务返回错误（HTTP ${response.status}）`, 502);
        return data;
    }
    async function botSecret(botId) {
        const record = await credentials()?.readRecord(`im-connector/${botId}`);
        return record?.kind === 'grant' ? record.payload?.secret : undefined;
    }
    async function chats(bot) {
        if (bot.platform !== 'lark')
            return [];
        const secret = await botSecret(bot.id);
        if (!secret)
            return [];
        const token = await jsonRequest('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
            method: 'POST', body: { app_id: bot.appId, app_secret: secret },
        });
        if (!token.tenant_access_token)
            return [];
        const data = await jsonRequest('https://open.feishu.cn/open-apis/im/v1/chats?page_size=100', { token: token.tenant_access_token });
        return (data.data?.items || []).map(item => ({ id: item.chat_id, name: item.name || '未命名群聊', botId: bot.id }));
    }
    async function acknowledge({ botId, messageId, emoji = 'OK' } = {}) {
        if (!botId || !messageId)
            return false;
        try {
            const bot = connector()?.get(botId);
            if (!bot)
                return false;
            if (larkToken.expiresAt <= Date.now()) {
                const secret = await botSecret(botId);
                if (!secret)
                    return false;
                const grant = await jsonRequest('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
                    method: 'POST', body: { app_id: bot.appId, app_secret: secret },
                });
                if (!grant.tenant_access_token)
                    return false;
                larkToken = { value: grant.tenant_access_token, expiresAt: Date.now() + Math.max(60, (grant.expire || 7200) - 120) * 1000 };
            }
            const response = await fetch(`https://open.feishu.cn/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reactions`, {
                method: 'POST',
                headers: { authorization: `Bearer ${larkToken.value}`, 'content-type': 'application/json' },
                body: JSON.stringify({ reaction_type: { emoji_type: emoji } }),
                signal: AbortSignal.timeout(8000),
            });
            return response.ok;
        }
        catch {
            return false;
        }
    }
    return { chats, acknowledge };
}
//# sourceMappingURL=feishu-client.js.map