import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
const work = path.resolve(process.env.WCB_TEST_DIR || '../.codex_tmp/20261216-web-chat-backup-spa')
fs.mkdirSync(work, { recursive: true })
const root = fs.mkdtempSync(path.join(work, 'run-'))
const ext = path.join(root, 'extension')
fs.cpSync(process.argv[2] || 'dist/app/extension', ext, { recursive: true })
const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'))
manifest.host_permissions = manifest.optional_host_permissions
delete manifest.optional_host_permissions
manifest.permissions = manifest.permissions.filter((v) => v !== 'nativeMessaging')
fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest))
const bg = path.join(ext, 'background.js')
// Test profile has no nativeMessaging permission and no transport to the real receiver.
import { wire, bind } from './mock-native.mjs'
fs.writeFileSync(bg, wire(fs.readFileSync(bg, 'utf8')))
const cfg = {
  executablePath: process.env.WCB_CHROME,
  headless: true,
  ignoreDefaultArgs: ['--disable-extensions'],
  args:
    process.argv[3] === 'chrome'
      ? ['--enable-unsafe-extension-debugging', '--lang=zh-CN']
      : ['--load-extension=' + ext, '--disable-extensions-except=' + ext, '--lang=zh-CN'],
}
const ctx = await chromium.launchPersistentContext(path.join(root, 'profile'), cfg)
try {
  if (process.argv[3] === 'chrome') {
    const client = await ctx.browser().newBrowserCDPSession()
    const { id } = await client.send('Extensions.loadUnpacked', { path: ext })
    const wake = await ctx.newPage()
    await wake.goto('chrome-extension://' + id + '/panel.html')
  }
  console.log(ctx.browser().version())
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 8000 }))
  const panel = await ctx.newPage()
  await panel.goto(sw.url().replace('background.js', 'panel.html'))
  // Exercise registration at startup as well as the enable path.
  const route = await bind(panel, 'deepseek', 'deepseek:uid:qa-user-001')
  const p = await ctx.newPage()
  p.on('pageerror', (e) => console.log('page error', e.message))
  const html =
    '<aside data-current-user-id="qa-user-001">Account</aside><div class="ds-message">ping</div><div class="ds-message"><div class="ds-think-content"><div class="ds-markdown">private</div></div><div class="ds-markdown">pong 🏓</div><button>copy</button></div><textarea></textarea>'
  await ctx.route('https://chat.deepseek.com/**', (r) =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><title>Ping Pong Reply - DeepSeek</title><body>' + html + '</body>',
    }),
  )
  const out = async (label) => {
    await wait(3000)
    const d = await sw.evaluate(() => ({
      events: events.splice(0),
      captures: captures.map((x) => [x.sid, x.title, x.messages.map((m) => m.text)]),
    }))
    console.log(label, JSON.stringify(d.events), d.captures.length)
    return d
  }
  await p.goto('https://chat.deepseek.com/a/chat/s/first-test')
  await out('direct')
  await p.evaluate((html) => {
    history.pushState({}, '', '/a/chat/s/spa-test')
    document.body.innerHTML = html
  }, html)
  await out('in page')
  await p.goto('https://chat.deepseek.com/')
  await p.evaluate((html) => {
    history.pushState({}, '', '/a/chat/s/new-test')
    document.body.innerHTML = html
  }, html)
  await out('new')
  await p.goto('https://chat.deepseek.com/a/chat/s/busy-test')
  await p.evaluate(() => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div style="display:none" class="ds-loading">Loading</div>',
    )
  })
  await out('hidden')
  await p.goto('https://chat.deepseek.com/a/chat/s/churn-test')
  await p.evaluate(() => {
    const el = document.createElement('span')
    document.body.append(el)
    setInterval(() => (el.textContent = String(Date.now())), 300)
  })
  await out('mutations')
  await p.evaluate(() => history.pushState({}, '', '/a/chat/s/stale-test'))
  await out('old DOM after new URL')
  await panel.evaluate(
    (x) => chrome.runtime.sendMessage({ ...x, op: 'pause', sid: 'paused-test', off: true }),
    route,
  )
  await p.evaluate((html) => {
    history.pushState({}, '', '/a/chat/s/paused-test')
    document.body.innerHTML = html
  }, html)
  await out('paused')
  await p.evaluate((html) => {
    history.pushState({}, '', '/a/chat/s/fast-test')
    document.body.innerHTML = html.replace('ping', 'not captured')
    setTimeout(() => {
      history.replaceState({}, '', '/a/chat/s/last-test')
      document.body.innerHTML = html
    }, 150)
  }, html)
  const final = await out('fast swap')
  assert.deepEqual(
    final.captures,
    ['first-test', 'spa-test', 'new-test', 'busy-test', 'churn-test', 'last-test'].map((id) => [
      id,
      'Ping Pong Reply',
      ['ping', 'pong 🏓'],
    ]),
  )
  await bind(panel, 'deepseek', 'deepseek:uid:qa-user-002')
  await p.evaluate(() => (document.querySelector('aside').dataset.currentUserId = 'qa-user-002'))
  assert.equal((await out('account changed before DOM')).captures.length, 6)
  await p.evaluate(
    (body) => (document.body.innerHTML = body),
    html.replace('qa-user-001', 'qa-user-002').replace('ping', 'changed'),
  )
  assert.equal((await out('second account ready')).captures[6][2][0], 'changed')
  console.log('PASS 10 cases')
} finally {
  await ctx.close()
}
