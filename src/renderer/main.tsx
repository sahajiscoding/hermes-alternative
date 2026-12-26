import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { desktopClient } from './client'
import './index.css'

const ChatApp = lazy(() => import('./chat/chat-app'))
const PhoneApp = lazy(() => import('./phone/phone-app'))
const LandingPage = lazy(() => import('./landing-page'))
const QuickPrompt = lazy(() => import('./chat/quick-prompt'))
const Snip = lazy(() => import('./chat/snip'))

// One bundle, three places: the desktop window, a paired phone at /mobile, and the website.
const client = window.hermes && desktopClient(window.hermes)
const onPhone = !client && window.location.pathname.startsWith('/mobile')
if (client || onPhone) document.documentElement.dataset.surface = 'app'

// 1.0.x also kept API keys here, as plain text.
localStorage.removeItem('hermes_byok_vault')

const quick = new URLSearchParams(window.location.search).has('quick')
const snip = new URLSearchParams(window.location.search).has('snip')
const chatId = new URLSearchParams(window.location.search).get('chat')

function Root() {
  if (snip && client) return <Snip />
  if (quick && client) return <QuickPrompt />
  if (chatId && client) return <ChatApp client={client} startConversationId={chatId} />
  if (client) return <ChatApp client={client} />
  if (onPhone) return <PhoneApp />
  return <LandingPage />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense>
      <Root />
    </Suspense>
  </StrictMode>,
)
