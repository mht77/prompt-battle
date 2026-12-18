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

// iOS Safari slides the page under the keyboard instead of resizing it.
export function useKeyboardInset() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const root = document.documentElement
    const update = () => {
      const covered = root.clientHeight - viewport.height
      if (covered > 80 && Math.abs(viewport.scale - 1) < 0.01) {
        root.style.setProperty('--app-height', `${viewport.height}px`)
        root.style.setProperty('--app-top', `${viewport.offsetTop}px`)
        root.dataset.keyboard = 'open'
      } else {
        root.style.removeProperty('--app-height')
        root.style.removeProperty('--app-top')
        delete root.dataset.keyboard
      }
    }
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])
}
