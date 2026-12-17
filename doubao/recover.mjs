import { imagePreview, cardPreview } from './preview.mjs'
import path from 'node:path'
import { Ledger } from './state.mjs'
import { Archive, authorize } from './cloud.mjs'
import { identity, root, digest, openBrowser, home } from './browser.mjs'
import { unpack } from '../receiver/yinxiang/format.ts'

// Recover only missing web previews already referenced in a verified private note.
async function run() {
  const db = new Ledger(path.join(root, 'doubao.sqlite'))
  db.lock()
  let ctx
  try {
    const { api, account } = authorize()
    ctx = await openBrowser()
    const p = ctx.pages()[0] || (await ctx.newPage())
    const id = await identity(p)
    const scope = digest(JSON.stringify([account, 'doubao', id]))
    const pin = db.binding(scope)
    if (!pin) throw Error('no-binding')
    const cloud = new Archive(api)
    await cloud.ready(pin)
    const { entries } = await cloud.directory()
    for (const [k, r] of Object.entries(entries)) {
      if (!db.get(k)?.missing) continue
      const note = await cloud.read(r.guid, true),
        state = unpack(note.content),
        s = state.s
      if (!s || state.k !== k || digest(scope + ':' + s.sid).slice(0, 40) !== k || !/^\d+$/.test(s.sid))
        throw Error('identity')
      const targets = s.rows.flatMap((x, i) =>
        x.unsupported || x.files.length || x.images.some((img) => !img.sha) ? [i] : [],
      )
      const positions = Object.fromEntries(s.rows.map((x, i) => [x.id, i]))
      const pictures = new Map()
      await p.goto(home + s.sid, { waitUntil: 'domcontentloaded', timeout: 35000 })
      const list = p
        .locator('[data-message-list-conversation="' + s.sid + '"] [data-testid=message-list] .scroller')
        .first()
      await list.waitFor({ state: 'visible' })
      await p.waitForTimeout(2000)
      let first = s.rows.length
      for (let i = 0; i < 160; i++) {
        await list.evaluate((x) => (x.scrollTop = 0))
        await p.waitForTimeout(650)
        const keys = await list
          .locator('[data-testid=message_content][data-message-id]')
          .evaluateAll((a) => a.map((x) => x.dataset.messageId))
        const indices = keys.map((x) => positions[x]).filter(Number.isInteger)
        if (indices.length) first = Math.min(...indices)
        if (i % 10 === 0) console.log('load', i, first)
        if (first <= targets[0]) break
      }
      console.log('loaded', first)
      await p.waitForTimeout(2500)
      p.setDefaultTimeout(4000)
      for (const target of targets.reverse()) {
        try {
          const row = s.rows[target]
          if (target < first || !/^\d+$/.test(row.id)) continue
          let lo = 0,
            hi = 1,
            at = (target - first) / (s.rows.length - first)
          const message = list
            .locator('[data-testid=message_content][data-message-id="' + row.id + '"]')
            .first()
          for (let attempt = 0; attempt < 16 && !(await message.count()); attempt++) {
            await list.evaluate((e, f) => (e.scrollTop = (e.scrollHeight - e.clientHeight) * f), at)
            await p.waitForTimeout(380)
            const keys = await list
              .locator('[data-testid=message_content][data-message-id]')
              .evaluateAll((a) => a.map((x) => x.dataset.messageId))
            const indices = keys
              .map((x) => positions[x])
              .filter((n) => Number.isInteger(n) && n !== s.rows.length - 1)
            if (!indices.length) continue
            if (indices[0] > target) hi = at
            else lo = at
            at = (lo + hi) / 2
          }
          if (!(await message.count())) {
            console.log('not-mounted', target)
            continue
          }
          await message.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }))
          await p.waitForTimeout(1250)
          if (!(await message.count())) {
            console.log('remounted', target)
            continue
          }
          const detail = await message.evaluate((e) => ({
            role: e.closest('[data-message-role]')?.dataset.messageRole,
            blocks: Array.from(
              e.querySelectorAll('[data-plugin-identifier]'),
              (x) => x.dataset.pluginIdentifier.match(/block_type:\d+/)?.[0],
            ),
            text: e.innerText.length,
            media: Array.from(e.querySelectorAll('img'), (i) => [
              i.naturalWidth,
              i.naturalHeight,
              i.width,
              i.height,
            ]),
            audio: e.querySelectorAll('audio').length,
            files: e.querySelectorAll('a[download]').length,
          }))
          console.log(target, JSON.stringify(detail))
          if (row.role !== detail.role || p.url().split('?')[0] !== home + s.sid) continue
          if (
            (row.unsupported || row.files.length) &&
            !row.images.some((x) => x.index === -1) &&
            detail.media.length
          ) {
            const data = await cardPreview(p, message)
            if (data) {
              pictures.set(row.id + '--1', data)
              row.images.push({ index: -1, sha: digest(data) })
              delete row.unsupported
            }
          }
          for (const im of row.images) {
            if (im.sha) continue
            const el = message.locator('img').nth(im.index)
            if (!(await el.count())) continue
            await el.evaluate((e) => {
              e.scrollIntoView({ block: 'center', behavior: 'instant' })
              e.loading = 'eager'
            })
            await p.waitForTimeout(1100)
            const data = await imagePreview(el)
            if (data) {
              im.sha = digest(data)
              pictures.set(row.id + '-' + im.index, data)
            }
          }
        } catch (e) {
          console.log(target, e.name)
        }
      }
      p.setDefaultTimeout(20000)
      if ((await identity(p)) !== id) throw Error('account-changed')
      console.log('recovered', pictures.size)
      if (pictures.size && process.argv.includes('--save')) {
        const res = await cloud.save(k, s, pictures)
        if (res.guid !== r.guid) throw Error('wrong-note')
        db.done(k, digest(JSON.stringify(s)), s.rows.length, res.images, res.missing)
        console.log('verified', res.images, res.missing)
      }
    }
  } finally {
    await ctx?.close()
    db.close()
  }
}
run().catch((e) => {
  console.error(e.name, e.code || e.errorCode || 'failed', e.stack?.match(/recover.mjs:\d+/g))
  process.exitCode = 1
})
