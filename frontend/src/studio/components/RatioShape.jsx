import { parseRatio } from '../ratio'

const BOX = 20
const LONG = 16
const SHORT = 3

export default function RatioShape({ value }) {
  const ratio = parseRatio(value)
  const width = ratio ? Math.max(SHORT, ratio >= 1 ? LONG : LONG * ratio) : 13
  const height = ratio ? Math.max(SHORT, ratio >= 1 ? LONG / ratio : LONG) : 13
  return (
    <svg className={ratio ? 'ratio-shape' : 'ratio-shape is-auto'} viewBox={`0 0 ${BOX} ${BOX}`} width={BOX} height={BOX} aria-hidden="true">
      <rect x={(BOX - width) / 2} y={(BOX - height) / 2} width={width} height={height} />
    </svg>
  )
}
