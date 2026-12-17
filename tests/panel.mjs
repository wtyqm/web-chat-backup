// Isolated Chrome, synthetic pages, no access to native messaging.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { wire } from './mock-native.mjs'
const dir = path.resolve(process.env.WCB_TEST_DIR || '../.codex_tmp/20261217-account-backup/test')
fs.mkdirSync(dir, { recursive: true })
const root = fs.mkdtempSync(path.join(dir, 'ui-')),
  ext = path.join(root, 'extension')
fs.cpSync('dist/app/extension', ext, { recursive: true })
const file = (f) => path.join(ext, f)
const manifest = JSON.parse(fs.readFileSync(file('manifest.json'), 'utf8'))
manifest.host_permissions = manifest.optional_host_permissions
delete manifest.optional_host_permissions
manifest.permissions = manifest.permissions.filter((x) => x !== 'nativeMessaging')
fs.writeFileSync(file('manifest.json'), JSON.stringify(manifest))
fs.writeFileSync(file('background.js'), wire(fs.readFileSync(file('background.js'), 'utf8')))
// An extension page instead of a transient popup. Only replace the active-tab query in the test copy.
fs.writeFileSync(
  file('panel.js'),
  `const findTabs=chrome.tabs.query.bind(chrome.tabs);chrome.tabs.query=async q=>q.active?(await findTabs({})).filter(t=>t.url?.startsWith('https:')):findTabs(q);\n` +
    fs.readFileSync(file('panel.js'), 'utf8'),
)
const ctx = await chromium.launchPersistentContext(path.join(root, 'profile'), {
  headless: true,
  executablePath: process.env.WCB_CHROME,
  ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--enable-unsafe-extension-debugging', '--lang=zh-CN'],
})
try {
  const session = await ctx.browser().newBrowserCDPSession()
  const { id } = await session.send('Extensions.loadUnpacked', { path: ext })
  const p = await ctx.newPage()
  const ds = 'https://chat.deepseek.com/'
  const ai = 'https://www.google.com/search?udm=50&mtid=thread-first'
  const html =
    '<aside data-current-user-id="sample-alpha">User</aside><div class="ds-message">question</div><div class="ds-message"><div class="ds-markdown">answer</div><button>copy</button></div><textarea></textarea>'
  await ctx.route(/^https?:\/\//, (r) =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: r.request().url().startsWith(ds)
        ? html
        : '<button aria-label="Google Account: Tester (tester@example.com)">G</button>',
    }),
  )
  await p.goto(ds)
  const ui = await ctx.newPage()
  ui.on('console', (m) => console.log('console', m.text()))
  await ui.setViewportSize({ width: 374, height: 600 })
  const errors = []
  ui.on('pageerror', (e) => errors.push(e.message))
  ui.on('dialog', (d) => d.accept())
  await ui.goto('chrome-extension://' + id + '/panel.html')
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'))
  const field = (key, site = 'deepseek') => ui.locator('#' + site + ' [data-id="' + key + '"]')
  const visible = async (locator) => locator.waitFor({ state: 'visible', timeout: 12500 })
  const go = async (url) => {
    await p.goto(url)
    assert.equal(p.url(), url)
    await ui.reload()
  }
  const wait = async (fn) => ui.waitForFunction(fn, null, { timeout: 13000 })
  await visible(field('first'))
  assert.equal(await field('session').isVisible(), false)
  assert.equal(await ui.locator('#google-ai-mode').evaluate((e) => e.open), false)
  await field('first').click()
  await visible(field('auto'))
  assert.ok(await field('auto').isChecked())
  await go(ds + 'a/chat/s/first-conversation')
  await visible(field('conversation'))
  await p.waitForTimeout(4200)
  assert.equal(await sw.evaluate(() => captures.length), 1)
  await ui.screenshot({ path: path.join(dir, 'deepseek.png'), fullPage: true })
  // A manual retry with no pending jobs must not force a new page capture.
  await field('sync').click()
  await p.waitForTimeout(3000)
  assert.ok(await sw.evaluate(() => calls.some(([op]) => op === 'retry')))
  assert.equal(await sw.evaluate(() => events.filter(([op]) => op === 'capture').length), 1)
  assert.equal(await sw.evaluate(() => captures.length), 1)

  // Submit a two-part transfer from the same isolated world as the content script.
  const attachment = () =>
    sw.evaluate(async () => {
      const [id, binding] = [...bindings][0]
      const tab = (await chrome.tabs.query({ url: 'https://chat.deepseek.com/*' }))[0]
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [
          { account: id.split(':')[1], scope: binding.scope, sid: 'first-conversation' },
          captures[0],
        ],
        func: async (route, snapshot) => {
          const ticket = crypto.randomUUID()
          const chunks = []
          const data = JSON.stringify({ sample: 'A'.repeat(2020000) })
          for (let i = 0; i < 2; i++) {
            const key = 'piece:' + ticket + ':' + i
            const part = await chrome.runtime.sendMessage({
              ...route,
              op: 'blob',
              key,
              data: data.slice(i * 2000000, (i + 1) * 2000000),
            })
            if (!part.enabled) return { part }
            chunks.push(key)
          }
          return chrome.runtime.sendMessage({
            ...route,
            op: 'capture',
            inspect: false,
            snapshot,
            chunks,
          })
        },
      })
      return result
    })
  assert.equal((await attachment()).enabled, true)
  await p.waitForTimeout(1200)
  assert.equal(await sw.evaluate(() => captures.length), 2)
  await sw.evaluate(() => captures.pop())

  // Simulate a remote disable while the enabled polling cache is still fresh.
  await sw.evaluate(() => {
    const [key, binding] = [...bindings][0]
    bindings.set(key, { ...binding, on: false, revision: binding.revision + 1 })
    calls.length = 0
  })
  assert.match((await attachment()).fault, /备份设置已变化/)
  assert.equal(
    await sw.evaluate(async () =>
      (await chrome.storage.local.getKeys()).some((k) => k.startsWith('piece:')),
    ),
    false,
  )
  await p.evaluate(() => (document.querySelector('.ds-markdown').textContent = 'new answer'))
  await wait(() => document.querySelector('#deepseek [data-id=summary]').textContent.includes('已关闭'))
  assert.equal(await field('auto').isChecked(), false)
  assert.ok(await sw.evaluate(() => calls.some(([op]) => op === 'lookup')))
  assert.equal(await sw.evaluate(() => calls.some(([op]) => ['part', 'commit'].includes(op))), false)
  assert.equal(await sw.evaluate(() => captures.length), 1)
  assert.equal(
    await sw.evaluate(async () =>
      (await chrome.storage.local.getKeys()).some((k) => k.startsWith('pending:')),
    ),
    false,
  )
  await go(ds)
  await visible(field('auto'))
  assert.equal(await field('auto').isChecked(), false)
  await field('auto').click()
  await wait(() => document.querySelector('#deepseek [data-id=summary]').textContent.includes('已启用'))
  await go(ai)
  await visible(field('first', 'google-ai-mode'))
  await field('first', 'google-ai-mode').click()
  await visible(field('auto', 'google-ai-mode'))
  assert.equal(await ui.locator('.card').first().getAttribute('id'), 'google-ai-mode')
  await p.waitForTimeout(4000)
  await ui.screenshot({ path: path.join(dir, 'google.png'), fullPage: true })
  await go('https://www.google.com/search?q=ordinary')
  await wait(() => document.querySelector('#context').textContent.includes('不支持'))
  await visible(ui.getByText('已启用 · 待传 0').first())
  assert.equal(await ui.locator('.card[open]').count(), 0)
  await ui.screenshot({ path: path.join(dir, 'other.png'), fullPage: true })
  await ui.locator('#deepseek>summary').click()
  await visible(field('sync'))
  await sw.evaluate(() => {
    calls.length = 0
    for (const [key, v] of bindings) queues.set(v.scope, key.startsWith('deepseek') ? 13 : 3)
  })
  await field('sync').click()
  await p.waitForTimeout(750)
  const check = await sw.evaluate(() => ({
    ticks: calls.filter((v) => v[0] === 'tick').map((v) => v[1]),
    remaining: [...queues.values()],
  }))
  assert.deepEqual(check.ticks, Array(13).fill('deepseek'))
  assert.deepEqual(check.remaining, [0, 3])
  await field('zip').click()
  await visible(ui.getByText('已取消'))
  assert.equal(await sw.evaluate(() => calls.filter((v) => v[0] === 'import').at(-1)?.[1]), 'deepseek')
  await ui.reload()
  await wait(() => document.querySelector('#context').textContent.includes('不支持'))
  await ui.locator('#deepseek>summary').click()
  await visible(field('lastImport').filter({ hasText: '已取消' }))
  // Drop the popup's message channel before the simulated system picker returns.
  await sw.evaluate(() => {
    globalThis.importStarted = new Promise((hold) => {
      importReplies.push({ hold, stats: { queued: 2, skipped: 1, failed: 3, missing: 4 } })
    })
  })
  await field('zip').click()
  await sw.evaluate(() => importStarted)
  await ui.reload()
  await sw.evaluate(() => finishImport())
  await wait(() => document.querySelector('#context').textContent.includes('不支持'))
  await ui.locator('#deepseek>summary').click()
  await visible(field('lastImport').filter({ hasText: '已入队 2，跳过 1，未导入 3，缺少原件 4' }))
  assert.equal(await field('lastImport', 'google-ai-mode').textContent(), '')
  await sw.evaluate(() => importReplies.push({ error: '导出包不完整' }))
  await field('zip').click()
  await visible(field('lastImport').filter({ hasText: '导出包不完整' }))
  await go(ds + 'a/chat/s/second-conversation')
  await visible(field('auto'))
  await visible(field('lastImport').filter({ hasText: '导出包不完整' }))
  await field('auto').click()
  await wait(() => !document.querySelector('#deepseek [data-id=auto]').checked)
  await p.waitForTimeout(3300)
  assert.ok(await sw.evaluate(() => calls.some((v) => v[0] === 'inspect')))
  await p.evaluate(() => (document.querySelector('aside').dataset.currentUserId = 'other-user'))
  await visible(field('first'))
  assert.equal(await field('lastImport').textContent(), '')
  assert.equal(await sw.evaluate(() => captures.length), 1)
  await p.evaluate(() => (document.querySelector('aside').dataset.currentUserId = 'sample-alpha'))
  await visible(field('auto'))
  assert.equal(await field('auto').isChecked(), false)
  await p.evaluate(() => document.querySelector('aside').remove())
  await visible(field('verify'))
  assert.equal(await field('auto').isVisible(), false)
  await field('mail').fill('another@example.com')
  await field('verify').locator('button').click()
  await visible(field('first'))
  assert.match(await field('account').innerText(), /a•••@example.com/)
  await p.evaluate(() => history.pushState({}, '', '/a/chat/s/third-conversation'))
  await visible(field('verify'))
  assert.equal(await sw.evaluate(() => captures.length), 1)
  assert.deepEqual(errors, [])
  console.log(
    'PASS popup: first consent, queue-only retry, remote disable, layout, 13+3 isolation, persistent ZIP outcomes, off/inspect, switch, unknown',
  )
} catch (e) {
  console.log(
    'panel',
    await ctx
      .pages()
      .at(-1)
      .locator('body')
      .innerText()
      .catch(() => 'unavailable'),
  )
  throw e
} finally {
  await ctx.close()
}
