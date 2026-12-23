import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import type { DesktopApi, PhoneState } from '../../shared/types'
import { Button, Problem } from '../ui'
import { Row, useCall } from './settings-dialog'
import { Toggle } from './toggle'

export function PhonePanel({ desktop, phone, enabled }: { desktop: DesktopApi; phone: PhoneState; enabled: boolean }) {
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
      {(error || phone.error) && <Problem className="mt-4">{error ?? phone.error}</Problem>}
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
  const [address, ...others] = phone.addresses.map((host) => `http://${host}:${phone.port}/mobile`)
  const [code, setCode] = useState<string>()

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
        Each PIN pairs one phone. If Windows asks about the firewall, allow private networks. Traffic on your Wi-Fi isn’t
        encrypted, so leave this off on public networks.
      </p>
    </section>
  )
}
