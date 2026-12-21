export class ApiError extends Error {
  constructor({ status = 0, code, message, fields = {} }) {
    super(message)
    this.status = status
    this.code = code
    this.fields = fields
  }
}

let onUnauthenticated = () => {}

export function setUnauthenticatedHandler(handler) {
  onUnauthenticated = handler
}

function csrfToken() {
  const match = document.cookie.match(/(?:^|; )csrftoken=([^;]*)/)
  return match ? decodeURIComponent(match[1]) : ''
}

async function send(method, path, body) {
  const headers = { Accept: 'application/json' }
  if (method !== 'GET') headers['X-CSRFToken'] = csrfToken()
  const isForm = body instanceof FormData
  if (body && !isForm) headers['Content-Type'] = 'application/json'

  let response = null
  let data = null
  try {
    response = await fetch(path, { method, headers, body: isForm ? body : body && JSON.stringify(body), credentials: 'same-origin' })
    if (response.status === 204) return null
    data = await response.json()
  } catch {
    // No connection, or a body that isn't our JSON; both are sorted out below.
  }

  const status = response?.status ?? 0
  if (response?.ok && data) return data
  if (data?.error?.code) throw new ApiError({ status, ...data.error })
  if (status >= 400 && status < 500) {
    throw new ApiError({ status, code: 'unexpected', message: 'Something went wrong. Reload the page and try again.' })
  }
  // A gateway error says nothing about whether the server finished the work, same as a dropped connection.
  throw new ApiError({ status, code: 'network', message: "Can't reach City Friends Studio. Check your connection and try again." })
}

async function request(method, path, body) {
  try {
    return await send(method, path, body)
  } catch (error) {
    if (error.code === 'csrf') {
      await send('GET', '/api/me')
      return send(method, path, body)
    }
    if (error.code === 'unauthenticated') onUnauthenticated()
    throw error
  }
}

export const getMe = () => request('GET', '/api/me')
export const signUp = (details) => request('POST', '/api/signup', details)
export const logIn = (details) => request('POST', '/api/login', details)
export const logOut = () => request('POST', '/api/logout')

export const listConversations = () => request('GET', '/api/conversations')
export const getConversation = (id) => request('GET', `/api/conversations/${id}`)
export const renameConversation = (id, title) => request('PATCH', `/api/conversations/${id}`, { title })
export const deleteConversation = (id) => request('DELETE', `/api/conversations/${id}`)

function withPhotos(data, photos, markup) {
  if (photos.length === 0 && !markup) return data
  const form = new FormData()
  form.append('data', JSON.stringify(data))
  for (const photo of photos) form.append('photos', photo, 'photo.jpg')
  if (markup) form.append('markup', markup, 'markup.jpg')
  return form
}

export const getGeneration = (id) => request('GET', `/api/generations/${id}`)
export const retryGeneration = (sourceId, id, photos) => request('POST', `/api/generations/${sourceId}/retry`, withPhotos({ id }, photos))
export const createGeneration = (details, photos, markup) => request('POST', '/api/generations', withPhotos(details, photos, markup))
