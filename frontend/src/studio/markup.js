const QUALITY = 0.92

// The edge keeps a mark visible on a picture of its own colour.
export const COLORS = {
  red: { name: 'Red', fill: '#e5261f', edge: '#ffffff' },
  yellow: { name: 'Yellow', fill: '#ffd400', edge: '#111111' },
  blue: { name: 'Blue', fill: '#1467ff', edge: '#ffffff' },
}

export const NO_SHAPES = { strokes: [], comments: [] }

/** The prompt as it is counted and shown: the typed text, then the numbered comments. The server builds the same. */
export function composePrompt(text, markup) {
  const comments = (markup?.comments ?? []).map((comment, index) => `${index + 1}. ${comment.text}`)
  return [text.trim(), comments.join('\n')].filter(Boolean).join('\n\n')
}

const clamp = (value) => Math.min(Math.max(value, 0), 1)
const percent = (value) => Math.round(clamp(value) * 1000) / 10

const pointsOf = (strokes, drawing) => strokes.filter((stroke) => stroke.drawing === drawing).flatMap(({ points }) => points)

function boxOf(points) {
  const xs = points.map(([x]) => clamp(x))
  const ys = points.map(([, y]) => clamp(y))
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

const NEAR = 0.03

/** The drawing that a new stroke belongs to: the last one, if it has the same colour, no comment yet, and is this close. */
export function drawingFor(stroke, strokes, comments) {
  const last = strokes.at(-1)
  if (!last || last.color !== stroke.color || comments.some(({ drawing }) => drawing === last.drawing)) return stroke.id
  const [left, top, right, bottom] = boxOf(pointsOf(strokes, last.drawing))
  const [newLeft, newTop, newRight, newBottom] = boxOf(stroke.points)
  const apart = newLeft > right + NEAR || newRight < left - NEAR || newTop > bottom + NEAR || newBottom < top - NEAR
  return apart ? stroke.id : last.drawing
}

/** Where a comment's number goes: on its spot, or at the top of its drawing. */
export function placeOf({ x, y, drawing }, strokes) {
  if (!drawing) return [x, y]
  const [topX, topY] = pointsOf(strokes, drawing).reduce((top, point) => (point[1] < top[1] ? point : top))
  return [clamp(topX), clamp(topY)]
}

/** The comments as the server wants them, with places in percent. */
export const describeComments = ({ strokes, comments }) => comments.map(({ text, x, y, drawing }) => (
  drawing ? { text, box: boxOf(pointsOf(strokes, drawing)).map(percent) } : { text, x: percent(x), y: percent(y) }
))

const scaleOf = (width, height) => Math.sqrt(width * height)

export const lineWidth = (width, height) => scaleOf(width, height) * 0.008
export const edgeWidth = (width, height) => lineWidth(width, height) * 1.9

export function strokePath(points, width, height) {
  const [first, ...rest] = points.map(([x, y]) => [x * width, y * height])
  // Canvas skips a line without length, so a dot needs a little.
  if (rest.length === 0) return `M${first}l0.01 0`
  const curves = rest.slice(0, -1).map(([x, y], index) => {
    const [nextX, nextY] = rest[index + 1]
    return `Q${x} ${y} ${(x + nextX) / 2} ${(y + nextY) / 2}`
  })
  return `M${first}${curves.join('')}L${rest.at(-1)}`
}

function drawStroke(context, { points, color }, width, height) {
  const path = new Path2D(strokePath(points, width, height))
  const { fill, edge } = COLORS[color]
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.strokeStyle = edge
  context.lineWidth = edgeWidth(width, height)
  context.stroke(path)
  context.strokeStyle = fill
  context.lineWidth = lineWidth(width, height)
  context.stroke(path)
}

const within = (value, margin, size) => Math.min(Math.max(value, margin), size - margin)

function drawNumber(context, [x, y], color, number, width, height) {
  const radius = Math.max(12, scaleOf(width, height) * 0.024)
  const ring = radius * 0.16
  const centerX = within(x * width, radius + ring, width)
  const centerY = within(y * height, radius + ring, height)
  const { fill, edge } = COLORS[color]
  context.fillStyle = edge
  context.beginPath()
  context.arc(centerX, centerY, radius + ring, 0, Math.PI * 2)
  context.fill()
  context.fillStyle = fill
  context.beginPath()
  context.arc(centerX, centerY, radius, 0, Math.PI * 2)
  context.fill()
  context.fillStyle = edge
  context.font = `700 ${radius * 1.2}px Arial, sans-serif`
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText(number, centerX, centerY + radius * 0.06)
}

export async function drawMarkup(image, { strokes, comments }) {
  const canvas = document.createElement('canvas')
  const width = canvas.width = image.naturalWidth
  const height = canvas.height = image.naturalHeight
  const context = canvas.getContext('2d')
  context.drawImage(image, 0, 0)
  for (const stroke of strokes) drawStroke(context, stroke, width, height)
  comments.forEach((comment, index) => drawNumber(context, placeOf(comment, strokes), comment.color, index + 1, width, height))
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY))
  if (!blob) throw new Error('The canvas could not be encoded')
  return blob
}
