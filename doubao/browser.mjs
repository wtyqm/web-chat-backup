import { chromium } from 'playwright-core'
import { cardPreview, imagePreview } from './preview.mjs'
import path from 'node:path'
import { createHash } from 'node:crypto'
export const home = 'https://www.doubao.com/chat/'
export const root = path.join(process.env.LOCALAPPDATA, 'WebChatBackup-Doubao')
export const digest = (x) => createHash('sha256').update(x).digest('hex')
// Only retry navigation and reads, never replay a NoteStore write.
export async function retryRead(
  read,
  delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  for (let i = 0; ; i++) {
    try {
      return await read()
    } catch (e) {
      if (i >= 2 || e?.name !== 'TimeoutError') throw e
      await delay(i === 0 ? 3000 : 9000)
    }
  }
}
export async function openBrowser() {
  const context = await chromium
    .launchPersistentContext(path.join(root, 'browser'), {
      executablePath: path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
      headless: true,
      chromiumSandbox: true,
      locale: 'zh-CN',
      acceptDownloads: false,
      viewport: { width: 1440, height: 2380 },
      timeout: 22000,
      args: ['--disable-background-mode', '--disable-sync'],
    })
    .catch(() => {
      throw Error('browser-busy')
    })
  context.setDefaultTimeout(15000)
  return context
}
export async function identity(page) {
  return retryRead(() => readIdentity(page))
}
async function readIdentity(page) {
  await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 35000 })
  if (new URL(page.url()).origin !== 'https://www.doubao.com') throw Error('unknown-site')
  const settings = page.locator('[data-testid=sidebar_footer_setting_entry]')
  await page
    .locator('[data-testid=sidebar_footer_setting_entry],[data-testid=to_login_button]')
    .first()
    .waitFor({ state: 'visible' })
  if (await page.locator('[data-testid=to_login_button]').isVisible()) throw Error('login-needed')
  await page.waitForTimeout(800)
  await settings.click()
  const dialog = page
    .getByRole('dialog')
    .filter({ hasText: /豆包号\s*[:：]\s*\d+/ })
    .first()
  await dialog.waitFor({ state: 'visible' })
  const id = (await dialog.innerText()).match(/豆包号\s*[:：]\s*(\d{4,32})/)?.[1]
  if (!id) throw Error('identity-missing')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  return digest('doubao:' + id)
}
export async function discover(page) {
  const list = page.locator('[data-testid=chat_list_wrapper]')
  await list.waitFor({ state: 'visible' })
  await page.waitForTimeout(1600)
  const ids = new Set()
  let idle = 0
  for (let i = 0; i < 500; i++) {
    const before = ids.size
    const r = await list.evaluate((box) => {
      const s = box.parentElement
      const items = Array.from(
        box.querySelectorAll('[data-testid=conversation-list-v2-item][data-conversation-id]'),
      )
      const ids = items.map((el) => {
        const id = el.dataset.conversationId
        const a = el.closest('a')
        return /^\d{4,40}$/.test(id) && a?.origin === location.origin && a.pathname === '/chat/' + id
          ? id
          : null
      })
      const end = s.scrollTop + s.clientHeight >= s.scrollHeight - 3
      s.scrollTop += Math.max(100, Math.floor(s.clientHeight * 0.8))
      return { end, ids }
    })
    if (r.ids.some((x) => !x)) throw Error('sidebar-unknown')
    for (const id of r.ids) ids.add(id)
    idle = r.end && ids.size === before ? idle + 1 : 0
    if (idle >= 4 && ids.size) return [...ids]
    if (idle > 10) throw Error('empty-history')
    await page.waitForTimeout(r.end ? 650 : 280)
  }
  throw Error('list-limit')
}
// Only take content belonging to the matched conversation. Exclude action bars, suggestions and avatars.
function frame({ sid, move }) {
  const list = document.querySelector('[data-testid=message-list]')
  if (
    location.origin !== 'https://www.doubao.com' ||
    location.pathname !== '/chat/' + sid ||
    list?.closest('[data-message-list-conversation]')?.dataset.messageListConversation !== sid
  )
    return null
  const nodes = [...list.querySelectorAll('[data-testid=message_content][data-message-id]')]
  if (!nodes.length || list.querySelector('[data-streaming=true]')) return null
  let scroll = nodes[0].parentElement
  while (scroll && scroll !== list && !/(auto|scroll)/.test(getComputedStyle(scroll).overflowY))
    scroll = scroll.parentElement
  if (!scroll || scroll === list) scroll = list.querySelector('.scroller') || list
  const bounds = scroll.getBoundingClientRect()
  const rows = nodes
    .filter((node) => {
      const r = (node.closest('.v_list_row') || node).getBoundingClientRect()
      return r.bottom >= bounds.top - 200 && r.top <= bounds.bottom + 200
    })
    .map((node) => {
      const role = node.closest('[data-message-role]')?.dataset.messageRole
      const texts = Array.from(node.querySelectorAll('[data-testid=message_text_content]'))
        .map((e) => {
          const t = e.cloneNode(true)
          for (const x of t.querySelectorAll(
            'button,[role=button],svg,script,style,[aria-hidden=true],[data-testid=message_action_bar],[data-testid=carousel-item],[data-testid=mdbox_image]',
          ))
            x.remove()
          for (const x of t.querySelectorAll('br')) x.replaceWith('\n')
          for (const x of t.querySelectorAll('p,li,pre,tr,div,h1,h2,h3,h4,h5,h6')) x.append('\n')
          for (const x of t.querySelectorAll('td,th')) x.append('\t')
          return t.textContent
            .replace(/\u200b/g, '')
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim()
        })
        .filter(Boolean)
      const images = Array.from(node.querySelectorAll('img')).flatMap((e, index) => {
        if (
          e.closest('button,[role=button],[data-testid=carousel-item],[data-testid=mdbox_image]') ||
          e.width < 42 ||
          e.height < 42
        )
          return []
        if (!e.complete || !e.naturalWidth) return [{ index, missing: true }]
        return [{ index }]
      })
      const files = Array.from(
        node.querySelectorAll('a[download],[data-file-name],[data-testid*=file_name]'),
        (x) => (x.download || x.dataset.fileName || x.textContent || '').trim().slice(0, 200),
      ).filter(Boolean)
      return { id: node.dataset.messageId, role, text: texts.join('\n\n'), images, files }
    })
  const bottom = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 5
  const top = scroll.scrollTop <= 2
  if (move === 'bottom') scroll.scrollTop = scroll.scrollHeight
  if (move === 'top') scroll.scrollTop = 0
  if (move === 'down') scroll.scrollTop += Math.max(140, Math.floor(scroll.clientHeight * 0.54))
  const details = [scroll.scrollTop, scroll.clientHeight, scroll.scrollHeight]
  return {
    rows,
    bottom,
    top,
    details,
    title:
      document.querySelector('[data-testid=editable_conversation_name]')?.innerText?.trim() ||
      document.title.replace(/\s*-\s*豆包$/, ''),
  }
}
export function joinWindows(current, following) {
  if (!current.length) return following
  const start = current.findIndex((x) => x.id === following[0]?.id)
  if (start < 0) throw Error('scroll-gap')
  for (let i = 0; i < Math.min(current.length - start, following.length); i++) {
    const a = current[start + i],
      b = following[i]
    if (a.id !== b.id || a.role !== b.role) throw Error('history-changing')
    // Older static messages may finish rendering after they enter the viewport.
    // Only merge within this page load. The cloud comparison remains strict.
    if (b.text.length > a.text.length) a.text = b.text
    if (!a.files.length && b.files.length) a.files = b.files
    for (const image of b.images)
      if (!a.images.some((x) => x.index === image.index)) a.images.push(image)
  }
  return current.concat(following.slice(current.length - start))
}
export async function collect(page, sid, withPictures = true, priorTail = null, progress = () => {}) {
  if (!/^\d{4,40}$/.test(sid)) throw Error('invalid-id')
  await page.goto(home + sid, { waitUntil: 'domcontentloaded', timeout: 35000 })
  await page
    .locator(
      '[data-message-list-conversation="' + sid + '"] [data-testid=message_content][data-message-id]',
    )
    .first()
    .waitFor({ state: 'attached' })
  await page.waitForTimeout(1350)
  let rows = [],
    title = '',
    stable = 0,
    bytes = 0
  const pictures = new Map()
  // First expand earlier pages. Paging can reset scrollTop to the end.
  await page.evaluate(frame, { sid, move: 'bottom' })
  await page.waitForTimeout(900)
  const tail = await page.evaluate(frame, { sid, move: '' })
  if (!tail?.bottom || !tail.rows.length) throw Error('tail-unconfirmed')
  const last = tail.rows.at(-1).id
  const fingerprint = digest(
    JSON.stringify([
      tail.title,
      tail.rows.slice(-2).map((x) => [x.id, x.role, x.text, x.images.length, x.files]),
    ]),
  )
  if (priorTail === fingerprint && tail.rows.at(-1).role === 'assistant') return { unchanged: true }
  await page.evaluate(frame, { sid, move: 'top' })
  let first = ''
  for (let i = 0; i < 160; i++) {
    await page.waitForTimeout(stable ? 900 : 500)
    const pre = await page.evaluate(frame, { sid, move: 'top' })
    const id = pre?.rows[0]?.id
    stable = pre?.top && id && first === id ? stable + 1 : 0
    first = id
    if (i % 10 === 0) progress('load', i, 0)
    if (process.env.WCB_COUNTS === '1' && i % 10 === 0) console.log('pre', i, pre?.details)
    if (stable >= 4) break
  }
  if (stable < 4) throw Error('top-unconfirmed')
  stable = 0
  for (let i = 0; i < 900; i++) {
    const a = await page.evaluate(frame, { sid, move: '' })
    if (!a?.rows.length) throw Error('not-ready')
    if (!rows.length && (!a.top || a.rows[0].id !== first)) throw Error('top-unconfirmed')
    title = a.title
    if (
      !a.rows.every((x) => /^\d{4,40}$/.test(x.id) && ['user', 'assistant'].includes(x.role)) ||
      new Set(a.rows.map((x) => x.id)).size !== a.rows.length
    )
      throw Error('unknown-row')
    const prev = rows.length
    if (i % 15 === 0) progress('read', i, prev)
    if (process.env.WCB_COUNTS === '1' && i % 10 === 1)
      console.log(i, prev, a.details, a.rows.map((x) => rows.findIndex((r) => r.id === x.id)).join('/'))
    try {
      rows = joinWindows(rows, a.rows)
    } catch (e) {
      if (process.env.WCB_COUNTS === '1')
        console.log(
          'window',
          i,
          prev,
          a.rows.map((x) => rows.findIndex((r) => r.id === x.id)),
          a.details,
          a.top,
          a.bottom,
        )
      throw e
    }
    if (withPictures)
      for (const row of a.rows) {
        const key = row.id + '--1'
        if (
          row.images.length ||
          (row.text && !row.files.length) ||
          pictures.has(key) ||
          bytes >= 24 * 1024 * 1024
        )
          continue
        const msg = page
          .locator('[data-testid=message_content][data-message-id="' + row.id + '"]')
          .first()
        const data = await cardPreview(page, msg).catch(() => null)
        if (data) {
          pictures.set(key, data)
          bytes += data.length
        }
      }
    if (withPictures)
      for (const row of a.rows)
        for (const img of row.images) {
          const key = row.id + '-' + img.index
          if (pictures.has(key) || bytes >= 24 * 1024 * 1024) continue
          const el = page
            .locator('[data-testid=message_content][data-message-id="' + row.id + '"] img')
            .nth(img.index)
          if (img.missing) {
            await el
              .evaluate((e) => {
                e.loading = 'eager'
              })
              .catch(() => {})
            await page.waitForTimeout(350)
            if (!(await el.evaluate((e) => e.complete && e.naturalWidth > 0).catch(() => false)))
              continue
          }
          // Rendered preview only. No external URL fetching and no copying signed links.
          const data = await el
            .evaluate((e) => {
              if (e.naturalWidth * e.naturalHeight > 16000000) return null
              const c = document.createElement('canvas')
              c.width = e.naturalWidth
              c.height = e.naturalHeight
              c.getContext('2d').drawImage(e, 0, 0)
              try {
                return c.toDataURL('image/png').split(',')[1]
              } catch {
                return null
              }
            })
            .catch(() => null)
          let buf = data ? Buffer.from(data, 'base64') : null
          if (!buf) {
            const box = await el.boundingBox()
            const vp = page.viewportSize()
            if (
              box &&
              box.x >= 0 &&
              box.y >= 0 &&
              box.y + box.height < vp.height &&
              box.x + box.width < vp.width &&
              (await el.evaluate((e) => {
                const r = e.getBoundingClientRect()
                return [
                  [0.1, 0.1],
                  [0.9, 0.9],
                  [0.5, 0.5],
                ].every(
                  ([x, y]) => document.elementFromPoint(r.x + r.width * x, r.y + r.height * y) === e,
                )
              }))
            )
              buf = await page.screenshot({ clip: box, type: 'png' })
          }
          if (!buf) buf = await imagePreview(el).catch(() => null)
          if (buf && buf.length < 8 * 1024 * 1024) {
            bytes += buf.length
            pictures.set(key, buf)
          }
        }
    stable = a.bottom && prev === rows.length && rows.at(-1).id === last ? stable + 1 : 0
    if (stable >= 4) break
    await page.evaluate(frame, { sid, move: 'down' })
    await page.waitForTimeout(a.bottom ? 560 : 200)
  }
  if (stable < 4 || rows.at(-1)?.role !== 'assistant') throw Error('history-incomplete')
  if (!rows.some((r) => r.role === 'user')) throw Error('no-question')
  if (new Set(rows.map((x) => x.id)).size !== rows.length) throw Error('scroll-gap')
  for (const r of rows) {
    if (!r.images.length && pictures.has(r.id + '--1')) r.images.push({ index: -1 })
    r.images = r.images.map(({ index }) => {
      const key = r.id + '-' + index,
        buf = pictures.get(key)
      return { index, sha: buf ? digest(buf) : null }
    })
    if (!r.text && !r.images.length && !r.files.length) r.unsupported = true
  }
  return { fingerprint, snapshot: { site: 'doubao', sid, title: title.slice(0, 150), rows }, pictures }
}
