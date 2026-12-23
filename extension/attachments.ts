export async function stageBlobs(
  blobs: Record<string, string>,
  route: { account?: string; scope: string; sid: string; single?: boolean },
) {
  const encoded = JSON.stringify(blobs)
  if (encoded.length <= 2000000) return { blobs, chunks: [] }
  const chunks: string[] = []
  const ticket = crypto.randomUUID()
  for (let i = 0; i < encoded.length; i += 2000000) {
    const key = 'piece:' + ticket + ':' + chunks.length
    const ok = await chrome.runtime.sendMessage({
      ...route,
      op: 'blob',
      key,
      data: encoded.slice(i, i + 2000000),
    })
    if (!ok?.enabled) throw Error('附件传输中断')
    chunks.push(key)
  }
  return { blobs: {}, chunks }
}
