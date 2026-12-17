import test from 'node:test'
import assert from 'node:assert/strict'
import { Fake } from './fake.ts'
import { Bridge, type Config } from '../receiver/bridge.ts'
import { legacyScope, identityKey } from '../receiver/accounts.ts'
import { Queue } from '../receiver/storage.ts'
import { Cloud } from '../receiver/yinxiang/cloud.ts'
import { target, googleTarget } from '../receiver/yinxiang/notebook.ts'
import { hash, keyFor } from '../receiver/merge.ts'
import type { Snapshot } from '../contracts/model.ts'

const config = { account: 'owner-a', profile: 'alias' }
const alice = hash('alice'),
  bob = hash('bob')
function machine(api: Fake, cfg: Config = config, site: Snapshot['site'] = 'deepseek') {
  const queues = new Map<string, Queue>()
  const open = (site: Snapshot['site'], scope: string) => {
    if (!queues.has(scope)) queues.set(scope, new Queue(':memory:', scope, site))
    return queues.get(scope)!
  }
  const bridge = new Bridge(open, () => api)
  const owner = hash('owner:' + cfg.account)
  const msg = (arg: any) => bridge.route(cfg, { site, account: alice, owner, ...arg })
  const call = async (arg: any) => (await msg(arg)).response as any
  return { open, msg, call, close: () => queues.forEach((q) => q.db.close()) }
}
const conversation = (n: number, site: Snapshot['site'] = 'deepseek'): Snapshot => ({
  site,
  source: 'web',
  sid: 'g-first-case',
  title: 'Test',
  messages: Array.from({ length: n }, (_, i) => [
    { role: 'user' as const, text: 'Question ' + i, files: [] },
    { role: 'assistant' as const, text: 'Answer ' + i, files: [] },
  ]).flat(),
})
const bind = { op: 'bind', on: true, revision: 0, choice: 'new' }
for (const site of ['deepseek', 'google-ai-mode'] as const) {
  test(
    site + ': two machines, one approval, old scope, 8→10, off, stale, read-only, wrong identity',
    async () => {
      const api = new Fake()
      const name = site === 'deepseek' ? target : googleTarget
      api.books = [{ guid: '1', name }]
      const a = machine(api, config, site)
      const b = machine(api, { ...config, profile: 'personal', automatic: true }, site)
      const scope = legacyScope(config.account, site, config.profile)
      const q = a.open(site, scope)
      if (site !== 'deepseek') q.verifyGoogleAccount(alice)
      const old = new Cloud(api, name, undefined, q)
      const s = conversation(8, site),
        key = keyFor(scope, s)
      const note = await old.sync(key, s, () => undefined)
      const before = structuredClone(api.notes)
      const initial = await a.call({ op: 'lookup', legacyProfile: 'alias' })
      assert.ok(initial.legacy && !initial.binding)
      assert.deepEqual(structuredClone(api.notes), before)
      await assert.rejects(a.msg({ op: 'status', scope, account: bob }), /账号与本机绑定不符/)
      const first = await a.call({ ...bind, choice: 'legacy', legacyProfile: 'alias' })
      assert.equal(first.binding.scope, scope)
      const fromB = await b.call({ op: 'lookup' })
      assert.deepEqual(fromB.binding, first.binding)
      const qb = (await b.msg({ op: 'status', scope })).q!
      assert.equal(qb.status(s.sid).last, undefined)
      const remote = new Cloud(api, name, undefined, qb)
      const added = conversation(10, site)
      assert.equal((await remote.inspect(key, s)).n, 8)
      assert.equal((await remote.inspect(key, added)).status, '有新增内容')
      assert.equal((await remote.sync(key, added, () => undefined)).guid, note.guid)
      assert.equal(api.notes.size, 2)
      const disabled = await a.call({ ...bind, on: false, revision: 1, scope })
      assert.equal(disabled.binding.on, false)
      await assert.rejects(b.call({ ...bind, on: true, revision: 1, scope }), /其他设备/)
      assert.equal((await b.call({ op: 'lookup' })).binding.on, false)
      const data = Buffer.from(JSON.stringify({ snapshot: added }))
      const t = 'inspect-ticket'
      await b.call({ op: 'inspectPart', scope, t, i: 0, data: data.toString('base64') })
      const check = await b.call({ op: 'inspect', scope, t, sha: hash(data), total: 1 })
      assert.equal(check.inspection.status, '已同步')
      assert.equal(check.inspection.n, 10)
      assert.equal(qb.status().pending, 0)
      assert.equal(qb.db.prepare('select count(*) n from parts').get()!.n, 0)
      assert.equal((await b.call({ op: 'lookup', account: bob })).binding, undefined)
      await assert.rejects(b.msg({ op: 'status', account: bob, scope }), /不符/)
      await assert.rejects(b.msg({ op: 'status', owner: hash('other'), scope }), /变更/)
      await assert.rejects(b.msg({ op: 'status', account: '', scope }), /未确认/)
      const second = await b.call({ ...bind, account: bob })
      assert.notEqual(second.binding.scope, scope)
      assert.equal((await b.call({ op: 'lookup' })).binding.on, false)
      a.close()
      b.close()
    },
  )
}
test('renamed local destination is followed when binding a legacy account', async () => {
  const api = new Fake(),
    a = machine(api)
  const q = a.open('deepseek', legacyScope(config.account, 'deepseek', config.profile))
  const s = conversation(1)
  await new Cloud(api, target, undefined, q).sync(keyFor(q.scope, s), s, () => undefined)
  api.books[0].name = 'renamed'
  assert.equal((await a.call({ op: 'lookup' })).legacy, true)
  assert.equal((await a.call({ ...bind, choice: 'legacy' })).binding.scope, q.scope)
  assert.equal(api.books.length, 1)
  assert.equal(api.notes.size, 2)
  a.close()
})
test('fresh lookup and invalid consent are read only, scoped fingerprints differ', async () => {
  const api = new Fake()
  api.books = []
  const a = machine(api)
  assert.equal((await a.call({ op: 'lookup' })).binding, undefined)
  await assert.rejects(a.msg({ ...bind, choice: 'invalid' }))
  await assert.rejects(a.msg({ ...bind, on: false }))
  assert.equal(api.books.length, 0)
  assert.notEqual(identityKey('a', 'deepseek', alice), identityKey('a', 'google-ai-mode', alice))
  assert.notEqual(identityKey('a', 'deepseek', alice), identityKey('b', 'deepseek', alice))
  a.close()
})
test('offline lookup never creates a replacement and reconnect restores the original binding', async () => {
  const api = new Fake()
  const first = machine(api),
    second = machine(api)
  const { binding } = await first.call(bind)
  const before = structuredClone(api.notes)
  const read = api.getNote.bind(api)
  api.getNote = async () => {
    throw Error('offline')
  }
  await assert.rejects(second.call({ op: 'lookup' }))
  await assert.rejects(second.call(bind))
  assert.deepEqual(structuredClone(api.notes), before)
  api.getNote = read
  assert.deepEqual((await second.call({ op: 'lookup' })).binding, binding)
  assert.deepEqual(structuredClone(api.notes), before)
  first.close()
  second.close()
})
