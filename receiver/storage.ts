import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { check, MAX_FILE, type Snapshot } from '../contracts/model.ts'
import { hash, keyFor } from './merge.ts'
export class Queue {
  db: DatabaseSync
  scope: string
  site: Snapshot['site']
  constructor(path: string, scope: string, site: Snapshot['site'] = 'deepseek') {
    this.site = site
    this.scope = scope
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
  CREATE TABLE IF NOT EXISTS destination(id INTEGER PRIMARY KEY CHECK(id=1),book TEXT NOT NULL,root TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS blobs(sha TEXT PRIMARY KEY, content BLOB);
  CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY AUTOINCREMENT, rid TEXT UNIQUE, k TEXT, payload TEXT, retries INTEGER DEFAULT 0, due INTEGER DEFAULT 0, lease TEXT, err TEXT);
  CREATE TABLE IF NOT EXISTS results(k TEXT PRIMARY KEY, status TEXT, n INTEGER, updated INTEGER, guid TEXT);
  CREATE TABLE IF NOT EXISTS receipt(rid TEXT PRIMARY KEY, ts INTEGER);
  CREATE TABLE IF NOT EXISTS parts(ticket TEXT, idx INTEGER, data BLOB, ts INTEGER, PRIMARY KEY(ticket,idx));`)
  }
  verifyGoogleAccount(account: string) {
    if (this.site !== 'google-ai-mode' || typeof account !== 'string' || !/^[a-f0-9]{64}$/.test(account))
      throw Error('请更新并核对 Google 扩展账号')
    const key = hash(this.scope + ':' + account)
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS google_account(id INTEGER PRIMARY KEY CHECK(id=1), fingerprint TEXT NOT NULL)',
    )
    this.db.prepare('INSERT OR IGNORE INTO google_account VALUES(1,?)').run(key)
    if (this.db.prepare('SELECT fingerprint FROM google_account WHERE id=1').get()?.fingerprint !== key)
      throw Error('该代号已绑定另一 Google 账号，请更换代号')
  }
  binding() {
    return this.db.prepare('SELECT book,root FROM destination WHERE id=1').get() as
      | { book: string; root: string }
      | undefined
  }
  bind(book: string, root: string) {
    this.db.prepare('INSERT OR IGNORE INTO destination VALUES(1,?,?)').run(book, root)
    const stored = this.binding()
    if (stored?.book !== book || stored.root !== root) throw Error('备份位置发生冲突，请核对')
  }
  previousNote() {
    return this.db.prepare('SELECT k,guid FROM results ORDER BY updated DESC LIMIT 1').get() as
      | { k: string; guid: string }
      | undefined
  }
  tx<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const r = fn()
      this.db.exec('COMMIT')
      return r
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  part(t: string, i: number, b: string) {
    if (
      !/^[\w-]{10,80}$/.test(t) ||
      !Number.isInteger(i) ||
      i < 0 ||
      i > 768 ||
      typeof b !== 'string' ||
      b.length > 400000
    )
      throw Error('分块异常')
    this.db
      .prepare('INSERT OR REPLACE INTO parts VALUES(?,?,?,?)')
      .run(t, i, Buffer.from(b, 'base64'), Date.now())
  }
  commit(t: string, total: number, sha: string) {
    this.tx(() => {
      if (this.db.prepare('SELECT rid FROM receipt WHERE rid=?').get(t)) return
      const rows = this.db.prepare('SELECT idx,data FROM parts WHERE ticket=? ORDER BY idx').all(t)
      if (!rows.length || rows.length !== total || rows.some((r, i) => r.idx !== i))
        throw Error('传输不完整')
      const bytes = Buffer.concat(rows.map((r) => r.data as Uint8Array))
      if (hash(bytes) !== sha) throw Error('传输校验失败')
      const packet = JSON.parse(bytes.toString('utf8'))
      const blobs = new Map<string, Buffer>()
      for (const [key, data] of Object.entries(packet.blobs || {}))
        blobs.set(key, Buffer.from(String(data), 'base64'))
      if (packet.snapshot.source !== 'web') throw Error('来源异常')
      if (packet.snapshot.site !== this.site) throw Error('站点队列不匹配')
      this.db.prepare('DELETE FROM parts WHERE ticket=?').run(t)
      this.insert(packet.snapshot, blobs, t)
    })
  }
  insert(s: Snapshot, blobs: Map<string, Buffer>, rid: string = randomUUID()) {
    check(s)
    if (s.site !== this.site) throw Error('站点队列不匹配')
    if (s.site === 'google-ai-mode') {
      const refs = new Set<string>()
      for (const m of s.messages)
        for (const f of m.files) {
          if (s.source !== 'web' || f.md5) throw Error('Google 附件来源异常')
          if (!f.sha) continue
          const body = blobs.get(f.sha)
          const signature = f.mime === 'image/png' ? '89504e470d0a1a0a' : 'ffd8ff'
          if (
            !body ||
            body.length !== f.size ||
            body.toString('hex', 0, signature.length / 2) !== signature
          )
            throw Error('Google 图片校验失败')
          refs.add(f.sha)
        }
      if (refs.size !== blobs.size) throw Error('Google 图片与问答不匹配')
    }
    for (const [sha, buf] of blobs) {
      if (hash(buf) !== sha || buf.length > MAX_FILE) throw Error('附件校验失败')
      this.db.prepare('INSERT OR IGNORE INTO blobs VALUES(?,?)').run(sha, buf)
    }
    for (const m of s.messages)
      for (const f of m.files) {
        delete f.md5
        if (f.sha && !blobs.has(f.sha)) throw Error('附件缺少原件')
      }
    this.db
      .prepare('INSERT INTO jobs(rid,k,payload) VALUES(?,?,?)')
      .run(rid, keyFor(this.scope, s), JSON.stringify(s))
    this.db.prepare('INSERT OR REPLACE INTO receipt VALUES(?,?)').run(rid, Date.now())
  }
  blob(sha: string) {
    const row = this.db.prepare('SELECT content FROM blobs WHERE sha=?').get(sha)
    return row ? Buffer.from(row.content as Uint8Array) : undefined
  }
  claim(onlyZip = false) {
    return this.tx(() => {
      const job = this.db
        .prepare(
          "SELECT * FROM jobs j WHERE due<=? AND (?=0 OR json_extract(payload,'$.source')='zip') AND NOT EXISTS (SELECT 1 FROM jobs p WHERE p.k=j.k AND p.id<j.id) ORDER BY id LIMIT 1",
        )
        .get(Date.now(), Number(onlyZip))
      if (!job) return
      const lease = randomUUID()
      this.db.prepare('UPDATE jobs SET lease=?,due=? WHERE id=?').run(lease, Date.now() + 180000, job.id)
      return {
        id: Number(job.id),
        key: String(job.k),
        lease,
        s: JSON.parse(String(job.payload)) as Snapshot,
        retries: Number(job.retries),
      }
    })
  }
  finish(
    job: { id: number; key: string; lease: string; retries: number },
    result?: { status: string; n: number; guid: string },
    err = '待核对',
  ) {
    this.tx(() => {
      if (result) {
        if (!this.db.prepare('DELETE FROM jobs WHERE id=? AND lease=?').run(job.id, job.lease).changes)
          return
        this.db
          .prepare('INSERT OR REPLACE INTO results VALUES(?,?,?,?,?)')
          .run(job.key, result.status, result.n, Date.now(), result.guid)
        this.db.exec(
          "DELETE FROM blobs WHERE sha NOT IN (SELECT json_extract(f.value,'$.sha') FROM jobs j,json_each(j.payload,'$.messages') m,json_each(m.value,'$.files') f WHERE json_extract(f.value,'$.sha') IS NOT NULL)",
        )
      } else
        this.db
          .prepare('UPDATE jobs SET retries=retries+1,due=?,lease=NULL,err=? WHERE id=? AND lease=?')
          .run(
            Date.now() + Math.min(3600000, 15000 * 2 ** job.retries),
            err.slice(0, 100),
            job.id,
            job.lease,
          )
    })
  }
  status(sid?: string) {
    const k = sid ? keyFor(this.scope, { site: this.site, sid } as Snapshot) : ''
    const last = k
      ? this.db.prepare('SELECT * FROM results WHERE k=?').get(k)
      : this.db.prepare('SELECT * FROM results ORDER BY updated DESC LIMIT 1').get()
    const err = this.db.prepare("SELECT err FROM jobs WHERE (?='' OR k=?) ORDER BY id LIMIT 1").get(k, k)
    return {
      pending: this.db.prepare('SELECT count(*) AS n FROM jobs').get()!.n,
      last,
      queueError: this.db.prepare('SELECT err FROM jobs WHERE err IS NOT NULL ORDER BY id LIMIT 1').get()
        ?.err,
      waiting: !!err,
      error: err?.err,
    }
  }
  cleanup() {
    this.db.prepare('DELETE FROM parts WHERE ts<?').run(Date.now() - 86400000)
    this.db.prepare('DELETE FROM receipt WHERE ts<?').run(Date.now() - 7 * 86400000)
  }
}
