import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer'
import { htmlToText } from './html.js'

export class UserError extends Error {}

const IDLE_CLOSE_MS = 60_000
const MAX_PART_BYTES = 2_000_000
const MAX_BODY_CHARS = 40_000

const formatAddress = ({ name, address }) => (name ? `${name} <${address}>` : address ?? '')
const formatAddresses = (list) => (list ?? []).map(formatAddress)

function walkParts(node, visit) {
  if (!node) return
  if (node.childNodes?.length && node.type !== 'message/rfc822') node.childNodes.forEach((child) => walkParts(child, visit))
  else visit(node)
}

function describeStructure(structure) {
  const found = { plain: null, html: null, attachments: [] }
  walkParts(structure, (node) => {
    const filename = node.dispositionParameters?.filename ?? node.parameters?.name
    const attached = node.disposition === 'attachment' || Boolean(filename) || node.type === 'message/rfc822'
    const text = { part: node.part ?? '1', size: node.size ?? 0 }
    if (!attached && node.type === 'text/plain') found.plain ??= text
    else if (!attached && node.type === 'text/html') found.html ??= text
    else if (attached) found.attachments.push({ name: filename ?? 'unnamed', type: node.type, bytes: node.size })
  })
  return found
}

async function readStream(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

function explainConnectionError(error, host) {
  if (error.authenticationFailed) {
    return new UserError('The server rejected the credentials. Check the full email address and the password in the extension settings.')
  }
  if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'EHOSTUNREACH', 'CONNECT_TIMEOUT'].includes(error.code)) {
    return new UserError(`Server ${host} is unreachable (${error.code}). Check the internet connection and the server name.`)
  }
  return new UserError(`Could not connect to ${host}: ${error.message}`)
}

export class Mailbox {
  #config
  #client = null
  #idleTimer = null
  #queue = Promise.resolve()

  constructor(config) {
    this.#config = config
  }

  #run(task) {
    const result = this.#queue.then(async () => {
      clearTimeout(this.#idleTimer)
      try {
        return await task(await this.#connect())
      } finally {
        this.#idleTimer = setTimeout(() => this.close(), IDLE_CLOSE_MS)
        this.#idleTimer.unref()
      }
    })
    this.#queue = result.catch(() => {})
    return result
  }

  async #connect() {
    if (this.#client?.usable) return this.#client
    const { email, password, imapHost, imapPort } = this.#config
    if (!email || !password) throw new UserError('The email address or password is missing from the extension settings.')
    const client = new ImapFlow({
      host: imapHost,
      port: imapPort,
      secure: true,
      auth: { user: email, pass: password },
      logger: false,
      connectionTimeout: 20_000,
      disableAutoIdle: true,
    })
    client.on('error', () => {})
    try {
      await client.connect()
    } catch (error) {
      client.close()
      throw explainConnectionError(error, imapHost)
    }
    this.#client = client
    return client
  }

  async close() {
    const client = this.#client
    this.#client = null
    if (client?.usable) await client.logout().catch(() => client.close())
  }

  async #inFolder(client, folder, task, { readOnly = false } = {}) {
    const { path } = await this.#requireFolder(client, folder)
    const lock = await client.getMailboxLock(path, { readOnly })
    try {
      await client.noop()
      return await task(String(client.mailbox.uidValidity))
    } finally {
      lock.release()
    }
  }

  async #requireFolder(client, path) {
    const folders = await client.list()
    const folder = folders.find((item) => item.path === path || (path.toUpperCase() === 'INBOX' && item.path === 'INBOX'))
    if (!folder) throw new UserError(`Folder "${path}" does not exist. Available folders: ${folders.map((item) => item.path).join(', ')}`)
    return folder
  }

  async #special(client, use, label) {
    const folder = (await client.list()).find((item) => item.specialUse === use)
    if (!folder) throw new UserError(`No ${label} folder found on the server.`)
    return folder.path
  }

  #uids(ids, uidValidity) {
    return ids.map((id) => {
      const [validity, uid] = id.split('-')
      if (validity !== uidValidity) throw new UserError(`Id ${id} does not belong to this folder or is no longer valid. Search again in the right folder.`)
      return Number(uid)
    })
  }

  async #select(client, ids, uidValidity) {
    const uids = this.#uids(ids, uidValidity)
    const range = uids.join(',')
    const found = await client.fetchAll(range, { uid: true, envelope: true }, { uid: true })
    if (found.length !== new Set(uids).size) throw new UserError('Some messages no longer exist in this folder. Nothing was changed; search again.')
    const messages = found.map(({ envelope }) => ({ subject: envelope.subject ?? '(no subject)', from: formatAddresses(envelope.from).join(', ') }))
    return { range, messages }
  }

  checkConnection() {
    return this.#run(async (client) => {
      const folders = await client.list()
      const special = (use) => folders.find((item) => item.specialUse === use)?.path ?? null
      return {
        account: this.#config.email,
        server: this.#config.imapHost,
        can_move: client.capabilities.has('MOVE') || client.capabilities.has('UIDPLUS'),
        can_delete_permanently: client.capabilities.has('UIDPLUS'),
        permanent_delete_enabled: this.#config.allowPermanentDelete,
        send_enabled: this.#config.allowSend,
        special_folders: { trash: special('\\Trash'), drafts: special('\\Drafts'), sent: special('\\Sent'), archive: special('\\Archive'), junk: special('\\Junk') },
      }
    })
  }

  listFolders() {
    return this.#run(async (client) => {
      const folders = await client.list({ statusQuery: { messages: true, unseen: true } })
      return folders.map((item) => ({ path: item.path, role: item.specialUse ?? null, messages: item.status?.messages ?? null, unread: item.status?.unseen ?? null }))
    })
  }

  search({ folder, from, to, subject, text, since, before, unread, flagged, limit, offset }) {
    return this.#run((client) => this.#inFolder(client, folder, async (uidValidity) => {
      const query = { from, to, subject, text, since, before, flagged, seen: unread === undefined ? undefined : !unread }
      const criteria = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined && value !== ''))
      const uids = await client.search(Object.keys(criteria).length ? criteria : { all: true }, { uid: true })
      if (!uids) throw new UserError('The server rejected this search.')
      const page = uids.sort((a, b) => b - a).slice(offset, offset + limit)
      const messages = page.length ? await client.fetchAll(page.join(','), { uid: true, envelope: true, flags: true, size: true }, { uid: true }) : []
      return {
        folder,
        total: uids.length,
        offset,
        messages: messages.sort((a, b) => b.uid - a.uid).map(({ uid, envelope, flags, size }) => ({
          id: `${uidValidity}-${uid}`,
          date: envelope.date?.toISOString?.() ?? null,
          from: formatAddresses(envelope.from).join(', '),
          to: formatAddresses(envelope.to).join(', '),
          subject: envelope.subject ?? '(no subject)',
          unread: !flags.has('\\Seen'),
          flagged: flags.has('\\Flagged'),
          bytes: size,
        })),
      }
    }, { readOnly: true }))
  }

  read({ folder, id }) {
    return this.#run((client) => this.#inFolder(client, folder, async (uidValidity) => {
      const [uid] = this.#uids([id], uidValidity)
      const message = await client.fetchOne(String(uid), { envelope: true, bodyStructure: true, flags: true }, { uid: true })
      if (!message) throw new UserError('This message no longer exists in this folder.')
      const parts = describeStructure(message.bodyStructure)
      const load = async ({ part }) => readStream((await client.download(String(uid), part, { uid: true, maxBytes: MAX_PART_BYTES })).content)
      let body = parts.plain ? (await load(parts.plain)).trim() : ''
      let source = parts.plain
      if (!body && parts.html) {
        source = parts.html
        body = htmlToText(await load(source))
      }
      const { envelope } = message
      return {
        id,
        folder,
        date: envelope.date?.toISOString?.() ?? null,
        from: formatAddresses(envelope.from),
        to: formatAddresses(envelope.to),
        cc: formatAddresses(envelope.cc),
        subject: envelope.subject ?? '(no subject)',
        unread: !message.flags.has('\\Seen'),
        attachments: parts.attachments,
        truncated: body.length > MAX_BODY_CHARS || (source?.size ?? 0) > MAX_PART_BYTES,
        body: body.slice(0, MAX_BODY_CHARS),
      }
    }, { readOnly: true }))
  }

  mark({ folder, ids, action }) {
    const [method, flag] = {
      read: ['messageFlagsAdd', '\\Seen'],
      unread: ['messageFlagsRemove', '\\Seen'],
      flag: ['messageFlagsAdd', '\\Flagged'],
      unflag: ['messageFlagsRemove', '\\Flagged'],
    }[action]
    return this.#run((client) => this.#inFolder(client, folder, async (uidValidity) => {
      const { range, messages } = await this.#select(client, ids, uidValidity)
      if (!(await client[method](range, [flag], { uid: true }))) throw new UserError('The server rejected the change.')
      return { action, folder, count: messages.length, messages }
    }))
  }

  async #moveMessages(client, folder, ids, destination) {
    if (!client.capabilities.has('MOVE') && !client.capabilities.has('UIDPLUS')) {
      throw new UserError('This server cannot move messages without putting others at risk. Nothing was changed.')
    }
    if (folder === destination) throw new UserError('The messages are already in this folder.')
    return this.#inFolder(client, folder, async (uidValidity) => {
      const { range, messages } = await this.#select(client, ids, uidValidity)
      if (!(await client.messageMove(range, destination, { uid: true }))) throw new UserError('The server rejected the move. Check both folders before trying again.')
      return { from: folder, to: destination, count: messages.length, messages }
    })
  }

  move({ folder, ids, destination }) {
    return this.#run(async (client) => {
      const target = await this.#requireFolder(client, destination)
      return this.#moveMessages(client, folder, ids, target.path)
    })
  }

  trash({ folder, ids }) {
    return this.#run(async (client) => this.#moveMessages(client, folder, ids, await this.#special(client, '\\Trash', 'Trash')))
  }

  deletePermanently({ ids }) {
    return this.#run(async (client) => {
      if (!client.capabilities.has('UIDPLUS')) throw new UserError('This server cannot permanently delete only the selected messages. Nothing was deleted.')
      const folder = await this.#special(client, '\\Trash', 'Trash')
      return this.#inFolder(client, folder, async (uidValidity) => {
        const { range, messages } = await this.#select(client, ids, uidValidity)
        if (!(await client.messageDelete(range, { uid: true }))) throw new UserError('The server rejected the deletion.')
        return { deleted_from: folder, count: messages.length, messages }
      })
    })
  }

  createFolder({ name, parent }) {
    return this.#run(async (client) => {
      if (parent) await this.#requireFolder(client, parent)
      const { path, created } = await client.mailboxCreate(parent ? [parent, name] : name)
      return { path, created }
    })
  }

  renameFolder({ folder, new_name: newName }) {
    return this.#run(async (client) => {
      const current = await this.#requireFolder(client, folder)
      if (current.specialUse || current.path === 'INBOX') throw new UserError('This system folder cannot be renamed.')
      const { newPath } = await client.mailboxRename(current.path, current.parentPath ? [current.parentPath, newName] : newName)
      return { from: folder, to: newPath }
    })
  }

  async #compose(client, { to, cc, bcc, subject, body, reply_to_folder: replyFolder, reply_to_id: replyId }) {
    const mail = { from: this.#config.email, to, cc, bcc, subject, text: body }
    if (!replyId) {
      if (!to?.length) throw new UserError('Provide at least one recipient.')
      return mail
    }
    return this.#inFolder(client, replyFolder ?? 'INBOX', async (uidValidity) => {
      const [uid] = this.#uids([replyId], uidValidity)
      const original = await client.fetchOne(String(uid), { envelope: true, headers: ['references'] }, { uid: true })
      if (!original) throw new UserError('The message to reply to no longer exists in this folder.')
      const { envelope } = original
      const previous = original.headers.toString().replace(/^references:/i, '').match(/<[^<>\s]+>/g) ?? []
      const originalSubject = envelope.subject ?? ''
      return {
        ...mail,
        to: to?.length ? to : (envelope.replyTo?.length ? envelope.replyTo : envelope.from ?? []).map((item) => item.address),
        subject: subject || (/^re\s*:/i.test(originalSubject) ? originalSubject : `Re: ${originalSubject}`),
        inReplyTo: envelope.messageId,
        references: [...previous, envelope.messageId].filter(Boolean),
      }
    }, { readOnly: true })
  }

  async #build(mail, keepBcc) {
    const node = new MailComposer(mail).compile()
    node.keepBcc = keepBcc
    return { raw: await node.build(), envelope: node.getEnvelope() }
  }

  createDraft(input) {
    return this.#run(async (client) => {
      const drafts = await this.#special(client, '\\Drafts', 'Drafts')
      const mail = await this.#compose(client, input)
      const { raw } = await this.#build(mail, true)
      if (!(await client.append(drafts, raw, ['\\Draft', '\\Seen']))) throw new UserError('The draft could not be saved.')
      return { saved_in: drafts, to: mail.to, subject: mail.subject }
    })
  }

  send(input) {
    return this.#run(async (client) => {
      const { email, password, smtpHost, smtpPort } = this.#config
      const mail = await this.#compose(client, input)
      const { raw, envelope } = await this.#build(mail, false)
      const transport = nodemailer.createTransport({ host: smtpHost, port: smtpPort, secure: true, auth: { user: email, pass: password }, connectionTimeout: 20_000 })
      let result
      try {
        result = await transport.sendMail({ envelope, raw })
      } catch (error) {
        throw new UserError(`${smtpHost} rejected the message: ${error.message}`)
      } finally {
        transport.close()
      }
      const copied = await this.#special(client, '\\Sent', 'Sent').then((sent) => client.append(sent, raw, ['\\Seen'])).catch(() => false)
      return { sent_to: result.accepted, rejected: result.rejected, subject: mail.subject, copy_in_sent: Boolean(copied) }
    })
  }
}
