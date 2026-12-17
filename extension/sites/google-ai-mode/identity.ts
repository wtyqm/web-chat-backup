export const GOOGLE = 'google-ai-mode'
export function isMode(raw: string) {
  try {
    const u = new URL(raw)
    return (
      u.origin === 'https://www.google.com' &&
      u.pathname === '/search' &&
      u.searchParams.get('udm') === '50' &&
      !u.searchParams.has('tbm')
    )
  } catch {
    return false
  }
}
export async function fingerprint(value: string) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
    (x) => x.toString(16).padStart(2, '0'),
  ).join('')
}
export async function identify(ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length !== 1 || !/^[\w-]{8,140}$/.test(unique[0])) return
  return 'g-' + (await fingerprint('google-ai-mode:' + unique[0]))
}
export function thread(raw: string) {
  if (!isMode(raw)) return
  const ids = new URL(raw).searchParams.getAll('mtid')
  if (ids.length === 1 && /^[\w-]{8,140}$/.test(ids[0])) return ids[0]
}

// Observed Google history links encode the creation second in the first four bytes.
// Only a hint, never a substitute for a verified thread or a transcript check.
export async function googleHints(id: string, raw: string) {
  let googleTime: number | undefined
  if (/^[\w-]{22,24}$/.test(id)) {
    const b = atob(id.slice(0, 8).replace(/-/g, '+').replace(/_/g, '/'))
    const time = new DataView(Uint8Array.from(b, (c) => c.charCodeAt(0)).buffer).getUint32(0, true)
    if (time >= 1704067200 && time <= Date.now() / 1000 + 86400) googleTime = time
  }
  const keys = new URL(raw).searchParams.getAll('mstk')
  const googleState =
    keys.length === 1 && /^[\w-]{8,4096}$/.test(keys[0]) ? await fingerprint(keys[0]) : undefined
  return { googleTime, googleState }
}
