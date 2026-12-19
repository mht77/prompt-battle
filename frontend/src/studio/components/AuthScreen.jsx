import { useState } from 'react'
import * as api from '../api'
import { logIn } from '../actions/session'
import set from '../assets/studio-set.svg'
import { useStore } from '../store'
import Brand from './Brand'
import Field from './Field'
import ThemeSwitch from './ThemeSwitch'

const EMAIL = /^\S+@\S+\.\S+$/

function checkDetails({ username, email, password }, signingUp) {
  const fields = {}
  if (!username.trim()) fields.username = ['Enter your username.']
  if (signingUp && !email.trim()) fields.email = ['Enter your email.']
  else if (signingUp && !EMAIL.test(email.trim())) fields.email = ['Enter a full email address, like name@example.com.']
  if (!password) fields.password = ['Enter your password.']
  return fields
}

const focusFirst = (form, fields) => form.elements[Object.keys(fields)[0]]?.focus()

function Waiting({ username, onBack }) {
  return (
    <div className="auth-form" role="status">
      <h1>Waiting for approval</h1>
      <p>
        Your account <strong>{username}</strong> is ready, but the owner has to approve it before you can log in.
      </p>
      <p>Give them a nudge, then come back and log in with the same password.</p>
      <button type="button" className="button" onClick={onBack}>Back to log in</button>
    </div>
  )
}

export default function AuthScreen() {
  const expired = useStore((state) => state.session.expired)
  const [view, setView] = useState('login')
  const [details, setDetails] = useState({ username: '', email: '', password: '' })
  const [problem, setProblem] = useState({ message: null, fields: {} })
  const [working, setWorking] = useState(false)
  const signingUp = view === 'signup'

  const change = (event) => {
    const { name, value } = event.target
    setDetails((current) => ({ ...current, [name]: value }))
  }

  const show = (next) => {
    setView(next)
    setProblem({ message: null, fields: {} })
  }

  const submit = async (event) => {
    event.preventDefault()
    const form = event.currentTarget
    const fields = checkDetails(details, signingUp)
    if (Object.keys(fields).length) {
      setProblem({ message: null, fields })
      focusFirst(form, fields)
      return
    }
    setWorking(true)
    setProblem({ message: null, fields: {} })
    const username = details.username.trim()
    try {
      if (signingUp) {
        await api.signUp({ username, email: details.email.trim(), password: details.password })
        show('waiting')
        setDetails((current) => ({ ...current, password: '' }))
      } else {
        await logIn({ username, password: details.password })
      }
    } catch (error) {
      if (error.code === 'pending') show('waiting')
      else {
        setProblem({ message: Object.keys(error.fields).length ? null : error.message, fields: error.fields })
        focusFirst(form, error.fields)
      }
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="auth">
      <div className="auth-art"><img src={set} alt="" /></div>
      <main className="auth-main">
        <div className="auth-top"><Brand /><ThemeSwitch /></div>
        {view === 'waiting' ? (
          <Waiting username={details.username.trim()} onBack={() => show('login')} />
        ) : (
          <form className="auth-form" onSubmit={submit} noValidate>
            <h1>{signingUp ? 'Sign up' : 'Log in'}</h1>
            {expired && !signingUp && <p>You were logged out. Log in again to carry on. Your prompt is still here.</p>}
            {signingUp && <p>City Friends Studio is private. After you sign up, the owner approves your account.</p>}
            <Field
              label="Username" name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck="false"
              value={details.username} onChange={change} errors={problem.fields.username}
            />
            {signingUp && (
              <Field
                label="Email" name="email" type="email" autoComplete="email"
                value={details.email} onChange={change} errors={problem.fields.email}
              />
            )}
            <Field
              key={view} label="Password" name="password" type="password" autoComplete={signingUp ? 'new-password' : 'current-password'}
              value={details.password} onChange={change} errors={problem.fields.password}
            />
            {problem.message && <p className="form-error" role="alert">{problem.message}</p>}
            <button type="submit" className="button button-primary" disabled={working}>
              {working ? 'One moment…' : signingUp ? 'Sign up' : 'Log in'}
            </button>
            <p className="auth-switch">
              {signingUp ? 'Already have an account?' : 'No account yet?'}{' '}
              <button type="button" className="text-button" onClick={() => show(signingUp ? 'login' : 'signup')}>
                {signingUp ? 'Log in' : 'Sign up'}
              </button>
            </p>
          </form>
        )}
      </main>
    </div>
  )
}
