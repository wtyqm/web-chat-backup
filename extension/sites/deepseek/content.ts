import { accountControls, login, type Login } from '../../identity.ts'
import Turndown from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import { MAX_FILE, type Snapshot, type Message, type FileRef } from '../../../contracts/model.ts'
const md = new Turndown({ codeBlockStyle: 'fenced', headingStyle: 'atx' }).use(gfm)
md.remove(['button', 'script', 'style', 'svg' as any])
md.addRule('code', {
  filter: 'pre',
  replacement: (_, e) => '\n\n```\n' + (e.querySelector('code') || e).textContent + '\n```\n\n',
})
const session = () => location.pathname.match(/^\/a\/chat\/s\/([\w-]+)/)?.[1]
const rowSelectors = [
  '[data-message-author-role]',
  '[data-role="user"],[data-role="assistant"]',
  '.ds-message',
  '[data-message-id]',
  '._9663006,._4f9bf79',
]
const rowSelector = rowSelectors.join(',')
function rows() {
  for (const selector of rowSelectors) {
    const all = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
      (e) => !e.parentElement?.closest(selector) && e.getClientRects().length > 0,
    )
    if (all.length >= 2) return all
  }
  return []
}
const busySelector =
  '[aria-label*="停止生成"],[title*="停止生成"],[aria-label*="Stop generating" i],[data-generating="true"],[aria-busy=true].ds-message,.ds-loading,.ds-typing-cursor'
const busy = () =>
  Array.from(document.querySelectorAll<HTMLElement>(busySelector)).some(
    (e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden',
  )
const monitored =
  rowSelector + ',' + busySelector + ',textarea,[contenteditable=true],title,' + accountControls
function relevant(m: MutationRecord) {
  const el = m.target instanceof Element ? m.target : m.target.parentElement
  if (el?.closest(monitored) || m.type === 'attributes') return true
  return [...m.addedNodes, ...m.removedNodes].some(
    (n) => n instanceof Element && (n.matches(monitored) || n.querySelector(monitored)),
  )
}
function role(e: HTMLElement) {
  const explicit = e.dataset.messageAuthorRole || e.dataset.role
  if (explicit === 'assistant' || explicit === 'user') return explicit
  return e.matches('._9663006')
    ? 'user'
    : e.querySelector('.ds-markdown,.ds-think-content') || e.matches('._4f9bf79')
      ? 'assistant'
      : 'user'
}
function extract(e: HTMLElement, r: Message['role']) {
  const copy = e.cloneNode(true) as HTMLElement
  copy
    .querySelectorAll(
      'button,[role="button"],.ds-think-content,.ds-think-header,.ds-icon-button,.ds-message-actions,[data-testid="thought"],[aria-hidden="true"],svg,[data-file-name]',
    )
    .forEach((n) => n.remove())
  const blocks = Array.from(copy.querySelectorAll<HTMLElement>('.ds-markdown'))
  if (r === 'assistant' && blocks.length) return blocks.map((el) => md.turndown(el)).join('\n\n')
  return r === 'assistant' ? md.turndown(copy) : (copy.textContent || '').trim()
}
function encode(buf: Uint8Array) {
  let s = ''
  for (let i = 0; i < buf.length; i += 16384) s += String.fromCharCode(...buf.subarray(i, i + 16384))
  return btoa(s)
}
function install() {
  const win = window as any
  if (win.__webChatBackup) return
  win.__webChatBackup = true
  let manual: { sid: string; login: Login } | undefined
  let verificationId = crypto.randomUUID()
  function resetVerification() {
    manual = undefined
    verificationId = crypto.randomUUID()
  }
  let priorAccount = ''
  async function current(): Promise<(Login & { single?: boolean }) | undefined | null> {
    const sid = session()
    const found = await login('deepseek')
    if (found !== undefined || manual?.sid !== sid) manual = undefined
    if (manual) return manual.login
    const result = await chrome.runtime.sendMessage({
      op: 'resolveDeepSeek',
      sid,
      detected: found?.account,
      conflict: found === null,
    })
    if (result?.fault) throw Error(result.fault)
    return found === undefined ? result?.login : found
  }
  let timer = 0,
    revision = 0,
    last = '',
    route = session(),
    op = 0,
    opid = '',
    before = '',
    force = false,
    phase = '等待识别会话',
    observed = route
  let rendered:
    | { account?: string; sid: string; first: HTMLElement; last: HTMLElement; text: string }
    | undefined
  let files: File[] = [],
    submitted: File[] = []
  const operation = () => {
    before = rows()
      .map((e) => e.innerText)
      .join('\n')
    op = Date.now()
    opid = crypto.randomUUID()
    submitted = files
    files = []
    schedule()
  }
  function remember(e: Event, list: FileList | null | undefined) {
    if (!e.isTrusted || !list?.length) return
    files = Array.from(list)
  }
  document.addEventListener('change', (e) => remember(e, (e.target as HTMLInputElement)?.files), true)
  document.addEventListener('paste', (e) => remember(e, e.clipboardData?.files), true)
  document.addEventListener('drop', (e) => remember(e, e.dataTransfer?.files), true)
  document.addEventListener(
    'keydown',
    (e) => {
      if (
        e.isTrusted &&
        e.key === 'Enter' &&
        !e.shiftKey &&
        !e.isComposing &&
        (e.target as Element)?.closest('textarea,[contenteditable=true]')
      )
        operation()
    },
    true,
  )
  document.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted) return
      const b = (e.target as Element)?.closest('button,[role=button],.ds-icon-button')
      if (!b) return
      const label = [b.getAttribute('aria-label'), b.getAttribute('title'), b.textContent].join(' ')
      if (
        /发送|重新生成|再试|上一|下一|切换|保存并|重试|send|regenerate|retry|previous|next/i.test(
          label,
        ) ||
        (!label.trim() &&
          (b.closest('form') ||
            b.parentElement?.querySelector('textarea') ||
            b.closest('.ds-message') ||
            /\d+\s*\/\s*\d+/.test(b.parentElement?.textContent || '')))
      )
        operation()
    },
    true,
  )
  async function scan(rev: number) {
    const sid = session()
    if (!chrome.runtime.id) return
    if (!sid) {
      await current()
      return
    }
    if (route !== sid) {
      if (route) {
        op = 0
        submitted = []
        files = []
      }
      route = sid
      last = ''
    }
    const identity = await current()
    if (rev !== revision || sid !== session()) return
    const single = identity?.single
    const account = identity?.account
    if (priorAccount && priorAccount !== account) {
      last = before = opid = ''
      files = []
      submitted = []
      op = 0
    }
    priorAccount = account || ''
    const access = await chrome.runtime.sendMessage({
      op: 'enabled',
      single,
      sid,
      account,
      label: identity?.label,
    })
    if (rev !== revision || sid !== session()) return
    if (access?.fault) throw Error('等待页面切换完成')
    if (!access?.enabled) {
      phase = access?.phase || '采集已暂停'
      submitted = []
      files = []
      return
    }
    const elements = rows()
    if (busy()) {
      phase = '等待生成结束'
      return
    }
    if (!elements.length) {
      phase = '尚未识别完整问答'
      return
    }
    // A router can replace the URL seconds before replacing the old message list.
    const firstRow = elements[0],
      lastRow = elements.at(-1)!
    if (
      rendered &&
      rendered.account !== account &&
      (rendered.first === firstRow || rendered.last === lastRow)
    ) {
      phase = '账号已切换，请等待页面更新或刷新'
      return
    }
    const textKey = firstRow.innerText + '\n' + lastRow.innerText
    if (
      rendered &&
      rendered.sid !== sid &&
      rendered.first === firstRow &&
      rendered.last === lastRow &&
      rendered.text === textKey
    ) {
      phase = '等待新会话内容加载'
      return
    }
    rendered = { account, sid, first: firstRow, last: lastRow, text: textKey }
    phase = '正在识别问答'
    const snapshot: Snapshot = {
      site: 'deepseek',
      source: 'web',
      sid,
      title: document.title.replace(/\s*[-|·]\s*DeepSeek.*$/i, '').slice(0, 150),
      messages: [],
    }
    const blobs: Record<string, string> = {}
    let used = 0
    // Keep attachment bytes local while only checking the cloud.
    for (const [i, e] of elements.entries()) {
      const r = role(e),
        text = extract(e, r)
      const id = e.dataset.messageId || e.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
      const m: Message = { role: r, text, files: [] }
      if (id && /^\d+$/.test(id)) m.id = id
      const available = new Map<string, Blob>()
      const names = new Set<string>()
      for (const link of e.querySelectorAll<HTMLElement>(
        '[data-file-name],a[download],.ds-file-name,[class*="file-name"]',
      )) {
        const name = (
          link.dataset.fileName ||
          link.getAttribute('download') ||
          link.textContent ||
          ''
        ).trim()
        if (name) names.add(name)
      }
      for (const image of e.querySelectorAll<HTMLImageElement>('img[src]')) {
        if (image.closest('button,[role=button]') || image.naturalWidth < 48) continue
        const name = image.alt?.match(/\.(png|jpe?g|webp|gif)$/i)
          ? image.alt
          : 'image-' + (names.size + 1) + '.png'
        names.add(name)
        if (
          !access.inspect &&
          (image.src.startsWith('blob:' + location.origin + '/') ||
            image.src.startsWith('data:image/') ||
            image.src.startsWith(location.origin + '/'))
        ) {
          try {
            const response = await fetch(image.src, { redirect: 'error' })
            if (response.ok && response.headers.get('content-type')?.startsWith('image/'))
              available.set(name, await response.blob())
          } catch {}
        }
      }
      if (!access.inspect && r === 'user' && i === elements.length - 2 && op)
        for (const file of submitted) {
          if (names.has(file.name) || e.innerText.includes(file.name)) {
            names.add(file.name)
            available.set(file.name, file)
          } else if (
            file.type.startsWith('image/') &&
            submitted.length === 1 &&
            names.size === 1 &&
            e.querySelector('img')
          )
            available.set([...names][0], file)
        }
      for (const name of names) {
        const f: FileRef = { name: name.slice(0, 500) },
          b = available.get(name)
        if (b && b.size + used <= MAX_FILE) {
          const bytes = new Uint8Array(await b.arrayBuffer())
          used += b.size
          f.size = b.size
          f.mime = b.type || undefined
          f.sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (v) =>
            v.toString(16).padStart(2, '0'),
          ).join('')
          blobs[f.sha] = encode(bytes)
        } else f.reason = b ? '超出本机传输限制' : '网页未提供原件'
        m.files.push(f)
      }
      if (!text && !m.files.length) {
        phase = '等待消息内容加载'
        return
      }
      snapshot.messages.push(m)
    }
    const msgs = snapshot.messages,
      lastMsg = msgs.at(-1)!
    if (rev !== revision || sid !== session()) return
    if (lastMsg.role !== 'assistant' || busy()) {
      phase = '等待生成结束'
      return
    }
    if (!snapshot.title || /^deepseek/i.test(snapshot.title))
      snapshot.title = msgs[0].text.slice(0, 90) || 'DeepSeek'
    const first = elements[0].closest<HTMLElement>('[data-index]')
    snapshot.partial =
      msgs[0].role !== 'user' ||
      Number(first?.dataset.index) > 0 ||
      !!document.querySelector('[data-has-more="true"]')
    if (/已停止生成|生成已停止|网络错误|生成失败|generation stopped/i.test(elements.at(-1)!.innerText))
      lastMsg.state = 'INCOMPLETE'
    const fingerprint = JSON.stringify([
      account,
      access.scope,
      access.inspect,
      snapshot.partial,
      snapshot.title,
      msgs.map((m) => [m.role, m.id, m.text, m.state, m.files.map((f) => f.name)]),
    ])
    if (op && before !== elements.map((e) => e.innerText).join('\n') && Date.now() - op < 600000) {
      snapshot.action = op
      snapshot.event = opid
    }
    if (last === fingerprint && !force && !snapshot.action) {
      phase = ''
      return
    }
    if (
      !force &&
      lastMsg.state !== 'INCOMPLETE' &&
      !elements.at(-1)?.querySelector('button,[role="button"],.ds-icon-button') &&
      !document.querySelector('textarea:not([disabled]),[contenteditable=true]')
    ) {
      phase = '等待回答完成标志'
      return
    }
    phase = '正在提交当前会话'
    const encoded = JSON.stringify(blobs)
    const chunks: string[] = []
    if (!access.inspect && encoded.length > 2000000) {
      const ticket = crypto.randomUUID()
      for (let i = 0; i < encoded.length; i += 2000000) {
        const key = 'piece:' + ticket + ':' + chunks.length
        const ok = await chrome.runtime.sendMessage({
          op: 'blob',
          single,
          account,
          scope: access.scope,
          sid,
          key,
          data: encoded.slice(i, i + 2000000),
        })
        if (!ok?.enabled) throw Error('附件传输中断')
        chunks.push(key)
      }
    }
    if (rev !== revision || sid !== session()) return
    const latest = await current()
    if (latest?.account !== account || latest?.single !== single || rev !== revision) return
    const res = await chrome.runtime.sendMessage({
      op: 'capture',
      single,
      account,
      sid,
      inspect: access.inspect,
      scope: access.scope,
      snapshot,
      blobs: chunks.length ? {} : blobs,
      chunks,
    })
    if (res?.fault) throw Error('保存待重试')
    if (res?.enabled && rev === revision) {
      phase = ''
      last = fingerprint
      op = 0
      submitted = []
      force = false
    }
  }
  function schedule() {
    if (!chrome.runtime?.id) return
    if (observed !== session()) {
      resetVerification()
      observed = session()
      phase = '等待识别会话'
    }
    const rev = ++revision
    clearTimeout(timer)
    timer = window.setTimeout(
      () =>
        scan(rev).catch(() => {
          if (chrome.runtime.id && rev === revision) {
            phase = '采集未完成，将重试'
            timer = window.setTimeout(schedule, 5000)
          }
        }),
      2100,
    )
  }
  window.addEventListener('pagehide', resetVerification)
  window.addEventListener('storage', () => {
    resetVerification()
    schedule()
  })
  window.addEventListener('popstate', schedule)
  window.addEventListener('pageshow', schedule)
  ;(window as any).navigation?.addEventListener('currententrychange', schedule)
  new MutationObserver((changes) => {
    if (observed !== session() || changes.some(relevant)) schedule()
  }).observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      'data-current-user-id',
      'data-user-id',
      'data-email',
      'aria-label',
      'aria-busy',
      'data-generating',
      'disabled',
    ],
  })
  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m.op === 'identity') {
      const id = verificationId
      void current().then(
        (identity) =>
          reply(
            id === verificationId
              ? { identity, sid: session(), phase, manual: !!manual, verificationId }
              : undefined,
          ),
        () => reply(undefined),
      )
      return true
    }
    if (
      m.op === 'verify' &&
      session() &&
      m.sid === session() &&
      m.verificationId === verificationId &&
      m.login
    ) {
      manual = { sid: session()!, login: m.login }
      phase = '正在核对备份'
      last = ''
      schedule()
      reply(true)
      return
    }
    if (m.op === 'phase') {
      reply({ sid: session(), phase })
      return
    }
    if (m.op === 'rescan') {
      phase = '重新识别会话'
      force = true
      schedule()
      reply(true)
    }
  })
  const timerCheck = setInterval(() => {
    if (!chrome.runtime?.id) clearInterval(timerCheck)
    else if (session()) schedule()
  }, 30000)
  schedule()
}
install()
