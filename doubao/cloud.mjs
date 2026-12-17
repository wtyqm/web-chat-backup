import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import Evernote from 'evernote'
import { Cloud, connect } from '../receiver/yinxiang/cloud.ts'
import { assertPrivate } from '../receiver/yinxiang/notebook.ts'
import { xml, wrap, unpack } from '../receiver/yinxiang/format.ts'
import { hash } from '../receiver/merge.ts'
const { Types } = Evernote
const bookName = 'doubao-sessions',
  indexTitle = 'WebChatBackup · 豆包同步索引（请勿编辑）'
const registry = (entries) =>
  wrap('<div>豆包 · 设备共用索引，已登记 ' + Object.keys(entries).length + ' 个会话。请勿编辑。</div>', {
    version: 1,
    site: 'doubao',
    entries,
  })
export function authorize() {
  const dir = path.join(process.env.LOCALAPPDATA, 'WebChatBackup/data')
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8').replace(/^\ufeff/, ''))
  if (cfg.profile === 'webchat-qa') throw Error('test-account')
  const token = execFileSync(
    path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop';$s=Get-Content -Raw -LiteralPath (Join-Path $env:LOCALAPPDATA 'WebChatBackup/data/auth.dpapi') | ConvertTo-SecureString;[Net.NetworkCredential]::new('', $s).Password",
    ],
    {
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env,
        PSModulePath: path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules'),
      },
      timeout: 15000,
    },
  ).trim()
  const id = token.match(/(?:^|:)U=([\w-]+)/i)?.[1]
  if (!id || hash(id) !== cfg.account) throw Error('authorization-mismatch')
  return { api: connect(token), account: cfg.account }
}
export function reconcile(old, s) {
  if (!old) return s
  if (old.sid !== s.sid || old.site !== 'doubao') throw Error('wrong-chat')
  const a = old.rows,
    b = s.rows
  const offset = b.findIndex((r) => r.id === a[0].id)
  if (offset < 0 || offset + a.length > b.length) throw Error('history-shortened')
  const out = structuredClone(s)
  a.forEach((prev, i) => {
    const next = out.rows[offset + i]
    if (prev.id !== next.id || prev.role !== next.role || (prev.text !== next.text && !prev.unsupported))
      throw Error('history-diverged')
    if (prev.files.some((x) => !next.files.includes(x))) throw Error('attachment-changed')
    for (const image of prev.images) {
      const found = next.images.find((x) => x.index === image.index)
      if (!found) next.images.push(image)
      else if (image.sha) Object.assign(found, image)
    }
    if (next.images.some((im) => im.index === -1 && im.sha)) delete next.unsupported
  })
  return out
}
function render(k, s, media) {
  let n = 0
  let html = '<div>豆包 · <a href="https://www.doubao.com/chat/' + s.sid + '">打开原会话</a></div>'
  for (const r of s.rows) {
    html += r.role === 'user' ? '<hr/><h3>提问 ' + ++n + '</h3>' : '<h3>豆包</h3>'
    if (r.text) html += '<div>' + xml(r.text).replace(/\n/g, '<br/>') + '</div>'
    if (r.unsupported) html += '<div>此条含未解析的网页内容</div>'
    for (const f of r.files) html += '<div>附件 · ' + xml(f) + '（未获取原件）</div>'
    for (const f of r.images)
      html += f.sha
        ? '<div>网页图片预览</div><div><en-media type="image/png" hash="' +
          media.get(f.sha).md5 +
          '"/></div>'
        : '<div>图片 · 未获取预览</div>'
  }
  return wrap(html, { k, s })
}
export class Archive extends Cloud {
  async ready(pin) {
    const limits = await this.api.limits()
    this.limit = Math.min(Number(limits?.noteSizeMax) || this.limit, this.limit)
    this.fileLimit = Math.min(Number(limits?.resourceSizeMax) || this.fileLimit, this.fileLimit)
    this.countLimit = Math.min(Number(limits?.noteResourceCountMax) || this.countLimit, this.countLimit)
    const books = (await this.api.listNotebooks()).filter((b) => b.name === bookName)
    if (books.length > 1 || (pin && books[0]?.guid !== pin.book)) throw Error('book-mismatch')
    const book =
      books[0] ||
      (await this.api.createNotebook(new Types.Notebook({ name: bookName, stack: 'ai-sessions' })))
    assertPrivate(book)
    this.book = book.guid
    const notes = await this.list()
    const roots = notes.filter((n) => n.title === indexTitle)
    if (roots.length > 1 || (pin && roots[0]?.guid !== pin.index) || (!roots.length && notes.length))
      throw Error('index-mismatch')
    this.index =
      roots[0]?.guid ||
      (
        await this.api.createNote(
          new Types.Note({ title: indexTitle, notebookGuid: this.book, content: registry({}) }),
        )
      ).guid
    await this.directory()
    return { book: this.book, index: this.index }
  }
  async directory() {
    const doc = await this.read(this.index)
    const r = unpack(doc.content)
    if (doc.title !== indexTitle || r.site !== 'doubao' || r.version !== 1 || !r.entries)
      throw Error('index-invalid')
    return { doc, entries: r.entries }
  }
  async locateChat(k) {
    const owner = randomUUID()
    for (let i = 0; i < 6; i++) {
      const { doc, entries } = await this.directory()
      const slot = entries[k]
      if (slot?.guid) return slot.guid
      if (slot && Date.now() - slot.at < 120000) throw Error('creation-pending')
      entries[k] = { owner, at: Date.now() }
      if (!(await this.cas(doc, registry(entries)))) continue
      const title = 'DB-同步中 · ' + k
      const existing = slot ? (await this.list()).filter((n) => n.title === title) : []
      if (slot && existing.length !== 1) throw Error('creation-unconfirmed')
      const guid =
        existing[0]?.guid ||
        (
          await this.api.createNote(
            new Types.Note({
              title,
              notebookGuid: this.book,
              content: wrap('<div>豆包 · 正在同步</div>', { k }),
            }),
          )
        ).guid
      if (unpack((await this.read(guid)).content).k !== k) throw Error('wrong-chat')
      for (let j = 0; j < 6; j++) {
        const latest = await this.directory()
        if (latest.entries[k]?.owner !== owner) throw Error('index-conflict')
        latest.entries[k] = { guid }
        if (await this.cas(latest.doc, registry(latest.entries))) return guid
      }
    }
    throw Error('index-conflict')
  }
  async save(k, snapshot, pictures) {
    if (snapshot.site !== 'doubao' || !/^\d{4,40}$/.test(snapshot.sid) || !/^[a-f0-9]{40}$/.test(k))
      throw Error('invalid-id')
    const guid = await this.locateChat(k)
    const n = await this.read(guid, true),
      state = unpack(n.content)
    if (state.k !== k) throw Error('wrong-chat')
    const s = reconcile(state.s, snapshot)
    const media = new Map()
    for (const r of n.resources || []) {
      const body = Buffer.from(r.data.body)
      media.set(hash(body), { resource: r, md5: hash(body, 'md5') })
    }
    const used = new Set()
    for (const r of s.rows)
      for (const im of r.images) {
        if (!im.sha) continue
        if (!media.has(im.sha)) {
          const body = pictures.get(r.id + '-' + im.index)
          if (!body || hash(body) !== im.sha) throw Error('missing-image')
          if (body.length > this.fileLimit || media.size >= this.countLimit) {
            im.sha = null
            continue
          }
          const md5 = hash(body, 'md5')
          const resource = new Types.Resource({
            mime: 'image/png',
            data: new Types.Data({ size: body.length, body, bodyHash: Buffer.from(md5, 'hex') }),
            attributes: new Types.ResourceAttributes({
              fileName: 'doubao-' + md5.slice(0, 12) + '.png',
              attachment: false,
            }),
          })
          media.set(im.sha, { resource, md5 })
        }
        used.add(im.sha)
      }
    if (used.size !== media.size) throw Error('unmatched-image')
    const content = render(k, s, media)
    const resources = [...media.values()].map((x) => x.resource)
    if (Buffer.byteLength(content) + resources.reduce((n, x) => n + x.data.size, 0) > this.limit)
      throw Error('note-limit')
    const title =
      'DB-' +
      (s.title
        .replace(/[\x00-\x1f\x7f\ufffe\uffff]/g, ' ')
        .slice(0, 125)
        .replace(/[\uD800-\uDBFF]$/, '')
        .trim() || '豆包')
    const changed = n.content !== content || n.title !== title
    if (changed && !(await this.cas(n, content, { title, resources }))) throw Error('note-conflict')
    const actual = changed ? await this.read(guid, true) : n
    if (
      actual.title !== title ||
      actual.content !== content ||
      (actual.resources || []).length !== resources.length ||
      (actual.resources || []).some((x) => !used.has(hash(Buffer.from(x.data.body))))
    )
      throw Error('readback-failed')
    return {
      guid,
      changed,
      images: media.size,
      missing: s.rows.reduce(
        (n, r) => n + r.files.length + r.images.filter((i) => !i.sha).length + Number(!!r.unsupported),
        0,
      ),
    }
  }
}
