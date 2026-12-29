import { build } from 'esbuild'
import path from 'node:path'
const dir = process.argv[2]
if (!dir) throw Error('Specify output directory')
const bridge = process.argv[3] || ''
if (bridge && !/^[a-p]{32}$/.test(bridge)) throw Error('invalid bridge id')
const common = { bundle: true, legalComments: 'eof' }
await build({
  ...common,
  entryPoints: ['t3/worker.mjs'],
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  outfile: path.join(dir, 'worker.cjs'),
})
await build({
  ...common,
  entryPoints: ['extension/background.ts'],
  define: { T3_BACKUP: JSON.stringify(bridge) },
  format: 'iife',
  target: 'chrome120',
  outfile: path.join(dir, 'background.js'),
})
