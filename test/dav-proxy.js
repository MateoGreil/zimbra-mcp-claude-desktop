import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:https'

const CALDAV_PORT = 15232
const FILES_PORT = 18082

export async function startDavProxy({ user, password, tls }) {
  const authorization = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`
  const home = `/dav/${encodeURIComponent(user)}`
  const writes = []

  const server = createServer({ key: readFileSync(`${tls}/key.pem`), cert: readFileSync(`${tls}/cert.pem`) }, async (incoming, outgoing) => {
    if (incoming.headers.authorization !== authorization) return outgoing.writeHead(401).end()
    const chunks = []
    for await (const chunk of incoming) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const { method, url } = incoming
    if (!['GET', 'PROPFIND', 'REPORT'].includes(method)) writes.push({ method, url, ifMatch: incoming.headers['if-match'], body: body.toString() })

    if (method === 'PUT' && url.endsWith('.ics')) {
      const uid = body.toString().match(/^UID:(.*)$/m)[1].trim()
      if (decodeURIComponent(url.split('/').at(-1)) !== `${uid}.ics`) return outgoing.writeHead(302, { location: `${home}/Calendar/${uid}.ics` }).end()
    }

    const files = url.startsWith(`${home}/Briefcase`)
    const headers = { ...incoming.headers, host: 'localhost', 'content-length': body.length }
    delete headers.authorization
    delete headers['transfer-encoding']
    if (!files) Object.assign(headers, { 'x-script-name': '/dav', 'x-remote-user': user })
    const upstream = request({ host: '127.0.0.1', port: files ? FILES_PORT : CALDAV_PORT, method, path: files ? url.replace('%40', '@') : url.slice('/dav'.length), headers }, (response) => {
      outgoing.writeHead(response.statusCode, response.headers)
      response.pipe(outgoing)
    })
    upstream.on('error', () => outgoing.writeHead(502).end())
    upstream.end(body)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { host: `localhost:${server.address().port}`, home, authorization, writes, close: () => server.close() }
}
