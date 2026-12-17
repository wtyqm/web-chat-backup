import assert from 'node:assert/strict'

export function fixture(browser) {
  return {
    contentType: 'text/html; charset=utf-8',
    body:
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>浏览器链路复测 ' +
      browser +
      '</title></head><body><aside data-current-user-id="qa-user-001">QA</aside><div class="ds-message">合成问题</div><div class="ds-message" data-generating="true"><div class="ds-markdown">半段</div></div><textarea></textarea></body></html>',
  }
}

export async function verifyFixture(page, browser) {
  assert.equal(await page.evaluate(() => document.characterSet), 'UTF-8')
  assert.equal(await page.title(), '浏览器链路复测 ' + browser)
  assert.equal(await page.locator('.ds-message').first().innerText(), '合成问题')
}

export function verifyCloud(note, state, browser, expectedRounds) {
  const title = '浏览器链路复测 ' + browser
  assert.equal(note.title, 'DS-' + title)
  assert.equal(state.s.title, title)
  const messages = ['合成问题', '合成回答\n\n```\nx = 42\n```', '新的提问', '新的回答']
  const actual = state.s.messages.map((m) => m.text)
  assert.deepEqual(actual, messages.slice(0, expectedRounds * 2))
  for (const text of actual) assert.ok(note.content.includes(text.split('\n')[0]))
}
