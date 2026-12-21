import { useSyncExternalStore } from 'react'
import { reducer, initialState } from './reducer'

let state = initialState
const listeners = new Set()

export const getState = () => state

export function dispatch(action) {
  const next = reducer(state, action)
  if (next === state) return
  state = next
  listeners.forEach((listener) => listener())
}

export function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Selectors must return something already in the state, not a new object.
export const useStore = (selector) => useSyncExternalStore(subscribe, () => selector(state))
