import test from 'node:test'
import assert from 'node:assert/strict'
import { Archive, reconcile } from './cloud.mjs'
import { joinWindows, digest } from './browser.mjs'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Ledger, filterDaily } from './state.mjs'
import { unpack } from '../receiver/yinxiang/format.ts'
const rows = (...ids) =>
  ids.map((id) => ({
    id: String(id),
    role: id % 2 ? 'user' : 'assistant',
    text: '<q>' + id,
    files: [],
    images: [],
  }))
const snap = { site: 'doubao', title: '测试  ', sid: '123456789012345678', rows: rows(1, 2) }
test('contiguous visible windows only, no skipped rows or pinned suffixes', () => {
  assert.deepEqual(joinWindows(rows(1, 2, 3), rows(2, 3, 4, 5, 6)), rows(1, 2, 3, 4, 5, 6))
  assert.deepEqual(joinWindows(rows(1, 2, 3), rows(2, 3)), rows(1, 2, 3))
  assert.throws(() => joinWindows(rows(1, 2, 3), rows(4, 5, 6)), /gap/)
  assert.throws(() => joinWindows(rows(1, 2, 3, 4), rows(2, 4, 6)), /changing/)
  assert.throws(() => joinWindows(rows(1, 2, 4, 3), rows(2, 3, 4, 5, 6)), /changing/)
})
test('never erase a cloud prefix or replace an edited branch', () => {
  assert.deepEqual(reconcile(snap, { ...snap, rows: rows(1, 2, 3, 4) }).rows, rows(1, 2, 3, 4))
  assert.throws(() => reconcile(snap, { ...snap, rows: rows(2) }))
  assert.throws(() => reconcile(snap, { ...snap, rows: rows(1, 4) }))
  assert.throws(() => reconcile(snap, { ...snap, sid: '1234' }))
})
test('account changes blocked, old entries get a turn, lock released', () => {
  const l = new Ledger(':memory:')
  l.lock()
  assert.throws(() => l.lock())
  assert.throws(() => l.binding('test'))
  l.binding('test', true)
  l.pin({ book: '1', index: '2' })
  assert.throws(() => l.binding('different', true))
  assert.deepEqual(l.binding('test'), { book: '1', index: '2' })
  l.done('b', 'sig', 1, 0, 0)
  assert.deepEqual(l.select(['a', 'b', 'c'], 2), ['a', 'c'])
  l.close()
})
class Fake {
  books = []
  notes = new Map()
  limits() {
    return {}
  }
  listNotebooks() {
    return this.books
  }
  createNotebook(n) {
    n.guid = 'book'
    this.books.push(n)
    return n
  }
  findNotesMetadata() {
    return { notes: [...this.notes.values()], totalNotes: this.notes.size }
  }
  createNote(n) {
    n.guid = String(this.notes.size + 1)
    n.updateSequenceNum = 1
    this.notes.set(n.guid, n)
    return n
  }
  getNote(id) {
    return structuredClone(this.notes.get(id))
  }
  updateNoteIfUsnMatches(n) {
    const old = this.notes.get(n.guid)
    if (n.updateSequenceNum !== old.updateSequenceNum) return { updated: false }
    Object.assign(old, {
      title: n.title,
      content: n.content,
      updateSequenceNum: old.updateSequenceNum + 1,
      resources: n.resources,
    })
    return { updated: true }
  }
}
test('private destination, readback, repeat, mobile follow-up, image integrity and external edits', async () => {
  const api = new Fake(),
    cloud = new Archive(api),
    k = 'f'.repeat(40)
  const pin = await cloud.ready()
  assert.equal(api.books[0].stack, 'ai-sessions')
  const s = structuredClone(snap),
    bytes = Buffer.from('test')
  s.rows[0].images.push({ index: 0, sha: digest(bytes) })
  const r = await cloud.save(k, s, new Map([['1-0', bytes]]))
  assert.equal(r.images, 1)
  assert.equal(r.changed, true)
  assert.equal((await cloud.save(k, s, new Map())).changed, false)
  const more = structuredClone(s)
  more.rows.push(...rows(3, 4))
  assert.equal((await cloud.save(k, more, new Map())).guid, r.guid)
  assert.equal(api.notes.size, 2)
  const actual = api.notes.get(r.guid)
  assert.equal(actual.title, 'DB-测试')
  assert.equal(unpack(actual.content).s.rows.length, 4)
  assert.ok(actual.content.includes('&lt;q&gt;1'))
  actual.content += 'modified'
  await assert.rejects(cloud.save(k, s, new Map()))
  api.books[0].published = true
  await assert.rejects(new Archive(api).ready(pin))
})

test('a stale tail cannot suppress a later full scan', () => {
  const ledger = new Ledger(':memory:')
  ledger.saveTail('chat', 'abc')
  assert.equal(ledger.tail('chat'), 'abc')
  ledger.db.exec('UPDATE tails SET ts=0')
  assert.equal(ledger.tail('chat'), undefined)
  ledger.close()
})
test('cannot mark an incomplete cloud write as confirmed', async () => {
  const api = new Fake(),
    archive = new Archive(api)
  await archive.ready()
  const save = api.updateNoteIfUsnMatches.bind(api)
  api.updateNoteIfUsnMatches = (n) => (n.title.startsWith('DB-') ? { updated: true } : save(n))
  await assert.rejects(archive.save('e'.repeat(40), snap, new Map()), /readback-failed/)
  api.updateNoteIfUsnMatches = save
  const result = await archive.save('e'.repeat(40), snap, new Map())
  assert.equal(result.changed, true)
  assert.equal(api.notes.size, 2)
})
test('cloud text and image survive a smaller second snapshot', () => {
  const withPic = structuredClone(snap)
  withPic.rows[0].images.push({ index: 0, sha: 'a'.repeat(64) })
  const partial = structuredClone(snap)
  const merged = reconcile(withPic, partial)
  assert.deepEqual(merged.rows[0].images, withPic.rows[0].images)
  partial.rows[0].text = 'altered'
  assert.throws(() => reconcile(withPic, partial), /history-diverged/)
})
test('temporary site timeout retries twice, auth changes never retry', async () => {
  const { retryRead } = await import('./browser.mjs')
  const calls = []
  let n = 0
  const fetch = async () => {
    if (++n <= 2) throw Object.assign(Error(), { name: 'TimeoutError' })
    return 'ok'
  }
  assert.equal(await retryRead(fetch, async (ms) => calls.push(ms)), 'ok')
  assert.deepEqual(calls, [3000, 9000])
  await assert.rejects(
    retryRead(
      async () => {
        throw Error('account-changed')
      },
      async (ms) => calls.push(ms),
    ),
    /account-changed/,
  )
  assert.equal(calls.length, 2)
})

test('daily exclusions apply before selection, never to manual runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'doubao-filter-'))
  try {
    const file = join(dir, 'daily-exclude.txt')
    const key = 'a'.repeat(40)
    const other = 'b'.repeat(40)
    const sessions = new Map([[key, 'main'], [other, 'other']])
    assert.equal(filterDaily(sessions, true, file), 0)
    writeFileSync(file, key + '\r\n' + key)
    assert.equal(filterDaily(sessions, false, file), 0)
    assert.equal(sessions.size, 2)
    assert.equal(filterDaily(sessions, true, file), 1)
    assert.deepEqual([...sessions.keys()], [other])
    writeFileSync(file, 'bad')
    assert.throws(() => filterDaily(sessions, true, file), /invalid-daily-exclusion/)
  } finally {
    rmSync(dir, { recursive: true })
  }
})
