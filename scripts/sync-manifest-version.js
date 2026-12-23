import { readFileSync, writeFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const manifest = readFileSync('bundle/manifest.json', 'utf8')
writeFileSync('bundle/manifest.json', manifest.replace(/^ {2}"version": "[^"]*"/m, `  "version": "${version}"`))
