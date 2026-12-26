import { useEffect, useState } from 'react'
import icon from '../assets/icon.svg'
import ChatApp from '../chat/chat-app'
import { Button, Problem, fieldClass } from '../ui'
import { PhoneConnection, pair, type PhoneStatus } from './phone-client'

const TOKEN = 'hermes-token'

export default function PhoneApp() {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN))
  const [removed, setRemoved] = useState(false)

  if (!token) {
    return (
      <Pairing
        removed={removed}
        onPaired={(next) => {
          localStorage.setItem(TOKEN, next)
          setToken(next)
        }}
      />
    )
  }
  const forget = () => {
    localStorage.removeItem(TOKEN)
    setToken(null)
  }
  return (
    <Connected
      key={token}
      token={token}
      onForget={forget}
      onUnpaired={() => {
        setRemoved(true)
        forget()
      }}
    />
  )
}

function Connected({ token, onForget, onUnpaired }: { token: string; onForget: () => void; onUnpaired: () => void }) {
  const [status, setStatus] = useState<PhoneStatus>('connecting')
  const [connection, setConnection] = useState<PhoneConnection | null>(null)
  const [seen, setSeen] = useState(false)

  useEffect(() => {
    const next = new PhoneConnection(token, (value) => {
      setStatus(value)
      if (value === 'online') setSeen(true)
    })
    setConnection(next)
    next.open()
    return () => next.close()
  }, [token])

  useEffect(() => {
    if (status === 'unpaired') onUnpaired()
  }, [status, onUnpaired])

  // Push: ping this phone even when the tab is closed (permission asked by tap, below).
  const [pushReady, setPushReady] = useState(false)
  useEffect(() => {
    if (status !== 'online') return
    void subscribePush(token).then(setPushReady)
  }, [status, token])

  if (!connection || !seen) {
    return (
      <div className="grid h-dvh place-items-center p-6 text-center text-muted">
        <p role="status">
          {status === 'offline' ? 'Your PC isn’t reachable. Check that Hermes is open and both devices are on the same Wi-Fi.' : 'Connecting to your PC…'}
        </p>
      </div>
    )
  }
  return (
    <>
      <ChatApp
        client={connection.client}
        online={status === 'online'}
        phoneFooter={
          <Button kind="quiet" className="w-full justify-start px-3" onClick={onForget}>
            Disconnect this phone
          </Button>
        }
      />
      {!pushReady && pushSupported() && (
        <Button
          kind="primary"
          className="fixed inset-x-0 bottom-24 z-40 mx-auto w-fit shadow-xl"
          onClick={() => void Notification.requestPermission().then(() => void subscribePush(token).then(setPushReady))}
        >
          Turn on notifications
        </Button>
      )}
    </>
  )
}

function Pairing({ removed, onPaired }: { removed: boolean; onPaired: (token: string) => void }) {
  // The QR code carries the PIN, so scanning it only leaves one tap.
  const [pin, setPin] = useState(() => location.hash.slice(1).replace(/\D/g, '').slice(0, 6))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (location.hash) history.replaceState(null, '', location.pathname)
  }, [])

  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center p-6">
      <img src={icon} alt="" className="size-14" />
      <h1 className="mt-5 text-2xl font-semibold">Pair with your PC</h1>
      <p className="mt-2 leading-relaxed text-muted">
        {removed ? 'This phone was removed on your PC. ' : ''}In Hermes on your PC, open Settings, then Phone, and type the PIN shown there.
      </p>
      <form
        className="mt-6 space-y-3"
        onSubmit={async (event) => {
          event.preventDefault()
          setBusy(true)
          setError(null)
          try {
            onPaired(await pair(pin))
          } catch (reason) {
            setError((reason as Error).message)
            setBusy(false)
          }
        }}
      >
        <input
          aria-label="PIN"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          value={pin}
          onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))}
          placeholder="000000"
          className={`${fieldClass} h-14 text-center font-mono text-2xl tracking-[0.3em]`}
        />
        {error && <Problem>{error}</Problem>}
        <Button kind="primary" type="submit" disabled={pin.length !== 6 || busy} className="h-12 w-full text-base">
          {busy ? 'Pairing…' : 'Pair this phone'}
        </Button>
      </form>
    </main>
  )
}

/** True where this browser can be pushed to at all. */
function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

/**
 * Subscribes this browser to Web Push with the PC, when permission is already
 * granted. Resolves true when the PC has our subscription.
 */
async function subscribePush(token: string): Promise<boolean> {
  if (!pushSupported() || Notification.permission !== 'granted') return false
  try {
    const keyResponse = await fetch('/api/v1/push/public-key', { headers: { authorization: `Bearer ${token}` } })
    if (!keyResponse.ok) return false
    const { publicKey } = (await keyResponse.json()) as { publicKey?: string }
    if (!publicKey) return false
    const registration = await navigator.serviceWorker.register('/sw.js')
    let subscription = await registration.pushManager.getSubscription()
    subscription ??= await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    })
    const response = await fetch('/api/v1/push/subscribe', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ subscription: subscription.toJSON() }),
    })
    return response.ok
  } catch {
    return false
  }
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4)
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}
