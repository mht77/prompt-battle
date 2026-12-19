import { chooseLanguage, leaveLanguage, pauseForLanguage } from '../actions/dictation'
import { OTHER_LANGUAGES, OWN_LANGUAGES } from '../languages'
import Icon from './Icon'

const LABELS = { starting: 'Starting', listening: 'Listening', choosing: 'Paused' }

const options = (languages) => languages.map(({ tag, name }) => <option key={tag} value={tag}>{name}</option>)

export default function ListeningBar({ conversationKey, phase, language }) {
  return (
    <div className={`listening ${phase === 'listening' ? 'is-live' : ''}`}>
      <span className="listening-label">{LABELS[phase]}</span>
      <div className="listening-choice">
        <select
          aria-label="Spoken language"
          value={language}
          onPointerDown={pauseForLanguage}
          onKeyDown={({ key }) => {
            if (key !== 'Tab' && key !== 'Shift') pauseForLanguage()
          }}
          onBlur={leaveLanguage}
          onChange={(event) => chooseLanguage(conversationKey, event.target.value)}
        >
          {OWN_LANGUAGES.length > 0 && <optgroup label="Your languages">{options(OWN_LANGUAGES)}</optgroup>}
          <optgroup label="All languages">{options(OTHER_LANGUAGES)}</optgroup>
        </select>
        <Icon name="down" />
      </div>
    </div>
  )
}
