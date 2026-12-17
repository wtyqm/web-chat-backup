import Evernote from 'evernote'
import type { Queue } from '../storage.ts'

export const googleTarget = 'google-ai-mode-sessions'
export const googleIndex = 'WebChatBackup · Google AI Mode 同步索引（请勿编辑）'
export const target = 'deepseek-sessions'
export const stack = 'ai-sessions'
export const legacy = 'WebChatBackup'
export const qa = 'WebChatBackup-QA'
export const indexTitle = 'WebChatBackup · 同步索引（请勿编辑）'

export function assertPrivate(book: any) {
  if (
    !book?.guid ||
    book.published ||
    book.sharedNotebooks?.length ||
    book.sharedNotebookIds?.length ||
    book.businessNotebook
  )
    throw Error('仅支持私有笔记本')
}

// A binding belongs to one account/profile queue. Never fall back to a name when a bound GUID disappears.
export async function locate(api: any, name: string, queue?: Queue, create = true) {
  const prod = name === target || name === googleTarget
  const pin = queue?.binding()
  const previous = !pin && prod ? queue?.previousNote() : undefined
  let guid = pin?.book
  if (previous) {
    const note = await api.getNote(previous.guid, false, false, false, false)
    if (!note?.notebookGuid || note.active === false) throw Error('历史备份位置待核对')
    guid = note.notebookGuid
  }
  const books: any[] = await api.listNotebooks()
  const options = books.filter((b) => b.name === name || (name === target && b.name === legacy))
  if (options.length > 1 || (guid && options.some((b) => b.guid !== guid)))
    throw Error('发现多个备份笔记本，请核对，未新建或合并')
  let book = guid ? books.find((b) => b.guid === guid) : options[0]
  if (!book) {
    if (guid || !create) throw Error('未找到原备份笔记本，已停止新建')
    book = await api.createNotebook(new Evernote.Types.Notebook({ name, ...(prod ? { stack } : {}) }))
  }
  assertPrivate(book)
  if (
    prod
      ? book.name === qa ||
        (name === googleTarget ? [legacy, target].includes(book.name) : book.name === googleTarget)
      : book.name !== name
  )
    throw Error('笔记本用途不匹配')
  return { book, pin, previous }
}
