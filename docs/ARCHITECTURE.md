# Architecture

## Scope

The DSH bridge resolves a Feishu / Lark group to one project and rejects unbound requests. Group resolution alone cannot authorize a person to approve a change or accept a task.

```text
Feishu group message
  → dsh-im intake (im_messages, per-chat seq)
  → dispatcher session  im:dispatcher:im-connector:<bot>
  → ctx.im.sessions.trigger(sessionId)  →  trigger.chat.key / ref.id / ref.type
  → sha256(chat_id)[:16]                →  t4-feishugroup-<hash>
  → feishu-memorax-bindings.json        →  projectId + credentialRef
  → DSH credential store                →  project-scoped API key
  → POST /v1/memories/search | /v1/memories/add (+ add/status polling)
```

## Why not reuse the QQ bridge's session lookup

[`dsh-qqbot`](https://github.com/tencent-connect/dsh-qqbot) creates one DSH session per QQ group and persists
`qqbot:<appId>:group:<openid> → sessionId` in
`~/.dsh-qqbot/model-prefs.json`. The T4 QQ bridge reads that file.

The DSH IM connector does not work that way: one bot has a single dispatcher
session shared by the chats it admitted, and the chat travels on each admission
as an `<im-chat key="…" source="…" type="…" />` header. So the Feishu bridge
resolves the group from `ctx.im.sessions.trigger(sessionId).chat` instead of
reading any external session map.

## Module boundaries

| Module | Responsibility | Does not do |
| --- | --- | --- |
| `src/index.ts` | Registers the three `memorax_feishu_*` tools; validates arguments; renders compact results | Keep state, store secrets, read Feishu messages directly |
| `src/feishu-session.ts` | Derives the opaque namespace from a chat id; recognises Feishu / Lark group and topic chats | Decide who may use a bot |
| `src/binding-registry.ts` | Reads the user registry; resolves the triggering (or explicitly named) IM chat to `projectId`/`projectName`/`credentialRef`; rejects unbound or non-Feishu chats | Decide which project an API key belongs to |
| `src/memorax-client.ts` | Calls the official REST API; validates response shapes; polls async Add status | Mint keys or manage projects |
| `src/config.ts` | Defaults, `~` expansion, URL normalisation, timeouts | Contain deployment-specific ids |
| `src/connection-service.ts` | Host-facing connection port: project-scoped search/add, status, binding, chat discovery and receipt reaction. Callers supply an opaque project id and bot predicate | Know roles, private notes, memory graphs, or any caller's UI/workflow |

The package has no build step and only uses Node built-ins.

## Host-facing connection service

The three MCP-style tools remain the Feishu team-memory interface for ordinary
direct use. Other DSH plugins should not copy their HTTP, token, registry or
credential code. They can call `createConnectionService(ctx, options)` from
`src/connection-service.ts` and receive only connection operations:

- `status`, `bind`, `forProject` / `readLocalBindings`;
- `searchMemories`, `addMemory`;
- `acknowledgeReceipt` for delivery feedback reactions.

The caller owns its own domain model and UI. It passes an opaque `projectId`,
a managed-bot predicate and its credential-reference prefix as configuration;
the bridge persists the mapping and never reads domain data. This keeps one
Feishu/MemoraX transport implementation while allowing the memory network to
evolve independently.

## Resolution order

1. `sessionId` is the Agent's DSH session id (`exec.agent.id`).
2. `ctx.im.sessions.of(sessionId)` tells whether it is an IM-hosted session and
   gives its record (nearest hosted ancestor for a subagent).
3. If IM-hosted:
   - Use the optional `chat` argument (full IM chat key or bare chat id), which
     must be one of the record's bindings; otherwise use the `chat` of
     `ctx.im.sessions.trigger(...)` for the current turn.
   - `ctx.im.chat(chatKey)` (or the trigger's chat) must be a Feishu / Lark
     `group` or `topic` chat (`chat.bot` starts with `lark:`). Direct chats and
     other platforms are rejected.
   - `namespace = prefix + sha256(chat.ref.id).slice(0, 16)`.
4. If not IM-hosted: use the registry's explicit `defaultNamespace` if present
   (local inspection from Web UI), otherwise reject.
5. Look up `registry.bindings[namespace]`; it must carry `projectId`,
   `projectName` and `credentialRef`. Missing binding → reject before HTTP.
6. `ctx.credentials.resolve(credentialRef)`; missing secret → reject before HTTP.
7. Use that API key for both Add and Search. The key selects the project;
   `user_id = namespace` selects the memory subject inside it.

The registry and credentials are read per call.

## Read and write path

- Search: `POST /v1/memories/search` with
  `{ user_id: namespace, query, mode: "fast", output_mode: "summary", top_k }`.
- Remember: `POST /v1/memories/add` with `async_mode: true`, `content_type: "work"`,
  `mode: "default"`, a self-contained user message, and
  `metadata.source = "dsh-feishu-team-memory"` / `metadata.kind`. Then poll
  `GET /v1/memories/add/status/{task_id}` until `success` / `failed`.
- Status: returns namespace / projectId / projectName; no HTTP call.

## Isolation and failure rules

- Two Feishu groups hash to different namespaces; a namespace without a binding
  fails closed rather than falling back to another project.
- Only credential references live in the registry; keys stay in the DSH
  credential store.
- Direct chats and QQ groups cannot use these tools.
- If a dispatcher turn carries messages from several chats, the caller can pass
  `chat` explicitly; otherwise the turn's trigger chat is used.

## Known limits

- Inherits `dsh-im`'s single dispatcher session per bot (conversation context is
  shared across the bot's chats by the IM host, even though memory namespaces
  are per group).
- Does not create MemoraX projects or API keys; the operator does that in Console.
- Does not automatically write every message; the Agent decides when to call the
  remember tools.
- The triggering chat is per turn. For a turn steered by messages from multiple
  chats, passing `chat` is the reliable way to select the intended group.
