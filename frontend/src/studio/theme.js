const KEY = 'studio.theme'

export const THEMES = ['system', 'light', 'dark']

export function loadTheme() {
  try {
    const saved = localStorage.getItem(KEY)
    return THEMES.includes(saved) ? saved : 'system'
  } catch {
    return 'system'
  }
}

export function chooseTheme(theme) {
  // Defined in studio.html, which needs it before the first paint.
  window.applyTheme(theme)
  try {
    localStorage.setItem(KEY, theme)
  } catch {
    // Private browsing can refuse storage; the choice still applies until reload.
  }
}
