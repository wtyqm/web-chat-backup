import { hash } from './merge.ts'
import type { Snapshot } from '../contracts/model.ts'
import type { Cloud } from './yinxiang/cloud.ts'
import type { Queue } from './storage.ts'

type Site = Snapshot['site']
export const validHash = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
export function legacyScope(owner: string, site: Site, profile: string) {
  if (!/^[\w-]{1,40}$/.test(profile)) throw Error('旧代号格式错误')
  return hash(JSON.stringify(site === 'deepseek' ? [owner, profile] : [owner, site, profile]))
}
export function identityKey(owner: string, site: Site, account: string) {
  if (!validHash(account)) throw Error('未确认登录账号')
  return hash(JSON.stringify(['wcb-account-v1', owner, site, account]))
}
export function pinAccount(q: Queue, id: string, profile = '', write = false) {
  if (
    !write &&
    !q.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='login_binding'").get()
  )
    throw Error('账号与本机绑定不符，请核对')
  if (write)
    q.db.exec(
      'CREATE TABLE IF NOT EXISTS login_binding (id INTEGER PRIMARY KEY CHECK(id=1), fingerprint TEXT NOT NULL, profile TEXT NOT NULL)',
    )
  if (write) q.db.prepare('INSERT OR IGNORE INTO login_binding VALUES(1,?,?)').run(id, profile)
  const row = q.db.prepare('SELECT fingerprint,profile FROM login_binding WHERE id=1').get()
  if ((row && row.fingerprint !== id) || (!row && !write)) throw Error('账号与本机绑定不符，请核对')
  return String(row?.profile || '')
}

// Only the scoped key is portable. The old human-readable alias stays on its original device.
export async function resolveAccount(
  cloud: Cloud,
  owner: string,
  site: Site,
  account: string,
  legacyProfile: string,
  request?: { revision: number; on: boolean; choice?: 'legacy' | 'new'; scope?: string },
  verify?: (scope: string) => void,
) {
  const id = identityKey(owner, site, account)
  const current = await cloud.account(id)
  let binding = current.binding
  if (request) {
    if (typeof request.on !== 'boolean' || request.revision !== (binding?.revision ?? 0))
      throw Error('设置已在其他设备更新，请刷新')
    if (!binding && (!request.on || !['legacy', 'new'].includes(request.choice || '')))
      throw Error('请确认当前账号与备份归属')
    if (binding && request.scope !== binding.scope) throw Error('绑定已变化，请刷新')
    const scope =
      binding?.scope ??
      (request.choice === 'legacy'
        ? legacyScope(owner, site, legacyProfile)
        : hash('wcb-scope-v1:' + id))
    verify?.(scope)
    const saved = await cloud.account(id, { scope, on: request.on, revision: request.revision })
    if (!saved.binding || saved.binding.scope !== scope || saved.binding.on !== request.on)
      throw Error('设置尚未核实')
    binding = saved.binding
  }
  return { id, binding, legacy: current.legacy, owner: hash('owner:' + owner) }
}
