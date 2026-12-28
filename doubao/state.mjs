import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'

// Remove before batch selection and receipt accounting. Keys include the bound account.
export function filterDaily(byKey, daily, file) {
  if (!daily) return 0
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return 0
    throw e
  }
  const keys = text.trim().split(/\s+/).filter(Boolean)
  if (keys.some((k) => !/^[a-f0-9]{40}$/.test(k))) throw Error('invalid-daily-exclusion')
  const before = byKey.size
  for (const key of keys) byKey.delete(key)
  return before - byKey.size
}

export class Ledger {
  constructor(file) {
    this.db = new DatabaseSync(file)
    this.db.exec(
      'PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY,account TEXT,book TEXT,idx TEXT); CREATE TABLE IF NOT EXISTS history(k TEXT PRIMARY KEY,checked INTEGER,stamp TEXT,messages INTEGER,images INTEGER,missing INTEGER,err TEXT); CREATE TABLE IF NOT EXISTS tails(k TEXT PRIMARY KEY,digest TEXT,ts INTEGER); CREATE TABLE IF NOT EXISTS lease(id INTEGER PRIMARY KEY,pid INTEGER,until INTEGER)',
    )
  }
  lock() {
    const now = Date.now()
    const old = this.db.prepare('SELECT * FROM lease WHERE id=1').get()
    if (old && old.until > now) {
      let active = true
      try {
        process.kill(old.pid, 0)
      } catch (e) {
        if (e.code === 'ESRCH') active = false
      }
      if (active) throw Error('already-running')
    }
    const n = this.db
      .prepare(
        'INSERT INTO lease VALUES(1,?,?) ON CONFLICT DO UPDATE SET pid=excluded.pid,until=excluded.until WHERE until=? AND pid=?',
      )
      .run(process.pid, now + 1500000, old?.until ?? 0, old?.pid ?? 0)
    if (!n.changes) throw Error('already-running')
  }
  close() {
    this.db.prepare('DELETE FROM lease WHERE pid=?').run(process.pid)
    this.db.close()
  }
  binding(account, initial = false) {
    let c = this.db.prepare('SELECT * FROM config WHERE id=1').get()
    if (!c && !initial) throw Error('setup-required')
    if (!c) this.db.prepare('INSERT INTO config(id,account) VALUES(1,?)').run(account)
    if (c && c.account !== account) throw Error('account-changed')
    return c?.book ? { book: c.book, index: c.idx } : undefined
  }
  pin({ book, index }) {
    this.db.prepare('UPDATE config SET book=?,idx=? WHERE id=1 AND book IS NULL').run(book, index)
  }
  tail(k) {
    return this.db
      .prepare('SELECT digest FROM tails WHERE k=? AND ts>?')
      .get(k, Date.now() - 7 * 86400000)?.digest
  }
  saveTail(k, sig) {
    this.db.prepare('INSERT OR REPLACE INTO tails VALUES(?,?,?)').run(k, sig, Date.now())
  }
  get(k) {
    return this.db.prepare('SELECT * FROM history WHERE k=?').get(k)
  }
  select(keys, max) {
    const head = keys.slice(0, Math.min(5, Math.floor(max / 2)))
    const rest = keys
      .slice(head.length)
      .map((k) => [k, this.get(k)?.checked || 0])
      .sort((a, b) => a[1] - b[1])
    return [...head, ...rest.map((x) => x[0])].slice(0, max)
  }
  done(k, stamp, messages, images, missing) {
    this.db
      .prepare("INSERT OR REPLACE INTO history VALUES(?,?,?,?,?,?,'')")
      .run(k, Date.now(), stamp, messages, images, missing)
  }
  fail(k, err) {
    this.db
      .prepare(
        'INSERT INTO history(k,checked,err) VALUES(?,?,?) ON CONFLICT DO UPDATE SET checked=excluded.checked,err=excluded.err',
      )
      .run(k, Date.now(), err)
  }
}
