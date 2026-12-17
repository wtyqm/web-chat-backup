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
  let p = await ctx.newPage()
  const ds = 'https://chat.deepseek.com/'
  const ai = 'https://www.google.com/search?udm=50&mtid=thread-first'
  const html =
    '<aside data-current-user-id="sample-alpha">User</aside><div class="ds-message">question</div><div class="ds-message"><div class="ds-markdown">answer</div><button>copy</button></div><textarea></textarea>'
  await ctx.route(/^https?:\/\//, (r) =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: r.request().url().startsWith(ds)
        ? r.request().url().includes('manual-case')
          ? html.slice(html.indexOf('<div'))
          : html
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

  // A manually confirmed phone survives in the binding, not in the page after it closes.
  const manualUrl = ds + 'a/chat/s/manual-case'
  await go(manualUrl)
  await visible(field('verify'))
  await field('mail').fill('15500001234')
  await field('verify').locator('button').click()
  await visible(field('first'))
  await field('first').click()
  await visible(field('auto'))
  await p.waitForTimeout(3200)
  const before = await sw.evaluate(() => ({
    captures: captures.length,
    binds: calls.filter(([op]) => op === 'bind').length,
    scope: calls.filter(([op]) => op === 'commit').at(-1)?.[3],
  }))
  assert.equal(before.captures, 2)
  await p.close()
  p = await ctx.newPage()
  await go(manualUrl)
  await visible(field('session'))
  await p.waitForTimeout(2600)
  assert.equal(await sw.evaluate(() => captures.length), before.captures)
  assert.equal(await field('auto').isVisible(), false)
  assert.equal(
    await field('resume').isVisible(),
    true,
    'reopened tab must offer explicit masked confirmation',
  )
  assert.match(await field('resume').innerText(), /1234/)
  assert.equal(await field('single').isVisible(), false, 'multiple local bindings')
  assert.equal(await field('mail').inputValue(), '')
  assert.equal(
    await ui.evaluate(async () =>
      JSON.stringify(await chrome.storage.local.get()).includes('15500001234'),
    ),
    false,
  )
  await ui.screenshot({ path: path.join(dir, 'reopen.png'), fullPage: true })
  await field('resume').click()
  await visible(field('auto'))
  await p.waitForTimeout(3200)
  assert.equal(await sw.evaluate(() => captures.length), before.captures + 1)
  assert.equal(await sw.evaluate(() => calls.filter(([op]) => op === 'bind').length), before.binds)
  assert.equal(
    await sw.evaluate(() => calls.filter(([op]) => op === 'commit').at(-1)?.[3]),
    before.scope,
  )
  await field('auto').click()
  await wait(() => document.querySelector('#deepseek [data-id=summary]').textContent.includes('已关闭'))
  await go(manualUrl)
  await visible(field('resume'))
  await field('resume').click()
  await visible(field('auto'))
  assert.equal(await field('auto').isChecked(), false)
  await p.waitForTimeout(3200)
  assert.equal(await sw.evaluate(() => captures.length), before.captures + 1)
  await go(manualUrl)
  await visible(field('resume'))
  await field('other').click()
  await visible(field('verify'))
  await field('mail').fill('15500005678')
  await field('verify').locator('button').click()
  await visible(field('first'))
  assert.match(await field('account').innerText(), /5678/)
  assert.equal(await field('resume').isVisible(), false)
  // A stale click after a reload must not select the previous document's identity.
  await go(manualUrl)
  await visible(field('resume'))
  const oldPage = await ui.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    return chrome.tabs.sendMessage(tab.id, { op: 'identity' })
  })
  assert.ok(oldPage.verificationId)
  await p.reload()
  const afterReload = await ui.evaluate(async (old) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    await chrome.tabs
      .sendMessage(tab.id, {
        op: 'verify',
        sid: old.sid,
        verificationId: old.verificationId,
        login: { account: 'a'.repeat(64), label: '•••• 1234' },
      })
      .catch(() => {})
    return chrome.tabs.sendMessage(tab.id, { op: 'identity' })
  }, oldPage)
  assert.notEqual(afterReload.verificationId, oldPage.verificationId)
  assert.equal(afterReload.identity, undefined)
  // Two different registered phones with the same last four digits are not distinguishable.
  await sw.evaluate(async () => {
    const saved = Object.values(await chrome.storage.local.get()).find((b) => b?.label === '•••• 1234')
    const account = 'f'.repeat(64)
    await chrome.storage.local.set({
      ['binding:' + saved.owner + ':deepseek:' + account]: { ...saved, account, scope: 'e'.repeat(64) },
    })
  })
  await ui.reload()
  await visible(field('verify'))
  assert.equal(await field('resume').isVisible(), false)
  await go(ds + 'a/chat/s/auto-case')
  await visible(field('auto'))
  assert.equal(await field('resume').isVisible(), false)
  console.log(
    'PASS DeepSeek manual reopen, scope reuse, no silent capture, off, different account, automatic ID',
  )
  // Start with only the original phone binding in this isolated test profile.
  await ui.goto('about:blank')
  await p.goto(manualUrl)
  await sw.evaluate(async (scope) => {
    const all = await chrome.storage.local.get()
    const keys = Object.keys(all).filter((k) => k.startsWith('binding:') && k.includes(':deepseek:'))
    const saved = all[keys.find((k) => all[k].scope === scope)]
    await chrome.storage.local.remove(keys.filter((k) => all[k].scope !== scope))
    await chrome.storage.local.set({ ['last:' + saved.owner + ':deepseek']: saved.account })
    captures.length = calls.length = 0
  }, before.scope)
  const popup = 'chrome-extension://' + id + '/panel.html'
  await ui.goto(popup)
  await visible(field('single'))
  assert.equal(await field('single').isChecked(), false)
  await ui.screenshot({ path: path.join(dir, 'single-choice.png'), fullPage: true })
  await field('single').click()
  await visible(field('auto'))
  assert.equal(await field('auto').isChecked(), false, 'choice must preserve backup off')
  assert.equal(await field('single').isChecked(), true)
  await p.waitForTimeout(2700)
  assert.equal(await sw.evaluate(() => captures.length), 0)
  assert.ok(await sw.evaluate(() => calls.some(([op]) => op === 'inspect')))
  assert.equal(await sw.evaluate(() => calls.some(([op]) => op === 'bind')), false)
  await field('auto').click()
  await visible(field('conversation'))
  await p.waitForTimeout(2800)
  assert.equal(await sw.evaluate(() => captures.length), 1)
  await field('conversation').click()
  await wait(() => document.querySelector('#deepseek [data-id=state]').innerText.includes('暂停'))
  await ui.goto('about:blank')
  await p.close()
  p = await ctx.newPage()
  await p.goto(manualUrl)
  await p.waitForTimeout(2700)
  assert.equal(await sw.evaluate(() => captures.length), 1, 'pause must persist')
  await p.goto(manualUrl + '-reopen')
  await p.waitForTimeout(2800)
  await p.evaluate(() => {
    history.pushState({}, '', '/a/chat/s/manual-case-next')
    document.body.innerHTML = document.body.innerHTML.replace('question', 'next question')
  })
  await p.waitForTimeout(2800)
  assert.deepEqual(await sw.evaluate(() => captures.map((s) => s.sid)), [
    'manual-case',
    'manual-case-reopen',
    'manual-case-next',
  ])
  assert.ok(
    await sw.evaluate(
      (scope) => calls.filter(([op]) => op === 'commit').every((v) => v[3] === scope),
      before.scope,
    ),
  )
  await ui.goto(popup)
  await visible(field('auto'))
  assert.equal(await field('accountTitle').innerText(), '默认备份账号')
  await ui.screenshot({ path: path.join(dir, 'single-on.png'), fullPage: true })
  await field('single').click()
  await visible(field('resume'))
  await go(manualUrl + '-off')
  await visible(field('resume'))
  await p.waitForTimeout(2700)
  assert.equal(await sw.evaluate(() => captures.length), 3)
  await field('single').click()
  await visible(field('auto'))
  await p.evaluate(() =>
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<aside data-current-user-id="other-user">Other</aside>',
    ),
  )
  await visible(field('first'))
  await go(manualUrl + '-after-switch')
  await visible(field('resume'))
  assert.equal(await field('single').isChecked(), false)
  await field('single').click()
  await visible(field('auto'))
  await p.evaluate(() =>
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<aside data-current-user-id="first-user">A</aside><aside data-current-user-id="second-user">B</aside>',
    ),
  )
  await visible(field('hint').filter({ hasText: '多个账号' }))
  await go(manualUrl + '-after-conflict')
  await visible(field('resume'))
  assert.equal(await sw.evaluate(() => captures.length), 3)
  // A stale popup and a second binding must both prevent silent reuse.
  const stale = await ui.evaluate(async (scope) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    const m = { site: 'deepseek', current: true, sid: 'manual-case-after-conflict' }
    const status = await chrome.runtime.sendMessage({ ...m, op: 'status' })
    return chrome.runtime.sendMessage({
      ...m,
      op: 'single',
      owner: status.owner,
      scope,
      label: status.saved.label,
      tabId: tab.id,
      verificationId: 'stale',
      on: true,
    })
  }, before.scope)
  assert.match(stale.fault, /页面或登录账号已变化/)
  await field('single').click()
  await visible(field('auto'))
  await sw.evaluate(async () => {
    const { deepseekSingle: route } = await chrome.storage.local.get('deepseekSingle')
    const account = 'e'.repeat(64)
    await chrome.storage.local.set({
      ['binding:' + route.owner + ':deepseek:' + account]: {
        ...route,
        account,
        scope: account,
        label: '•••• 4321',
      },
    })
  })
  await go(manualUrl + '-second-binding')
  await visible(field('resume'))
  assert.equal(await field('single').isVisible(), false)
  await p.waitForTimeout(2800)
  assert.equal(await sw.evaluate(() => captures.length), 3)
  assert.equal(
    await sw.evaluate(async () => (await chrome.storage.local.get('deepseekSingle')).deepseekSingle),
    undefined,
  )
  console.log(
    'PASS single-account opt-in, inspect, pause, popup-free reopen + SPA, disable, switch, conflict',
  )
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
