import { chromium } from 'playwright-core'
const browser = await chromium.launch({ executablePath: process.env.WCB_CHROME, headless: true })
try {
  const p = await browser.newPage({ locale: 'zh-CN' })
  await p.goto('https://chat.deepseek.com/', { waitUntil: 'domcontentloaded', timeout: 25000 })
  await p.waitForTimeout(3500)
  console.log(
    p.url().split('?')[0],
    (await p.locator('body').innerText()).slice(0, 280),
    await p.locator('textarea').count(),
  )
  if (await p.locator('textarea').count()) {
    await p.locator('textarea').first().fill('请只回答数字 42。')
    await p.keyboard.press('Enter')
    await p.waitForTimeout(6500)
    console.log(p.url().split('?')[0], (await p.locator('body').innerText()).slice(-400))
    console.log(
      await p
        .locator('.ds-message, .ds-markdown, [data-message-id]')
        .evaluateAll((a) => a.map((e) => e.outerHTML.slice(0, 250))),
    )
  }
} finally {
  await browser.close()
}
