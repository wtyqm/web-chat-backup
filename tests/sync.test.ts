import test from 'node:test'
import assert from 'node:assert/strict'
import { hash, keyFor } from '../receiver/merge.ts'
import { Queue } from '../receiver/storage.ts'
import { target, stack, qa, legacy, indexTitle } from '../receiver/yinxiang/notebook.ts'
import { Cloud } from '../receiver/yinxiang/cloud.ts'
import { unpack } from '../receiver/yinxiang/format.ts'
import type { Snapshot } from '../contracts/model.ts'
class Fake {
  notes = new Map<string, any>()
  lose = false
  conflict = false
  max = 6000
  async limits() {
    return { noteSizeMax: this.max, resourceSizeMax: 4000 }
  }
  books: any[] = [{ guid: '1', name: legacy }]
  async listNotebooks() {
    return this.books
  }
  async createNotebook(book: any) {
    book.guid = 'book-' + this.books.length
    this.books.push(book)
    return book
  }
  async findNotesMetadata() {
    return { notes: [...this.notes.values()], totalNotes: this.notes.size }
  }
  async createNote(n: any) {
    n.guid = String(this.notes.size + 1)
    n.updateSequenceNum = 1
    n.active = true
    this.notes.set(n.guid, n)
    return n
  }
  async getNote(guid: string) {
    return structuredClone(this.notes.get(guid))
  }
  async updateNoteIfUsnMatches(n: any) {
    const old = this.notes.get(n.guid)
    if (old.updateSequenceNum !== n.updateSequenceNum) return { updated: false }
    if (this.conflict && n.title.startsWith('DS-')) {
      this.conflict = false
      return { updated: false }
    }
    Object.assign(old, {
      content: n.content,
      title: n.title,
      updateSequenceNum: old.updateSequenceNum + 1,
    })
    if (n.resources) old.resources = n.resources
    if (this.lose && n.title.startsWith('DS-')) {
      this.lose = false
      throw Error('timeout')
    }
    return { updated: true }
  }
}
const msg = (body: string): Snapshot => ({
  sid: 'sync-qa',
  title: 'test',
  site: 'deepseek',
  source: 'web',
  messages: [
    { role: 'user', text: 'q', files: [] },
    { role: 'assistant', text: body, files: [] },
  ],
})
test('two writers, stale read, reply lost, two files, capacity and foreign edits', async () => {
  const api = new Fake(),
    c = new Cloud(api),
    other = new Cloud(api)
  await c.open()
  await other.open()
  const s = msg('test')
  const k = keyFor('demo', s)
  const small = Buffer.alloc(3000),
    large = Buffer.alloc(3100)
  const source = (sha: string) => (sha === hash(small) ? small : large)
  s.messages[0].files = [
    { name: 'a.pdf', sha: hash(small) },
    { name: 'b.doc', sha: hash(large) },
  ]
  const [x, y] = await Promise.all([c.sync(k, s, source), other.sync(k, s, source)])
  assert.equal(x.guid, y.guid)
  assert.equal(api.notes.size, 2)
  assert.match(x.status, /附件不全/)
  const n = api.notes.get(x.guid)
  assert.equal(n.resources.length, 1)
  const s2 = msg('edited')
  s2.action = 123
  api.conflict = true
  api.lose = true
  await assert.rejects(() => c.sync(k, s2, source), /timeout/)
  assert.equal((await c.sync(k, s2, source)).change, 'skipped')
  assert.equal(unpack(n.content).s.messages[1].text, 'edited')
  assert.equal(n.resources.length, 1)
  const oversized = msg('test'.repeat(6000))
  oversized.action = 124
  const before = n.content
  await assert.rejects(() => c.sync(k, oversized, source), /容量/)
  assert.equal(n.content, before)
  n.content = n.content.replace('edited', 'user-edit')
  await assert.rejects(() => c.sync(k, s2, source), /核对/)
})
test('final note titles are valid after whitespace, newline and emoji clipping, original title preserved', async () => {
  const api = new Fake(),
    c = new Cloud(api)
  for (const [title, expected] of [
    ['标题 ', '标题'],
    ['标题\n\t', '标题'],
    ['甲'.repeat(129) + ' 🐾', '甲'.repeat(129)],
    ['甲'.repeat(129) + '🐾', '甲'.repeat(129)],
    ['   ', 'DeepSeek'],
  ]) {
    const s = { ...msg('text'), sid: 'session-' + api.notes.size, title }
    const result = await c.sync(keyFor('test', s), s, () => undefined)
    const note = api.notes.get(result.guid)
    assert.equal(note.title, 'DS-' + expected)
    assert.equal(unpack(note.content).s.title, title)
  }
})

test('first action after an offline replay keeps newer branch', async () => {
  const api = new Fake(),
    c = new Cloud(api)
  const old = { ...msg('v1'), action: 10 },
    latest = { ...msg('v2'), action: 20 },
    k = keyFor('abc', old)
  await c.sync(k, latest, () => undefined)
  const r = await c.sync(k, old, () => undefined)
  assert.equal(unpack(api.notes.get(r.guid).content).s.messages[1].text, 'v2')
  await c.sync(k, { ...old, action: 30 }, () => undefined)
  assert.equal(unpack(api.notes.get(r.guid).content).s.messages[1].text, 'v1')
})

function receiver(api: Fake, q: Queue, name = target) {
  return new Cloud(api, name, undefined, q)
}

test('upgrade with 0.1.0 receipts, rename, restart and second machine all retain one note', async () => {
  const api = new Fake(),
    q = new Queue(':memory:', 'personal')
  const s = msg('before'),
    k = keyFor(q.scope, s)
  const old = await new Cloud(api).sync(k, s, () => undefined)
  q.db.prepare("INSERT INTO results VALUES(?, 'ok', 1, 1, ?)").run(k, old.guid)
  await receiver(api, q).open(false)
  const pin = q.binding()!
  assert.equal(pin.book, '1')
  Object.assign(api.books[0], { name: target, stack })
  const second = new Queue(':memory:', 'personal')
  const moved = await receiver(api, second).sync(k, { ...msg('after'), action: 10 }, () => undefined)
  assert.equal(moved.guid, old.guid)
  assert.equal(moved.change, 'updated')
  assert.deepEqual(second.binding(), pin)
  api.books[0].name = 'another-name'
  assert.equal((await receiver(api, q).sync(k, s, () => undefined)).guid, old.guid)
  const upgradeLate = new Queue(':memory:', q.scope)
  upgradeLate.db.prepare("INSERT INTO results VALUES(?, 'ok', 1, 1, ?)").run(k, old.guid)
  await receiver(api, upgradeLate).open(false)
  assert.deepEqual(upgradeLate.binding(), pin)
  assert.equal(api.notes.size, 2)
  assert.equal(api.books.length, 1)
})

test('fresh install creates the new stack only on sync, QA remains separate', async () => {
  for (const name of [target, qa]) {
    const api = new Fake(),
      q = new Queue(':memory:', name)
    api.books = []
    await assert.rejects(receiver(api, q, name).open(false), /未找到/)
    assert.equal(api.books.length, 0)
    await receiver(api, q, name).open()
    assert.equal(api.books[0].name, name)
    assert.equal(api.books[0].stack ?? null, name === qa ? null : stack)
    assert.equal(api.notes.size, 1)
    assert.equal(api.notes.get('1').title, indexTitle)
  }
})

test('ambiguous, shared, missing or substituted destination never causes replacement writes', async () => {
  const api = new Fake(),
    q = new Queue(':memory:', 'personal')
  api.books.push({ guid: '2', name: target })
  await assert.rejects(receiver(api, q).open(), /多个/)
  api.books.pop()
  api.books[0].sharedNotebookIds = [1]
  await assert.rejects(receiver(api, q).open(), /私有/)
  delete api.books[0].sharedNotebookIds
  await receiver(api, q).open()
  const old = api.books.pop()
  await assert.rejects(receiver(api, q).open(), /未找到/)
  api.books.push({ guid: 'replacement', name: target })
  await assert.rejects(receiver(api, q).open(), /多个/)
  api.books[0] = old
  api.notes.get('1').guid = '2'
  await assert.rejects(receiver(api, q).open(), /核对/)
  api.notes.clear()
  await assert.rejects(receiver(api, q).open(), /缺失/)
  assert.equal(api.notes.size, 0)
  assert.equal(api.books.length, 1)
  assert.throws(() => q.bind('other', 'other'), /冲突/)
})

test('unrelated notes and mismatched old results prevent binding', async () => {
  const api = new Fake(),
    q = new Queue(':memory:', 'personal')
  await api.createNote({ notebookGuid: '1', title: 'personal' })
  await assert.rejects(receiver(api, q).open(), /缺失/)
  assert.equal(api.notes.size, 1)
  api.notes.clear()
  await new Cloud(api).open()
  await api.createNote({ notebookGuid: '1', title: 'DS-example' })
  q.db.prepare("INSERT INTO results VALUES('mismatch', 'ok', 1, 1, '2')").run()
  await assert.rejects(receiver(api, q).open(), /不一致/)
  assert.equal(q.binding(), undefined)
})

test('Google notebook stays separate and replay updates the same GAI note', async () => {
  const api = new Fake()
  const q = new Queue(':memory:', 'g', 'google-ai-mode')
  const cloud = new Cloud(api, 'google-ai-mode-sessions', undefined, q)
  const s: Snapshot = { ...msg('answer'), site: 'google-ai-mode', sid: 'g-test001' }
  const k = keyFor(q.scope, s)
  const a = await cloud.sync(k, s, () => undefined)
  assert.equal(api.books[1].stack, stack)
  const note = api.notes.get(a.guid)
  assert.match(note.title, /^GAI-/)
  assert.ok(!note.content.includes('DeepSeek'))
  const b = await cloud.sync(
    k,
    { ...s, messages: [...s.messages, ...msg('more').messages] },
    () => undefined,
  )
  assert.equal(b.guid, a.guid)
  assert.equal(b.n, 2)
  assert.equal((await cloud.sync(k, s, () => undefined)).n, 2)
  await assert.rejects(cloud.sync('bad', msg('other'), () => undefined))
  q.db.close()
})

test('Google Takeout and web share one slot across clients and arrival orders', async () => {
  for (const first of ['zip', 'web', 'race']) {
    const api = new Fake()
    api.max = 100000
    const make = () =>
      new Cloud(
        api,
        'google-ai-mode-sessions',
        undefined,
        new Queue(':memory:', 'profile', 'google-ai-mode'),
      )
    const a = make(),
      b = make()
    await a.open()
    await b.open()
    const web: Snapshot = {
      ...msg('answer'),
      site: 'google-ai-mode',
      sid: 'g-web-one',
      googleTime: 1797403626,
      googleState: hash('v1'),
    }
    const zip: Snapshot = {
      ...web,
      source: 'zip',
      sid: 'gt-' + hash('1797403626'),
      googleState: hash('v2'),
    }
    const sync = (client: Cloud, s: Snapshot) => client.sync(keyFor('profile', s), s, () => undefined)
    const [x, y] =
      first === 'race'
        ? await Promise.all([sync(a, zip), sync(b, web)])
        : [await sync(a, first === 'zip' ? zip : web), await sync(b, first === 'zip' ? web : zip)]
    assert.equal(x.guid, y.guid)
    const more = { ...web, messages: [...web.messages, ...msg('extra').messages] }
    assert.equal((await sync(a, more)).n, 2)
    assert.equal((await sync(b, zip)).n, 2)
    assert.equal(api.notes.size, 2)
    await assert.rejects(sync(b, { ...web, sid: 'g-other' }))
    assert.equal(api.notes.size, 2)
    assert.notEqual(
      (await sync(b, { ...web, sid: 'g-different', googleTime: 1797403628, googleState: hash('v3') }))
        .guid,
      x.guid,
    )
  }
})
test('Google progressive history only completes the trailing answer', async () => {
  const s: Snapshot = { ...msg('a'.repeat(120)), site: 'google-ai-mode', sid: 'g-web-one' }
  const t = { ...s, messages: [...msg(s.messages[1].text + ' end').messages, ...msg('tail').messages] }
  const { merge } = await import('../receiver/merge.ts')
  assert.deepEqual(merge(s, t).messages, t.messages)
  assert.deepEqual(merge(t, s).messages, t.messages)
})

test('Google batch CAS verifies full content, lost create and duplicate replay', async () => {
  const api = new Fake()
  api.max = 500000
  const q = new Queue(':memory:', 'scope', 'google-ai-mode')
  const cloud = new Cloud(api, 'google-ai-mode-sessions', undefined, q)
  const rows = [1, 2, 3, 4].map((i) => {
    const s: Snapshot = {
      ...msg('answer' + i),
      site: 'google-ai-mode',
      source: 'zip',
      googleTime: 1797403000 + i,
      googleState: hash('state' + i),
      sid: 'gt-' + hash(String(i)),
    }
    return { s, key: keyFor(q.scope, s) }
  })
  await cloud.sync(rows[0].key, rows[0].s, () => undefined)
  const create = api.createNote.bind(api)
  let calls = 0
  api.createNote = async (n) => {
    const result = await create(n)
    if (++calls === 2) throw Error('timeout')
    return result
  }
  const result = await cloud.bulk(rows.slice(1))
  assert.equal(result?.done.size, 1)
  assert.ok(result?.error)
  const root = api.notes.get(cloud.index)
  const { wrap } = await import('../receiver/yinxiang/format.ts')
  const index = unpack(root.content)
  assert.ok(!index.entries[rows[3].key])
  index.entries[rows[2].key].time = 0
  root.content = wrap('index', index)
  assert.equal((await cloud.sync(rows[2].key, rows[2].s, () => undefined)).change, 'skipped')
  assert.equal((await cloud.bulk([rows[3]]))?.done.size, 1)
  assert.equal(await cloud.bulk(rows), undefined)
  assert.equal(api.notes.size, 5)
  for (const { s, key } of rows) {
    const guid = unpack(root.content).entries[key].guid
    const web = { ...s, source: 'web' as const, sid: 'g-' + hash(s.sid) }
    assert.equal((await cloud.sync(keyFor(q.scope, web), web, () => undefined)).guid, guid)
  }
  assert.equal(api.notes.size, 5)
  q.db.close()
})
