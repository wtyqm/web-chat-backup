import { GOOGLE, isMode, thread, identify, fingerprint } from './sites/google-ai-mode/identity.ts'
let google = false
const el = (id: string) => document.getElementById(id) as HTMLInputElement
const report = (s: string) => (el('report').textContent = s)
let sid: string | undefined,
  tab: number | undefined,
  block = false
async function refresh(op = 'status', extra: object = {}) {
  try {
    const r = await chrome.runtime.sendMessage({ op, sid, site: google ? GOOGLE : 'deepseek', ...extra })
    if (r.googleEnabled !== undefined) {
      el('google').checked = r.googleEnabled
      el('takeout').hidden = !r.googleEnabled
      el('profile').disabled = r.googleEnabled
      if (r.profile && r.googleEnabled) el('profile').value = r.profile
    }
    if (google) {
      r.enabled = r.googleEnabled
      el('site').textContent = 'Google AI Mode'
      const d = await chrome.runtime.sendMessage({ op: 'status' })
      el('enabled').checked = !!d.enabled
    }
    if (!google && r.enabled !== undefined) el('enabled').checked = r.enabled
    el('session').checked = !r.off
    el('per').hidden = !sid || !r.enabled
    el('context').textContent = sid ? '当前会话 · ' + sid.slice(-6) : '本机接收程序'
    let capture = ''
    if (sid && tab && r.enabled && !r.off) {
      const result = await chrome.tabs.sendMessage(tab, { op: 'phase' }).catch(() => undefined)
      if (google) el('diag').textContent = result?.info || ''
      capture = !result
        ? '请刷新当前会话页面'
        : result.sid !== sid
          ? '会话已切换，请重开面板'
          : result.phase
    }
    el('state').textContent =
      r.fault ||
      r.error ||
      (r.waiting
        ? '已暂存，等待同步'
        : sid && (!r.enabled || r.off)
          ? '采集已暂停'
          : capture || r.last?.status || (sid ? '尚无同步回执' : '已连接'))
    el('meta').textContent =
      (r.last ? r.last.n + ' 轮 · ' : '') + '本机待传 ' + ((r.pending || 0) + (r.buffered || 0)) + ' 项'
    if (r.fault) report('请运行接收程序安装包并完成授权。')
  } catch {
    report('请重新打开扩展。')
  }
}
el('enabled').onchange = async () => {
  const on = el('enabled').checked
  if (on && !(await chrome.permissions.request({ origins: ['https://chat.deepseek.com/*'] }))) {
    el('enabled').checked = false
    return
  }
  report('')
  await chrome.runtime.sendMessage({ op: 'enable', on })
  await refresh()
}
el('google').onchange = async () => {
  const on = el('google').checked
  try {
    let account = ''
    if (on) {
      if (!(await chrome.permissions.request({ origins: ['https://www.google.com/*'] })))
        throw Error('未授权 Google 站点')
      const [current] = await chrome.tabs.query({ active: true, currentWindow: true })
      if (!current.id || !isMode(current.url || ''))
        throw Error('请从已登录的 Google AI Mode 页面打开扩展')
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: current.id },
        func: () => {
          const labels = Array.from(
            document.querySelectorAll('[aria-label*="@"]'),
            (el) => el.getAttribute('aria-label') || '',
          ).filter((t) => /Google (Account|账号|帐号|帳戶|账户)/i.test(t))
          const email = labels
            .map((l) => l.match(/[^\s()<>]+@[^\s()<>]+\.[a-z]+/i)?.[0].toLowerCase())
            .filter(Boolean)
          return new Set(email).size === 1 ? email[0] : undefined
        },
      })
      if (!result) throw Error('请先确认已登录 Google 账号')
      account = await fingerprint(result)
      google = true
      tab = current.id
      sid = await identify([thread(current.url || '') || ''])
    }
    const response = await chrome.runtime.sendMessage({
      op: 'enable',
      site: GOOGLE,
      on,
      profile: el('profile').value.trim(),
      account,
    })
    if (response.fault) throw Error(response.fault)
    report('')
  } catch (e: any) {
    el('google').checked = !on
    report(e.message)
  }
  await refresh()
}
el('session').onchange = async () => {
  await refresh('pause', { off: !el('session').checked })
  if (tab && el('session').checked) await chrome.tabs.sendMessage(tab, { op: 'rescan' }).catch(() => {})
}
el('sync').onclick = async () => {
  if (tab && sid && el(google ? 'google' : 'enabled').checked)
    await chrome.tabs.sendMessage(tab, { op: 'rescan' }).catch(() => report('请刷新对话页面'))
  await refresh('retry')
}
el('takeout').onclick = async () => {
  block = true
  report('请在系统对话框中选择 Google Takeout ZIP，并核对预览。')
  try {
    const r = await chrome.runtime.sendMessage({
      site: GOOGLE,
      op: 'takeout',
      profile: el('profile').value,
    })
    const s = r.stats
    report(
      r.fault ||
        (s?.cancelled
          ? '已取消'
          : s
            ? '已入队 ' + s.queued + '，已处理 ' + s.skipped + '，未导入 ' + (s.cards - s.eligible)
            : '请升级本机接收端'),
    )
  } finally {
    block = false
  }
}
el('import').onclick = async () => {
  if (!confirm('选择 ZIP 后，会将其中所有会话的当前分支和可获取附件加入印象笔记同步队列。继续吗？'))
    return
  block = true
  report('请在系统对话框中选择 ZIP…')
  try {
    const r = await chrome.runtime.sendMessage({ op: 'import' }),
      s = r.stats
    report(
      r.fault ||
        (s?.cancelled
          ? '已取消'
          : '已入队 ' +
            s.queued +
            '，跳过 ' +
            s.skipped +
            '，解析失败 ' +
            s.failed +
            '，缺少原件 ' +
            s.missing),
    )
  } finally {
    block = false
  }
}
async function init() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true })
  tab = t?.id
  sid = t?.url?.match(/^https:\/\/chat\.deepseek\.com\/a\/chat\/s\/([\w-]+)/)?.[1]
  google = isMode(t?.url || '')
  if (google) sid = await identify([thread(t?.url || '') || ''])
  await refresh()
  setInterval(() => {
    if (!block) void refresh()
  }, 3500)
}
void init()
