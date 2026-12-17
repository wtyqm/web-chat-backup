import test from 'node:test'
import assert from 'node:assert/strict'
import { check, type Snapshot } from '../contracts/model.ts'
import { merge, keyFor } from '../receiver/merge.ts'
import { Queue } from '../receiver/storage.ts'
const sample: Snapshot = {
  site: 'google-ai-mode',
  source: 'web',
  sid: 'g-test001',
  title: 'hello',
  messages: [
    { role: 'user', text: 'q', files: [] },
    { role: 'assistant', text: '42', files: [] },
  ],
}
test('Google contract, account and site isolation, queries alone cannot be synced', () => {
  assert.equal(check(sample), sample)
  assert.throws(() => check({ ...sample, messages: sample.messages.slice(0, 1) }))
  assert.throws(() => check({ ...sample, source: 'zip' }))
  assert.notEqual(keyFor('u', sample), keyFor('u', { ...sample, site: 'deepseek' }))
  const q = new Queue(':memory:', 'u', 'google-ai-mode')
  q.insert(sample, new Map())
  assert.ok(q.status(sample.sid).waiting)
  assert.throws(() => q.insert({ ...sample, site: 'deepseek' }, new Map()))
  q.db.close()
})
test('short page and repeated questions cannot replace a complete Google thread', () => {
  const full = { ...sample, messages: [...sample.messages, ...sample.messages] }
  assert.equal(merge(full, { ...sample, action: Date.now(), partial: true }).messages.length, 4)
  assert.throws(() =>
    merge(full, {
      ...sample,
      messages: [sample.messages[0], { ...sample.messages[1], text: 'x' }],
      action: Date.now(),
    }),
  )
})
test('DOM thread identity survives URL rotation, skips search, ambiguous and empty identities', async () => {
  const { identify, isMode } = await import('../extension/sites/google-ai-mode/identity.ts')
  const base = 'https://www.google.com/search?udm=50'
  assert.equal(isMode(base), true)
  for (const u of [
    base.replace('50', '2'),
    base.replace('www', 'evil'),
    base.replace('search', 'maps'),
    base.replace('udm', 'q'),
  ])
    assert.equal(isMode(u), false)
  const id = await identify(['thread-1234', 'thread-1234'])
  assert.ok(id)
  assert.notEqual(id, await identify(['thread-1235']))
  assert.equal(await identify(['thread-1234', 'thread-1235']), undefined)
  assert.equal(await identify([]), undefined)
})

test('Google repair requires the corrupted prompt and same complete answer', () => {
  const old: Snapshot = {
    ...sample,
    messages: [
      { ...sample.messages[0], text: 'q AI Mode reply for q42' },
      {
        ...sample.messages[1],
        text: '42\n\nAI can make mistakes, so double-check responses\n\nCopied to clipboardFailed to copy to clipboard. Try again later.',
      },
    ],
  }
  assert.deepEqual(merge(old, sample).messages, sample.messages)
  assert.throws(() =>
    merge(old, { ...sample, messages: [sample.messages[0], { ...sample.messages[1], text: '43' }] }),
  )
})
test('history accessibility echo and timestamp normalize only when repeated exactly', async () => {
  const { cleanPrompt } = await import('../contracts/google.ts')
  assert.equal(cleanPrompt('You said: 17+25 等于几17+25 等于几6:09 PM'), '17+25 等于几')
  assert.equal(cleanPrompt('You said: hellohelloDecember 15, 2026'), 'hello')
  assert.equal(cleanPrompt('You said: test2test22026年12月15日'), 'test2')
  assert.equal(cleanPrompt('You said: hello there'), 'You said: hello there')
  assert.equal(cleanPrompt('You said: abcabcYesterday'), 'You said: abcabcYesterday')
  assert.equal(cleanPrompt('You said: qxq6:09 PM'), 'You said: qxq6:09 PM')
  const stale = {
    ...sample,
    messages: [{ ...sample.messages[0], text: 'You said: qq6:09 PM' }, sample.messages[1]],
  }
  assert.deepEqual(merge(sample, stale).messages, sample.messages)
})
test('digit at the end of a question is not part of the timestamp after history reload', async () => {
  const { cleanPrompt } = await import('../contracts/google.ts')
  assert.equal(cleanPrompt('You said: 再加 8再加 86:28 PM'), '再加 8')
  assert.equal(cleanPrompt('You said: 再除以 5再除以 512:28 PM'), '再除以 5')
  assert.equal(cleanPrompt('You said: 12126:28 PM'), '12')
})

test('Google operators, underscores and link targets cannot be silently rewritten on append', () => {
  for (const [x, y] of [
    ['x > 0', 'x 0'],
    ['a_b', 'ab'],
    ['[site](https://a.test)', '[site](https://b.test)'],
  ]) {
    const prefix = { ...sample, messages: [sample.messages[0], { ...sample.messages[1], text: x }] }
    const next = {
      ...sample,
      messages: [sample.messages[0], { ...sample.messages[1], text: y }, ...sample.messages],
    }
    assert.throws(() => merge(prefix, next))
  }
})
