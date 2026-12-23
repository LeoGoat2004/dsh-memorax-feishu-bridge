# 飞书 Memorax 桥

一个可独立使用的 DSH 插件，以及可嵌入其他宿主的连接模块：把一个飞书群连接到一个 Memorax namespace。渠道收发和飞书身份属于 [`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im) `5.14.1`；本包只读取它的公开 `dshIm` Host 服务（`listBots`、`describeConversation`）。

本桥与宿主中立：不包含 MGMN 项目模型、工作回执、私有记忆，也没有受管绑定协议。它唯一的业务对象是通用 **binding**：`bindingId`、飞书群、Memorax namespace、凭据引用和可选显示名称。

## 独立使用

1. 在 dsh-im 中配置飞书 Bot。
2. 在 DSH Credentials 中以一个引用名保存目标 Memorax 项目的 API Key（按你平时使用 DSH 凭据的方式）。API Key 不经过模型工具参数。
3. 启用本插件。它的 DSH 入口现在会注册自己的工具，不再是空操作。
4. 在飞书群中调用 `memorax_feishu_bind({ credentialRef, label? })`，把当前群绑定到对应 Memorax namespace。namespace 根据群 ID 推导，绑定由桥自己保存。
5. 在同一群使用 `memorax_feishu_search`、`memorax_feishu_remember`、`memorax_feishu_task_status`、`memorax_feishu_status` 和 `memorax_feishu_unbind`。

独立桥默认把绑定存在 `~/.dsh/memorax-feishu-bridge/bindings.json`（可通过插件配置的 `registryPath` 覆盖）。它不会保存 API Key 明文、`.credentials.yaml` 或聊天正文。旧共享文件 `~/.dsh/feishu-memorax-bindings.json` 和 `mgmn/integrations.json` **不由本插件读取**；MGMN 会通过自己的一次性迁移把旧绑定写到它私有的桥存储里。

插件还会提供 Host 服务 `memoraxFeishuBridge` 供程序化调用方使用。

## 嵌入接口

`connection-service` 入口导出：

```ts
createConnectionService(ctx, {
  config?: { baseUrl?, namespacePrefix?, registryPath?, topK?, pollTimeoutMs?, pollIntervalMs?, requestTimeoutMs? },
  registryPath?: string,
  credentialPrefix?: string, // 默认 MEMORAX_BRIDGE_
})
```

返回模块只暴露通用操作；调用方自己选择不透明的 `bindingId` 并映射到自己的业务对象：

- `bind({ bindingId?, chatId, chatName?, label?, apiKey? | credentialRef?, botIds?, replaceExisting? })`
- `unbind(bindingId)`、`listBindings()`、`getBinding(bindingId)`、`bindingForChat(chatId)`
- `searchMemories(bindingId, query, topK?, { view?, scopeKey?, filter? })`
- `verifySearchEvidence(bindingId, evidenceRefs?, { scopeKey? })`
- `startMemory(bindingId, content, expectedNamespace)`、`memoryStatus(bindingId, taskId, expectedNamespace)`、`addMemory(bindingId, { content, kind? })`
- `status()`

`apiKey`/`credentialRef` 通过 DSH Credentials 解析，不会返回明文密钥。`filter` 是通用的 `{ sessionId, createdAtGte? }` 检索过滤条件，由调用方从自己的领域状态构造。宿主传入的 `credentialRef` 在解绑时不会删除；由桥用配置前缀生成的凭据在不再被引用时会清理。

## 边界

- 一个飞书群对应一个 Memorax namespace；namespace 为 `namespacePrefix + sha256(chatId).slice(0,16)`，原始群 ID 不会发给 Memorax。
- 一个 binding 只对应一个飞书群；群已被其他 binding 占用时，必须由调用方显式传 `replaceExisting: true`。
- 绑定与待核对阶段采用原子写入；失败的绑定不会报告成功。`bind` 本身不向 Memorax 发起写入请求。
- 写入是异步的；只有状态接口确认成功后才报告 saved。未知结果不会自动重发。
- 搜索命中带作用域证据；只有未截断的原文回读才能作为已验证正文。
- MGMN 项目身份、权限、工作引用过滤和界面逻辑留在 MGMN 的适配层，不在这里。

## 要求

- DSH Desktop/Web `0.3.0-rc.4`
- 已配置飞书渠道的 `@xmanrui/dsh-im` `5.14.1`
- 一个 Memorax 项目，以及通过 DSH Credentials 保存的 API Key

开发：`npm run typecheck`、`npm test`。中立绑定示例见 [`bindings.example.json`](bindings.example.json)。
