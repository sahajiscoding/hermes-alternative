import { Folder, FolderOpen, X, Zap } from 'lucide-react'
import { cn } from '../lib/utils'
import { IconButton } from '../ui'
import { pickerClass } from './model-picker'

interface Props {
  /** The folder this chat works in, or null when it is an ordinary chat. */
  folder: string | null
  /** False on phones, which can never reach the files on the PC. */
  available: boolean
  /** Changes and commands run without asking. Shown so it is never a surprise. */
  autoApprove?: boolean
  busy?: boolean
  onPick: () => void
  onClear: () => void
}

/** The chip that says which folder the model may work in. */
export function WorkspacePicker({ folder, available, autoApprove, busy, onPick, onClear }: Props) {
  if (!available) return null
  return (
    <div className="flex min-w-0 items-center">
      <button
        type="button"
        onClick={onPick}
        disabled={busy}
        title={folder ?? 'Choose a folder the model may read and change'}
        className={cn(pickerClass, 'shrink-0', folder && 'pr-1')}
      >
        {folder ? <FolderOpen className="size-3.5 shrink-0 text-blue" /> : <Folder className="size-3.5 shrink-0" />}
        <span className="max-w-32 truncate max-sm:hidden">{folder ? nameOf(folder) : 'Folder'}</span>
      </button>
      {folder && autoApprove && (
        <span
          className="ml-1 flex shrink-0 items-center gap-1 rounded-full bg-blue/10 px-2 py-1 text-xs font-medium text-blue"
          title="Auto-approve is on: file changes and commands run without asking. Turn it off in Settings → General."
        >
          <Zap className="size-3.5" />
          Auto
        </span>
      )}
      {folder && (
        <IconButton label="Stop using this folder" onClick={onClear} disabled={busy} className="size-7">
          <X />
        </IconButton>
      )}
    </div>
  )
}

/** Windows paths and POSIX paths both end in the folder's own name. */
export function nameOf(folder: string): string {
  return folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || folder
}
