import { useLayoutEffect, useRef } from 'react'

export default function Dialog({ className, label, onClose, children, ...rest }) {
  const ref = useRef(null)

  // A layout effect closes the dialog before it leaves the page, which is what hands focus back.
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={label}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        onClose()
      }}
      // Android's back button can close a dialog without asking first.
      onClose={({ target, currentTarget: dialog }) => {
        if (target !== dialog || dialog.open || !dialog.isConnected) return
        dialog.showModal()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      {...rest}
    >
      {children}
    </dialog>
  )
}
