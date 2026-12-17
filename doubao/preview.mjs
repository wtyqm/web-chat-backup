export async function imagePreview(el) {
  const ok = await el.evaluate(
    (e) =>
      e.complete &&
      e.naturalWidth >= 42 &&
      e.naturalHeight >= 42 &&
      e.width >= 42 &&
      e.height >= 42 &&
      !e.closest('button,[role=button],[data-testid=carousel-item],[data-testid=mdbox_image]'),
  )
  if (!ok) return null
  // Render only the already decoded image inside the private, temporary tab.
  const handle = await el.evaluateHandle((e) => {
    const c = e.cloneNode(false)
    c.removeAttribute('class')
    c.style.cssText =
      'position:fixed!important;inset:0 auto auto 0!important;z-index:2147483647!important;background:white!important;width:' +
      Math.min(950, e.naturalWidth) +
      'px!important;max-height:1200px!important;height:auto!important;object-fit:contain!important;pointer-events:auto!important;opacity:1!important;'
    c.loading = 'eager'
    document.body.appendChild(c)
    return c
  })
  try {
    const decoded = await handle.evaluate(async (c) => {
      try {
        await Promise.race([c.decode(), new Promise((_, reject) => setTimeout(reject, 4000))])
      } catch {
        return false
      }
      const b = c.getBoundingClientRect()
      return b.width > 30 && b.height > 30 && document.elementFromPoint(b.width / 2, b.height / 2) === c
    })
    if (!decoded) return null
    const data = await handle.asElement().screenshot({ type: 'png', timeout: 5000 })
    if (data.length > 8 * 1024 * 1024) return null
    return data
  } finally {
    await handle.evaluate((x) => x.remove())
    await handle.dispose()
  }
}
export async function cardPreview(p, message) {
  const box = await message.boundingBox()
  const vp = p.viewportSize()
  const valid = await message.evaluate((e) => {
    const rect = e.getBoundingClientRect()
    const all = [...e.querySelectorAll('img')]
    return (
      !document.querySelector('[role=dialog]') &&
      all.some((i) => i.complete && i.naturalWidth >= 200) &&
      [0.2, 0.5, 0.8].every((offset) =>
        e.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height * offset)),
      )
    )
  })
  if (
    valid &&
    box &&
    box.y > 0 &&
    box.x >= 0 &&
    box.width > 140 &&
    box.height > 100 &&
    box.y + box.height < vp.height &&
    box.x + box.width <= vp.width
  ) {
    const data = await message.screenshot({ type: 'png', timeout: 6000 })
    if (data.length > 5000 && data.length < 8 * 1024 * 1024) {
      return data
    }
  }
  return null
}
