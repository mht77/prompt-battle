import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'

export function useMediaQuery(query) {
  const subscribe = useCallback((listener) => {
    const media = window.matchMedia(query)
    media.addEventListener('change', listener)
    return () => media.removeEventListener('change', listener)
  }, [query])
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches)
}

export const useIsNarrow = () => useMediaQuery('(max-width: 859px)')
export const useIsTouch = () => useMediaQuery('(hover: none) and (pointer: coarse)')

export function useNow(active) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

const KEYBOARD_MIN = 120
const isTyping = () => document.activeElement?.matches('input, textarea') ?? false

// Browsers either resize the page for the on-screen keyboard or slide it underneath, so compare
// the visible height with the last one seen at this width without a keyboard.
export function useKeyboardInset() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const root = document.documentElement
    const touch = window.matchMedia('(any-pointer: coarse)')
    const fullHeights = new Map()
    let open = false

    const update = () => {
      if (Math.abs(viewport.scale - 1) > 0.01) return
      const { width, height } = viewport
      const typing = isTyping()
      const known = fullHeights.get(width) ?? Math.max(height, root.clientHeight)
      const full = typing || open ? Math.max(known, height) : height
      fullHeights.set(width, full)
      open = touch.matches && (typing || open) && full - height > KEYBOARD_MIN

      if (open) {
        root.style.setProperty('--app-height', `${height}px`)
        root.style.setProperty('--app-top', `${viewport.offsetTop}px`)
        root.style.setProperty('--full-height', `${full}px`)
        root.dataset.keyboard = 'open'
      } else {
        for (const name of ['--app-height', '--app-top', '--full-height']) root.style.removeProperty(name)
        delete root.dataset.keyboard
      }
    }

    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])
}
