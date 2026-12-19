import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { addPhotos, removeReference, setDraftText, startFresh } from '../actions/drafts'
import { sendPrompt } from '../actions/generations'
import { useIsTouch } from '../hooks'
import { loadSettings, saveSettings, validSettings } from '../preferences'
import { EMPTY_DRAFT } from '../reducer'
import { isLocalKey } from '../router'
import { useStore } from '../store'
import Icon from './Icon'
import { RatioPicker, SizePicker } from './SettingPickers'

const LOW_REMAINING = 5

function resetTime() {
  const now = new Date()
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1))
  return midnight.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function Labelled({ model, children }) {
  return <>{model} <span className="divider" aria-hidden="true">|</span> {children}</>
}

function Usage({ model, usage: { used_today: used, daily_limit: limit } }) {
  if (limit === null) return <p className="quiet">{model}</p>
  if (used >= limit) {
    return <p role="status">You’ve used all {limit} images for today. You can make more from {resetTime()}.</p>
  }
  if (limit - used <= LOW_REMAINING) return <p role="status"><Labelled model={model}>{limit - used} of {limit} images left today</Labelled></p>
  return <p className="quiet"><Labelled model={model}>{used} of {limit} images today</Labelled></p>
}

function EditingNote({ image, onStartFresh }) {
  return (
    <div className="editing">
      <img src={image.preview_url} alt="" />
      <p>Your next prompt edits this image.</p>
      <button type="button" className="text-button" onClick={onStartFresh}>Start fresh</button>
    </div>
  )
}

export default function Composer({ conversationKey, thread }) {
  const config = useStore((state) => state.session.config)
  const usage = useStore((state) => state.usage)
  const draft = useStore((state) => state.drafts[conversationKey]) ?? EMPTY_DRAFT
  const [chosen, setChosen] = useState(loadSettings)
  const textarea = useRef(null)
  const picker = useRef(null)
  const [adding, setAdding] = useState(false)
  const touch = useIsTouch()

  const { size, aspectRatio } = validSettings(chosen, config)
  const prompt = draft.text.trim()
  const tooLong = prompt.length > config.max_prompt_chars
  const limitReached = usage.daily_limit !== null && usage.used_today >= usage.daily_limit
  const unsettled = thread.pending || isLocalKey(conversationKey)
  const canSend = Boolean(prompt) && !tooLong && !limitReached && !unsettled && !adding

  useLayoutEffect(() => {
    const element = textarea.current
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
  }, [draft.text])

  useEffect(() => {
    if (!touch) textarea.current.focus()
  }, [touch])

  const choose = (patch) => {
    const next = { size, aspectRatio, ...patch }
    setChosen(next)
    saveSettings(next)
  }

  const send = () => {
    if (canSend) sendPrompt(conversationKey, { prompt, refs: draft.refs, size, aspectRatio })
  }

  const onPhotos = async ({ target }) => {
    const files = [...target.files]
    target.value = ''
    if (files.length === 0) return
    setAdding(true)
    await addPhotos(conversationKey, files)
    setAdding(false)
  }

  const onKeyDown = (event) => {
    if (event.key !== 'Enter' || event.shiftKey || touch) return
    // Safari ends the composition before this event, and only keyCode 229 still shows it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    send()
  }

  const notice = tooLong
    ? `Prompts can be up to ${config.max_prompt_chars} characters. This one is ${prompt.length}.`
    : !limitReached && draft.notice

  return (
    <div className="dock">
      <div className="composer-area">
        <form
          className="composer"
          aria-label="Prompt"
          onSubmit={(event) => {
            event.preventDefault()
            send()
          }}
        >
          {thread.latest && <EditingNote image={thread.latest} onStartFresh={() => startFresh(conversationKey)} />}
          {draft.refs.length > 0 && (
            <ul className="references">
              {draft.refs.map((ref, index) => (
                <li key={ref.id}>
                  <img src={ref.url} alt={`Reference ${index + 1}`} />
                  <button type="button" aria-label={`Remove reference ${index + 1}`} onClick={() => removeReference(conversationKey, ref)}>
                    <Icon name="close" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <label className="visually-hidden" htmlFor="prompt">Prompt</label>
          <textarea
            id="prompt"
            ref={textarea}
            rows={1}
            dir="auto"
            value={draft.text}
            placeholder={thread.latest ? 'What should change?' : 'Describe the image'}
            enterKeyHint={touch ? 'enter' : 'send'}
            onChange={(event) => setDraftText(conversationKey, event.target.value)}
            onKeyDown={onKeyDown}
          />
          <div className="tools">
            <input ref={picker} type="file" accept="image/*" multiple hidden onChange={onPhotos} />
            <button
              type="button" className="tool" aria-label="Add a photo" title="Add a photo"
              disabled={adding || draft.refs.length >= config.max_references} onClick={() => picker.current.click()}
            >
              <Icon name="photo" />
            </button>
            <RatioPicker options={config.aspect_ratios} value={aspectRatio} onChange={(value) => choose({ aspectRatio: value })} />
            <SizePicker options={config.sizes} value={size} onChange={(value) => choose({ size: value })} />
            <button type="submit" className="button button-primary send" disabled={!canSend}>
              {thread.latest ? 'Edit image' : 'Create'}
            </button>
          </div>
        </form>
        <div className="composer-notes">
          {notice && <p className="form-error" role="alert">{notice}</p>}
          {!notice && thread.pending && (
            <p className="quiet composer-hint">You can write the next prompt while this one finishes.</p>
          )}
          <Usage model={config.model_label} usage={usage} />
        </div>
      </div>
    </div>
  )
}
