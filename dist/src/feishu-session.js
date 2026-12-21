import { createHash } from 'node:crypto';
/**
 * Derive a stable, opaque MemoraX user_id (the memory subject inside a
 * project) from a Feishu group chat id. The raw chat id is not sent to MemoraX.
 */
export function teamNamespaceForChat(chatId, prefix = 't4-feishugroup-') {
    if (typeof chatId !== 'string' || chatId.trim() === '') {
        throw new Error('飞书群 chat_id 为空，无法确定团队记忆域。');
    }
    const digest = createHash('sha256').update(chatId.trim()).digest('hex').slice(0, 16);
    return `${prefix}${digest}`;
}
/**
 * Whether an IM host chat is a Feishu / Lark group (including topic groups).
 * The chat object is the one carried by ImMessage.chat or returned by
 * ctx.im.chat(key): { key, bot, ref: { id, type }, source }.
 */
export function isFeishuGroupChat(chat) {
    return Boolean(chat)
        && typeof chat.bot === 'string'
        && chat.bot.startsWith('lark:')
        && (chat.ref?.type === 'group' || chat.ref?.type === 'topic');
}
//# sourceMappingURL=feishu-session.js.map