# Security

## Sensitive data

Never open a public issue with:

- MemoraX API keys or DSH credential files;
- real Feishu group chat ids, user open ids, or message ids;
- your bridge binding file (`~/.dsh/memorax-feishu-bridge/bindings.json` by default);
- raw group conversations or memory contents you consider private.

Store only a credential reference in the binding registry. Resolve API keys through the DSH credential store. Keep keys out of `cordis.patch.yml`, source control, logs, and tickets.

## Reporting a vulnerability

Report a vulnerability through the repository where this plugin is published.
Include the affected version and a minimal reproduction with secrets, personal
data, and real group ids removed.

## Scope

This bridge is an integration layer. It does not replace the access controls
of `@xmanrui/dsh-im` (the connector's per-bot access rules), the DSH
permission model, or the permissions of the MemoraX API key. Review those
controls before using team memory in a real group.
