# 飞书 Memorax 桥（MGMN 连接服务）

本包是 MGMN 使用的飞书 Memorax 连接服务。渠道收发由 [`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im) `5.14.1` 负责；MGMN 与本包读取它的公开 `dshIm` Host 服务（`listBots`、`listTargets`、`describeConversation`）。旧的 `ctx.im` / `ctx.imConnector` 接口和独立的 `memorax_feishu_*` 工具已删除。

## 当前集成状态与已知耦合

**本版本还不能作为独立 DSH 插件使用。** DSH profile 的插件入口目前是空操作，本包实际暴露的是供 MGMN 调用的库模块；尚未提供属于本包自己的独立工具入口和配置流程。

connection-service 里也仍保留 **MGMN 专属的受管绑定层**：`managed.owner = 'mgmn'`、`MEMORAX_MGMN_` 凭据前缀、协议版本校验以及旧 MGMN 绑定迁移分支。这层并不是通用 Memorax 连接核心的必需部分（`managed` 默认 false，`credentialPrefix` 默认 `MEMORAX_BRIDGE_`），但不应该留在可复用桥里。后续第一开发任务是把这些策略移回 MGMN，恢复独立桥入口，让本包只保留中立的群↔Memorax 绑定、凭据、证据与写入契约。

## 职责

- 把一个飞书群（MGMN 项目）绑定到一个 Memorax 项目；namespace 由群 ID 哈希得到，不向 Memorax 发送原始群 ID。
- 只通过 DSH Credentials 保存 Memorax API Key，不返回明文，也不写入项目文件。
- 检索并生成带内容版本与证据的引用；写入前核对原文版本。
- 通过共享的写入契约提交已确认记忆，并报告 `processing`、`saved`、`failed` 或 `unknown`。

渠道选择、群目标、回复和平台权限属于 `dsh-im`。本包在 MGMN 绑定群时只通过 `dshIm.listBots()` 校验 Bot 属于飞书渠道。后续 QQ/微信的 Memorax 桥实现同一连接服务边界即可，不需要把平台判断写进 MGMN。

## 入口

- `@memorax-hackathon/dsh-memorax-feishu-bridge/connection-service`：供 MGMN 调用的 `createConnectionService(ctx, options)`。
- DSH profile 的插件入口目前为空操作，尚未注册独立工具或监听器。

## 要求

- DSH Desktop/Web `0.3.0-rc.4`
- 已配置飞书渠道的 `@xmanrui/dsh-im` `5.14.1`
- 一个 Memorax 项目及该项目的访问密钥

修改后在本目录运行 `npm run typecheck` 和 `npm run build`。
