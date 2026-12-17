import { openBrowser, identity, discover, collect } from './browser.mjs'
const ctx = await openBrowser()
try {
  const p = ctx.pages()[0],
    id = await identity(p)
  const ids = await discover(p)
  console.log('visible', ids.length)
  for (const [i, sid] of ids.entries()) {
    if (process.argv.length > 2 && !process.argv.slice(2).includes(String(i + 1))) continue
    try {
      const { snapshot: s, pictures } = await collect(p, sid)
      console.log(
        i + 1,
        s.rows.length,
        s.rows.map((x) => [x.role[0], x.text.length, x.images.length, x.files.length]).slice(0, 10),
        { images: pictures.size, unsupported: s.rows.filter((x) => x.unsupported).length },
      )
    } catch (e) {
      console.log(i + 1, /^[a-z-]+$/.test(e.message) ? e.message : e.name)
    }
  }
  console.log('account stable', (await identity(p)) === id)
} finally {
  await ctx.close()
}
