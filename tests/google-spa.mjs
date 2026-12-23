import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
const work = path.resolve(process.env.WCB_TEST_DIR || '../.codex_tmp/20261216-google-ai-mode')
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

  const site = 'google-ai-mode'
  const route = await bind(panel, site, 'tester@example.com')
  const page = await ctx.newPage()
  const origin = 'https://www.google.com/search'
  const row = (q, a) =>
    '<div data-xid="aim-mars-turn-root"><div class="Ax52xb"><span class="ilZyRc R7mRQb" role="heading">' +
    q +
    '</span><h3>AI Mode reply for ' +
    q +
    '</h3><div data-xid="VpUvz"><p><span>[Highlight start]</span>' +
    a +
    '<span>[Highlight end]</span></p><div>AI can make mistakes, so double-check responses</div><span>Copied to clipboardFailed to copy to clipboard. Try again later.</span></div><button aria-label="Copy response"></button></div></div>'
  const html = (id, body) =>
    '<button aria-label="Google Account: Tester (tester@example.com)"></button><main data-session-thread-id="' +
    id +
    '">' +
    body +
    '</main>'
  const test = row('17+25 等于几', '42')
  await ctx.route('https://www.google.com/**', (r) =>
    r.fulfill({ contentType: 'text/html; charset=utf-8', body: html('thread-01', test) }),
  )
  const out = async (n) => {
    await wait(4600)
    const all = await sw.evaluate(() => captures)
    assert.equal(all.length, n)
    return all.at(-1)
  }
  await page.goto(origin + '?q=example')
  await out(0)
  const url = (id) => origin + '?udm=50&mtid=' + id
  await page.goto(url('thread-01'))
  const first = await out(1)
  assert.equal(first.site, site)
  assert.deepEqual(
    first.messages.map((m) => m.text),
    ['17+25 等于几', '42'],
  )
  await page.evaluate(
    (body) => {
      document
        .querySelector('main')
        .insertAdjacentHTML('beforeend', body + '<button aria-label="Stop generating"></button>')
    },
    row('再加 8', '5'),
  )
  await out(1)
  await page.evaluate(() => {
    document.querySelectorAll('p')[1].textContent = '50'
    document.querySelector('[aria-label="Stop generating"]').remove()
  })
  const next = await out(2)
  assert.equal(next.sid, first.sid)
  assert.equal(next.messages.length, 4)
  // Changing only a gallery must trigger capture. Normal text omits buttons.
  await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 100
    canvas.height = 80
    const ctx = canvas.getContext('2d')
    const add = (target, color, width = 100, hidden = false) => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 100, 80)
      const button = document.createElement('button')
      const img = new Image(width, 80)
      img.src = canvas.toDataURL()
      button.hidden = hidden
      button.append(img)
      target.append(button)
    }
    const [a, b] = document.querySelectorAll('p')
    add(a, 'red')
    add(a, 'red')
    add(a, 'green', 16)
    add(a, 'black', 100, true)
    add(b, 'blue')
  })
  const photos = await out(3)
  assert.deepEqual(
    photos.messages.map((m) => m.files.length),
    [0, 1, 0, 1],
  )
  assert.deepEqual(
    photos.messages.map((m) => m.text),
    next.messages.map((m) => m.text),
  )
  const blobs = await sw.evaluate(() => globalThis.lastBlobs)
  assert.equal(Object.keys(blobs).length, 2)
  for (const f of photos.messages.flatMap((m) => m.files)) {
    const bytes = Buffer.from(blobs[f.sha], 'base64')
    assert.equal(createHash('sha256').update(bytes).digest('hex'), f.sha)
    assert.equal(bytes.length, f.size)
    assert.equal(f.mime, 'image/png')
  }
  assert.doesNotMatch(JSON.stringify(photos), /data:image/)
  await page.evaluate((u) => history.pushState({}, '', u), url('thread-02'))
  await out(3)
  await page.evaluate((body) => (document.body.innerHTML = body), html('thread-02', test))
  const other = await out(4)
  await page.evaluate((u) => {
    history.pushState({}, '', u)
    const main = document.querySelector('main')
    main.removeAttribute('data-session-thread-id')
    main.replaceWith(main.cloneNode(true))
    document.body.insertAdjacentHTML('beforeend', '<aside hidden id="BAyyLethread-03"></aside>')
  }, url('thread-03'))
  await out(4)
  await page.evaluate(
    ([u, body]) => {
      history.replaceState({}, '', u)
      document.body.innerHTML = body
    },
    [url('thread-02'), html('thread-02', test)],
  )
  assert.notEqual(other.sid, first.sid)
  await bind(panel, site, 'other@example.com')
  await page.goto(url('thread-01'))
  await out(5)
  await page.evaluate(() =>
    document
      .querySelector('button')
      .setAttribute('aria-label', 'Google Account: Other (other@example.com)'),
  )
  await page.evaluate(
    (body) => document.querySelector('main').insertAdjacentHTML('beforeend', body),
    row('private', 'no'),
  )
  await out(5)
  await panel.evaluate((x) => chrome.runtime.sendMessage(x), {
    ...route,
    op: 'pause',
    site,
    sid: first.sid,
    off: true,
  })
  await page.goto(url('thread-01'))
  await out(5)
  console.log(
    'PASS Google search exclusion, history, stream, follow-up, late images, stale DOM, same first question, account change, pause',
  )
} finally {
  await ctx.close()
}
