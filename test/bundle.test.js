import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ImapFlow } from 'imapflow'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const cert = join(import.meta.dirname, 'tls/cert.pem')
const dir = mkdtempSync(join(tmpdir(), 'mcpb-'))
execFileSync('unzip', ['-q', join(import.meta.dirname, '../zimbra-mail.mcpb'), '-d', dir])

const user = `test${process.pid}@example.test`
const clients = []

async function start(env = {}) {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [join(dir, 'server/index.cjs')],
    env: { NODE_EXTRA_CA_CERTS: cert, MAIL_EMAIL: user, MAIL_PASSWORD: 'test-secret', IMAP_HOST: 'localhost', IMAP_PORT: '10993', SMTP_HOST: '127.0.0.1', SMTP_PORT: '13465', ALLOW_SEND: 'false', ALLOW_PERMANENT_DELETE: 'false', ...env },
  }))
  clients.push(client)
  return client
}
async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args })
  const { text } = result.content[0]
  return result.isError ? { error: text } : JSON.parse(text.slice(text.indexOf('\n', text.indexOf('<<<')) + 1, text.lastIndexOf('\n')))
}
async function direct(port, task) {
  const imap = new ImapFlow({ host: 'localhost', port, secure: true, auth: { user, pass: 'test-secret' }, logger: false, tls: { rejectUnauthorized: false } })
  await imap.connect()
  try { return await task(imap) } finally { await imap.logout() }
}
const mail = (subject, extra = 'Content-Type: text/plain; charset=utf-8', body = 'Hello') =>
  `From: Alice <alice@example.test>\r\nTo: ${user}\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@example.test>\r\nMIME-Version: 1.0\r\n${extra}\r\n\r\n${body}\r\n`
const seed = (port) => direct(port, async (imap) => {
  for (const subject of ['one', 'two', 'three', 'four']) await imap.append('INBOX', mail(subject))
  await imap.append('INBOX', mail('html', 'Content-Type: text/html; charset=iso-8859-1', '<style>x{}</style><p>Invoice for caf=E9</p><script>evil()</script>'.replace('=E9', '&eacute;')))
  await imap.append('INBOX', mail('attachment', 'Content-Type: multipart/mixed; boundary=b', '--b\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nAttached caf=C3=A9\r\n--b\r\nContent-Type: application/pdf; name=a.pdf\r\nContent-Disposition: attachment; filename=a.pdf\r\n\r\nxx\r\n--b--'))
})
const subjects = (port, folder) => direct(port, async (imap) => {
  await imap.mailboxOpen(folder)
  return imap.mailbox.exists ? (await imap.fetchAll('1:*', { envelope: true, flags: true })).map((m) => ({ subject: m.envelope.subject, flags: [...m.flags], message: m.envelope })) : []
})
const names = async (port, folder) => (await subjects(port, folder)).map((m) => m.subject)
const flagDeleted = (port, folder, subject) => direct(port, async (imap) => {
  await imap.mailboxOpen(folder)
  await imap.messageFlagsAdd({ subject }, ['\\Deleted'])
})
const idOf = async (client, folder, subject) => (await call(client, 'search_emails', { folder, subject })).messages[0].id

before(async () => { await seed(10993); await seed(11993) })
after(() => Promise.all(clients.map((client) => client.close())))

test('reports the packaged version', async () => {
  const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json')))
  assert.equal((await start()).getServerVersion().version, version)
  assert.equal(JSON.parse(readFileSync(join(dir, 'manifest.json'))).version, version)
})

test('dangerous tools are absent by default', async () => {
  const tools = (await (await start()).listTools()).tools.map((tool) => tool.name)
  assert.equal(tools.length, 10)
  assert.ok(!tools.includes('send_email') && !tools.includes('delete_permanently'))
})

test('unfilled optional settings stay disabled', async () => {
  const client = await start({ ALLOW_SEND: '${user_config.allow_send}', ALLOW_PERMANENT_DELETE: '' })
  assert.equal((await client.listTools()).tools.length, 10)
})

test('reads without marking as read', async () => {
  const client = await start()
  assert.equal((await call(client, 'check_connection')).can_delete_permanently, true)
  assert.equal((await call(client, 'search_emails')).total, 6)
  assert.equal((await call(client, 'read_email', { folder: 'INBOX', id: await idOf(client, 'INBOX', 'html') })).body, 'Invoice for café')
  const withFile = await call(client, 'read_email', { folder: 'INBOX', id: await idOf(client, 'INBOX', 'attachment') })
  assert.equal(withFile.body, 'Attached café')
  assert.equal(withFile.attachments[0].name, 'a.pdf')
  assert.ok((await subjects(10993, 'INBOX')).every((m) => !m.flags.includes('\\Seen')))
})

test('filters by date and ignores empty criteria', async () => {
  const client = await start()
  const total = async (args) => (await call(client, 'search_emails', args)).total
  const today = new Date().toISOString().slice(0, 10)
  assert.equal(await total({ since: today }), 6)
  assert.equal(await total({ before: '2020-01-01' }), 0)
  assert.equal(await total({ text: 'café' }), 1)
  assert.equal(await total({ from: '', subject: '', text: '' }), 6)
  assert.equal(await total({ folder: 'inbox' }), 6)
  assert.equal((await call(client, 'search_emails', { offset: 6 })).messages.length, 0)
})

test('sorts, trashes and restores while sparing messages deleted elsewhere', async () => {
  const client = await start({ ALLOW_PERMANENT_DELETE: 'true' })
  await flagDeleted(10993, 'INBOX', 'four')
  assert.equal((await call(client, 'create_folder', { name: 'Clients café' })).created, true)
  assert.equal((await call(client, 'create_folder', { name: 'Sub', parent: 'Clients café' })).path, 'Clients café/Sub')
  assert.equal((await call(client, 'rename_folder', { folder: 'Clients café/Sub', new_name: 'Invoices' })).to, 'Clients café/Invoices')
  assert.ok((await call(client, 'rename_folder', { folder: 'Trash', new_name: 'x' })).error)
  const one = await idOf(client, 'INBOX', 'one')
  assert.equal((await call(client, 'mark_emails', { folder: 'INBOX', ids: [one], action: 'flag' })).count, 1)
  assert.equal((await call(client, 'move_emails', { folder: 'INBOX', ids: [one], destination: 'Clients café/Invoices' })).count, 1)
  assert.deepEqual(await names(10993, 'Clients café/Invoices'), ['one'])
  assert.match((await call(client, 'move_emails', { folder: 'INBOX', ids: [one], destination: 'Trash' })).error, /no longer exist/)
  assert.match((await call(client, 'move_emails', { folder: 'INBOX', ids: [await idOf(client, 'INBOX', 'two')], destination: 'Absent' })).error, /does not exist/)
  await call(client, 'trash_emails', { folder: 'INBOX', ids: [await idOf(client, 'INBOX', 'two'), await idOf(client, 'INBOX', 'three')] })
  assert.deepEqual((await names(10993, 'Trash')).sort(), ['three', 'two'])
  assert.ok((await names(10993, 'INBOX')).includes('four'))
  await flagDeleted(10993, 'Trash', 'three')
  assert.equal((await call(client, 'delete_permanently', { ids: [await idOf(client, 'Trash', 'two')] })).count, 1)
  assert.deepEqual(await names(10993, 'Trash'), ['three'])
})

test('refuses ids from another folder', async () => {
  const client = await start({ ALLOW_PERMANENT_DELETE: 'true' })
  assert.ok((await call(client, 'delete_permanently', { ids: [await idOf(client, 'INBOX', 'html')] })).error)
})

test('changes nothing on a server without safe move', async () => {
  const client = await start({ IMAP_PORT: '11993', ALLOW_PERMANENT_DELETE: 'true' })
  const id = await idOf(client, 'INBOX', 'one')
  assert.match((await call(client, 'trash_emails', { folder: 'INBOX', ids: [id] })).error, /Nothing was changed/)
  assert.match((await call(client, 'delete_permanently', { ids: [id] })).error, /Nothing was deleted/)
  assert.equal((await names(11993, 'INBOX')).length, 6)
})

test('drafts a threaded reply and sends only when enabled', async () => {
  const client = await start({ ALLOW_SEND: 'true' })
  const draft = await call(client, 'create_draft', { body: 'Thanks café', reply_to_id: await idOf(client, 'INBOX', 'html') })
  assert.deepEqual([draft.to, draft.subject], [['alice@example.test'], 'Re: html'])
  const [saved] = await subjects(10993, 'Drafts')
  assert.ok(saved.flags.includes('\\Draft'))
  assert.equal(saved.message.inReplyTo, '<html@example.test>')
  const sent = await call(client, 'send_email', { to: ['bob@example.test'], bcc: ['hidden@example.test'], subject: 'Sending', body: 'Text' })
  assert.deepEqual(sent.sent_to, ['bob@example.test', 'hidden@example.test'])
  assert.equal(sent.copy_in_sent, true)
})

test('explains bad credentials and unreachable servers without leaking the password', async () => {
  const bad = (await call(await start({ MAIL_PASSWORD: 'wrong-password' }), 'check_connection')).error
  assert.match(bad, /rejected the credentials/)
  assert.ok(!bad.includes('wrong-password'))
  assert.match((await call(await start({ IMAP_PORT: '1' }), 'check_connection')).error, /unreachable/)
  assert.match((await call(await start({ NODE_EXTRA_CA_CERTS: '' }), 'check_connection')).error, /certificate/)
})

test('leaves out hidden text, keeps forwarded emails apart and reports cut bodies', async () => {
  const client = await start()
  const read = async (subject, headers, body) => {
    await direct(10993, (imap) => imap.append('INBOX', mail(subject, headers, body)))
    return call(client, 'read_email', { folder: 'INBOX', id: await idOf(client, 'INBOX', subject) })
  }
  const hidden = await read('hidden', 'Content-Type: text/html', '<div style="display:none"><b>secret</b> order<br></div><p hidden>also</p><p>visible</p>')
  assert.equal(hidden.body, 'visible')
  const forwarded = await read('forwarded', 'Content-Type: multipart/mixed; boundary=b', '--b\r\nContent-Type: text/plain\r\n\r\nouter\r\n--b\r\nContent-Type: message/rfc822\r\n\r\nSubject: inner\r\nContent-Type: text/plain\r\n\r\ninner\r\n--b--')
  assert.equal(forwarded.body, 'outer')
  assert.equal(forwarded.attachments[0].type, 'message/rfc822')
  const long = await read('long', 'Content-Type: text/plain', `${'x'.repeat(70)}\r\n`.repeat(1000))
  assert.deepEqual([long.truncated, long.body.length], [true, 40000])
})
