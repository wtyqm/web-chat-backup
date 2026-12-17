import test from 'node:test'
import assert from 'node:assert/strict'
test('Takeout probe only counts AI Mode records and reports no private text', async () => {
  const { inspectActivity, activityPath } = await import('../receiver/imports/google-ai-mode/zip.ts')
  assert.equal(activityPath('Takeout/My Activity/Search/MyActivity.html'), false)
  assert.equal(activityPath('Takeout/My Activity/AI Mode/MyActivity.html'), true)
  assert.equal(activityPath('Takeout/我的活动记录/AI 模式/我的活动记录.json'), true)
  const r = inspectActivity(
    '[{"title":"PRIVATE","titleUrl":"https://www.google.com/search?mtid=test-thread","time":"2026-01-01"},{"title":"PRIVATE"}]',
    'json',
  )
  assert.equal(r.entries, 2)
  assert.equal(r.threadIds, 1)
  assert.equal(r.answerFields, 0)
  assert.ok(!JSON.stringify(r).includes('PRIVATE'))
  const html = inspectActivity(
    '<div class="outer-cell mdl-cell"><a href="https://www.google.com/search?udm=50&amp;mtid=thread111">PRIVATE</a></div>',
    'html',
  )
  assert.equal(html.entries, 1)
  assert.equal(html.threadIds, 1)
  assert.ok(!JSON.stringify(html).includes('PRIVATE'))
})
test('Chinese Takeout path, root state link, multi-turn, unpaired and media only', async () => {
  const { inspectActivity, activityPath } = await import('../receiver/imports/google-ai-mode/zip.ts')
  assert.ok(activityPath('Takeout/我的活动/AI Mode/我的活动记录.html'))
  const row = '<div class="outer-cell mdl-cell"><div class="content-cell mdl-cell">'
  const q = '<p><strong>Your prompt:</strong><br>PRIVATE</p>'
  const a = '<p><strong>Search&#39;s response:</strong><br>test</p>'
  const link = '<a href="https://www.google.com/?udm=50&amp;mstk=PRIVATE">title</a>'
  const out = inspectActivity(row + link + q + a + q + a + row + q + q + a + row + 'image', 'html')
  assert.deepEqual(
    [
      out.entries,
      out.paired,
      out.pairedTurns,
      out.irregular,
      out.unclassified,
      out.links,
      out.threadIds,
    ],
    [3, 1, 2, 1, 1, 1, 0],
  )
  assert.ok(!JSON.stringify(out).includes('PRIVATE'))
})

test('import: exact header time and state, safe transcript, duplicates and queue isolation', async () => {
  const { parseCards, enqueue } = await import('../receiver/imports/google-ai-mode/import.ts')
  const { Queue } = await import('../receiver/storage.ts')
  const { googleHints } = await import('../extension/sites/google-ai-mode/identity.ts')
  const d = Buffer.alloc(17)
  d.writeUInt32LE(1797403626)
  const url = 'https://www.google.com/?udm=50&mstk=PRIVATEsecret'
  const row =
    '<div class="outer-cell mdl"><div class="content-cell mdl"><a href="' +
    url +
    '">title</a><br>2026年12月16日 01:47:06 EST<br><p><strong>Your prompt:</strong><br>a &gt; b</p><p><strong>Search&#39;s response:</strong><br><strong>yes</strong><script>secret</script></p>'
  const r = parseCards(
    row +
      row.replace('EST', 'XXX') +
      row
        .replace('Your prompt:', 'other')
        .replace('01:47:06', '01:47:07')
        .replace('PRIVATEsecret', 'PRIVATEsecond'),
  )
  assert.equal(r.items.length, 1)
  const s = r.items[0]
  assert.equal(s.messages[0].text, 'a > b')
  assert.match(s.messages[1].text, /yes/)
  assert.doesNotMatch(JSON.stringify(s), /PRIVATE|secret|mstk/)
  const hints = await googleHints(d.toString('base64url'), url)
  assert.equal(hints.googleTime, 1797403626)
  assert.equal(s.googleTime, hints.googleTime)
  assert.equal(s.googleState, hints.googleState)
  assert.equal(parseCards(row + row.replace('a &gt; b', 'other')).items.length, 0)
  const q = new Queue(':memory:', 'fake', 'google-ai-mode')
  assert.equal(enqueue(q, r).queued, 1)
  assert.equal(enqueue(q, r).queued, 0)
  assert.equal(q.status().pending, 1)
  q.db.close()
})
