import { build } from 'esbuild'
import path from 'node:path'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
const dir = path.resolve(process.env.WCB_DOUBAO_OUT || '../.codex_tmp/20261216-doubao/package')
const out = path.join(dir, 'app')
fs.mkdirSync(out, { recursive: true })
for (const program of ['Timer', 'Watchdog'])
  execFileSync(
    path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    [
      '/nologo',
      '/target:winexe',
      '/out:' + path.join(out, 'Doubao' + program + '.exe'),
      path.resolve('doubao/' + program + '.cs'),
    ],
    { stdio: 'inherit' },
  )
await build({
  entryPoints: ['doubao/worker.mjs'],
  external: ['playwright-core'],
  platform: 'node',
  format: 'cjs',
  bundle: true,
  target: 'node24',
  outfile: path.join(out, 'worker.cjs'),
  legalComments: 'eof',
})
const pw = path.join(out, 'node_modules/playwright-core')
fs.mkdirSync(pw, { recursive: true })
for (const name of [
  'lib',
  'index.js',
  'package.json',
  'browsers.json',
  'LICENSE',
  'NOTICE',
  'ThirdPartyNotices.txt',
])
  fs.cpSync('node_modules/playwright-core/' + name, path.join(pw, name), { recursive: true })
fs.copyFileSync(process.execPath, path.join(out, 'node.exe'))
fs.copyFileSync(
  '../.codex_tmp/20261216-web-chat-backup/node-LICENSE.txt',
  path.join(out, 'Node-LICENSE.txt'),
)
fs.copyFileSync('dist/app/extension/ThirdPartyNotices.txt', path.join(out, 'ThirdPartyNotices.txt'))
fs.copyFileSync('doubao/Login.ps1', path.join(out, 'Login.ps1'))
fs.writeFileSync(path.join(dir, 'Setup.ps1'), '\ufeff' + fs.readFileSync('doubao/Setup.ps1', 'utf8'))
for (const mode of ['Install', 'Login', 'Enable', 'Pause', 'Status', 'Sync', 'Verify', 'RemoveTask']) {
  fs.writeFileSync(
    path.join(dir, mode + '.cmd'),
    '@echo off\r\n"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0Setup.ps1" -Mode ' +
      mode +
      '\r\npause\r\n',
  )
}
fs.copyFileSync('doubao/README.md', path.join(dir, 'README.md'))
