// Builds the service and its page into one folder that needs no package: dist, or the argument.
import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { argv } from 'node:process'
import { build } from 'esbuild'

const dist = argv[2] ?? 'dist'
await mkdir(dist, { recursive: true })

const common = { bundle: true, format: 'esm', metafile: true, logLevel: 'warning' }
const results = await Promise.all([
  build({
    ...common,
    entryPoints: ['src/main.ts'],
    platform: 'node',
    target: 'node26',
    outfile: join(dist, 'server.mjs'),
  }),
  build({
    ...common,
    entryPoints: ['web/main.ts'],
    minify: true,
    outfile: join(dist, 'main.js'),
  }),
])
// The build carries no licence notices, so it may not contain the code of a package.
const inputs = results.flatMap(({ metafile }) => Object.keys(metafile.inputs))
const foreign = inputs.filter((path) => !/^(src|web)\//.test(path))
if (foreign.length) throw new Error(`Third-party code needs a notice: ${foreign.join(', ')}`)

for (const name of ['index.html', 'style.css', 'recap.css'])
  await copyFile(join('web', name), join(dist, name))
