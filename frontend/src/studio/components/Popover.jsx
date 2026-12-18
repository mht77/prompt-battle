import { useEffect, useId, useRef, useState } from 'react'

const GAP = 8

function place(trigger, panel, placement) {
  const rect = trigger.getBoundingClientRect()
  const { clientHeight } = document.documentElement
  const { style } = panel
  const above = placement === 'above' || rect.bottom > clientHeight - 140
  style.top = above ? 'auto' : `${rect.bottom + GAP}px`
  style.bottom = above ? `${clientHeight - rect.top + GAP}px` : 'auto'
  style.setProperty('--x', `${rect.left}px`)
  style.setProperty('--room', `${above ? rect.top - GAP * 2 : clientHeight - rect.bottom - GAP * 2}px`)
}

export default function Popover({ button, buttonClass, buttonLabel, label, placement = 'below', className = '', children }) {
  const id = useId()
  const trigger = useRef(null)
  const panel = useRef(null)
  const [open, setOpen] = useState(false)

  // Opening it closes the keyboard, which moves the button.
  useEffect(() => {
    if (!open) return
    const follow = () => place(trigger.current, panel.current, placement)
    follow()
    const targets = [window, window.visualViewport].filter(Boolean)
    targets.forEach((target) => target.addEventListener('resize', follow))
    return () => targets.forEach((target) => target.removeEventListener('resize', follow))
  }, [open, placement])

  return (
    <>
      <button ref={trigger} type="button" className={buttonClass} aria-label={buttonLabel} aria-expanded={open} popoverTarget={id}>
        {button}
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        role="group"
        aria-label={label}
        className={`popover ${className}`}
        onBeforeToggle={(event) => {
          if (event.newState !== 'open') return
          if (document.documentElement.dataset.keyboard) document.activeElement.blur()
          place(trigger.current, panel.current, placement)
        }}
        onClick={(event) => {
          if (event.target.closest('button')) panel.current.hidePopover()
        }}
        onToggle={(event) => setOpen(event.newState === 'open')}
      >
        {children}
      </div>
    </>
  )
}
