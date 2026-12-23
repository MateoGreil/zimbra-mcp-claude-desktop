# Install "Zimbra Mail" in Claude

You need the Claude app installed on your Mac, open and signed in.

1. Download [`zimbra-mail.mcpb`](https://github.com/MateoGreil/imap-mcp-claude-desktop/releases/latest/download/zimbra-mail.mcpb).
2. Double-click it. Claude opens and shows the extension.
   If nothing happens, open **Settings → Extensions** in Claude (or **Settings → Desktop app → Extensions → Manage**) and drag the file there.
3. Click **Install**, then confirm. Claude may warn that the extension does not come from its directory. Continue only if you downloaded the file from the link above.
4. Fill in two fields:
   - **Email address**: the full address;
   - **Mailbox password**: the one you use for the webmail. Never type it in a conversation.

   Leave the rest unchanged for an OVHcloud Zimbra mailbox in Europe. Otherwise, enter the IMAP server given by your provider.
5. Check that the extension is enabled, open a new conversation and write: **"Test the connection to my mailbox"**.

## Examples

- "Show me this week's unread emails"
- "Create an Invoices folder and suggest which emails belong there"
- "Move newsletters older than a month to the trash, but show me the list first"
- "Prepare a reply to this email": it lands in your drafts, and you send it from your mail app.

## Good to know

- To stay in control, choose **Allow once** rather than "Always allow" when Claude asks to move or trash emails.
- A trashed email can be recovered until the trash is emptied.
- Changes show up in your mail app at its next sync.
- The emails Claude reads are sent to Anthropic, like the rest of the conversation.
- The extension does not handle calendars, contacts or automatic filters.
- To update, download the new file and install it the same way. There are no automatic updates.
- To remove it, uninstall it from **Settings → Extensions**.
