import test from 'node:test'
import assert from 'node:assert/strict'
import { check, type Snapshot } from '../contracts/model.ts'
import { hash, keyFor, merge } from '../receiver/merge.ts'
import { Queue } from '../receiver/storage.ts'
import { Cloud } from '../receiver/yinxiang/cloud.ts'
import { unpack } from '../receiver/yinxiang/format.ts'
import { googleTarget } from '../receiver/yinxiang/notebook.ts'
import { Fake } from './fake.ts'
import { readThumbnail } from '../receiver/bridge.ts'
import { thumbnail } from '../contracts/google.ts'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFoQAAAAASUVORK5CYII=',
  'base64',
)
const sha = hash(png)
const ref = { name: '配图-1.png', mime: 'image/png', size: png.length, sha }
function thread(answer: string, image = false): Snapshot {
  return {
    site: 'google-ai-mode',
    sid: 'g-photos',
    title: 'question',
    source: 'web',
    googleTime: 1797403626,
    messages: [
      { role: 'user', text: 'question', files: [] },
      { role: 'assistant', text: answer, files: image ? [{ ...ref }] : [] },
    ],
  }
}
const old = '正文\n\nMap data ©2026 Google[条款](https://example.com/)\n\n尾段'
const loaded = old
  .replace('Map data', 'Something went wrong.\n\nMap data')
  .replace('尾段', '\\[图片\\]\n\n'.repeat(6) + '尾段')

test('Google late map and gallery keep the exact original text and allow later turns', () => {
  const s = thread(old)
  const next = thread(loaded, true)
  next.messages.push(...thread('more').messages)
  const merged = merge(s, next)
  assert.equal(merged.messages.length, 4)
  assert.equal(merged.messages[1].text, old)
  assert.equal(merged.messages[1].files[0].sha, sha)
  assert.throws(() => merge(s, thread(loaded.replace('正文', '改过'))))
  assert.throws(() => merge(s, thread(loaded.replace('.com/', '.org/'))))
  assert.throws(() => merge(thread('正文'), thread('正文\n\nSomething went wrong.')))
})

test('Google web queue accepts only verified image bytes and no Takeout upload', () => {
  const q = new Queue(':memory:', 'u', 'google-ai-mode')
  const s = thread('photo', true)
  assert.throws(() => q.insert(s, new Map()))
  const fake = Buffer.alloc(png.length)
  const bad = thread('photo', true)
  bad.messages[1].files[0].sha = hash(fake)
  assert.throws(() => q.insert(bad, new Map([[hash(fake), fake]])))
  const zip = { ...s, source: 'zip' as const, sid: 'gt-' + hash('zip'), googleState: hash('s') }
  assert.throws(() => q.insert(zip, new Map([[sha, png]])))
  assert.throws(() => check(threadWithBadMime()))
  function threadWithBadMime() {
    const invalid = thread('test', true)
    invalid.messages[1].files[0].mime = 'text/html'
    return invalid
  }
  q.insert(s, new Map([[sha, png]]))
  assert.deepEqual(q.blob(q.claim()!.s.messages[1].files[0].sha!), png)
  q.db.close()
})

test('Google supplements the same note, keeps pictures on replay, partial load and follow-up', async () => {
  for (const zipFirst of [false, true]) {
    const q = new Queue(':memory:', 'u', 'google-ai-mode')
    const api = new Fake()
    api.max = 100000
    const c = new Cloud(api, googleTarget, undefined, q)
    const sync = (s: Snapshot) => c.sync(keyFor(q.scope, s), s, () => png)
    const zip = {
      ...thread(old),
      source: 'zip' as const,
      sid: 'gt-' + hash('zip'),
      googleState: hash('s'),
    }
    const { guid } = await sync(zipFirst ? zip : thread(old))
    assert.equal((await sync(thread(loaded))).status, '正文已备份，附件不全')
    const incoming = thread(loaded, true)
    const added = await sync(incoming)
    assert.equal(added.guid, guid)
    assert.equal(added.status, '已同步')
    const note = api.notes.get(guid)
    assert.equal(note.resources.length, 1)
    assert.match(note.content, /<en-media type="image\/png" hash="[a-f0-9]{32}"\/>/)
    assert.equal(note.resources[0].attributes.attachment, false)
    assert.deepEqual(Buffer.from(note.resources[0].data.body), png)
    assert.equal((await sync(incoming)).change, 'skipped')
    const longer = thread(old)
    longer.messages.push(...thread('second').messages)
    await sync(longer)
    await sync(zip)
    assert.equal(note.resources.length, 1)
    assert.equal(unpack(note.content).s.messages.length, 4)
    assert.equal(unpack(note.content).s.messages[1].text, old)
    assert.equal((await sync({ ...incoming, partial: true })).status, '已备份已加载部分')
    q.db.close()
  }
})

test('Google thumbnail fallback is bounded, anonymous and restricted to image hosts', async (t) => {
  const url = 'https://encrypted-tbn0.gstatic.com/images?q=test'
  const request = t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    return new Response(png, { headers: { 'content-type': 'image/png' } })
  })
  for (const bad of [
    url.replace('https:', 'http:'),
    url.replace('images', 'other'),
    url.replace('.com/', '.com.evil.test/'),
    'https://lh3.googleusercontent.com@localhost/test',
    'https://lh5.googleusercontent.com:444/test',
    'file:///test',
  ]) {
    assert.equal(thumbnail(bad), false)
    assert.deepEqual(await readThumbnail(bad), {})
  }
  assert.equal(request.mock.callCount(), 0)
  assert.equal((await readThumbnail(url)).image, 'data:image/png;base64,' + png.toString('base64'))
  request.mock.mockImplementation(
    async () => new Response(Buffer.alloc(720000), { headers: { 'content-type': 'image/jpeg' } }),
  )
  assert.deepEqual(await readThumbnail(url), {})
  request.mock.mockImplementation(
    async () => new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }),
  )
  assert.deepEqual(await readThumbnail(url), {})
})

test('Google missing photo is repaired once and ambiguous partial photos are rejected', () => {
  const missing = thread('gallery')
  missing.messages[1].files.push({ id: '配图-1', name: '配图-1', reason: '未读取图片' })
  const ok = thread('gallery', true)
  ok.messages[1].files[0].id = '配图-1'
  const fixed = merge(missing, ok)
  assert.deepEqual(fixed.messages[1].files, ok.messages[1].files)
  assert.deepEqual(merge(fixed, missing).messages, fixed.messages)
  const repeated = { ...missing, messages: [...missing.messages, ...missing.messages] }
  assert.throws(() => merge(repeated, { ...ok, partial: true }), /不唯一/)
})
