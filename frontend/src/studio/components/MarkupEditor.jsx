import { memo, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useIsTouch } from '../hooks'
import { COLORS, edgeWidth, lineWidth, placeOf, strokePath } from '../markup'
import { shorten } from '../text'
import { useMarkup } from '../useMarkup'
import { uuid } from '../uuid'
import ConfirmDialog from './ConfirmDialog'
import Dialog from './Dialog'
import Icon from './Icon'

const TAP = 4
const PINCH_MS = 250
const NUDGE = 0.01
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

const clamp = (value) => Math.min(Math.max(value, 0), 1)
const isInside = ([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1
const keepFocus = (event) => event.preventDefault()
const focusOn = (id) => document.getElementById(id)?.focus()

const Stroke = memo(function Stroke({ stroke: { points, color }, width, height }) {
  const d = strokePath(points, width, height)
  return (
    <>
      <path d={d} stroke={COLORS[color].edge} strokeWidth={edgeWidth(width, height)} />
      <path d={d} stroke={COLORS[color].fill} strokeWidth={lineWidth(width, height)} />
    </>
  )
})

function Pin({ comment, place: [x, y], number, isOpen, pointAt, onOpen, dispatch }) {
  const { id, drawing, text, color } = comment
  const { fill, edge } = COLORS[color]
  const drag = useRef(null)
  const moved = useRef(false)
  const move = (toX, toY) => dispatch({ type: 'move', id, x: clamp(toX), y: clamp(toY) })

  const onPointerDown = (event) => {
    event.stopPropagation()
    if (drag.current || event.button !== 0) return
    moved.current = false
    if (drawing) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const [startX, startY] = pointAt(event)
    drag.current = { pointer: event.pointerId, clientX: event.clientX, clientY: event.clientY, x: x - startX, y: y - startY }
  }

  const onPointerMove = (event) => {
    const start = drag.current
    if (start?.pointer !== event.pointerId) return
    if (!moved.current && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < TAP) return
    moved.current = true
    const [toX, toY] = pointAt(event)
    move(start.x + toX, start.y + toY)
  }

  const onPointerUp = (event) => {
    if (drag.current?.pointer !== event.pointerId) return
    drag.current = null
    if (moved.current) dispatch({ type: 'settle' })
  }

  const onPointerCancel = (event) => {
    if (drag.current?.pointer !== event.pointerId) return
    drag.current = null
    if (moved.current) dispatch({ type: 'undo' })
  }

  const onKeyDown = (event) => {
    const arrow = ARROWS[event.key]
    if (!arrow || drawing) return
    event.preventDefault()
    move(x + arrow[0] * NUDGE, y + arrow[1] * NUDGE)
  }

  return (
    <button
      type="button"
      id={`pin-${id}`}
      className={`pin ${drawing ? 'is-fixed' : ''} ${isOpen ? 'is-open' : ''}`}
      style={{ left: `${x * 100}%`, top: `${y * 100}%`, '--fill': fill, '--edge': edge }}
      aria-label={`Comment ${number}${text && `: ${text}`}`}
      aria-describedby={drawing ? undefined : 'pin-help'}
      onMouseDown={keepFocus}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDown={onKeyDown}
      onBlur={() => dispatch({ type: 'settle' })}
      onClick={(event) => {
        event.stopPropagation()
        if (!moved.current) onOpen(id)
        moved.current = false
      }}
    >
      <span>{number}</span>
    </button>
  )
}

function CommentRow({ comment, number, isOpen, dispatch }) {
  const { id, drawing, text, color } = comment
  const { fill, edge } = COLORS[color]
  return (
    <li
      className={isOpen ? 'is-open' : undefined}
      onFocus={() => dispatch({ type: 'open', id })}
      onBlur={(event) => {
        // Switching to another window or tab also ends up here, and the field keeps the focus then.
        if (document.activeElement === event.target || event.currentTarget.contains(event.relatedTarget)) return
        dispatch({ type: 'close', id })
      }}
    >
      <span className="pin-number" style={{ '--fill': fill, '--edge': edge }} aria-hidden="true">{number}</span>
      <input
        id={`comment-${id}`}
        type="text"
        dir="auto"
        autoComplete="off"
        enterKeyHint="done"
        aria-label={`Comment ${number}`}
        placeholder="What should change here?"
        value={text}
        onChange={(event) => dispatch({ type: 'write', id, text: event.target.value })}
        onKeyDown={(event) => {
          if (!['Enter', 'Escape'].includes(event.key) || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          event.stopPropagation()
          focusOn(`pin-${id}`)
        }}
      />
      <button
        type="button" className="icon-button" aria-label={drawing ? `Delete comment ${number} and its drawing` : `Delete comment ${number}`}
        onClick={() => {
          dispatch({ type: 'remove', id })
          focusOn('markup-add')
        }}
      >
        <Icon name="remove" />
      </button>
    </li>
  )
}

export default function MarkupEditor({ image, shapes, maxComments, onDone, onClose }) {
  const { width, height } = image
  const [{ strokes, comments, history, opened }, dispatch] = useMarkup(shapes)
  const [tool, setTool] = useState('draw')
  const [color, setColor] = useState('red')
  const [line, setLine] = useState(null)
  const [loading, setLoading] = useState('loading')
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const touch = useIsTouch()
  const stage = useRef(null)
  const picture = useRef(null)
  const active = useRef(null)
  const tapped = useRef(null)

  const full = comments.length >= maxComments
  const lastDrawing = strokes.at(-1)
  const canDescribe = lastDrawing && !full && !comments.some(({ drawing }) => drawing === lastDrawing.drawing)
  const ready = loading === 'ready'
  const dirty = strokes !== shapes.strokes || JSON.stringify(comments) !== JSON.stringify(shapes.comments)

  // Without this, Scribble takes over Apple Pencil strokes on an iPad.
  useEffect(() => {
    const element = stage.current
    const stop = (event) => event.preventDefault()
    element.addEventListener('touchmove', stop, { passive: false })
    return () => element.removeEventListener('touchmove', stop)
  }, [])

  const pointAt = ({ clientX, clientY }) => {
    const rect = picture.current.getBoundingClientRect()
    return [(clientX - rect.left) / rect.width, (clientY - rect.top) / rect.height]
  }

  const endLine = () => {
    active.current = null
    setLine(null)
  }

  const onPointerDown = (event) => {
    const { pointerId, pointerType, timeStamp } = event
    if (!ready) return
    if (tool === 'comment') {
      if (event.isPrimary) tapped.current = pointAt(event)
      return
    }
    const current = active.current
    if (current) {
      const pen = pointerType === 'pen' && current.type !== 'pen'
      if (pen || timeStamp - current.startedAt < PINCH_MS) endLine()
      if (!pen) return
    }
    if (event.button !== 0 || !event.isPrimary) return
    event.currentTarget.setPointerCapture(pointerId)
    active.current = { pointer: pointerId, type: pointerType, startedAt: timeStamp, points: [pointAt(event)] }
    setLine({ points: active.current.points, color })
  }

  const onPointerMove = (event) => {
    const current = active.current
    if (current?.pointer !== event.pointerId) return
    current.points = [...current.points, pointAt(event)]
    setLine({ points: current.points, color })
  }

  const onPointerUp = (event) => {
    const current = active.current
    if (current?.pointer !== event.pointerId) return
    endLine()
    if (current.points.some(isInside)) dispatch({ type: 'draw', stroke: { id: uuid(), points: current.points, color } })
  }

  const onPointerCancel = (event) => {
    if (active.current?.pointer === event.pointerId) endLine()
  }

  // Phones only open the keyboard for a field that gets the focus during the tap itself.
  const openAfter = (id, action) => {
    flushSync(() => dispatch(action))
    focusOn(`comment-${id}`)
  }

  const addComment = ([x, y]) => {
    const id = uuid()
    openAfter(id, { type: 'pin', comment: { id, x, y, color, text: '' } })
  }

  const describeDrawing = () => {
    const id = uuid()
    openAfter(id, { type: 'describe', comment: { id, drawing: lastDrawing.drawing, color: lastDrawing.color, text: '' } })
  }

  const onStageClick = () => {
    const point = tapped.current
    tapped.current = null
    if (tool === 'comment' && point && isInside(point) && !full) addComment(point)
  }

  const requestClose = () => {
    if (saving) return
    if (dirty) setDiscarding(true)
    else onClose()
  }

  const finish = async () => {
    setSaving(true)
    setFailed(false)
    const written = comments.map((comment) => ({ ...comment, text: comment.text.trim() })).filter(({ text }) => text)
    try {
      await onDone({ strokes, comments: written }, picture.current.querySelector('img'))
    } catch {
      setFailed(true)
      setSaving(false)
    }
  }

  const onKeyDown = (event) => {
    if (discarding) return
    if (event.key === 'Escape') {
      event.preventDefault()
      requestClose()
    } else if (event.key === 'z' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.target.matches('input')) {
      event.preventDefault()
      dispatch({ type: 'undo' })
    }
  }

  const hint = {
    draw: 'Draw on the picture, then say what should change there.',
    comment: `${touch ? 'Tap' : 'Click'} a spot, then say what should change there.`,
  }

  return (
    // A mouse stroke that ends outside the picture counts as a click on the dialog itself.
    <Dialog className="viewer markup" label="Mark up image" onClose={requestClose} onClick={null} onKeyDown={onKeyDown}>
      <header className="markup-bar">
        <button type="button" className="button button-plain" onClick={requestClose}>Cancel</button>
        <h2>Mark up</h2>
        <button type="button" className="button button-primary" disabled={!ready || saving} onClick={finish}>Done</button>
      </header>

      <div
        ref={stage}
        className={`markup-stage is-${tool}`}
        onMouseDown={keepFocus}
        onContextMenu={keepFocus}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onClick={onStageClick}
      >
        <div ref={picture} className="markup-picture" style={{ '--ratio': width / height }}>
          <img
            src={image.preview_url} width={width} height={height} alt={shorten(image.prompt)} draggable={false}
            onLoad={() => setLoading('ready')} onError={() => setLoading('failed')}
          />
          <svg viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
            {strokes.map((stroke) => <Stroke key={stroke.id} stroke={stroke} width={width} height={height} />)}
            {line && <Stroke stroke={line} width={width} height={height} />}
          </svg>
          {comments.map((comment, index) => (
            <Pin
              key={comment.id} comment={comment} place={placeOf(comment, strokes)} number={index + 1} isOpen={opened?.id === comment.id}
              pointAt={pointAt} dispatch={dispatch} onOpen={(id) => openAfter(id, { type: 'open', id })}
            />
          ))}
        </div>
        <p id="pin-help" className="visually-hidden">Press Enter to edit the comment, or the arrow keys to move the pin.</p>
      </div>

      <div className="markup-tools" role="group" aria-label="Tools" onMouseDown={keepFocus}>
        <button type="button" className="tool" aria-pressed={tool === 'draw'} onClick={() => setTool('draw')}><Icon name="markup" />Draw</button>
        <button type="button" className="tool" aria-pressed={tool === 'comment'} onClick={() => setTool('comment')}><Icon name="comment" />Comment</button>
        <div className="swatches" role="group" aria-label="Colour">
          {Object.entries(COLORS).map(([value, { name, fill }]) => (
            <button key={value} type="button" className="swatch" aria-label={name} aria-pressed={value === color} style={{ '--fill': fill }} onClick={() => setColor(value)} />
          ))}
        </div>
        <button type="button" className="icon-button" aria-label="Undo" title="Undo" disabled={history.length === 0} onClick={() => dispatch({ type: 'undo' })}>
          <Icon name="undo" />
        </button>
        <button type="button" className="icon-button" aria-label="Clear all" title="Clear all" disabled={strokes.length + comments.length === 0} onClick={() => dispatch({ type: 'clear' })}>
          <Icon name="remove" />
        </button>
      </div>

      <section className="markup-comments" aria-label="Comments">
        {loading === 'failed' && <p className="form-error" role="alert">The image didn’t load. Close this and try again.</p>}
        {failed && <p className="form-error" role="alert">Your marks couldn’t be added. Try again.</p>}
        {comments.length > 0 && (
          <ol role="list">
            {comments.map((comment, index) => (
              <CommentRow key={comment.id} comment={comment} number={index + 1} isOpen={opened?.id === comment.id} dispatch={dispatch} />
            ))}
          </ol>
        )}
        <div className="markup-next">
          {canDescribe
            ? <button type="button" className="describe" onMouseDown={keepFocus} onClick={describeDrawing}>What should change where you drew?</button>
            : <p className="quiet">{full ? `You can add up to ${maxComments} comments.` : hint[tool]}</p>}
        </div>
        <button type="button" id="markup-add" className="text-button" disabled={!ready || full} onClick={() => addComment([0.5, 0.5])}>Add a comment in the middle</button>
      </section>

      {discarding && (
        <ConfirmDialog
          title="Discard your changes?" text="What you drew and wrote since you opened this will be gone."
          cancel="Keep editing" confirm="Discard" onConfirm={onClose} onClose={() => setDiscarding(false)}
        />
      )}
    </Dialog>
  )
}
