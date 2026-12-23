import Evernote from 'evernote'
const { Types, NoteStore } = Evernote
import { NoteStoreClient, UserStoreClient } from 'evernote/lib/stores.js'
import { googleText, hash, merge, keyFor, promptKey, mergeGoogleSources } from '../merge.ts'
import { wrap, unpack, render, mime } from './format.ts'
import { check, type Snapshot } from '../../contracts/model.ts'
import { randomUUID } from 'node:crypto'
import type { Queue } from '../storage.ts'
import { target, legacy, locate, indexTitle as dsIndex, googleIndex, googleTarget } from './notebook.ts'
type GoogleBinding = {
  scope: string
  first: string
  web?: string
  zip?: string
  time?: number
  state?: string
}
type Slot = { full?: boolean; guid?: string; owner?: string; time?: number; google?: GoogleBinding }
type Account = { scope: string; on: boolean; revision: number }
type Registry = {
  version: number
  entries: Record<string, Slot>
  accounts?: Record<string, Account>
  legacy?: boolean
}
const digest = (x: unknown) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
const key = (x: unknown) => typeof x === 'string' && /^[a-f0-9]{40}$/.test(x)
const record = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x)
function validAccount(a: Account, min: number) {
  return (
    record(a) &&
    Object.keys(a).length === 3 &&
    digest(a.scope) &&
    typeof a.on === 'boolean' &&
    Number.isSafeInteger(a.revision) &&
    a.revision >= min
  )
}
function validateRegistry(r: Registry, google: boolean) {
  if (
    !record(r) ||
    !record(r.entries) ||
    !(r.version === 1 || (google && r.version === 2) || r.version === 3)
  )
    throw Error('同步索引格式错误')
  if (r.version === 3) {
    if (!r.accounts || !record(r.accounts) || typeof r.legacy !== 'boolean')
      throw Error('账号索引格式错误')
    const scopes = new Set<string>()
    for (const [id, a] of Object.entries(r.accounts)) {
      if (!digest(id) || !validAccount(a, 1) || scopes.has(a.scope)) throw Error('账号绑定冲突，待核对')
      scopes.add(a.scope)
    }
  } else if ('accounts' in r || 'legacy' in r) throw Error('同步索引版本不一致')
  const seen = new Set<string>()
  for (const [id, slot] of Object.entries(r.entries)) {
    if (!key(id) || !record(slot)) throw Error('会话索引格式错误')
    if (slot.guid) {
      if (typeof slot.guid !== 'string' || slot.owner || seen.has(slot.guid)) throw Error('会话归属冲突')
      seen.add(slot.guid)
    } else if (!slot.owner || typeof slot.owner !== 'string' || !Number.isSafeInteger(slot.time))
      throw Error('会话同步标记异常')
    const g = slot.google
    if (
      g !== undefined &&
      (!google ||
        !record(g) ||
        !/^[a-f0-9]{32}$/.test(g.scope) ||
        !digest(g.first) ||
        (g.web !== id && g.zip !== id) ||
        (g.web !== undefined && !key(g.web)) ||
        (g.zip !== undefined && !key(g.zip)) ||
        (g.time != null && !Number.isSafeInteger(g.time)) ||
        (g.state != null && !digest(g.state)))
    )
      throw Error('Google 同步索引格式错误')
  }
}
// Old slots lack an account fingerprint. Registering one scope cannot prove ownership
// of every other entry, so preserve the warning across upgrades and concurrent writes.
const hasLegacy = (r: Registry) => r.legacy ?? Object.keys(r.entries).length > 0
function markUnbound(r: Registry, scope?: string) {
  if (r.version === 3 && !Object.values(r.accounts!).some((a) => a.scope === scope)) r.legacy = true
}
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
// A sync merge may deliberately retain one side of a fork. That is not proof
// that the visible messages were archived. Compare the actual overlapping text.
function inspectedStatus(note: any, old: Snapshot, incoming: Snapshot) {
  const a = old.messages,
    b = incoming.messages
  const [short, long] = a.length <= b.length ? [old, incoming] : [incoming, old]
  const matches = (start: number) =>
    short.messages.every((m, i) => {
      const n = long.messages[start + i]
      return (
        n.role === m.role &&
        (old.site === 'google-ai-mode' ? googleText(n) === googleText(m) : n.text === m.text) &&
        n.state === m.state &&
        (!m.id || !n.id || m.id === n.id)
      )
    })
  let start = matches(0) ? 0 : -1
  if (short.partial) {
    for (let i = 1; i <= long.messages.length - short.messages.length; i++) {
      if (!matches(i)) continue
      if (start !== -1) return '待核对'
      start = i
    }
  }
  if (start < 0) return '待核对'
  // A matching prefix does not cover newly loaded turns, even on a partial page.
  if (a.length < b.length) return '有新增内容'
  const resources = resourcesByHash(note)
  for (const m of a)
    for (const f of m.files) {
      const data = f.md5 && resources.get(f.md5)?.data
      if (
        !data?.body ||
        !f.sha ||
        data.size !== data.body.length ||
        f.size !== data.size ||
        hash(Buffer.from(data.body)) !== f.sha ||
        hash(Buffer.from(data.body), 'md5') !== f.md5 ||
        !note.content.includes('hash="' + f.md5 + '"')
      )
        return '正文已备份，附件不全'
    }
  for (let i = 0; i < short.messages.length; i++) {
    const stored = a[short === old ? i : start + i].files
    const visible = b[short === old ? start + i : i].files
    if (old.site === 'google-ai-mode') {
      const current = b[short === old ? start + i : i]
      if (
        !stored.length &&
        current.role === 'assistant' &&
        current.text.split('\n\n').includes('\\[图片\\]')
      )
        return '正文已备份，附件不全'
      if (
        visible.some(
          (f) =>
            !stored.some((x) =>
              f.sha ? x.sha === f.sha : ((f.id && f.id === x.id) || x.name === f.name) && x.sha,
            ),
        )
      )
        return '正文已备份，附件不全'
      continue
    }
    if (
      visible.length !== stored.length ||
      visible.some((f, j) => f.name !== stored[j].name || f.sha !== stored[j].sha)
    )
      return '正文已备份，附件不全'
  }
  return incoming.partial || old.partial || a.length > b.length ? '已备份已加载部分' : '已同步'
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
  private indexVersion = 0
  private observedRoot = ''
  queue?: Queue
  constructor(api: any, name = target, limit = 100 * 1024 * 1024, queue?: Queue) {
    this.queue = queue
    this.api = api
    this.name = name
    this.limit = limit
  }
  async list() {
    const rows: any[] = []
    let total: number | undefined
    while (true) {
      const result = await this.api.findNotesMetadata(
        new NoteStore.NoteFilter({ notebookGuid: this.book }),
        rows.length,
        100,
        new NoteStore.NotesMetadataResultSpec({ includeTitle: true }),
      )
      total ??= result.totalNotes
      if (
        typeof total !== 'number' ||
        !Number.isSafeInteger(total) ||
        total !== result.totalNotes ||
        (result.startIndex != null && result.startIndex !== rows.length) ||
        !Array.isArray(result.notes) ||
        rows.length + result.notes.length > total ||
        (!result.notes.length && rows.length < total)
      )
        throw Error('笔记列表不完整，待核对')
      rows.push(...result.notes)
      if (rows.length === total) return rows
    }
  }
  async open(create = true) {
    if (this.index) return
    const opened = await this.destination(create, false)
    if (!opened) throw Error('同步索引缺失，停止创建')
    this.queue?.bind(this.book, opened.root)
    this.index = opened.root
    return opened.book
  }
  private async registry(root = this.index) {
    if (this.observedRoot && this.observedRoot !== root) throw Error('同步索引需要核对')
    const doc = await this.read(root)
    const google = this.name === googleTarget
    if (doc.title !== (google ? googleIndex : dsIndex)) throw Error('同步索引标题异常')
    const r: Registry = unpack(doc.content)
    validateRegistry(r, google)
    if (r.version < this.indexVersion) throw Error('同步索引版本回退，待核对')
    this.observedRoot = root
    this.indexVersion = r.version
    return { doc, r }
  }
  private async destination(create: boolean, probe: boolean) {
    const indexTitle = this.name === googleTarget ? googleIndex : dsIndex
    const limits = await this.api.limits?.()
    if (limits?.noteSizeMax > 0) this.limit = Math.min(this.limit, Number(limits.noteSizeMax))
    if (limits?.resourceSizeMax > 0)
      this.fileLimit = Math.min(this.fileLimit, Number(limits.resourceSizeMax))
    if (limits?.noteResourceCountMax > 0) this.countLimit = Number(limits.noteResourceCountMax)
    let api = this.api
    if (probe && !create && !this.book && !this.queue?.binding() && !this.queue?.previousNote()) {
      // A brand new device can legitimately have no destination. A previously
      // pinned book disappearing must still fail closed in locate().
      const books = await api.listNotebooks()
      if (!books.some((b: any) => b.name === this.name || (this.name === target && b.name === legacy)))
        return
      api = { listNotebooks: async () => books }
    }
    const { book, pin, previous } = await locate(api, this.name, this.queue, create && !this.book)
    if (this.book && this.book !== book.guid) throw Error('备份位置发生冲突，请核对')
    this.book = book.guid
    const existing = await this.list()
    let roots = existing.filter((x) => x.title === indexTitle)
    if (!roots.length) {
      if (probe && !create && !pin && !previous && !existing.length && !this.indexVersion) return
      if (
        !create ||
        this.indexVersion ||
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
          content: header(
            probe
              ? { version: 3, entries: {}, accounts: {}, legacy: false }
              : { version: 1, entries: {} },
          ),
        }),
      )
      await wait(700)
      roots = (await this.list()).filter((x) => x.title === indexTitle)
    }
    if (roots.length !== 1 || !roots[0].guid || (pin && pin.root !== roots[0].guid))
      throw Error('同步索引需要核对')
    const root = roots[0].guid
    const { doc, r: registry } = await this.registry(root)
    if (
      previous &&
      registry.entries[previous.k]?.guid !== previous.guid &&
      !Object.values(registry.entries).some(
        (v: any) =>
          v.guid === previous.guid && (v.google?.web === previous.k || v.google?.zip === previous.k),
      )
    )
      throw Error('历史备份与同步索引不一致')
    return { book, root, doc, r: registry }
  }
  async account(id: string, update?: Account): Promise<{ binding?: Account; legacy: boolean }> {
    if (
      !digest(id) ||
      (update !== undefined && (!validAccount(update, 0) || update.revision === Number.MAX_SAFE_INTEGER))
    )
      throw Error('账号绑定参数异常')
    const opened = await this.destination(update?.revision === 0, true)
    if (!opened) {
      if (update) throw Error('账号绑定已变更，请重新核对')
      return { legacy: false }
    }
    const { root } = opened
    let { doc, r } = opened
    for (let attempt = 0; attempt < 10; attempt++) {
      const current = r.accounts?.[id]
      const legacy = hasLegacy(r)
      if (!update) return current ? { binding: current, legacy } : { legacy }
      const { scope, on, revision } = update
      if ((current?.revision ?? 0) !== revision) throw Error('账号设置版本已变更，请重新核对')
      if (
        current
          ? current.scope !== scope
          : Object.values(r.accounts ?? {}).some((a) => a.scope === scope)
      )
        throw Error('账号绑定冲突，请核对')
      r.version = 3
      r.legacy = legacy
      r.accounts ??= {}
      r.accounts[id] = { scope, on, revision: revision + 1 }
      if (await this.cas(doc, header(r))) {
        const { r: actual } = await this.registry(root)
        const binding = actual.accounts?.[id]
        if (binding?.scope !== scope || binding.on !== on || binding.revision !== revision + 1)
          throw Error('账号设置回读不一致，请重新核对')
        return { binding, legacy: hasLegacy(actual) }
      }
      ;({ doc, r } = await this.registry(root))
    }
    throw Error('账号设置冲突，请重新核对')
  }
  async read(guid: string, full = false) {
    const n = await this.api.getNote(guid, true, full, false, false)
    if (n.guid !== guid || n.notebookGuid !== this.book || n.active === false)
      throw Error('笔记不在专用笔记本')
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
      r.version = Math.max(r.version, 2) // Never downgrade account-aware indexes.
    }
    return candidate(r, k, hint(scope, k, s))
  }
  async inspect(original: string, s: Snapshot): Promise<{ status: string; n: number; guid?: string }> {
    const uncertain = { status: '待核对', n: 0 }
    const missing = { status: '未发现备份', n: 0 }
    try {
      const google = this.name === googleTarget
      if (
        !key(original) ||
        (check(s).site === 'google-ai-mode') !== google ||
        (google && !this.queue) ||
        (this.queue && keyFor(this.queue.scope, s) !== original)
      )
        return uncertain
      const opened = await this.destination(false, true)
      if (!opened) return missing
      const { r } = opened
      // Unlike import, inspection must never backfill aliases by reading other sessions.
      const k = google ? candidate(r, original, hint(this.queue!.scope, original, s)).id : original
      const slot = r.entries[k]
      if (!slot) {
        if (google && s.source === 'zip' && Object.values(r.entries).some((x) => !x.google))
          return uncertain
        return missing
      }
      if (!slot.guid) return uncertain
      const note = await this.read(slot.guid, true)
      const state = unpack(note.content)
      if (state.k !== k || !state.s) return uncertain
      const old = check(state.s)
      if (old.site !== s.site) return uncertain
      if (google && old.source !== s.source) {
        if (slot.google?.[old.source] !== keyFor(this.queue!.scope, old)) return uncertain
        mergeGoogleSources(
          {
            ...old,
            googleTime: old.googleTime ?? slot.google.time,
            googleState: old.googleState ?? slot.google.state,
          },
          s,
        )
      } else if (old.sid !== s.sid) return uncertain
      const status = inspectedStatus(note, old, s)
      if (status === '待核对') return uncertain
      return { status, guid: slot.guid, n: old.messages.filter((m) => m.role === 'user').length }
    } catch {
      return uncertain
    }
  }
  // Amortize the shared index updates. Only completely new Takeout records use
  // this path. Existing records always go through the normal compare/merge path.
  async bulk(jobs: { key: string; s: Snapshot }[]) {
    if (this.name !== googleTarget || !this.queue || !jobs.length || jobs.length > 24)
      throw Error('批次配置异常')
    await this.open()
    const { doc, r } = await this.registry()
    if (r.version < 2) return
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
    markUnbound(r, this.queue.scope)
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
      const { doc: latest, r: data } = await this.registry()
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
      const { doc, r } = await this.registry()
      const google = this.name === googleTarget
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
      markUnbound(r, this.queue?.scope)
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
        const { doc: fresh, r: data } = await this.registry()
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
    if (!key(original) || (this.queue && keyFor(this.queue.scope, incoming) !== original))
      throw Error('会话账号范围不匹配')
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
        status:
          incoming.source === 'web'
            ? inspectedStatus(actual, s, incoming)
            : files.some((f) => !f.md5)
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
