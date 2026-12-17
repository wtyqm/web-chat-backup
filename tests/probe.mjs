// Creates one synthetic canary only when explicitly requested.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
const req = createRequire(import.meta.url)
const { Types } = req('evernote'),
  { NoteStoreClient } = req('evernote/lib/stores')
const token = fs.readFileSync(os.homedir() + '/.config/yinxiang-skill/token', 'utf8').trim()
const shard = token.match(/S=([a-z0-9_-]+):/i)?.[1]
const api = new NoteStoreClient({ token, url: 'https://app.yinxiang.com/shard/' + shard + '/notestore' })
function enml(s) {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd">\n<en-note><div>' +
    s +
    '</div></en-note>'
  )
}
async function run() {
  const name = 'WebChatBackup-QA',
    title = '[WebChatBackup] P0 同步验证 20261216'
  let book = (await api.listNotebooks()).find((b) => b.name === name)
  console.log(
    'authorized',
    !!shard,
    'test book exists',
    !!book,
    'CAS method',
    typeof api.updateNoteIfUsnMatches,
  )
  if (!process.argv.includes('--write')) return
  book ||= await api.createNotebook(new Types.Notebook({ name }))
  if (book.sharedNotebooks?.length || book.published) throw Error('not private')
  const { NoteStore } = req('evernote')
  const find = async () =>
    (
      await api.findNotesMetadata(
        new NoteStore.NoteFilter({ notebookGuid: book.guid }),
        0,
        100,
        new NoteStore.NotesMetadataResultSpec({ includeTitle: true }),
      )
    ).notes.filter((n) => n.title === title)
  let notes = await find()
  if (notes.length > 1) throw Error('ambiguous')
  let n =
    notes[0] ||
    (await api.createNote(
      new Types.Note({ title, content: enml('WebChatBackup P0 v1'), notebookGuid: book.guid }),
    ))
  const prior = await api.getNote(n.guid, true, false, false, false)
  if (!prior.content.includes('WebChatBackup P0 v')) throw Error('unexpected')
  const cas = (v) =>
    api.updateNoteIfUsnMatches(
      new Types.Note({
        guid: n.guid,
        updateSequenceNum: prior.updateSequenceNum,
        title,
        content: enml('WebChatBackup P0 v' + v),
      }),
    )
  let a = await cas('2'),
    b = await cas('3')
  const now = await api.getNote(n.guid, true, false, false, false)
  console.log(
    'updated',
    a.updated,
    'stale',
    b.updated,
    'readback',
    now.content.includes('P0 v2'),
    'count',
    (await find()).length,
    'exactEnml',
    now.content === enml('WebChatBackup P0 v2'),
  )
}
run().catch((e) => {
  console.log('probe failed', e.constructor.name, e.errorCode, e.code, e.type, e.parameter?.slice(0, 35))
  process.exitCode = 1
})
