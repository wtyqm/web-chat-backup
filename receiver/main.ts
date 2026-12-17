import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { Queue } from './storage.ts'
import { ID } from '../contracts/model.ts'
import { Cloud, connect } from './yinxiang/cloud.ts'
import { qa, target, googleTarget } from './yinxiang/notebook.ts'
import { hash } from './merge.ts'
import { prepare, enqueue } from './imports/google-ai-mode/import.ts'
import { importZip } from './imports/deepseek/zip.ts'
const dir = path.join(process.env.LOCALAPPDATA!, 'WebChatBackup', 'data')
const cli = process.argv[2]
const native = cli === 'chrome-extension://' + ID + '/'
if (
  !native &&
  ![
    '--google-preview',
    '--google-import',
    '--google-drain',
    '--import',
    '--drain',
    '--status',
    '--validate',
    '--auth',
    '--check-notebook',
  ].includes(cli)
)
  process.exit(2)
if (native) console.log = () => {} // SDK diagnostics must never corrupt native framing
function powershell(script: string) {
  const proc = spawnSync(
    path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-STA',
      '-NonInteractive',
      '-Command',
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference='Stop';" + script,
    ],
    {
      windowsHide: true,
      encoding: 'utf8',
      cwd: dir,
      env: {
        ...process.env,
        PSModulePath: path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/Modules'),
      },
    },
  )
  if (proc.status !== 0) {
    if (!native)
      console.error(
        'PowerShell',
        proc.status,
        proc.error?.message?.split(' ')[0],
        proc.stderr?.match(/FullyQualifiedErrorId\s*:\s*([\w.,]+)/)?.[1],
      )
    throw Error('请先运行本机授权设置')
  }
  return proc.stdout.replace(/^\ufeff/, '').trim()
}
let queue: Queue | undefined,
  cloud: Cloud | undefined,
  activeScope = ''
function setup(profile?: string) {
  if (profile !== undefined && !/^[\w-]{1,40}$/.test(profile)) throw Error('Google 账号代号无效')
  const conf = path.join(dir, 'config.json')
  if (!fs.existsSync(conf)) throw Error('请先运行本机授权设置')
  const cfg = JSON.parse(fs.readFileSync(conf, 'utf8').replace(/^\ufeff/, ''))
  const scope = hash(
    JSON.stringify(profile ? [cfg.account, 'google-ai-mode', profile] : [cfg.account, cfg.profile]),
  )
  if (!queue || scope !== activeScope) {
    queue?.db.close()
    queue = new Queue(path.join(dir, scope + '.sqlite'), scope, profile ? 'google-ai-mode' : 'deepseek')
    queue.cleanup()
    cloud = undefined
    activeScope = scope
  }
  return queue
}
function online(q: Queue) {
  if (!cloud) {
    const token = powershell(
      "$s=Get-Content -Raw -LiteralPath (Join-Path $env:LOCALAPPDATA 'WebChatBackup/data/auth.dpapi') | ConvertTo-SecureString;[Net.NetworkCredential]::new('', $s).Password",
    )
    const conf = JSON.parse(
      fs.readFileSync(path.join(dir, 'config.json'), 'utf8').replace(/^\ufeff/, ''),
    )
    if (accountKey(token) !== conf.account) throw Error('授权账号不匹配')
    if (conf.profile === 'webchat-qa' && q.site === 'google-ai-mode') throw Error('验收配置禁止正式同步')
    if (q !== queue) throw Error('配置已变更')
    cloud = new Cloud(
      connect(token),
      q.site === 'google-ai-mode' ? googleTarget : conf.profile === 'webchat-qa' ? qa : target,
      undefined,
      q,
    )
  }
  return cloud
}
function accountKey(token: string) {
  const id = token.match(/(?:^|:)U=([\w-]+)/i)?.[1]
  if (!id) throw Error('授权格式无效')
  return hash(id)
}
function why(e: any): string {
  if ([8, 9, 3].includes(e?.errorCode)) return '请重新授权'
  if (e?.errorCode === 19) return '服务限流，稍后重试'
  if (e?.errorCode === 7) return '上传额度不足，待重试'
  if (e?.errorCode === 2)
    return /^Note\.title$/i.test(e.parameter || '') ? '笔记标题格式不符合要求' : '笔记字段格式不符合要求'
  if (e?.errorCode === 11) return '笔记格式校验失败'
  if (e?.errorCode === 6) return '笔记容量受限，待核对'
  if (/^(?:[\u4e00-\u9fff]|Google )/.test(e?.message || '')) return e.message.slice(0, 60)
  return '未确认云端结果，稍后重试'
}
async function bulkTick(q: Queue) {
  if (q.site !== 'google-ai-mode') return 0
  const batch: NonNullable<ReturnType<Queue['claim']>>[] = []
  for (let i = 0; i < 16; i++) {
    const j = q.claim(true)
    if (!j) break
    batch.push(j)
  }
  if (!batch.length) return 0
  const release = () =>
    q.tx(() => {
      const reset = q.db.prepare('UPDATE jobs SET lease=NULL,due=0 WHERE id=? AND lease=?')
      for (const j of batch) reset.run(j.id, j.lease)
    })
  if (batch.length < 2) {
    release()
    return 0
  }
  try {
    const result = await online(q).bulk(batch)
    if (!result) {
      release()
      return 0
    }
    for (const j of batch) {
      const receipt = result.done.get(j.key)
      if (receipt) q.finish(j, receipt)
    }
    if (result.error) throw result.error
    return result.done.size
  } catch (e: any) {
    release()
    if (e?.errorCode === 19) {
      q.db
        .prepare('UPDATE jobs SET due=max(due,?)')
        .run(Date.now() + 1000 * (Number(e.rateLimitDuration) || 600))
      throw e
    }
    // The ordinary path can reconcile an uncertain creation or isolate one bad record.
    return 0
  }
}
async function tick(q: Queue) {
  const job = q.claim()
  if (!job) return false
  try {
    const result = await online(q).sync(job.key, job.s, (h) => q.blob(h))
    q.finish(job, result)
    return result.change
  } catch (e: any) {
    q.finish(job, undefined, why(e))
    if (e?.errorCode === 19)
      q.db
        .prepare('UPDATE jobs SET due=max(due,?)')
        .run(Date.now() + 1000 * (Number(e.rateLimitDuration) || 600))
    return 'failed'
  }
}
async function load(file: string, validate = false) {
  if (!file) return { cancelled: true }
  const q = validate ? null : setup()
  const seen = new Set<string>()
  let skipped = 0,
    images = 0,
    messages = 0
  const stats = await importZip(file, (s, blobs) => {
    messages += s.messages.length
    images += blobs.size
    const id = hash(JSON.stringify(s))
    if (seen.has(id)) {
      skipped++
      return
    }
    seen.add(id)
    if (q)
      q.tx(() => {
        if (
          q.db.prepare('SELECT rid FROM receipt WHERE rid=?').get(id) ||
          q.db.prepare('SELECT rid FROM jobs WHERE rid=?').get(id)
        ) {
          skipped++
          return
        }
        q.insert(s, blobs, id)
      })
  })
  return { ...stats, queued: stats.queued - skipped, skipped, images, messages }
}
async function handle(m: any) {
  const google = m?.site === 'google-ai-mode'
  if (m?.site && !google && m.site !== 'deepseek') throw Error('未知站点')
  if (google && (typeof m.profile !== 'string' || !m.profile || m.op === 'import'))
    throw Error('请核对 Google 账号代号')
  const q = setup(google ? m.profile : undefined)
  if (google && m.op !== 'status' && m.scope !== q.scope) throw Error('账号已变更，已保留待传数据')
  if (!m || m.v !== 1) throw Error('请更新接收程序和扩展')
  if (google) q.verifyGoogleAccount(m.account)
  if (google && m.op === 'takeout') {
    const file = powershell(
      "Add-Type -AssemblyName System.Windows.Forms;$f=New-Object Windows.Forms.OpenFileDialog;$f.Filter='Google Takeout ZIP|*.zip';if($f.ShowDialog() -eq 'OK'){$f.FileName}",
    )
    if (!file) return { stats: { cancelled: true } }
    const batch = await prepare(file)
    const { cards, eligible, turns } = batch.stats
    if (!eligible) throw Error('没有可确认的完整问答')
    const message =
      'Google AI Mode · ' +
      m.profile +
      '。共 ' +
      cards +
      ' 条活动，完整问答 ' +
      eligible +
      ' 条、' +
      turns +
      ' 轮，跳过 ' +
      (cards - eligible) +
      ' 条。请确认这是该账号的导出。是否将全部完整问答加入私有印象笔记同步队列？不上传原包、其他产品或附件。'
    if (
      powershell(
        "Add-Type -AssemblyName System.Windows.Forms;[Windows.Forms.MessageBox]::Show('" +
          message +
          "','Google Takeout','YesNo','Question','Button2')",
      ) !== 'Yes'
    )
      return { stats: { cancelled: true } }
    return { stats: enqueue(q, batch) }
  }
  if (m.op === 'part') q.part(m.t, m.i, m.data)
  else if (m.op === 'commit') q.commit(m.t, m.total, m.sha)
  else if (m.op === 'tick') {
    if (!(await bulkTick(q))) await tick(q)
  } else if (m.op === 'retry') q.db.exec('UPDATE jobs SET due=0 WHERE lease IS NULL')
  else if (m.op === 'import') {
    const file = powershell(
      "Add-Type -AssemblyName System.Windows.Forms;$f=New-Object Windows.Forms.OpenFileDialog;$f.Filter='DeepSeek ZIP|*.zip';if($f.ShowDialog() -eq 'OK'){$f.FileName}",
    )
    return { stats: await load(file) }
  } else if (m.op !== 'status') throw Error('未知操作')
  if (m.op === 'part') return {}
  return { ...q.status(m.sid), google: true, scope: q.scope }
}
function send(response: unknown) {
  const b = Buffer.from(JSON.stringify(response)),
    header = Buffer.alloc(4)
  header.writeUInt32LE(b.length)
  process.stdout.write(Buffer.concat([header, b]))
}
async function main() {
  if (native) {
    let buf = Buffer.alloc(0)
    for await (const chunk of process.stdin) {
      buf = Buffer.concat([buf, chunk])
      while (buf.length >= 4) {
        const n = buf.readUInt32LE()
        if (n > 600000) throw Error('分块过大')
        if (buf.length < 4 + n) break
        const data = buf.subarray(4, n + 4)
        buf = buf.subarray(4 + n)
        try {
          send({ ok: true, ...(await handle(JSON.parse(data.toString()))) })
        } catch (e) {
          send({ ok: false, error: why(e) })
        }
      }
    }
  } else if (cli === '--google-preview') {
    console.log((await prepare(process.argv[3])).stats)
  } else if (cli === '--google-import' || cli === '--google-drain') {
    const profile = process.argv[3]
    if (!profile) throw Error('请指定 Google 账号代号')
    const q = setup(profile)
    if (
      !q.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='google_account'")
        .get() ||
      !q.db.prepare('SELECT 1 FROM google_account WHERE id=1').get()
    )
      throw Error('请先在扩展内启用该 Google 账号')
    if (cli === '--google-import') {
      const batch = await prepare(process.argv[4])
      if (process.argv[5] !== '--confirm') throw Error('请预览并确认导出账号后再导入')
      console.log(enqueue(q, batch))
    } else {
      const stats: Record<string, number> = {}
      let n = 0
      for (;;) {
        const count = await bulkTick(q)
        if (count) {
          n += count
          stats.added = (stats.added || 0) + count
          console.log(n, stats)
          continue
        }
        const r = await tick(q)
        if (!r) break
        stats[r] = (stats[r] || 0) + 1
        if (++n % 20 === 0) console.log(n, stats)
        if (r === 'failed' && stats.failed >= 3) break
      }
      console.log(stats, { pending: q.status().pending, error: q.status().error })
    }
  } else if (cli === '--auth') {
    const profile = process.argv[3]
    if (!/^[\w-]{1,40}$/.test(profile)) throw Error('配置名称无效')
    const t = powershell(
      "$s=Get-Content -Raw -LiteralPath (Join-Path $env:LOCALAPPDATA 'WebChatBackup/data/pending.dpapi') | ConvertTo-SecureString;[Net.NetworkCredential]::new('', $s).Password",
    )
    const account = accountKey(t)
    await connect(t).listNotebooks()
    fs.renameSync(path.join(dir, 'pending.dpapi'), path.join(dir, 'auth.dpapi'))
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ profile, account }))
    console.log('授权成功')
  } else if (cli === '--import' || cli === '--validate')
    console.log(await load(process.argv[3], cli === '--validate'))
  else if (cli === '--check-notebook') {
    const q = setup()
    const book = await online(q).open(false)
    console.log({
      notebook: book.name,
      stack: book.stack,
      bound: !!q.binding(),
      pending: q.status().pending,
    })
  } else if (cli === '--status') console.log({ receiver: '0.3.0', ...setup().status() })
  else if (cli === '--drain') {
    const q = setup(),
      stats: Record<string, number> = {}
    for (;;) {
      const r = await tick(q)
      if (!r) break
      stats[r] = (stats[r] || 0) + 1
    }
    console.log(stats, q.status())
  }
}
main().catch((e) => {
  if (!native) console.error(why(e))
  process.exitCode = 1
})
