# 飞书 Memorax 桥（MGMN 连接服务）

本包是 MGMN 使用的飞书 Memorax 连接服务。渠道收发由 [`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im) `5.14.1` 负责；MGMN 与本包读取它的公开 `dshIm` Host 服务（`listBots`、`listTargets`、`describeConversation`）。旧的 `ctx.im` / `ctx.imConnector` 接口和独立的 `memorax_feishu_*` 工具已删除。

## 职责

- 把一个飞书群（MGMN 项目）绑定到一个 Memorax 项目；namespace 由群 ID 哈希得到，不向 Memorax 发送原始群 ID。
- 只通过 DSH Credentials 保存 Memorax API Key，不返回明文，也不写入项目文件。
- 检索并生成带内容版本与证据的引用；写入前核对原文版本。
- 通过共享的写入契约提交已确认记忆，并报告 `processing`、`saved`、`failed` 或 `unknown`。

渠道选择、群目标、回复和平台权限属于 `dsh-im`。本包在 MGMN 绑定群时只通过 `dshIm.listBots()` 校验 Bot 属于飞书渠道。后续 QQ/微信的 Memorax 桥实现同一连接服务边界即可，不需要把平台判断写进 MGMN。

## 入口

- `@memorax-hackathon/dsh-memorax-feishu-bridge/connection-service`：供 MGMN 调用的 `createConnectionService(ctx, options)`。
- DSH profile 的插件入口为空操作，不再注册旧的会话工具或监听器。

## 要求

- DSH Desktop/Web `0.3.0-rc.4`
- 已配置飞书渠道的 `@xmanrui/dsh-im` `5.14.1`
- 一个 Memorax 项目及该项目的访问密钥

修改后在本目录运行 `npm run typecheck` 和 `npm run build`。
