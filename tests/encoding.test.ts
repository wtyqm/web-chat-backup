import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture, verifyCloud } from './fixture.mjs'
import { render, unpack } from '../receiver/yinxiang/format.ts'
import type { Snapshot } from '../contracts/model.ts'

test('browser fixture declares UTF-8 and cloud verification rejects a misdecoded first message', () => {
  const sample = fixture('edge')
  assert.match(sample.contentType, /charset=utf-8/i)
  assert.match(sample.body, /<meta charset="utf-8">/)
  const s: Snapshot = {
    site: 'deepseek',
    source: 'web',
    sid: 'qa-browser-v2-20261216-edge',
    title: '浏览器链路复测 edge',
    messages: [
      { role: 'user', text: '合成问题', files: [] },
      { role: 'assistant', text: '合成回答\n\n```\nx = 42\n```', files: [] },
    ],
  }
  const check = () => {
    const content = render(s, 'test')
    verifyCloud({ title: 'DS-' + s.title, content }, unpack(content), 'edge', 1)
  }
  check()
  s.messages[0].text = new TextDecoder('gbk').decode(Buffer.from('合成问题'))
  assert.throws(check, assert.AssertionError)
})
