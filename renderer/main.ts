import { KEYBINDINGS, describeAccelerator } from '../shared/keybindings'
import type { DirectoryEntry } from '../shared/protocol'
import { ActionsPanel } from './actionsPanel'
import { Documents } from './documents'
import { ExplorerView, PATH_DRAG_TYPE } from './explorer'
import { TAB_DRAG_TYPE } from './fileEditor'
import { FileNavigator, filePathOfTab } from './fileNavigator'
import { GitCommands } from './gitCommands'
import { GitGraphView } from './gitGraph'
import { GitState } from './gitState'
import { english } from './i18n'
import { LauncherSettingsDialog } from './launcherSettings'
import { MenuBar } from './menuBar'
import { AVAILABLE_KINDS, NODE_KIND_LABEL, CanvasView, isBrowserShortcut } from './nodeView'
import { showNotice } from './notices'
import type { PaletteCommand } from './palette'
import { Palette } from './palette'
import { Persistence } from './persistence'
import { PortKillerDialog } from './portKiller'
import { settings } from './settings'
import { Sidebar } from './sidebar'
import { SourceControlView } from './sourceControl'
import { SpaceManager } from './spaces'
import { CanvasStore } from './store'
import { CanvasToolbar } from './toolbar'
import { scriptGroups, visiblePanels } from './types'
import { UpdateButton } from './updateButton'
import '../media/canvas.css'

const app = document.getElementById('app') ?? document.body
const isMac = window.hostBridge.platform === 'darwin'
document.body.classList.toggle('is-mac', isMac)

const workbench = document.createElement('div')
workbench.className = 'workbench'
const canvasEl = document.createElement('div')
canvasEl.className = 'canvas'
app.appendChild(workbench)

const store = new CanvasStore()
const documents = new Documents()
const navigator = new FileNavigator(store, documents)
const gitState = new GitState()

const persistence = new Persistence(store, {
  onInit: (folder) => {
    explorer.setFolder(folder)
    sourceControl.setFolder(folder)
    gitGraph.setFolder(folder)
    if (folder) void gitState.refresh()
  },
  onCommand: (command, action) => runCommand(command, action),
  onSettingsChanged: () => view.refreshLaunchers(),
  onWindowMessage: (message) => {
    if (message.type === 'window.focused') spaces.reveal(message.id)
    view.onWindowMessage(message)
  },
  onPackages: (files, lockfiles) => view.setScriptGroups(scriptGroups(files, lockfiles)),
  onFullScreen: (isFullScreen) => document.body.classList.toggle('is-full-screen', isFullScreen),
  onRecentFolders: (folders) => menuBar.setRecentFolders(folders),
  onUpdateState: (state) => updateButton.setState(state),
  onWindowFocused: () => {
    documents.onFilesChanged(null)
    onRepositoryChanged()
  },
  onWorkspaceChanged: (paths) => {
    documents.onFilesChanged(paths)
    void explorer.onFilesChanged(paths)
    onRepositoryChanged()
  },
  onNotice: showNotice,
  onPrompt: (request) => palette.openPrompt(request),
  onOpenFile: (filePath, panelId) => navigator.open(filePath, { panelId }),
  onSaveAllAndClose: () => {
    void documents.saveAll().then((isSaved) => {
      if (isSaved) persistence.send({ type: 'savedAll' })
    })
  },
})

const view: CanvasView = new CanvasView(store, {
  onOpenExternal: (url) => persistence.openExternal(url),
  onCheckEmbeddable: (url) => persistence.checkEmbeddable(url),
  onResolveBrowserUrl: (id, url) => persistence.resolveBrowserUrl(id, url),
  onReleaseBrowserUrl: (id) => persistence.releaseBrowserUrl(id),
  onBrowserAlert: (message) => persistence.showBrowserAlert(message),
  onOpenDevTools: () => persistence.openDevTools(),
  onCustomizeLaunchers: () =>
    launcherSettings.open(settings.customLaunchersGlobal, settings.customLaunchersWorkspace),
  terminals: persistence.terminals,
  files: { documents, navigator },
})

navigator.onSelect = (panelId, tab, selection) => view.selectText(panelId, tab, selection)

const explorer = new ExplorerView(store, navigator, documents, gitState)
const sourceControl = new SourceControlView(navigator, documents, gitState)
const gitGraph = new GitGraphView(navigator)
const sidebar = new Sidebar({ explorer, sourceControl, gitGraph })
workbench.append(sidebar.element, canvasEl)

gitState.subscribe(() => {
  const { status } = gitState
  const paths = [
    ...(status?.conflicts ?? []),
    ...(status?.staged ?? []),
    ...(status?.unstaged ?? []),
  ].map((change) => change.path)
  sidebar.setBadge('sourceControl', new Set(paths).size)
})

store.subscribe(({ nodes, focusedNodeId }, previous) => {
  const node = focusedNodeId ? nodes[focusedNodeId] : undefined
  if (node?.kind !== 'file' || !node.filePath || nodes === previous.nodes) return
  palette.noteOpened(filePathOfTab(node.filePath))
})

function onRepositoryChanged(): void {
  gitState.scheduleRefresh()
  gitGraph.onRepositoryChanged()
  view.onRepositoryChanged()
}

const spaces: SpaceManager = new SpaceManager(canvasEl, store, view)

const launcherSettings = new LauncherSettingsDialog((scopes) =>
  persistence.setCustomLaunchers(scopes),
)
const portKiller = new PortKillerDialog(persistence.ports)
const actionsPanel = new ActionsPanel(persistence.actions)

const menuBar = new MenuBar(runCommand)
const updateButton = new UpdateButton(runCommand)

new CanvasToolbar(app, store, spaces, {
  menuBar: isMac ? undefined : menuBar.element,
  updateButton: updateButton.element,
  onOpenPortKiller: () => portKiller.open(),
  onToggleActions: (anchor) => actionsPanel.toggle(anchor),
})

const palette = new Palette(paletteCommands, (filePath) => navigator.open(filePath))

const gitCommands = new GitCommands({
  store,
  documents,
  navigator,
  gitState,
  sourceControl,
  palette,
  focusedFile,
  focusedFileEditor: () => view.focusedFileEditor(),
  openFolder: (folder) =>
    persistence.send({ type: 'runCommand', command: 'openFolderPath', action: folder }),
  onRepositoryChanged,
})

function paletteCommands(): PaletteCommand[] {
  const command = (label: string, name: string): PaletteCommand => {
    const binding = KEYBINDINGS.find((candidate) => candidate.command === name)
    return {
      label,
      shortcut: binding && describeAccelerator(binding.accelerator, isMac),
      run: () => runCommand(name),
    }
  }
  const focusedId = store.getState().focusedNodeId
  const panelCommands = focusedId
    ? AVAILABLE_KINDS.map((kind) => ({
        label: english('panelToKind', english(NODE_KIND_LABEL[kind])),
        run: () => store.setPanelKind(focusedId, kind),
      }))
    : []
  return [
    command(english('goToFile'), 'quickOpen'),
    command(english('findInFiles'), 'findInFiles'),
    command(english('openFolder'), 'openFolder'),
    command(english('newWindow'), 'newWindow'),
    command(english('save'), 'saveFile'),
    command(english('saveAll'), 'saveAllFiles'),
    command(english('closeTabCommand'), 'closeTab'),
    command(english('toggleSidebar'), 'toggleSidebar'),
    command(english('explorer'), 'showExplorer'),
    command(english('sourceControl'), 'showSourceControl'),
    command(english('gitGraph'), 'showGitGraph'),
    ...panelCommands,
    command(english('toggleSinglePanel'), 'toggleSinglePanel'),
    command(english('nextSpace'), 'nextSpace'),
    command(english('previousSpace'), 'previousSpace'),
    { label: english('portKillerOpen'), run: () => portKiller.open() },
    command(english('exportLayout'), 'export'),
    command(english('importLayout'), 'import'),
    command(english('checkForUpdates'), 'checkForUpdates'),
    ...gitCommands
      .available()
      .map(({ id, label }) => ({ label, run: () => void gitCommands.run(id) })),
  ]
}

canvasEl.addEventListener('dragover', (event) => {
  if (!event.dataTransfer) return
  event.preventDefault()
  event.dataTransfer.dropEffect = event.dataTransfer.types.includes(TAB_DRAG_TYPE) ? 'move' : 'copy'
})

const quoteForShell = (path: string): string =>
  isMac ? `'${path.replaceAll("'", `'\\''`)}'` : `"${path}"`

async function dropPath(entry: DirectoryEntry, panelId: string): Promise<void> {
  if (store.getState().nodes[panelId]?.kind === 'terminal') {
    const path = await window.hostBridge.request('files.absolutePath', entry.path)
    persistence.terminals.input(panelId, `${quoteForShell(path)} `)
    store.focusNode(panelId)
  } else if (!entry.isDirectory) {
    navigator.open(entry.path, { panelId })
  }
}

canvasEl.addEventListener('drop', (event) => {
  const { dataTransfer } = event
  const target = event.target as HTMLElement
  const panelId = target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
  if (!dataTransfer) return
  event.preventDefault()
  event.stopPropagation()
  if (!panelId) return

  const draggedTab = dataTransfer.getData(TAB_DRAG_TYPE)
  if (draggedTab) {
    const { tab, panelId: fromId } = JSON.parse(draggedTab) as { tab: string; panelId: string }
    const index = target.closest<HTMLElement>('.file-tab')?.dataset.tabIndex
    store.moveTab(tab, fromId, panelId, index === undefined ? undefined : Number(index))
    return
  }
  const draggedPath = dataTransfer.getData(PATH_DRAG_TYPE)
  if (draggedPath) {
    void dropPath(JSON.parse(draggedPath) as DirectoryEntry, panelId)
    return
  }
  const uris = [...dataTransfer.files]
    .map((file) => window.hostBridge.pathForFile(file))
    .filter(Boolean)
    .map((path) => `file://${path.replaceAll('\\', '/').split('/').map(encodeURIComponent).join('/')}`)
  if (uris.length > 0) persistence.dropFiles(uris, panelId)
})

function focusedFile(): { panelId: string; tab: string } | null {
  const { focusedNodeId, nodes } = store.getState()
  const node = focusedNodeId ? nodes[focusedNodeId] : undefined
  return node?.kind === 'file' && node.filePath ? { panelId: node.id, tab: node.filePath } : null
}

function runCommand(command: string, action?: string): void {
  const file = focusedFile()
  switch (command) {
    case 'openFolder':
    case 'newWindow':
    case 'openRecent':
    case 'closeWindow':
    case 'quit':
    case 'checkForUpdates':
    case 'restartToUpdate':
    case 'toggleFullScreen':
    case 'toggleDevTools':
      persistence.send({ type: 'runCommand', command, action })
      break
    case 'edit': {
      const terminal = view.focusedTerminal()
      if (terminal) terminal.runEditCommand(action ?? '')
      else persistence.send({ type: 'runCommand', command, action })
      break
    }
    case 'quickOpen':
      palette.openFiles()
      break
    case 'commandPalette':
      palette.openCommands()
      break
    case 'saveFile':
      if (file) void documents.save(filePathOfTab(file.tab))
      break
    case 'saveAllFiles':
      void documents.saveAll()
      break
    case 'closeTab':
      if (file) void navigator.close(file.panelId, [file.tab])
      break
    case 'toggleSidebar':
      sidebar.toggle()
      break
    case 'showExplorer':
      sidebar.show('explorer')
      break
    case 'findInFiles': {
      const selected = view.focusedFileEditor()?.selectedText()
      sidebar.show('explorer')
      explorer.openSearch(selected)
      break
    }
    case 'showSourceControl':
      sidebar.show('sourceControl')
      break
    case 'showGitGraph':
      sidebar.show('gitGraph')
      break
    case 'toggleSinglePanel':
      store.toggleSinglePanel()
      break
    case 'nextSpace':
      spaces.switchSpace(+1)
      break
    case 'previousSpace':
      spaces.switchSpace(-1)
      break
    case 'export':
      persistence.exportDocument()
      break
    case 'import':
      persistence.requestImport()
      break
    case 'browserShortcut':
      if (isBrowserShortcut(action)) view.runBrowserShortcut(action)
      break
  }
}

function isTyping(): boolean {
  const active = document.activeElement
  return (
    active instanceof HTMLElement &&
    (active.matches('textarea, input') ||
      active.isContentEditable ||
      active.closest('.monaco-editor') !== null)
  )
}

// word-wise caret movement: Option on macOS, Ctrl elsewhere
function movesCaret(event: KeyboardEvent): boolean {
  const isInTerminal = document.activeElement?.closest('.xterm') != null
  return isTyping() && !isInTerminal && (isMac ? event.altKey : event.ctrlKey)
}

function focusNextPanel(direction: 1 | -1): void {
  const space = store.activeSpace()
  if (!space) return
  const panels = visiblePanels(space)
  const focusedSlot = panels.findIndex((id) => id === store.getState().focusedNodeId)
  const nextSlot =
    focusedSlot === -1 ? 0 : (focusedSlot + direction + panels.length) % panels.length
  store.focusNode(panels[nextSlot])
}

window.addEventListener('keydown', (event) => {
  if (
    (event.ctrlKey || event.altKey) &&
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
  ) {
    if (movesCaret(event)) return
    event.preventDefault()
    spaces.switchSpace(event.key === 'ArrowRight' ? +1 : -1)
    return
  }

  const { focusedNodeId, nodes } = store.getState()
  if (focusedNodeId && nodes[focusedNodeId]?.kind === 'browser') return
  // buttons keep native Tab order
  if (isTyping() || document.activeElement instanceof HTMLButtonElement) return
  if (document.activeElement?.closest('.sidebar')) return

  if (event.key === 'Escape') store.unfocus()
  if (event.key === 'Tab') {
    event.preventDefault()
    focusNextPanel(event.shiftKey ? -1 : 1)
  }
})

persistence.ready()
