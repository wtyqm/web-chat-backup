import os from 'node:os'
import { fixture, verifyFixture, verifyCloud } from './fixture.mjs'
import { Cloud, connect } from '../receiver/yinxiang/cloud.ts'
import { unpack } from '../receiver/yinxiang/format.ts'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
const ext = path.join(process.env.LOCALAPPDATA, 'WebChatBackup', 'app', 'extension')
// An isolated test manifest pre-grants only the fixture origin, avoiding an interactive permission dialog.
const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'))
manifest.host_permissions = manifest.optional_host_permissions
delete manifest.optional_host_permissions
fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest))
const id = 'dphohhljjfgcaonjifnbadnodhkllnlb'
const profile = path.join(process.env.LOCALAPPDATA, 'profile-' + process.argv[2])
const cfg = {
  executablePath: process.env.WCB_CHROME,
  headless: true,
  ignoreDefaultArgs: ['--disable-extensions'],
  args:
    process.argv[2] === 'chrome'
      ? ['--enable-unsafe-extension-debugging', '--lang=zh-CN']
      : ['--load-extension=' + ext, '--disable-extensions-except=' + ext, '--lang=zh-CN'],
}
let ctx = await chromium.launchPersistentContext(profile, cfg)
try {
  if (process.argv[2] === 'chrome') {
    const client = await ctx.browser().newBrowserCDPSession()
    console.log('load', await client.send('Extensions.loadUnpacked', { path: ext }))
    const wake = await ctx.newPage()
    await wake.goto('chrome-extension://' + id + '/panel.html')
  }
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 10000 }))
  assert.equal(sw.url(), 'chrome-extension://' + id + '/background.js')
  console.log('service worker', process.argv[2], ctx.browser()?.version())
  const panel = await ctx.newPage()
  await panel.goto('chrome-extension://' + id + '/panel.html')
  panel.on('pageerror', (e) => console.log('panel error', e.message))
  await panel.waitForTimeout(2200)
  console.log('state', await panel.locator('#context').textContent())
  const permission = await Promise.race([
    panel.evaluate(() => chrome.permissions.contains({ origins: ['https://chat.deepseek.com/*'] })),
    wait(3500).then(() => false),
  ])
  if (!permission) throw Error('permission prompt')
  const account = await panel.evaluate(async () =>
    Array.from(
      new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode('deepseek:uid:qa-user-001')),
      ),
      (v) => v.toString(16).padStart(2, '0'),
    ).join(''),
  )
  const sid = 'qa-browser-v2-20261216-' + process.argv[2]
  const route = { site: 'deepseek', account, current: true, sid, label: 'QA' }
  const request = (m) => panel.evaluate((msg) => chrome.runtime.sendMessage(msg), { ...route, ...m })
  const status = () => request({ op: 'status' })
  const init = await status()
  assert.equal(init.profile, 'webchat-qa')
  Object.assign(route, { owner: init.owner, scope: init.scope, revision: init.revision || 0 })
  const enable = init.enabled ? init : await request({ op: 'enable', choice: 'legacy', on: true })
  assert.ok(enable.enabled)
  Object.assign(route, { scope: enable.scope, revision: enable.revision })
  const p = await ctx.newPage()
  const token = fs.readFileSync(path.join(os.homedir(), '.config/yinxiang-skill/token'), 'utf8').trim()
  const api = connect(token)
  const qa = new Cloud(api, 'WebChatBackup-QA')
  const books = (await api.listNotebooks()).filter(
    (b) => b.name === qa.name && !b.published && !b.sharedNotebooks?.length,
  )
  assert.equal(books.length, 1)
  qa.book = books[0].guid
  async function verifyRound(status) {
    assert.equal(status.last.status, '已同步')
    const note = await qa.read(status.last.guid)
    const state = unpack(note.content)
    assert.equal(state.s.sid, sid)
    verifyCloud(note, state, process.argv[2], status.last.n)
    console.log('verified cloud Chinese text and title', status.last.n)
  }
  await ctx.route('https://chat.deepseek.com/**', (r) => r.fulfill(fixture(process.argv[2])))
  await p.goto('https://chat.deepseek.com/a/chat/s/' + sid)
  await verifyFixture(p, process.argv[2])
  await wait(2400)
  await p.evaluate(() => {
    const el = document.querySelector('[data-generating]')
    el.dataset.generating = 'false'
    el.querySelector('div').innerHTML = '<p>合成回答</p><pre><code>x = 42</code></pre>'
  })
  let s
  for (let i = 0; i < 24; i++) {
    await wait(700)
    s = await status()
    if ([1, 2].includes(s.last?.n) && !s.waiting && !s.buffered) break
  }
  console.log('result', s.last?.n, s.last?.status, s.pending, s.buffered, s.error || s.fault)
  assert.ok(s.last?.n >= 1)
  assert.equal(s.pending, 0)
  await verifyRound(s)
  const initial = s.last.n
  const firstUpdate = s.last.updated
  await request({ op: 'pause', off: true })
  await p.evaluate(() =>
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div class="ds-message">暂停中</div><div class="ds-message"><div class="ds-markdown">不应发送</div></div>',
    ),
  )
  await wait(3000)
  assert.equal((await status()).last.n, initial)
  assert.equal((await status()).last.updated, firstUpdate)
  console.log('pause OK')
  await request({ op: 'pause', off: false })
  await p.evaluate(() => {
    document.querySelector('textarea').value = '合成追问'
  })
  await p.locator('textarea').press('Enter')
  await p.evaluate(() => {
    document.querySelector('.ds-message:nth-last-of-type(2)').textContent = '新的提问'
    document.querySelector('.ds-message:last-of-type .ds-markdown').textContent = '新的回答'
  })
  for (let i = 0; i < 16; i++) {
    await wait(600)
    s = await status()
    if (s.last?.n === 2 && s.last.updated > firstUpdate && !s.waiting && !s.buffered) break
  }
  assert.equal(s.last?.n, 2)
  assert.ok(s.last.updated > firstUpdate)
  await verifyRound(s)
  console.log('second round', s.last?.status)
  assert.equal((await request({ op: 'enable', on: false })).enabled, false)
  assert.equal((await status()).enabled, false)
  console.log('disabled OK')
  await panel.close()
} finally {
  await ctx.close()
}
