import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { canDictate, cancelDictation, finishDictation, leaveDictation, startDictation, useDictation } from '../actions/dictation'
import { addPhotos, removeReference, setDraftText, startFresh } from '../actions/drafts'
import { sendPrompt } from '../actions/generations'
import { removeMarkup } from '../actions/markup'
import { useIsTouch } from '../hooks'
import { composePrompt } from '../markup'
import { loadSettings, saveSettings, validSettings } from '../preferences'
import { EMPTY_DRAFT } from '../reducer'
import { isLocalKey } from '../router'
import { useStore } from '../store'
import Icon from './Icon'
import ListeningBar from './ListeningBar'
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

function Usage({ model, size, weight, left, usage: { used_today: used, daily_limit: limit } }) {
  if (limit === null) return <p className="quiet">{model}</p>
  if (left < 1) {
    return <p role="status">You’ve reached today’s limit of {limit} images. You can make more from {resetTime()}.</p>
  }
  if (left < weight) {
    return <p role="status">A {size} image counts as {weight}, and you have {left} left today. Choose a smaller size.</p>
  }
  if (left <= LOW_REMAINING) return <p role="status"><Labelled model={model}>{left} of {limit} images left today</Labelled></p>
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

function MarkupNote({ markup: { url, comments }, onEdit, onRemove }) {
  const count = comments.length
  const pins = count > 0 && ` and ${count === 1 ? 'comment' : `${count} comments`}`
  return (
    <div className="editing has-markup">
      <img src={url} alt="" />
      <p>Your next prompt edits this image, using your marks{pins}.</p>
      <div className="editing-actions">
        <button type="button" className="text-button" onClick={onEdit}>Edit marks</button>
        <button type="button" className="text-button" onClick={onRemove}>Remove marks</button>
      </div>
    </div>
  )
}

export default function Composer({ conversationKey, thread, onMarkUp }) {
  const config = useStore((state) => state.session.config)
  const usage = useStore((state) => state.usage)
  const draft = useStore((state) => state.drafts[conversationKey]) ?? EMPTY_DRAFT
  const [chosen, setChosen] = useState(loadSettings)
  const textarea = useRef(null)
  const picker = useRef(null)
  const [adding, setAdding] = useState(false)
  const touch = useIsTouch()
  const { phase, language } = useDictation(conversationKey)
  const dictating = phase !== 'off'
  const recording = phase === 'starting' || phase === 'listening'

  const { size, aspectRatio } = validSettings(chosen, config)
  const { markup } = draft
  const prompt = composePrompt(draft.text, markup)
  const tooLong = prompt.length > config.max_prompt_chars
  const weight = config.size_weights[size]
  const left = usage.daily_limit === null ? Infinity : usage.daily_limit - usage.used_today
  const limitReached = left < weight
  const unsettled = thread.pending || isLocalKey(conversationKey)
  const canSend = Boolean(prompt) && !tooLong && !limitReached && !unsettled && !adding

  useLayoutEffect(() => {
    const element = textarea.current
    const { style } = element.parentElement
    style.height = 'auto'
    style.height = `${element.scrollHeight}px`
    if (dictating) element.scrollTop = element.scrollHeight
  }, [draft.text, dictating])

  useEffect(() => {
    if (!touch) textarea.current.focus()
  }, [touch])

  useEffect(() => () => leaveDictation(conversationKey), [conversationKey])

  const choose = (patch) => {
    const next = { size, aspectRatio, ...patch }
    setChosen(next)
    saveSettings(next)
  }

  const send = () => {
    if (!canSend) return
    cancelDictation()
    sendPrompt(conversationKey, { prompt, typed: draft.text.trim(), refs: draft.refs, markup, size, aspectRatio })
  }

  const toggleDictation = () => {
    if (recording) finishDictation()
    else startDictation(conversationKey)
    if (!touch) textarea.current.focus()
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
    ? `Prompts can be up to ${config.max_prompt_chars.toLocaleString('en')} characters. This one is ${prompt.length.toLocaleString('en')}.`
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
          {markup && (
            <MarkupNote
              markup={markup} onRemove={() => removeMarkup(conversationKey)}
              onEdit={() => onMarkUp({ id: markup.image.id, key: conversationKey })}
            />
          )}
          {!markup && thread.latest && <EditingNote image={thread.latest} onStartFresh={() => startFresh(conversationKey)} />}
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
          <div className="writing">
            <textarea
              id="prompt"
              ref={textarea}
              rows={1}
              dir="auto"
              value={draft.text}
              placeholder={thread.latest ? 'What should change?' : 'Describe the image'}
              enterKeyHint={touch ? 'enter' : 'send'}
              onChange={(event) => {
                cancelDictation()
                setDraftText(conversationKey, event.target.value)
              }}
              onKeyDown={onKeyDown}
            />
            {canDictate && (
              <button
                type="button" className="tool mic" aria-label="Dictate" aria-pressed={recording}
                title={recording ? 'Stop dictating' : 'Dictate'} onClick={toggleDictation}
              >
                <Icon name={recording ? 'stop' : 'mic'} />
              </button>
            )}
          </div>
          <div className="tools">
            {dictating ? <ListeningBar conversationKey={conversationKey} phase={phase} language={language} /> : (
              <>
                <input ref={picker} type="file" accept="image/*" multiple hidden onChange={onPhotos} />
                <button
                  type="button" className="tool" aria-label="Add a photo" title="Add a photo"
                  disabled={adding || draft.refs.length >= config.max_references} onClick={() => picker.current.click()}
                >
                  <Icon name="photo" />
                </button>
                <RatioPicker options={config.aspect_ratios} value={aspectRatio} onChange={(value) => choose({ aspectRatio: value })} />
                <SizePicker options={config.sizes} weights={config.size_weights} value={size} onChange={(value) => choose({ size: value })} />
              </>
            )}
            <button type="submit" className="button button-primary send" disabled={!canSend}>
              {thread.latest ? 'Edit image' : 'Create'}
            </button>
          </div>
        </form>
        <div className="composer-notes">
          {notice && <p className="form-error" role="alert">{notice}</p>}
          {!notice && markup && !prompt && <p role="status">Say what should change, or add a comment to your marks.</p>}
          {!notice && thread.pending && (
            <p className="quiet composer-hint">You can write the next prompt while this one finishes.</p>
          )}
          <Usage model={config.model_label} size={size} weight={weight} left={left} usage={usage} />
        </div>
      </div>
    </div>
  )
}
