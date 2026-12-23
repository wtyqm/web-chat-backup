import { googleImageLimit, thumbnail } from '../../../contracts/google.ts'
import type { Message } from '../../../contracts/model.ts'

type Photo = { img: HTMLImageElement; src: string; ready: boolean }
export type Gallery = Map<Message, Photo[]>
type Route = { account?: string; scope: string; sid: string }

// Scan the live nodes, before text cleanup strips image buttons and gallery controls.
export function photos(nodes: HTMLElement[], visible: (el: Element) => boolean) {
  const found = new Map<string, Photo>()
  for (const node of nodes) {
    for (const img of node.querySelectorAll('img')) {
      if (!visible(img) || img.closest('nav,form,[role=navigation]')) continue
      const rect = img.getBoundingClientRect()
      const ready = img.complete && img.naturalWidth > 1 && img.naturalHeight > 1
      const width = ready ? rect.width : Number(img.getAttribute('width')) || rect.width
      const height = ready ? rect.height : Number(img.getAttribute('height')) || rect.height
      if (width < 48 || height < 36) continue
      const src = (!ready && (img.dataset.src || img.dataset.iurl)) || img.currentSrc || img.src
      if (!src || (ready && (img.naturalWidth < 16 || img.naturalHeight < 16))) continue
      if (!found.get(src)?.ready) found.set(src, { img, src, ready })
      if (found.size > 12) return [...found.values()]
    }
  }
  return [...found.values()]
}

function raster(img: HTMLImageElement) {
  const { naturalWidth: w, naturalHeight: h } = img
  if (w < 16 || h < 16) return
  const scale = Math.min(1, 1600 / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  // PNG preserves alpha and text. Bound large photographic previews.
  const png = canvas.toDataURL('image/png')
  if (png.length < 1024 * 1024) return png
  ctx.globalCompositeOperation = 'destination-over'
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.9)
}

async function picture(p: Photo, route: Route, deadline: number) {
  if (p.ready && (p.img.currentSrc || p.img.src) === p.src) {
    try {
      return raster(p.img)
    } catch {
      // A cross-origin canvas can be drawn but won't expose its pixels.
    }
  }
  if (!thumbnail(p.src) || Date.now() >= deadline) return
  const result = await chrome.runtime.sendMessage({ ...route, op: 'thumbnail', url: p.src })
  if (!result?.image) return
  const image = new Image()
  image.src = result.image
  await image.decode()
  return raster(image)
}

export async function attach(gallery: Gallery, route: Route, inspect: boolean) {
  const blobs: Record<string, string> = {}
  const cache = new Map<string, string | undefined>()
  let remaining = 16 * 1024 * 1024
  const deadline = Date.now() + 15000
  for (const [message, list] of gallery) {
    for (const [i, p] of list.entries()) {
      const name = '配图-' + (i + 1)
      if (i >= 12 || (!cache.has(p.src) && cache.size >= 48) || remaining <= 0) {
        message.files.push({ name, reason: '配图数量或大小超限' })
        break
      }
      if (!cache.has(p.src)) {
        const data = inspect ? undefined : await picture(p, route, deadline).catch(() => undefined)
        cache.set(p.src, data)
      }
      const data = cache.get(p.src)
      if (!data) {
        message.files.push({ name, id: name, reason: inspect ? '未读取图片' : '网页图片暂不可读' })
        continue
      }
      const encoded = data.slice(data.indexOf(',') + 1)
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
      const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (x) =>
        x.toString(16).padStart(2, '0'),
      ).join('')
      if (message.files.some((f) => f.sha === sha)) continue
      if (!blobs[sha]) {
        if (bytes.length > Math.min(remaining, googleImageLimit)) {
          message.files.push({ name, reason: '配图大小超限' })
          continue
        }
        remaining -= bytes.length
        blobs[sha] = encoded
      }
      const png = data.startsWith('data:image/png;')
      message.files.push({
        id: name,
        name: name + (png ? '.png' : '.jpg'),
        mime: png ? 'image/png' : 'image/jpeg',
        size: bytes.length,
        sha,
      })
    }
  }
  return blobs
}
