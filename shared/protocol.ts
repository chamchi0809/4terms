export interface DirectoryEntry {
  name: string
  /** Workspace-relative, '/'-separated. */
  path: string
  isDirectory: boolean
  isIgnored: boolean
}

export type FileErrorReason = 'missing' | 'binary' | 'tooLarge' | 'unreadable'

export type FileReadResult =
  | { kind: 'text'; content: string; modifiedAt: number; isReadOnly: boolean }
  | { kind: 'image'; dataUrl: string }
  | { kind: 'error'; reason: FileErrorReason }

export type FileWriteResult = { kind: 'saved'; modifiedAt: number } | { kind: 'conflict' }

export type GitChangeCode = 'M' | 'A' | 'D' | 'R' | 'C' | 'T' | 'U' | '?'

export interface GitChange {
  /** Repository-root-relative. */
  path: string
  originalPath?: string
  code: GitChangeCode
  /** Workspace-relative, absolute when outside the workspace folder. */
  filePath: string
}

export interface GitStatus {
  /** null when HEAD is detached. */
  branch: string | null
  headCommit: string | null
  upstream: string | null
  ahead: number
  behind: number
  conflicts: GitChange[]
  staged: GitChange[]
  unstaged: GitChange[]
}

export interface GitCommit {
  hash: string
  parents: string[]
  author: string
  /** Epoch seconds. */
  authoredAt: number
  refs: string[]
  subject: string
}

export interface GitBranch {
  name: string
  isRemote: boolean
  isCurrent: boolean
}

export interface GitHistory {
  commits: GitCommit[]
  branches: GitBranch[]
}

export type DiffSource = 'working' | 'staged' | 'commit'

export interface DiffTab {
  source: DiffSource
  path: string
  originalPath?: string
  filePath: string
  commit?: string
}

export interface DiffSides {
  original: string
  /** null: the working-tree file itself, loaded as an editable document. */
  modified: string | null
  isBinary: boolean
}

export type GitSyncOperation = 'fetch' | 'pull' | 'push'

export interface HostRequests {
  'files.list'(): string[]
  'files.readDirectory'(directory: string): DirectoryEntry[]
  'files.read'(filePath: string): FileReadResult
  /** expectedModifiedAt null = overwrite. */
  'files.write'(
    filePath: string,
    content: string,
    expectedModifiedAt: number | null,
  ): FileWriteResult
  'files.create'(filePath: string, isDirectory: boolean): void
  'files.rename'(fromPath: string, toPath: string): void
  'files.trash'(filePath: string): void
  'files.reveal'(filePath: string): void
  /** null when the path is a directory or gone. */
  'files.toPanelPath'(absolutePath: string): string | null
  'files.absolutePath'(filePath: string): string
  'files.watchExternal'(filePath: string): void
  'git.status'(): GitStatus | null
  'git.stage'(changes: GitChange[]): void
  'git.unstage'(changes: GitChange[]): void
  'git.discard'(changes: GitChange[]): void
  'git.commit'(message: string): void
  'git.history'(): GitHistory | null
  'git.commitChanges'(hash: string): GitChange[]
  'git.diffSides'(diff: DiffTab): DiffSides
  'git.switchBranch'(branch: GitBranch): void
  'git.createBranch'(name: string): void
  'git.sync'(operation: GitSyncOperation): void
}

export type HostRequestResult<Method extends keyof HostRequests> = ReturnType<HostRequests[Method]>

export type HostResponse = { value: unknown } | { error: string }

export interface NoticeAction {
  label: string
  message: unknown
}

export interface PromptRequest {
  requestId: number
  placeholder: string
  initialValue?: string
  isRequired?: boolean
  choices?: string[]
}

export interface HostBridge {
  platform: string
  locale: string
  send(message: unknown): void
  request<Method extends keyof HostRequests>(
    method: Method,
    ...args: Parameters<HostRequests[Method]>
  ): Promise<HostRequestResult<Method>>
  onMessage(listener: (message: unknown) => void): void
  pathForFile(file: File): string
}

const DIFF_PREFIX = 'diff:?'

export function encodeDiffTab(diff: DiffTab): string {
  const parameters = new URLSearchParams()
  for (const [key, value] of Object.entries(diff)) {
    if (value !== undefined) parameters.set(key, value)
  }
  return DIFF_PREFIX + parameters.toString()
}

export function decodeDiffTab(tab: string): DiffTab | null {
  if (!tab.startsWith(DIFF_PREFIX)) return null
  const parameters = new URLSearchParams(tab.slice(DIFF_PREFIX.length))
  const source = parameters.get('source')
  const path = parameters.get('path')
  if (!path || (source !== 'working' && source !== 'staged' && source !== 'commit')) return null
  return {
    source,
    path,
    filePath: parameters.get('filePath') ?? path,
    originalPath: parameters.get('originalPath') ?? undefined,
    commit: parameters.get('commit') ?? undefined,
  }
}
