import type { FileRef, Message, Snapshot } from '../contracts/model.ts'
import { createHash } from 'node:crypto'
import { cleanPrompt, googleAnswer } from '../contracts/google.ts'
export const hash = (s: string | Buffer, alg = 'sha256') => createHash(alg).update(s).digest('hex')
export const keyFor = (scope: string, s: Snapshot) =>
  hash(JSON.stringify([scope, s.site, s.sid])).slice(0, 40)
function equal(a: Message, b: Message) {
  if (a.role !== b.role) return false
  if (a.id && b.id) return a.id === b.id
  const plain = (x: string) =>
    x
      .normalize()
      .replace(/\n\n参考链接\n[\s\S]*$/, '')
      .replace(/\[([^\]]+)\]\(https?:\/\/[^)]*\)/g, '$1')
      .replace(/[\s*_~`#|>\\]/g, '')
  return plain(a.text) === plain(b.text) && (!!a.text || a.files[0]?.name === b.files[0]?.name)
}
function combine(a: Message, b: Message, preferB: boolean): Message {
  const files: FileRef[] = structuredClone(a.files)
  for (const f of b.files) {
    const i = files.findIndex(
      (x) =>
        (f.sha && f.sha === x.sha) ||
        (f.id && f.id === x.id) ||
        (x.name === f.name && (!x.sha || !f.sha) && (!x.size || !f.size || x.size === f.size)),
    )
    if (i < 0) files.push(f)
    else if (!files[i].sha && f.sha) files[i] = f
  }
  const best = preferB || (a.state && !b.state) ? b : a
  return { ...best, id: best.id || a.id || b.id, files }
}
export const promptKey = (s: Snapshot) =>
  hash(cleanPrompt(s.messages[0].text).normalize().replace(/\s+/g, ' ').trim())
// Takeout omits some inline citations. Only compare renderings after identity
// verification. Never replace stored answers using this relaxed comparison.
function corresponding(x: string, y: string) {
  if (x === y) return true
  const tidy = (t: string) =>
    t
      .normalize()
      .replace(/\[([^\]]*)\]\(https?:\/\/[^)]*\)/g, '$1')
      .replace(/[\s*\x60#]/g, '')
  const a = tidy(x),
    b = tidy(y)
  if (a === b) return true
  if (
    Math.min(a.length, b.length) < 100 ||
    Math.max(a.length, b.length) > 2 * Math.min(a.length, b.length)
  )
    return false
  const shorter = a.length <= b.length ? a : b,
    longer = a.length > b.length ? a : b
  const grams = new Set<string>()
  for (let i = 0; i <= longer.length - 10; i++) grams.add(longer.slice(i, i + 10))
  let matches = 0
  for (let i = 0; i <= shorter.length - 10; i++) if (grams.has(shorter.slice(i, i + 10))) matches++
  return matches >= 0.7 * (shorter.length - 9)
}
export function googleText(m: Message) {
  return m.role === 'assistant' ? googleAnswer(m.text) : m.text
}
// Transfer only files for aligned messages. Keep cloud metadata on replay and
// never give sync's mutable upload bookkeeping a reference to the input.
function supplement(base: Message, extra: Message, extend = false): Message {
  const files = structuredClone(base.files)
  for (const f of extra.files) {
    if (f.sha && files.some((x) => x.sha === f.sha)) continue
    const i = files.findIndex((x) => x.name === f.name || (f.id && x.id === f.id))
    if (i >= 0 && !files[i].sha && f.sha) files[i] = structuredClone(f)
    else if (i < 0 || f.sha) files.push(structuredClone(f))
  }
  return { ...(extend ? extra : base), files }
}
export function mergeGoogleSources(old: Snapshot, incoming: Snapshot) {
  if (
    old.site !== 'google-ai-mode' ||
    old.site !== incoming.site ||
    old.source === incoming.source ||
    !(
      (old.googleTime && old.googleTime === incoming.googleTime) ||
      (old.googleState && old.googleState === incoming.googleState)
    )
  )
    throw Error('Google 导出身份待核对')
  const a = old.messages,
    b = incoming.messages
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = googleText(a[i]),
      y = googleText(b[i])
    if (
      i % 2 === 0
        ? x.normalize().replace(/\s+/g, ' ').trim() !== y.normalize().replace(/\s+/g, ' ').trim()
        : !corresponding(x, y)
    )
      throw Error('Google 导出问答不一致，待核对')
  }
  const messages = a.map((m, i) => (b[i] ? supplement(m, b[i]) : m))
  if (a.length >= b.length) return { ...old, messages }
  return {
    ...old,
    messages: [...messages, ...structuredClone(b.slice(a.length))],
    partial: !!incoming.partial,
  }
}
// Align a loaded window with a full transcript. A detached window never erases a known prefix.
export function merge(old: Snapshot | undefined, incoming: Snapshot): Snapshot {
  if (!old) return { ...structuredClone(incoming), partial: !!incoming.partial }
  if (old.sid !== incoming.sid || old.site !== incoming.site) throw Error('会话不匹配')
  const a = old.messages,
    b = incoming.messages
  if (old.site === 'google-ai-mode') {
    const cleanHistory = (s: Snapshot) => ({
      ...s,
      messages: s.messages.map((m) => (m.role === 'user' ? { ...m, text: cleanPrompt(m.text) } : m)),
    })
    if ([a, b].some((list) => list.some((m) => m.role === 'user' && cleanPrompt(m.text) !== m.text))) {
      return merge(cleanHistory(old), cleanHistory(incoming))
    }
    if (old.source !== incoming.source) return mergeGoogleSources(old, incoming)
    // A history page can pause after rendering part of its last answer.
    const completes = (short: Message[], long: Message[]) =>
      short.length <= long.length &&
      short.at(-1)!.text.length >= 80 &&
      short.every(
        (m, i) =>
          m.role === long[i].role &&
          (i === short.length - 1
            ? googleText(long[i]).length > googleText(m).length &&
              googleText(long[i]).startsWith(googleText(m))
            : googleText(m) === googleText(long[i])),
      )
    if (completes(a, b))
      return {
        ...incoming,
        messages: b.map((m, i) => (a[i] ? supplement(a[i], m, i === a.length - 1) : structuredClone(m))),
        partial: !!incoming.partial,
      }
    if (completes(b, a)) return { ...old, messages: a.map((m, i) => (b[i] ? supplement(m, b[i]) : m)) }
    // Fix 0.2.0 wrappers only with a verified prompt and an identical clean answer.
    if (
      a.length === 2 &&
      b.length >= 2 &&
      !incoming.partial &&
      a[0].text.split('AI Mode reply for ')[0].trim() === b[0].text &&
      a[0].text.includes('AI Mode reply for ' + b[0].text) &&
      a[1].text.includes('Copied to clipboardFailed to copy to clipboard.') &&
      equal(
        {
          ...a[1],
          text: a[1].text
            .split('\n\nAI can make mistakes, so double-check responses')[0]
            .replace(/\\\[Highlight (?:start|end)\\\]/g, ''),
        },
        b[1],
      )
    )
      return {
        ...incoming,
        messages: b.map((m, i) => (a[i] ? supplement(a[i], m, true) : structuredClone(m))),
        partial: false,
      }
    // Only extend a verified sequence. A stale tab must never truncate the cloud copy.
    const includesAt = (whole: Message[], part: Message[], start: number) =>
      part.every(
        (m, i) => whole[start + i]?.role === m.role && googleText(whole[start + i]) === googleText(m),
      )
    const keep = a.length >= b.length
    const [whole, part] = keep ? [a, b] : [b, a]
    const partial = keep ? incoming.partial : old.partial
    let start = -1
    for (let i = 0; i <= whole.length - part.length; i += 2) {
      if (includesAt(whole, part, i)) {
        if (start >= 0 && part.some((m) => m.files.length)) throw Error('Google 图片轮次不唯一，待核对')
        if (start < 0) start = i
      }
      if (!partial) break
    }
    if (start >= 0)
      return {
        ...(keep ? old : incoming),
        messages: whole.map((m, i) => {
          const other = part[i - start]
          if (!other) return structuredClone(m)
          return keep ? supplement(m, other) : supplement(other, m)
        }),
        partial: !!old.partial && ((keep && b.length !== a.length) || !!incoming.partial),
      }
    throw Error('Google 历史片段不一致，待核对')
  }
  const newer =
    !!incoming.action &&
    (incoming.action > (old.action || 0) ||
      (incoming.action === old.action && (incoming.event || '') > (old.event || '')))
  const stale = !!incoming.action && !!old.action && incoming.action < old.action
  let offset = 0
  if (!equal(a[0], b[0]) || old.partial || incoming.partial) {
    let max = 0,
      ties = 0
    for (let d = 1 - b.length; d < a.length; d++) {
      let i = Math.max(d, 0),
        start = i
      while (i < a.length && i - d < b.length && equal(a[i], b[i - d])) i++
      let score = i - start
      if (score > max) {
        max = score
        offset = d
        ties = 1
      } else if (score === max && score) ties++
    }
    if (ties > 1 && !equal(a[0], b[0])) throw Error('重复上下文，待完整会话核对')
    if (!max && (incoming.partial || old.partial)) throw Error('历史片段无法定位')
  }
  const result: Message[] = offset < 0 ? b.slice(0, -offset) : a.slice(0, offset)
  let i = Math.max(offset, 0),
    j = Math.max(-offset, 0)
  while (i < a.length && j < b.length && equal(a[i], b[j])) {
    result.push(combine(a[i++], b[j++], newer))
  }
  const diverges = i < a.length && j < b.length
  if (diverges) {
    if (
      !newer &&
      !old.action &&
      !incoming.action &&
      old.source === 'web' &&
      incoming.source === 'zip' &&
      i === 0
    )
      throw Error('分支不一致，待网页核对')
    result.push(...(newer ? b.slice(j) : a.slice(i)))
  } else if (i < a.length) {
    if (!newer || incoming.partial) result.push(...a.slice(i))
  } else if (j < b.length && !stale) result.push(...b.slice(j))
  const main = newer ? incoming : old
  return {
    ...main,
    messages: result,
    partial: !!(old.partial && incoming.partial),
    title: main.title || incoming.title,
  }
}
