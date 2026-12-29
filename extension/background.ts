import { HOST, check } from '../contracts/model.ts'
import { GOOGLE, isMode } from './sites/google-ai-mode/identity.ts'
import { context, origins, type Site } from './identity.ts'
const local = chrome.storage.local
const singleKey = 'deepseekSingle'
void local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
type Route = { site: Site; scope: string; account: string; owner: string }
type Binding = Route & { on: boolean; revision: number; profile: string; label: string; checked: number }
const sites = (Object.keys(origins) as Site[]).map((id) => ({
  id,
  origin: origins[id],
  script: id + '.js',
}))
const allowed = (site: (typeof sites)[number]) => chrome.permissions.contains({ origins: [site.origin] })
const routeOf = ({ site, scope, account, owner }: Route): Route => ({ site, scope, account, owner })
async function get<T = any>(key: string): Promise<T | undefined> {
  return (await local.get(key))[key] as T | undefined
}
const valid = (s: any): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
const index = (owner: string, site: Site, account: string) => ['binding', owner, site, account].join(':')
const faultKey = (r: Route) => 'error:' + r.scope
const importKey = (r: Route) => ['lastImport', r.owner, r.site, r.scope].join(':')
const offKey = (r: Route, sid: string) => 'off:' + r.scope + ':' + sid
const bufferedKey = (r: Route) => 'pending:' + r.scope + ':'
const waiting = (r: Route) =>
  local.getKeys().then((keys) => keys.filter((k) => k.startsWith(bufferedKey(r))))
const unconfirmed = new Map<string, { until: number; result: any }>()
const active = new Map<string, Promise<any>>()
async function machine(site: Site) {
  const info = await rpc({ op: 'who', site })
  if (info.protocol !== 2 || !valid(info.owner)) throw Error('请升级本机接收程序至 0.4.0')
  return info
}
async function findBinding(site: Site, account: string, label = '', update?: any, fresh = false) {
  const info = await machine(site)
  const key = index(info.owner, site, account)
  let current = await get<Binding>(key)
  const prior = unconfirmed.get(key)
  const previous = active.get(key)
  if (!update && !fresh) {
    if (previous) return previous
    if (!current && prior && prior.until > Date.now()) return prior.result
    if (current && Date.now() - current.checked < 60000 && Date.now() >= current.checked)
      return { binding: current }
  }
  unconfirmed.delete(key)
  const lookup = (async () => {
    if (previous) {
      await previous.catch(() => {})
      current = await get<Binding>(key)
    }
    const old = site === GOOGLE ? await get('googleConfig') : undefined
    const legacyProfile = old?.account === account ? old.profile : undefined
    if (update && update.expectedOwner !== info.owner) throw Error('授权已变化，请重新确认')
    const reply = await rpc({
      op: update ? 'bind' : 'lookup',
      site,
      account,
      owner: info.owner,
      legacyProfile,
      ...update,
    })
    if (!reply.binding) {
      if (current) throw Error('云端账号绑定缺失，请核对原备份')
      const result = { legacy: reply.legacy, profile: reply.profile, owner: info.owner, account, label }
      unconfirmed.set(key, { until: Date.now() + 30000, result })
      return result
    }
    if (
      reply.owner !== info.owner ||
      !valid(reply.binding.scope) ||
      typeof reply.binding.on !== 'boolean' ||
      !Number.isSafeInteger(reply.binding.revision) ||
      reply.binding.revision < 1 ||
      (current &&
        (current.scope !== reply.binding.scope ||
          current.revision > reply.binding.revision ||
          (current.revision === reply.binding.revision && current.on !== reply.binding.on)))
    )
      throw Error('云端账号信息已变更，请核对')
    const binding: Binding = {
      ...reply.binding,
      profile: reply.profile || '',
      owner: info.owner,
      account,
      site,
      label: label || current?.label || '已绑定账号',
      checked: Date.now(),
    }
    await local.set({ [key]: binding, configured: true })
    await migrate(binding, false)
    return { binding }
  })()
  active.set(key, lookup)
  try {
    return await lookup
  } finally {
    if (active.get(key) === lookup) active.delete(key)
  }
}
// A v0.3 DeepSeek packet has no account. Do not infer ownership from the active tab.
async function migrate(b: Binding, confirmed: boolean) {
  if (b.site === 'deepseek' && !confirmed && !b.profile) return
  const keys = await local.getKeys()
  for (const key of keys.filter((k) => k.startsWith('out:'))) {
    const p = await get(key)
    if (!p || p.snapshot?.site !== b.site) continue
    if (
      b.site === GOOGLE
        ? p.route?.scope !== b.scope || p.route?.account !== b.account
        : !confirmed || p.route
    )
      continue
    const rid = key.slice(4)
    await local.set({ [bufferedKey(b) + rid]: { ...p, route: routeOf(b) } })
    await local.remove(key)
  }
  if (b.site === 'deepseek' && b.profile) {
    for (const key of keys.filter((k) => /^off:[\w-]+$/.test(k))) {
      await local.set({ [offKey(b, key.slice(4))]: !!(await get(key)) })
      await local.remove(key)
    }
  }
}
let registration = Promise.resolve()
function register() {
  registration = registration.then(updateRegistration, updateRegistration)
  return registration
}
async function updateRegistration() {
  const registered = await chrome.scripting.getRegisteredContentScripts()
  for (const site of sites) {
    const found = registered.some((s) => s.id === site.id)
    if (await allowed(site)) {
      if (!found)
        await chrome.scripting.registerContentScripts([
          { id: site.id, matches: [site.origin], js: [site.script], runAt: 'document_idle' },
        ])
      for (const tab of await chrome.tabs.query({ url: site.origin }))
        if (tab.id && (site.id !== GOOGLE || isMode(tab.url || '') || tab.active))
          await chrome.scripting
            .executeScript({ target: { tabId: tab.id }, files: [site.script] })
            .catch(() => {})
    } else if (found) await chrome.scripting.unregisterContentScripts({ ids: [site.id] })
  }
}
let port: chrome.runtime.Port | undefined
let pipe = Promise.resolve<any>(null)
function rpc(m: any): Promise<any> {
  const job = pipe.then(
    () =>
      new Promise((resolve, reject) => {
        if (!port) {
          const connection = chrome.runtime.connectNative(HOST)
          connection.onDisconnect.addListener(() => {
            void chrome.runtime.lastError
            if (port === connection) port = undefined
          })
          port = connection
        }
        const p = port

        const done = () => {
          p.onMessage.removeListener(reply)
          p.onDisconnect.removeListener(failed)
          clearTimeout(timeout)
        }
        const failed = () => {
          void chrome.runtime.lastError
          done()
          port = undefined
          reject(Error('接收程序未连接，请检查安装'))
        }
        const reply = (r: any) => {
          done()
          r.ok ? resolve(r) : reject(Error(r.error))
        }
        const timeout = setTimeout(
          () => {
            p.disconnect()
            failed()
          },
          m.op === 'import' || m.op === 'takeout' ? 600000 : 90000,
        )
        p.onMessage.addListener(reply)
        p.onDisconnect.addListener(failed)
        p.postMessage({ v: 2, ...m })
      }),
  )
  pipe = job.catch(() => {
    port?.disconnect()
    port = undefined
  })
  return job
}
function b64(bytes: Uint8Array) {
  let str = ''
  for (let i = 0; i < bytes.length; i += 16384)
    str += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(str)
}
async function transmit(route: Route, packet: any, t: string, inspect = false) {
  const chunks: string[] = packet.chunks || []
  if (chunks.length && !inspect) {
    const parts = await local.get(chunks)
    if (!chunks.every((k) => typeof parts[k] === 'string')) throw Error('附件分块不完整，待重新采集')
    packet.blobs = JSON.parse(chunks.map((k) => parts[k]).join(''))
  }
  const bytes = new TextEncoder().encode(
    JSON.stringify({ snapshot: packet.snapshot, blobs: inspect ? {} : packet.blobs }),
  )
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('')
  let i = 0
  for (let n = 0; n < bytes.length; n += 240000)
    await rpc({
      ...route,
      op: inspect ? 'inspectPart' : 'part',
      t,
      i: i++,
      data: b64(bytes.subarray(n, n + 240000)),
    })
  return rpc({ ...route, op: inspect ? 'inspect' : 'commit', t, total: i, sha })
}
const drains = new Map<string, Promise<void>>()
function drain(b: Route, retry = false) {
  const route = routeOf(b),
    scope = b.scope
  const task = (drains.get(scope) || Promise.resolve()).then(async () => {
    let fault = ''
    try {
      for (const key of await waiting(b)) {
        const packet = await get(key)
        if (!packet) continue
        try {
          if (!packet.route || Object.entries(route).some(([k, v]) => packet.route[k] !== v))
            throw Error('原账号待传数据需要核对')
          await transmit(route, packet, key.slice(bufferedKey(b).length))
          await local.remove([key, ...(packet.chunks || [])])
        } catch (e: any) {
          fault = e.message
        }
      }
      if (retry) await rpc({ ...route, op: 'retry' })
      let status = await rpc({ ...route, op: 'status' })
      const budget = retry ? status.pending : 10
      for (let i = 0; i < budget && status.pending; i++) {
        status = await rpc({ ...route, op: 'tick' })
        if (!status.processed) break
      }
      await local.set({ ['count:' + scope]: status.pending + (await waiting(b)).length })
      fault ||= status.queueError || ''
    } catch (e: any) {
      fault = e.message
    }
    await local.set({ [faultKey(b)]: fault })
    await badge()
  })
  drains.set(scope, task)
  void task.finally(() => {
    if (drains.get(scope) === task) drains.delete(scope)
  })
  return task
}
async function badge() {
  const keys = (await local.getKeys()).filter((k) => /^(count:|error:)/.test(k))
  const stats = await local.get(keys)
  const count = keys.reduce((n, k) => n + (k.startsWith('count:') ? Number(stats[k] || 0) : 0), 0)
  const fault = keys.some((k) => k.startsWith('error:') && stats[k])
  await chrome.action.setBadgeText({ text: fault ? '!' : count ? String(count) : '' })
}
async function automatic() {
  const keys = (await local.getKeys()).filter((k) => k.startsWith('binding:'))
  if (!keys.length) return
  const { owner } = await machine('deepseek')
  const bindings = await local.get(keys)
  for (const b of Object.values(bindings) as Binding[]) {
    if (b.owner === owner && !drains.has(b.scope)) void drain(b)
  }
}
function start() {
  chrome.alarms.create('retry', { periodInMinutes: 1 })
  void register()
  void automatic().catch(() => chrome.action.setBadgeText({ text: '!' }))
}
chrome.runtime.onInstalled.addListener(start)
chrome.runtime.onStartup.addListener(start)
chrome.permissions.onRemoved.addListener(() => void register())
chrome.permissions.onAdded.addListener(() => void register())
chrome.alarms.onAlarm.addListener(
  () => void automatic().catch(() => chrome.action.setBadgeText({ text: '!' })),
)
// Keep unaccepted attachment chunks in the sending document's transfer only.
// On interruption the worker can drop them safely. Durable pieces are saved with their queue entry.
const transfers = new Map<
  string,
  { parts: Record<string, string>; timer: ReturnType<typeof setTimeout> }
>()
const piecePattern = /^piece:([a-f0-9-]{36}):(\d{1,3})$/
function transferId(m: any, sender: chrome.runtime.MessageSender, key: string) {
  const ticket = piecePattern.exec(key)?.[1]
  if (!ticket || !sender.documentId) throw Error('无效附件分块')
  return [sender.documentId, m.account, m.scope, m.sid, ticket].join(':')
}
function takeParts(m: any, sender: chrome.runtime.MessageSender) {
  if (m.op !== 'capture' || !m.chunks?.length) return {}
  const id = transferId(m, sender, m.chunks[0])
  const transfer = transfers.get(id)
  if (!transfer) throw Error('附件传输已中断，待重试')
  clearTimeout(transfer.timer)
  transfers.delete(id)
  if (
    Object.keys(transfer.parts).length !== m.chunks.length ||
    m.chunks.some(
      (key: string, i: number) => !Object.hasOwn(transfer.parts, key) || !key.endsWith(':' + i),
    )
  )
    throw Error('附件分块不完整，待重试')
  return transfer.parts
}
declare const T3_BACKUP: string
async function fromPage(m: any, sender: chrome.runtime.MessageSender) {
  const parts = takeParts(m, sender)
  const { site, sid } = await context(sender.tab?.url)
  if (
    !site ||
    sender.frameId !== 0 ||
    !sender.url?.startsWith(origins[site].slice(0, -1)) ||
    !(await chrome.permissions.contains({ origins: [origins[site]] }))
  )
    return { enabled: false }
  // Only the optional T3 package enables the dedicated-tab handoff.
  if (typeof T3_BACKUP !== 'undefined' && T3_BACKUP && site === GOOGLE && sender.tab?.id != null) {
    try {
      const result = await chrome.runtime.sendMessage(T3_BACKUP, {
        op: 't3OwnsTab', tab: sender.tab.id,
      })
      if (result?.owned === true) return { enabled: false, phase: '由 T3 Code 备份' }
    } catch {
      // An absent or older bridge leaves normal browser backup enabled.
    }
  }
  if (sid !== m.sid) throw Error('会话已切换')
  if (site === 'deepseek' && m.op === 'resolveDeepSeek') {
    if (sender.tab?.incognito) return {}
    const choice = await get<Route>(singleKey)
    if (!choice) return {}
    if (m.conflict || (m.detected && m.detected !== choice.account)) {
      await local.remove(singleKey)
      return {}
    }
    if (!sid || m.detected) return {}
    const saved = await singleContact((await machine(site)).owner)
    if (!saved) return {}
    return { login: { account: saved.account, label: saved.label, single: true } }
  }
  if (!sid) return { enabled: false }
  if (!valid(m.account)) return { enabled: false, phase: '请先核对登录账号' }
  // Only the final capture enqueues a snapshot. Check again after any attachment
  // chunks, bypassing both the polling cache and already running lookups.
  const { binding: b } = await findBinding(site, m.account, m.label, undefined, m.op === 'capture')
  if (!b) return { enabled: false, phase: '等待首次确认' }
  if (m.single) {
    const saved = await singleContact(b.owner)
    if (
      site !== 'deepseek' ||
      sender.tab?.incognito ||
      saved?.account !== b.account ||
      saved?.scope !== b.scope
    )
      throw Error('单账号设置已变化，请重新核对')
  }
  if (m.op === 'enabled' && sender.tab?.active)
    await local.set({ ['last:' + b.owner + ':' + site]: m.account })
  const off = await get(offKey(b, sid))
  if (off) return { enabled: false, phase: '当前会话已暂停' }
  const inspect = !b.on
  if (m.op === 'enabled') return { enabled: true, inspect, scope: b.scope }
  if (m.op === 'thumbnail' && site === GOOGLE && !inspect && m.scope === b.scope)
    return rpc({ ...routeOf(b), op: 'thumbnail', url: m.url })
  if (m.op === 'blob') {
    if (inspect || m.scope !== b.scope || typeof m.data !== 'string' || m.data.length > 2000000)
      throw Error('无效附件分块')
    const id = transferId(m, sender, m.key)
    const transfer = transfers.get(id)
    const staged = transfer?.parts ?? {}
    const index = Object.keys(staged).length
    if (!m.key.endsWith(':' + index) || index >= 128) throw Error('附件分块顺序错误')
    if (transfer) clearTimeout(transfer.timer)
    staged[m.key] = m.data
    transfers.set(id, { parts: staged, timer: setTimeout(() => transfers.delete(id), 120000) })
    return { enabled: true }
  }
  if (m.op !== 'capture' || m.scope !== b.scope || m.inspect !== inspect) throw Error('备份设置已变化')
  const s = check(m.snapshot)
  if (s.site !== site || s.sid !== sid || s.source !== 'web') throw Error('会话与当前页不匹配')
  const route = routeOf(b)
  const key = 'inspection:' + b.scope + ':' + sid
  if (inspect) {
    const result = await transmit(route, { snapshot: s }, crypto.randomUUID(), true)
    await chrome.storage.session.set({ [key]: result.inspection })
  } else {
    await chrome.storage.session.remove(key)
    await local.set({
      ...parts,
      [bufferedKey(b) + crypto.randomUUID()]: {
        snapshot: s,
        route,
        blobs: m.blobs || {},
        chunks: m.chunks || [],
      },
    })
    void drain(b)
  }
  return { enabled: true }
}
async function hasUnassigned() {
  for (const k of await local.getKeys())
    if (k.startsWith('out:') && (await get(k))?.snapshot?.site === 'deepseek') return true
  return false
}
// A saved masked contact is a choice for the user, never proof of who is signed in.
async function savedContact(owner: string, selector: string) {
  const account = await get(selector)
  if (!valid(account)) return
  const prefix = index(owner, 'deepseek', '')
  const keys = (await local.getKeys()).filter((k) => k.startsWith(prefix))
  const all = await local.get(keys)
  const b = all[prefix + account] as Binding | undefined
  if (
    !b ||
    b.owner !== owner ||
    b.site !== 'deepseek' ||
    b.account !== account ||
    !valid(b.scope) ||
    !/^(?:•••• \d{4}|.•••@[\w.-]+)$/u.test(b.label)
  )
    return
  if (Object.values(all).filter((entry: any) => entry?.label === b.label).length !== 1) return
  return { ...b, only: keys.length === 1 }
}
async function singleContact(owner: string) {
  const choice = await get<Route>(singleKey)
  if (!choice) return
  const saved = await savedContact(owner, 'last:' + owner + ':deepseek')
  if (
    choice.owner === owner &&
    saved?.only &&
    saved.account === choice.account &&
    saved.scope === choice.scope
  )
    return saved
  await local.remove(singleKey)
}
async function setSingle(m: any, owner: string, selector: string) {
  if (m.owner !== owner) throw Error('印象笔记账号变化，请重新打开')
  if (!m.on) {
    await local.remove(singleKey)
    return {}
  }
  const saved = await savedContact(owner, selector)
  if (
    !saved?.only ||
    saved.scope !== m.scope ||
    saved.label !== m.label ||
    (m.account && m.account !== saved.account)
  )
    throw Error('请先核对唯一的 DeepSeek 账号')
  const { binding } = await findBinding('deepseek', saved.account, saved.label, undefined, true)
  if (!binding || binding.owner !== owner || binding.scope !== saved.scope)
    throw Error('无法核实原备份，请稍后再试')
  // The tab may have navigated while the native lookup was in progress.
  const page = await chrome.tabs.sendMessage(m.tabId, { op: 'identity' })
  if (
    !page?.verificationId ||
    page.verificationId !== m.verificationId ||
    page.sid !== m.sid ||
    page.identity === null ||
    page.identity?.account !== m.account ||
    (await chrome.tabs.get(m.tabId)).incognito
  )
    throw Error('页面或登录账号已变化，请重新确认')
  await local.set({ [singleKey]: routeOf(binding) })
  return {}
}
async function panel(m: any) {
  const site: Site = m.site
  if (!Object.hasOwn(origins, site)) throw Error('未知平台')
  if (m.op === 'register') {
    await register()
    return {}
  }
  const info = await machine(site)
  const selector = 'last:' + info.owner + ':' + site
  const account = m.current ? m.account : m.account || (await get(selector))
  const canRead = await chrome.permissions.contains({ origins: [origins[site]] })
  const common = { permission: canRead, owner: info.owner }
  if (!canRead && m.current) return { ...common, unknown: true }
  if (site === 'deepseek' && m.current && m.sid && m.op === 'single')
    return setSingle(m, info.owner, selector)
  if (site === 'deepseek' && m.current && m.sid && !account && canRead) {
    const saved = await savedContact(info.owner, selector)
    if (m.op === 'resume') {
      if (!saved || m.owner !== info.owner || saved.scope !== m.scope || saved.label !== m.label)
        throw Error('上次关联的账号已变化，请重新核对')
      const { binding } = await findBinding(site, saved.account, saved.label, undefined, true)
      if (!binding || binding.owner !== info.owner || binding.scope !== saved.scope)
        throw Error('无法核实原备份，请稍后再试')
      return { login: { account: saved.account, label: saved.label } }
    }
    if (saved && m.op === 'status')
      return {
        ...common,
        unknown: true,
        canSingle: saved.only,
        profile: saved.profile,
        saved: { label: saved.label, scope: saved.scope },
      }
  }
  if (!valid(account)) {
    const old = site === GOOGLE ? await get('googleConfig') : undefined
    return { ...common, profile: old?.profile || info.profile, unknown: true }
  }
  if (m.op !== 'status' && m.owner !== info.owner) throw Error('印象笔记账号变化，请重新打开')
  const result = await findBinding(
    site,
    account,
    m.label,
    m.op === 'enable'
      ? {
          on: m.on,
          choice: m.choice,
          scope: m.scope,
          revision: m.revision,
          expectedOwner: m.owner,
          ...(site === GOOGLE && m.legacyProfile ? { legacyProfile: m.legacyProfile } : {}),
        }
      : undefined,
  )
  const b: Binding = result.binding
  if (!b) return { ...common, ...result, unbound: true }
  if (b.owner !== info.owner) throw Error('授权已变化，请重新确认')
  if (m.current) await local.set({ [selector]: account })
  if (!['status', 'enable'].includes(m.op) && b.scope !== m.scope) throw Error('账号已变化，请重新打开')
  const route = routeOf(b)
  const sid = m.current ? m.sid : undefined
  if (m.op === 'adopt' && m.current && b.profile && site === 'deepseek') {
    await migrate(b, true)
    void drain(b)
  }
  if (m.op === 'pause' && sid) await local.set({ [offKey(b, sid)]: m.off })
  if (m.op === 'retry') {
    void drain(b, true)
    return { started: true }
  }
  if (m.op === 'import' || m.op === 'takeout') {
    if ((site === GOOGLE) !== (m.op === 'takeout')) throw Error('导入平台不匹配')
    // A system file picker can close the popup before native messaging replies.
    const result = await rpc({ ...route, op: m.op }).then(
      ({ stats }) => ({ stats }),
      (e) => ({ fault: e.message }),
    )
    await local.set({ [importKey(b)]: result })
    if ('stats' in result && result.stats?.queued) void drain(b)
    return { lastImport: result }
  }
  const status = await rpc({ ...route, op: 'status', sid })
  const unassigned = site === 'deepseek' && (await hasUnassigned())
  const key = 'inspection:' + b.scope + ':' + sid
  const readOnly = sid && !b.on ? (await chrome.storage.session.get(key))[key] : undefined
  const contact = site === 'deepseek' && sid ? await savedContact(info.owner, selector) : undefined
  return {
    ...common,
    ...b,
    canSingle: contact?.only && contact.account === b.account,
    single: !!contact && (await singleContact(info.owner))?.account === b.account,
    enabled: b.on,
    unassigned,
    lastImport: await get(importKey(b)),
    pending: status.pending + (await waiting(b)).length,
    syncing: drains.has(b.scope),
    off: sid && !!(await get(offKey(b, sid))),
    last: sid ? (b.on ? status.last : readOnly) : undefined,
    waiting: sid && status.waiting,
    queueError: status.queueError || (await get(faultKey(b))),
  }
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  const request = sender.url?.startsWith(chrome.runtime.getURL('panel.html'))
    ? panel(m)
    : fromPage(m, sender)
  request.then(reply, (e: any) => reply({ fault: e.message }))
  return true
})
