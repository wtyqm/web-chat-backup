import test from 'node:test'
import assert from 'node:assert/strict'
import { merge, keyFor, hash } from '../receiver/merge.ts'
import { parseSession } from '../receiver/imports/deepseek/zip.ts'
import { Queue } from '../receiver/storage.ts'
import { render, unpack } from '../receiver/yinxiang/format.ts'
import type { Snapshot, Message } from '../contracts/model.ts'
const snap = (texts: string[], ts?: number): Snapshot => ({
  sid: 'qa-sample',
  title: 'test',
  site: 'deepseek',
  source: 'web',
  action: ts,
  messages: texts.map((text, i): Message => ({ text, role: i % 2 ? 'assistant' : 'user', files: [] })),
})
test('account separation', () => assert.notEqual(keyFor('a', snap([])), keyFor('b', snap([]))))
test('eight rounds both ingestion orders', () => {
  const a = snap(Array.from({ length: 16 }, (_, i) => String(i)))
  const b = snap(a.messages.slice(10).map((m) => m.text))
  b.partial = true
  for (const s of [merge(a, b), merge(b, a)])
    assert.deepEqual(
      s.messages.map((m) => m.text),
      a.messages.map((m) => m.text),
    )
})
test('late replay, manual switch and stale import', () => {
  const a = snap(['q', 'a', 'q2', 'b'], 1),
    b = snap(['q', 'x'], 2)
  assert.deepEqual(
    merge(a, b).messages.map((m) => m.text),
    ['q', 'x'],
  )
  assert.equal(merge(b, a).messages.length, 2)
  assert.equal(merge(b, { ...a, action: 3 }).messages.length, 4)
  assert.equal(merge(b, { ...a, source: 'zip', action: undefined }).messages[1].text, 'x')
})
test('archive preserves current branch only, ignores thought and invalid cycles', () => {
  const node = (id: number, parent_id: number | null) => ({
    id,
    parent_id,
    role: id === 1 ? 'USER' : 'ASSISTANT',
    status: 'FINISHED',
    fragments: [
      { type: 'THINK', content: 'ignored' },
      { type: 'RESPONSE', content: String(id) },
    ],
  })
  const s = { id: 'session', current_message_id: 2, messages: [node(1, null), node(2, 1), node(3, 1)] }
  assert.deepEqual(
    parseSession(s).messages.map((m) => m.text),
    ['1', '2'],
  )
  assert.throws(() => parseSession({ ...s, messages: [node(2, 2)] }))
})
test('cloud file survives metadata-only import', () => {
  const a = snap(['q', 'a']),
    b = structuredClone(a)
  a.messages[0].files = [{ name: 'a.pdf', sha: 'b'.repeat(64) }]
  b.messages[0].files = [{ name: 'a.pdf' }]
  assert.equal(merge(a, b).messages[0].files[0].sha, 'b'.repeat(64))
})
test('chunk retry and lost ack do not duplicate', () => {
  const q = new Queue(':memory:', 'test')
  const bytes = Buffer.from(JSON.stringify({ snapshot: snap(['q', 'a']) })),
    id = '1234567890'
  q.part(id, 0, bytes.toString('base64'))
  assert.throws(() => q.commit(id, 2, hash(bytes)))
  q.commit(id, 1, hash(bytes))
  q.commit(id, 1, hash(bytes))
  assert.equal(q.status().pending, 1)
  const j = q.claim()!
  assert.ok(j)
  assert.equal(q.claim(), undefined)
  q.finish(j)
  assert.equal(q.status().pending, 1)
  q.db.exec('UPDATE jobs SET due=0')
  const retry = q.claim()!
  assert.notEqual(j.lease, retry.lease)
  q.finish(retry, { status: 'ok', guid: 'abc', n: 1 })
  assert.equal(q.status().pending, 0)
  q.db.close()
})
test('safe markdown, readback and tamper detection', () => {
  const s = snap(['q', '<script>x()</script>\n\n[x](javascript:alert(1))\n\n|a|b|\n|--|--|\n|x|y|'])
  const str = render(s, 'k')
  assert.doesNotMatch(str, /<script|href="javascript:/)
  assert.match(str, /<table/)
  assert.equal(unpack(str).s.sid, s.sid)
  assert.throws(() => unpack(str.replace('提问', '改写')))
})
