import { useKeyboardInset } from './hooks'
import { start } from './actions/session'
import { useStore } from './store'
import AuthScreen from './components/AuthScreen'
import Workspace from './components/Workspace'

export default function Studio() {
  const status = useStore((state) => state.session.status)
  useKeyboardInset()

  if (status === 'in') return <Workspace />
  if (status === 'out') return <AuthScreen />
  if (status === 'failed') {
    return (
      <main className="notice-page">
        <h1>City Friends Studio didn’t load</h1>
        <p>Check your connection, then try again.</p>
        <button type="button" className="button button-primary" onClick={start}>Try again</button>
      </main>
    )
  }
  return <main className="notice-page" aria-busy="true"><p className="delayed">Opening City Friends Studio…</p></main>
}
