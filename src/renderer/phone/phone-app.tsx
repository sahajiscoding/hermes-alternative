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
    <ChatApp
      client={connection.client}
      online={status === 'online'}
      phoneFooter={
        <Button kind="quiet" className="w-full justify-start px-3" onClick={onForget}>
          Disconnect this phone
        </Button>
      }
    />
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
