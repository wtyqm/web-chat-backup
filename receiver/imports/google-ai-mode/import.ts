import Turndown from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import sanitize from 'sanitize-html'
import { hash } from '../../merge.ts'
import type { Queue } from '../../storage.ts'
import { check, type Snapshot, type Message } from '../../../contracts/model.ts'
import { readActivity } from './zip.ts'

const markdown = new Turndown({ codeBlockStyle: 'fenced', headingStyle: 'atx' }).use(gfm)
markdown.addRule('safeLinks', {
  filter: 'a',
  replacement: (label, node) => {
    const url = (node as HTMLElement).getAttribute('href') || ''
    if (!/^https?:\/\//i.test(url) || /[?&](?:mstk|mtid)=/i.test(url)) return label
    return '[' + label + '](' + url.replaceAll('(', '%28').replaceAll(')', '%29') + ')'
  },
})
function decode(s: string) {
  return s.replace(/&(amp|quot|#39|gt|lt|nbsp|apos|#\d{1,7}|#x[\da-f]{1,6});/gi, (_, k: string) => {
    const map: Record<string, string> = { amp: '&', quot: '"', gt: '>', lt: '<', nbsp: ' ', apos: "'" }
    return map[k] ?? String.fromCodePoint(Number(k.slice(1).replace(/^x/i, '0x')))
  })
}
// Only accept explicit time zones. A machine's time zone must never change an import key.
function seconds(raw: string) {
  const match = raw
    .trim()
    .match(/^(\d{4})年(\d{1,2})月(\d{1,2})日\s+(\d{1,2}):(\d\d):(\d\d)\s+([A-Z]+|GMT[+-]\d{2}:\d{2})$/)
  if (match) {
    const [y, m, d, h, min, sec] = match.slice(1, 7).map(Number)
    const utc = Date.UTC(y, m - 1, d, h, min, sec)
    const date = new Date(utc)
    if (
      date.getUTCFullYear() !== y ||
      date.getUTCMonth() !== m - 1 ||
      date.getUTCDate() !== d ||
      h > 23 ||
      min > 59 ||
      sec > 59
    )
      return
    const zone = match[7]
    const offset: Record<string, number> = { UTC: 0, GMT: 0, EST: -300, EDT: -240, PST: -480, PDT: -420 }
    const diff =
      zone.startsWith('GMT') && zone.length > 3
        ? (zone[3] === '-' ? -1 : 1) * (Number(zone.slice(4, 6)) * 60 + Number(zone.slice(-2)))
        : offset[zone]
    if (Number.isFinite(diff)) return utc / 1000 - diff * 60
  }
  if (/^[A-Za-z]{3} \d{1,2}, \d{4},? \d{1,2}:\d\d:\d\d (?:AM|PM) (?:UTC|GMT|EST|EDT|PST|PDT)$/.test(raw))
    return Date.parse(raw) / 1000
}
function header(head: string) {
  const match = head.match(/href="([^"]+)"[^>]*>[\s\S]*?<\/a><br\s*\/?>([^<>]+)<br\s*\/?>/i)
  if (!match) return
  const url = new URL(decode(match[1]))
  if (
    url.origin !== 'https://www.google.com' ||
    !['/', '/search'].includes(url.pathname) ||
    url.searchParams.get('udm') !== '50'
  )
    return
  const keys = url.searchParams.getAll('mstk')
  const time = seconds(decode(match[2]))
  if (!time || keys.length !== 1 || !/^[\w-]{8,4096}$/.test(keys[0])) return
  return { googleTime: time, googleState: hash(keys[0]) }
}
function content(raw: string, user: boolean) {
  if (user)
    return decode(
      sanitize(raw.replace(/<br\s*\/?>/gi, '\n'), { allowedTags: [], allowedAttributes: {} }),
    ).trim()
  const safe = sanitize(raw, {
    allowedTags: sanitize.defaults.allowedTags.concat(['hr', 'br']),
    allowedAttributes: { a: ['href'] },
    allowedSchemes: ['http', 'https'],
    allowProtocolRelative: false,
  })
  return markdown.turndown(safe).trim()
}
export function parseCards(source: string) {
  const cards = source.split(/<div\s+class="outer-cell\b/i).slice(1)
  if (!cards.length) throw Error('未找到 AI Mode 活动卡片')
  const parsed: Snapshot[] = []
  const times = new Map<number, number>(),
    states = new Map<string, number>()
  let unclassified = 0,
    irregular = 0,
    unverified = 0
  for (const card of cards) {
    try {
      const body = card.split(/<div class="content-cell\b/i, 3)[1] || ''
      const [head, ...fields] = body.split(
        /<p>\s*<strong>(Your prompt:|Search(?:&#39;|&apos;|')s response:)<\/strong>\s*<br\s*\/?>/i,
      )
      if (!fields.length) {
        unclassified++
        continue
      }
      const meta = header(head)
      if (!meta) {
        unverified++
        continue
      }
      const { googleTime, googleState } = meta
      times.set(googleTime, (times.get(googleTime) || 0) + 1)
      states.set(googleState, (states.get(googleState) || 0) + 1)
      if (
        fields.length % 4 ||
        fields.some((f, i) => i % 2 === 0 && /^Your/i.test(f) !== (i % 4 === 0))
      ) {
        irregular++
        continue
      }
      const messages: Message[] = []
      for (let i = 0; i < fields.length; i += 2) {
        const user = i % 4 === 0
        const text = content(fields[i + 1], user)
        if (!text) break
        messages.push({ role: user ? 'user' : 'assistant', text, files: [] })
      }
      if (messages.length !== fields.length / 2) {
        irregular++
        continue
      }
      parsed.push(
        check({
          site: 'google-ai-mode',
          source: 'zip',
          sid: 'gt-' + hash(String(googleTime)),
          ...meta,
          title: messages[0].text.slice(0, 110),
          messages,
        }),
      )
    } catch {
      unverified++
    }
  }
  const items = parsed.filter((s) => times.get(s.googleTime!) === 1 && states.get(s.googleState!) === 1)
  const stats = {
    cards: cards.length,
    eligible: items.length,
    turns: items.reduce((n, s) => n + s.messages.length / 2, 0),
    unclassified,
    irregular,
    unverified,
    ambiguous: parsed.length - items.length,
  }
  return { items, stats }
}
export async function prepare(file: string) {
  const { source, type } = await readActivity(file)
  if (type !== 'html') throw Error('仅支持含完整问答的 HTML 版 Google Takeout')
  return parseCards(source)
}
export function enqueue(q: Queue, batch: ReturnType<typeof parseCards>) {
  if (q.site !== 'google-ai-mode') throw Error('站点队列不匹配')
  return q.tx(() => {
    let queued = 0
    const seen = q.db.prepare(
      'SELECT rid FROM receipt WHERE rid=? UNION ALL SELECT rid FROM jobs WHERE rid=? LIMIT 1',
    )
    for (const s of batch.items) {
      const rid = hash(JSON.stringify([s.sid, s.messages]))
      if (seen.get(rid, rid)) continue
      q.insert(s, new Map(), rid)
      queued++
    }
    return { ...batch.stats, queued, skipped: batch.items.length - queued }
  })
}
