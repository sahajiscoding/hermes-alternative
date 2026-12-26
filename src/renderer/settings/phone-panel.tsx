import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import type { DesktopApi, PhoneState } from '../../shared/types'
import { useCopy } from '../lib/copy'
import { Button, Problem } from '../ui'
import { Row, useCall } from './settings-dialog'
import { Toggle } from './toggle'

export function PhonePanel({ desktop, phone, enabled, approvals }: { desktop: DesktopApi; phone: PhoneState; enabled: boolean; approvals: boolean }) {
  const { busy, error, call } = useCall()
  return (
    <>
      <Row title="Chat from your phone" detail="Opens your chats in the phone’s browser while both are on the same Wi-Fi.">
        <Toggle
          label="Chat from your phone"
          checked={enabled}
          disabled={busy}
          onChange={(phoneAccess) => void call(() => desktop.updateSettings({ phoneAccess }))}
        />
      </Row>
      <Row
        title="Let paired phones approve changes"
        detail="Answer a waiting “may I change this file / run this command?” prompt from your phone instead of coming back to the PC. The difference is shown first, as always."
      >
        <Toggle
          label="Let paired phones approve changes"
          checked={approvals}
          disabled={busy}
          onChange={(phoneApprovals) => void call(() => desktop.updateSettings({ phoneApprovals }))}
        />
      </Row>
      {(error || phone.error) && <Problem className="mt-4">{error ?? phone.error}</Problem>}
      {phone.running && (
        <section className="border-b border-line py-4 text-sm">
          <h3 className="font-medium">Wi-Fi API for scripts and other apps</h3>
          <p className="mt-1 max-w-md leading-relaxed text-muted">
            Pair once with the PIN above — <span className="font-mono">POST /api/pair</span> — then send that token as a
            Bearer header. The same token works here and on your phone:
          </p>
          <pre className="mt-2 max-w-md overflow-x-auto rounded-lg border border-line bg-surface p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">{`GET  /api/v1/health
GET  /api/v1/conversations
POST /api/v1/conversations           {"text": "…"}
POST /api/v1/conversations/:id/messages
POST /api/v1/conversations/:id/stop
POST /api/v1/conversations/:id/approvals/:stepId   {"approve": true}`}</pre>
          <p className="mt-2 max-w-md leading-relaxed text-muted">
            Handy for a desktop widget, a home-automation button, or another assistant driving Hermes. Chat only —
            keys, settings and files stay out of reach, and approvals follow the toggle above.
          </p>
        </section>
      )}
      <section className="border-b border-line py-4 text-sm">
        <h3 className="font-medium">Drive Hermes from the Sesori app</h3>
        <p className="mt-1 max-w-md leading-relaxed text-muted">
          The Sesori phone app can steer real coding sessions on this PC. Point its bridge at Hermes once, and pick
          Hermes there instead of another agent:
        </p>
        <pre className="mt-2 max-w-md overflow-x-auto rounded-lg border border-line bg-surface p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">{`sesori-bridge --hermes-bin "%LOCALAPPDATA%\\Programs\\Hermes Alternative\\Hermes Alternative.exe"`}</pre>
        <p className="mt-2 max-w-md leading-relaxed text-muted">
          The bridge starts Hermes in its <span className="font-mono">acp</span> mode, so a session from your phone
          works in the folder you open there, with the same model, tools and checkpoints — and every file change or
          command still waits for a yes, shown on the phone first. Nothing here needs to be on: the connection is
          the bridge’s, not this server’s.
        </p>
      </section>
      {phone.running && <Pairing phone={phone} onNewPin={() => void call(() => desktop.newPin())} />}
      {phone.devices.length > 0 && (
        <section className="py-4">
          <h3 className="font-medium">Paired phones</h3>
          <ul className="mt-1 divide-y divide-line">
            {phone.devices.map((device) => (
              <li key={device.id} className="flex items-center justify-between gap-4 py-2.5 text-sm">
                <div>
                  <p>{device.name}</p>
                  <p className="text-muted">Last used {new Date(device.lastSeen).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</p>
                </div>
                <Button className="h-8" onClick={() => void call(() => desktop.removeDevice(device.id))}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function Pairing({ phone, onNewPin }: { phone: PhoneState; onNewPin: () => void }) {
  const addresses = phone.addresses.map((host) => `http://${host}:${phone.port}/mobile`)
  // A PC with Wi-Fi, Ethernet and a VPN has several addresses and only some of
  // them reach the phone, so the one in the code is a choice, not a guess.
  const [chosen, setChosen] = useState(0)
  const address = addresses[chosen] ?? addresses[0]
  const others = addresses.filter((entry) => entry !== address)
  const [code, setCode] = useState<string>()
  const [copied, copy] = useCopy()

  useEffect(() => {
    if (!address) return setCode(undefined)
    let current = true
    // The PIN goes in the fragment, which browsers never send over the network.
    void QRCode.toDataURL(`${address}#${phone.pin}`, { margin: 1, width: 352 }).then((url) => current && setCode(url))
    return () => {
      current = false
    }
  }, [address, phone.pin])

  if (!address) {
    return <Problem className="mt-4">This PC isn’t connected to a network, so a phone can’t reach it yet.</Problem>
  }
  return (
    <section className="border-b border-line py-4">
      <div className="flex flex-wrap gap-5">
        {code && <img src={code} alt="QR code that opens Hermes on your phone" className="size-44 rounded-lg bg-white" />}
        <div className="min-w-52 flex-1 space-y-3 text-sm">
          <p>Scan this with your phone’s camera. You can also open this address and type the PIN:</p>
          <p className="font-mono break-all select-all">{address}</p>
          <div className="flex flex-wrap gap-2">
            <Button className="h-8" onClick={() => copy(address)}>
              {copied ? 'Copied' : 'Copy link'}
            </Button>
            {others.map((entry) => (
              <Button
                key={entry}
                className="h-8"
                onClick={() => setChosen(addresses.indexOf(entry))}
                title={`Use ${entry} for the code instead`}
              >
                {`Try ${new URL(entry).host}`}
              </Button>
            ))}
          </div>
          <p className="flex items-center gap-3">
            <span className="font-mono text-2xl tracking-widest select-all">{phone.pin}</span>
            <Button className="h-8" onClick={onNewPin}>
              New PIN
            </Button>
          </p>
          {others.length > 0 && <p className="text-muted">If that doesn’t load, try {others.join(' or ')}.</p>}
        </div>
      </div>
      <p className="mt-4 text-sm leading-relaxed text-muted">
        Each PIN pairs one phone. If Windows asks about the firewall, allow private networks — if the page won’t open at
        all, that is almost always what’s blocking it. Traffic on your Wi-Fi isn’t encrypted, so leave this off on public
        networks.
      </p>
      <p className="mt-3 text-sm leading-relaxed text-muted">
        The phone page is plain HTTP, and browsers only allow push notifications and dictation on HTTPS. While the phone
        page is open, replies, approvals and everything else still arrive instantly over the connection; with the tab
        closed, only the PC itself can notify you.
      </p>
    </section>
  )
}
