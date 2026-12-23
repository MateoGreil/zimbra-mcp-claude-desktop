import { UserError } from './errors.js'

const FOLDER = 'Briefcase/Notes'
const CONTENT_TYPE = 'text/plain; charset=utf-8'
const MAX_NOTE_CHARS = 40_000

const isNote = (id) => /^Briefcase\/Notes\/[^/]+\.(txt|md)$/i.test(id)
const title = (id) => decodeURIComponent(id.slice(FOLDER.length + 1)).replace(/\.(txt|md)$/i, '')

export class Notes {
  #dav

  constructor(dav) {
    this.#dav = dav
  }

  async list() {
    const folders = await this.#dav.children('Briefcase', '<d:resourcetype/>')
    if (!folders.some(({ id }) => id === FOLDER)) return []
    const files = await this.#dav.children(FOLDER, '<d:getlastmodified/><d:getcontentlength/>')
    return files.filter(({ id }) => isNote(id)).map(({ id, properties }) => ({
      id,
      title: title(id),
      modified: properties.getlastmodified ? new Date(properties.getlastmodified.text).toISOString() : null,
    })).sort((a, b) => (b.modified ?? '').localeCompare(a.modified ?? ''))
  }

  async read({ id }) {
    if (!isNote(id)) throw new UserError(`Invalid id: ${id}`)
    const text = await (await this.#dav.request('GET', id)).text()
    return { id, title: title(id), truncated: text.length > MAX_NOTE_CHARS, content: text.slice(0, MAX_NOTE_CHARS) }
  }

  async save({ title: name, content, replace }) {
    const notes = await this.list()
    const existing = notes.find((note) => note.title.toLowerCase() === name.toLowerCase())
    if (existing && !replace) throw new UserError(`A note named "${existing.title}" already exists. Nothing was changed. Ask the user, then set replace to true to overwrite it.`)
    if (!notes.length) await this.#dav.request('MKCOL', FOLDER, { accept: [405, 409] })
    const id = existing?.id ?? `${FOLDER}/${encodeURIComponent(`${name}.txt`)}`
    await this.#dav.request('PUT', id, { headers: { 'content-type': CONTENT_TYPE }, body: content })
    return { id, title: title(id), replaced: Boolean(existing), folder: FOLDER }
  }

  async trash({ id }) {
    if (!isNote(id)) throw new UserError(`Invalid id: ${id}`)
    await this.#dav.remove(id, await this.#dav.etag(id))
    return { id, title: title(id) }
  }
}
