# Install "Zimbra" in Claude

You need the Claude app installed on your Mac, open and signed in.

1. Download [`zimbra-mail.mcpb`](https://github.com/MateoGreil/zimbra-mcp-claude-desktop/releases/latest/download/zimbra-mail.mcpb).
2. Double-click it. Claude opens and shows the extension.
   If nothing happens, open **Settings → Extensions** in Claude (or **Settings → Desktop app → Extensions → Manage**) and drag the file there.
3. Click **Install**, then confirm. Claude may warn that the extension does not come from its directory. Continue only if you downloaded the file from the link above.
4. Fill in two fields:
   - **Email address**: the full address;
   - **Mailbox password**: the one you use for the webmail. Never type it in a conversation.

   Leave the rest unchanged for an OVHcloud Zimbra account in Europe. Otherwise, enter the servers given by your provider.
5. Check that the extension is enabled, open a new conversation and write: **"Test the connection to my Zimbra account"**. Claude reports on emails, calendars, contacts and notes separately.

## Update

Download the new file and install it the same way. There are no automatic updates. Keep your password at hand in case Claude asks for it again. If two Zimbra extensions show up in the list, remove the older one.

## Examples

- "Show me this week's unread emails"
- "What do I have on Thursday?"
- "Add lunch with Paul on Friday at 12:30, with a reminder 30 minutes before"
- "Invite Marie Martin to Thursday's meeting" (once invitations are allowed, see below)
- "Add a task to call the accountant before the 15th"
- "What is Marie Martin's phone number?"
- "Save this summary in my notes"
- "Prepare a reply to this email": it lands in your drafts, and you send it from your mail app.

## Good to know

- To stay in control, choose **Allow once** rather than "Always allow" when Claude asks to change, move or trash something.
- Deleted items go to the Zimbra trash and can be recovered from the webmail until it is emptied.
- By default, Claude cannot invite people or change a meeting that has other attendees, because Zimbra would email them. To let it, turn on **Allow calendar invitations** in **Settings → Extensions → Zimbra**, then open a new conversation. Check the addresses before allowing each action.
- Sending emails is a separate setting, **Allow sending emails**. Without it, Claude only prepares drafts.
- Notes are stored in your Zimbra Briefcase, in the **Notes** folder. Apple Notes, Outlook notes and OneNote are not reachable.
- Changes show up in your other apps at their next sync.
- What Claude reads is sent to Anthropic, like the rest of the conversation.
- To remove the extension, uninstall it from **Settings → Extensions**.
