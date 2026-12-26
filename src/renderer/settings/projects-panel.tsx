import { useState } from 'react'
import { FolderOpen, Plus, Trash2, X } from 'lucide-react'
import type { ConversationSummary, DesktopApi, ModelRef, Project, ProviderState, Settings } from '../../shared/types'
import { modelName } from '../lib/models'
import { Button, Problem, fieldClass } from '../ui'
import { Row, useCall } from './settings-dialog'

export function ProjectsPanel({
  desktop,
  settings,
  providers,
  conversations,
}: {
  desktop: DesktopApi
  settings: Settings
  providers: ProviderState[]
  conversations: ConversationSummary[]
}) {
  const { busy, error, call } = useCall()
  const projects = settings.projects ?? []
  const [draft, setDraft] = useState<Project | 'new' | null>(null)
  const countFor = (id: string) => conversations.filter((chat) => chat.projectId === id).length

  const save = (project: Project) => void call(async () => {
    await desktop.saveProject(project)
    setDraft(null)
  })
  const remove = (id: string) =>
    void call(async () => {
      await desktop.deleteProject(id)
      setDraft(null)
    })

  return (
    <>
      <Row
        title="Projects"
        detail="Group chats under a project. Joining one hands the chat the project's folder, its standing instructions ride along in every reply, and new chats can start with its model."
      >
        <Button
          className="h-8 shrink-0"
          disabled={busy || draft !== null}
          onClick={() =>
            setDraft({
              id: crypto.randomUUID(),
              name: '',
              folder: null,
              model: null,
              instructions: '',
              createdAt: Date.now(),
            })
          }
        >
          <Plus className="size-4" /> New project
        </Button>
      </Row>

      {draft === 'new' ? null : draft ? (
        <ProjectEditor
          key={draft.id}
          project={draft}
          providers={providers}
          busy={busy}
          isNew={!projects.some((entry) => entry.id === draft.id)}
          onSave={save}
          onDelete={projects.some((entry) => entry.id === draft.id) ? () => remove(draft.id) : undefined}
          onCancel={() => setDraft(null)}
          onPickFolder={async () => (await desktop.pickFolder()) ?? undefined}
        />
      ) : projects.length === 0 ? (
        <p className="py-4 text-sm text-muted">No projects yet. Create one, then move chats into it from each chat's menu.</p>
      ) : (
        <div className="py-1">
          {projects.map((project) => (
            <div key={project.id} className="flex items-center gap-3 border-b border-line py-2.5 last:border-0">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{project.name}</p>
                <p className="truncate text-xs text-muted">
                  {[
                    project.folder ?? 'No folder',
                    project.model ? modelName(project.model, providers) : "Chat’s model",
                    `${countFor(project.id)} chat${countFor(project.id) === 1 ? '' : 's'}`,
                  ].join(' · ')}
                </p>
              </div>
              <Button className="h-8 shrink-0" disabled={busy} onClick={() => setDraft(project)}>
                Edit
              </Button>
            </div>
          ))}
        </div>
      )}
      {error && <Problem>{error}</Problem>}
    </>
  )
}

function ProjectEditor({
  project,
  providers,
  busy,
  isNew,
  onSave,
  onDelete,
  onCancel,
  onPickFolder,
}: {
  project: Project
  providers: ProviderState[]
  busy: boolean
  isNew: boolean
  onSave: (project: Project) => void
  onDelete?: () => void
  onCancel: () => void
  onPickFolder: () => Promise<string | undefined>
}) {
  const [name, setName] = useState(project.name)
  const [folder, setFolder] = useState<string | null>(project.folder)
  const [model, setModel] = useState<ModelRef | null>(project.model)
  const [instructions, setInstructions] = useState(project.instructions)

  const modelValue = model ? `${model.provider}:${model.id}` : ''
  const chooseModel = (value: string) => {
    if (!value) return setModel(null)
    const at = value.indexOf(':')
    setModel({ provider: value.slice(0, at) as ModelRef['provider'], id: value.slice(at + 1) })
  }

  return (
    <div className="space-y-3 rounded-xl border border-line p-3">
      <input
        autoFocus
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="Project name — e.g. Billing service"
        aria-label="Project name"
        className={fieldClass}
      />
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm" title={folder ?? undefined}>
          <FolderOpen className="mr-1.5 inline size-4 text-muted" />
          {folder ?? <span className="text-muted">No folder — chats keep their own</span>}
        </p>
        {folder && (
          <Button className="h-8 shrink-0" onClick={() => setFolder(null)} aria-label="Clear folder">
            <X className="size-4" />
          </Button>
        )}
        <Button
          className="h-8 shrink-0"
          disabled={busy}
          onClick={() =>
            void onPickFolder().then((picked) => {
              if (picked) setFolder(picked)
            })
          }
        >
          {folder ? 'Change folder' : 'Pick folder'}
        </Button>
      </div>
      <select value={modelValue} onChange={(event) => chooseModel(event.target.value)} aria-label="Default model" className={fieldClass}>
        <option value="">Model: whatever the chat picks</option>
        {providers.flatMap((provider) =>
          provider.models.map((entry) => (
            <option key={`${provider.id}:${entry.id}`} value={`${provider.id}:${entry.id}`}>
              {provider.name} · {entry.name}
            </option>
          )),
        )}
      </select>
      <textarea
        value={instructions}
        onChange={(event) => setInstructions(event.target.value)}
        placeholder="Standing instructions for every chat in this project — conventions, where things live, what to avoid…"
        aria-label="Project instructions"
        rows={3}
        className={`${fieldClass} w-full resize-y`}
      />
      <div className="flex items-center gap-2">
        <Button
          kind="primary"
          className="h-8"
          disabled={busy || !name.trim()}
          onClick={() => onSave({ ...project, name: name.trim(), folder, model, instructions: instructions.trim() })}
        >
          {isNew ? 'Create project' : 'Save project'}
        </Button>
        <Button className="h-8" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        {onDelete && (
          <Button kind="danger" className="ml-auto h-8" disabled={busy} onClick={onDelete}>
            <Trash2 className="size-4" /> Delete
          </Button>
        )}
      </div>
    </div>
  )
}
