import { useState } from 'react'
import { THEMES, chooseTheme, loadTheme } from '../theme'
import Icon from './Icon'

const LABELS = { system: 'System', light: 'Light', dark: 'Dark' }

export default function ThemeSwitch() {
  const [theme, setTheme] = useState(loadTheme)

  const choose = (next) => {
    setTheme(next)
    chooseTheme(next)
  }

  return (
    <fieldset className="theme-switch">
      <legend className="visually-hidden">Theme</legend>
      {THEMES.map((value) => (
        <label key={value} title={LABELS[value]}>
          <input
            type="radio" name="theme" value={value} aria-label={LABELS[value]}
            checked={theme === value} onChange={() => choose(value)}
          />
          <Icon name={value} />
        </label>
      ))}
    </fieldset>
  )
}
