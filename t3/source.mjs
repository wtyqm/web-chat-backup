import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import fs from 'node:fs'
import { hash } from '../receiver/merge.ts'

export function source(file) {
  const db = new DatabaseSync(file, { readOnly: true, timeout: 2000 })
  db.exec('pragma query_only=on;pragma trusted_schema=off;begin')
  const version = db
    .prepare(
      "select schema_version from orchestration_v2_projection_metadata where projection_name='thread-projections'",
    )
    .get()
  if (version?.schema_version !== 2) {
    db.close()
    throw Error('schema-changed')
  }
  return db
}
export function candidates(db, since) {
  return db
    .prepare(
      `select r.thread_id tid,r.run_id rid,r.ordinal,r.provider_instance_id provider,p.driver,
 json_extract(r.payload_json,'$.modelSelection.model') model,r.completed_at at,
 json_extract(r.payload_json,'$.rootNodeId') root, u.message_id prompt
 from orchestration_v2_projection_runs r
 join orchestration_v2_projection_threads h on h.thread_id=r.thread_id
 join orchestration_v2_projection_provider_threads p on p.provider_thread_id=r.provider_thread_id and p.thread_id=r.thread_id
 join orchestration_v2_projection_messages u on u.message_id=json_extract(r.payload_json,'$.userMessageId') and u.thread_id=r.thread_id and u.role='user'
 where r.status='completed' and h.deleted_at is null and r.completed_at>=?
 and lower(p.driver) not in ('codex','') and lower(r.provider_instance_id)!='codex'
 and p.provider_instance_id=r.provider_instance_id
 and json_extract(u.payload_json,'$.scheduledTaskId') is null
 and json_extract(u.payload_json,'$.senderThreadId') is null
 and json_extract(u.payload_json,'$.creationSource') in ('web','mobile')
 order by r.completed_at,r.ordinal`,
    )
    .all(since)
}
export function extract(db, r) {
  const rows = db
    .prepare(
      `select t.type,t.payload_json item,m.payload_json msg from orchestration_v2_projection_turn_items t
 join orchestration_v2_projection_nodes n on n.node_id=t.node_id and n.root_node_id=?
 join orchestration_v2_projection_messages m on m.message_id=json_extract(t.payload_json,'$.messageId') and m.thread_id=t.thread_id
 where t.run_id=? and t.thread_id=? and t.type in ('user_message','assistant_message') and t.status='completed' and m.streaming=0
 order by t.ordinal`,
    )
    .all(r.root, r.rid, r.tid)
  const messages = []
  for (const row of rows) {
    const t = JSON.parse(row.item),
      m = JSON.parse(row.msg)
    if (m.role === 'user') {
      if (
        !['web', 'mobile'].includes(m.creationSource) ||
        m.scheduledTaskId ||
        m.senderThreadId ||
        m.notification
      )
        continue
    } else if (m.role !== 'assistant' || t.streaming || (t.phase != null && t.phase !== 'final_answer'))
      continue
    messages.push({ id: m.id, role: m.role, text: m.text || '', attachments: m.attachments || [] })
  }
  if (
    !messages.some((m) => m.id === r.prompt) ||
    !messages.some((m) => m.role === 'assistant' && m.text.trim())
  )
    throw Error('incomplete-turn')
  return { rid: r.rid, ordinal: r.ordinal, at: r.at, provider: r.provider, model: r.model, messages }
}

// Only accept direct children of T3's attachment directory and known image caches.
// Never dereference arbitrary Markdown paths, links or symlinks.
export function collect(home, tid, turn) {
  const bodies = new Map()
  for (const m of turn.messages) {
    m.files = []
    function add(dir, name, label, expected) {
      const f = { label }
      m.files.push(f)
      if (!/^[a-z0-9_-]+\.[a-z0-9]{1,10}$/i.test(name)) return
      try {
        const file = path.join(dir, name),
          stat = fs.lstatSync(file)
        if (
          !stat.isFile() ||
          stat.size > 8 * 1024 * 1024 ||
          path.dirname(fs.realpathSync(file)) !== fs.realpathSync(dir)
        )
          return
        const body = fs.readFileSync(file),
          sha = hash(body)
        if (expected && sha !== expected.toLowerCase()) return
        f.sha = sha
        f.ext = path.extname(name).toLowerCase()
        bodies.set(sha, body)
      } catch {}
    }
    for (const a of m.attachments) {
      const ext = path.extname(a.name || '').toLowerCase()
      add(
        path.join(home, 'userdata', 'attachments'),
        a.id?.startsWith(tid + '-') ? a.id + ext : '',
        a.name || '附件',
      )
    }
    delete m.attachments
    for (const hit of m.text.matchAll(/!\[[^\]]*\]\(<?([^)>\n]+)>?\)/g)) {
      const file = path.normalize(hit[1].replace(/^file:\/\/\//i, '')),
        name = path.basename(file)
      const match = /^([a-f0-9]{64})\.(png|jpe?g|gif|webp)$/i.exec(name)
      for (const cache of ['doubao-chat', 'google-ai-mode']) {
        const dir = path.join(home, 'caches', cache)
        if (match && path.relative(dir, file) === name) add(dir, name, name, match[1])
      }
    }
  }
  return bodies
}
