// Read-only, does not export personal questions, account keys or authentication data.
import { DatabaseSync } from 'node:sqlite'
import { connect } from '../receiver/yinxiang/cloud.ts'
import { unpack } from '../receiver/yinxiang/format.ts'
import { hash, keyFor } from '../receiver/merge.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
const dir = path.join(process.env.LOCALAPPDATA!, 'WebChatBackup', 'data')
const account = JSON.parse(
  fs.readFileSync(path.join(dir, 'config.json'), 'utf8').replace(/^\ufeff/, ''),
).account
const profile = process.argv[2] || 'personal'
const scope = hash(JSON.stringify([account, 'google-ai-mode', profile]))
const file = path.join(dir, scope + '.sqlite')
if (!fs.existsSync(file)) {
  console.log('No Google queue')
  process.exit(1)
}
const db = new DatabaseSync(file, { readOnly: true })
const pin = db.prepare('SELECT * FROM destination').get()
const rows = db.prepare('SELECT * FROM results').all()
console.log({
  bound: !!pin,
  receipts: rows.length,
  pending: db.prepare('SELECT count(*) n FROM jobs').get()!.n,
  parts: db.prepare('SELECT count(*) n FROM parts').get()!.n,
})
if (!pin || !rows.length || !process.argv.includes('--cloud')) process.exit(0)
const api = connect(
  fs.readFileSync(path.join(os.homedir(), '.config/yinxiang-skill/token'), 'utf8').trim(),
)
const books = await api.listNotebooks()
const book = books.find((b: any) => b.guid === pin.book)
assert.ok(
  book &&
    book.stack === 'ai-sessions' &&
    book.name === 'google-ai-mode-sessions' &&
    !book.published &&
    !book.sharedNotebooks?.length,
)
const index = unpack((await api.getNote(pin.root, true, false, false, false)).content)
const expect = ['17+25等于几', '再加8', '再除以5']
const replies = ['42', '50', '10']
const counts: number[] = []
for (const row of rows) {
  if (![1, 2, 3].includes(Number(row.n))) continue
  assert.ok(index.entries[String(row.k)]?.guid === row.guid)
  const note = await api.getNote(row.guid, true, false, false, false)
  const { s, k } = unpack(note.content)
  const compact = (t: string) => t.replace(/[\s？?。*]/g, '')
  if (compact(s.messages[0].text) !== expect[0]) continue
  assert.ok(
    note.title.startsWith('GAI-') &&
      note.notebookGuid === pin.book &&
      k === row.k &&
      keyFor(scope, s) === k,
  )
  assert.ok(s.site === 'google-ai-mode' && s.messages.length === 2 * Number(row.n))
  const correct = s.messages.every((m: any, i: number) =>
    i % 2 ? compact(m.text).includes(replies[i >> 1]) : compact(m.text) === expect[i >> 1],
  )
  console.log({
    noteHash: hash(String(row.guid)).slice(0, 10),
    turns: row.n,
    correct,
    partial: !!s.partial,
    revision: note.updateSequenceNum,
    chars: s.messages.map((m: any) => m.text.length),
    synced: row.updated,
  })
  counts.push(Number(row.n))
  assert.ok(correct)
}
if (process.argv.includes('--final')) assert.deepEqual(counts.sort(), [1, 3])
db.close()
