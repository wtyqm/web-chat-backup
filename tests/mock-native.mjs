// Only injected into a test copy after nativeMessaging is removed.
export function mockNative() {
  const receipts = new Map(),
    packets = new Map(),
    captures = [],
    events = [],
    calls = [],
    importReplies = [],
    bindings = new Map(),
    queues = new Map()
  const owner = '1'.repeat(64)
  function testConnect() {
    const handlers = new Set()
    return {
      onMessage: {
        addListener(f) {
          handlers.add(f)
        },
        removeListener(f) {
          handlers.delete(f)
        },
      },
      onDisconnect: { addListener() {}, removeListener() {} },
      disconnect() {},
      postMessage(m) {
        const key = m.site + ':' + m.account
        calls.push([m.op, m.site, m.account, m.scope])
        const reply = { ok: true, owner, protocol: 2, pending: queues.get(m.scope) || 0 }
        if (m.op === 'bind') {
          if (m.revision !== (bindings.get(key)?.revision || 0)) throw Error('revision')
          bindings.set(key, { scope: m.account, on: m.on, revision: m.revision + 1 })
        }
        if (m.op === 'bind' || m.op === 'lookup') reply.binding = bindings.get(key)
        if (m.op === 'part') packets.set(m.t, (packets.get(m.t) || '') + atob(m.data))
        if (m.op === 'commit') {
          const { snapshot: s, blobs } = JSON.parse(
            new TextDecoder().decode(Uint8Array.from(packets.get(m.t), (s) => s.charCodeAt(0))),
          )
          globalThis.lastBlobs = blobs
          captures.push(s)
          receipts.set(m.scope + ':' + s.sid, { status: '已同步', n: s.messages.length / 2 })
        }
        if (m.op === 'status') reply.last = receipts.get(m.scope + ':' + m.sid)
        if (m.op === 'inspect') reply.inspection = { status: '已同步', n: 1 }
        if (m.op === 'tick' && reply.pending > 0) {
          reply.processed = true
          queues.set(m.scope, --reply.pending)
        }
        const deliver = () =>
          queueMicrotask(() => {
            for (const f of handlers) f(reply)
          })
        if (m.op === 'import' || m.op === 'takeout') {
          const result = importReplies.shift() || { stats: { cancelled: true } }
          if (result.error) Object.assign(reply, { ok: false, error: result.error })
          else reply.stats = result.stats
          if (result.hold) {
            globalThis.finishImport = deliver
            result.hold()
            return
          }
        }
        deliver()
      },
    }
  }
  chrome.runtime.onMessage.addListener((m, s) => {
    if (s.url?.startsWith('https:'))
      events.push([m.op, s.url.split('/').pop(), s.tab?.url?.split('/').pop()])
  })
  Object.assign(globalThis, { captures, events, calls, queues, bindings, importReplies, testConnect })
}
export function wire(source) {
  if (!source.includes('chrome.runtime.connectNative(')) throw Error('No transport hook')
  return (
    '(' +
    mockNative.toString() +
    ')();\n' +
    source.replaceAll('chrome.runtime.connectNative(', 'testConnect(')
  )
}
export async function bind(panel, site, identity) {
  const account = await panel.evaluate(
    async (v) =>
      Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v))),
        (b) => b.toString(16).padStart(2, '0'),
      ).join(''),
    identity,
  )
  const route = { site, account, current: true, label: 't•••@example.com' }
  const response = await panel.evaluate(async (m) => {
    await chrome.runtime.sendMessage({ op: 'register', site: m.site })
    const status = await chrome.runtime.sendMessage({ ...m, op: 'status' })
    return chrome.runtime.sendMessage({
      ...m,
      op: 'enable',
      on: true,
      revision: 0,
      owner: status.owner,
      choice: 'new',
    })
  }, route)
  if (!response.enabled) throw Error(JSON.stringify(response))
  return { ...route, scope: response.scope, owner: response.owner, revision: response.revision }
}
