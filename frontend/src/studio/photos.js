const MAX_SIDE = 2048
const QUALITY = 0.9

// Redrawing proves it is a picture, and drops the location and other details saved inside it.
export async function preparePhoto(file) {
  if (!file.type.startsWith('image/') || file.type.startsWith('image/svg')) throw new Error('Not a photo')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY))
    if (!blob) throw new Error('The canvas could not be encoded')
    return blob
  } finally {
    URL.revokeObjectURL(url)
  }
}

export const heldPhotos = (generation) => (generation.sources ?? []).filter((ref) => ref.photo)

export const lostPhotos = (generation) => (generation.photo_count ?? 0) - heldPhotos(generation).length
