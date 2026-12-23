# MemoraX Feishu Bridge

A standalone DSH plugin and embeddable connection module for connecting **one Feishu group to one Memorax namespace**. Channel transport and Feishu identity belong to [`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im) `5.14.1`; this package reads only its public `dshIm` Host service (`listBots`, `describeConversation`).

The bridge is host-neutral. It has no MGMN project model, no work receipts, no private memory and no managed-binding protocol. Its only vocabulary is a generic **binding**: `bindingId`, Feishu chat, Memorax namespace, credential reference and optional label.

## Standalone plugin

1. Configure a Feishu Bot in dsh-im.
2. Store the target Memorax project API key in DSH Credentials with a reference name (for example via your normal DSH credential setup). The API key is never passed through a model tool.
3. Enable this plugin. Its DSH entry registers the following tools; it no longer has an empty entry point.
4. In the Feishu group, bind the current group with `memorax_feishu_bind({ credentialRef, label? })`. The bridge derives the namespace from the group id and records the binding itself.
5. Use `memorax_feishu_search`, `memorax_feishu_remember`, `memorax_feishu_task_status`, `memorax_feishu_status` and `memorax_feishu_unbind` in the same group.

The default standalone store is `~/.dsh/memorax-feishu-bridge/bindings.json` (override with `registryPath` in plugin config). No `.credentials.yaml`, API key or chat text is copied into it. The old shared `~/.dsh/feishu-memorax-bindings.json` and `mgmn/integrations.json` are **not read by this plugin**; MGMN performs its own one-time migration into its private bridge store.

The plugin also provides the Host service `memoraxFeishuBridge` for programmatic consumers.

## Embedding interface

`@memorax-hackathon/dsh-memorax-feishu-bridge/connection-service` exports:

```ts
createConnectionService(ctx, {
  config?: { baseUrl?, namespacePrefix?, registryPath?, topK?, pollTimeoutMs?, pollIntervalMs?, requestTimeoutMs? },
  registryPath?: string,
  credentialPrefix?: string, // default: MEMORAX_BRIDGE_
})
```

The returned module exposes generic operations; callers choose an opaque `bindingId` and map it to their own domain:

- `bind({ bindingId?, chatId, chatName?, label?, apiKey? | credentialRef?, botIds?, replaceExisting? })`
- `unbind(bindingId)`, `listBindings()`, `getBinding(bindingId)`, `bindingForChat(chatId)`
- `searchMemories(bindingId, query, topK?, { view?, scopeKey?, filter? })`
- `verifySearchEvidence(bindingId, evidenceRefs?, { scopeKey? })`
- `startMemory(bindingId, content, expectedNamespace)`, `memoryStatus(bindingId, taskId, expectedNamespace)`, `addMemory(bindingId, { content, kind? })`
- `status()`

`apiKey`/`credentialRef` resolution uses DSH Credentials and is never returned as a plaintext key. `filter` is a generic `{ sessionId, createdAtGte? }` search filter; callers create it from their own domain state. A `credentialRef` supplied by the host is not deleted on unbind; generated credentials with the configured prefix are cleaned up when no longer referenced.

## Boundaries

- One Feishu group maps to one Memorax namespace. The namespace is `namespacePrefix + sha256(chatId).slice(0,16)`; raw group ids are not sent to Memorax.
- One binding has one Feishu group; a host must resolve conflicts explicitly with `replaceExisting: true`.
- Bindings and pending bind steps are written atomically; partial failed binds never report success. Nothing is sent to Memorax during `bind`.
- Writes are asynchronous; `remember` only reports saved after the status endpoint confirms it. Unknown outcomes are never blindly resent.
- Search hits carry scope evidence; only an untruncated raw re-read can be treated as verified content.
- MGMN-specific project identity, permission checks, work-reference filters and UI stay in MGMN's adapter, not here.

## Requirements

- DSH Desktop/Web `0.3.0-rc.4`
- `@xmanrui/dsh-im` `5.14.1` with a Feishu channel
- A Memorax project and API key stored through DSH Credentials

Development: `npm run typecheck`, `npm test`. The neutral binding example is in [`bindings.example.json`](bindings.example.json).
