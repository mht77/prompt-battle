import { canCopyImages, copyImage } from '../clipboard'
import { showToast } from './feedback'

export async function copyPicture(generation) {
  if (!canCopyImages()) {
    showToast('This browser can’t copy images. Use Save instead.')
    return
  }
  const slow = setTimeout(showToast, 400, 'Copying the image…')
  try {
    const { width, height, reduced } = await copyImage(generation)
    clearTimeout(slow)
    showToast(reduced ? `Image copied at ${width} × ${height}. Save it to get the full size.` : 'Image copied')
  } catch {
    clearTimeout(slow)
    showToast('The image couldn’t be copied. Use Save instead.')
  }
}

export async function copyPrompt(generation) {
  try {
    await navigator.clipboard.writeText(generation.prompt)
    showToast('Prompt copied')
  } catch {
    showToast('The prompt couldn’t be copied. Select the text and copy it instead.')
  }
}
