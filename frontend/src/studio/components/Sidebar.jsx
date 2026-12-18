import { useState } from 'react'
import { loadConversations } from '../actions/conversations'
import { logOut } from '../actions/session'
import { showToast } from '../actions/feedback'
import { NEW, hrefFor, navigate } from '../router'
import { useStore } from '../store'
import Brand from './Brand'
import { DeleteDialog, RenameDialog } from './ChatDialogs'
import ConversationRow from './ConversationRow'
import Icon from './Icon'
import ThemeSwitch from './ThemeSwitch'

const leaveToBrowser = (event) => event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0

function Account() {
  const user = useStore((state) => state.session.user)

  const leave = async () => {
    try {
      await logOut()
    } catch (error) {
      if (error.code !== 'unauthenticated') showToast('Couldn’t log out. Check your connection and try again.')
    }
  }

  return (
    <footer className="account">
      <p className="account-name">{user.username}</p>
      <button type="button" className="text-button" onClick={leave}>Log out</button>
    </footer>
  )
}

export default function Sidebar({ current, onNavigate = () => {}, onClose }) {
  const list = useStore((state) => state.list)
  const conversations = useStore((state) => state.conversations)
  const generations = useStore((state) => state.generations)
  const [renaming, setRenaming] = useState(null)
  const [deleting, setDeleting] = useState(null)

  const sorted = Object.values(conversations).sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  const working = new Set(
    Object.values(generations).filter(({ status }) => status === 'pending').map(({ key }) => key),
  )

  const go = (event, key) => {
    if (leaveToBrowser(event)) return
    event.preventDefault()
    navigate(key)
    onNavigate()
  }

  return (
    <>
      <header className="sidebar-head">
        <Brand />
        {onClose && (
          <button type="button" className="icon-button" aria-label="Close chats" onClick={onClose}><Icon name="close" /></button>
        )}
      </header>
      <a className="new-chat" href={hrefFor(NEW)} aria-current={current === NEW ? 'page' : undefined} onClick={(event) => go(event, NEW)}>
        <Icon name="plus" />New chat
      </a>
      <nav className="chats" aria-label="Chats">
        {sorted.length > 0 && (
          <ul role="list">
            {sorted.map((conversation) => (
              <ConversationRow
                key={conversation.id}
                conversation={conversation}
                active={conversation.id === current}
                working={working.has(conversation.id)}
                onOpen={go}
                onRename={setRenaming}
                onDelete={setDeleting}
              />
            ))}
          </ul>
        )}
        {list === 'ready' && sorted.length === 0 && <p className="quiet chats-note">Your chats will show up here.</p>}
        {list === 'failed' && (
          <p className="quiet chats-note">
            Your chats didn’t load.{' '}
            <button type="button" className="text-button" onClick={loadConversations}>Try again</button>
          </p>
        )}
      </nav>
      <div className="appearance"><span aria-hidden="true">Theme</span><ThemeSwitch /></div>
      <Account />
      {renaming && <RenameDialog conversation={renaming} onClose={() => setRenaming(null)} />}
      {deleting && <DeleteDialog conversation={deleting} onClose={() => setDeleting(null)} />}
    </>
  )
}
