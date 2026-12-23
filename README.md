# imap-mcp-claude-desktop

A Claude Desktop extension that lets Claude read, search, sort and trash the emails of an IMAP mailbox. It installs with a double-click, no terminal needed. The default settings target OVHcloud Zimbra (Europe).

**[Download the latest version](https://github.com/MateoGreil/imap-mcp-claude-desktop/releases/latest/download/zimbra-mail.mcpb)** · [Installation guide](INSTALLATION.md)

Personal project, provided without warranty, not affiliated with Anthropic, Zimbra, Synacor or OVHcloud.

## What Claude can do

| By default | Opt-in, in the settings | Not supported |
|---|---|---|
| Search and read, without marking as read | Send emails | Server-side filters |
| Mark as read, unread, flagged | Delete permanently, from the trash only | Calendar and contacts |
| Move, trash | | Attachment contents |
| Create and rename folders | | |
| Prepare drafts | | |

## Compatibility

- macOS with Claude Desktop.
- An IMAP server with TLS on port 993 and password login. Microsoft 365 requires OAuth and does not work.
- Moving needs the `MOVE` or `UIDPLUS` IMAP extension, permanent deletion needs `UIDPLUS`. Without them, the action is refused rather than risking other messages.
- Automatically tested against Dovecot 2.3. Reports from real Zimbra mailboxes are welcome.

## Security and privacy

- The password is declared as sensitive, so Claude Desktop stores it securely. It is only sent to the configured mail servers.
- The server runs on your Mac and collects nothing. The emails Claude reads are sent to Anthropic with the conversation.
- An email can contain text meant to manipulate Claude. Content is flagged as untrusted, but this protection is not absolute: review each action before allowing it.

## Development

Requires Node.js 22 or later and Docker.

```bash
npm ci
npm run pack   # builds zimbra-mail.mcpb
npm test       # builds, then tests the .mcpb against disposable mail servers
```

The server is a regular stdio MCP server (`bundle/server/index.cjs`), usable from other clients with the variables read in [`src/config.js`](src/config.js).

The main repository lives on [git.greil.fr](https://git.greil.fr/mat/imap-mcp-claude-desktop) and is mirrored to GitHub. Versions are published with the [`/release`](.agents/skills/release/SKILL.md) skill.

## License

[MIT](LICENSE). Dependency licenses are included in the `.mcpb`.
