import { copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

const { metafile } = await build({
  entryPoints: ['src/index.js'],
  outfile: 'bundle/server/index.cjs',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  legalComments: 'none',
  metafile: true,
})

const packageDirs = new Set(Object.keys(metafile.inputs)
  .map((path) => path.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1])
  .filter(Boolean))

const sections = [...packageDirs].sort().map((dir) => {
  const { name, version, license } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const texts = readdirSync(dir).filter((file) => /^(licen[cs]e|notice|copying)/i.test(file)).map((file) => readFileSync(join(dir, file), 'utf8').trim())
  return [`${name} ${version} (${license})`, ...texts].join('\n\n')
})
writeFileSync('bundle/server/THIRD-PARTY-LICENSES.txt', `${sections.join(`\n\n${'-'.repeat(72)}\n\n`)}\n`)
copyFileSync('LICENSE', 'bundle/LICENSE')
console.log(`Bundled ${packageDirs.size} packages`)
