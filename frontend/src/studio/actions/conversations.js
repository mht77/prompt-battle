import * as api from '../api'
import { NEW, getRouteKey, isConversationKey, navigate } from '../router'
import { dispatch, getState } from '../store'
import { watch } from './generations'

const sameUser = (owner) => getState().session.status === 'in' && getState().owner === owner

export async function loadConversations() {
  const { owner } = getState()
  dispatch({ type: 'list/loading' })
  try {
    const { conversations } = await api.listConversations()
    if (sameUser(owner)) dispatch({ type: 'list/loaded', conversations })
  } catch {
    if (sameUser(owner)) dispatch({ type: 'list/failed' })
  }
}

export async function openConversation(key) {
  if (!isConversationKey(key)) return
  const { owner } = getState()
  dispatch({ type: 'thread/status', key, status: 'loading' })
  try {
    const thread = await api.getConversation(key)
    if (!sameUser(owner)) return
    dispatch({ type: 'thread/loaded', ...thread })
    thread.generations.filter(({ status }) => status === 'pending').forEach(({ id }) => watch(id))
  } catch (error) {
    if (!sameUser(owner)) return
    dispatch({ type: 'thread/status', key, status: error.code === 'not_found' ? 'missing' : 'failed' })
  }
}

export async function renameConversation(id, title) {
  const { conversation } = await api.renameConversation(id, title)
  dispatch({ type: 'conversation/saved', conversation })
}

export async function deleteConversation(id) {
  try {
    await api.deleteConversation(id)
  } catch (error) {
    if (error.code !== 'not_found') throw error
  }
  if (getRouteKey() === id) navigate(NEW, { replace: true })
  dispatch({ type: 'conversation/removed', id })
}
