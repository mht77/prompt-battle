import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/base.css'
import './styles/auth.css'
import './styles/layout.css'
import './styles/thread.css'
import './styles/composer.css'
import './styles/dialogs.css'
import './styles/markup.css'
import Studio from './Studio'
import { start } from './actions/session'

start()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Studio />
  </StrictMode>,
)
