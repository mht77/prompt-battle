import { useState } from 'react'
import { editPrompt, reuseAsReference } from '../actions/drafts'
import { resend, retry } from '../actions/generations'
import { copyPrompt } from '../actions/images'
import { heldPhotos, lostPhotos } from '../photos'
import { frameRatio } from '../ratio'
import { useStore } from '../store'
import { shorten } from '../text'
import ImageActions from './ImageActions'
import PendingStatus from './PendingStatus'
import Sweep from './Sweep'

const LONG_PROMPT = 320

function Prompt({ generation, live }) {
  const [expanded, setExpanded] = useState(false)
  const { prompt, references, size, aspect_ratio: ratio } = generation
  const long = prompt.length > LONG_PROMPT
  const pictures = [...references, ...heldPhotos(generation)]
  const markups = references.filter((ref) => ref.is_markup).length
  const lost = lostPhotos(generation)
  return (
    <div className="turn-label">
      <p className={long && !expanded ? 'turn-prompt is-clamped' : 'turn-prompt'} dir="auto">{prompt}</p>
      {long && (
        <button type="button" className="text-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : 'Show all'}
        </button>
      )}
      {pictures.length > 0 && (
        <ul className="turn-references">
          {pictures.map(({ id, url, is_markup: isMarkup }, index) => (
            <li key={id}><img className={isMarkup ? 'is-markup' : undefined} src={url} alt={isMarkup ? 'The image with your marks' : `Reference ${index + 1 - markups}`} loading="lazy" /></li>
          ))}
        </ul>
      )}
      <p className="turn-meta">
        <span>{ratio === 'auto' ? 'Auto shape' : ratio}, {size}</span>
        <button type="button" className="text-button" onClick={() => copyPrompt(generation)}>Copy prompt</button>
        {lost > 0 && <span>{lost === 1 ? 'Your photo wasn’t kept' : `Your ${lost} photos weren’t kept`}</span>}
        {live && <span className="live-note"><Sweep />Next prompt edits this</span>}
      </p>
    </div>
  )
}

function failureTitle(code, model) {
  switch (code) {
    case 'refused': return `${model} turned this one down`
    case 'timeout': return 'This took too long'
    case 'overloaded': return `${model} is busy`
    case 'not_configured': return 'City Friends Studio isn’t set up yet'
    case 'unsent': return 'Not sent'
    default: return 'No image this time'
  }
}

function Failure({ generation, busy }) {
  const model = useStore((state) => state.session.config.model_label)
  const code = generation.error?.code
  const unsent = generation.status === 'unsent'
  const actions = [
    lostPhotos(generation) <= 0 && <button key="again" type="button" className="button" disabled={busy} onClick={() => (unsent ? resend(generation.id) : retry(generation))}>
      {unsent ? 'Send again' : 'Try again'}
    </button>,
    <button key="edit" type="button" className="button" onClick={() => editPrompt(generation)}>Edit prompt</button>,
  ]
  if (code === 'refused') actions.reverse()
  return (
    <div className="failure">
      <p className="failure-title">{failureTitle(code, model)}</p>
      <p dir="auto">{generation.error?.message ?? 'Something went wrong while making this image.'}</p>
      {code !== 'not_configured' && <div className="failure-actions">{actions}</div>}
    </div>
  )
}

function Picture({ generation, previous, busy, onView, onMarkUp }) {
  const [loaded, setLoaded] = useState(false)
  const pending = generation.status === 'pending'
  const loading = !pending && generation.fresh && !loaded
  const ratio = frameRatio(generation, previous)
  const reveal = loading ? 'is-loading' : generation.fresh && 'is-fresh'
  return (
    <div className="picture" style={{ '--ratio': ratio }}>
      <div className="frame">
        {(pending || loading) && (
          <div className="loader">
            <div className="loader-wall" />
            <div className="roller"><div className="roller-arm"><div className="roller-ball" /></div></div>
          </div>
        )}
        {!pending && (
          <button type="button" className={`frame-button ${reveal || ''}`.trim()} aria-label={`Open full screen: ${shorten(generation.prompt)}`} onClick={() => onView(generation.id)}>
            <img
              src={generation.preview_url}
              width={generation.width}
              height={generation.height}
              alt={shorten(generation.prompt)}
              onLoad={() => setLoaded(true)}
              onError={() => setLoaded(true)}
            />
          </button>
        )}
      </div>
      <div className="turn-footer">
        {pending
          ? <PendingStatus generation={generation} />
          : <ImageActions generation={generation} busy={busy} onRetry={retry} onReuse={reuseAsReference} onMarkUp={onMarkUp} />}
      </div>
    </div>
  )
}

export default function Turn({ generation, previous, live, busy, onView, onMarkUp }) {
  const hasPicture = generation.status === 'pending' || generation.status === 'done'
  return (
    <li className="turn">
      <Prompt generation={generation} live={live} />
      <div className="turn-result">
        {hasPicture
          ? <Picture generation={generation} previous={previous} busy={busy} onView={onView} onMarkUp={onMarkUp} />
          : <Failure generation={generation} busy={busy} />}
      </div>
    </li>
  )
}
