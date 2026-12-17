// Standalone headless browser test. All requests are fulfilled locally.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { fixture, verifyFixture } from './fixture.mjs'
const b = await chromium.launch({
  executablePath: process.env.WCB_CHROME,
  headless: true,
  args: ['--lang=zh-CN'],
})
try {
  const page = await b.newPage({ locale: 'zh-CN' })
  let legacy = true
  await page.route('**/*', (r) => {
    const source = fixture('chrome')
    if (legacy) {
      source.contentType = 'text/html'
      source.body = source.body.replace('<meta charset="utf-8">', '')
    }
    return r.fulfill(source)
  })
  await page.goto('https://example.invalid/old')
  console.log(
    'before',
    await page.evaluate(() => document.characterSet),
    await page.title(),
    await page.locator('.ds-message').first().innerText(),
  )
  legacy = false
  await page.goto('https://example.invalid/new')
  await verifyFixture(page, 'chrome')
  assert.equal(await page.locator('.ds-markdown').first().innerText(), '半段')
  console.log(
    'after',
    await page.evaluate(() => document.characterSet),
    await page.title(),
    await page.locator('.ds-message').first().innerText(),
  )
} finally {
  await b.close()
}
