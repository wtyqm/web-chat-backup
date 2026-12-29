import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { authorize } from '../doubao/cloud.mjs'
import { hash } from '../receiver/merge.ts'
import { candidates, extract, source, collect } from './source.mjs'
import { T3Cloud } from './cloud.mjs'

const home = process.env.T3CODE_HOME || path.join(os.homedir(), '.t3')
const dir = path.join(home, 'userdata'),
  file = path.join(dir, 'statev2.sqlite')
const root = path.dirname(process.argv[1])
const mode = process.argv[2]
function read(fn) {
  const db = source(file)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}
function report(data) {
  const out = path.join(root, 'status.json')
  fs.writeFileSync(out + '.tmp', JSON.stringify({ at: new Date(), pid: process.pid, ...data }))
  fs.renameSync(out + '.tmp', out)
}
function errorCode(e) {
  return e.errorCode
    ? 'api-' + Number(e.errorCode)
    : /^[a-z-]{3,40}$/.test(e.message)
      ? e.message
      : 'operation-failed'
}
function start() {
  const db = new DatabaseSync(path.join(root, 'ledger.sqlite'))
  db.exec(`create table if not exists config(account text, since text, book text);
 create table if not exists notes(k text primary key,guid text);
 create table if not exists receipts(id text primary key,ok integer,retry integer,attempts integer,error text,missing integer)`)
  const cfg = db.prepare('select * from config').get()
  if (mode === '--init') {
    const { account } = authorize()
    const since = new Date().toISOString()
    const counts = read((s) => {
      const list = candidates(s, '')

      return list.length
    })
    if (!cfg) db.prepare('insert into config values(?,?,null)').run(account, since)
    else if (cfg.account !== account) throw Error('account-changed')
    console.log({ previousEligible: counts, since: cfg?.since || since })
    db.close()
    return
  }
  if (!cfg) throw Error('not-initialized')
  const receipt = db.prepare('select * from receipts where id=?')
  let busy = false,
    again = false,
    timer,
    last = 0
  function schedule() {
    if (busy) {
      again = true
      return
    }
    if (!timer) timer = setTimeout(sync, 1500)
  }
  async function sync() {
    timer = null
    busy = true
    const watchdog = setTimeout(() => process.exit(2), 180000)
    try {
      const tasks = read((s) =>
        candidates(s, cfg.since).filter((r) => {
          const rec = receipt.get(r.rid)
          return !rec?.ok && !(rec?.retry > Date.now())
        }),
      )
      let cloud
      for (const r of tasks.slice(0, 10)) {
        try {
          const turn = read((s) => extract(s, r))
          const bodies = collect(home, r.tid, turn)
          const missing = turn.messages.flatMap((m) => m.files).filter((f) => !f.sha).length
          if (!cloud) {
            const { api, account } = authorize()
            if (account !== cfg.account) throw Error('account-changed')
            const client = new T3Cloud(api)
            await client.ready(cfg.book)
            if (!cfg.book) {
              db.prepare('update config set book=?').run(client.book)
              cfg.book = client.book
            }
            cloud = client
          }
          const k = hash('t3:' + r.tid).slice(0, 32)
          const note = db.prepare('select * from notes where k=?').get(k)
          const guid = await cloud.save(k, turn, bodies, {
            guid: note?.guid,
            creating: !!note && !note.guid,
            reserve: () => db.prepare('insert into notes values(?,null)').run(k),
          })
          db.prepare('insert or replace into notes values(?,?)').run(k, guid)
          db.prepare('insert or replace into receipts values(?,1,0,0,null,?)').run(r.rid, missing)
        } catch (e) {
          const n = (receipt.get(r.rid)?.attempts || 0) + 1
          db.prepare('insert or replace into receipts values(?,0,?,?,?,0)').run(
            r.rid,
            Date.now() + Math.min(3600000, 30000 * 2 ** Math.min(n, 7)),
            n,
            errorCode(e),
          )
        }
      }
      if (tasks.length > 10) again = true
      const totals = db
        .prepare(
          'select count(*) filter(where ok) saved,count(*) filter(where not ok) failed,coalesce(sum(missing),0) missingFiles from receipts',
        )
        .get()
      const errors = db.prepare('select distinct error from receipts where not ok').all()
      if (tasks.length || Date.now() - last > 55000) {
        report({ state: 'watching', since: cfg.since, ...totals, errors })
        last = Date.now()
      }
    } catch (e) {
      report({ state: 'retry', error: errorCode(e) })
    } finally {
      busy = false
      clearTimeout(watchdog)
      if (again) {
        again = false
        schedule()
      }
    }
  }
  fs.watch(dir, (_, name) => {
    if (!name || ['statev2.sqlite', 'statev2.sqlite-wal'].includes(name)) schedule()
  }).on('error', () => process.exit(2))
  setInterval(schedule, 60000)
  sync()
}
if (mode === '--check') {
  const { api } = authorize()
  api
    .listNotebooks()
    .then(() => console.log('authorized'))
    .catch(() => {
      console.error('authorization check failed')
      process.exitCode = 1
    })
} else if (mode === '--init') start()
else if (mode === '--watch') {
  const guard = net.createServer((c) => c.destroy())
  guard.on('error', (e) => process.exit(e.code === 'EADDRINUSE' ? 0 : 2))
  guard.listen('\\\\.\\pipe\\T3Backup-' + hash(root).slice(0, 24), start)
} else throw Error('invalid-mode')
