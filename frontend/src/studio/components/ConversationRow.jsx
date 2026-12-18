import { hrefFor, isLocalKey } from '../router'
import Icon from './Icon'
import Popover from './Popover'

export default function ConversationRow({ conversation, active, working, onOpen, onRename, onDelete }) {
  const { id, title, thumbnail_url: thumbnail } = conversation
  return (
    <li className={active ? 'chat is-active' : 'chat'}>
      <a href={hrefFor(id)} aria-current={active ? 'page' : undefined} onClick={(event) => onOpen(event, id)}>
        {thumbnail ? <img src={thumbnail} alt="" loading="lazy" /> : <span className="chat-blank" />}
        <span className="chat-text">
          <span className="chat-title" dir="auto">{title}</span>
          {working && <span className="quiet">Making an image…</span>}
        </span>
      </a>
      {!isLocalKey(id) && (
        <Popover button={<Icon name="more" />} buttonClass="icon-button chat-more" buttonLabel={`Options for ${title}`} label="Chat options" className="menu">
          <button type="button" onClick={() => onRename(conversation)}><Icon name="rename" />Rename</button>
          <button type="button" className="is-danger" onClick={() => onDelete(conversation)}><Icon name="remove" />Delete</button>
        </Popover>
      )}
    </li>
  )
}
