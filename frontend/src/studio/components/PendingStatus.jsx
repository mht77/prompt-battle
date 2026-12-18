import { useNow } from '../hooks'

const EXPECTATIONS = {
  '1K': 'Usually about 10 seconds.',
  '2K': '2K usually takes a little longer than 1K.',
  '4K': '4K takes longer than the smaller sizes.',
}
const LONG_WAIT = 120

function formatElapsed(seconds) {
  if (seconds < 60) return `${seconds} s`
  return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, '0')} s`
}

export default function PendingStatus({ generation }) {
  const now = useNow(true)
  const seconds = Math.max(0, Math.floor((now - generation.startedAt) / 1000))
  const expectation = seconds > LONG_WAIT
    ? 'This is taking longer than usual. You can leave it and come back.'
    : EXPECTATIONS[generation.size]
  return (
    <div className="pending-status">
      <p className="pending-title">Making your image</p>
      <span className="elapsed">{formatElapsed(seconds)}</span>
      {expectation && <p className="quiet">{expectation}</p>}
    </div>
  )
}
