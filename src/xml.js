import { Parser } from 'htmlparser2'

const localName = (name) => name.slice(name.indexOf(':') + 1)

export function parseXml(source) {
  const root = { name: '', attributes: {}, children: [], text: '' }
  const stack = [root]
  const parser = new Parser({
    onopentag(name, attributes) {
      const node = { name: localName(name), attributes, children: [], text: '' }
      stack.at(-1).children.push(node)
      stack.push(node)
    },
    ontext(value) {
      stack.at(-1).text += value
    },
    onclosetag() {
      stack.pop()
    },
  }, { xmlMode: true, decodeEntities: true })
  parser.end(source)
  return root
}

export const findChild = (node, name) => node?.children.find((child) => child.name === name)
export const findChildren = (node, name) => node?.children.filter((child) => child.name === name) ?? []

export const escapeXml = (value) => value.replace(/[<>&"']/g, (character) => `&#${character.charCodeAt(0)};`)
