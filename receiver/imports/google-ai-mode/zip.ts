// Read-only Takeout inspection. No network, no HTML execution, no queue and no account setup.
import yauzl from 'yauzl'
import { hash } from '../../merge.ts'
export function activityPath(name: string) {
  return /^(?:Takeout\/)?(?:My Activity|我的活动(?:记录)?)\/(?:AI Mode|AI\s*模式)\/(?:My\s*Activity|我的活动(?:记录)?)\.(?:html|json)$/i.test(
    name,
  )
}
export function inspectActivity(source: string, type: 'html' | 'json') {
  const ids = new Set<string>(),
    keys = new Set<string>(),
    seen = new Set<string>()
  let entries = 0,
    prompts = 0,
    answerFields = 0,
    paired = 0,
    pairedTurns = 0,
    irregular = 0,
    unclassified = 0,
    answersOnly = 0,
    links = 0,
    repeats = 0,
    multi = 0
  function link(url: string) {
    try {
      const u = new URL(url.replace(/&amp;/gi, '&'))
      if (
        u.origin !== 'https://www.google.com' ||
        !(u.pathname === '/search' || (u.pathname === '/' && u.searchParams.get('udm') === '50'))
      )
        return
      const id = u.searchParams.get('mtid'),
        key = u.searchParams.get('mstk')
      if (id) ids.add(id)
      if (key) {
        links++
        keys.add(hash(key))
      }
    } catch {}
  }
  if (type === 'json') {
    const data = JSON.parse(source.replace(/^\ufeff/, ''))
    if (!Array.isArray(data)) throw Error('无法识别活动格式')
    for (const item of data) {
      entries++
      link(item?.titleUrl || '')
      if (item?.answer || item?.response) answerFields++
      if (item?.prompt) prompts++
      unclassified++
    }
  } else {
    for (const card of source.split(/<div\s+class="outer-cell\b/i).slice(1)) {
      entries++
      const body = card.split(/<div class="content-cell\b/i, 2)[1] || card
      const [head, ...fields] = body.split(
        /<p>\s*<strong>(Your prompt:|Search(?:&#39;|&apos;|')s response:)<\/strong>\s*<br\s*\/?>/i,
      )
      link(head.match(/href="([^"]+)"/i)?.[1] || '')
      let complete = fields.length > 0 && fields.length % 4 === 0,
        n = 0
      for (let i = 0; i < fields.length; i += 2) {
        const prompt = /^Your/i.test(fields[i])
        if (prompt) {
          n++
          prompts++
        } else answerFields++
        if (prompt !== (i % 4 === 0) || !fields[i + 1].replace(/<[^>]*>/g, '').trim()) complete = false
      }
      if (!n) {
        if (fields.length) answersOnly++
        else unclassified++
        continue
      }
      if (complete) {
        paired++
        pairedTurns += n
        if (n > 1) multi++
      } else irregular++
      const key = hash(JSON.stringify(fields))
      if (seen.has(key)) repeats++
      seen.add(key)
    }
  }
  return {
    entries,
    prompts,
    answerFields,
    paired,
    pairedTurns,
    multi,
    irregular,
    answersOnly,
    unclassified,
    links,
    distinctStateLinks: keys.size,
    threadIds: ids.size,
    repeats,
  }
}
export async function inspectTakeout(file: string) {
  const { source, type } = await readActivity(file)
  return inspectActivity(source, type)
}
export async function readActivity(file: string) {
  const zip = await new Promise<yauzl.ZipFile>((ok, no) =>
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (e, z) => (e ? no(e) : ok(z!))),
  )
  try {
    const entries: yauzl.Entry[] = []
    await new Promise<void>((ok, no) => {
      zip
        .on('error', no)
        .once('end', ok)
        .on('entry', (e: yauzl.Entry) => {
          if (activityPath(e.fileName)) entries.push(e)
          zip.readEntry()
        })
      zip.readEntry()
    })
    if (entries.length !== 1) throw Error('需恰好一份 AI Mode 活动文件')
    const e = entries[0],
      limit = 64 * 1024 * 1024
    if (e.isEncrypted() || e.uncompressedSize > limit) throw Error('加密或过大的活动文件')
    const stream = await new Promise<NodeJS.ReadableStream>((ok, no) =>
      zip.openReadStream(e, (err, r) => (err ? no(err) : ok(r!))),
    )
    const buffers: Buffer[] = []
    let bytes = 0
    for await (const b of stream) {
      bytes += b.length
      if (bytes > limit) throw Error('活动文件过大')
      buffers.push(Buffer.isBuffer(b) ? b : Buffer.from(b))
    }
    return {
      source: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(buffers)),
      type: /\.json$/i.test(e.fileName) ? ('json' as const) : ('html' as const),
    }
  } finally {
    zip.close()
  }
}
