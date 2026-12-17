import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
const out = 'dist/app'
fs.mkdirSync(out + '/extension', { recursive: true })
fs.copyFileSync('docs/使用说明.md','dist/使用说明.md')
const common = { bundle: true, minify: false, legalComments: 'eof', logLevel: 'warning' }
await build({
  ...common,
  entryPoints: ['receiver/main.ts'],
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  outfile: out + '/main.cjs',
})
await build({
  ...common,
  entryPoints: {
    background: 'extension/background.ts',
    'google-ai-mode': 'extension/sites/google-ai-mode/content.ts',
    deepseek: 'extension/sites/deepseek/content.ts',
    panel: 'extension/panel.ts',
  },
  format: 'iife',
  target: 'chrome120',
  outdir: out + '/extension',
})
for (const f of ['manifest.json', 'panel.html', 'panel.css'])
  fs.copyFileSync('extension/' + f, out + '/extension/' + f)
fs.copyFileSync(process.execPath, out + '/node.exe')
const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
execFileSync(
  csc,
  ['/nologo', '/target:exe', '/out:' + path.resolve(out, 'Host.exe'), path.resolve('installer/Host.cs')],
  { stdio: 'inherit' },
)
fs.writeFileSync('dist/Setup.ps1', '\uFEFF' + fs.readFileSync('installer/Setup.ps1', 'utf8'))
for (const mode of ['Install', 'Authorize', 'Remove', 'Check']) {
  fs.writeFileSync(
    'dist/' + mode + '.cmd',
    '@echo off\r\n"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0Setup.ps1" -Mode ' +
      mode +
      '\r\nif errorlevel 1 echo Operation failed.\r\npause\r\n',
  )
}
for (const [name, arg] of [
  ['Import', '--import'],
  ['Sync', '--drain'],
  ['Validate', '--validate'],
  ['CheckNotebook', '--check-notebook'],
]) {
  const app = arg === '--validate' ? '%~dp0app' : '%LOCALAPPDATA%\\WebChatBackup\\app'
  fs.writeFileSync(
    'dist/' + name + '.cmd',
    '@echo off\r\nchcp 65001 >nul\r\n"' + app + '\\node.exe" --no-warnings "' + app + '\\main.cjs" ' +
      arg +
      ' "%~1"\r\npause\r\n',
  )
}
const licenses = []
for (const mod of fs.readdirSync('node_modules/.pnpm')) {
  if (mod.startsWith('@types') || mod === 'node_modules') continue
  const dir =
    'node_modules/.pnpm/' + mod + '/node_modules/' + mod.replace(/@[^@]+$/, '').replace('+', '/')
  if (!fs.existsSync(dir)) continue
  for (const f of fs.readdirSync(dir).filter((x) => /^(licen[sc]e|copying|notice)/i.test(x)))
    if (fs.statSync(dir + '/' + f).isFile())
      licenses.push(mod + '\n' + fs.readFileSync(dir + '/' + f, 'utf8'))
}
fs.writeFileSync(out + '/extension/ThirdPartyNotices.txt', licenses.join('\n\n'))
const nodeLicense = process.env.NODE_LICENSE || '../.codex_tmp/20261216-web-chat-backup/node-LICENSE.txt'
if (fs.existsSync(nodeLicense)) fs.copyFileSync(nodeLicense, out + '/Node-LICENSE.txt')
else console.warn('Set NODE_LICENSE to include the Node distribution license before release')
console.log('Built', path.resolve(out))
