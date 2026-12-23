import type { ComponentProps, ReactNode } from 'react'
import { Dialog, DropdownMenu } from 'radix-ui'
import { X } from 'lucide-react'
import { cn } from './lib/utils'

const BUTTON = {
  primary: 'bg-blue text-on-blue hover:brightness-110',
  plain: 'border border-line bg-raised hover:bg-hover',
  quiet: 'text-muted hover:bg-hover hover:text-ink',
  danger: 'border border-red/50 text-red hover:bg-red/10',
}

export function Button({ kind = 'plain', className, ...props }: ComponentProps<'button'> & { kind?: keyof typeof BUTTON }) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-medium transition-colors disabled:opacity-50',
        BUTTON[kind],
        className,
      )}
      {...props}
    />
  )
}

/** A button that only shows an icon, so it always needs a label. */
export function IconButton({ label, className, ...props }: ComponentProps<'button'> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        'inline-grid size-8 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink disabled:opacity-40 pointer-coarse:size-10 [&_svg]:size-4',
        className,
      )}
      {...props}
    />
  )
}

export const fieldClass =
  'w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm placeholder:text-muted pointer-coarse:text-base'

/** A keyboard shortcut, shown while its control is pointed at. */
export const Shortcut = ({ children }: { children: string }) => (
  <kbd aria-hidden className="ml-auto shrink-0 font-sans text-xs text-muted opacity-0 transition-opacity group-hover:opacity-100 pointer-coarse:hidden">
    {children}
  </kbd>
)

/** The moving airmail edge. Shown while something is on its way. */
export const Stripe = ({ className }: { className?: string }) => (
  <div aria-hidden className={cn('airmail h-1 animate-stripe', className)} />
)

export function Problem({ children, onDismiss, className }: { children: ReactNode; onDismiss?: () => void; className?: string }) {
  return (
    <div role="alert" className={cn('flex items-start gap-2 rounded-lg border border-red/40 bg-red/8 px-3 py-2 text-sm', className)}>
      <div className="min-w-0 flex-1 whitespace-pre-line wrap-anywhere">{children}</div>
      {onDismiss && (
        <button type="button" aria-label="Dismiss" onClick={onDismiss} className="mt-0.5 text-muted hover:text-ink">
          <X className="size-4" />
        </button>
      )}
    </div>
  )
}

export function Modal({
  title,
  description,
  open,
  onClose,
  className,
  children,
}: {
  title: string
  description?: string
  open: boolean
  onClose: () => void
  className?: string
  children: ReactNode
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="no-drag fixed inset-0 z-40 animate-fade bg-[#050811]/60" />
        <Dialog.Content
          {...(!description && { 'aria-describedby': undefined })}
          className={cn(
            'no-drag fixed inset-0 z-50 m-auto h-fit max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] animate-rise overflow-y-auto rounded-2xl border border-line bg-surface p-5 shadow-2xl outline-none',
            className,
          )}
        >
          <div className="flex items-center justify-between gap-4">
            <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton label="Close" className="-mr-2">
                <X />
              </IconButton>
            </Dialog.Close>
          </div>
          {description && <Dialog.Description className="mt-1 text-sm text-muted">{description}</Dialog.Description>}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function Confirm({
  title,
  description,
  action,
  open,
  onConfirm,
  onClose,
}: {
  title: string
  description: string
  action: string
  open: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <Modal title={title} description={description} open={open} onClose={onClose} className="max-w-md">
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button
          kind="danger"
          onClick={() => {
            onConfirm()
            onClose()
          }}
        >
          {action}
        </Button>
      </div>
    </Modal>
  )
}

export const popupClass =
  'no-drag z-50 animate-pop rounded-xl border border-line bg-raised shadow-xl shadow-black/15 outline-none'

export function MenuItem({ className, ...props }: ComponentProps<typeof DropdownMenu.Item>) {
  return (
    <DropdownMenu.Item
      className={cn(
        'flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm outline-none data-highlighted:bg-hover pointer-coarse:py-2.5 [&_svg]:size-4 [&_svg]:text-muted',
        className,
      )}
      {...props}
    />
  )
}
