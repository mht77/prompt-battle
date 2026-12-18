import { useState } from 'react'
import { deleteConversation, renameConversation } from '../actions/conversations'
import Dialog from './Dialog'
import Field from './Field'

function useSubmit(action, onClose) {
  const [working, setWorking] = useState(false)
  const [error, setError] = useState(null)
  const submit = async (event) => {
    event.preventDefault()
    setWorking(true)
    setError(null)
    try {
      await action()
      onClose()
    } catch (problem) {
      setError(problem.message)
      setWorking(false)
    }
  }
  return { working, error, submit }
}

export function RenameDialog({ conversation, onClose }) {
  const [title, setTitle] = useState(conversation.title)
  const { working, error, submit } = useSubmit(() => renameConversation(conversation.id, title.trim()), onClose)
  return (
    <Dialog className="small-dialog" label="Rename chat" onClose={onClose}>
      <form onSubmit={submit}>
        <h2>Rename chat</h2>
        <Field
          label="Name" value={title} autoFocus onFocus={(event) => event.target.select()}
          onChange={(event) => setTitle(event.target.value)} errors={error ? [error] : []}
        />
        <div className="dialog-actions">
          <button type="button" className="button button-plain" onClick={onClose}>Cancel</button>
          <button type="submit" className="button button-primary" disabled={working || !title.trim()}>Rename</button>
        </div>
      </form>
    </Dialog>
  )
}

export function DeleteDialog({ conversation, onClose }) {
  const { working, error, submit } = useSubmit(() => deleteConversation(conversation.id), onClose)
  return (
    <Dialog className="small-dialog" label="Delete chat" onClose={onClose}>
      <form onSubmit={submit}>
        <h2>Delete this chat?</h2>
        <p>“{conversation.title}” and all its images will be gone for good.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="button button-plain" autoFocus onClick={onClose}>Cancel</button>
          <button type="submit" className="button button-danger" disabled={working}>Delete</button>
        </div>
      </form>
    </Dialog>
  )
}
