import { randomUUID } from 'node:crypto'
import ICAL from 'ical.js'
import { UserError } from './errors.js'

const CONTENT_TYPE = 'text/vcard; charset=utf-8'

function parseCard(data) {
  const parsed = ICAL.parse(data)
  return new ICAL.Component(Array.isArray(parsed[0]) ? parsed[0] : parsed)
}

const values = (card, name) => card.getAllProperties(name).map((property) => property.getFirstValue()).filter(Boolean)
const first = (value) => [value].flat()[0] ?? ''

function describe(card, id, addressBook) {
  const organization = card.getFirstPropertyValue('org')
  const name = card.getFirstPropertyValue('n')
  return {
    id,
    address_book: addressBook,
    name: card.getFirstPropertyValue('fn') || [name].flat().slice(0, 2).reverse().map(first).join(' ').trim() || '(no name)',
    emails: values(card, 'email'),
    phones: card.getAllProperties('tel').map((property) => ({ type: [property.getParameter('type') ?? []].flat().join(' ').toLowerCase() || undefined, number: property.getFirstValue() })),
    company: first(organization) || undefined,
    job_title: card.getFirstPropertyValue('title') || undefined,
    notes: card.getFirstPropertyValue('note') || undefined,
  }
}

function setValue(card, name, value) {
  if (value === undefined) return
  card.removeAllProperties(name)
  if (value !== '') card.addPropertyWithValue(name, value)
}

function apply(card, { first_name: firstName, last_name: lastName, company, job_title: jobTitle, notes, emails, phones }) {
  if (firstName !== undefined || lastName !== undefined) {
    const current = [card.getFirstPropertyValue('n') ?? []].flat()
    const name = [lastName ?? first(current[0]), firstName ?? first(current[1]), ...[2, 3, 4].map((index) => current[index] ?? '')]
    card.removeAllProperties('n')
    card.addPropertyWithValue('n', name)
    setValue(card, 'fn', [name[1], name[0]].filter(Boolean).join(' '))
  }
  if (company !== undefined) {
    const departments = [card.getFirstPropertyValue('org') ?? []].flat().slice(1)
    setValue(card, 'org', departments.length ? [company, ...departments] : company)
  }
  setValue(card, 'title', jobTitle)
  setValue(card, 'note', notes)
  if (emails) {
    card.removeAllProperties('email')
    for (const email of emails) card.addPropertyWithValue('email', email).setParameter('type', 'INTERNET')
  }
  if (phones) {
    card.removeAllProperties('tel')
    for (const { type, number } of phones) card.addPropertyWithValue('tel', number).setParameter('type', type.toUpperCase())
  }
}

export class Contacts {
  #dav

  constructor(dav) {
    this.#dav = dav
  }

  async search({ query, limit }) {
    const books = await this.#dav.collections('addressbook')
    const unreadable = []
    const contacts = (await Promise.all(books.map(async (book) => (await this.#dav.addressBookEntries(book.id)).flatMap(({ id, data }) => {
      try {
        return [describe(parseCard(data), id, book.name)]
      } catch {
        unreadable.push(id)
        return []
      }
    })))).flat()
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const matching = contacts
      .filter((contact) => {
        const text = [contact.name, contact.company, contact.job_title, contact.notes, ...contact.emails, ...contact.phones.map(({ number }) => number)].join(' ').toLowerCase()
        return words.every((word) => text.includes(word))
      })
      .sort((a, b) => a.name.localeCompare(b.name))
    return { total: matching.length, contacts: matching.slice(0, limit), unreadable }
  }

  async create({ address_book: id, ...input }) {
    if (!input.first_name && !input.last_name && !input.company) throw new UserError('Provide at least a name or a company.')
    const books = await this.#dav.collections('addressbook')
    const book = id ? books.find((item) => item.id === id) : books.find((item) => item.id === 'Contacts') ?? books[0]
    if (!book) throw new UserError(`No such address book. Available: ${books.map((item) => item.id).join(', ') || 'none'}`)
    const uid = randomUUID()
    const card = parseCard(`BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nEND:VCARD`)
    apply(card, { first_name: '', last_name: '', ...input })
    if (!card.getFirstPropertyValue('fn')) card.addPropertyWithValue('fn', input.company)
    const contactId = `${book.id}/${uid}.vcf`
    await this.#dav.create(contactId, CONTENT_TYPE, card.toString())
    return describe(card, contactId, book.name)
  }

  async update({ id, ...input }) {
    if (!id.endsWith('.vcf')) throw new UserError(`Invalid id: ${id}`)
    const { data, etag } = await this.#dav.read(id)
    const card = parseCard(data)
    apply(card, input)
    await this.#dav.replace(id, CONTENT_TYPE, card.toString(), etag)
    return describe(card, id)
  }

  async trash({ id }) {
    const { data, etag } = await this.#dav.read(id)
    await this.#dav.remove(id, etag)
    return { id, title: describe(parseCard(data), id).name }
  }
}
