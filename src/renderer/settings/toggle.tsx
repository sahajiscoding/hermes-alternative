import { Switch } from 'radix-ui'

export function Toggle({ label, checked, disabled, onChange }: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <Switch.Root
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onChange}
      className="h-6 w-10 shrink-0 rounded-full border border-line bg-hover p-0.5 transition-colors data-[state=checked]:border-blue data-[state=checked]:bg-blue"
    >
      <Switch.Thumb className="block size-4.5 rounded-full bg-muted transition-transform data-[state=checked]:translate-x-4 data-[state=checked]:bg-on-blue" />
    </Switch.Root>
  )
}
