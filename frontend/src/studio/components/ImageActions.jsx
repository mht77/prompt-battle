import { copyPicture } from '../actions/images'
import Icon from './Icon'

export default function ImageActions({ generation, busy, onRetry, onReuse, onMarkUp }) {
  return (
    <div className="image-actions" role="group" aria-label="Image actions">
      <a className="action" href={generation.download_url} download><Icon name="save" />Save</a>
      <button type="button" className="action" onClick={() => copyPicture(generation)}><Icon name="copy" />Copy image</button>
      <button type="button" className="action" onClick={() => onMarkUp(generation)}><Icon name="markup" />Mark up</button>
      <button type="button" className="action" disabled={busy} onClick={() => onRetry(generation)}><Icon name="retry" />Try again</button>
      <button type="button" className="action" onClick={() => onReuse(generation)}><Icon name="reference" />Use as reference</button>
    </div>
  )
}
