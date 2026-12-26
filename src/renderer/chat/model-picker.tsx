import { useEffect, useId, useMemo, useState } from 'react'
import { Popover } from 'radix-ui'
import { Check, ChevronDown, Search } from 'lucide-react'
import type { ModelRef, ProviderState } from '../../shared/types'
import { modelName, sameModel } from '../lib/models'
import { cn } from '../lib/utils'
import { Button, popupClass } from '../ui'

interface Props {
  providers: ProviderState[]
  value: ModelRef | null
  onChange: (model: ModelRef) => void
  onRefresh?: (provider: ProviderState) => void
  onManage?: () => void
  /** Bump this to pop the picker open (the `/model` command). */
  openSignal?: number
}

export function ModelPicker({ providers, value, onChange, onRefresh, onManage, openSignal }: Props) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (openSignal) setOpen(true)
  }, [openSignal])
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={pickerClass}>
          <span className="truncate">{value ? modelName(value, providers) : 'Choose a model'}</span>
          <ChevronDown className="size-3.5 shrink-0" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={8} collisionPadding={12} className={cn(popupClass, 'w-80 max-w-[calc(100vw-1.5rem)]')}>
          <ModelList
            providers={providers}
            value={value}
            onRefresh={onRefresh}
            onManage={
              onManage &&
              (() => {
                setOpen(false)
                onManage()
              })
            }
            onChange={(model) => {
              onChange(model)
              setOpen(false)
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export const pickerClass =
  'flex h-8 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-sm text-muted transition-colors hover:bg-hover hover:text-ink data-[state=open]:bg-hover data-[state=open]:text-ink pointer-coarse:h-10'

function ModelList({ providers, value, onChange, onRefresh, onManage }: Props) {
  const listId = useId()
  const [query, setQuery] = useState('')
  const connected = providers.filter((provider) => provider.connected)

  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return connected.flatMap((provider) =>
      provider.models
        .filter((model) => {
          const text = `${provider.name} ${model.name} ${model.id}`.toLowerCase()
          return words.every((word) => text.includes(word))
        })
        .map((model) => ({ provider, model, ref: { provider: provider.id, id: model.id } })),
    )
  }, [providers, query])

  const [active, setActive] = useState(() => Math.max(0, matches.findIndex(({ ref }) => sameModel(ref, value))))
  const optionId = (index: number) => `${listId}-${index}`
  const move = (index: number) => {
    const next = (index + matches.length) % matches.length
    setActive(next)
    document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <>
      <div className="flex items-center gap-2 border-b border-line px-3">
        <Search className="size-4 text-muted" />
        <input
          role="combobox"
          aria-label="Search models"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={matches[active] ? optionId(active) : undefined}
          placeholder="Search models"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
          }}
          onKeyDown={(event) => {
            if (matches.length === 0) return
            if (event.key === 'ArrowDown') move(active + 1)
            else if (event.key === 'ArrowUp') move(active - 1)
            else if (event.key === 'Enter') onChange(matches[active].ref)
            else return
            event.preventDefault()
          }}
          className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none pointer-coarse:text-base"
        />
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label="Models"
        ref={(list) => {
          list?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' })
        }}
        className="max-h-[min(20rem,50dvh)] overflow-y-auto p-1.5"
      >
        {matches.map(({ provider, model, ref }, index) => (
          <div key={`${provider.id}/${model.id}`} role="presentation">
            {provider !== matches[index - 1]?.provider && (
              <p className="px-2.5 pt-2 pb-1 text-xs text-muted">{provider.name}</p>
            )}
            <div
              id={optionId(index)}
              role="option"
              aria-selected={sameModel(ref, value)}
              data-active={index === active || undefined}
              onClick={() => onChange(ref)}
              onPointerMove={() => setActive(index)}
              title={model.id}
              className={cn('flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm pointer-coarse:py-2.5', index === active && 'bg-hover')}
            >
              <span className="min-w-0 flex-1 truncate">{model.name}</span>
              {sameModel(ref, value) && <Check className="size-4 shrink-0 text-blue" />}
            </div>
          </div>
        ))}
        {matches.length === 0 && connected.some(({ models }) => models.length > 0) && (
          <p className="px-2.5 py-3 text-sm text-muted">No model matches “{query}”.</p>
        )}
        {connected
          .filter((provider) => provider.error)
          .map((provider) => (
            <div key={provider.id} className="m-1 rounded-md border border-red/40 p-2.5 text-sm">
              <p>
                {provider.name}: {provider.error}
              </p>
              {onRefresh && (
                <Button className="mt-2 h-8" onClick={() => onRefresh(provider)}>
                  Load models again
                </Button>
              )}
            </div>
          ))}
      </div>
      {onManage && (
        <div className="border-t border-line p-1.5">
          <button type="button" onClick={onManage} className="w-full rounded-md px-2.5 py-1.5 text-left text-sm text-muted hover:bg-hover hover:text-ink">
            Manage providers
          </button>
        </div>
      )}
    </>
  )
}
