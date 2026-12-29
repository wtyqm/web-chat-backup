import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { marked } from 'marked'
import sanitize from 'sanitize-html'
import type { Snapshot, FileRef } from '../../contracts/model.ts'
import { hash } from '../merge.ts'
import { googleAnswer } from '../../contracts/google.ts'
export const xml = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
export function wrap(body: string, state: unknown) {
  const data = deflateRawSync(Buffer.from(JSON.stringify(state))).toString('base64')
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd">\n<en-note>' +
    body +
    '<!--WCB1:' +
    hash(body + data) +
    ':' +
    data +
    '--></en-note>'
  )
}
export function unpack(content: string) {
  const match = content.match(
    /<en-note>([\s\S]*)<!--WCB1:([a-f0-9]{64}):([A-Za-z0-9+/=]+)--><\/en-note>\s*$/,
  )
  if (!match || hash(match[1] + match[3]) !== match[2]) throw Error('笔记已被外部修改，待核对')
  return JSON.parse(
    inflateRawSync(Buffer.from(match[3], 'base64'), { maxOutputLength: 64 * 1024 * 1024 }).toString(),
  )
}
export function markdown(src: string) {
  const renderer = new marked.Renderer()
  renderer.html = (token) => xml(token.text)
  renderer.image = (token) => xml(token.text || '图片')
  const html = marked.parse(src, { async: false, breaks: true, gfm: true, renderer })
  return sanitize(html, {
    allowedTags: [
      'p',
      'pre',
      'code',
      'b',
      'strong',
      'em',
      'i',
      'u',
      's',
      'div',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'ul',
      'ol',
      'li',
      'blockquote',
      'a',
      'br',
      'hr',
      'table',
      'thead',
      'tbody',
      'tr',
      'td',
      'th',
      'del',
      'span',
    ],
    allowedAttributes: { a: ['href'] },
    allowedSchemes: ['http', 'https'],
    allowProtocolRelative: false,
    transformTags: { del: 's' },
    parser: { lowerCaseTags: true },
  })
    .replace(/<(hr|br)\s*\/?>/g, '<$1/>')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, '')
    .replace(/<table>/g, '<table border="1" cellpadding="5">')
}
function renderFile(f: FileRef) {
  const label = xml(f.name) + (f.size ? ' · ' + f.size + ' B' : '')
  if (!f.md5) return '<div>📎 ' + label + ' · ' + xml(f.reason || '未获取原件') + '</div>'
  return (
    '<div>📎 ' + label + '</div><div><en-media type="' + xml(f.mime!) + '" hash="' + f.md5 + '"/></div>'
  )
}
export function render(s: Snapshot, k: string) {
  const google = s.site === 'google-ai-mode'
  const h =
    (google
      ? '<div style="color:#42726a;">Google AI Mode'
      : '<div style="color:#42726a;">DeepSeek · <a href="https://chat.deepseek.com/a/chat/s/' +
        s.sid +
        '">打开原会话</a>') +
    (s.partial ? ' · 已载入部分' : '') +
    '</div>'
  let n = 0
  return wrap(
    h +
      s.messages
        .map((m) => {
          const heading =
            m.role === 'user'
              ? '<hr/><h3>第 ' + ++n + ' 轮 · 提问</h3>'
              : google
                ? '<h3>Google AI Mode</h3>'
                : '<h3>DeepSeek</h3>'
          return (
            heading +
            (m.state ? '<div>状态 · ' + xml(m.state) + '</div>' : '') +
            markdown(google && m.role === 'assistant' && m.files.length ? googleAnswer(m.text) : m.text) +
            m.files.map(renderFile).join('')
          )
        })
        .join(''),
    { k, s },
  )
}
export function mime(name: string, provided?: string) {
  const ext = name.toLowerCase().split('.').pop()!
  return (
    (
      {
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        webp: 'image/webp',
        pdf: 'application/pdf',
        txt: 'text/plain',
        csv: 'text/csv',
        zip: 'application/zip',
        json: 'application/json',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      } as Record<string, string>
    )[ext] ||
    provided ||
    'application/octet-stream'
  )
}
