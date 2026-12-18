import * as api from '../api'
import { NEW, navigate } from '../router'
import { dispatch, getState } from '../store'
import { loadConversations } from './conversations'
import { resumeWatching, stopWatching } from './generations'

function enter(me) {
  const { owner } = getState()
  if (me.user && owner && owner !== me.user.username) {
    stopWatching()
    navigate(NEW, { replace: true })
  }
  dispatch({ type: 'session/ready', user: me.user, config: me.config })
  if (!me.user) return
  loadConversations()
  resumeWatching()
}

export async function start() {
  try {
    enter(await api.getMe())
  } catch {
    dispatch({ type: 'session/failed' })
  }
}

export async function logIn(details) {
  enter(await api.logIn(details))
}

export async function logOut() {
  await api.logOut()
  stopWatching()
  navigate(NEW)
  dispatch({ type: 'session/cleared' })
}

export async function refreshUsage() {
  const { session } = getState()
  if (session.status !== 'in') return
  try {
    const me = await api.getMe()
    if (getState().session.status !== 'in') return
    if (me.user) dispatch({ type: 'session/ready', user: me.user, config: me.config })
    else expire()
  } catch {
    // The next refresh or request will report it.
  }
}

export function expire() {
  if (getState().session.status !== 'in') return
  stopWatching()
  dispatch({ type: 'session/expired' })
}

api.setUnauthenticatedHandler(expire)
