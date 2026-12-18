const KEY = 'studio.settings'

export function loadSettings() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) ?? {}
  } catch {
    return {}
  }
}

// The owner can switch models, so a remembered choice may no longer be offered.
export function validSettings({ size, aspectRatio }, config) {
  return {
    size: config.sizes.includes(size) ? size : config.default_size,
    aspectRatio: config.aspect_ratios.includes(aspectRatio) ? aspectRatio : config.aspect_ratios[0],
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings))
  } catch {
    // Private browsing can refuse storage; the choice still applies until reload.
  }
}
