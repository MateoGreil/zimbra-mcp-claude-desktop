# zimbra-mcp-claude-desktop

A Claude Desktop extension that gives Claude access to a Zimbra account: emails, calendars, tasks, contacts and notes. It installs with a double-click, no terminal needed. The default settings target OVHcloud Zimbra (Europe).

**[Download the latest version](https://github.com/MateoGreil/zimbra-mcp-claude-desktop/releases/latest/download/zimbra-mail.mcpb)** · [Installation guide](INSTALLATION.md)

Personal project, provided without warranty, not affiliated with Anthropic, Zimbra, Synacor or OVHcloud.

## What Claude can do

| | By default | Not supported |
|---|---|---|
| **Emails** | Search, read, mark, move, trash, create folders, prepare drafts | Attachment contents, server-side filters |
| **Calendars** | List, create, change and trash events, including repeating ones. Invite and uninvite people, once allowed | Changing the time of a repeating event, or a single occurrence |
| **Tasks** | List, create, change, complete, trash | |
| **Contacts** | Search, create, change, trash | |
| **Notes** | List, read, save, trash text notes | Apple Notes, Outlook notes, OneNote |

Three independent settings are off by default:

- **calendar invitations.** Zimbra emails attendees by itself when a meeting is created, changed or deleted, so without this setting Claude cannot invite anyone or touch a meeting that has other attendees;
- **sending emails.** Without it, Claude prepares drafts;
- **permanently deleting emails**, from the trash only.

Zimbra has no notes feature of its own. Notes are text files in the `Notes` folder of the Briefcase, visible in the webmail.

## Compatibility

- macOS with Claude Desktop, and password login. Accounts that require two-factor codes or single sign-on for apps are not supported.
- Emails use IMAP on port 993. Moving needs the `MOVE` or `UIDPLUS` extension, permanent deletion needs `UIDPLUS`. Without them, the action is refused rather than risking other messages.
- Calendars and tasks use CalDAV, contacts CardDAV and notes WebDAV, at `https://<server>/dav/<email>/`. The Briefcase may depend on your Zimbra plan: OVHcloud documents it for Zimbra Pro.
- Automatically tested against Dovecot, Radicale and rclone, with rules taken from the Zimbra source code. Reports from real Zimbra accounts are welcome.

## Security and privacy

- The password is declared as sensitive, so Claude Desktop stores it securely. It is only sent to the configured servers, always over TLS.
- The server runs on your Mac and collects nothing. What Claude reads is sent to Anthropic with the conversation.
- An email or an invitation can contain text meant to manipulate Claude. Content is flagged as untrusted, but this protection is not absolute: review each action before allowing it.

## Development

Requires Node.js 22 or later and Docker.

```bash
npm ci
npm run pack   # builds zimbra-mail.mcpb
npm test       # builds, then tests the .mcpb against disposable servers
```

The server is a regular stdio MCP server (`bundle/server/index.cjs`), usable from other clients with the variables read in [`src/config.js`](src/config.js).

The main repository lives on [git.greil.fr](https://git.greil.fr/mat/zimbra-mcp-claude-desktop) and is mirrored to GitHub. Versions are published with the [`/release`](.agents/skills/release/SKILL.md) skill.

## License

[MIT](LICENSE). Dependency licenses are included in the `.mcpb`.
