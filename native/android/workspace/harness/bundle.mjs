// Bundle the exact modules selected by the workspace lockfile, including their notices.
import { build } from 'esbuild'
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../../../..')
const assets = process.argv[2]
const selfTest = process.argv[3] === '--test'
mkdirSync(assets, { recursive: true })
const result = await build({
  absWorkingDir: root,
  entryPoints: [path.join(here, selfTest ? 'check-engine.mjs' : 'main.mjs')],
  outfile: path.resolve(assets, selfTest ? 'engine.test.mjs' : 'engine.mjs'),
  platform: 'node', format: 'esm', target: 'node24.9', minify: true,
  bundle: true, metafile: true, legalComments: 'inline',
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  plugins: [{
    name: 'inline-harness-package-version',
    setup(builder) {
      builder.onLoad({ filter: /dsh-llm[/\\]lib[/\\]index\.js$/ }, ({ path: filename }) => {
        const source = readFileSync(filename, 'utf8')
        const lookup = 'createRequire(import.meta.url)("../package.json")'
        if (!source.includes(lookup)) throw new Error('Review the upstream package version lookup')
        const { version } = JSON.parse(readFileSync(path.join(path.dirname(filename), '../package.json'), 'utf8'))
        return { contents: source.replace(lookup, JSON.stringify({ version })), loader: 'js' }
      })
    },
  }],
})
const packages = new Map()
for (const input of Object.keys(result.metafile.inputs)) {
  if (!input.includes('node_modules/')) continue
  const tail = input.split('node_modules/').pop().split('/')
  const name = tail.slice(0, tail[0].startsWith('@') ? 2 : 1).join('/')
  const dir = path.resolve(root, input.slice(0, input.lastIndexOf('node_modules/') + 'node_modules/'.length), name)
  packages.set(dir, JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')))
}
const notices = []
for (const [dir, pkg] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
  const allowed = ['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD']
  if (!allowed.includes(pkg.license)) throw new Error('Review redistribution terms for ' + pkg.name + ': ' + pkg.license)
  const files = readdirSync(dir).filter(name => /^(licen[cs]e|copying|notice)(\.|$)/i.test(name))
  if (!files.length) throw new Error('Missing license text for ' + pkg.name)
  const texts = files.map(name => readFileSync(path.join(dir, name), 'utf8').trim())
  notices.push(pkg.name + ' ' + pkg.version + ' · ' + pkg.license + '\n\n' + texts.join('\n\n'))
}
writeFileSync(path.join(assets, 'harness-licenses.txt'), notices.join('\n\n————————————————\n\n') + '\n')
