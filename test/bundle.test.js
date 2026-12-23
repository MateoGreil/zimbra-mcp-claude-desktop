import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ImapFlow } from 'imapflow'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { startDavProxy } from './dav-proxy.js'

const cert = join(import.meta.dirname, 'tls/cert.pem')
const dir = mkdtempSync(join(tmpdir(), 'mcpb-'))
execFileSync('unzip', ['-q', join(import.meta.dirname, '../zimbra-mail.mcpb'), '-d', dir])

const user = 'test@example.test'
const password = 'test-secret'
const clients = []
let dav

async function start(env = {}) {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [join(dir, 'server/index.cjs')],
    env: { NODE_EXTRA_CA_CERTS: cert, TZ: 'Europe/Paris', DAV_HOST: dav.host, MAIL_EMAIL: user, MAIL_PASSWORD: password, IMAP_HOST: 'localhost', IMAP_PORT: '10993', SMTP_HOST: '127.0.0.1', SMTP_PORT: '13465', ALLOW_SEND: 'false', ALLOW_INVITATIONS: 'false', ALLOW_PERMANENT_DELETE: 'false', ...env },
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
  const imap = new ImapFlow({ host: 'localhost', port, secure: true, auth: { user, pass: password }, logger: false, tls: { rejectUnauthorized: false } })
  await imap.connect()
  try { return await task(imap) } finally { await imap.logout() }
}
function davRequest(method, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(`https://${dav.host}${dav.home}/${path}`, { method, headers: { authorization: dav.authorization, ...headers }, ca: readFileSync(cert) }, async (response) => {
      let text = ''
      for await (const chunk of response) text += chunk
      resolve({ status: response.statusCode, text })
    })
    request.on('error', reject)
    request.end(body)
  })
}
const putEvent = (uid, lines, folder = 'Calendar') => davRequest('PUT', `${folder}/${uid}.ics`, ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:test', ...lines, 'END:VCALENDAR', ''].join('\r\n'), { 'content-type': 'text/calendar' })
async function seedDav() {
  const calendar = (component) => `<c:mkcalendar xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><set><prop><c:supported-calendar-component-set><c:comp name="${component}"/></c:supported-calendar-component-set></prop></set></c:mkcalendar>`
  assert.equal((await davRequest('MKCALENDAR', 'Calendar/', calendar('VEVENT'))).status, 201)
  assert.equal((await davRequest('MKCALENDAR', 'Tasks/', calendar('VTODO'))).status, 201)
  assert.equal((await davRequest('MKCOL', 'Contacts/', '<mkcol xmlns="DAV:" xmlns:a="urn:ietf:params:xml:ns:carddav"><set><prop><resourcetype><collection/><a:addressbook/></resourcetype></prop></set></mkcol>')).status, 201)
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

before(async () => {
  dav = await startDavProxy({ user, password, tls: join(import.meta.dirname, 'tls') })
  await Promise.all([seed(10993), seed(11993), seedDav()])
})
after(async () => {
  await Promise.all(clients.map((client) => client.close()))
  dav.close()
})

test('reports the packaged version', async () => {
  const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json')))
  assert.equal((await start()).getServerVersion().version, version)
  assert.equal(JSON.parse(readFileSync(join(dir, 'manifest.json'))).version, version)
})

test('dangerous tools are absent by default', async () => {
  const tools = (await (await start()).listTools()).tools.map((tool) => tool.name)
  assert.equal(tools.length, 24)
  assert.ok(!tools.includes('send_email') && !tools.includes('delete_permanently'))
})

test('unfilled optional settings stay disabled', async () => {
  const client = await start({ ALLOW_SEND: '${user_config.allow_send}', ALLOW_INVITATIONS: '${user_config.allow_invitations}', ALLOW_PERMANENT_DELETE: '' })
  assert.equal((await client.listTools()).tools.length, 24)
})

test('reads without marking as read', async () => {
  const client = await start()
  assert.equal((await call(client, 'check_connection')).emails.can_delete_permanently, true)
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
  const check = async (env) => call(await start(env), 'check_connection')
  const bad = await check({ MAIL_PASSWORD: 'wrong-password' })
  for (const part of ['emails', 'calendars_and_tasks', 'contacts', 'notes']) assert.match(bad[part].error, /rejected the credentials/)
  assert.ok(!JSON.stringify(bad).includes('wrong-password'))
  const offline = await check({ IMAP_PORT: '1', DAV_HOST: 'localhost:1' })
  assert.match(offline.emails.error, /unreachable/)
  assert.match(offline.contacts.error, /unreachable/)
  const untrusted = await check({ NODE_EXTRA_CA_CERTS: '' })
  assert.match(untrusted.emails.error, /certificate/)
  assert.match(untrusted.contacts.error, /unreachable/)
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

test('creates, changes and trashes events', async () => {
  const client = await start()
  assert.deepEqual((await call(client, 'list_calendars')).map(({ id, holds }) => [id, holds]).sort(), [['Calendar', ['events']], ['Tasks', ['tasks']]])
  const { id } = await call(client, 'create_event', { title: 'Dentist, café', start: '2027-07-06T14:30', location: 'Paris', reminder_minutes: 30 })
  const listed = async (from, to = from, extra = {}) => (await call(client, 'list_events', { from, to, ...extra })).events
  const [created] = await listed('2027-07-06')
  assert.deepEqual([created.id, created.title, created.start, created.end, created.location], [id, 'Dentist, café', '2027-07-06T14:30+02:00', '2027-07-06T15:30+02:00', 'Paris'])
  await call(client, 'update_event', { id, start: '2027-12-07T09:00', location: '' })
  const [moved] = await listed('2027-12-07')
  assert.deepEqual([moved.start, moved.end, moved.location, moved.title], ['2027-12-07T09:00+01:00', '2027-12-07T10:00+01:00', undefined, 'Dentist, café'])
  assert.match(dav.writes.at(-1).body, /BEGIN:VALARM/)
  assert.ok(dav.writes.at(-1).ifMatch)
  await call(client, 'update_event', { id, start: '2027-12-08' })
  const [wholeDay] = await listed('2027-12-08')
  assert.deepEqual([wholeDay.all_day, wholeDay.start, wholeDay.end], [true, '2027-12-08', '2027-12-08'])
  assert.equal((await listed('2027-12-07')).length, 0)
  assert.equal((await listed('2027-12-09')).length, 0)
  assert.equal((await call(client, 'trash_item', { id })).title, 'Dentist, café')
  assert.equal((await listed('2027-12-08')).length, 0)
  assert.match((await call(client, 'update_event', { id, title: 'x' })).error, /no longer exists/)
  assert.match((await call(client, 'create_event', { title: 'x', start: '2027-02-30' })).error, /not a valid date/)
  assert.match((await call(client, 'create_event', { title: 'x', start: '2027-02-03T10:00', end: '2027-02-03T09:00' })).error, /before the start/)
})

test('keeps multi-day events inclusive', async () => {
  const client = await start()
  const { id } = await call(client, 'create_event', { title: 'Holiday', start: '2027-08-02', end: '2027-08-06' })
  const [event] = (await call(client, 'list_events', { from: '2027-08-06', to: '2027-08-06' })).events
  assert.deepEqual([event.start, event.end], ['2027-08-02', '2027-08-06'])
  await call(client, 'update_event', { id, start: '2027-08-09' })
  const [moved] = (await call(client, 'list_events', { from: '2027-08-13', to: '2027-08-13' })).events
  assert.deepEqual([moved.start, moved.end], ['2027-08-09', '2027-08-13'])
})

test('expands repeating events across daylight saving, moved and cancelled occurrences', async () => {
  const client = await start()
  const { id } = await call(client, 'create_event', { title: 'Weekly', start: '2027-03-15T09:00', repeat: 'weekly', repeat_until: '2027-04-05' })
  const starts = async (title, from, to) => (await call(client, 'list_events', { from, to, text: title })).events.map((event) => event.start)
  assert.deepEqual(await starts('weekly', '2027-03-01', '2027-04-30'), ['2027-03-15T09:00+01:00', '2027-03-22T09:00+01:00', '2027-03-29T09:00+02:00', '2027-04-05T09:00+02:00'])
  await putEvent('series', [
    'BEGIN:VEVENT', 'UID:series', 'DTSTAMP:20270101T000000Z', 'DTSTART:20270503T080000Z', 'DTEND:20270503T090000Z', 'RRULE:FREQ=DAILY;COUNT=5', 'EXDATE:20270504T080000Z', 'SUMMARY:Series', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:series', 'DTSTAMP:20270101T000000Z', 'RECURRENCE-ID:20270505T080000Z', 'DTSTART:20270510T120000Z', 'DTEND:20270510T130000Z', 'SUMMARY:Series moved', 'END:VEVENT',
  ])
  assert.deepEqual(await starts('series', '2027-05-01', '2027-05-31'), ['2027-05-03T10:00+02:00', '2027-05-06T10:00+02:00', '2027-05-07T10:00+02:00', '2027-05-10T14:00+02:00'])
  assert.deepEqual(await starts('series', '2027-05-10', '2027-05-10'), ['2027-05-10T14:00+02:00'])
  assert.match((await call(client, 'update_event', { id, start: '2027-03-16T09:00' })).error, /repeating event is not supported/)
  assert.equal((await call(client, 'update_event', { id, title: 'Renamed' })).whole_series, true)
  assert.match((await call(client, 'trash_item', { id })).error, /every occurrence/)
  assert.equal((await call(client, 'trash_item', { id, whole_series: true })).title, 'Renamed')
})

test('never triggers emails to attendees unless invitations are allowed', async () => {
  const meeting = (uid, organizer) => putEvent(uid, ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20270101T000000Z', 'DTSTART:20270601T080000Z', 'DTEND:20270601T090000Z', `ORGANIZER:mailto:${organizer}`, `ATTENDEE:mailto:${user}`, 'ATTENDEE;PARTSTAT=ACCEPTED:mailto:bob@example.test', `SUMMARY:${uid}`, 'END:VEVENT'])
  await meeting('mine', user)
  await meeting('theirs', 'bob@example.test')
  const quiet = await start()
  const before = dav.writes.length
  assert.match((await call(quiet, 'update_event', { id: 'Calendar/mine.ics', title: 'x' })).error, /would email them/)
  assert.match((await call(quiet, 'trash_item', { id: 'Calendar/mine.ics' })).error, /would email them/)
  assert.match((await call(quiet, 'update_event', { id: 'Calendar/theirs.ics', title: 'x' })).error, /organized by someone else/)
  assert.equal(dav.writes.length, before)
  await call(quiet, 'create_event', { title: 'Ignored guests', start: '2027-06-02', attendees: ['bob@example.test'] })
  assert.ok(!dav.writes.at(-1).body.includes('bob@'))
  const allowed = await start({ ALLOW_INVITATIONS: 'true' })
  await call(allowed, 'create_event', { title: 'Invite', start: '2027-06-03T10:00', attendees: ['bob@example.test'] })
  assert.match(dav.writes.at(-1).body, /ORGANIZER:mailto:test@example\.test/)
  assert.match(dav.writes.at(-1).body.replace(/\r\n /g, ''), /ATTENDEE;.*mailto:bob@example\.test/)
  assert.equal((await call(allowed, 'update_event', { id: 'Calendar/mine.ics', title: 'Changed' })).title, 'Changed')
})

test('invites and uninvites people on existing events', async () => {
  const client = await start({ ALLOW_INVITATIONS: 'true' })
  const guests = (body) => [...body.replace(/\r\n /g, '').matchAll(/^ATTENDEE.*mailto:(.*)$/gm)].map((match) => match[1].trim())
  const { id } = await call(client, 'create_event', { title: 'Lunch', start: '2027-06-10T12:30', reminder_minutes: 10 })
  assert.ok(!dav.writes.at(-1).body.includes('ORGANIZER'))
  const added = await call(client, 'update_event', { id, add_attendees: ['Bob@example.test', 'zoe@example.test', user] })
  assert.deepEqual([added.invited, added.uninvited], [['bob@example.test', 'zoe@example.test'], []])
  assert.match(dav.writes.at(-1).body, /ORGANIZER:mailto:test@example\.test/)
  assert.deepEqual(guests(dav.writes.at(-1).body), ['bob@example.test', 'zoe@example.test'])
  assert.deepEqual((await call(client, 'update_event', { id, add_attendees: ['bob@example.test'] })).invited, [])
  assert.deepEqual((await call(client, 'update_event', { id, remove_attendees: ['BOB@example.test'] })).uninvited, ['bob@example.test'])
  const [event] = (await call(client, 'list_events', { from: '2027-06-10', to: '2027-06-10' })).events
  assert.deepEqual(event.attendees, [{ email: 'zoe@example.test', answer: 'needs-action' }])
  const before = dav.writes.length
  assert.match((await call(client, 'update_event', { id, remove_attendees: ['nobody@example.test'] })).error, /Not invited/)
  assert.match((await call(client, 'update_event', { id: 'Calendar/theirs.ics', add_attendees: ['zoe@example.test'] })).error, /organized by someone else/)
  assert.equal(dav.writes.length, before)
  await call(client, 'update_event', { id: 'Calendar/series.ics', add_attendees: ['bob@example.test'] })
  assert.deepEqual(guests(dav.writes.at(-1).body), ['bob@example.test', 'bob@example.test'])
  assert.equal(dav.writes.at(-1).body.match(/^SEQUENCE:1/gm).length, 2)
  const quiet = await start()
  await call(quiet, 'update_event', { id: 'Calendar/ignored.ics', add_attendees: ['bob@example.test'] })
  assert.equal(dav.writes.at(-1).url.includes('ignored'), false)
  const tools = (await quiet.listTools()).tools
  assert.ok(!JSON.stringify(tools.filter(({ name }) => name.endsWith('_event')).map(({ inputSchema }) => inputSchema)).includes('attendees'))
})

test('keeps the invitation and email settings independent', async () => {
  const inspect = async (env) => {
    const { tools } = await (await start(env)).listTools()
    return [tools.some(({ name }) => name === 'send_email'), 'attendees' in tools.find(({ name }) => name === 'create_event').inputSchema.properties]
  }
  assert.deepEqual(await inspect({ ALLOW_INVITATIONS: 'true' }), [false, true])
  assert.deepEqual(await inspect({ ALLOW_SEND: 'true' }), [true, false])
  const mailOnly = await start({ ALLOW_SEND: 'true' })
  assert.match((await call(mailOnly, 'trash_item', { id: 'Calendar/mine.ics' })).error, /Allow calendar invitations/)
  const { env } = JSON.parse(readFileSync(join(dir, 'manifest.json'))).server.mcp_config
  assert.deepEqual([env.ALLOW_INVITATIONS, env.ALLOW_SEND], ['${user_config.allow_invitations}', '${user_config.allow_send}'])
})

test('manages tasks', async () => {
  const client = await start()
  const { id } = await call(client, 'create_task', { title: 'Call the bank', due: '2027-01-15', priority: 'high' })
  await call(client, 'create_task', { title: 'Someday' })
  const list = async (args) => (await call(client, 'list_tasks', args)).tasks
  assert.deepEqual((await list()).map(({ title, due, priority }) => [title, due, priority]), [['Call the bank', '2027-01-15', 'high'], ['Someday', null, null]])
  assert.equal((await call(client, 'update_task', { id, completed: true, due: '' })).completed, true)
  assert.deepEqual((await list()).map(({ title }) => title), ['Someday'])
  assert.equal((await list({ include_completed: true })).length, 2)
  assert.equal((await call(client, 'update_task', { id, completed: false })).completed, false)
  assert.match((await call(client, 'update_event', { id, title: 'x' })).error, /not an event/)
  await call(client, 'trash_item', { id })
  assert.equal((await list({ include_completed: true })).length, 1)
})

test('manages contacts and keeps the fields it does not know', async () => {
  const client = await start()
  await davRequest('PUT', 'Contacts/jo.vcf', ['BEGIN:VCARD', 'VERSION:3.0', 'UID:jo', 'N:Doe;Jo;;;', 'FN:Jo Doe', 'ORG:Acme;Sales', 'EMAIL;TYPE=INTERNET:jo@example.test', 'TEL;TYPE=CELL:+33 6', 'ADR;TYPE=WORK:;;1 rue\\, x;Paris;;75001;FR', 'BDAY:1980-01-02', 'END:VCARD', ''].join('\r\n'), { 'content-type': 'text/vcard' })
  const { id } = await call(client, 'create_contact', { first_name: 'Zoé', last_name: 'Martin', emails: ['zoe@example.test'], phones: [{ type: 'work', number: '+33 1 23' }] })
  const search = async (query) => (await call(client, 'search_contacts', { query })).contacts
  assert.deepEqual((await search()).map(({ name }) => name), ['Jo Doe', 'Zoé Martin'])
  assert.equal((await search('martin zoé'))[0].id, id)
  assert.equal((await search('acme'))[0].phones[0].number, '+33 6')
  const updated = await call(client, 'update_contact', { id: 'Contacts/jo.vcf', company: 'Globex', first_name: 'Joe' })
  assert.deepEqual([updated.name, updated.company, updated.emails], ['Joe Doe', 'Globex', ['jo@example.test']])
  for (const kept of ['ORG:Globex;Sales', 'ADR;TYPE=WORK:;;1 rue\\, x;Paris;;75001;FR', 'BDAY']) assert.ok(dav.writes.at(-1).body.includes(kept), kept)
  assert.equal((await call(client, 'trash_item', { id })).title, 'Zoé Martin')
  assert.equal((await search()).length, 1)
})

test('stores notes and never overwrites one silently', async () => {
  const client = await start()
  assert.deepEqual(await call(client, 'list_notes'), [])
  const { id } = await call(client, 'save_note', { title: 'Réunion & idées', content: 'première' })
  assert.match((await call(client, 'save_note', { title: 'réunion & idées', content: 'x' })).error, /already exists/)
  assert.equal((await call(client, 'read_note', { id })).content, 'première')
  assert.equal((await call(client, 'save_note', { title: 'Réunion & idées', content: 'deuxième', replace: true })).replaced, true)
  assert.equal((await call(client, 'read_note', { id })).content, 'deuxième')
  assert.deepEqual((await call(client, 'list_notes')).map(({ title }) => title), ['Réunion & idées'])
  await call(client, 'trash_item', { id })
  assert.deepEqual(await call(client, 'list_notes'), [])
})

test('refuses ids that point outside of single items', async () => {
  const client = await start()
  const before = dav.writes.length
  for (const id of ['Calendar', 'Calendar/', 'Briefcase', 'Briefcase/Notes', '../other/Calendar/a.ics', 'Calendar/%2e%2e/a.ics', 'Briefcase/Notes/..%2f..%2fx.txt', 'https://evil.test/a.ics']) {
    assert.ok((await call(client, 'trash_item', { id })).error, id)
  }
  assert.equal(dav.writes.length, before)
})
