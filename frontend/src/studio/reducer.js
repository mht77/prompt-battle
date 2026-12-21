import { NEW, isLocalKey } from './router'

const emptyData = {
  list: 'loading',
  conversations: {},
  generations: {},
  threads: {},
  aliases: {},
  drafts: {},
  usage: null,
  toast: null,
  announcement: '',
}

export const initialState = {
  session: { status: 'loading', user: null, config: null, expired: false },
  owner: null,
  ...emptyData,
}

export const EMPTY_DRAFT = { text: '', refs: [], markup: null, notice: null }

export const isDraftEmpty = (draft) => !draft || (!draft.text.trim() && draft.refs.length === 0 && !draft.markup)

const without = (record, key) => {
  const copy = { ...record }
  delete copy[key]
  return copy
}

function dropReferences(drafts, generations, key) {
  return Object.fromEntries(
    Object.entries(drafts).map(([id, draft]) => [
      id,
      { ...draft, refs: draft.refs.filter((ref) => generations[ref.id]?.key !== key) },
    ]),
  )
}

function mergeConversation(state, conversation) {
  const known = state.conversations[conversation.id]
  if (known && known.updated_at > conversation.updated_at) return state.conversations
  return { ...state.conversations, [conversation.id]: conversation }
}

function mergeGeneration(known, incoming, key) {
  // A slow read can still say "pending" after the result has arrived.
  if (['done', 'failed'].includes(known?.status) && incoming.status === 'pending') return known
  return {
    ...incoming,
    key,
    // The server's copies may not be saved yet while the image is being made.
    references: known && incoming.status === 'pending' ? known.references : incoming.references,
    // Photos live only here, in this tab; the server never keeps them.
    sources: known?.sources,
    typed: known?.typed,
    markup: known?.markup,
    startedAt: known?.startedAt ?? Date.parse(incoming.created_at),
    fresh: known?.status === 'pending' ? incoming.status === 'done' : Boolean(known?.fresh),
  }
}

function removeGeneration(state, id) {
  const { key } = state.generations[id]
  const ids = state.threads[key]?.ids.filter((other) => other !== id) ?? []
  const next = { ...state, generations: without(state.generations, id) }
  if (isLocalKey(key) && ids.length === 0) {
    return {
      ...next,
      threads: without(state.threads, key),
      conversations: without(state.conversations, key),
      drafts: without(state.drafts, key),
    }
  }
  return { ...next, threads: { ...state.threads, [key]: { ...state.threads[key], ids } } }
}

function received(state, { conversation, generation, usage }) {
  const known = state.generations[generation.id]
  const from = known?.key ?? conversation.id
  const to = conversation.id
  let { threads, drafts, aliases } = state
  let conversations = mergeConversation(state, conversation)

  if (isLocalKey(from)) {
    threads = { ...without(threads, from), [to]: threads[from] }
    conversations = without(conversations, from)
    aliases = { ...aliases, [from]: to }
    if (drafts[from]) drafts = { ...without(drafts, from), [to]: drafts[from] }
  }

  return {
    ...state,
    threads,
    drafts,
    aliases,
    conversations,
    usage: usage ?? state.usage,
    generations: { ...state.generations, [generation.id]: mergeGeneration(known, generation, to) },
  }
}

function rejected(state, { id, message }) {
  const generation = state.generations[id]
  if (generation.retryOf) return removeGeneration(state, id)

  const { key } = generation
  const target = isLocalKey(key) ? NEW : key
  if (!isDraftEmpty(state.drafts[target]) || !isDraftEmpty(state.drafts[key])) {
    return unsent(state, id, message)
  }
  const next = removeGeneration(state, id)
  const draft = { text: generation.typed, refs: generation.sources, markup: generation.markup, notice: message }
  return { ...next, drafts: { ...next.drafts, [target]: draft } }
}

function unsent(state, id, message) {
  const generation = { ...state.generations[id], status: 'unsent', error: { code: 'unsent', message } }
  return { ...state, generations: { ...state.generations, [id]: generation } }
}

function threadLoaded(state, { conversation, generations }) {
  const { id } = conversation
  const merged = { ...state.generations }
  for (const generation of generations) {
    merged[generation.id] = mergeGeneration(merged[generation.id], generation, id)
  }
  const ids = generations.map((generation) => generation.id)
  const extra = state.threads[id]?.ids.filter((other) => !ids.includes(other)) ?? []
  return {
    ...state,
    conversations: mergeConversation(state, conversation),
    generations: merged,
    threads: { ...state.threads, [id]: { status: 'ready', ids: [...ids, ...extra] } },
  }
}

function listLoaded(state, conversations) {
  const next = {}
  for (const [key, conversation] of Object.entries(state.conversations)) {
    if (isLocalKey(key)) next[key] = conversation
  }
  for (const conversation of conversations) {
    next[conversation.id] = mergeConversation(state, conversation)[conversation.id]
  }
  // Anything created while the list was loading is missing from it.
  for (const generation of Object.values(state.generations)) {
    const known = state.conversations[generation.key]
    if (generation.startedAt && known && !next[generation.key] && generation.status === 'pending') {
      next[generation.key] = known
    }
  }
  return { ...state, list: 'ready', conversations: next }
}

export function reducer(state, action) {
  switch (action.type) {
    case 'session/ready': {
      const { user, config } = action
      const session = { status: user ? 'in' : 'out', user, config, expired: false }
      const changedUser = user && state.owner && state.owner !== user.username
      return {
        ...state,
        ...(changedUser ? emptyData : {}),
        session,
        owner: user ? user.username : state.owner,
        usage: user ? user.usage : null,
      }
    }
    case 'session/failed':
      return { ...state, session: { ...state.session, status: 'failed' } }
    case 'session/expired':
      return { ...state, session: { ...state.session, status: 'out', user: null, expired: true } }
    case 'session/cleared':
      return { ...initialState, session: { ...initialState.session, status: 'out', config: state.session.config } }

    case 'list/loading':
      return state.list === 'ready' ? state : { ...state, list: 'loading' }
    case 'list/loaded':
      return listLoaded(state, action.conversations)
    case 'list/failed':
      return state.list === 'ready' ? state : { ...state, list: 'failed' }

    case 'thread/status': {
      const thread = state.threads[action.key]
      if (thread?.status === 'ready' && action.status !== 'missing') return state
      return {
        ...state,
        threads: { ...state.threads, [action.key]: { ids: thread?.ids ?? [], status: action.status } },
      }
    }
    case 'thread/loaded':
      return threadLoaded(state, action)

    case 'conversation/saved':
      return { ...state, conversations: mergeConversation(state, action.conversation) }
    case 'conversation/removed':
      return {
        ...state,
        conversations: without(state.conversations, action.id),
        threads: without(state.threads, action.id),
        drafts: dropReferences(without(state.drafts, action.id), state.generations, action.id),
        generations: Object.fromEntries(
          Object.entries(state.generations).filter(([, generation]) => generation.key !== action.id),
        ),
      }

    case 'generation/sent': {
      const { generation, conversation } = action
      const { key } = generation
      const thread = state.threads[key] ?? { status: 'ready', ids: [] }
      return {
        ...state,
        conversations: conversation ? { ...state.conversations, [key]: conversation } : state.conversations,
        generations: { ...state.generations, [generation.id]: generation },
        threads: { ...state.threads, [key]: { ...thread, ids: [...thread.ids, generation.id] } },
      }
    }
    case 'generation/received':
      return received(state, action)
    case 'generation/rejected':
      return rejected(state, action)
    case 'generation/unsent':
      return unsent(state, action.id, action.message)
    case 'generation/resent': {
      const generation = { ...state.generations[action.id], status: 'pending', error: null, startedAt: action.startedAt }
      return { ...state, generations: { ...state.generations, [action.id]: generation } }
    }
    case 'generation/removed':
      return removeGeneration(state, action.id)

    case 'draft/changed': {
      const draft = { ...EMPTY_DRAFT, ...state.drafts[action.key], ...action.patch }
      return { ...state, drafts: { ...state.drafts, [action.key]: draft } }
    }
    case 'draft/moved': {
      const draft = state.drafts[action.from]
      if (!draft) return state
      // Marks belong to an image in the chat they were made in.
      const { markup } = draft
      const drafts = { ...without(state.drafts, action.from), [action.to]: { ...draft, markup: null } }
      if (markup) drafts[action.from] = { ...EMPTY_DRAFT, markup }
      return { ...state, drafts }
    }

    case 'usage/updated':
      return { ...state, usage: action.usage }
    case 'toast':
      return { ...state, toast: action.toast }
    case 'announce':
      return { ...state, announcement: action.text }
    default:
      return state
  }
}
