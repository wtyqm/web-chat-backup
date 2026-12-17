import { fingerprint, GOOGLE, isMode, identify, thread } from './sites/google-ai-mode/identity.ts'
import type { Snapshot } from '../contracts/model.ts'
export type Site = Snapshot['site']
export const origins: Record<Site, string> = {
  deepseek: 'https://chat.deepseek.com/*',
  [GOOGLE]: 'https://www.google.com/*',
}
export type Login = { account: string; label: string }
export async function context(raw = ''): Promise<{ site?: Site; sid?: string }> {
  if (isMode(raw)) return { site: GOOGLE, sid: await identify([thread(raw) || '']) }
  if (raw.startsWith('https://chat.deepseek.com/'))
    return {
      site: 'deepseek',
      sid: raw.match(/^https:\/\/chat\.deepseek\.com\/a\/chat\/s\/([\w-]+)(?:[/?#]|$)/)?.[1],
    }
  return {}
}
export const accountControls =
  'aside [data-user-id],nav [data-user-id],[data-testid="user-menu"],[data-testid="account-menu"],[aria-label*="账号"],[aria-label*="Account"],[data-current-user-id]'
// A conflict (null) must never use the single-account fallback for missing identifiers.
export async function login(site: Site): Promise<Login | undefined | null> {
  const ids = new Set<string>()
  const visible = (el: Element) =>
    el.getClientRects().length &&
    !el.closest(
      '[hidden],[aria-hidden="true"],.ds-message,[data-message-id],[data-message-author-role],[data-xid="aim-mars-turn-root"],[contenteditable=true],article,main,[role=main]',
    ) &&
    getComputedStyle(el).visibility !== 'hidden'
  const email = (value: string) => {
    const matches = value.match(/[^\s()<>@*•…]+@[a-z0-9.-]+\.[a-z]+/gi) || []
    if (!/[*•…]/.test(value)) for (const m of matches) ids.add(m.toLowerCase())
  }
  if (site === GOOGLE) {
    for (const el of document.querySelectorAll(
      'button[aria-label*="@"],a[aria-label*="@"],[role=button][aria-label*="@"]',
    )) {
      const label = el.getAttribute('aria-label') || ''
      if (visible(el) && /Google (Account|账号|帐号|帳戶|账户)/i.test(label)) email(label)
    }
  } else {
    // Only account controls outside conversation content. Never identify a user by a nickname or masked contact.
    const uids = new Set<string>()
    for (const el of document.querySelectorAll<HTMLElement>(accountControls)) {
      if (!visible(el) || el.closest('a[href*="/a/chat/s/"]')) continue
      const uid = el.dataset.currentUserId || el.dataset.userId
      if (uid && /^[a-zA-Z0-9_-]{6,100}$/.test(uid)) uids.add(uid)
      email(el.dataset.email || el.getAttribute('aria-label') || '')
    }
    if (uids.size > 1 || ids.size > 1) return null
    if (uids.size === 1) {
      const account = await fingerprint('deepseek:uid:' + Array.from(uids)[0])
      return { account, label: 'DeepSeek · ' + account.slice(0, 6) }
    }
  }
  if (ids.size !== 1) return
  const address = Array.from(ids)[0]
  const account = await fingerprint(site === GOOGLE ? address : 'deepseek:email:' + address)
  return { account, label: address.slice(0, 1) + '•••@' + address.split('@')[1] }
}
