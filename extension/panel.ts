import { context, origins, type Site } from './identity.ts'
import { fingerprint, GOOGLE } from './sites/google-ai-mode/identity.ts'
const $ = (id: string) => document.getElementById(id)!
const host = $('cards')
const send = (m: any) => chrome.runtime.sendMessage(m)
const tab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
const names = { deepseek: 'DeepSeek', [GOOGLE]: 'Google AI Mode' }
$('version').textContent = 'Web Chat · ' + chrome.runtime.getManifest().version
let busy = false,
  refreshing = false,
  pageKey = '',
  epoch = 0
async function readPage() {
  const t = await tab()
  const { site, sid } = await context(t?.url)
  const data =
    t?.id && site
      ? await chrome.tabs.sendMessage(t.id, { op: 'identity' }).catch(() => undefined)
      : undefined
  const key = JSON.stringify([
    t?.id,
    site,
    sid,
    data?.identity?.account,
    data?.identity === null,
    data?.identity?.single,
    data?.verificationId,
    !!t?.url,
  ])
  return { tabId: t?.id, site, sid, data, key, readable: !!t?.url, incognito: t?.incognito }
}
type Page = Awaited<ReturnType<typeof readPage>>
function importReport(result: any) {
  if (!result) return ''
  if (result.fault) return '上次导入失败 · ' + result.fault
  const s = result.stats
  if (!s) return '上次导入结果待核对'
  if (s.cancelled) return '上次导入已取消'
  return (
    '上次导入 · 已入队 ' +
    s.queued +
    '，跳过 ' +
    s.skipped +
    '，未导入 ' +
    (s.failed ?? s.cards - s.eligible) +
    (s.missing ? '，缺少原件 ' + s.missing : '')
  )
}
function makeCard(site: Site) {
  const card = ($('card') as HTMLTemplateElement).content.firstElementChild!.cloneNode(
    true,
  ) as HTMLDetailsElement
  card.id = site
  host.append(card)
  const el = (id: string) => card.querySelector<HTMLElement>('[data-id="' + id + '"]')!
  const input = (id: string) => el(id) as HTMLInputElement
  const show = (id: string, v: unknown) => (el(id).hidden = !v)
  const text = (id: string, v: string) => (el(id).textContent = v)
  text('name', names[site])
  text('zip', site === GOOGLE ? '导入 Takeout ZIP' : '导入 DeepSeek ZIP')
  text(
    'help',
    site === GOOGLE
      ? '账号代号由插件管理。旧版备份需沿用原代号。'
      : '原代号只读。恢复旧版代号请在本机运行 Authorize.cmd。',
  )
  let request: any = {},
    status: any = {},
    enteringOther = false,
    page: Page
  function paint(r: any) {
    status = r
    const current = request.current,
      sid = request.sid
    const bound = !!r.scope,
      session = !!(current && sid)
    const conflict = current && site === 'deepseek' && page.data?.identity === null
    const manual = !!(
      r.permission &&
      session &&
      r.unknown &&
      site === 'deepseek' &&
      page.data &&
      !conflict
    )
    const saved = manual && r.saved
    const suggest = saved && !enteringOther
    const err = r.fault || r.queueError
    const pending = bound ? r.pending + ' 项' : '—'
    const label = r.fault
      ? '连接异常'
      : r.queueError
        ? '待核对'
        : bound
          ? (r.enabled ? '已启用' : '已关闭') + ' · 待传 ' + r.pending
          : !r.permission
            ? '未授权'
            : r.unbound || saved
              ? '待确认'
              : '未识别'
    text('summary', label)
    el('summary').classList.toggle('alert', !!err || !!r.unbound)
    text(
      'accountTitle',
      suggest
        ? '上次关联账号'
        : current
          ? page.data?.identity?.single
            ? '默认备份账号'
            : page.data?.manual
              ? '本次核对'
              : '登录账号'
          : '上次备份账号',
    )
    text(
      'account',
      suggest
        ? saved.label
        : request.label || r.label || (r.fault ? '暂不可用' : current ? '未识别' : '尚未关联'),
    )
    text('pending', pending)
    text('lastImport', importReport(r.lastImport))
    text('profile', r.profile || (bound ? '自动 · ' + r.scope.slice(0, 10) : '—'))
    show('session', session)
    show('pendingRow', !suggest)
    const single = r.canSingle && (suggest || bound) && !page.incognito && page.data?.verificationId
    show('singleRow', single)
    input('single').checked = !!r.single
    text(
      'singleHint',
      !single
        ? ''
        : r.single
          ? '网页未显示账号时自动沿用此账号。换号前请先关闭，避免备份到原账号。'
          : '只用这一个账号？开启即确认此账号，今后无需逐次确认。换号前请先关闭。',
    )
    const phase = page.data?.sid === sid && page.data?.phase !== '等待首次确认' ? page.data?.phase : ''
    text(
      'state',
      r.fault
        ? '待核对'
        : !bound
          ? suggest
            ? '请确认这段对话属于哪个账号'
            : '等待账号确认'
          : r.off
            ? '当前会话已暂停'
            : r.waiting
              ? '已暂存，等待同步'
              : phase ||
                (r.last ? r.last.status + (r.last.n ? ' · ' + r.last.n + ' 轮' : '') : '等待核对'),
    )
    show('autoRow', bound)
    show('conversationRow', bound && session && r.enabled)
    input('auto').checked = !!r.enabled
    input('conversation').checked = !r.off
    show('grant', !r.permission && !r.fault)
    show('resume', suggest)
    show('other', saved)
    text('resume', suggest ? '确认使用 ' + saved.label : '')
    text('other', enteringOther ? '返回上次关联账号' : '使用其他账号')
    show('verify', manual && !suggest)
    const canBind = r.permission && r.unbound && current
    show('previous', canBind && r.profile)
    show('recover', canBind && site === GOOGLE && !r.profile)
    show('first', canBind)
    text('first', r.legacy || r.profile ? '作为新账号开启备份' : '开启此账号的自动备份')
    show('actions', bound)
    show('adopt', bound && r.unassigned && r.profile && current)
    input('sync').disabled = !!r.syncing
    text('sync', r.syncing ? '同步中…' : '立即同步')
    text(
      'hint',
      err ||
        (conflict
          ? '页面有多个账号标识，请核对登录状态后刷新。'
          : !r.permission
            ? '首次使用请授权，再打开已登录的' + names[site] + ' 页面。'
            : suggest
              ? single
                ? '也可以只确认本次对话。'
                : 'DeepSeek 未提供完整账号信息，请先确认本次对话。'
              : manual
                ? '网页未提供唯一账号标识。请核对当前对话所属的登录邮箱或手机，仅本次打开有效。'
                : r.unknown
                  ? current
                    ? !page.data
                      ? '请刷新当前页面后重试。'
                      : site === GOOGLE
                        ? '请确认已登录唯一的 Google 账号。'
                        : '请打开具体对话核对登录账号。'
                    : '请打开对应网站以识别账号。'
                  : r.unbound
                    ? r.profile
                      ? '如属于原账号，请关联原备份。若登录了其他账号，请按新账号开启。'
                      : r.legacy
                        ? '存在旧版备份，请先核对原代号。'
                        : '确认开启后将备份到当前授权的印象笔记。'
                    : r.unassigned
                      ? '旧版暂存记录尚未全部核对，已保留在本机。'
                      : current && !sid
                        ? '尚未识别到具体会话。'
                        : ''),
    )
  }
  async function act(op: string, params: any = {}) {
    if (busy || !page) return
    busy = true
    epoch++
    text('report', '')
    try {
      if (op === 'grant') {
        if (!(await chrome.permissions.request({ origins: [origins[site]] }))) throw Error('站点未授权')
        const result = await send({ op: 'register', site })
        if (result.fault) throw Error(result.fault)
        return
      }
      const now = await readPage()
      if (page.key !== now.key) throw Error('页面或登录账号已变化，请重新确认')
      if (op === 'verify' || op === 'resume') {
        if (!now.data?.verificationId || now.data.sid !== now.sid || now.data.identity)
          throw Error('请刷新当前对话页面再核对')
        let login
        if (op === 'resume') {
          const r = await send({ ...request, op, owner: status.owner, ...status.saved })
          if (r.fault || !r.login) throw Error(r.fault || '请重新核对账号')
          login = r.login
        } else {
          const address = input('mail').value.trim().toLowerCase()
          input('mail').value = ''
          const phone = /^\+?\d{7,15}$/.test(address)
          if (!phone && !/^[^\s@*•…]+@[\w.-]+\.[a-z]+$/i.test(address))
            throw Error('请核对完整邮箱或手机号')
          login = {
            account: await fingerprint((phone ? 'deepseek:phone:' : 'deepseek:email:') + address),
            label: phone ? '•••• ' + address.slice(-4) : address[0] + '•••@' + address.split('@')[1],
          }
        }
        if (now.key !== (await readPage()).key) throw Error('页面已变化，请重新核对账号')
        if (
          !now.tabId ||
          !(await chrome.tabs.sendMessage(now.tabId, {
            op: 'verify',
            sid: now.sid,
            verificationId: now.data.verificationId,
            login,
          }))
        )
          throw Error('请重新打开对话')
        return
      }
      if (
        op === 'enable' &&
        !status.scope &&
        !confirm(
          params.choice === 'legacy'
            ? '确认当前登录账号对应旧备份 ' +
                (status.profile || params.legacyProfile) +
                '，并继续使用原笔记？'
            : '确认开启此账号的独立备份？已有备份请先关联原代号。',
        )
      )
        return
      if (op === 'zip') {
        if (
          !confirm('请核对导出包属于 ' + names[site] + ' 的 ' + status.label + '。确认选择 ZIP 文件？')
        )
          return
        op = site === GOOGLE ? 'takeout' : 'import'
        text('report', '请在系统对话框中选择文件…')
      }
      const latest = await readPage()
      if (latest.key !== page.key) throw Error('页面已变化，请重新核对账号')
      const r = await send({
        ...request,
        op,
        scope: status.scope,
        owner: status.owner,
        revision: status.revision || 0,
        account: status.account,
        ...params,
      })
      if (r.fault) throw Error(r.fault)
      if (r.lastImport) {
        text('report', '')
        text('lastImport', importReport(r.lastImport))
      }
      if (
        request.current &&
        request.sid &&
        page.tabId &&
        (['pause', 'enable'].includes(op) || (op === 'single' && !page.data?.identity)) &&
        !params.off
      )
        await chrome.tabs.sendMessage(page.tabId, { op: 'rescan' }).catch(() => {})
    } catch (e: any) {
      text('report', e.message)
    } finally {
      busy = false
      await refresh()
    }
  }
  el('grant').onclick = () => void act('grant')
  el('resume').onclick = () => void act('resume')
  el('other').onclick = () => {
    if (busy) return
    enteringOther = !enteringOther
    input('mail').value = ''
    text('report', '')
    paint(status)
    if (enteringOther) input('mail').focus()
  }
  el('adopt').onclick = () => {
    if (confirm('请核对当前账号与原代号，确认这台浏览器旧版暂存的 DeepSeek 任务都属于该账号？'))
      void act('adopt')
  }
  el('first').onclick = () => void act('enable', { on: true, choice: 'new' })
  el('previous').onclick = () => void act('enable', { on: true, choice: 'legacy' })
  el('recover').onsubmit = (e) => {
    e.preventDefault()
    void act('enable', { on: true, choice: 'legacy', legacyProfile: input('alias').value.trim() })
  }
  el('verify').onsubmit = (e) => {
    e.preventDefault()
    void act('verify')
  }
  el('auto').onchange = () => void act('enable', { on: input('auto').checked })
  el('single').onchange = () =>
    void act('single', {
      on: input('single').checked,
      tabId: page.tabId,
      verificationId: page.data?.verificationId,
      ...status.saved,
    })
  el('conversation').onchange = () => void act('pause', { off: !input('conversation').checked })
  el('sync').onclick = () => void act('retry')
  el('zip').onclick = () => void act('zip')
  return {
    site,
    card,
    async update(p: Page, reset: boolean, i: number) {
      const current = site === p.site
      if (reset) {
        enteringOther = false
        card.open = current
        card.classList.toggle('active', current)
        show('current', current)
        text('report', '')
        input('alias').value = input('mail').value = ''
        text('summary', '正在核对…')
        card.querySelector<HTMLElement>('.inside')!.hidden = true
      }
      const m = { site, op: 'status', current, ...(current ? { sid: p.sid, ...p.data?.identity } : {}) }
      const r = await send(m).catch(() => ({ fault: '接收程序未连接' }))
      if (i !== epoch) return
      request = m
      page = p
      paint(r)
      card.querySelector<HTMLElement>('.inside')!.hidden = false
    },
  }
}
const cards = [makeCard('deepseek'), makeCard(GOOGLE)]
async function refresh() {
  if (refreshing || busy) return
  refreshing = true
  try {
    const i = ++epoch
    const page = await readPage()
    const reset = page.key !== pageKey
    pageKey = page.key
    if (reset) {
      host.prepend((cards.find((c) => c.site === page.site) || cards[0]).card)
      $('context').textContent = page.site
        ? ''
        : page.readable
          ? '当前页面不支持对话采集，可在下方管理备份。'
          : '暂时无法识别当前页面，可在下方管理备份。'
    }
    await Promise.all(cards.map((c) => c.update(page, reset, i)))
  } finally {
    refreshing = false
  }
}
void refresh()
setInterval(refresh, 3500)
