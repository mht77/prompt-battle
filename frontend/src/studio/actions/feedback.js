import { dispatch, getState } from '../store'

let timer

export function showToast(text, action = null) {
  clearTimeout(timer)
  dispatch({ type: 'toast', toast: { text, action } })
  timer = setTimeout(hideToast, action ? 8000 : 4000)
}

export function hideToast() {
  if (getState().toast) dispatch({ type: 'toast', toast: null })
}

export const announce = (text) => dispatch({ type: 'announce', text })
