import { cn } from '../lib/utils'

/** The mark beside each reply. It beats while the reply is being written. */
export function Wing({ beating, className }: { beating?: boolean; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 22 20" className={cn('w-5 shrink-0', beating && 'wing-beating', className)}>
      <path fill="var(--color-blue)" d="M0 0h22l-4 5.2H0z" />
      <path fill="var(--color-ink)" d="M0 7.4h16.2l-4 5.2H0z" />
      <path fill="var(--color-red)" d="M0 14.8h10.6l-4 5.2H0z" />
    </svg>
  )
}
