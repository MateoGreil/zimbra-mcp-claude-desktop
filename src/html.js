import { Parser } from 'htmlparser2'

const SKIPPED = new Set(['script', 'style', 'head', 'title', 'template', 'noscript'])
const BLOCKS = new Set(['p', 'div', 'br', 'tr', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'blockquote', 'hr'])
const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden/i

const isInvisible = (name, attributes) => SKIPPED.has(name) || 'hidden' in attributes || HIDDEN_STYLE.test(attributes.style ?? '')

export function htmlToText(html) {
  const chunks = []
  const invisible = []
  const parser = new Parser({
    onopentag(name, attributes) {
      invisible.push(Boolean(invisible.at(-1)) || isInvisible(name, attributes))
      if (BLOCKS.has(name)) chunks.push('\n')
      else if (name === 'td' || name === 'th') chunks.push(' ')
    },
    ontext(value) {
      if (!invisible.at(-1)) chunks.push(value.replace(/\s+/g, ' '))
    },
    onclosetag(name) {
      invisible.pop()
      if (BLOCKS.has(name) && name !== 'br') chunks.push('\n')
    },
  }, { decodeEntities: true })
  parser.end(html)
  return chunks.join('')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0\u200b\u200c\u034f]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
