import { NEW, isLocalKey, navigate } from '../router'
import { dispatch, getState } from '../store'
import { heldPhotos, lostPhotos, preparePhoto } from '../photos'
import { EMPTY_DRAFT, isDraftEmpty } from '../reducer'
import { uuid } from '../uuid'

export const draftOf = (key) => getState().drafts[key] ?? EMPTY_DRAFT

const setDraft = (key, patch) => dispatch({ type: 'draft/changed', key, patch })

const addMissing = (refs, added) => [...refs, ...added.filter(({ id }) => !refs.some((ref) => ref.id === id))]

export const setDraftText = (key, text) => setDraft(key, { text, notice: null })

export const setDraftNotice = (key, notice) => setDraft(key, { notice })

export async function addPhotos(key, files) {
  const prepared = await Promise.allSettled(files.map(preparePhoto))
  const photos = prepared
    .filter(({ status }) => status === 'fulfilled')
    .map(({ value: photo }) => ({ id: uuid(), url: URL.createObjectURL(photo), photo }))
  const { aliases, session } = getState()
  const target = aliases[key] ?? key
  const limit = session.config.max_references
  const refs = [...draftOf(target).refs, ...photos]

  let notice = null
  if (photos.length < files.length) notice = 'Only photos can be added, such as JPEG, PNG or WebP.'
  else if (refs.length > limit) notice = `You can add up to ${limit} images.`
  setDraft(target, { refs: refs.slice(0, limit), notice })
}

export function removeReference(key, { id }) {
  setDraft(key, { refs: draftOf(key).refs.filter((ref) => ref.id !== id), notice: null })
}

export function startFresh(key) {
  if (!isDraftEmpty(draftOf(key)) && isDraftEmpty(draftOf(NEW))) {
    dispatch({ type: 'draft/moved', from: key, to: NEW })
  }
  navigate(NEW)
}

export function reuseAsReference({ id, preview_url: url }) {
  const limit = getState().session.config.max_references
  const refs = addMissing(draftOf(NEW).refs, [{ id, url }])
  setDraft(NEW, refs.length > limit ? { notice: `You can use up to ${limit} reference images.` } : { refs, notice: null })
  navigate(NEW)
}

export function editPrompt(generation) {
  const { id, prompt, status, sources } = generation
  const unsent = status === 'unsent'
  const key = unsent && isLocalKey(generation.key) ? NEW : generation.key
  const draft = draftOf(key)
  const typed = draft.text.trim()
  const available = sources ?? generation.references.filter((ref) => ref.source_id).map((ref) => ({ id: ref.source_id, url: ref.url }))
  const photosLost = lostPhotos(generation) > 0
  const missing = available.length - heldPhotos(generation).length < generation.references.length
  let notice = null
  if (photosLost) notice = 'Photos aren’t kept. Add yours again before you send this.'
  else if (missing) notice = 'Some reference images were deleted, so they couldn’t be added back. “Try again” still uses them.'

  setDraft(key, {
    text: typed ? `${prompt}\n\n${typed}` : prompt,
    refs: addMissing(draft.refs, available).slice(0, getState().session.config.max_references),
    notice,
  })
  if (!unsent) return
  dispatch({ type: 'generation/removed', id })
  if (key !== generation.key) navigate(NEW, { replace: true })
}
