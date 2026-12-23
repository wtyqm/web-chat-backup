import { Cloud } from './yinxiang/cloud.ts'
import { googleTarget, qa, target } from './yinxiang/notebook.ts'
import { identityKey, legacyScope, pinAccount, resolveAccount, validHash } from './accounts.ts'
import { hash, keyFor } from './merge.ts'
import { check, type Snapshot } from '../contracts/model.ts'
import type { Queue } from './storage.ts'
import { thumbnail } from '../contracts/google.ts'

// Chrome native messaging limits replies to 1 MiB including base64 and JSON.
// Never put a signed thumbnail URL in the queue, note or diagnostic messages.
export async function readThumbnail(url: string) {
  if (!thumbnail(url)) return {}
  const max = 700 * 1024
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
      headers: { accept: 'image/png,image/jpeg,image/webp,image/gif' },
    })
    const mime = response.headers.get('content-type')?.split(';')[0]
    if (
      !response.ok ||
      !response.body ||
      !mime ||
      !/^image\/(png|jpeg|webp|gif)$/.test(mime) ||
      Number(response.headers.get('content-length')) > max
    ) {
      await response.body?.cancel()
      return {}
    }
    const parts: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > max) return {}
      parts.push(chunk)
    }
    return { image: 'data:' + mime + ';base64,' + Buffer.concat(parts).toString('base64') }
  } catch {
    return {}
  }
}

export type Config = { account: string; profile: string; automatic?: boolean }
type Site = Snapshot['site']
export class Bridge {
  private inspections = new Map<string, { expires: number; parts: Buffer[] }>()
  private registries = new Map<string, Cloud>()
  private openQueue: (site: Site, scope: string) => Queue
  private connect: (cfg: Config) => any
  constructor(openQueue: (site: Site, scope: string) => Queue, connect: (cfg: Config) => any) {
    this.openQueue = openQueue
    this.connect = connect
  }
  async route(cfg: Config, m: any) {
    const site: Site = m.site
    if (!['deepseek', 'google-ai-mode'].includes(site)) throw Error('未知站点')
    const google = site === 'google-ai-mode'
    const testing = cfg.profile === 'webchat-qa'
    if (testing && google) throw Error('验收配置禁止正式同步')
    const owner = hash('owner:' + cfg.account)
    const profile = google ? String(m.legacyProfile || '') : cfg.automatic ? '' : cfg.profile
    if (profile && !/^[\w-]{1,40}$/.test(profile)) throw Error('原代号无效')
    if (m.op === 'who') return { response: { owner, profile, protocol: 2 } }
    if (m.owner !== owner) throw Error('印象笔记账号已变更，请刷新')
    const id = identityKey(cfg.account, site, m.account)
    if (m.op === 'lookup' || m.op === 'bind') {
      const name = google ? googleTarget : testing ? qa : target
      const key = owner + ':' + name
      // The local receipt or existing pin is authoritative, even when the notebook was renamed.
      const baseScope = profile ? legacyScope(cfg.account, site, profile) : hash('wcb-scope-v1:' + id)
      const base = this.openQueue(site, baseScope)
      let registry = this.registries.get(key)
      if (base.binding() || base.previousNote()) {
        registry = new Cloud(this.connect(cfg), name, undefined, base)
        this.registries.delete(key)
      } else if (!registry) {
        registry = new Cloud(this.connect(cfg), name)
        this.registries.set(key, registry)
      }
      const old = (scope: string) =>
        profile && legacyScope(cfg.account, site, profile) === scope ? profile : ''
      try {
        const { binding, legacy } = await resolveAccount(
          registry,
          cfg.account,
          site,
          m.account,
          profile,
          m.op === 'bind'
            ? { revision: m.revision, on: m.on, scope: m.scope, choice: m.choice }
            : undefined,
          (scope) => {
            // Do not close the live database used by registry.destination while binding a different new user.
            if (scope !== baseScope && m.choice === 'new') return
            const q = base
            if (scope !== q.scope) return
            if (
              q.db
                .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='login_binding'")
                .get()
            )
              pinAccount(q, id)
            if (
              google &&
              q.db
                .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='google_account'")
                .get()
            )
              q.verifyGoogleAccount(m.account)
          },
        )
        if (!binding) return { response: { owner, legacy, profile } }
        const q = this.openQueue(site, binding.scope)
        if (google) q.verifyGoogleAccount(m.account)
        const alias = pinAccount(q, id, old(q.scope), true)
        return { response: { owner, legacy, binding, profile: alias } }
      } catch (e) {
        this.registries.delete(key)
        throw e
      }
    }
    if (!validHash(m.scope)) throw Error('账号范围无效')
    const q = this.openQueue(site, m.scope)
    pinAccount(q, id)
    if (google) q.verifyGoogleAccount(m.account)
    if (google && m.op === 'thumbnail') return { response: await readThumbnail(m.url) }
    if (m.op === 'inspectPart' || m.op === 'inspect') {
      for (const [key, v] of this.inspections) if (v.expires < Date.now()) this.inspections.delete(key)
      if (typeof m.t !== 'string' || !/^[-\w]{10,80}$/.test(m.t)) throw Error('会话核对标识无效')
      const key = q.scope + ':' + m.t
      if (m.op === 'inspectPart') {
        if (this.inspections.size >= 8 && !this.inspections.has(key)) throw Error('请稍后核对')
        const batch = this.inspections.get(key) ?? {
          expires: Date.now() + 120000,
          parts: [] as Buffer[],
        }
        if (
          m.i !== batch.parts.length ||
          m.i >= 128 ||
          typeof m.data !== 'string' ||
          m.data.length > 320000
        )
          throw Error('会话核对分块异常')
        batch.parts.push(Buffer.from(m.data, 'base64'))
        this.inspections.set(key, batch)
        return { response: { accepted: true } }
      }
      const parts = this.inspections.get(key)?.parts
      this.inspections.delete(key)
      if (!parts?.length || parts.length !== m.total) throw Error('会话核对不完整')
      const bytes = Buffer.concat(parts)
      if (hash(bytes) !== m.sha) throw Error('会话核对校验失败')
      const s = check(JSON.parse(bytes.toString('utf8')).snapshot)
      if (s.site !== site || s.source !== 'web') throw Error('会话来源不符')
      const cloud = new Cloud(
        this.connect(cfg),
        google ? googleTarget : testing ? qa : target,
        undefined,
        q,
      )
      return { response: { inspection: await cloud.inspect(keyFor(q.scope, s), s) } }
    }
    return { q }
  }
}
