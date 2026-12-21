import * as api from '../api'
import { describeComments } from '../markup'
import { heldPhotos, lostPhotos } from '../photos'
import { getRouteKey, isConversationKey, isLocalKey, navigate, NEW } from '../router'
import { dispatch, getState } from '../store'
import { shorten } from '../text'
import { uuid } from '../uuid'
import { announce, showToast } from './feedback'
import { refreshUsage } from './session'

const POLL_MS = 3000
const FIRST_POLL_MS = 1500
// While a POST is open its own response is expected; polling only covers a connection that hangs.
const BACKUP_POLL_MS = 15000
const LOST_MESSAGE = 'This never reached City Friends Studio, so no image was made.'

const watched = new Map()

const isPending = (id) => getState().generations[id]?.status === 'pending'

export function watch(id, { posting = false, delay = POLL_MS } = {}) {
  if (watched.has(id)) return
  watched.set(id, { posting, misses: 0, timer: setTimeout(poll, delay, id) })
}

function unwatch(id) {
  clearTimeout(watched.get(id)?.timer)
  watched.delete(id)
}

function pollAgain(id, delay) {
  const entry = watched.get(id)
  if (!entry) return
  clearTimeout(entry.timer)
  entry.timer = setTimeout(poll, delay, id)
}

function keepPolling(id) {
  const entry = watched.get(id)
  if (entry) entry.posting = false
  pollAgain(id, FIRST_POLL_MS)
}

export function stopWatching() {
  for (const id of [...watched.keys()]) unwatch(id)
}

export function resumeWatching() {
  for (const { id, status } of Object.values(getState().generations)) {
    if (status === 'pending') watch(id, { delay: 0 })
  }
}

function pollNow() {
  if (document.visibilityState !== 'visible') return
  for (const id of watched.keys()) pollAgain(id, 0)
}

document.addEventListener('visibilitychange', pollNow)
window.addEventListener('online', pollNow)

async function poll(id) {
  const entry = watched.get(id)
  if (!entry) return
  try {
    receive(await api.getGeneration(id))
    entry.misses = 0
  } catch (error) {
    if (error.code === 'not_found' && !entry.posting) {
      entry.misses += 1
      if (entry.misses > 1) {
        unwatch(id)
        if (isPending(id)) dispatch({ type: 'generation/unsent', id, message: LOST_MESSAGE })
        return
      }
    }
  }
  const settling = entry.posting && isConversationKey(getState().generations[id]?.key ?? NEW)
  if (watched.get(id) === entry) pollAgain(id, settling ? BACKUP_POLL_MS : POLL_MS)
}

function receive(result) {
  const { conversation, generation } = result
  const known = getState().generations[generation.id]
  // Gone from the state means the chat was deleted or the person logged out meanwhile.
  if (!known) {
    unwatch(generation.id)
    return
  }
  const wasPending = known.status === 'pending'
  const viewing = getRouteKey() === known.key
  dispatch({ type: 'generation/received', ...result })
  if (viewing && isLocalKey(known.key)) navigate(conversation.id, { replace: true })
  if (generation.status === 'pending') return

  unwatch(generation.id)
  if (wasPending) report(generation, conversation, viewing)
}

function report(generation, conversation, viewing) {
  const done = generation.status === 'done'
  if (viewing) announce(done ? `Image ready: ${shorten(generation.prompt)}` : `No image: ${generation.error?.message}`)
  else {
    showToast(done ? `“${conversation.title}” is ready` : `“${conversation.title}” didn't work`, {
      label: 'Open',
      key: conversation.id,
    })
  }
}

async function post(id) {
  const generation = getState().generations[id]
  const { request, retryOf, markup } = generation
  const photos = heldPhotos(generation).map((ref) => ref.photo)
  watch(id, { posting: true, delay: FIRST_POLL_MS })
  try {
    receive(await (retryOf ? api.retryGeneration(retryOf, id, photos) : api.createGeneration(request, photos, markup?.photo)))
    // A browser may repeat a dropped POST by itself, and then the answer can still be "pending".
    keepPolling(id)
  } catch (error) {
    if (!isPending(id)) return
    if (error.code === 'network') {
      keepPolling(id)
      return
    }
    if (error.code === 'daily_limit') refreshUsage()
    unwatch(id)
    const message = error.code === 'unauthenticated' ? null : error.message
    dispatch({ type: 'generation/rejected', id, message })
    if (retryOf && message) showToast(message)
  }
}

export function sendPrompt(key, { prompt, typed, refs, markup, size, aspectRatio }) {
  const id = uuid()
  const now = new Date()
  const isNew = key === NEW
  const images = refs.filter((ref) => !ref.photo)
  const marked = markup ? [{ id: `markup-${id}`, url: markup.url, source_id: markup.image.id, is_markup: true }] : []
  const threadKey = isNew ? `local-${id}` : key

  dispatch({ type: 'draft/changed', key, patch: { text: '', refs: [], markup: null, notice: null } })
  dispatch({
    type: 'generation/sent',
    generation: {
      id,
      key: threadKey,
      prompt,
      size,
      aspect_ratio: aspectRatio,
      status: 'pending',
      error: null,
      references: [...marked, ...images],
      sources: refs,
      typed,
      markup,
      photo_count: refs.length - images.length,
      created_at: now.toISOString(),
      startedAt: now.getTime(),
      request: {
        id,
        prompt: typed,
        size,
        aspect_ratio: aspectRatio,
        references: images.map((ref) => ref.id),
        ...(!isNew && { conversation_id: key }),
        ...(markup && { marked_generation_id: markup.image.id, comments: describeComments(markup) }),
      },
    },
    conversation: isNew && { id: threadKey, title: shorten(prompt, 60), updated_at: now.toISOString(), thumbnail_url: null },
  })
  if (isNew) navigate(threadKey)
  post(id)
}

export function retry(source) {
  if (lostPhotos(source) > 0) {
    showToast('Photos aren’t kept, so this can’t be tried again. Add the photo to a new prompt.')
    return
  }
  const id = uuid()
  const now = new Date()
  dispatch({
    type: 'generation/sent',
    generation: {
      id,
      key: source.key,
      prompt: source.prompt,
      size: source.size,
      aspect_ratio: source.aspect_ratio,
      width: source.width,
      height: source.height,
      references: source.references,
      sources: source.sources,
      typed: source.typed,
      markup: source.markup,
      photo_count: source.photo_count,
      status: 'pending',
      error: null,
      created_at: now.toISOString(),
      startedAt: now.getTime(),
      retryOf: source.id,
    },
  })
  post(id)
}

// Posting the same id again is safe: the server returns the first one if it did arrive.
export function resend(id) {
  dispatch({ type: 'generation/resent', id, startedAt: Date.now() })
  post(id)
}
