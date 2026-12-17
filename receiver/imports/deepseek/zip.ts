import yauzl from 'yauzl'
import { MAX_FILE, check, type Snapshot, type Message, type FileRef } from '../../../contracts/model.ts'
import { hash } from '../../merge.ts'
export function parseSession(s: any): Snapshot {
  const nodes = new Map<string, any>()
  for (const m of s.messages) {
    if (m.id == null || nodes.has(String(m.id))) throw Error('消息编号异常')
    nodes.set(String(m.id), m)
  }
  let id = s.current_message_id
  const items: Message[] = []
  while (id != null) {
    const m = nodes.get(String(id))
    if (!m) throw Error('消息链无效')
    nodes.delete(String(id))
    const files: FileRef[] = [],
      links = new Set<string>(),
      texts: string[] = []
    if (!['USER', 'ASSISTANT'].includes(m.role)) throw Error('未知角色')
    for (const f of m.fragments) {
      if (
        ['REQUEST', 'RESPONSE', 'TEMPLATE_RESPONSE', 'TIP'].includes(f.type) &&
        typeof f.content === 'string'
      )
        texts.push(f.content)
      if (f.type === 'FILE')
        for (const file of f.files)
          files.push({
            name: file.file_name,
            id: file.id,
            size: file.file_size,
            reason: '导出包未提供原件',
          })
      if (['TOOL_SEARCH', 'TOOL_OPEN', 'READ_LINK'].includes(f.type))
        for (const link of f.results || [f]) {
          if (/^https?:\/\//.test(link.url))
            links.add('[' + (link.title || link.url) + '](' + link.url + ')')
        }
    }
    const text = texts.join('\n') + (links.size ? '\n\n参考链接\n' + [...links].join('\n\n') : '')
    items.push({
      role: m.role === 'USER' ? 'user' : 'assistant',
      text,
      id: String(id),
      files,
      ...(m.status && m.status !== 'FINISHED' ? { state: m.status } : {}),
    })
    id = m.parent_id
  }
  return check({
    site: 'deepseek',
    sid: s.id,
    title: String(s.title || 'DeepSeek').slice(0, 180),
    messages: items.reverse(),
    source: 'zip',
  })
}
export async function importZip(
  path: string,
  save: (s: Snapshot, blobs: Map<string, Buffer>) => void,
  progress?: (n: number) => void,
) {
  const zip = await new Promise<yauzl.ZipFile>((ok, no) =>
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (e, z) => (e ? no(e) : ok(z!))),
  )
  try {
    const entries = new Map<string, yauzl.Entry>()
    await new Promise<void>((ok, no) => {
      zip
        .on('error', no)
        .once('end', ok)
        .on('entry', (e: yauzl.Entry) => {
          if (entries.size >= 200000 || entries.has(e.fileName)) return no(Error('异常 ZIP 目录'))
          entries.set(e.fileName, e)
          zip.readEntry()
        })
      zip.readEntry()
    })
    async function read(name: string, max = 32 * 1024 * 1024) {
      const e = entries.get(name)
      if (!e || e.uncompressedSize > max || e.isEncrypted()) throw Error('缺少或超出大小限制的条目')
      const stream = await new Promise<NodeJS.ReadableStream>((ok, no) =>
        zip.openReadStream(e, (err, r) => (err ? no(err) : ok(r!))),
      )
      const parts: Buffer[] = []
      let bytes = 0
      for await (const part of stream) {
        bytes += part.length
        if (bytes > max) throw Error('条目过大')
        parts.push(Buffer.from(part))
      }
      return Buffer.concat(parts)
    }
    const json = async (name: string) =>
      JSON.parse((await read(name)).toString('utf8').replace(/^\uFEFF/, ''))
    if ((await json('manifest.json')).export_format_version !== 3)
      throw Error('请使用 DeepSeek 官方 v3 ZIP')
    const names = [...entries.keys()].filter((n) => /^chat_sessions\/[\w-]+\.json$/.test(n))
    if (!names.length) throw Error('没有可导入的会话')
    const stats = { total: names.length, queued: 0, failed: 0, missing: 0, branches: 0 }
    for (const name of names) {
      try {
        const raw = await json(name),
          s = parseSession(raw)
        if (name !== 'chat_sessions/' + s.sid + '.json') throw Error('编号不匹配')
        stats.branches += raw.messages.length - s.messages.length
        const paths = new Map<string, string>()
        for (const m of raw.messages)
          for (const f of m.fragments)
            if (f.type === 'FILE')
              for (const a of f.files) if (a.is_image && a.export_path) paths.set(a.id, a.export_path)
        const blobs = new Map<string, Buffer>()
        let used = 0
        for (const m of s.messages)
          for (const file of m.files) {
            const p = paths.get(file.id!)
            if (p && entries.has(p)) {
              try {
                const buf = await read(p, MAX_FILE - used)
                if (file.size && file.size !== buf.length) throw Error('长度不一致')
                used += buf.length
                file.sha = hash(buf)
                file.size = buf.length
                delete file.reason
                blobs.set(file.sha, buf)
              } catch {
                file.reason = '附件缺失、损坏或超出本机处理限制'
              }
            }
            if (!file.sha) stats.missing++
          }
        save(s, blobs)
        stats.queued++
      } catch {
        stats.failed++
      }
      progress?.(stats.failed + stats.queued)
    }
    return stats
  } finally {
    zip.close()
  }
}
