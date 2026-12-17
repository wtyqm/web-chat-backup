import { inspectTakeout } from '../receiver/imports/google-ai-mode/zip.ts'
import assert from 'node:assert/strict'
try {
  const first = await inspectTakeout(process.argv[2])
  const again = await inspectTakeout(process.argv[2])
  assert.deepEqual(first, again)
  console.log({ ...first, repeatScanMatches: true, queued: 0 })
} catch {
  console.error('无法核验 AI Mode 活动文件，请检查 ZIP 内容和格式')
  process.exitCode = 1
}
