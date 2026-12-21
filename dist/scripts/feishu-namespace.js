#!/usr/bin/env node
import { teamNamespaceForChat } from '../src/feishu-session.js';
const chatId = process.argv[2];
if (!chatId) {
    console.error('Usage: node dist/scripts/feishu-namespace.js <feishuChatId>');
    process.exitCode = 1;
}
else {
    console.log(teamNamespaceForChat(chatId));
}
//# sourceMappingURL=feishu-namespace.js.map