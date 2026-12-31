import type { CanvasData, CanvasStore } from './store'
import type { AgentKind, CanvasDocument, NodeKind, TerminalAgentState } from './types'
import { agentActivityEmojiSummary, agentDisplayTitle } from './types'
import { applySettings } from './settings'
import type { TerminalBridge } from './terminalView'
import type { NoticeAction, PromptRequest, UpdateState } from '../shared/protocol'

interface SettingsPayload {
  customLaunchersGlobal?: { label: string; command: string }[]
  customLaunchersWorkspace?: { label: string; command: string }[]
}

/** About the program window shown in panel `id`. */
export type WindowMessage =
  | { type: 'window.detached'; id: string }
  | { type: 'window.focused'; id: string }
  | { type: 'window.title'; id: string; title: string }

export type NoticeLevel = 'info' | 'error'

type HostMessage =
  | {
      type: 'init'
      folder: string | null
      document?: CanvasDocument | null
      settings?: SettingsPayload
    }
  | { type: 'fullScreen'; isFullScreen: boolean }
  | { type: 'recentFolders'; folders: string[] }
  | { type: 'update'; state: UpdateState }
  | { type: 'windowFocused' }
  | { type: 'workspace.changed'; paths: string[] | null }
  | { type: 'notice'; level: NoticeLevel; text: string; actions: NoticeAction[] }
  | { type: 'prompt'; request: PromptRequest }
  | { type: 'openFile'; filePath: string; panelId?: string }
  | { type: 'saveAllAndClose' }
  | { type: 'loadDocument'; document: CanvasDocument }
  | { type: 'settings'; settings: SettingsPayload }
  | { type: 'command'; command: string; action?: string }
  | { type: 'browser.resolved'; requestId: number; url: string }
  | WindowMessage
  | { type: 'terminal.data'; id: string; data: string }
  | { type: 'terminal.exit'; id: string; exitCode: number }
  | { type: 'terminal.agent'; id: string; agent: AgentKind | null }
  | { type: 'clipboard.text'; id: string; text: string }
  | { type: 'embeddable'; url: string; embeddable: boolean }
  | { type: 'packages'; files: { path: string; json: string }[]; lockfiles: string[] }
  | { type: 'ports'; ports: PortEntry[]; error?: string | null }
  | { type: 'actions'; repo: string | null; runs: ActionRun[]; error?: string | null }
  | { type: 'workflows'; repo: string | null; workflows: WorkflowInfo[]; error?: string | null }
  | { type: 'actionJobs'; runId: number; jobs: RunJob[]; error?: string | null }

interface TerminalHandlers {
  onData: (data: string) => void
  onExit: (code: number) => void
  onPaste?: (text: string) => void
}

/** One listening TCP port and the process holding it. */
export interface PortEntry {
  port: number
  pid: number
  name: string
  address: string
}

export interface PortsBridge {
  refresh(): void
  kill(pid: number): void
  /** Replaces the previous handler — only the dialog listens. */
  onUpdate(handler: (ports: PortEntry[], error?: string | null) => void): void
}

/** One GitHub Actions workflow run — mirrors ActionRun in main/actions.ts. */
export interface ActionRun {
  id: number
  name: string
  title: string
  status: string
  conclusion: string | null
  branch: string
  actor: string
  number: number
  createdAt: string
  url: string
}

/** One workflow file in .github/workflows — mirrors WorkflowInfo in main/actions.ts. */
export interface WorkflowInfo {
  id: number
  name: string
  path: string
  state: string
  url: string
}

export interface JobStep {
  number: number
  name: string
  status: string
  conclusion: string | null
}

/** One job of a run, with its steps — mirrors RunJob in main/actions.ts. */
export interface RunJob {
  id: number
  name: string
  status: string
  conclusion: string | null
  seconds: number
  url: string
  steps: JobStep[]
}

export interface ActionsBridge {
  refresh(): void
  rerun(id: number): void
  rerunFailed(id: number): void
  cancel(id: number): void
  /** List the repo's workflow files (the dropdown's second tab). */
  listWorkflows(): void
  /** workflow_dispatch — the host prompts for the ref and any inputs. */
  dispatch(id: number, path: string, name: string): void
  /** Expand a run: fetch its jobs and their steps. */
  jobs(runId: number): void
  /** Open a job's log as an editor tab. */
  logs(jobId: number, name: string): void
  openExternal(url: string): void
  /** Replaces the previous handler — only the panel listens. */
  onUpdate(handler: (repo: string | null, runs: ActionRun[], error?: string | null) => void): void
  onWorkflows(
    handler: (repo: string | null, workflows: WorkflowInfo[], error?: string | null) => void,
  ): void
  onJobs(handler: (runId: number, jobs: RunJob[], error?: string | null) => void): void
}

export interface PersistenceHooks {
  onInit?: (folder: string | null) => void
  onFullScreen?: (isFullScreen: boolean) => void
  onRecentFolders?: (folders: string[]) => void
  onUpdateState?: (state: UpdateState) => void
  onWindowFocused?: () => void
  /** null: too many paths to list. */
  onWorkspaceChanged?: (paths: string[] | null) => void
  onNotice?: (level: NoticeLevel, text: string, actions: NoticeAction[]) => void
  onPrompt?: (request: PromptRequest) => void
  onOpenFile?: (filePath: string, panelId?: string) => void
  onSaveAllAndClose?: () => void
  onCommand?: (command: string, action?: string) => void
  onSettingsChanged?: () => void
  onWindowMessage?: (message: WindowMessage) => void
  /** The workspace's package.json files (and lockfiles), re-sent on change. */
  onPackages?: (files: { path: string; json: string }[], lockfiles: string[]) => void
}

const SAVE_DEBOUNCE_MS = 400

export class Persistence {
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private suppressSave = false
  private terminalHandlers = new Map<string, TerminalHandlers>()
  private embeddableWaiters = new Map<string, Set<(ok: boolean) => void>>()
  private browserResolveWaiters = new Map<number, (url: string) => void>()
  private nextBrowserResolveId = 1

  readonly terminals: TerminalBridge

  readonly ports: PortsBridge

  readonly actions: ActionsBridge

  private portsHandler: ((ports: PortEntry[], error?: string | null) => void) | null = null
  private actionsHandler:
    | ((repo: string | null, runs: ActionRun[], error?: string | null) => void)
    | null = null
  private workflowsHandler:
    | ((repo: string | null, workflows: WorkflowInfo[], error?: string | null) => void)
    | null = null
  private jobsHandler: ((runId: number, jobs: RunJob[], error?: string | null) => void) | null =
    null

  constructor(
    private store: CanvasStore,
    private hooks: PersistenceHooks = {},
  ) {
    window.hostBridge.onMessage((message) => this.onMessage(message as HostMessage))

    this.terminals = {
      create: (id, cols, rows, cwd) =>
        this.send({ type: 'terminal.create', id, cols, rows, cwd }),
      input: (id, data) => this.send({ type: 'terminal.input', id, data }),
      resize: (id, cols, rows) =>
        this.send({ type: 'terminal.resize', id, cols, rows }),
      ack: (id, bytes) => this.send({ type: 'terminal.ack', id, bytes }),
      kill: (id) => this.send({ type: 'terminal.kill', id }),
      copy: (text) => this.send({ type: 'clipboard.write', text }),
      paste: (id) => this.send({ type: 'clipboard.read', id }),
      openExternal: (url) => this.send({ type: 'openExternal', url }),
      subscribe: (id, handlers) => {
        this.terminalHandlers.set(id, handlers)
        return () => {
          // Only delete if still the same registration (a recreated node may have
          // re-registered under the same id).
          if (this.terminalHandlers.get(id) === handlers) this.terminalHandlers.delete(id)
        }
      },
    }

    this.ports = {
      refresh: () => this.send({ type: 'ports.list' }),
      kill: (pid) => this.send({ type: 'ports.kill', pid }),
      onUpdate: (handler) => {
        this.portsHandler = handler
      },
    }

    this.actions = {
      refresh: () => this.send({ type: 'actions.list' }),
      rerun: (id) => this.send({ type: 'actions.run', action: 'rerun', id }),
      rerunFailed: (id) =>
        this.send({ type: 'actions.run', action: 'rerunFailed', id }),
      cancel: (id) => this.send({ type: 'actions.run', action: 'cancel', id }),
      listWorkflows: () => this.send({ type: 'actions.workflows' }),
      dispatch: (id, path, name) =>
        this.send({ type: 'actions.dispatch', id, path, name }),
      jobs: (runId) => this.send({ type: 'actions.jobs', runId }),
      logs: (jobId, name) => this.send({ type: 'actions.logs', jobId, name }),
      openExternal: (url) => this.openExternal(url),
      onUpdate: (handler) => {
        this.actionsHandler = handler
      },
      onWorkflows: (handler) => {
        this.workflowsHandler = handler
      },
      onJobs: (handler) => {
        this.jobsHandler = handler
      },
    }

    this.store.subscribe((next, prev) => {
      if (this.suppressSave) return
      if (
        next.nodes !== prev.nodes ||
        next.dock !== prev.dock ||
        next.focusedNodeId !== prev.focusedNodeId
      ) {
        this.scheduleSave()
      }
    })

    this.store.subscribe((next, prev) => {
      const kindOf = ({ nodes, focusedNodeId }: CanvasData): NodeKind | null =>
        (focusedNodeId && nodes[focusedNodeId]?.kind) || null
      const kind = kindOf(next)
      if (kind !== kindOf(prev)) this.send({ type: 'panelFocus', kind })
    })

    // `agents` is an immutable slice, so it only differs on a
    // real status change (detection, activity, or an agent vanishing).
    this.store.subscribe((next, prev) => {
      if (next.agents !== prev.agents) {
        this.postAgentSummary()
        this.postAgentNotifications(next.agents, prev.agents)
      }
    })
  }

  ready(): void {
    this.send({ type: 'ready' })
  }

  send(message: unknown): void {
    window.hostBridge.send(message)
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.send({ type: 'save', document: this.store.toDocument() })
    }, SAVE_DEBOUNCE_MS)
  }

  private postAgentSummary(): void {
    this.send({
      type: 'agentSummary',
      emoji: agentActivityEmojiSummary(this.store.getState().agents),
    })
  }

  /** Fire a desktop notification when a terminal's agent transitions to a state
   * worth interrupting the user for: finishing a task (working → idle) or
   * starting to wait on their input. The host turns this into an OS banner and
   * adds the project name; we supply the terminal's panel title. */
  private postAgentNotifications(
    next: Record<string, TerminalAgentState>,
    prev: Record<string, TerminalAgentState>,
  ): void {
    for (const [id, rec] of Object.entries(next)) {
      if (!rec.agent) continue
      const before = prev[id]?.activity
      if (rec.activity === before) continue
      const kind =
        rec.activity === 'waiting'
          ? 'waiting'
          : before === 'working' && rec.activity === 'idle'
            ? 'complete'
            : null
      if (!kind) continue
      this.send({ type: 'notify', kind, title: agentDisplayTitle(rec) ?? '' })
    }
  }

  /** Flush any pending save immediately (e.g. on explicit export). */
  flush(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    this.send({ type: 'save', document: this.store.toDocument() })
  }

  /** Open a URL in the system browser (browser node "open externally"). */
  openExternal(url: string): void {
    this.send({ type: 'openExternal', url })
  }

  openDevTools(): void {
    this.send({ type: 'openDevTools' })
  }

  /** Ask the host whether `url` allows iframe embedding (resolves once the host
   * has read the response headers). Resolves `true` on any error so the iframe
   * still gets a chance to load. */
  checkEmbeddable(url: string): Promise<boolean> {
    return new Promise((resolve) => {
      let set = this.embeddableWaiters.get(url)
      if (!set) {
        set = new Set()
        this.embeddableWaiters.set(url, set)
      }
      set.add(resolve)
      this.send({ type: 'checkEmbeddable', url })
    })
  }

  /** Resolve a displayed browser URL to the actual iframe target. The host
   * returns a loopback proxy URL for local dev servers and the input unchanged
   * for ordinary public pages. */
  resolveBrowserUrl(id: string, url: string): Promise<string> {
    return new Promise((resolve) => {
      const requestId = this.nextBrowserResolveId++
      this.browserResolveWaiters.set(requestId, resolve)
      this.send({ type: 'browser.resolve', requestId, id, url })
    })
  }

  releaseBrowserUrl(id: string): void {
    this.send({ type: 'browser.release', id })
  }

  showBrowserAlert(message: string): void {
    this.send({ type: 'browser.alert', message })
  }

  dropFiles(uris: string[], panelId: string): void {
    this.send({ type: 'dropFiles', uris, panelId })
  }

  exportDocument(): void {
    this.send({ type: 'export', document: this.store.toDocument() })
  }

  requestImport(): void {
    this.send({ type: 'requestImport' })
  }

  /** Persist the custom launcher buttons per scope; host writes config and echoes back. */
  setCustomLaunchers(scopes: {
    global: { label: string; command: string }[]
    workspace: { label: string; command: string }[]
  }): void {
    this.send({ type: 'setCustomLaunchers', ...scopes })
  }

  private onMessage(msg: HostMessage): void {
    if (!msg || typeof msg.type !== 'string') return
    switch (msg.type) {
      case 'init': {
        this.hooks.onInit?.(msg.folder)
        if (msg.settings) {
          applySettings(msg.settings)
          this.hooks.onSettingsChanged?.()
        }
        if (msg.document?.nodes) {
          this.suppressSave = true
          this.store.loadDocument(msg.document)
          this.suppressSave = false
        } else {
          this.store.loadDocument(null)
        }
        break
      }
      case 'fullScreen':
        this.hooks.onFullScreen?.(msg.isFullScreen)
        break
      case 'recentFolders':
        this.hooks.onRecentFolders?.(msg.folders)
        break
      case 'update':
        this.hooks.onUpdateState?.(msg.state)
        break
      case 'windowFocused':
        this.hooks.onWindowFocused?.()
        break
      case 'workspace.changed':
        this.hooks.onWorkspaceChanged?.(msg.paths)
        break
      case 'notice':
        this.hooks.onNotice?.(msg.level, msg.text, msg.actions ?? [])
        break
      case 'prompt':
        this.hooks.onPrompt?.(msg.request)
        break
      case 'openFile':
        this.hooks.onOpenFile?.(msg.filePath, msg.panelId)
        break
      case 'saveAllAndClose':
        this.hooks.onSaveAllAndClose?.()
        break
      case 'loadDocument': {
        if (msg.document) {
          this.store.loadDocument(msg.document)
          this.scheduleSave()
        }
        break
      }
      case 'settings': {
        applySettings(msg.settings)
        this.hooks.onSettingsChanged?.()
        break
      }
      case 'command': {
        this.hooks.onCommand?.(msg.command, msg.action)
        break
      }
      case 'browser.resolved': {
        const resolve = this.browserResolveWaiters.get(msg.requestId)
        if (resolve) {
          this.browserResolveWaiters.delete(msg.requestId)
          resolve(msg.url)
        }
        break
      }
      case 'window.detached':
      case 'window.focused':
      case 'window.title':
        this.hooks.onWindowMessage?.(msg)
        break
      case 'terminal.data': {
        this.terminalHandlers.get(msg.id)?.onData(msg.data)
        break
      }
      case 'terminal.exit': {
        this.terminalHandlers.get(msg.id)?.onExit(msg.exitCode)
        this.store.updateTerminalAgent(msg.id, { agent: null })
        break
      }
      case 'terminal.agent': {
        // Host process scan saw a coding agent appear/vanish in this PTY.
        this.store.updateTerminalAgent(msg.id, { agent: msg.agent })
        break
      }
      case 'clipboard.text': {
        // Host read the system clipboard in response to paste(id).
        this.terminalHandlers.get(msg.id)?.onPaste?.(msg.text)
        break
      }
      case 'packages': {
        this.hooks.onPackages?.(msg.files ?? [], msg.lockfiles ?? [])
        break
      }
      case 'embeddable': {
        const set = this.embeddableWaiters.get(msg.url)
        if (set) {
          this.embeddableWaiters.delete(msg.url)
          set.forEach((resolve) => resolve(msg.embeddable))
        }
        break
      }
      case 'ports': {
        this.portsHandler?.(msg.ports ?? [], msg.error)
        break
      }
      case 'actions': {
        this.actionsHandler?.(msg.repo ?? null, msg.runs ?? [], msg.error)
        break
      }
      case 'workflows': {
        this.workflowsHandler?.(msg.repo ?? null, msg.workflows ?? [], msg.error)
        break
      }
      case 'actionJobs': {
        this.jobsHandler?.(msg.runId, msg.jobs ?? [], msg.error)
        break
      }
    }
  }
}
