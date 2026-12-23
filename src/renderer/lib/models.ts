import type { ChatMode, ModelRef, ProviderState } from '../../shared/types'

export const MODES: { id: ChatMode; name: string; summary: string }[] = [
  { id: 'standard', name: 'Standard', summary: 'Plain answers, no extra rules.' },
  { id: 'larp', name: 'Anti-slop', summary: 'Design and copy rules that keep generated pages from looking generated.' },
  { id: '67', name: 'Six angles', summary: 'Weighs six perspectives, then gives one answer and shows what it kept.' },
  { id: 'crash-out', name: 'Crash-out', summary: 'Tries to break your code or plan and reports what actually fails.' },
]

export const modeName = (mode: ChatMode) => MODES.find(({ id }) => id === mode)?.name ?? mode

export function modelName(ref: ModelRef, providers: ProviderState[]): string {
  const provider = providers.find(({ id }) => id === ref.provider)
  return provider?.models.find(({ id }) => id === ref.id)?.name ?? ref.id
}

export const sameModel = (a: ModelRef | null, b: ModelRef | null) => a?.provider === b?.provider && a?.id === b?.id
