import { useReducer } from 'react'
import { drawingFor } from './markup'

const samePins = (a, b) => a.length === b.length && a.every(({ id, x, y }, index) => id === b[index].id && x === b[index].x && y === b[index].y)

const changed = (state, patch) => ({
  ...state,
  moving: null,
  history: [...state.history, { strokes: state.strokes, comments: state.comments }],
  ...patch,
})

function closed(state) {
  const { opened, comments } = state
  const comment = comments.find(({ id }) => id === opened?.id)
  if (!comment || comment.text.trim()) return { ...state, opened: null }

  const drop = (list) => list.filter(({ id }) => id !== comment.id)
  if (opened.text) {
    const before = comments.map((other) => (other === comment ? { ...comment, text: opened.text } : other))
    return changed({ ...state, comments: before }, { comments: drop(comments), opened: null })
  }
  // It never had any text, so undo shouldn't bring it back either.
  const history = state.history.map((shapes) => ({ ...shapes, comments: drop(shapes.comments) }))
  const left = drop(comments)
  while (history.length > 0 && history.at(-1).strokes === state.strokes && samePins(history.at(-1).comments, left)) history.pop()
  return { ...state, comments: left, history, opened: null, moving: null }
}

function undone(state) {
  if (state.history.length === 0) return state
  const { strokes, comments } = state.history.at(-1)
  const texts = new Map(state.comments.map(({ id, text }) => [id, text]))
  // Commenting on a drawing isn't a step of its own; the comment goes when its drawing does.
  const added = state.comments.filter(({ id, drawing }) => (
    strokes.some((stroke) => stroke.drawing === drawing) && !comments.some((comment) => comment.id === id)
  ))
  const kept = [...comments.map((comment) => ({ ...comment, text: texts.get(comment.id) ?? comment.text })), ...added]
  return {
    strokes,
    comments: kept,
    history: state.history.slice(0, -1),
    opened: kept.some(({ id }) => id === state.opened?.id) ? state.opened : null,
    moving: null,
  }
}

function reducer(state, action) {
  const { id } = action
  const edit = (patch) => state.comments.map((comment) => (comment.id === id ? { ...comment, ...patch } : comment))
  switch (action.type) {
    case 'draw': {
      const { opened } = state
      const next = closed(state)
      const stroke = { ...action.stroke, drawing: drawingFor(action.stroke, next.strokes, next.comments) }
      const stillOpen = next.comments.some((comment) => comment.id === opened?.id)
      return changed(next, { strokes: [...next.strokes, stroke], opened: stillOpen ? opened : null })
    }
    case 'pin': {
      const next = closed(state)
      return changed(next, { comments: [...next.comments, action.comment], opened: { id: action.comment.id, text: '' } })
    }
    case 'describe': {
      const next = closed(state)
      return { ...next, comments: [...next.comments, action.comment], opened: { id: action.comment.id, text: '' } }
    }
    case 'move': {
      const comments = edit({ x: action.x, y: action.y })
      return state.moving === id ? { ...state, comments } : changed(state, { comments, moving: id })
    }
    case 'settle':
      return { ...state, moving: null }
    case 'open': {
      if (state.opened?.id === id) return state
      const next = closed(state)
      return { ...next, opened: { id, text: next.comments.find((comment) => comment.id === id)?.text ?? '' } }
    }
    case 'write':
      return { ...state, comments: edit({ text: action.text }) }
    case 'close':
      return state.opened?.id === id ? closed(state) : state
    case 'remove': {
      const { drawing } = state.comments.find((comment) => comment.id === id)
      return changed(state, {
        strokes: drawing ? state.strokes.filter((stroke) => stroke.drawing !== drawing) : state.strokes,
        comments: state.comments.filter((comment) => comment.id !== id),
        opened: null,
      })
    }
    case 'clear':
      return changed(state, { strokes: [], comments: [], opened: null })
    case 'undo':
      return undone(state)
    default:
      return state
  }
}

export const useMarkup = ({ strokes, comments }) => useReducer(reducer, { strokes, comments, history: [], opened: null, moving: null })
