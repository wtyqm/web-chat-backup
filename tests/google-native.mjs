// Transport + real SQLite, no token and no network.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
const dir = resolve(process.env.WCB_TEST_DIR || '../.codex_tmp/20261216-google-ai-mode')
mkdirSync(dir, { recursive: true })
const temp = mkdtempSync(join(dir, 'native-'))
const data = join(temp, 'WebChatBackup/data')
mkdirSync(data, { recursive: true })
writeFileSync(join(data, 'config.json'), JSON.stringify({ account: 'fake', profile: 'personal' }))
const child = spawn(
  process.execPath,
  ['--no-warnings', 'dist/app/main.cjs', 'chrome-extension://dphohhljjfgcaonjifnbadnodhkllnlb/'],
  { env: { ...process.env, LOCALAPPDATA: temp }, windowsHide: true },
)
child.stderr.pipe(process.stderr)
async function rpc(m) {
  const b = Buffer.from(JSON.stringify({ ...m, v: 1 }))
  const header = Buffer.alloc(4)
  header.writeUInt32LE(b.length)
  child.stdin.write(Buffer.concat([header, b]))
  let r = Buffer.alloc(0)
  while (r.length < 4 || r.length < 4 + r.readUInt32LE())
    r = Buffer.concat([r, (await once(child.stdout, 'data'))[0]])
  return JSON.parse(r.subarray(4))
}
try {
  const site = 'google-ai-mode',
    sid = 'g-test001',
    profile = 'personal',
    t = 'test-google-01'
  const account = 'a'.repeat(64)
  const st = await rpc({ op: 'status', site, profile, account })
  assert.ok(st.google && st.scope)
  const route = { site, profile, scope: st.scope, account }
  const bytes = Buffer.from(
    JSON.stringify({
      snapshot: {
        site,
        sid,
        title: 'q',
        source: 'web',
        messages: [
          { role: 'user', text: 'q', files: [] },
          { role: 'assistant', text: 'a', files: [] },
        ],
      },
    }),
  )
  const part = { ...route, op: 'part', t, i: 0, data: bytes.toString('base64') }
  assert.equal((await rpc({ ...part, profile: 'other' })).ok, false)
  assert.ok((await rpc(part)).ok)
  const commit = {
    ...route,
    op: 'commit',
    t,
    total: 1,
    sha: createHash('sha256').update(bytes).digest('hex'),
  }
  assert.equal((await rpc({ ...commit, site: 'deepseek' })).ok, false)
  assert.equal((await rpc(commit)).pending, 1)
  assert.equal((await rpc(commit)).pending, 1)
  assert.equal((await rpc({ ...route, op: 'status', sid })).waiting, true)
  assert.equal((await rpc({ op: 'status', sid })).pending, 0)
  assert.equal((await rpc({ op: 'status', site, profile: 'other', sid, account })).pending, 0)
  assert.equal((await rpc({ ...route, op: 'status', account: 'b'.repeat(64) })).ok, false)
  assert.equal((await rpc({ ...part, account: 'b'.repeat(64) })).ok, false)
  console.log('PASS native Google scope, commit, retry, profile and DeepSeek isolation')
} finally {
  child.stdin.end()
}
