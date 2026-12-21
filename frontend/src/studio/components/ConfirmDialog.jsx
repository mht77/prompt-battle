import Dialog from './Dialog'

export default function ConfirmDialog({ title, text, cancel, confirm, onConfirm, onClose }) {
  return (
    <Dialog className="small-dialog" label={title} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          onConfirm()
        }}
      >
        <h2>{title}</h2>
        <p>{text}</p>
        <div className="dialog-actions">
          <button type="button" className="button button-plain" autoFocus onClick={onClose}>{cancel}</button>
          <button type="submit" className="button button-danger">{confirm}</button>
        </div>
      </form>
    </Dialog>
  )
}
