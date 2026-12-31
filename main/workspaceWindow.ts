import { execFile } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { fileURLToPath } from 'url'
import { BrowserWindow, Notification, app, clipboard, dialog, shell } from 'electron'
import { findKeybinding } from '../shared/keybindings'
import type { PanelFocus } from '../shared/keybindings'
import type {
  HostRequests,
  HostResponse,
  NoticeAction,
  PromptRequest,
  UpdateState,
} from '../shared/protocol'
import { ActionsHost } from './actionsHost'
import { BrowserProxyManager } from './browserProxy'
import { checkEmbeddable } from './embeddable'
import { EmbeddedWindows } from './embeddedWindows'
import { FileSearch } from './fileSearch'
import { GitRepository, cloneRepository, gitLog, initRepository } from './git'
import { killProcess, readListeningPorts } from './listeningPorts'
import { message, systemLocale } from './messages'
import type { Launcher, Storage } from './storage'
import { TerminalManager } from './terminals'
import { readUsage } from './usage'
import { WorkspaceFiles, WorkspaceWatcher } from './workspaceFiles'

const APP_NAME = '4terms'
const PAGE_PATH = path.join(__dirname, 'index.html')
// colors and height match --tt-ink, --tt-paper and the top bar in media/canvas.css
const TITLE_BAR_OVERLAY = { color: '#07070a', symbolColor: '#ecebe6', height: 40 }
const EDIT_KEYS: Record<string, string> = {
  undo: 'Z',
  redo: 'Y',
  cut: 'X',
  copy: 'C',
  paste: 'V',
  selectAll: 'A',
}
const PACKAGE_FILE = /(^|\/)package\.json$/
const LOCKFILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/
const MAX_PACKAGES = 200

type RequestHandlers = {
  [Method in keyof HostRequests]: (
    ...args: Parameters<HostRequests[Method]>
  ) => Promise<ReturnType<HostRequests[Method]>> | ReturnType<HostRequests[Method]>
}

export interface WorkspaceWindowHooks {
  /** Commands that belong to the app, not to one page. */
  runAppCommand(command: string, source: WorkspaceWindow, action?: string): boolean
  onClosed(source: WorkspaceWindow): void
  /** isSaving: the window closes by itself once its files are saved. */
  onCloseCancelled(isSaving: boolean): void
  updateState(): UpdateState
}

function sanitizeLaunchers(value: unknown): Launcher[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry) => typeof entry?.label === 'string' && typeof entry.command === 'string')
    .map(({ label, command }) => ({ label, command }))
}

function openExternally(url: unknown): void {
  // a printed file: or custom-scheme link must not launch local things
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) void shell.openExternal(url)
}

export class WorkspaceWindow {
  readonly window: BrowserWindow
  private readonly files: WorkspaceFiles
  private readonly git: GitRepository | null
  private readonly watcher: WorkspaceWatcher
  private readonly terminals: TerminalManager
  private readonly actions: ActionsHost
  private readonly embeddedWindows: EmbeddedWindows
  private readonly fileSearch = new FileSearch()
  private readonly browserProxy = new BrowserProxyManager()
  private readonly requestHandlers: RequestHandlers
  private readonly promptWaiters = new Map<number, (value: string | null) => void>()
  private nextPromptId = 1
  private panelFocus: PanelFocus = null
  private unsavedFileCount = 0
  private isCloseConfirmed = false
  private packagesTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    readonly folder: string | null,
    private readonly storage: Storage,
    private readonly hooks: WorkspaceWindowHooks,
  ) {
    this.window = new BrowserWindow({
      ...(storage.settings.windowBounds ?? { width: 1440, height: 900 }),
      minWidth: 640,
      minHeight: 400,
      show: false,
      title: this.title(),
      backgroundColor: '#07070a',
      icon: path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
      titleBarOverlay: process.platform === 'darwin' ? false : TITLE_BAR_OVERLAY,
      trafficLightPosition: { x: 10, y: 12 },
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        additionalArguments: [`--4terms-locale=${systemLocale()}`],
        // agents keep printing while another app is in front
        backgroundThrottling: false,
      },
    })

    // a pinned icon would otherwise start Electron without the app path
    if (process.platform === 'win32' && process.defaultApp) {
      this.window.setAppDetails({
        appId: `electron.app.${APP_NAME}`, // Electron's default, which notifications use
        appIconPath: path.join(__dirname, 'icon.ico'),
        relaunchCommand: `"${process.execPath}" "${app.getAppPath()}"`,
        relaunchDisplayName: APP_NAME,
      })
    }
    const post = (payload: unknown): void => this.post(payload)
    this.files = new WorkspaceFiles(folder)
    this.git = folder
      ? new GitRepository(folder, (absolutePath) => shell.trashItem(absolutePath))
      : null
    this.terminals = new TerminalManager(folder, post)
    this.embeddedWindows = new EmbeddedWindows(this.window, post)
    this.actions = new ActionsHost(this.git, {
      post,
      notice: (level, text, actions) => this.notice(level, text, actions),
      prompt: (request) => this.prompt(request),
    })
    this.watcher = new WorkspaceWatcher((change) => {
      const paths = change.paths?.map((changed) => this.files.panelPath(changed)) ?? null
      this.post({ type: 'workspace.changed', paths })
      if (!paths || paths.some((changed) => PACKAGE_FILE.test(changed) || LOCKFILE.test(changed))) {
        this.schedulePackages()
      }
    })
    if (folder) void this.startWatching(folder)

    this.requestHandlers = this.createRequestHandlers()
    this.attachWindowEvents()
    void this.window.loadFile(PAGE_PATH)
  }

  private title(agentSummary = ''): string {
    const name = this.folder ? `${path.basename(this.folder)} — ${APP_NAME}` : APP_NAME
    return agentSummary ? `${name} ${agentSummary}` : name
  }

  private async startWatching(folder: string): Promise<void> {
    this.watcher.watchFolder(folder)
    const gitDirectory = await this.git?.gitDirectory()
    // worktree, submodule, or a folder below the repository root
    if (gitDirectory && path.relative(folder, gitDirectory).startsWith('..')) {
      this.watcher.watchGitDirectory(gitDirectory)
    }
  }

  private attachWindowEvents(): void {
    const { window } = this
    const { webContents } = window
    window.once('ready-to-show', () => window.show())
    window.on('page-title-updated', (event) => event.preventDefault())
    window.on('focus', () => this.post({ type: 'windowFocused' }))
    const postFullScreen = (): void =>
      this.post({ type: 'fullScreen', isFullScreen: window.isFullScreen() })
    window.on('enter-full-screen', postFullScreen)
    window.on('leave-full-screen', postFullScreen)
    window.on('close', (event) => {
      if (this.unsavedFileCount > 0 && !this.isCloseConfirmed) {
        event.preventDefault()
        void this.confirmClose()
        return
      }
      this.storage.updateSettings({ windowBounds: window.getNormalBounds() })
    })
    window.on('closed', () => {
      this.dispose()
      this.hooks.onClosed(this)
    })

    webContents.on('will-navigate', (event) => event.preventDefault())
    webContents.setWindowOpenHandler(({ url }) => {
      openExternally(url)
      return { action: 'deny' }
    })
    webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const isMac = process.platform === 'darwin'
      const keybinding = findKeybinding(input, this.panelFocus, isMac)
      if (!keybinding) return
      event.preventDefault()
      this.runCommand(keybinding.command, keybinding.action)
    })
    webContents.on('ipc-message', (event, channel, payload) => {
      if (channel !== 'message' || event.senderFrame !== webContents.mainFrame) return
      this.onMessage(payload).catch((error) => this.notice('error', String(error?.message ?? error)))
    })
    webContents.ipc.handle('request', async (event, method, args): Promise<HostResponse> => {
      if (event.senderFrame !== webContents.mainFrame) return { error: 'Forbidden' }
      const handler = Object.hasOwn(this.requestHandlers, method)
        ? (this.requestHandlers[method as keyof HostRequests] as (...values: unknown[]) => unknown)
        : null
      if (!handler) return { error: `Unknown request: ${method}` }
      try {
        return { value: await handler(...args) }
      } catch (error) {
        return { error: (error as Error).message }
      }
    })
  }

  private dispose(): void {
    if (this.packagesTimer) clearTimeout(this.packagesTimer)
    this.terminals.disposeAll()
    this.embeddedWindows.detachAll()
    this.fileSearch.cancel()
    this.browserProxy.dispose()
    this.actions.dispose()
    this.watcher.dispose()
  }

  runCommand(command: string, action?: string): void {
    if (this.hooks.runAppCommand(command, this, action)) return
    if (command === 'toggleFullScreen') {
      this.window.setFullScreen(!this.window.isFullScreen())
      return
    }
    if (command === 'toggleDevTools') {
      this.window.webContents.toggleDevTools()
      return
    }
    if (command === 'edit') {
      this.pressEditKey(action)
      return
    }
    this.post({ type: 'command', command, action })
  }

  // Monaco ignores webContents.undo() and friends, but handles the real chord
  private pressEditKey(action = ''): void {
    const keyCode = EDIT_KEYS[action]
    if (!keyCode) return
    for (const type of ['keyDown', 'keyUp'] as const) {
      this.window.webContents.sendInputEvent({ type, keyCode, modifiers: ['control'] })
    }
  }

  post(payload: unknown): void {
    if (!this.window.isDestroyed()) this.window.webContents.send('message', payload)
  }

  notice(level: 'info' | 'error', text: string, actions: NoticeAction[] = []): void {
    this.post({ type: 'notice', level, text, actions })
  }

  private prompt(request: Omit<PromptRequest, 'requestId'>): Promise<string | null> {
    const requestId = this.nextPromptId++
    return new Promise((resolve) => {
      this.promptWaiters.set(requestId, resolve)
      this.post({ type: 'prompt', request: { ...request, requestId } })
    })
  }

  private async confirmClose(): Promise<void> {
    const { response } = await dialog.showMessageBox(this.window, {
      type: 'warning',
      message: message('unsavedTitle', this.unsavedFileCount),
      detail: message('unsavedDetail'),
      buttons: [message('save'), message('dontSave'), message('cancel')],
      defaultId: 0,
      cancelId: 2,
    })
    if (response === 2) {
      this.hooks.onCloseCancelled(false)
      return
    }
    if (response === 0) {
      this.hooks.onCloseCancelled(true)
      this.post({ type: 'saveAllAndClose' })
      return
    }
    this.isCloseConfirmed = true
    this.window.close()
  }

  private createRequestHandlers(): RequestHandlers {
    const { files } = this
    const git = (): GitRepository => {
      if (!this.git) throw new Error('No folder is open')
      return this.git
    }
    return {
      'files.list': async () => {
        if (this.git && (await this.git.root())) return this.git.listFiles()
        return files.walk()
      },
      'system.usage': () => readUsage(),
      'files.search': async (query) => {
        if (!files.folder) throw new Error('No folder is open')
        const listFiles = async (): Promise<string[]> => this.requestHandlers['files.list']()
        return this.fileSearch.search(files.folder, listFiles, query)
      },
      'files.readDirectory': async (directory) => {
        const entries = await files.readDirectory(directory)
        const ignored = await this.git?.ignoredAmong(
          entries.map((entry) => (entry.isDirectory ? `${entry.path}/` : entry.path)),
        )
        return entries.map((entry) => ({
          ...entry,
          isIgnored: ignored?.has(entry.isDirectory ? `${entry.path}/` : entry.path) ?? false,
        }))
      },
      'files.read': (filePath) => files.read(filePath),
      'files.write': (filePath, content, expectedModifiedAt) =>
        files.write(filePath, content, expectedModifiedAt),
      'files.create': (filePath, isDirectory) => files.create(filePath, isDirectory),
      'files.rename': (fromPath, toPath) => files.rename(fromPath, toPath),
      'files.trash': (filePath) => shell.trashItem(files.absolutePath(filePath)),
      'files.reveal': (filePath) => shell.showItemInFolder(files.absolutePath(filePath)),
      'files.toPanelPath': async (absolutePath) => {
        const stats = await fs.promises.stat(absolutePath).catch(() => null)
        return stats?.isFile() ? files.panelPath(absolutePath) : null
      },
      'files.absolutePath': (filePath) => files.absolutePath(filePath),
      'files.watchExternal': (filePath) => {
        if (path.isAbsolute(filePath)) this.watcher.watchExternalFile(filePath)
      },
      'git.status': async () => this.git?.status() ?? null,
      'git.stage': (changes) => git().stage(changes),
      'git.unstage': (changes) => git().unstage(changes),
      'git.discard': (changes) => git().discard(changes),
      'git.commit': (commitMessage) => git().commit(commitMessage),
      'git.history': async () => this.git?.history() ?? null,
      'git.commitChanges': (hash) => git().commitChanges(hash),
      'git.diffSides': (diff) => git().diffSides(diff),
      'git.switchBranch': (branch) => git().switchBranch(branch),
      'git.createBranch': (name) => git().createBranch(name),
      'git.sync': (operation) => git().sync(operation),
      'git.context': async () =>
        (await this.git?.context()) ?? {
          hasFolder: false,
          root: null,
          isClosed: false,
          operations: [],
          parentRepository: null,
          unsafeRepository: null,
        },
      'git.run': (args, input) => git().run(args, input),
      'git.repositoryPath': (filePath) => git().repositoryPath(files.absolutePath(filePath)),
      'git.panelPath': async (repositoryPath) =>
        files.panelPath(await git().absolutePath(repositoryPath)),
      'git.changesSince': (revision) => git().changesSince(revision),
      'git.lineChanges': (source, filePath, originalPath) =>
        git().lineChanges(source, filePath, originalPath),
      'git.writeIndex': (filePath, content) => git().writeIndex(filePath, content),
      'git.blame': (filePath, content) => git().blame(files.absolutePath(filePath), content),
      'git.clone': (url, parentFolder, isRecursive) =>
        cloneRepository(url, parentFolder, isRecursive),
      'git.init': async (folder) => {
        const target = folder ?? this.folder
        if (!target) throw new Error('No folder is open')
        await initRepository(target)
      },
      'git.setClosed': (isClosed) => {
        git().isClosed = isClosed
      },
      'git.openLog': async () => {
        const filePath = path.join(os.tmpdir(), '4terms-logs', `git-${process.pid}.log`)
        await fs.promises.mkdir(path.dirname(filePath), { recursive: true })
        await fs.promises.writeFile(filePath, gitLog())
        this.post({ type: 'openFile', filePath })
      },
      'dialog.pickFolder': async (buttonLabel) => {
        const { filePaths } = await dialog.showOpenDialog(this.window, {
          buttonLabel,
          defaultPath: this.folder ? path.dirname(this.folder) : undefined,
          properties: ['openDirectory', 'createDirectory'],
        })
        return filePaths[0] ?? null
      },
      'windows.list': () => this.embeddedWindows.list(),
      'windows.attach': (panelId, handle) => this.embeddedWindows.attach(panelId, handle),
    }
  }

  private async onMessage(payload: any): Promise<void> {
    switch (payload?.type) {
      case 'ready':
        // reloaded page: ptys behind note/browser/file panels are never re-created, would leak
        this.terminals.disposeAll()
        this.embeddedWindows.detachAll()
        this.post({
          type: 'init',
          folder: this.folder,
          document: this.storage.readWorkspace(this.folder).document,
          settings: this.launcherSettings(),
        })
        this.postRecentFolders()
        this.postUpdateState(this.hooks.updateState())
        this.post({ type: 'fullScreen', isFullScreen: this.window.isFullScreen() })
        this.schedulePackages()
        break
      case 'save':
        this.storage.updateWorkspace(this.folder, { document: payload.document })
        break
      case 'agentSummary':
        this.window.setTitle(this.title(String(payload.emoji ?? '')))
        break
      case 'panelFocus':
        this.panelFocus = payload.kind ?? null
        break
      case 'unsavedFiles':
        this.unsavedFileCount = Number(payload.count) || 0
        break
      case 'savedAll':
        this.window.close()
        break
      case 'runCommand':
        this.runCommand(String(payload.command), payload.action)
        break
      case 'prompt.response':
        this.promptWaiters.get(payload.requestId)?.(payload.value ?? null)
        this.promptWaiters.delete(payload.requestId)
        break
      case 'browser.resolve': {
        const url = await this.browserProxy.resolve(payload.id, payload.url).catch(() => payload.url)
        this.post({ type: 'browser.resolved', requestId: payload.requestId, url })
        break
      }
      case 'browser.release':
        this.browserProxy.release(payload.id)
        break
      case 'browser.alert':
        this.notice('info', String(payload.message).slice(0, 4000))
        break
      case 'notify':
        this.notifyAgent(payload.kind, String(payload.title ?? ''))
        break
      case 'dropFiles':
        await this.openDroppedFile(payload.uris, String(payload.panelId))
        break
      case 'clipboard.write':
        await clipboard.writeText(String(payload.text ?? ''))
        break
      case 'clipboard.read':
        await this.pasteInto(payload.id)
        break
      case 'openExternal':
        openExternally(payload.url)
        break
      case 'openDevTools':
        this.window.webContents.openDevTools({ mode: 'detach' })
        break
      case 'checkEmbeddable':
        this.post({
          type: 'embeddable',
          url: payload.url,
          embeddable: await checkEmbeddable(String(payload.url)),
        })
        break
      case 'export':
        await this.exportDocument(payload.document)
        break
      case 'requestImport':
        await this.importDocument()
        break
      case 'setCustomLaunchers':
        this.storage.updateSettings({ customLaunchers: sanitizeLaunchers(payload.global) })
        this.storage.updateWorkspace(this.folder, {
          customLaunchers: sanitizeLaunchers(payload.workspace),
        })
        this.post({ type: 'settings', settings: this.launcherSettings() })
        break
      case 'ports.list':
        this.post({ type: 'ports', ports: await readListeningPorts() })
        break
      case 'ports.kill': {
        const error = killProcess(Number(payload.pid))
        // SIGTERM needs a moment before the port is really gone
        if (!error) await new Promise((resolve) => setTimeout(resolve, 300))
        this.post({ type: 'ports', ports: await readListeningPorts(), error })
        break
      }
      case 'actions.list':
        await this.actions.postRuns()
        break
      case 'actions.run':
        await this.actions.changeRun(Number(payload.id), payload.action)
        break
      case 'actions.workflows':
        await this.actions.postWorkflows()
        break
      case 'actions.jobs':
        await this.actions.postJobs(Number(payload.runId))
        break
      case 'actions.logs':
        await this.actions.openJobLogs(Number(payload.jobId), String(payload.name ?? 'job'))
        break
      case 'actions.dispatch':
        await this.actions.dispatchWorkflow(
          Number(payload.id),
          String(payload.path ?? ''),
          String(payload.name ?? ''),
        )
        break
      case 'window.place':
        this.embeddedWindows.setBounds(payload.id, payload.bounds, payload.isShown === true)
        break
      case 'window.activate':
        this.embeddedWindows.activate(payload.id)
        break
      case 'window.detach':
        this.embeddedWindows.detach(payload.id)
        break
      case 'terminal.create':
        this.terminals.create(payload.id, payload.cols, payload.rows, payload.cwd)
        break
      case 'terminal.input':
        this.terminals.input(payload.id, payload.data)
        break
      case 'terminal.resize':
        this.terminals.resize(payload.id, payload.cols, payload.rows)
        break
      case 'terminal.ack':
        this.terminals.ack(payload.id, payload.bytes)
        break
      case 'terminal.kill':
        this.terminals.kill(payload.id)
        break
    }
  }

  private async pasteInto(id: string): Promise<void> {
    const text = await clipboard.readText()
    if (text) {
      this.post({ type: 'clipboard.text', id, text })
      return
    }
    const items = await clipboard.read()
    const hasImage = items.some((item) => item.types.some((type) => type.startsWith('image/')))
    if (hasImage) this.terminals.pasteImage(id)
  }

  postRecentFolders(): void {
    this.post({ type: 'recentFolders', folders: this.storage.settings.recentFolders })
  }

  postUpdateState(state: UpdateState): void {
    this.post({ type: 'update', state })
  }

  private launcherSettings(): object {
    return {
      customLaunchersGlobal: this.storage.settings.customLaunchers,
      customLaunchersWorkspace: this.storage.readWorkspace(this.folder).customLaunchers,
    }
  }

  private notifyAgent(kind: 'complete' | 'waiting', terminalTitle: string): void {
    if (!this.storage.settings.agentNotifications || this.window.isFocused()) return
    const title = this.folder ? path.basename(this.folder) : APP_NAME
    const subtitle = terminalTitle || APP_NAME
    const body = message(kind === 'complete' ? 'agentFinished' : 'agentWaiting')
    const isMac = process.platform === 'darwin'
    const notification = new Notification({
      title,
      ...(isMac ? { subtitle, body } : { body: `${subtitle} — ${body}` }),
    })
    notification.on('click', () => {
      this.window.show()
      this.window.focus()
    })
    notification.on('failed', () => {
      if (!isMac) return
      // UNUserNotificationCenter rejects unsigned bundles
      const quote = (text: string): string => JSON.stringify(text)
      execFile('osascript', [
        '-e',
        `display notification ${quote(body)} with title ${quote(title)} subtitle ${quote(subtitle)}`,
      ]).on('error', () => {})
    })
    notification.show()
  }

  private schedulePackages(): void {
    if (!this.folder) return
    if (this.packagesTimer) clearTimeout(this.packagesTimer)
    this.packagesTimer = setTimeout(() => void this.sendPackages(), 500)
  }

  private async sendPackages(): Promise<void> {
    const listed = await this.requestHandlers['files.list']()
    const packagePaths = listed.filter((file) => PACKAGE_FILE.test(file)).slice(0, MAX_PACKAGES)
    const packages = await Promise.all(
      packagePaths.map(async (filePath) => ({
        path: filePath,
        json: await fs.promises.readFile(this.files.absolutePath(filePath), 'utf8').catch(() => ''),
      })),
    )
    this.post({
      type: 'packages',
      files: packages.filter((entry) => entry.json),
      lockfiles: listed.filter((file) => LOCKFILE.test(file)),
    })
  }

  private async openDroppedFile(uris: unknown, panelId: string): Promise<void> {
    for (const uri of Array.isArray(uris) ? uris : []) {
      if (typeof uri !== 'string' || !uri.startsWith('file:')) continue
      const filePath = await this.requestHandlers['files.toPanelPath'](fileURLToPath(uri))
      if (filePath) this.post({ type: 'openFile', filePath, panelId })
    }
  }

  private async exportDocument(document: unknown): Promise<void> {
    const { filePath } = await dialog.showSaveDialog(this.window, {
      buttonLabel: message('export'),
      defaultPath: path.join(this.folder ?? '', '4terms.json'),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (!filePath) return
    await fs.promises.writeFile(filePath, JSON.stringify(document, null, 2))
    this.notice('info', message('exported'))
  }

  private async importDocument(): Promise<void> {
    const { filePaths } = await dialog.showOpenDialog(this.window, {
      buttonLabel: message('import'),
      defaultPath: this.folder ?? undefined,
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    })
    if (!filePaths[0]) return
    try {
      const document = JSON.parse(await fs.promises.readFile(filePaths[0], 'utf8'))
      this.post({ type: 'loadDocument', document })
    } catch (error) {
      this.notice('error', message('importFailed', (error as Error).message))
    }
  }
}
