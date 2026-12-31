/** Mount the local React renderer before Electron reveals the welcome window. */
import '@deepseek-ai/dsh-client-ui-theme/src/styles/design-platform.css'
import '@deepseek-ai/dsh-client-ui-theme/src/styles/gradient-shadow-text.css'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Welcome } from './WelcomePage.tsx'
import { EnterprisePage } from './EnterpriseWelcome.tsx'
import type { EnterpriseWelcome, WelcomeApi } from '../welcome-api.ts'

declare global {
  interface Window {
    dshWelcome: WelcomeApi | EnterpriseWelcome
  }
}

const container = document.getElementById('root')
if (container === null) throw new Error('desktop welcome: missing React root')
const root = createRoot(container)
const api = window.dshWelcome
flushSync(() => {
  root.render('enterprise' in api ? <EnterprisePage api={api} /> : <Welcome api={api} />)
})
window.addEventListener('pagehide', () => { root.unmount() }, { once: true })
