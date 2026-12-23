import { googleImageLimit } from './google.ts'
export type FileRef = {
  name: string
  size?: number
  mime?: string
  sha?: string
  md5?: string
  reason?: string
  id?: string
}
export type Message = {
  id?: string
  role: 'user' | 'assistant'
  text: string
  files: FileRef[]
  state?: string
}
export type Snapshot = {
  site: 'deepseek' | 'google-ai-mode'
  sid: string
  title: string
  messages: Message[]
  googleTime?: number
  googleState?: string
  action?: number
  event?: string
  source: 'zip' | 'web'
  partial?: boolean
}
export const HOST = 'cn.agenttools.webchat'
export const ID = 'dphohhljjfgcaonjifnbadnodhkllnlb'
export const MAX_FILE = 100 * 1024 * 1024
export function check(s: Snapshot) {
  if (
    !s ||
    !['deepseek', 'google-ai-mode'].includes(s.site) ||
    !['web', 'zip'].includes(s.source) ||
    typeof s.sid !== 'string' ||
    !/^[\w-]{4,150}$/.test(s.sid) ||
    typeof s.title !== 'string' ||
    s.title.length > 500 ||
    !Array.isArray(s.messages) ||
    !s.messages.length ||
    s.messages.length > 50000 ||
    (s.action != null &&
      (!Number.isSafeInteger(s.action) || s.action < 0 || s.action > Date.now() + 600000)) ||
    (s.event != null && !/^[\w-]{1,100}$/.test(s.event))
  )
    throw Error('会话格式异常')
  if (
    s.site === 'google-ai-mode' &&
    ((s.googleTime != null &&
      (!Number.isSafeInteger(s.googleTime) ||
        s.googleTime < 1704067200 ||
        s.googleTime > Date.now() / 1000 + 86400)) ||
      (s.googleState != null && !/^[0-9a-f]{64}$/.test(s.googleState)) ||
      (s.source === 'zip'
        ? !s.googleTime || !s.googleState || !/^gt-[0-9a-f]{64}$/.test(s.sid)
        : !s.sid.startsWith('g-')) ||
      s.messages.length % 2 ||
      s.messages.some(
        (m, i) =>
          m.role !== (i % 2 ? 'assistant' : 'user') ||
          !m.text?.trim() ||
          m.files?.some(
            (f) =>
              f.sha &&
              (!Number.isSafeInteger(f.size) ||
                !f.size ||
                f.size < 0 ||
                f.size > googleImageLimit ||
                !(
                  (f.mime === 'image/png' && f.name.endsWith('.png')) ||
                  (f.mime === 'image/jpeg' && f.name.endsWith('.jpg'))
                )),
          ),
      ))
  )
    throw Error('Google 会话不完整')
  for (const m of s.messages) {
    if (!['user', 'assistant'].includes(m.role) || typeof m.text !== 'string' || !Array.isArray(m.files))
      throw Error('消息格式异常')
    for (const f of m.files)
      if (
        typeof f.name !== 'string' ||
        f.name.length > 600 ||
        (f.sha && !/^[a-f0-9]{64}$/.test(f.sha)) ||
        (f.md5 && !/^[a-f0-9]{32}$/.test(f.md5)) ||
        (f.mime && !/^[\w.+-]+\/[\w.+-]+$/.test(f.mime))
      )
        throw Error('附件格式异常')
  }
  return s
}
