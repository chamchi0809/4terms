import type { LineChange } from './lineChanges'

export interface DirectoryEntry {
  name: string
  /** Workspace-relative, '/'-separated. */
  path: string
  isDirectory: boolean
  isIgnored: boolean
}

export interface ApplicationWindow {
  handle: number
  title: string
  /** Empty when Windows does not tell. */
  processName: string
}

export interface SearchQuery {
  text: string
  isRegex: boolean
  isCaseSensitive: boolean
  isWholeWord: boolean
}

export interface SearchMatch {
  /** 1-based, as are columns; UTF-16 units. */
  line: number
  column: number
  length: number
  /** The line, cut around the match. */
  preview: string
  previewStart: number
}

export interface SearchFile {
  path: string
  matches: SearchMatch[]
}

export interface SearchResult {
  files: SearchFile[]
  matchCount: number
  isTruncated: boolean
}

/** Loads are percentages of the whole machine; gpu is null where it cannot be read. */
export interface SystemUsage {
  cpu: number
  gpu: number | null
  memoryBytes: number
  totalMemoryBytes: number
  processes: Record<number, { cpu: number; gpu: number | null; memoryBytes: number }>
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

export interface LineTotal {
  added: number
  removed: number
}

export interface GitStatus {
  /** null when HEAD is detached. */
  branch: string | null
  headCommit: string | null
  upstream: string | null
  hasOrigin: boolean
  ahead: number
  behind: number
  conflicts: GitChange[]
  staged: GitChange[]
  unstaged: GitChange[]
  /** null when it could not be counted. */
  stagedLines: LineTotal | null
  /** Untracked files count as added. */
  unstagedLines: LineTotal | null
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

/**
 * compare: `commit` against the working tree; head: the HEAD version alone;
 * merge: the incoming side against the conflicted working-tree file.
 */
const DIFF_SOURCES = ['working', 'staged', 'commit', 'compare', 'head', 'merge'] as const
export type DiffSource = (typeof DIFF_SOURCES)[number]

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

export interface GitContext {
  hasFolder: boolean
  /** Absolute repository root. */
  root: string | null
  isClosed: boolean
  operations: Array<'merge' | 'rebase' | 'cherryPick'>
  /** Set when the repository root is above the opened folder. */
  parentRepository: string | null
  /** Git refuses it until it is listed in safe.directory. */
  unsafeRepository: string | null
}

export interface GitLineChanges {
  original: string
  modified: string
  changes: LineChange[]
}

export interface GitBlame {
  commits: Record<string, { author: string; authoredAt: number; subject: string }>
  /** Commit hash of each line. */
  lines: string[]
}

export type GitSyncOperation = 'fetch' | 'pull' | 'push' | 'sync'

export interface HostRequests {
  'files.list'(): string[]
  'system.usage'(): SystemUsage
  /** Replaces the running search. */
  'files.search'(query: SearchQuery): SearchResult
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
  'git.context'(): GitContext
  /** Runs in the repository root; resolves to stdout. */
  'git.run'(args: string[], input?: string): string
  /** null outside the repository. */
  'git.repositoryPath'(filePath: string): string | null
  /** Path a file panel uses for a repository-relative one. */
  'git.panelPath'(repositoryPath: string): string
  'git.changesSince'(revision: string): GitChange[]
  'git.lineChanges'(source: 'working' | 'staged', path: string, originalPath?: string): GitLineChanges
  'git.writeIndex'(path: string, content: string): void
  'git.blame'(filePath: string, content: string): GitBlame
  /** Resolves to the created folder. */
  'git.clone'(url: string, parentFolder: string, isRecursive: boolean): string
  'git.init'(folder: string | null): void
  'git.setClosed'(isClosed: boolean): void
  'git.openLog'(): void
  'dialog.pickFolder'(buttonLabel: string): string | null
  'windows.list'(): ApplicationWindow[]
  /** Resolves to the window's title. */
  'windows.attach'(panelId: string, handle: number): string
}

export type HostRequestResult<Method extends keyof HostRequests> = ReturnType<HostRequests[Method]>

export type HostResponse = { value: unknown } | { error: string }

export type UpdateState =
  | { kind: 'idle' }
  | { kind: 'downloading' | 'ready' | 'failed'; version: string }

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

const isDiffSource = (value: string | null): value is DiffSource =>
  (DIFF_SOURCES as readonly (string | null)[]).includes(value)

export function decodeDiffTab(tab: string): DiffTab | null {
  if (!tab.startsWith(DIFF_PREFIX)) return null
  const parameters = new URLSearchParams(tab.slice(DIFF_PREFIX.length))
  const source = parameters.get('source')
  const path = parameters.get('path')
  if (!path || !isDiffSource(source)) return null
  return {
    source,
    path,
    filePath: parameters.get('filePath') ?? path,
    originalPath: parameters.get('originalPath') ?? undefined,
    commit: parameters.get('commit') ?? undefined,
  }
}
