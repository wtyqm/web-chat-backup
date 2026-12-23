// Transport + real SQLite, no token and no network.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Queue } from '../receiver/storage.ts'
import { hash } from '../receiver/merge.ts'
import { identityKey, pinAccount } from '../receiver/accounts.ts'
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
  const b = Buffer.from(JSON.stringify({ v: 1, ...m }))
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
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFoQAAAAASUVORK5CYII=', 'base64')
  const photo = { name: '配图-1.png', mime: 'image/png', size: png.length, sha: hash(png) }
  const bytes = Buffer.from(
    JSON.stringify({
      blobs: { [photo.sha]: png.toString('base64') },
      snapshot: {
        site,
        sid,
        title: 'q',
        source: 'web',
        messages: [
          { role: 'user', text: 'q', files: [] },
          { role: 'assistant', text: 'a', files: [photo] },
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
  const google = new Queue(join(data, route.scope + '.sqlite'), route.scope, site)
  assert.deepEqual(google.blob(photo.sha),png)
  google.db.close()
  assert.equal((await rpc({ op: 'status', sid })).pending, 0)
  assert.equal((await rpc({ op: 'status', site, profile: 'other', sid, account })).pending, 0)
  assert.equal((await rpc({ ...route, op: 'status', account: 'b'.repeat(64) })).ok, false)
  assert.equal((await rpc({ ...part, account: 'b'.repeat(64) })).ok, false)
  const v2 = { v: 2, site: 'deepseek', account, scope: hash('v2-ds-test') }
  const queue = new Queue(join(data, v2.scope + '.sqlite'), v2.scope)
  pinAccount(queue, identityKey('fake', 'deepseek', account), '', true)
  queue.db.close()
  const who = await rpc({ ...v2, op: 'who' })
  assert.equal(who.protocol, 2)
  v2.owner = who.owner
  const packet = JSON.parse(bytes.toString('utf8'))
  packet.snapshot.site = 'deepseek'
  const ds = Buffer.from(JSON.stringify(packet))
  assert.equal((await rpc({ ...v2, op: 'part', t, i: 0, data: ds.toString('base64') })).ok, true)
  assert.equal((await rpc({ ...v2, op: 'commit', t, total: 1, sha: hash(ds) })).pending, 1)
  assert.equal((await rpc({ ...v2, op: 'status', sid })).waiting, true)
  assert.equal((await rpc({ ...v2, op: 'status', account: hash('different') })).ok, false)
  assert.equal((await rpc({ ...v2, op: 'status', owner: hash('changed') })).ok, false)
  assert.equal((await rpc({ ...v2, op: 'status', site: 'google-ai-mode' })).ok, false)
  console.log('PASS native v1/v2, commit, retry, binding and platform isolation')
} finally {
  child.stdin.end()
}
