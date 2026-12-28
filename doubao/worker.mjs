import fs from 'node:fs'
import path from 'node:path'
import { Ledger, filterDaily } from './state.mjs'
import { Archive, authorize } from './cloud.mjs'
import { openBrowser, root, identity, discover, collect, digest, retryRead } from './browser.mjs'

const daily = process.argv[2] === '--daily'
const mode = daily ? '--run' : process.argv[2]
if (!['--run', '--first', '--verify', '--status'].includes(mode)) process.exit(2)
const statusFile = path.join(root, 'status.json')
if (mode === '--status') {
  console.log(fs.existsSync(statusFile) ? fs.readFileSync(statusFile, 'utf8') : 'No run yet.')
  process.exit(0)
}
fs.mkdirSync(root, { recursive: true })
const db = new Ledger(path.join(root, 'doubao.sqlite'))
const report = {
  start: new Date().toISOString(),
  state: 'running',
  visible: 0,
  excluded: 0,
  checked: 0,
  changed: 0,
  unchanged: 0,
  failed: 0,
  errors: {},
}
const log = () => {
  const temp = statusFile + '.' + process.pid
  fs.writeFileSync(temp, JSON.stringify(report, null, 2))
  fs.renameSync(temp, statusFile)
}
function reason(e) {
  if (e?.errorCode === 19) return 'rate-limit'
  if (e?.errorCode) return 'yinxiang-' + Number(e.errorCode)
  return /^[a-z][a-z-]{2,48}$/.test(e?.message)
    ? e.message
    : e?.name === 'TimeoutError'
      ? 'site-timeout'
      : 'operation-failed'
}
function failure(e) {
  const reasonCode = reason(e)
  report.errors[reasonCode] = (report.errors[reasonCode] || 0) + 1
  report.failed++
  return reasonCode
}
async function run() {
  const { api, account } = authorize()
  const ctx = await openBrowser()
  let pin, keys, cloud, byKey, identityHash
  const batch = new Map()
  try {
    const page = ctx.pages()[0] || (await ctx.newPage())
    const source = await identity(page)
    identityHash = digest(JSON.stringify([account, 'doubao', source]))
    pin = db.binding(identityHash, mode === '--first')
    const ids = await retryRead(() => discover(page))
    byKey = new Map(ids.map((id) => [digest(identityHash + ':' + id).slice(0, 40), id]))
    report.visible = ids.length
    report.excluded = filterDaily(byKey, daily, path.join(root, 'daily-exclude.txt'))
    keys = db.select([...byKey.keys()], mode === '--first' ? 1 : 15)
    log()
    let bytes = 0
    for (const k of keys) {
      if (bytes > 80 * 1024 * 1024 || Date.now() - Date.parse(report.start) > 14 * 60 * 1000) break
      try {
        const prior = db.get(k)
        const tail = mode === '--run' && prior?.stamp && !prior.err ? db.tail(k) : null
        const data = await retryRead(() =>
          collect(page, byKey.get(k), true, tail, (phase, step, count) => {
            report.progress = { phase, step, count }
            log()
          }),
        )
        if (data.unchanged) {
          delete report.progress
          db.done(k, prior.stamp, prior.messages, prior.images, prior.missing)
          report.unchanged++
          report.checked++
          log()
          continue
        }
        const stamp = digest(JSON.stringify(data.snapshot))
        if (prior?.stamp === stamp && !prior.missing && mode !== '--verify' && mode !== '--first') {
          db.done(k, stamp, prior.messages, prior.images, prior.missing)
          db.saveTail(k, data.fingerprint)
          report.unchanged++
        } else {
          batch.set(k, { ...data, stamp })
          for (const b of data.pictures.values()) bytes += b.length
        }
      } catch (e) {
        db.fail(k, failure(e))
      } finally {
        delete report.progress
      }
      report.checked++
      log()
    }
    if ((await identity(page)) !== source) throw Error('account-changed')
  } finally {
    await ctx.close()
  }
  if (batch.size) {
    cloud = new Archive(api)
    const dest = await cloud.ready(pin)
    db.pin(dest)
    for (const [k, { snapshot, pictures, stamp, fingerprint }] of batch) {
      try {
        const reply = await cloud.save(k, snapshot, pictures)
        db.done(k, stamp, snapshot.rows.length, reply.images, reply.missing)
        db.saveTail(k, fingerprint)
        if (reply.changed) report.changed++
        else report.unchanged++
      } catch (e) {
        db.fail(k, failure(e))
        if ([19, 7, 8, 9].includes(e.errorCode)) break
      }
      log()
    }
  }
  const results = [...byKey.keys()].map((k) => db.get(k))
  const ok = results.filter((r) => r?.stamp && !r.err)
  report.confirmed = ok.length
  report.pending = results.length - ok.length
  report.messages = ok.reduce((n, r) => n + r.messages, 0)
  report.images = ok.reduce((n, r) => n + r.images, 0)
  report.missing = ok.reduce((n, r) => n + r.missing, 0)
  report.state = report.failed
    ? 'retry'
    : report.pending
      ? 'backfill'
      : report.missing
        ? 'partial'
        : 'ok'
}
async function main() {
  try {
    db.lock()
    log()
    await run()
  } catch (e) {
    if (e.message === 'already-running') process.exit(0)
    report.state = failure(e)
  } finally {
    delete report.progress
    report.end = new Date().toISOString()
    log()
    db.close()
  }
  console.log(JSON.stringify(report))
  if (report.failed) process.exitCode = 1
}
main().catch(() => {
  process.exitCode = 1
})
