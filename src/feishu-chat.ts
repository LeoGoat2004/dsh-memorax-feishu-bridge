/** Resolve the current Feishu group from dsh-im's public conversation description. */
export interface CurrentFeishuChat {
  sessionRef: string
  channel: string
  botId: string
  chatId: string
  chatName: string
  conversationKey: string
}

function error(code: string, message: string, status = 400) {
  return Object.assign(new Error(message), { code, status })
}

export async function currentFeishuChat(ctx: any, exec: any): Promise<CurrentFeishuChat> {
  const sessionRef = exec?.agent?.id ?? exec?.agent?.session?.id
  if (typeof sessionRef !== 'string' || !sessionRef.trim()) {
    throw error('DENIED', '飞书 Memorax 工具只能在具有渠道会话身份的轮次中使用', 403)
  }
  const im = ctx.get?.('dshIm')
  if (!im || (typeof im.describeConversation !== 'function' && typeof im.describeConversationSync !== 'function')) {
    throw error('DENIED', 'DSH 的 dshIm 渠道服务未启用，无法确定当前飞书群', 503)
  }
  let described: any = null
  try {
    if (typeof im.describeConversation === 'function') {
      described = await im.describeConversation(sessionRef, { includeBotName: false })
    }
  } catch { /* use the synchronous description when available */ }
  if (!described && typeof im.describeConversationSync === 'function') {
    described = im.describeConversationSync(sessionRef)
  }
  if (!described || typeof described.channel !== 'string'
    || typeof described.botId !== 'string' || typeof described.conversationKey !== 'string') {
    throw error('DENIED', '无法识别当前渠道会话的 Bot、群和目标', 403)
  }
  if (described.channel !== 'feishu') {
    throw error('DENIED', '飞书 Memorax 桥只用于飞书群或话题会话', 403)
  }
  if (described.senderIsBot === true) throw error('DENIED', 'Bot 自身消息不能作为记忆请求', 403)
  let chatId = described.chatId
  let chatType = described.chatType
  if ((typeof chatId !== 'string' || !chatId) && described.conversationKey.startsWith('group:')) {
    const parts = described.conversationKey.split(':')
    if (parts[1]) { chatId = parts[1]; chatType = 'group' }
  }
  if (typeof chatId !== 'string' || !chatId) throw error('DENIED', '无法识别当前飞书群', 403)
  if (chatType !== 'group' && chatType !== 'thread') {
    throw error('DENIED', '飞书 Memorax 工具只支持群聊或话题，不支持私聊', 403)
  }
  return {
    sessionRef,
    channel: described.channel,
    botId: described.botId,
    chatId,
    chatName: typeof described.chatTitle === 'string' && described.chatTitle ? described.chatTitle : chatId,
    conversationKey: described.conversationKey,
  }
}
