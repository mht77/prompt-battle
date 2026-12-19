import { useSyncExternalStore } from 'react'
import { languageName, loadLanguage, saveLanguage } from '../languages'
import { getState } from '../store'
import { draftOf, setDraftNotice, setDraftText } from './drafts'
import { announce } from './feedback'

const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition

// WebKit offers recognition to home screen apps as well, but it doesn’t work there.
export const canDictate = Boolean(Recognition) && !navigator.standalone

const UNSPACED = /^(zh|ja|th|lo|km|my)-/

const NOTICES = {
  'not-allowed': () => 'Allow the microphone for this site in your browser to dictate.',
  'audio-capture': () => 'No microphone was found.',
  network: () => 'Dictation couldn’t connect. Try again, or use another browser.',
  'language-not-supported': (language) => `This browser can’t dictate in ${languageName(language)}. Choose another language.`,
  // Safari also says this when speech recognition is refused or switched off in the settings.
  'service-not-allowed': () => 'This browser can’t use speech recognition. Check your device’s settings, or use the microphone on your keyboard.',
}

const listeners = new Set()
let state = { phase: 'off', key: null, language: loadLanguage() }
let session = null

function update(patch) {
  state = { ...state, ...patch }
  listeners.forEach((listener) => listener())
}

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// A new chat gets its real id while someone may still be talking.
const currentKey = (key) => getState().aliases[key] ?? key

export function useDictation(key) {
  const { phase, language, key: spoken } = useSyncExternalStore(subscribe, () => state)
  return { language, phase: spoken && currentKey(spoken) === key ? phase : 'off' }
}

function turnOff() {
  if (state.phase === 'listening') announce('Dictation stopped')
  if (state.phase !== 'off') update({ phase: 'off', key: null })
}

export function cancelDictation() {
  const ending = session
  session = null
  ending?.recognition.abort()
  turnOff()
}

// The last words can still arrive after this.
export function finishDictation() {
  if (state.phase === 'starting') {
    cancelDictation()
    return
  }
  session?.recognition.stop()
  turnOff()
}

function compose(base, results, language) {
  const space = UNSPACED.test(language) ? '' : ' '
  const spoken = Array.from(results, ([best]) => best.transcript.trim()).filter(Boolean).join(space)
  return base + (spoken && base && !/\s$/.test(base) ? space : '') + spoken
}

export function startDictation(key) {
  cancelDictation()
  const { language } = state
  const recognition = new Recognition()
  const base = draftOf(key).text
  const mine = { recognition, text: base }

  recognition.lang = language
  recognition.interimResults = true
  // Chrome on Android repeats words in continuous mode, so phones and tablets stop at a pause.
  recognition.continuous = !window.matchMedia('(hover: none) and (pointer: coarse)').matches

  recognition.onstart = () => {
    if (session !== mine || state.phase !== 'starting') return
    update({ phase: 'listening' })
    announce('Listening')
  }
  recognition.onresult = ({ results }) => {
    if (session !== mine) return
    const target = currentKey(key)
    if (draftOf(target).text !== mine.text) {
      cancelDictation()
      return
    }
    mine.text = compose(base, results, language)
    setDraftText(target, mine.text)
  }
  recognition.onerror = ({ error }) => {
    if (session !== mine) return
    cancelDictation()
    if (NOTICES[error]) setDraftNotice(currentKey(key), NOTICES[error](language))
  }
  recognition.onend = () => {
    if (session !== mine) return
    session = null
    turnOff()
  }

  session = mine
  setDraftNotice(key, null)
  update({ phase: 'starting', key })
  recognition.start()
}

// Otherwise a silence would end dictation and take the language list away while it is open.
export function pauseForLanguage() {
  if (state.phase === 'off' || state.phase === 'choosing') return
  const { key } = state
  cancelDictation()
  update({ phase: 'choosing', key })
}

export function leaveLanguage() {
  if (state.phase === 'choosing') turnOff()
}

export function chooseLanguage(key, language) {
  saveLanguage(language)
  update({ language })
  startDictation(key)
}

export function leaveDictation(key) {
  if (state.key === key && !getState().aliases[key]) cancelDictation()
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') cancelDictation()
})
