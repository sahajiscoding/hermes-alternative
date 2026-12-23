import type { ChatMode, ModelRef, ProviderState } from '../../shared/types'

export const MODES: { id: ChatMode; name: string; summary: string; placeholder: string }[] = [
  { id: 'standard', name: 'Standard', summary: 'Plain answers, no extra rules.', placeholder: 'Write a message' },
  {
    id: 'larp',
    name: 'Anti-slop',
    summary: 'Design and copy rules that avoid the generated look.',
    placeholder: 'Describe the page or text you want',
  },
  {
    id: '67',
    name: 'Six angles',
    summary: 'Six viewpoints weighed into one answer.',
    placeholder: 'Describe the problem or decision',
  },
  {
    id: 'crash-out',
    name: 'Crash-out',
    summary: 'Tries to break your code or plan.',
    placeholder: 'Paste the code or plan to break',
  },
]

export const modeInfo = (mode: ChatMode) => MODES.find(({ id }) => id === mode) ?? MODES[0]

export function modelName(ref: ModelRef, providers: ProviderState[]): string {
  const provider = providers.find(({ id }) => id === ref.provider)
  return provider?.models.find(({ id }) => id === ref.id)?.name ?? ref.id
}

export const sameModel = (a: ModelRef | null, b: ModelRef | null) => a?.provider === b?.provider && a?.id === b?.id
