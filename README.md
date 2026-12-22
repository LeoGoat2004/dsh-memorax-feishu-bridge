# MemoraX Feishu Bridge for MGMN

This package is the Feishu/Memorax connection-service used by MGMN. Channel transport is owned by [`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im) `5.14.1`; MGMN and this bridge use its public `dshIm` Host service (`listBots`, `listTargets`, `describeConversation`). The old `ctx.im` / `ctx.imConnector` integration and the standalone `memorax_feishu_*` tools have been removed.

## Current integration status and known coupling

**Standalone DSH plugin use is not available in this release.** The DSH profile entry is a no-op; the package currently exposes a library module consumed by MGMN. An independent Feishu↔Memorax plugin entry (its own tools/configuration) has not yet been built.

The connection-service also retains an **MGMN-specific managed-binding layer**: `managed.owner = 'mgmn'`, `MEMORAX_MGMN_` credential prefix, protocol-version checks and legacy MGMN-binding migration branches. This layer is optional for the generic Memorax connection core (`managed` defaults to false and `credentialPrefix` defaults to `MEMORAX_BRIDGE_`), but it should not live in a reusable bridge. The follow-up first task is to move this policy to MGMN, restore a standalone bridge entry, and keep only neutral group↔Memorax binding, credentials, evidence and writes in this package.

## Responsibilities

- Bind one Feishu group (MGMN project) to one Memorax project using an opaque namespace derived from the chat id.
- Store only the Memorax API key through DSH Credentials; never return it or store it in project files.
- Search with scoped image/version evidence; verify evidence before a write is submitted.
- Submit approved memories through the shared write contract and report `processing`, `saved`, `failed`, or `unknown`.

Channel selection, group targets, message replies and platform permissions belong to `dsh-im`. This package only validates the Feishu bot through `dshIm.listBots()` when MGMN binds a group. QQ/WeChat memory bridges should implement the same connection-service boundary rather than adding platform checks to MGMN.

## Entrypoints

- `@memorax-hackathon/dsh-memorax-feishu-bridge/connection-service` — typed `createConnectionService(ctx, options)` used by MGMN.
- The DSH profile plugin entry is currently a no-op; no standalone tools or listeners are registered yet.

## Requirements

- DSH Desktop/Web `0.3.0-rc.4`
- `@xmanrui/dsh-im` `5.14.1` with the Feishu channel configured
- A Memorax project and scoped API key

Run `npm run typecheck` and `npm run build` in this package after changes.
