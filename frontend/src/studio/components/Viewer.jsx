import { useRef } from 'react'
import { copyPrompt } from '../actions/images'
import { shorten } from '../text'
import Dialog from './Dialog'
import Icon from './Icon'
import ImageActions from './ImageActions'
import Toast from './Toast'

const SWIPE = 48

export default function Viewer({ images, current, busy, onChange, onClose, onRetry, onReuse, onMarkUp }) {
  const index = images.findIndex(({ id }) => id === current)
  const generation = images[index]
  const start = useRef(null)

  const step = (by) => {
    const next = images[index + by]
    if (next) onChange(next.id)
  }

  const onKeyDown = (event) => {
    if (event.key === 'ArrowLeft') step(-1)
    else if (event.key === 'ArrowRight') step(1)
  }

  const onTouchStart = ({ touches }) => {
    const zoomed = (window.visualViewport?.scale ?? 1) > 1.01
    start.current = touches.length === 1 && !zoomed ? { x: touches[0].clientX, y: touches[0].clientY } : null
  }

  const onTouchEnd = ({ changedTouches }) => {
    if (!start.current) return
    const x = changedTouches[0].clientX - start.current.x
    const y = changedTouches[0].clientY - start.current.y
    start.current = null
    if (Math.abs(x) > SWIPE && Math.abs(x) > Math.abs(y) * 1.5) step(x < 0 ? 1 : -1)
  }

  return (
    <Dialog className="viewer" label="Image, full screen" onClose={onClose} onKeyDown={onKeyDown}>
      <header className="viewer-bar">
        <p className="viewer-count" aria-live="polite">{images.length > 1 && `${index + 1} of ${images.length}`}</p>
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="viewer-stage" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <img key={generation.id} src={generation.preview_url} width={generation.width} height={generation.height} alt={shorten(generation.prompt)} />
        {images.length > 1 && (
          <>
            <button type="button" className="icon-button viewer-step is-previous" aria-label="Previous image" aria-disabled={index === 0} onClick={() => step(-1)}>
              <Icon name="left" />
            </button>
            <button type="button" className="icon-button viewer-step is-next" aria-label="Next image" aria-disabled={index === images.length - 1} onClick={() => step(1)}>
              <Icon name="right" />
            </button>
          </>
        )}
        <Toast />
      </div>
      <footer className="viewer-footer">
        <div>
          <p className="viewer-prompt" dir="auto">{generation.prompt}</p>
          <button type="button" className="text-button" onClick={() => copyPrompt(generation)}>Copy prompt</button>
        </div>
        <ImageActions generation={generation} busy={busy} onRetry={onRetry} onReuse={onReuse} onMarkUp={onMarkUp} />
      </footer>
    </Dialog>
  )
}
