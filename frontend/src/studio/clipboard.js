const MAX_PIXELS = 16_000_000

export const canCopyImages = () => Boolean(navigator.clipboard?.write && window.ClipboardItem)

async function loadBitmap(url) {
  const response = await fetch(url, { credentials: 'same-origin' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return createImageBitmap(await response.blob())
}

async function toPng(generation) {
  let bitmap
  try {
    bitmap = await loadBitmap(generation.image_url)
  } catch {
    // Phones can run out of memory decoding the largest originals.
    bitmap = await loadBitmap(generation.preview_url)
  }
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (bitmap.width * bitmap.height)))
  const canvas = document.createElement('canvas')
  canvas.width = Math.floor(bitmap.width * scale)
  canvas.height = Math.floor(bitmap.height * scale)
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('The canvas could not be encoded')
  return { blob, width: canvas.width, height: canvas.height }
}

// write() has to run inside the click, so the image goes in as a promise.
export async function copyImage(generation) {
  const image = toPng(generation)
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': image.then(({ blob }) => blob) })])
  const { width, height } = await image
  return { width, height, reduced: width < generation.width }
}
