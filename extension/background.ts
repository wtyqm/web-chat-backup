import { HOST, check } from '../contracts/model.ts'
import { GOOGLE, identify, thread } from './sites/google-ai-mode/identity.ts'
const sites = [
  { id: 'deepseek', origin: 'https://chat.deepseek.com/*', script: 'deepseek.js' },
  { id: GOOGLE, origin: 'https://www.google.com/*', script: 'google-ai-mode.js' },
]
const local = chrome.storage.local
local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
type Route = { site: string; profile: string; scope: string; account: string }
async function config() {
  return (await local.get('googleConfig')).googleConfig as
    | (Route & { account: string; on: boolean })
    | undefined
}
const routeOf = (c: Route): Route => ({
  site: GOOGLE,
  profile: c.profile,
  scope: c.scope,
  account: c.account,
})
async function allowed(site = sites[0]) {
  if (site.id === GOOGLE)
    return !!(await config())?.on && (await chrome.permissions.contains({ origins: [site.origin] }))
  return (
    !!(await local.get('enabled')).enabled &&
    (await chrome.permissions.contains({ origins: [sites[0].origin] }))
  )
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
        if (tab.id && (site.id !== GOOGLE || !!thread(tab.url || '') || tab.active))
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
        p.postMessage({ v: 1, ...m })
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
async function dispatch(key: string) {
  const packet = (await local.get(key))[key] as { chunks?: string[]; blobs?: unknown }
  if (!packet) return
  const route = (packet as any).route
  if (route) {
    if (!route.account) {
      const current = await config()
      if (current?.scope !== route.scope || !current) throw Error('请核对原账号待传任务')
      route.account = current.account
    }
    const st = await rpc({ op: 'status', ...route })
    if (!st.google || st.scope !== route.scope) throw Error('Google 接收端版本或账号不匹配')
    delete (packet as any).route
  }
  const t = key.slice(4)
  const chunks: string[] = packet.chunks || []
  if (chunks.length) {
    const parts = await local.get(chunks)
    if (!chunks.every((k) => typeof parts[k] === 'string')) throw Error('附件分块不完整，待重新采集')
    packet.blobs = JSON.parse(chunks.map((k) => parts[k]).join(''))
    delete packet.chunks
  }
  const bytes = new TextEncoder().encode(JSON.stringify(packet))
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (v) =>
    v.toString(16).padStart(2, '0'),
  ).join('')
  let i = 0
  for (let n = 0; n < bytes.length; n += 240000)
    await rpc({ ...route, op: 'part', t, i: i++, data: b64(bytes.subarray(n, n + 240000)) })
  await rpc({ ...route, op: 'commit', t, total: i, sha })
  await local.remove([key, ...chunks])
}
let working = false,
  again = false
async function drain() {
  if (working) {
    again = true
    return
  }
  working = true
  try {
    do {
      again = false
      const keys = (await local.getKeys()).filter((k) => k.startsWith('out:'))
      let fault = ''
      for (const k of keys)
        try {
          await dispatch(k)
        } catch (e: any) {
          fault = e.message
        }
      let status = await rpc({ op: 'tick' })
      for (let n = 1; n < 10 && status.pending && !status.error; n++) status = await rpc({ op: 'tick' })
      const c = await config()
      if (c && status.google) {
        const route = routeOf(c)
        let g = await rpc({ ...route, op: 'tick' })
        for (let n = 1; n < 10 && g.pending && !g.error; n++) g = await rpc({ ...route, op: 'tick' })
        status.pending += g.pending
        status.error ||= g.error
      }
      if (fault) throw Error(fault)
      await local.remove('fault')
      await chrome.action.setBadgeText({
        text: status.error ? '!' : status.pending ? String(status.pending) : '',
      })
    } while (again)
  } catch (e: any) {
    await local.set({ fault: e.message })
    await chrome.action.setBadgeText({ text: '!' })
  } finally {
    working = false
  }
}
function start() {
  chrome.alarms.create('retry', { periodInMinutes: 1 })
  void register()
  void local.get('configured').then((v) => {
    if (v.configured) void drain()
  })
}
chrome.runtime.onInstalled.addListener(start)
chrome.runtime.onStartup.addListener(start)
chrome.permissions.onRemoved.addListener(() => void register())
chrome.alarms.onAlarm.addListener(async () => {
  if ((await local.get('configured')).configured) void drain()
})
async function handle(m: any, sender: chrome.runtime.MessageSender) {
  if (sender.url?.startsWith('https://www.google.com/')) {
    const current = sender.tab?.url || ''
    const id = thread(current)
    const c = await config()
    if (sender.frameId !== 0 || !id || !c?.on || !(await allowed(sites[1]))) return { enabled: false }
    if (!m.account || m.account !== c.account)
      return { enabled: false, phase: '请核对 Google 账号后重新启用' }
    const sid = await identify([id])
    if (!sid || m.sid !== sid) throw Error('Google 会话已切换')
    const key = 'off:' + c.scope + ':' + sid
    if ((await local.get(key))[key]) return { enabled: false, phase: '采集已暂停' }
    if (m.op === 'capture') {
      const s = check(m.snapshot)
      if (s.site !== GOOGLE || s.sid !== sid || s.source !== 'web') throw Error('Google 会话不匹配')
      await local.set({
        ['out:' + crypto.randomUUID()]: { snapshot: s, route: routeOf(c) },
        configured: true,
      })
      void drain()
    }
    return { enabled: true }
  }
  if (sender.url?.startsWith('https://chat.deepseek.com/')) {
    // Chromium keeps sender.url at the original document URL across pushState.
    // Only trust a top-level DeepSeek sender and the browser's current tab URL.
    if (sender.frameId !== 0 || !(await allowed())) return { enabled: false }
    const current = sender.tab?.url
    const sid = current?.match(/^https:\/\/chat\.deepseek\.com\/a\/chat\/s\/([\w-]+)(?:[/?#]|$)/)?.[1]
    if (!sid || (m.op === 'capture' ? m.snapshot?.sid : m.sid) !== sid) throw Error('会话已切换')
    if ((await local.get('off:' + sid))['off:' + sid]) return { enabled: false }
    if (m.op === 'blob') {
      if (
        typeof m.data !== 'string' ||
        m.data.length > 2000000 ||
        !/^piece:[a-f0-9-]{36}:\d{1,3}$/.test(m.key)
      )
        throw Error('无效附件分块')
      await local.set({ [m.key]: m.data })
    }
    if (m.op === 'capture') {
      const s = check(m.snapshot)
      if (s.site !== 'deepseek' || s.sid !== sid || s.source !== 'web') throw Error('会话已切换')
      if (m.chunks?.some((k: string) => !/^piece:[a-f0-9-]{36}:\d{1,3}$/.test(k)))
        throw Error('无效分块')
      await local.set({
        ['out:' + crypto.randomUUID()]: { snapshot: s, blobs: m.blobs || {}, chunks: m.chunks || [] },
        configured: true,
      })
      void drain()
    }
    return { enabled: true }
  }
  if (!sender.url?.startsWith(chrome.runtime.getURL('panel.html'))) throw Error('来源无效')
  if (m.site === GOOGLE) {
    let c = await config()
    if (m.op === 'enable') {
      if (m.on) {
        if (!/^[a-f0-9]{64}$/.test(m.account || '') || !/^[\w-]{1,40}$/.test(m.profile || ''))
          throw Error('请先打开已登录的 Google AI Mode，核对账号代号')
        const r = await rpc({ op: 'status', site: GOOGLE, profile: m.profile, account: m.account })
        if (!r.google || !r.scope) throw Error('请更新本机接收程序至 0.3.0')
        if (c && c.account !== m.account && c.profile === m.profile)
          throw Error('切换 Google 账号请使用不同代号')
        if (c && c.scope !== r.scope) {
          const prior = await rpc({ ...routeOf(c), op: 'status' })
          if (prior.pending || (await local.getKeys()).some((k) => k.startsWith('out:')))
            throw Error('请先同步旧账号的待传记录')
        }
        c = { on: true, site: GOOGLE, profile: m.profile, account: m.account, scope: r.scope }
      } else if (c) c.on = false
      if (c) await local.set({ googleConfig: c, configured: true })
      await register()
    }
    if (!c) return { googleEnabled: false }
    const route = routeOf(c)
    if (m.op === 'takeout') {
      if (!(await allowed(sites[1])) || m.profile !== c.profile)
        throw Error('请先启用并核对 Google 账号代号')
      const r = await rpc({ ...route, op: 'takeout' })
      void drain()
      return r
    }
    const key = 'off:' + c.scope + ':' + m.sid
    if (m.op === 'pause' && m.sid) await local.set({ [key]: !!m.off })
    if (m.op === 'retry') {
      await rpc({ ...route, op: 'retry' })
      void drain()
    }
    const g = await rpc({ ...route, op: 'status', sid: m.sid })
    if (!g.google || g.scope !== c.scope) throw Error('Google 接收端版本或账号不匹配')
    return {
      ...g,
      googleEnabled: await allowed(sites[1]),
      profile: c.profile,
      off: !!(await local.get(key))[key],
      fault: (await local.get('fault')).fault,
    }
  }
  if (m.op === 'enable') {
    if (m.on) await rpc({ op: 'status' })
    await local.set({ enabled: m.on, configured: true })
    await register()
  } else if (m.op === 'pause' && m.sid) await local.set({ ['off:' + m.sid]: m.off })
  else if (m.op === 'import') {
    await local.set({ configured: true })
    const response = await rpc({ op: 'import' })
    void drain()
    return response
  } else if (m.op === 'retry') {
    await rpc({ op: 'retry' })
    void drain()
  }
  const enabled = await allowed()
  const off = !!(await local.get('off:' + m.sid))['off:' + m.sid]
  const buffered = (await local.getKeys()).filter((k) => k.startsWith('out:')).length
  try {
    return {
      ...(await rpc({ op: 'status', sid: m.sid })),
      enabled,
      googleEnabled: await allowed(sites[1]),
      profile: (await config())?.profile,
      off,
      buffered,
      fault: (await local.get('fault')).fault,
    }
  } catch (e: any) {
    return { enabled, off, buffered, fault: e.message }
  }
}
chrome.runtime.onMessage.addListener((m, s, send) => {
  handle(m, s).then(send, (e) => send({ fault: e.message }))
  return true
})
