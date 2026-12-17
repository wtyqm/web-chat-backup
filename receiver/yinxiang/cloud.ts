import Evernote from 'evernote'
const { Types, NoteStore } = Evernote
import { NoteStoreClient, UserStoreClient } from 'evernote/lib/stores.js'
import { hash, merge, keyFor, promptKey, mergeGoogleSources } from '../merge.ts'
import { wrap, unpack, render, mime } from './format.ts'
import { check, type Snapshot } from '../../contracts/model.ts'
import { randomUUID } from 'node:crypto'
import type { Queue } from '../storage.ts'
import { target, locate, indexTitle as dsIndex, googleIndex, googleTarget } from './notebook.ts'
type GoogleBinding = {
  scope: string
  first: string
  web?: string
  zip?: string
  time?: number
  state?: string
}
type Slot = { full?: boolean; guid?: string; owner?: string; time?: number; google?: GoogleBinding }
type Registry = { version: number; entries: Record<string, Slot> }
function hint(scope: string, k: string, s: Snapshot): GoogleBinding {
  return {
    scope: hash(scope).slice(0, 32),
    first: promptKey(s),
    [s.source]: k,
    time: s.googleTime,
    state: s.googleState,
  }
}
// Alias resolution and first creation share the same CAS. A stale export cannot
// reserve a second slot while another device is creating the web note.
function candidate(r: Registry, k: string, h: GoogleBinding) {
  const possible = new Set<string>()
  for (const [id, slot] of Object.entries(r.entries)) {
    const g = slot.google
    if (!g || g.scope !== h.scope) continue
    const sameKey = (h.web && g.web === h.web) || (h.zip && g.zip === h.zip)
    const sameTime = h.time && h.time === g.time
    const sameState = h.state && h.state === g.state
    if (sameKey || sameTime || sameState) possible.add(id)
    else if (g.first === h.first && (!h.time || !g.time) && ((h.zip && g.web) || (h.web && g.zip)))
      throw Error('Google 历史缺少时间，请升级后重开原会话')
  }
  if (r.entries[k]) possible.add(k)
  if (possible.size > 1) throw Error('Google 匹配不唯一，待核对')
  const id = [...possible][0] || k
  const prior = r.entries[id]?.google
  if (
    prior &&
    (prior.scope !== h.scope ||
      prior.first !== h.first ||
      (prior.web && h.web && prior.web !== h.web) ||
      (prior.zip && h.zip && prior.zip !== h.zip) ||
      (prior.time && h.time && prior.time !== h.time))
  )
    throw Error('Google 会话标识冲突，待核对')
  const binding: GoogleBinding = {
    ...h,
    ...prior,
    time: prior?.time ?? h.time,
    state: prior?.state ?? h.state,
  }
  return { id, binding }
}
const header = (r: Registry) =>
  wrap(
    '<div>WebChatBackup · 设备共用索引</div><p>只保存备份定位信息，请勿编辑。已登记 ' +
      Object.keys(r.entries).length +
      ' 个会话。</p>',
    r,
  )
export function connect(token: string) {
  const shard = token.match(/S=([a-z0-9_-]+):/i)?.[1]
  if (!shard) throw Error('授权格式无效')
  const client = new NoteStoreClient({
    token,
    url: 'https://app.yinxiang.com/shard/' + shard + '/notestore',
  })
  client.limits = async () => {
    const u = await new UserStoreClient({ token, url: 'https://app.yinxiang.com/edam/user' }).getUser()
    if (u.shardId !== shard) throw Error('授权账号不匹配')
    return u.accountLimits
  }
  return client
}
function resourcesByHash(n: any) {
  return new Map<string, any>(
    (n?.resources || []).map((r: any) => [Buffer.from(r.data.bodyHash).toString('hex'), r]),
  )
}
// The service rejects a space at the end of Note.title, including one exposed by clipping.
function noteTitle(s: Snapshot) {
  const title = s.title
  const clean = title
    .replace(/[\x00-\x1f\x7f\ufffe\uffff]/g, ' ')
    .slice(0, 130)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd()
  return s.site === 'google-ai-mode'
    ? 'GAI-' + (clean || 'Google AI Mode')
    : 'DS-' + (clean || 'DeepSeek')
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
export class Cloud {
  api: any
  book = ''
  index = ''
  name: string
  limit: number
  fileLimit = 100 * 1024 * 1024
  countLimit = 1000
  queue?: Queue
  constructor(api: any, name = target, limit = 100 * 1024 * 1024, queue?: Queue) {
    this.queue = queue
    this.api = api
    this.name = name
    this.limit = limit
  }
  async list() {
    let rows: any[] = []
    while (true) {
      const result = await this.api.findNotesMetadata(
        new NoteStore.NoteFilter({ notebookGuid: this.book }),
        rows.length,
        100,
        new NoteStore.NotesMetadataResultSpec({ includeTitle: true }),
      )
      rows.push(...result.notes)
      if (rows.length >= result.totalNotes || !result.notes.length) return rows
    }
  }
  async open(create = true) {
    if (this.index) return
    const indexTitle = this.name === googleTarget ? googleIndex : dsIndex
    const limits = await this.api.limits?.()
    if (limits?.noteSizeMax > 0) this.limit = Math.min(this.limit, Number(limits.noteSizeMax))
    if (limits?.resourceSizeMax > 0)
      this.fileLimit = Math.min(this.fileLimit, Number(limits.resourceSizeMax))
    if (limits?.noteResourceCountMax > 0) this.countLimit = Number(limits.noteResourceCountMax)
    const { book, pin, previous } = await locate(this.api, this.name, this.queue, create)
    this.book = book.guid
    const existing = await this.list()
    let roots = existing.filter((x) => x.title === indexTitle)
    if (!roots.length) {
      if (
        !create ||
        pin ||
        previous ||
        existing.some(
          (x) => this.name === target || this.name === googleTarget || x.title.startsWith('DS-'),
        )
      )
        throw Error('同步索引缺失，停止创建')
      await this.api.createNote(
        new Types.Note({
          notebookGuid: this.book,
          title: indexTitle,
          content: header({ version: 1, entries: {} }),
        }),
      )
      await wait(700)
      roots = (await this.list()).filter((x) => x.title === indexTitle)
    }
    if (roots.length !== 1 || !roots[0].guid || (pin && pin.root !== roots[0].guid))
      throw Error('同步索引需要核对')
    const root = roots[0].guid
    const index = await this.read(root)
    const registry = unpack(index.content)
    if (
      index.title !== indexTitle ||
      (registry?.version !== 1 && !(this.name === googleTarget && registry?.version === 2)) ||
      !registry.entries ||
      typeof registry.entries !== 'object' ||
      Array.isArray(registry.entries)
    )
      throw Error('同步索引格式错误')
    if (
      previous &&
      registry.entries[previous.k]?.guid !== previous.guid &&
      !Object.values(registry.entries).some(
        (v: any) =>
          v.guid === previous.guid && (v.google?.web === previous.k || v.google?.zip === previous.k),
      )
    )
      throw Error('历史备份与同步索引不一致')
    this.queue?.bind(this.book, root)
    this.index = root
    return book
  }
  async read(guid: string, full = false) {
    const n = await this.api.getNote(guid, true, full, false, false)
    if (n.notebookGuid !== this.book || n.active === false) throw Error('笔记不在专用笔记本')
    return n
  }
  async cas(n: any, content: string, fields: any = {}) {
    return (
      await this.api.updateNoteIfUsnMatches(
        new Types.Note({
          guid: n.guid,
          updateSequenceNum: n.updateSequenceNum,
          title: n.title,
          content,
          ...fields,
        }),
      )
    ).updated
  }
  // The index serializes first creation. A lost create reply must be reconciled before retrying.
  async googleKey(r: Registry, k: string, s: Snapshot) {
    if (!this.queue || keyFor(this.queue.scope, s) !== k) throw Error('Google 账号范围不匹配')
    const scope = this.queue.scope
    if (s.source === 'zip') {
      // v1 notes have no time hints. Recover their scoped keys before importing.
      for (const [id, slot] of Object.entries(r.entries)) {
        if (slot.google) continue
        if (!slot.guid) throw Error('Google 旧版同步未完成')
        const data = unpack((await this.read(slot.guid)).content)
        if (data.k !== id || !data.s) throw Error('Google 旧版索引待核对')
        const old = check(data.s)
        if (keyFor(scope, old) === id) slot.google = hint(scope, id, old)
      }
      r.version = 2 // Old clients must not create web notes without checking aliases.
    }
    return candidate(r, k, hint(scope, k, s))
  }
  // Amortize the shared index updates. Only completely new Takeout records use
  // this path. Existing records always go through the normal compare/merge path.
  async bulk(jobs: { key: string; s: Snapshot }[]) {
    if (this.name !== googleTarget || !this.queue || !jobs.length || jobs.length > 24)
      throw Error('批次配置异常')
    await this.open()
    const doc = await this.read(this.index),
      r: Registry = unpack(doc.content)
    if (r.version !== 2) return
    const owner = randomUUID()
    const payloads = []
    for (const { key, s } of jobs) {
      if (
        check(s).source !== 'zip' ||
        s.site !== 'google-ai-mode' ||
        s.messages.some((m) => m.files.length)
      )
        throw Error('批次格式异常')
      const { id, binding } = await this.googleKey(r, key, s)
      if (r.entries[id] || id !== key) return
      const content = render({ ...s, partial: false }, key)
      if (Buffer.byteLength(content) > this.limit) return
      r.entries[key] = { owner, time: Date.now(), google: binding, full: true }
      payloads.push({ key, content, title: noteTitle(s), n: s.messages.length / 2 })
    }
    if (!(await this.cas(doc, header(r)))) return
    const done = new Map<string, { guid: string; n: number; status: string; change: string }>()
    let attempted = 0,
      error: unknown
    try {
      for (const row of payloads) {
        attempted++
        const n = await this.api.createNote(
          new Types.Note({ notebookGuid: this.book, title: row.title, content: row.content }),
        )
        const read = await this.read(n.guid)
        if (read.content !== row.content || read.title !== row.title) throw Error('批量笔记回读不一致')
        done.set(row.key, { guid: n.guid, n: row.n, status: '已同步', change: 'added' })
      }
    } catch (e) {
      error = e
    }
    for (let i = 0; i < 10; i++) {
      const latest = await this.read(this.index),
        data: Registry = unpack(latest.content)
      for (const [j, row] of payloads.entries()) {
        const slot = data.entries[row.key]
        if (slot?.owner !== owner) throw Error('批次归属待核对')
        const result = done.get(row.key)
        if (result) data.entries[row.key] = { guid: result.guid, google: slot.google }
        else if (j >= attempted) delete data.entries[row.key]
        else if ((error as any)?.errorCode && [2, 6, 7, 8, 9, 11, 19].includes((error as any).errorCode))
          delete data.entries[row.key]
      }
      if (await this.cas(latest, header(data))) return { done, error }
    }
    throw Error('批量回执待核对')
  }
  async resolve(original: string, s: Snapshot) {
    const owner = randomUUID()
    for (let tries = 0; tries < 14; tries++) {
      const doc = await this.read(this.index),
        r: Registry = unpack(doc.content)
      const google = this.name === googleTarget
      if (r.version !== 1 && !(google && r.version === 2)) throw Error('索引版本不兼容')
      const version = r.version
      const { id: k, binding } = google
        ? await this.googleKey(r, original, s)
        : { id: original, binding: undefined }
      const slot = r.entries[k]
      if (slot?.guid) {
        if (
          google &&
          (version !== r.version ||
            !slot.google ||
            Object.keys(binding!).some(
              (key) => binding![key as keyof GoogleBinding] !== slot.google![key as keyof GoogleBinding],
            ))
        ) {
          const prev = unpack((await this.read(slot.guid)).content)
          if (prev.k !== k) throw Error('笔记归属校验失败')
          if (prev.s) {
            const old = check(prev.s)
            const prior = {
              ...old,
              googleTime: old.googleTime ?? slot.google?.time,
              googleState: old.googleState ?? slot.google?.state,
            }
            if (old.source !== s.source) mergeGoogleSources(prior, s)
            else if (old.sid !== s.sid) throw Error('Google 标识不一致')
          }
          slot.google = binding
          if (!(await this.cas(doc, header(r)))) continue
        }
        return { guid: slot.guid, k, binding }
      }
      if (slot?.owner && slot.owner !== owner && Date.now() - Number(slot.time) < 90000) {
        await wait(350)
        continue
      }
      r.entries[k] = { owner, time: Date.now(), google: binding, full: slot?.full }
      if (!(await this.cas(doc, header(r)))) continue
      const suffix = ' · ' + k
      const matches = google && !slot ? [] : (await this.list()).filter((x) => x.title.endsWith(suffix))
      if (slot?.full) {
        for (const row of (await this.list()).filter((x) => x.title === noteTitle(s))) {
          if (unpack((await this.read(row.guid)).content).k === k) matches.push(row)
        }
      }
      if (matches.length > 1) throw Error('发现重复候选，待核对')
      if (!matches.length && slot?.owner) throw Error('创建结果未明，等待核对')
      let guid = matches[0]?.guid
      if (!guid) {
        const n = await this.api.createNote(
          new Types.Note({
            title: noteTitle(s) + suffix,
            notebookGuid: this.book,
            content: wrap('<div>正在同步对话…</div>', { k }),
          }),
        )
        guid = n.guid
      }
      if (unpack((await this.read(guid)).content).k !== k) throw Error('会话标识不一致')
      for (let i = 0; i < 10; i++) {
        const fresh = await this.read(this.index),
          data = unpack(fresh.content)
        if (data.entries[k]?.owner !== owner) break
        data.entries[k] = { guid, google: binding }
        if (await this.cas(fresh, header(data))) return { guid, k, binding }
      }
    }
    throw Error('等待另一台电脑同步')
  }
  async sync(original: string, incoming: Snapshot, blob: (sha: string) => Buffer | undefined) {
    check(incoming)
    if ((this.name === googleTarget) !== (incoming.site === 'google-ai-mode'))
      throw Error('笔记本站点不匹配')
    await this.open()
    const { guid, k, binding } = await this.resolve(original, incoming)
    let reduced = false
    for (let retry = 0; retry < 6; retry++) {
      const note = await this.read(guid, true),
        state = unpack(note.content)
      if (state.k !== k) throw Error('笔记归属校验失败')
      const old = state.s && check(state.s)
      if (!old && original !== k) throw Error('Google 原会话尚未完成同步')
      const s =
        old && binding && old.source !== incoming.source
          ? mergeGoogleSources(
              {
                ...old,
                googleTime: old.googleTime ?? binding.time,
                googleState: old.googleState ?? binding.state,
              },
              incoming,
            )
          : merge(old, incoming)
      const resources = resourcesByHash(note),
        used = new Map<string, any>()
      const files = s.messages.flatMap((x) => x.files)
      for (const f of files)
        if (f.md5) {
          const r = resources.get(f.md5)
          if (!r?.data.body || hash(Buffer.from(r.data.body)) !== f.sha) throw Error('云端附件待核对')
          used.set(f.md5, r)
        }
      let budget =
        this.limit -
        Buffer.byteLength(render(s, k)) -
        [...used.values()].reduce((n, r) => n + r.data.size, 0)
      if (budget < 0) throw Error('笔记容量不足，保留原笔记')
      for (const f of files) {
        if (f.md5 || !f.sha) continue
        const body = blob(f.sha)
        const over = () => {
          delete f.sha
          f.reason = '容量不足，未上传'
        }
        if (!body || hash(body) !== f.sha) throw Error('本地原件待核对')
        const md5 = hash(body, 'md5')
        if (
          !used.has(md5) &&
          (reduced ||
            body.length > this.fileLimit ||
            used.size >= this.countLimit ||
            body.length + 512 > budget)
        ) {
          over()
          continue
        }
        f.size = body.length
        f.md5 = md5
        delete f.reason
        f.mime = mime(f.name, f.mime)
        if (used.has(md5)) {
          f.mime = used.get(md5).mime
          continue
        }
        budget -= body.length + 512
        used.set(
          md5,
          new Types.Resource({
            mime: f.mime,
            data: new Types.Data({ size: body.length, body, bodyHash: Buffer.from(md5, 'hex') }),
            attributes: new Types.ResourceAttributes({
              fileName: f.name,
              attachment: !f.mime.startsWith('image/'),
            }),
          }),
        )
      }
      const content = render(s, k)
      const title = noteTitle(s)
      if (
        Buffer.byteLength(content) + [...used.values()].reduce((n, r) => n + r.data.size, 0) >
        this.limit
      ) {
        if (reduced) throw Error('正文容量不足，保留原笔记')
        reduced = true
        continue
      }
      const changed = content !== note.content || note.title !== title
      if (changed) {
        try {
          if (!(await this.cas(note, content, { resources: [...used.values()], title }))) continue
        } catch (e: any) {
          if (!reduced && e.errorCode === 6 && /Note|Resource/i.test(e.parameter || '')) {
            reduced = true
            continue
          }
          throw e
        }
      }
      const actual = changed ? await this.read(guid, true) : note
      if (actual.content !== content) continue
      const found = resourcesByHash(actual)
      for (const [md5, r] of used) {
        const got = found.get(md5)
        if (
          !got?.data.body ||
          got.data.size !== r.data.size ||
          !Buffer.from(got.data.body).equals(Buffer.from(r.data.body)) ||
          !actual.content.includes('hash="' + md5 + '"')
        )
          throw Error('附件待核对')
      }
      return {
        guid,
        n: s.messages.filter((m) => m.role === 'user').length,
        status: files.some((f) => !f.md5)
          ? '正文已备份，附件不全'
          : s.partial
            ? '已备份已加载部分'
            : '已同步',
        change: !state.s ? 'added' : changed ? 'updated' : 'skipped',
      }
    }
    throw Error('版本冲突，待核对')
  }
}
