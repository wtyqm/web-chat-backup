import { spawnSync } from 'node:child_process'
import { hash } from '../receiver/merge.ts'
import { ID } from '../contracts/model.ts'
import assert from 'node:assert/strict'
import path from 'node:path'
const packet = Buffer.from(
  JSON.stringify({
    snapshot: {
      site: 'deepseek',
      sid: 'local-only-123',
      source: 'web',
      title: 'test',
      messages: [
        { role: 'user', text: '问', files: [] },
        { role: 'assistant', text: '答', files: [] },
      ],
    },
    blobs: {},
  }),
)
const t = 'qa-restart-packet'
function rpc(m) {
  const data = Buffer.from(JSON.stringify({ ...m, v: 1, t }))
  const header = Buffer.alloc(4)
  header.writeUInt32LE(data.length)
  const p = spawnSync(
    path.join(process.env.LOCALAPPDATA, 'WebChatBackup/app/Host.exe'),
    ['chrome-extension://' + ID + '/'],
    { input: Buffer.concat([header, data]), windowsHide: true, timeout: 12000 },
  )
  assert.equal(p.status, 0)
  assert.equal(p.stdout.readUInt32LE(), p.stdout.length - 4)
  const r = JSON.parse(p.stdout.subarray(4))
  assert.ok(r.ok)
  return r
}
rpc({ op: 'part', i: 0, data: packet.toString('base64') })
const commit = { op: 'commit', total: 1, sha: hash(packet) }
assert.equal(rpc(commit).pending, 1)
assert.equal(rpc(commit).pending, 1)
assert.equal(rpc({ op: 'status' }).pending, 1)
console.log('four fresh host processes, chunk resume, commit retry and durable queue OK')
