import Evernote from 'evernote'
import { Cloud } from '../receiver/yinxiang/cloud.ts'
import { assertPrivate } from '../receiver/yinxiang/notebook.ts'
import { markdown, xml, wrap, unpack, mime } from '../receiver/yinxiang/format.ts'
import { hash } from '../receiver/merge.ts'
const { Types } = Evernote
const name = 't3-sessions'
function render(state, media) {
  let html = '<div>T3 Code · 非 Codex 对话</div>'
  for (const t of state.turns) {
    html += '<hr/><div>' + xml([t.at, t.provider, t.model].filter(Boolean).join(' · ')) + '</div>'
    for (const m of t.messages) {
      html +=
        m.role === 'user'
          ? '<h3>提问</h3><div>' + xml(m.text).replaceAll('\n', '<br/>') + '</div>'
          : '<h3>回答</h3>' + markdown(m.text)
      for (const f of m.files) {
        const resource = media.get(f.sha)
        html +=
          '<div>' +
          xml(f.label) +
          (resource
            ? ' <en-media type="' +
              xml(resource.mime) +
              '" hash="' +
              Buffer.from(resource.data.bodyHash).toString('hex') +
              '"/>'
            : '（未取得原件）') +
          '</div>'
      }
    }
  }
  return wrap(html, state)
}
export class T3Cloud extends Cloud {
  async ready(pin) {
    const limits = await this.api.limits()
    this.limit = Math.min(this.limit, limits?.noteSizeMax || this.limit)
    this.fileLimit = Math.min(this.fileLimit, limits?.resourceSizeMax || this.fileLimit)
    this.countLimit = Math.min(this.countLimit, limits?.noteResourceCountMax || this.countLimit)
    const books = (await this.api.listNotebooks()).filter((x) => x.name === name)
    if (books.length > 1 || (pin && books[0]?.guid !== pin)) throw Error('book-mismatch')
    const b = books[0] || (await this.api.createNotebook(new Types.Notebook({ name, stack: 'ai-sessions' })))
    assertPrivate(b)
    this.book = b.guid
  }
  async save(key, turn, bodies, pin) {
    const suffix = ' · ' + key
    let guid = pin.guid
    if (!guid) {
      const found = (await this.list()).filter((n) => n.title.endsWith(suffix))
      if (found.length > 1 || (!found.length && pin.creating)) throw Error('creation-unconfirmed')
      guid = found[0]?.guid
    }
    const note = guid ? await this.read(guid, true) : null
    const state = note ? unpack(note.content) : { site: 't3', key, turns: [] }
    if (state.site !== 't3' || state.key !== key || !Array.isArray(state.turns)) throw Error('wrong-thread')
    const existing = state.turns.find((x) => x.rid === turn.rid)
    if (!existing) state.turns.push(turn)
    state.turns.sort((a, b) => a.ordinal - b.ordinal)
    const media = new Map()
    for (const r of note?.resources || []) media.set(hash(Buffer.from(r.data.body)), r)
    const used = new Set()
    for (const t of state.turns)
      for (const m of t.messages)
        for (const f of m.files) {
          if (!f.sha) continue
          used.add(f.sha)
          if (media.has(f.sha)) continue
          const body = bodies.get(f.sha)
          if (!body || hash(body) !== f.sha || body.length > this.fileLimit) throw Error('missing-media')
          media.set(
            f.sha,
            new Types.Resource({
              mime: mime('file' + f.ext),
              data: new Types.Data({
                body,
                size: body.length,
                bodyHash: Buffer.from(hash(body, 'md5'), 'hex'),
              }),
              attributes: new Types.ResourceAttributes({ fileName: f.sha.slice(0, 16) + f.ext }),
            }),
          )
        }
    if (media.size !== used.size) throw Error('unexpected-media')
    const content = render(state, media),
      resources = [...media.values()]
    if (
      resources.length > this.countLimit ||
      Buffer.byteLength(content) + resources.reduce((n, r) => n + r.data.size, 0) > this.limit
    )
      throw Error('note-limit')
    const title =
      note?.title ||
      'T3-' +
        (state.turns[0].messages
          .find((m) => m.role === 'user')
          ?.text.replace(/[\x00-\x1f\x7f\ufffe\uffff]/g, ' ')
          .slice(0, 70)
          .replace(/[\uD800-\uDBFF]$/, '')
          .trim() || turn.provider) +
        suffix
    if (!note) {
      pin.reserve()
      guid = (
        await this.api.createNote(new Types.Note({ title, notebookGuid: this.book, content, resources }))
      ).guid
    } else if (!existing && !(await this.cas(note, content, { resources }))) throw Error('note-conflict')
    const actual = await this.read(guid, true)
    if (
      actual.content !== (existing ? note.content : content) ||
      actual.title !== title ||
      (actual.resources || []).length !== used.size
    )
      throw Error('verification-failed')
    for (const r of actual.resources || [])
      if (!used.delete(hash(Buffer.from(r.data.body)))) throw Error('resource-mismatch')
    return guid
  }
}
