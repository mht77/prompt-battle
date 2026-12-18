import { useLayoutEffect, useRef } from 'react'
import { openConversation } from '../actions/conversations'
import { NEW, navigate } from '../router'
import Turn from './Turn'

export default function Thread({ conversationKey, thread, onView }) {
  const scroller = useRef(null)
  const { generations, status } = thread
  const last = generations.at(-1)
  const tail = last && `${last.id} ${last.status}`

  useLayoutEffect(() => {
    const element = scroller.current
    if (tail) element.scrollTop = element.scrollHeight
  }, [tail])

  return (
    <div className="scroller" ref={scroller}>
      {generations.length > 0 && (
        <ol className="thread" role="list">
          {generations.map((generation, index) => (
            <Turn
              key={generation.id}
              generation={generation}
              previous={generations.slice(0, index).findLast((other) => other.status === 'done')}
              live={generation === thread.latest}
              busy={thread.pending}
              onView={onView}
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
