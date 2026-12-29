import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { candidates, extract, collect } from './source.mjs'
import { T3Cloud } from './cloud.mjs'
import { unpack } from '../receiver/yinxiang/format.ts'
import { hash } from '../receiver/merge.ts'
import fs from 'node:fs'
import path from 'node:path'

test('mixed thread: route by actual driver, ignore failed/automated turns and progress', () => {
  const d = new DatabaseSync(':memory:')
  d.exec(`create table orchestration_v2_projection_threads(thread_id,deleted_at);
 insert into orchestration_v2_projection_threads values('thread',null);
 create table orchestration_v2_projection_runs(thread_id,run_id,provider_thread_id,ordinal,provider_instance_id,completed_at,payload_json,status);
 create table orchestration_v2_projection_provider_threads(thread_id,provider_thread_id,provider_instance_id,driver);
 create table orchestration_v2_projection_nodes(node_id,root_node_id);
 create table orchestration_v2_projection_messages(message_id,thread_id,role,payload_json,streaming);
 create table orchestration_v2_projection_turn_items(run_id,thread_id,node_id,type,status,ordinal,payload_json);`)
  for (const [i, driver] of ['codex', 'acpRegistry', 'claudeAgent', 'other', 'other', 'other'].entries()) {
    d.prepare("insert into orchestration_v2_projection_provider_threads values('thread',?,'custom',?)").run(
      i,
      driver,
    )
    d.prepare("insert into orchestration_v2_projection_runs values('thread',?,?,?,'custom','2026',?,?)").run(
      i,
      i,
      i,
      JSON.stringify({ userMessageId: 'u' + i, rootNodeId: i }),
      i === 3 ? 'failed' : 'completed',
    )
    d.prepare('insert into orchestration_v2_projection_nodes values(?,?)').run(i, i)
    for (const [j, phase] of ['question', 'commentary', null, 'final_answer'].entries()) {
      const id = ['u', 'p', 'a', 'b'][j] + i,
        role = j ? 'assistant' : 'user'
      d.prepare("insert into orchestration_v2_projection_messages values(?,'thread',?,?,0)").run(
        id,
        role,
        JSON.stringify({
          id,
          role,
          text: id,
          creationSource: 'web',
          senderThreadId: i === 4 ? 'other' : null,
          scheduledTaskId: i === 5 ? 'task' : null,
        }),
      )
      d.prepare(
        "insert into orchestration_v2_projection_turn_items values(?,'thread',?,?,'completed',?,?)",
      ).run(i, i, role + '_message', j, JSON.stringify({ phase, messageId: id }))
    }
  }
  assert.deepEqual(
    candidates(d, '').map((r) => r.rid),
    [1, 2],
  )
  assert.equal(candidates(d, '2027').length, 0)
  assert.deepEqual(
    extract(d, candidates(d, '')[0]).messages.map((m) => m.text),
    ['u1', 'a1', 'b1'],
  )
  d.close()
})
test('private notebook, replay after lost reply, concurrent change, no external files', async () => {
  let note,
    creates = 0
  const api = {
    limits: async () => ({}),
    listNotebooks: async () => [{ guid: 'book', name: 't3-sessions' }],
    findNotesMetadata: async () => ({ totalNotes: note ? 1 : 0, notes: note ? [note] : [] }),
    createNote: async (n) => {
      creates++
      note = { ...n, guid: 'g' }
      throw Error('lost')
    },
    getNote: async () => note,
    updateNoteIfUsnMatches: async (n) => {
      note = { ...note, content: n.content, resources: n.resources }
      return { updated: true }
    },
  }
  const cloud = new T3Cloud(api)
  await cloud.ready()
  fs.mkdirSync('.codex_tmp/t3-tests', { recursive: true })
  const root = fs.mkdtempSync(path.resolve('.codex_tmp/t3-tests/media-'))
  try {
    fs.mkdirSync(path.join(root, 'userdata', 'attachments'), { recursive: true })
    fs.writeFileSync(path.join(root, 'userdata', 'attachments', 't-f.png'), 'test')
    const turn = {
      rid: 'one',
      ordinal: 1,
      provider: 'mock',
      messages: [
        {
          role: 'user',
          text: '<Hello>',
          attachments: [
            { name: 'a.png', id: 't-f' },
            { name: 'no.png', id: 't-../../bad' },
          ],
        },
        { role: 'assistant', text: '**hi** ![pic](C:/private.png)', attachments: [] },
      ],
    }
    const bodies = collect(root, 't', turn)
    assert.equal(bodies.size, 1)
    assert.equal(bodies.has(hash(Buffer.from('test'))), true)
    await assert.rejects(cloud.save('key', turn, bodies, { reserve() {} }), /lost/)
    assert.equal(await cloud.save('key', turn, bodies, { creating: true }), 'g')
    assert.match(note.content, /&lt;Hello&gt;/)
    assert.match(note.content, /<strong>hi/)
    assert.equal(creates, 1)
    await cloud.save('key', { ...turn, rid: 'two', ordinal: 2 }, bodies, { guid: 'g' })
    assert.equal(unpack(note.content).turns.length, 2)
    note.content = note.content.replace('Hello', 'Modified')
    await assert.rejects(cloud.save('key', turn, bodies, { guid: 'g' }))
    api.listNotebooks = async () => [{ guid: 'book', name: 't3-sessions', published: true }]
    await assert.rejects(cloud.ready())
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})
