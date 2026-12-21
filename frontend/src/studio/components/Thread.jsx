import { useEffect, useLayoutEffect, useRef } from 'react'
import { openConversation } from '../actions/conversations'
import { NEW, navigate } from '../router'
import { useStore } from '../store'
import Turn from './Turn'

function editedImage(generations, index) {
  const markup = generations[index].references.find((ref) => ref.is_markup)
  return generations.find(({ id }) => id === markup?.source_id)
    ?? generations.slice(0, index).findLast((other) => other.status === 'done')
}

export default function Thread({ conversationKey, thread, onView, onMarkUp }) {
  const scroller = useRef(null)
  const { generations, status } = thread
  const nextEdits = useStore((state) => state.drafts[conversationKey]?.markup?.image.id) ?? thread.latest?.id
  const last = generations.at(-1)
  const tail = last && `${last.id} ${last.status}`

  useLayoutEffect(() => {
    const element = scroller.current
    if (tail) element.scrollTop = element.scrollHeight
  }, [tail])

  // Opening the keyboard shrinks this, and the newest turn should stay in view.
  useEffect(() => {
    const element = scroller.current
    const below = () => element.scrollHeight - element.clientHeight - element.scrollTop
    let hidden = below()
    const remember = () => { hidden = below() }
    const observer = new ResizeObserver(() => {
      element.scrollTop = element.scrollHeight - element.clientHeight - hidden
    })
    element.addEventListener('scroll', remember, { passive: true })
    observer.observe(element)
    return () => {
      element.removeEventListener('scroll', remember)
      observer.disconnect()
    }
  }, [])

  return (
    <div className="scroller" ref={scroller}>
      {generations.length > 0 && (
        <ol className="thread" role="list">
          {generations.map((generation, index) => (
            <Turn
              key={generation.id}
              generation={generation}
              previous={editedImage(generations, index)}
              live={generation.id === nextEdits}
              busy={thread.pending}
              onView={onView}
              onMarkUp={onMarkUp}
            />
          ))}
        </ol>
      )}
      {generations.length === 0 && status === 'loading' && <p className="thread-note delayed">Opening chat…</p>}
      {generations.length === 0 && status === 'ready' && <p className="thread-note">Nothing here yet. Describe a picture below.</p>}
      {status === 'failed' && (
        <div className="thread-note">
          <p>This chat didn’t load. Check your connection.</p>
          <button type="button" className="button" onClick={() => openConversation(conversationKey)}>Try again</button>
        </div>
      )}
      {status === 'missing' && (
        <div className="thread-note">
          <p>This chat doesn’t exist, or it was deleted.</p>
          <button type="button" className="button" onClick={() => navigate(NEW)}>Start a new chat</button>
        </div>
      )}
    </div>
  )
}
