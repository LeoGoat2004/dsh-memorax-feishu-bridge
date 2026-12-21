# MemoraX Feishu Group Bridge

English | [简体中文](README.zh.md)

This DSH bridge binds each Feishu / Lark group served by [`@deepseek-ai/dsh-im-bundle`](https://www.npmjs.com/package/@deepseek-ai/dsh-im-bundle) to one [MemoraX](https://platform.memoraxai.com/) project with its own credentials. Unbound groups are denied. Role authorization and agent scheduling are outside its scope.

## Features

- `memorax_feishu_search` — search the group's bound MemoraX project. Optional one-shot views: `summary` (default), `facts`, `prefer_raw`, `raw`; results report `projection`, `rawMissing`, and truncation. Raw-missing results fall back to summary; unknown projections are never mislabeled as raw. Optional `workRef` is rejected unless a trusted submission-session mapping exists.
- `memorax_feishu_remember` — save decisions, todos, pitfalls, or team facts. Managed MGMN protocol-v2 groups refuse bot auto-write before any Add and direct the owner to explicit confirmation in the MGMN console; an extra `confirmed` field cannot bypass this.
- `memorax_feishu_project_status` — show which project the current group uses.
- Resolves the current Feishu group from the IM turn's trigger message
  (`ctx.im.sessions.trigger`); the namespace is an opaque SHA-256 prefix of the
  chat id (the raw chat id is not sent to MemoraX).
- Calls the official MemoraX API directly. No MemoraX Code dependency.
- Only Feishu / Lark **group** chats (including topic groups) are accepted;
  direct chats and QQ groups are rejected.
- `connection-service` reports `protocolVersion: 2`; same-process bridge instances may share in-memory verified search evidence by opaque namespace (never persisted).

> Version `0.4.0` migrates the source to TypeScript and emits ESM JavaScript to `dist/`; the public connection/binding interfaces from `0.3.0` are unchanged. Real DSH/Feishu/Memorax verification still needs to be completed in the target environment.

## Requirements

- DSH with the IM host (tested with Desktop `0.3.0-rc.4` and
  `@deepseek-ai/dsh-im-bundle` `0.3.0-rc.4`).
- A Feishu / Lark bot created on the **Bots** page and invited to the target group.
- A MemoraX project and a read/write API key scoped to that project.
- Node.js 20.3+ for the namespace helper script.

## Install

Run `npm install && npm run build` in this directory, then install it via **Plugins
→ Add plugin** in DSH Desktop, or with the CLI:

```bash
npx @deepseek-ai/dsh plugin --profile <profile> add /absolute/path/to/dsh-memorax-feishu-bridge
```

## Bind a Feishu group

1. Get the group's chat id (`oc_...`): send the bot a message in the group and
   take the part after `|` in the `<im-chat key="lark:cli_xxx|oc_xxx" … />` header,
   or list the bot's chats through the Feishu API.
2. Compute the namespace:

   ```bash
   node dist/scripts/feishu-namespace.js oc_xxxxxxxx
   # t4-feishugroup-<first 16 hex chars of the SHA-256>
   ```

3. Create a **read + write** API key for the MemoraX project and add it under `refs`
   in the DSH credential file (`~/.dsh/.credentials.yaml`):

   ```yaml
   refs:
     MEMORAX_TEAM_FEISHU_<HASH>: "<your read/write API key>"
   ```

4. Copy [`bindings.example.json`](bindings.example.json) to
   `~/.dsh/feishu-memorax-bindings.json` and fill in the namespace, project id,
   project name, and credential reference:

   ```json
   {
     "version": 1,
     "bindings": {
       "t4-feishugroup-<hash>": {
         "projectId": "<MemoraX project id>",
         "projectName": "<MemoraX project name>",
         "credentialRef": "MEMORAX_TEAM_FEISHU_<HASH>"
       }
     }
   }
   ```

   The optional `defaultNamespace` only lets non-IM DSH sessions (for example the
   Web chat) inspect the same project locally, matching the QQ bridge convention.

5. Mention the bot in the group: **“Which MemoraX project is this group bound to?”**

## Resolution and limits

- On each tool call the plugin checks that the DSH session is IM-hosted
  (`ctx.im.sessions.of`), reads the current turn's trigger message chat
  (`ctx.im.sessions.trigger`), verifies it is a Feishu / Lark group, derives
  `sha256(chat_id)[:16]` as the namespace, and looks it up in the binding registry.
  Missing bindings fail closed.
- `chat` is an optional tool argument. When a turn mixes messages from several
  groups, pass the matching `<im-chat key="…">` key (or chat id) explicitly. When
  omitted, the chat of the message that triggered the turn is used.
- Non-IM DSH sessions can only use these tools when the registry defines
  `defaultNamespace`.
- Memory namespaces are isolated per group, but the DSH IM dispatcher session
  itself is shared across chats by design (see `dsh-im`); this plugin does not
  change that.
- **Managed domains (MGMN protocol v2)** require `managed: {owner:"mgmn", protocolVersion:2, namespacePrefix, projectId}` in the binding. They only operate from the current Feishu group trigger, verify session bindings, stable project ID, prefix, and protocol; an explicit `chat` must match the current trigger and may not fall back to `defaultNamespace`. Missing or mismatched metadata stops the domain.
- Binding updates are serialized and local files are written atomically. A partial failure returns “binding incomplete” with pending review state instead of success. An old MGMN-shaped binding migrates only through one controlled `bind` when registry, local stable project, group, and namespace uniquely match; conflicts are never overwritten.

### Source modules

- `src/connection-service.ts` orchestrates host connection use cases and keeps the stable `createConnectionService` interface.
- `src/binding-registry.ts` / `src/binding-state.ts` own binding decisions and binding-file persistence.
- `src/memorax-client.ts` is the stable re-export facade; HTTP transport, Search projection and Add state machine live in `memorax-transport.ts`, `search-contract.ts` and `write-contract.ts`. `evidence-store.ts` is the process-local short-lived evidence ledger (`evidenceRef`, scope, content version, expiry, truncation/raw checks).
- `src/feishu-client.ts` owns outbound Feishu OpenAPI calls and reactions; `src/index.ts` owns DSH tool schemas, validation, rendering and assembly.

### Search evidence and work targeting

- Search emits short-lived opaque `evidenceRef` values bound to project, namespace, calling-session scope, query, projection, content version, read time and a 10-minute expiry. Entries live only in same-process memory with a per-project capacity limit; a hit is only a lead.
- `verifySearchEvidence` never prefers a local cached value: it re-reads in the same bound domain (mock-network tested), requiring untruncated `raw` content with no missing raw text. Summary/fact hits, truncation, missing raw text, post-expiry content changes, other sessions and unknown sources are not verified. Older bridge releases lack this protocol, so MGMN closes adoption on those installations.
- Without a trusted write-session mapping the standalone search tool does not expose a `workRef` parameter; manually passing it still fails explicitly rather than silently degrading to an ordinary search. Ordinary search never adds a work filter by default.

## Related

- [MemoraX QQ Project Bridge](https://github.com/LeoGoat2004/dsh-memorax-qq-bridge) — the QQ edition built on `@tencent-connect/dsh-qqbot`.

## Contributing

Issues and pull requests are welcome. Run `npm test` (which compiles TypeScript first) before sending a change, and
never include real API keys, chat ids, or group content in an issue.

See [ARCHITECTURE.md](docs/ARCHITECTURE.md), [SECURITY.md](SECURITY.md), and
[LICENSE](LICENSE).
