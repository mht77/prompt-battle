import { useSyncExternalStore } from 'react'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const listeners = new Set()

// Vite's dev server only knows this page by its file name, so the id goes in the query there.
const usesQuery = () => window.location.pathname.endsWith('studio.html')

export const NEW = 'new'
export const isLocalKey = (key) => key.startsWith('local-')
export const isConversationKey = (key) => key !== NEW && !isLocalKey(key)

export function getRouteKey() {
  const { pathname, search } = window.location
  const id = usesQuery()
    ? new URLSearchParams(search).get('c')
    : pathname.match(/^\/c\/([^/]+)\/?$/)?.[1]
  if (id && UUID.test(id)) return id.toLowerCase()
  return window.history.state?.local ?? NEW
}

export function hrefFor(key) {
  const path = usesQuery() ? window.location.pathname : '/'
  if (!isConversationKey(key)) return path
  return usesQuery() ? `${path}?c=${key}` : `/c/${key}`
}

export function navigate(key, { replace = false } = {}) {
  if (key === getRouteKey()) return
  const state = isLocalKey(key) ? { local: key } : null
  window.history[replace ? 'replaceState' : 'pushState'](state, '', hrefFor(key))
  listeners.forEach((listener) => listener())
}

function subscribe(listener) {
  listeners.add(listener)
  window.addEventListener('popstate', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('popstate', listener)
  }
}

export const useRouteKey = () => useSyncExternalStore(subscribe, getRouteKey)
