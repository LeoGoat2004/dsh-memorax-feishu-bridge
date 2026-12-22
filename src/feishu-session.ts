import { createHash } from 'node:crypto'

/**
 * Derive a stable, opaque MemoraX user_id (the memory subject inside a
 * project) from a Feishu group chat id. The raw chat id is not sent to MemoraX.
 */
export function teamNamespaceForChat(chatId: any, prefix = 't4-feishugroup-') {
  if (typeof chatId !== 'string' || chatId.trim() === '') {
    throw new Error('飞书群 chat_id 为空，无法确定团队记忆域。')
  }
  const digest = createHash('sha256').update(chatId.trim()).digest('hex').slice(0, 16)
  return `${prefix}${digest}`
}
