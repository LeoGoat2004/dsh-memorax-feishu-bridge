# Security

## Sensitive data

Never open a public issue with:

- MemoraX API keys or DSH credential files;
- real Feishu group chat ids, user open ids, or message ids;
- your `~/.dsh/feishu-memorax-bindings.json` file;
- raw group conversations or memory contents you consider private.

The plugin stores only a credential **reference** in its binding registry. API
key values belong in the DSH credential store and are resolved on demand. Do
not put an API key in `cordis.patch.yml`, this repository, or a ticket.

## Reporting a vulnerability

Report a vulnerability through the repository where this plugin is published.
Include the affected version and a minimal reproduction with secrets, personal
data, and real group ids removed.

## Scope

This bridge is an integration layer. It does not replace the access controls
of `@deepseek-ai/dsh-im-bundle` (the connector's per-bot access rules), the DSH
permission model, or the permissions of the MemoraX API key. Review those
controls before using team memory in a real group.
