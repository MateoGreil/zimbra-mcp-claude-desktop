import { UserError } from './errors.js'
import { escapeXml, findChild, findChildren, parseXml } from './xml.js'

const TIMEOUT_MS = 30_000
const MULTIGET_SIZE = 100
const NAMESPACES = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="urn:ietf:params:xml:ns:carddav"'

const decodeSegments = (path) => path.split('/').filter(Boolean).map(decodeURIComponent)

export class DavClient {
  #host
  #home
  #authorization

  constructor({ email, password, davHost }) {
    this.#host = davHost
    this.#home = ['dav', email]
    this.#authorization = `Basic ${Buffer.from(`${email}:${password}`).toString('base64')}`
    this.configured = Boolean(email && password)
  }

  #url(id, isFolder = false) {
    const segments = decodeSegments(id)
    if (segments.some((segment) => segment === '.' || segment === '..')) throw new UserError(`Invalid id: ${id}`)
    const path = [...this.#home, ...segments].map(encodeURIComponent).join('/')
    return `https://${this.#host}/${path}${isFolder ? '/' : ''}`
  }

  #id(href) {
    const segments = decodeSegments(new URL(href, `https://${this.#host}`).pathname)
    const inHome = this.#home.every((segment, index) => segments[index]?.toLowerCase() === segment.toLowerCase())
    return inHome ? segments.slice(this.#home.length).map(encodeURIComponent).join('/') : null
  }

  async request(method, id, { isFolder = false, headers = {}, body, accept = [] } = {}) {
    if (!this.configured) throw new UserError('The email address or password is missing from the extension settings.')
    let response
    try {
      response = await fetch(this.#url(id, isFolder), {
        method,
        headers: { authorization: this.#authorization, ...headers },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch (error) {
      throw new UserError(`Server ${this.#host} is unreachable (${error.cause?.code ?? error.name}). Check the internet connection and the server name.`)
    }
    if (response.ok || accept.includes(response.status)) return response
    await response.body?.cancel()
    throw new UserError(this.#explain(response.status))
  }

  #explain(status) {
    if (status === 401) return `${this.#host} rejected the credentials. Check the full email address and the password in the extension settings.`
    if (status === 403) return 'The server refused this action. The folder may be read-only or not available on this account.'
    if (status === 404) return 'This item no longer exists. List or search again.'
    if (status === 412) return 'This item was changed somewhere else in the meantime. Nothing was changed; read it again first.'
    return `${this.#host} answered with an unexpected status (${status}).`
  }

  async #multistatus(method, id, body, { depth, isFolder = true }) {
    const response = await this.request(method, id, {
      isFolder,
      headers: { depth: String(depth), 'content-type': 'application/xml; charset=utf-8' },
      body: `<?xml version="1.0" encoding="utf-8"?>${body}`,
    })
    const multistatus = findChild(parseXml(await response.text()), 'multistatus')
    return findChildren(multistatus, 'response').flatMap((item) => {
      const itemId = this.#id(findChild(item, 'href')?.text.trim() ?? '')
      const found = findChildren(item, 'propstat').filter((propstat) => / 200 /.test(`${findChild(propstat, 'status')?.text} `))
      if (itemId === null || !found.length) return []
      const properties = Object.fromEntries(found.flatMap((propstat) => findChild(propstat, 'prop')?.children ?? []).map((node) => [node.name, node]))
      return [{ id: itemId, properties }]
    })
  }

  async children(folder, properties) {
    const items = await this.#multistatus('PROPFIND', folder, `<d:propfind ${NAMESPACES}><d:prop>${properties}</d:prop></d:propfind>`, { depth: 1 })
    const self = decodeSegments(folder).map(encodeURIComponent).join('/')
    return items.filter(({ id }) => id !== self)
  }

  async collections(type) {
    const items = await this.children('', '<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/>')
    return items.filter(({ properties }) => findChild(properties.resourcetype, type)).map(({ id, properties }) => ({
      id,
      name: properties.displayname?.text.trim() || decodeURIComponent(id),
      components: findChildren(properties['supported-calendar-component-set'], 'comp').map((node) => node.attributes.name),
    }))
  }

  async calendarQuery(calendar, component, range) {
    const timeRange = range ? `<c:time-range start="${range.start}" end="${range.end}"/>` : ''
    const items = await this.#multistatus('REPORT', calendar, `<c:calendar-query ${NAMESPACES}><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="${component}">${timeRange}</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`, { depth: 1 })
    return items.map(({ id, properties }) => ({ id, data: properties['calendar-data']?.text ?? '' })).filter(({ data }) => data)
  }

  async addressBookEntries(addressBook) {
    const ids = (await this.children(addressBook, '<d:getetag/><d:resourcetype/>'))
      .filter(({ properties }) => !findChild(properties.resourcetype, 'collection'))
      .map(({ id }) => id)
    const entries = []
    for (let start = 0; start < ids.length; start += MULTIGET_SIZE) {
      const hrefs = ids.slice(start, start + MULTIGET_SIZE).map((id) => `<d:href>${escapeXml(new URL(this.#url(id)).pathname)}</d:href>`).join('')
      const items = await this.#multistatus('REPORT', addressBook, `<a:addressbook-multiget ${NAMESPACES}><d:prop><d:getetag/><a:address-data/></d:prop>${hrefs}</a:addressbook-multiget>`, { depth: 1 })
      entries.push(...items.map(({ id, properties }) => ({ id, data: properties['address-data']?.text ?? '' })))
    }
    return entries.filter(({ data }) => data)
  }

  async etag(id) {
    const [item] = await this.#multistatus('PROPFIND', id, `<d:propfind ${NAMESPACES}><d:prop><d:getetag/></d:prop></d:propfind>`, { depth: 0, isFolder: false })
    const etag = item?.properties.getetag?.text.trim()
    if (!etag) throw new UserError('This item no longer exists. List or search again.')
    return etag
  }

  async read(id) {
    const etag = await this.etag(id)
    return { etag, data: await (await this.request('GET', id)).text() }
  }

  async create(id, contentType, body) {
    await this.request('PUT', id, { headers: { 'content-type': contentType, 'if-none-match': '*' }, body })
  }

  async replace(id, contentType, body, etag) {
    await this.request('PUT', id, { headers: { 'content-type': contentType, 'if-match': etag }, body })
  }

  async remove(id, etag) {
    await this.request('DELETE', id, { headers: { 'if-match': etag } })
  }
}
