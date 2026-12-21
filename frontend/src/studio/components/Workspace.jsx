import { useEffect, useState } from 'react'
import { openConversation } from '../actions/conversations'
import { finishDictation } from '../actions/dictation'
import { draftOf, reuseAsReference } from '../actions/drafts'
import { retry } from '../actions/generations'
import { attachMarkup, markupOf } from '../actions/markup'
import { refreshUsage } from '../actions/session'
import { useIsNarrow } from '../hooks'
import { NO_SHAPES } from '../markup'
import { NEW, isLocalKey, navigate, useRouteKey } from '../router'
import { useStore } from '../store'
import { useThread } from '../useThread'
import Composer from './Composer'
import ConfirmDialog from './ConfirmDialog'
import Dialog from './Dialog'
import EmptyState from './EmptyState'
import Icon from './Icon'
import MarkupEditor from './MarkupEditor'
import Sidebar from './Sidebar'
import Thread from './Thread'
import Toast from './Toast'
import Viewer from './Viewer'

function useCurrentKey() {
  const routeKey = useRouteKey()
  const alias = useStore((state) => state.aliases[routeKey])
  const known = useStore((state) => Boolean(state.threads[routeKey]))

  useEffect(() => {
    if (alias) navigate(alias, { replace: true })
  }, [alias])

  if (alias) return alias
  return isLocalKey(routeKey) && !known ? NEW : routeKey
}

function useFreshUsage() {
  useEffect(() => {
    let last = Date.now()
    const refresh = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 30000) return
      last = Date.now()
      refreshUsage()
    }
    const timer = setInterval(refresh, 5 * 60000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
}

export default function Workspace() {
  const key = useCurrentKey()
  const thread = useThread(key)
  const narrow = useIsNarrow()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [viewing, setViewing] = useState(null)
  const [marking, setMarking] = useState(null)
  const [replacing, setReplacing] = useState(null)
  const marked = useStore((state) => state.generations[marking])
  const announcement = useStore((state) => state.announcement)
  const maxComments = useStore((state) => state.session.config.max_comments)
  const title = useStore((state) => state.conversations[key]?.title)
  useFreshUsage()

  useEffect(() => {
    openConversation(key)
  }, [key])

  const images = thread.generations.filter(({ status }) => status === 'done')
  const viewed = images.some(({ id }) => id === viewing)
  const closeDrawer = () => setDrawerOpen(false)

  const markUp = ({ id, key: conversation }) => {
    finishDictation()
    setViewing(null)
    if (draftOf(conversation).markup && !markupOf({ id, key: conversation })) setReplacing(id)
    else setMarking(id)
  }

  return (
    <div className="workspace">
      {!narrow && <aside className="sidebar"><Sidebar current={key} /></aside>}
      {narrow && drawerOpen && (
        <Dialog className="drawer" label="Chats" onClose={closeDrawer}>
          <Sidebar current={key} onNavigate={closeDrawer} onClose={closeDrawer} />
        </Dialog>
      )}

      <main className="stage">
        {narrow && (
          <header className="topbar">
            <button type="button" className="icon-button" aria-label="Show chats" onClick={() => setDrawerOpen(true)}>
              <Icon name="menu" />
            </button>
            <p className="topbar-title">{title ?? 'New chat'}</p>
            <button type="button" className="icon-button" aria-label="New chat" disabled={key === NEW} onClick={() => navigate(NEW)}>
              <Icon name="plus" />
            </button>
          </header>
        )}
        {key === NEW
          ? <EmptyState />
          : <Thread key={key} conversationKey={key} thread={thread} onView={setViewing} onMarkUp={markUp} />}
        {!viewed && <Toast />}
        {thread.status !== 'missing' && <Composer key={`composer-${key}`} conversationKey={key} thread={thread} onMarkUp={markUp} />}
      </main>

      {viewed && (
        <Viewer
          images={images}
          current={viewing}
          busy={thread.pending}
          onChange={setViewing}
          onClose={() => setViewing(null)}
          onRetry={(generation) => {
            setViewing(null)
            retry(generation)
          }}
          onReuse={(generation) => {
            setViewing(null)
            reuseAsReference(generation)
          }}
          onMarkUp={markUp}
        />
      )}
      {replacing && (
        <ConfirmDialog
          title="Replace your marks?" text="You already marked another image and haven’t sent it. Its marks go once you’re done with this one."
          cancel="Keep them" confirm="Mark up this one"
          onConfirm={() => {
            setReplacing(null)
            setMarking(replacing)
          }}
          onClose={() => setReplacing(null)}
        />
      )}
      {marked && (
        <MarkupEditor
          key={marking}
          image={marked}
          shapes={markupOf(marked) ?? NO_SHAPES}
          maxComments={maxComments}
          onDone={async (shapes, picture) => {
            await attachMarkup(marked, shapes, picture)
            setMarking(null)
          }}
          onClose={() => setMarking(null)}
        />
      )}
      <p className="visually-hidden" aria-live="polite">{announcement}</p>
    </div>
  )
}
