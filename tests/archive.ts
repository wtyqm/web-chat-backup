// Local-only: no network transport or persistent DB.
import assert from 'node:assert/strict'
import { Queue } from '../receiver/storage.ts'
import { importZip } from '../receiver/imports/deepseek/zip.ts'
import { merge, keyFor } from '../receiver/merge.ts'
import { render, unpack } from '../receiver/yinxiang/format.ts'
const q = new Queue(':memory:', 'offline'),
  notes = new Map<string, string>()
for (let pass = 1; pass <= 2; pass++) {
  let messages = 0,
    images = 0,
    changed = 0
  const totals = await importZip(process.argv[2], (s, blobs) => {
    const k = keyFor('offline', s)
    q.tx(() => q.insert(s, blobs))
    const job = q.claim()!
    assert.equal(job.key, k)
    const prev = notes.get(k)
    const result = merge(prev && unpack(prev).s, job.s)
    const xml = render(result, k)
    if (prev && xml !== prev) changed++
    notes.set(k, xml)
    assert.equal(unpack(xml).s.messages.length, s.messages.length)
    for (const [sha, bytes] of blobs) assert.deepEqual(q.blob(sha), bytes)
    images += blobs.size
    messages += s.messages.length
    q.finish(job, { guid: 'test', status: 'test', n: s.messages.length })
  })
  console.log({ pass, notes: notes.size, messages, images, changed, ...totals })
  assert.equal(notes.size, totals.total)
  assert.equal(totals.failed, 0)
  assert.equal(changed, 0)
}
q.db.close()
