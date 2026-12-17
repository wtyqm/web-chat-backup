import { Cloud, connect } from '../receiver/yinxiang/cloud.ts'
import { keyFor, hash } from '../receiver/merge.ts'
import fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import type { Snapshot } from '../contracts/model.ts'
import { unpack } from '../receiver/yinxiang/format.ts'
if (process.argv[2] !== '--write-test-book') throw Error('explicit test opt-in required')
const token = fs.readFileSync(os.homedir() + '/.config/yinxiang-skill/token', 'utf8').trim()
const a = new Cloud(connect(token), 'WebChatBackup-QA'),
  b = new Cloud(connect(token), 'WebChatBackup-QA')
const s: Snapshot = {
  site: 'deepseek',
  source: 'web',
  sid: 'qa-multi-20261216',
  title: '多机同步验证（合成数据）',
  messages: [],
}
const k = keyFor('demo', s)
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2iGAAAAAASUVORK5CYII=',
  'base64',
)
const pdf = Buffer.from('%PDF-1.4\n%Synthetic file for binary integrity tests\n%%EOF')
const blob = (h: string) => (h === hash(png) ? png : pdf)
const add = (n: number) =>
  s.messages.push(
    {
      role: 'user',
      text: '测试 ' + n,
      files:
        n === 1
          ? [
              { sha: hash(png), name: 'test.png' },
              { sha: hash(pdf), name: 'test.pdf' },
            ]
          : [],
    },
    {
      role: 'assistant',
      text: '**答复** ' + n + '\n\n|A|B|\n|---|---|\n|1|2|\n\n```js\nx < 3\n```',
      files: [],
    },
  )
try {
  for (let i = 1; i <= 5; i++) add(i)
  await a.open()
  await b.open()
  console.log('open')
  const first = await Promise.all([a.sync(k, s, blob), b.sync(k, s, blob)])
  assert.equal(first[0].guid, first[1].guid)
  console.log(
    'parallel',
    first.map((o) => o.change),
  )
  const old = structuredClone(s)
  for (let i = 6; i <= 8; i++) add(i)
  s.action = Date.now()
  assert.equal((await b.sync(k, s, blob)).n, 8)
  const final = await a.sync(k, old, blob)
  const note = await a.read(final.guid, true)
  const count = (await a.list()).filter((x) => x.title.startsWith('DS-多机同步验证')).length
  console.log(
    'final',
    final.n,
    final.status,
    'resources',
    note.resources?.length,
    'copies',
    count,
    'messages',
    unpack(note.content).s.messages.length,
  )
  assert.equal(count, 1)
  assert.equal(final.n, 8)
  assert.equal(note.resources.length, 2)
} catch (e: any) {
  console.error(
    e.constructor.name,
    e.errorCode,
    e.code,
    e.parameter,
    /^[\u4e00-\u9fff]/.test(e.message) ? e.message : 'failed',
    e.stack?.split('\n').slice(1, 3),
  )
  process.exitCode = 1
}
