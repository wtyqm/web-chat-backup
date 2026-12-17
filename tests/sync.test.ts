import test from 'node:test'
import assert from 'node:assert/strict'
import { hash, keyFor } from '../receiver/merge.ts'
import { Queue } from '../receiver/storage.ts'
import { target, stack, qa, legacy, indexTitle } from '../receiver/yinxiang/notebook.ts'
import { Cloud } from '../receiver/yinxiang/cloud.ts'
import { unpack, wrap } from '../receiver/yinxiang/format.ts'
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
  assert.equal(r.status, '待核对')
  assert.equal(unpack(api.notes.get(r.guid).content).s.messages[1].text, 'v2')
  await c.sync(k, { ...old, action: 30 }, () => undefined)
  assert.equal(unpack(api.notes.get(r.guid).content).s.messages[1].text, 'v1')
})

test('incomplete metadata on the first or later pages blocks lookup and creation', async () => {
  for (const first of [true, false]) {
    const api = new Fake(),
      cloud = new Cloud(api),
      id = hash('user'),
      s = msg('text')
    let calls = 0
    api.findNotesMetadata = async () => ({
      notes: !first && calls++ % 2 === 0 ? [{ title: 'other', guid: 'other' }] : [],
      totalNotes: 2,
    })
    await assert.rejects(cloud.account(id), /待核对/)
    await assert.rejects(cloud.account(id, { scope: hash('s'), on: true, revision: 0 }), /待核对/)
    assert.equal((await cloud.inspect(keyFor('s', s), s)).status, '待核对')
    assert.equal(api.notes.size, 0)
  }
  const api = new Fake()
  let page = 0
  api.findNotesMetadata = async () => ({
    notes: [{ title: 'test', guid: String(page) }],
    startIndex: page++,
    totalNotes: 2,
  })
  assert.deepEqual((await new Cloud(api).list()).map((row) => row.guid), ['0', '1'])
})

test('simultaneous first bindings stop at duplicate roots without merging or deleting them', async () => {
  const api = new Fake(),
    a = new Cloud(api),
    b = new Cloud(api)
  const bind = (c: Cloud, name: string) =>
    c.account(hash(name), { scope: hash(name + '-scope'), on: true, revision: 0 })
  await Promise.all([assert.rejects(bind(a, 'a'), /核对/), assert.rejects(bind(b, 'b'), /核对/)])
  assert.equal(api.notes.size, 2)
  for (const root of api.notes.values()) {
    assert.equal(root.title, indexTitle)
    assert.equal(root.updateSequenceNum, 1)
    assert.deepEqual(unpack(root.content).accounts, {})
  }
  await assert.rejects(new Cloud(api).account(hash('a')), /核对/)
  assert.equal(api.notes.size, 2)
})

test('unbacked visible turns outrank partial loading and missing files, web receipts check actual coverage', async () => {
  const api = new Fake(),
    cloud = new Cloud(api)
  api.max = 100000
  const turns = Array.from({ length: 10 }, (_, i) => msg('answer-' + i).messages).flat()
  for (const missing of [false, true]) {
    const now = {
      ...msg('text'),
      sid: 'test-' + missing,
      messages: structuredClone(turns),
      partial: true,
    }
    if (missing) now.messages[0].files.push({ name: 'missing.pdf', reason: '网页未提供原件' })
    const eight = { ...now, messages: now.messages.slice(0, 16), partial: false }
    const k = keyFor('s', now)
    const { guid } = await cloud.sync(k, eight, () => undefined)
    assert.deepEqual(await cloud.inspect(k, now), { status: '有新增内容', n: 8, guid })
    assert.deepEqual(await cloud.inspect(k, { ...now, partial: false }), {
      status: '有新增内容', n: 8, guid,
    })
    if (!missing) {
      const ten = { ...now, partial: false }
      assert.equal((await cloud.sync(k, ten, () => undefined)).status, '已同步')
      assert.equal((await cloud.sync(k, eight, () => undefined)).status, '已备份已加载部分')
      assert.equal((await cloud.sync(k, now, () => undefined)).status, '已备份已加载部分')
      assert.equal(unpack(api.notes.get(guid).content).s.messages.length, 20)
    }
  }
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

test('fresh account lookup and inspection never provision, pin or replace a missing destination', async () => {
  const api = new Fake(),
    q = new Queue(':memory:', hash('scope'))
  const cloud = receiver(api, q),
    id = hash('id'),
    s = msg('answer'),
    k = keyFor(q.scope, s)
  api.books = []
  assert.deepEqual(await cloud.account(id), { legacy: false })
  assert.deepEqual(await cloud.inspect(k, s), { status: '未发现备份', n: 0 })
  await assert.rejects(cloud.account(id, { scope: q.scope, revision: 1, on: true }))
  await assert.rejects(cloud.account('invalid', { scope: q.scope, revision: 0, on: true }))
  await assert.rejects(cloud.account(id, { scope: 'profile', revision: 0, on: true }))
  assert.equal(api.books.length, 0)
  api.books.push({ guid: '1', name: target })
  assert.deepEqual(await cloud.account(id), { legacy: false })
  assert.equal(api.notes.size, 0)
  await api.createNote({ notebookGuid: '1', title: 'unrelated' })
  await assert.rejects(cloud.account(id), /缺失/)
  assert.equal((await cloud.inspect(k, s)).status, '待核对')
  assert.equal(q.binding(), undefined)
  api.notes.clear()
  await new Cloud(api).sync(k, s, () => undefined)
  assert.deepEqual(await cloud.account(id), { legacy: true })
  assert.equal((await cloud.inspect(k, s)).status, '已同步')
  assert.equal(q.binding(), undefined)
  q.bind('1', '1')
  api.books = []
  await assert.rejects(cloud.account(id), /未找到/)
  assert.equal((await cloud.inspect(k, s)).status, '待核对')
  q.db.close()
})

test('registry v3 scopes are unique, stale writes lose and old users remain discoverable', async () => {
  const api = new Fake(),
    a = new Cloud(api),
    b = new Cloud(api)
  const one = hash('one'),
    two = hash('two'),
    scope = hash('scope'),
    s = msg('old')
  const k = keyFor(scope, s),
    old = await a.sync(k, s, () => undefined)
  await b.open()
  const create = { scope, revision: 0, on: false }
  const owners = await Promise.allSettled([a.account(one, create), b.account(two, create)])
  assert.equal(owners.filter((x) => x.status === 'fulfilled').length, 1)
  const [id, other] = owners[0].status === 'fulfilled' ? [one, two] : [two, one]
  assert.deepEqual(await new Cloud(api).account(other), { legacy: true })
  const before = { ...create, revision: 1 }
  assert.deepEqual(await b.account(id), { binding: before, legacy: true })
  await assert.rejects(a.account(id, { ...before, scope: hash('changed') }))
  await assert.rejects(b.account(id, create))
  const writers = await Promise.allSettled([
    a.account(id, { ...before, on: true }),
    b.account(id, before),
  ])
  assert.equal(writers.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal((await a.account(id)).binding?.revision, 2)
  assert.equal((await b.sync(k, s, () => undefined)).guid, old.guid)
  const root = api.notes.get(a.index),
    r = unpack(root.content)
  assert.equal(r.version, 3)
  assert.equal(r.entries[k].guid, old.guid)
  assert.deepEqual(Object.keys(r.accounts[id]).sort(), ['on', 'revision', 'scope'])
  root.content = wrap('index', { ...r, version: 1 })
  await assert.rejects(b.sync(k, s, () => undefined))
  r.accounts[other] = before
  root.content = wrap('index', r)
  await assert.rejects(new Cloud(api).account(id))
})

test('account writes verify readback and preserve independent concurrent registrations', async () => {
  const api = new Fake(),
    a = new Cloud(api),
    b = new Cloud(api)
  const first = { scope: hash('a'), revision: 0, on: true }
  const second = { scope: hash('b'), revision: 0, on: false }
  const x = hash('x'),
    y = hash('y')
  await a.open()
  await Promise.all([a.account(x, first), b.account(y, second)])
  assert.deepEqual(await b.account(x), { binding: { ...first, revision: 1 }, legacy: false })
  assert.deepEqual(await a.account(y), { binding: { ...second, revision: 1 }, legacy: false })
  api.updateNoteIfUsnMatches = async () => ({ updated: true })
  await assert.rejects(a.account(y, { ...second, revision: 1, on: true }), /回读/)
})

test('new account provisions a private v3 index, and missing or replaced indexes fail closed', async () => {
  const api = new Fake(),
    id = hash('a'),
    cloud = new Cloud(api)
  api.books = []
  const request = { scope: hash('legacy-profile'), revision: 0, on: true }
  assert.deepEqual(await cloud.account(id, request), {
    binding: { ...request, revision: 1 },
    legacy: false,
  })
  assert.equal(api.books.length, 1)
  assert.equal(api.notes.size, 1)
  const root = api.notes.get('1')
  const r = unpack(root.content)
  assert.equal(r.version, 3)
  assert.equal(JSON.stringify(r).includes('legacy-profile'), false)
  api.books[0].published = true
  await assert.rejects(cloud.account(id), /私有/)
  api.books[0].published = false
  api.notes.clear()
  await assert.rejects(cloud.account(hash('b'), request), /缺失/)
  assert.equal(api.notes.size, 0)
  api.notes.set('2', { ...root, guid: '2' })
  await assert.rejects(cloud.account(id), /核对/)
  api.books = []
  await assert.rejects(cloud.account(id), /未找到/)
  await assert.rejects(cloud.account(hash('b'), request), /未找到/)
  assert.equal(api.books.length, 0)
})

test('Google v2 account upgrade races an existing writer without losing aliases or new entries', async () => {
  const api = new Fake(),
    scope = hash('scope')
  const a = new Cloud(api, 'google-ai-mode-sessions')
  const q = new Queue(':memory:', scope, 'google-ai-mode')
  const b = receiver(api, q, 'google-ai-mode-sessions')
  const zip: Snapshot = {
    ...msg('answer'),
    site: 'google-ai-mode',
    sid: 'gt-' + hash('history'),
    source: 'zip',
    googleState: hash('old'),
    googleTime: 1797403000,
  }
  const web = { ...zip, sid: 'g-old', source: 'web' as const }
  const key = (s: Snapshot) => keyFor(scope, s)
  const old = await b.sync(key(zip), zip, () => undefined)
  await b.sync(key(web), web, () => undefined)
  const root = api.notes.get(b.index)
  assert.equal(unpack(root.content).version, 2)
  const next = { ...web, sid: 'g-next', googleState: hash('new'), googleTime: 1797403001 }
  const id = hash('login')
  const [, written] = await Promise.all([
    a.account(id, { scope, on: true, revision: 0 }),
    b.sync(key(next), next, () => undefined),
  ])
  assert.equal(unpack(root.content).version, 3)
  assert.equal((await a.account(id)).legacy, true)
  assert.equal((await b.inspect(key(web), web)).guid, old.guid)
  assert.equal((await b.inspect(key(next), next)).guid, written.guid)
  assert.equal(api.notes.size, 3)
  q.db.close()
})

test('inspection proves the visible text, range and resource bytes without writing', async () => {
  const api = new Fake(),
    cloud = new Cloud(api),
    s = msg('answer')
  const k = keyFor('scope', s),
    bytes = Buffer.from('contents')
  s.messages[0].files.push({ name: 'test.pdf', sha: hash(bytes) })
  const { guid } = await cloud.sync(k, s, () => bytes)
  const note = api.notes.get(guid),
    initial = structuredClone(api.notes)
  const inspect = (snapshot: Snapshot) => cloud.inspect(k, snapshot)
  assert.deepEqual(await inspect(s), { guid, n: 1, status: '已同步' })
  const next = { ...s, messages: [...s.messages, ...msg('more').messages] }
  assert.deepEqual(await inspect(next), { guid, n: 1, status: '有新增内容' })
  assert.equal((await inspect({ ...s, partial: true })).status, '已备份已加载部分')
  assert.equal((await inspect(msg('different'))).status, '待核对')
  assert.equal((await inspect({ ...s, sid: 'elsewhere' })).status, '待核对')
  const changed = structuredClone(s)
  changed.messages[0].files[0].sha = hash('different')
  assert.equal((await inspect(changed)).status, '正文已备份，附件不全')
  assert.deepEqual(structuredClone(api.notes), initial)
  await cloud.sync(k, next, () => bytes)
  assert.equal((await inspect(s)).status, '已备份已加载部分')
  assert.equal((await inspect({ ...msg('more'), partial: true })).status, '已备份已加载部分')
  note.resources[0].data.body[0] ^= 1
  assert.equal((await inspect(next)).status, '正文已备份，附件不全')
  note.content += 'external'
  assert.equal((await inspect(next)).status, '待核对')
  api.getNote = async () => {
    throw Error('offline')
  }
  assert.equal((await inspect(next)).status, '待核对')
})

test('v3 retains v1 Takeout alias migration, read-only inspection and bulk sync', async () => {
  const api = new Fake(),
    q = new Queue(':memory:', hash('google'), 'google-ai-mode')
  const cloud = receiver(api, q, 'google-ai-mode-sessions')
  const web: Snapshot = {
    ...msg('text'),
    site: 'google-ai-mode',
    sid: 'g-old',
    googleTime: 1797403000,
  }
  const zip: Snapshot = {
    ...web,
    sid: 'gt-' + hash('zip'),
    source: 'zip',
    googleState: hash('state'),
  }
  const key = (s: Snapshot) => keyFor(q.scope, s)
  const old = await cloud.sync(key(web), web, () => undefined)
  const root = api.notes.get(cloud.index),
    r = unpack(root.content)
  delete r.entries[key(web)].google
  root.content = wrap('index', r)
  const id = hash('google-user')
  await cloud.account(id, { scope: q.scope, revision: 0, on: true })
  const before = root.content
  const read = api.getNote.bind(api),
    reads: string[] = []
  api.getNote = async (guid) => {
    reads.push(guid)
    return read(guid)
  }
  assert.equal((await cloud.inspect(key(zip), zip)).status, '待核对')
  assert.deepEqual(reads, [cloud.index])
  assert.equal(root.content, before)
  assert.equal((await cloud.sync(key(zip), zip, () => undefined)).guid, old.guid)
  assert.equal((await cloud.inspect(key(zip), zip)).guid, old.guid)
  const next = {
    ...zip,
    sid: 'gt-' + hash('second'),
    googleState: hash('other'),
    googleTime: 1797403001,
  }
  assert.equal((await cloud.bulk([{ key: key(next), s: next }]))?.done.size, 1)
  const alias = { ...web, sid: 'g-new', googleTime: next.googleTime }
  assert.equal((await cloud.inspect(key(alias), alias)).status, '已同步')
  assert.equal(
    (await cloud.inspect(key(alias), { ...alias, messages: msg('conflict').messages })).status,
    '待核对',
  )
  assert.equal(unpack(root.content).version, 3)
  assert.equal((await cloud.account(id)).binding?.scope, q.scope)
  assert.equal(api.notes.size, 3)
  q.db.close()
})
