# MemoraX Feishu Bridge for MGMN

This package is the Feishu/Memorax connection-service used by MGMN. Channel transport is owned by [`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im) `5.14.1`; MGMN and this bridge use its public `dshIm` Host service (`listBots`, `listTargets`, `describeConversation`). The old `ctx.im` / `ctx.imConnector` integration and the standalone `memorax_feishu_*` tools have been removed.

## Responsibilities

- Bind one Feishu group (MGMN project) to one Memorax project using an opaque namespace derived from the chat id.
- Store only the Memorax API key through DSH Credentials; never return it or store it in project files.
- Search with scoped image/version evidence; verify evidence before a write is submitted.
- Submit approved memories through the shared write contract and report `processing`, `saved`, `failed`, or `unknown`.

Channel selection, group targets, message replies and platform permissions belong to `dsh-im`. This package only validates the Feishu bot through `dshIm.listBots()` when MGMN binds a group. QQ/WeChat memory bridges should implement the same connection-service boundary rather than adding platform checks to MGMN.

## Entrypoints

- `@memorax-hackathon/dsh-memorax-feishu-bridge/connection-service` — typed `createConnectionService(ctx, options)` used by MGMN.
- The DSH profile plugin entry is a no-op; no legacy session-bound tools or listeners are registered.

## Requirements

- DSH Desktop/Web `0.3.0-rc.4`
- `@xmanrui/dsh-im` `5.14.1` with the Feishu channel configured
- A Memorax project and scoped API key

Run `npm run typecheck` and `npm run build` in this package after changes.
