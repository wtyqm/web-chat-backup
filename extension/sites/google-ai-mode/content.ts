import { login } from '../../identity.ts'
import { stageBlobs } from '../../attachments.ts'
import { photos, attach, type Gallery } from './images.ts'
import Turndown from 'turndown'
import { cleanPrompt } from '../../../contracts/google.ts'
import { gfm } from 'turndown-plugin-gfm'
import { fingerprint, GOOGLE, googleHints, identify, isMode, thread } from './identity.ts'
import type { Message, Snapshot } from '../../../contracts/model.ts'

const md = new Turndown({ codeBlockStyle: 'fenced', headingStyle: 'atx' }).use(gfm)
const rootSelector = '[data-xid="aim-mars-turn-root"]'
const prompts = '.ilZyRc.R7mRQb,.Ax52xb,.tonYlb'
const replies = '[data-xid="VpUvz"],[jsname="KFl8ub"].mZJni'
const busy =
  '[aria-label^="Stop generating" i],[aria-label="Stop" i],[aria-label*="停止生成"],[aria-label="停止"],[aria-busy="true"]'
const visible = (e: Element) =>
  e.getClientRects().length > 0 &&
  !e.closest('[hidden],[aria-hidden=true]') &&
  getComputedStyle(e).visibility !== 'hidden'
function items(el: ParentNode, sel: string) {
  return Array.from(el.querySelectorAll<HTMLElement>(sel)).filter(visible)
}
function outer(nodes: HTMLElement[]) {
  return nodes.filter((e) => !nodes.some((other) => e !== other && other.contains(e)))
}
function clean(el: HTMLElement, answer = false) {
  const c = el.cloneNode(true) as HTMLElement
  c.querySelectorAll(
    'button,[role=button]:not(a),script,style,svg,iframe,input,textarea,nav,form,[aria-hidden=true],[hidden],[role=navigation],noscript',
  ).forEach((x) => x.remove())
  c.querySelectorAll('a').forEach((a) => {
    if (
      !/^https?:\/\//i.test(a.getAttribute('href') || '') ||
      (a.hostname === 'www.google.com' && a.pathname === '/search')
    )
      a.replaceWith(...a.childNodes)
    else if (!a.textContent?.trim()) a.textContent = a.getAttribute('aria-label') || a.hostname
  })
  c.querySelectorAll('img').forEach((img) => img.replaceWith('[' + (img.alt || '图片') + ']'))
  if (!answer) return (c.textContent || '').trim()
  for (const node of c.querySelectorAll('span,div')) {
    if (!node.children.length && /^\[Highlight (?:start|end)\]$/.test(node.textContent?.trim() || ''))
      node.remove()
  }
  return md
    .turndown(c)
    .replace(/\n\nAI can make mistakes, so double-check responses[\s\S]*$/, '')
    .replace(/\n\nCopied to clipboardFailed to copy to clipboard\.[\s\S]*$/, '')
    .trim()
}
function extract(root: HTMLElement, gallery: Gallery) {
  let questions = items(root, prompts)
  const answers = outer(items(root, replies))
  const streams = outer(items(root, '[data-streaming-container]'))
  const parts = answers.length ? answers : streams
  // Some prompt wrappers contain the entire answer and its accessibility title.
  questions = questions.filter(
    (e) =>
      !parts.some((r) => r.contains(e) || e.contains(r)) &&
      !questions.some((x) => x !== e && e.contains(x)),
  )
  if (!questions.length)
    questions = items(root, 'span[role=heading],h2,h3,[role=heading]').filter(
      (e) =>
        !parts.some((r) => r.contains(e) || e.contains(r)) &&
        !/^(AI Mode (reply|Conversation)|AI 模式)/i.test(e.innerText.trim()),
    )
  const result: Message[] = []
  for (const [i, q] of questions.entries()) {
    const heading = items(q, 'span[role=heading],h2,h3').find((x) => !/^You said:/.test(x.innerText))
    const question = cleanPrompt(clean(heading || q))
    const next = questions[i + 1]
    const reply = parts.filter(
      (a) =>
        q.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING &&
        (!next || a.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING),
    )
    const text = reply
      .map((a) => clean(a, true))
      .filter(Boolean)
      .join('\n\n')
    const images = photos(reply, visible)
    if (!question || (!text && !images.length)) return []
    const user: Message = { role: 'user', text: question, files: [] }
    const answer: Message = { role: 'assistant', text: text || '[图片]', files: [] }
    gallery.set(user, photos([q], visible))
    gallery.set(answer, images)
    result.push(user, answer)
  }
  return result
}
export async function currentAccount() {
  return (await login(GOOGLE))?.account
}
function install() {
  if ((window as any).__wcbGoogle) return
  ;(window as any).__wcbGoogle = true
  let sid: string | undefined,
    phase = '等待识别会话',
    last = '',
    pending = '',
    stableSince = 0,
    active = false,
    info = '',
    previousAccount: string | undefined,
    previousPrompt: HTMLElement | undefined,
    previousRoot: HTMLElement | undefined,
    previousId = '',
    previousBody = ''
  async function scan() {
    if (active || !chrome.runtime?.id) return
    active = true
    try {
      const url = location.href
      const raw = thread(url)
      if (!raw) {
        sid = undefined
        phase = isMode(url) ? '等待会话编号' : '非 AI 模式'
        last = pending = ''
        return
      }
      const id = await identify([raw])
      if (id !== sid) {
        pending = last = ''
        sid = id
      }
      if (!id) return
      const identity = await login(GOOGLE)
      const account = identity?.account
      const access = await chrome.runtime.sendMessage({
        op: 'enabled',
        sid,
        account,
        label: identity?.label,
      })
      if (!access?.enabled) {
        last = ''
        phase = access?.phase || access?.fault || '采集已暂停'
        pending = ''
        return
      }
      if (location.href !== url) return
      const main = document.querySelector<HTMLElement>('main,[role=main]') || document.body
      const roots = outer(items(main, rootSelector))
      const areas = roots.length ? roots : [main]
      const prompt = items(main, prompts)[0] || areas[0]
      if (previousPrompt === prompt && previousAccount !== account) {
        phase = '账号已切换，请等待页面更新或刷新'
        pending = ''
        return
      }
      const identities = items(main, '[data-session-thread-id]').map(
        (e) => e.dataset.sessionThreadId || '',
      )
      if (main.dataset.sessionThreadId) identities.push(main.dataset.sessionThreadId)
      const item = document.getElementById('BAyyLe' + raw)
      const matched = !!item && visible(item)
      info =
        '会话 ' +
        Number(matched) +
        ' / ' +
        identities.length +
        ' · 区域 ' +
        roots.length +
        ' · 提问 ' +
        items(main, prompts).length +
        ' · 标题 ' +
        items(main, '[role=heading],h2,h3').length +
        ' · 回答 ' +
        items(main, replies).length +
        ' · 内容 ' +
        items(main, '[data-streaming-container]').length
      if (
        (identities.length && !identities.every((v) => v === raw)) ||
        (!matched && !identities.length)
      ) {
        phase = '待确认会话'
        pending = ''
        return
      }
      if (
        items(main, busy).length ||
        items(document, '[aria-label^="Stop generating" i],[aria-label*="停止生成"]').length
      ) {
        phase = '正在生成'
        pending = ''
        return
      }
      const gallery: Gallery = new Map()
      const turns = areas.map((area) => extract(area, gallery))
      if (turns.some((t) => !t.length)) {
        phase = '等待完整问答'
        pending = ''
        return
      }
      const messages = turns.flat()
      if (!identities.length) {
        const normalize = (v: string) => v.normalize().replace(/\s+/g, ' ').trim()
        const first = normalize(messages[0].text)
        const query = normalize(new URL(url).searchParams.get('q') || '')
        if (!roots.length || !query || query !== first) {
          phase = '等待会话与首问匹配'
          pending = ''
          return
        }
      }
      const body = await fingerprint(JSON.stringify(messages))
      const media = await fingerprint(
        JSON.stringify([...gallery.values()].map((list) => list.map((p) => [p.src, p.ready]))),
      )
      if (previousId !== id && previousRoot === areas[0] && previousBody === body) {
        phase = '等待切换完成'
        pending = ''
        return
      }
      previousAccount = account
      previousPrompt = prompt
      const key =
        String(access.inspect) +
        access.scope +
        account +
        ':' +
        id +
        body +
        media +
        String(
          !!main.querySelector(
            '[data-partial=true],[aria-label="Load earlier messages"],[aria-label*="加载更早"]',
          ),
        )
      if (key === last) {
        pending = key
        phase = ''
        return
      }
      if (pending !== key) {
        pending = key
        stableSince = Date.now()
        phase = '等待回答稳定'
        return
      }
      if (Date.now() - stableSince < 3000) return
      if (location.href !== url || (await currentAccount()) !== account) return
      const route = { account, sid: id, scope: access.scope }
      phase = '正在处理配图'
      const blobs = await attach(gallery, route, access.inspect)
      const transfer = await stageBlobs(blobs, route)
      if (
        location.href !== url ||
        !prompt.isConnected ||
        areas.some((a) => !a.isConnected) ||
        (await currentAccount()) !== account ||
        items(main, busy).length
      )
        return
      const snapshot: Snapshot = {
        site: GOOGLE,
        sid: id,
        source: 'web',
        ...(await googleHints(raw, url)),
        title: messages[0].text.slice(0, 110),
        messages,
        partial: !!main.querySelector(
          '[data-partial=true],[aria-label="Load earlier messages"],[aria-label*="加载更早"]',
        ),
      }
      const response = await chrome.runtime.sendMessage({
        op: 'capture',
        account,
        sid: id,
        snapshot,
        ...transfer,
        inspect: access.inspect,
        scope: access.scope,
      })
      if (response?.enabled) {
        last = key
        phase = ''
        previousId = id
        previousRoot = areas[0]
        previousBody = body
      } else phase = response?.fault || '等待重试'
    } catch {
      phase = '采集未完成，将重试'
    } finally {
      active = false
    }
  }
  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m.op === 'identity') {
      void login(GOOGLE).then((identity) => reply({ identity, sid, phase }))
      return true
    }
    if (m.op === 'phase') reply({ sid, phase, info })
    if (m.op === 'rescan') {
      dirty = true
      last = pending = ''
      void scan()
      reply(true)
    }
  })
  // Poll only for navigation and settling. Idle transcripts need no repeated serialization.
  let dirty = true,
    seen = '',
    nextCheck = 0
  const changes = new MutationObserver(() => {
    dirty = true
  })
  changes.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      'aria-busy',
      'aria-hidden',
      'aria-label',
      'data-session-thread-id',
      'src',
      'srcset',
      'data-src',
      'data-iurl',
    ],
  })
  document.addEventListener(
    'load',
    (e) => {
      if (e.target instanceof HTMLImageElement) dirty = true
    },
    true,
  )
  const timer = setInterval(() => {
    if (!chrome.runtime?.id) {
      clearInterval(timer)
      changes.disconnect()
      return
    }
    if (!active && (seen !== location.href || dirty || pending !== last || Date.now() >= nextCheck)) {
      dirty = false
      seen = location.href
      nextCheck = Date.now() + 30000
      if (isMode(seen) || sid) void scan()
    }
  }, 500)
  void scan()
}
install()
