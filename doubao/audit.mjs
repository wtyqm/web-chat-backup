import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { Archive, authorize } from './cloud.mjs'
import { root, digest } from './browser.mjs'
import { unpack } from '../receiver/yinxiang/format.ts'
import { assertPrivate } from '../receiver/yinxiang/notebook.ts'
import assert from 'node:assert/strict'
async function audit() {
  const db = new DatabaseSync(path.join(root, 'doubao.sqlite'), { readOnly: true })
  const cfg = db.prepare('SELECT * FROM config WHERE id=1').get()
  const { api } = authorize(),
    cloud = new Archive(api)
  const book = (await api.listNotebooks()).find((b) => b.guid === cfg.book)
  assertPrivate(book)
  assert.equal(book.name, 'doubao-sessions')
  cloud.book = cfg.book
  cloud.index = cfg.idx
  const { entries } = await cloud.directory()
  const notes = await cloud.list()
  const seen = new Set()
  const out = {
    inStack: book.stack === 'ai-sessions',
    records: 0,
    messages: 0,
    images: 0,
    unparsed: 0,
    maxMessages: 0,
    partial: 0,
    identicalSnapshots: 0,
    matchingReceipts: 0,
    attachmentNames: 0,
    previewBytes: 0,
    missingUserImages: 0,
    unsupportedUserRows: 0,
    differingSnapshotsWithImages: 0,
  }
  for (const [k, r] of Object.entries(entries)) {
    assert.ok(r.guid && !seen.has(r.guid))
    const note = await cloud.read(r.guid, true),
      state = unpack(note.content)
    assert.equal(state.k, k)
    assert.ok(note.title.startsWith('DB-') && state.s.site === 'doubao')
    assert.equal(digest(cfg.account + ':' + state.s.sid).slice(0, 40), k)
    seen.add(r.guid)
    const rows = state.s.rows
    if (process.env.WCB_COUNTS === '1' && rows.length > 100)
      console.log(
        rows.flatMap((x, i) =>
          x.unsupported || x.images.some((im) => !im.sha) || x.files.length
            ? [[rows.length - i, x.role, x.unsupported || false, x.images.length, x.files.length]]
            : [],
        ),
      )
    const blobs = new Set((note.resources || []).map((x) => digest(Buffer.from(x.data.body))))
    assert.equal(new Set(rows.map((x) => x.id)).size, rows.length)
    for (const row of rows) {
      out.attachmentNames += row.files.length
      if (row.unsupported && row.role === 'user') out.unsupportedUserRows++
      if (row.unsupported) out.unparsed++
      for (const image of row.images) {
        if (!image.sha && row.role === 'user') out.missingUserImages++
        if (!image.sha) out.partial++
        else assert.ok(blobs.has(image.sha))
      }
    }
    out.messages += rows.length
    out.maxMessages = Math.max(out.maxMessages, rows.length)
    out.images += blobs.size
    out.records++
    const rec = db.prepare('SELECT * FROM history WHERE k=?').get(k)
    if (rec?.stamp === digest(JSON.stringify(state.s))) out.identicalSnapshots++
    else if (blobs.size) out.differingSnapshotsWithImages++
    if (rec?.messages === rows.length && rec?.images === blobs.size && !rec.err) out.matchingReceipts++
    out.previewBytes += (note.resources || []).reduce((n, x) => n + x.data.size, 0)
  }
  out.otherNotes = notes.length - seen.size - 1
  console.log(JSON.stringify(out))
  db.close()
}
audit().catch((e) => {
  console.error('audit failed', e.code || e.errorCode || e.name)
  process.exitCode = 1
})
