import { drawMarkup } from '../markup'
import { navigate } from '../router'
import { getState, subscribe } from '../store'
import { draftOf, setDraft } from './drafts'

const urls = new Set()
let timer

function releaseUnused() {
  const { drafts, generations } = getState()
  const used = new Set([...Object.values(drafts), ...Object.values(generations)].map(({ markup }) => markup?.url))
  for (const url of urls) {
    if (used.has(url)) continue
    URL.revokeObjectURL(url)
    urls.delete(url)
  }
}

// Delayed because sending takes the markup out of the draft just before the generation gets it.
subscribe(() => {
  clearTimeout(timer)
  if (urls.size > 0) timer = setTimeout(releaseUnused, 1000)
})

export const markupOf = ({ id, key }) => {
  const { markup } = draftOf(key)
  return markup?.image.id === id ? markup : null
}

export const removeMarkup = (key) => setDraft(key, { markup: null, notice: null })

export async function attachMarkup(generation, { strokes, comments }, picture) {
  const { id, key, preview_url, width, height } = generation
  if (strokes.length + comments.length === 0) {
    if (markupOf(generation)) removeMarkup(key)
    return
  }
  const photo = await drawMarkup(picture, { strokes, comments })
  if (!getState().generations[id]) return
  const url = URL.createObjectURL(photo)
  urls.add(url)
  setDraft(key, { markup: { image: { id, preview_url, width, height }, strokes, comments, photo, url }, notice: null })
  navigate(key)
}
