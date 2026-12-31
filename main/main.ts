import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { BrowserWindow, Menu, app, dialog } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { KEYBINDINGS } from '../shared/keybindings'
import { message } from './messages'
import { Storage } from './storage'
import { resolveShellPath } from './terminals'
import { WorkspaceWindow } from './workspaceWindow'
import type { WorkspaceWindowHooks } from './workspaceWindow'

const MAX_RECENT_FOLDERS = 10

app.setName('4terms')

const workspaceWindows = new Set<WorkspaceWindow>()
let storage: Storage
let isQuitting = false

function adoptLoginShellPath(): void {
  if (process.platform === 'win32' || process.stdin.isTTY) return
  // launchd PATH = /usr/bin:/bin:/usr/sbin:/sbin; no gh, git-lfs, node for hooks
  try {
    const output = execFileSync(resolveShellPath(), ['-ilc', 'echo; printenv PATH'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const loginPath = output.trim().split('\n').pop()
    if (loginPath?.includes('/')) process.env.PATH = loginPath
  } catch {
    // slow or broken rc file: keep the inherited PATH
  }
}

function persistOpenFolders(): void {
  if (isQuitting || workspaceWindows.size === 0) return
  storage.updateSettings({ openFolders: [...workspaceWindows].map(({ folder }) => folder) })
}

const hooks: WorkspaceWindowHooks = {
  runAppCommand(command, source) {
    if (command === 'openFolder') void chooseFolder(source)
    else if (command === 'newWindow') openWindow(null)
    else if (command === 'closeWindow') source.window.close()
    else return false
    return true
  },
  onClosed(source) {
    workspaceWindows.delete(source)
    persistOpenFolders()
  },
  onCloseCancelled() {
    isQuitting = false
  },
}

function openWindow(folder: string | null): WorkspaceWindow {
  const existing = [...workspaceWindows].find((candidate) => folder && candidate.folder === folder)
  if (existing) {
    existing.window.show()
    existing.window.focus()
    return existing
  }
  const opened = new WorkspaceWindow(folder, storage, hooks)
  workspaceWindows.add(opened)
  if (folder) {
    const others = storage.settings.recentFolders.filter((recent) => recent !== folder)
    storage.updateSettings({ recentFolders: [folder, ...others].slice(0, MAX_RECENT_FOLDERS) })
    app.addRecentDocument(folder)
    buildMenu()
  }
  persistOpenFolders()
  return opened
}

function openFolder(folder: string, source?: WorkspaceWindow): void {
  openWindow(folder)
  if (source && source.folder === null) source.window.close()
}

async function chooseFolder(source?: WorkspaceWindow): Promise<void> {
  const options = { properties: ['openDirectory' as const, 'createDirectory' as const] }
  const { filePaths } = source
    ? await dialog.showOpenDialog(source.window, options)
    : await dialog.showOpenDialog(options)
  if (filePaths[0]) openFolder(filePaths[0], source)
}

function focusedWorkspaceWindow(): WorkspaceWindow | undefined {
  const focused = BrowserWindow.getFocusedWindow()
  return [...workspaceWindows].find(({ window }) => window === focused)
}

function runMenuCommand(command: string): void {
  const target = focusedWorkspaceWindow() ?? [...workspaceWindows][0]
  if (target) target.runCommand(command)
  else if (command === 'openFolder') void chooseFolder()
  else if (command === 'newWindow') openWindow(null)
}

function buildMenu(): void {
  const item = (label: string, command: string): MenuItemConstructorOptions => {
    const binding = KEYBINDINGS.find((candidate) => candidate.command === command)
    const isMac = process.platform === 'darwin'
    return {
      label,
      click: () => runMenuCommand(command),
      // scoped chords: a menu accelerator would fire even when out of scope
      ...(binding && (binding.scope !== 'file' || !isMac)
        ? { accelerator: binding.accelerator, registerAccelerator: false }
        : {}),
    }
  }
  const separator: MenuItemConstructorOptions = { type: 'separator' }
  const recentFolders = storage.settings.recentFolders.map(
    (folder): MenuItemConstructorOptions => ({
      label: folder,
      click: () => openFolder(folder, focusedWorkspaceWindow()),
    }),
  )

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      {
        label: message('menuFile'),
        submenu: [
          item(message('newWindow'), 'newWindow'),
          item(message('openFolder'), 'openFolder'),
          {
            label: message('openRecent'),
            submenu: recentFolders,
            enabled: recentFolders.length > 0,
          },
          separator,
          item(message('save'), 'saveFile'),
          item(message('saveAll'), 'saveAllFiles'),
          separator,
          item(message('exportLayout'), 'export'),
          item(message('importLayout'), 'import'),
          separator,
          item(message('closeTab'), 'closeTab'),
          {
            label: message('closeWindow'),
            accelerator: 'CmdOrCtrl+Shift+W',
            click: () => runMenuCommand('closeWindow'),
          },
          ...(process.platform === 'darwin' ? [] : [{ role: 'quit' as const }]),
        ],
      },
      { label: message('menuEdit'), role: 'editMenu' },
      {
        label: message('menuView'),
        submenu: [
          item(message('commandPalette'), 'commandPalette'),
          separator,
          item(message('explorer'), 'showExplorer'),
          item(message('sourceControl'), 'showSourceControl'),
          item(message('gitGraph'), 'showGitGraph'),
          item(message('toggleSidebar'), 'toggleSidebar'),
          separator,
          { role: 'togglefullscreen' },
          { role: 'toggleDevTools' },
        ],
      },
      { label: message('menuGo'), submenu: [item(message('goToFile'), 'quickOpen')] },
      {
        label: message('menuWindow'),
        role: 'window',
        submenu: [{ role: 'minimize' }, { role: 'zoom' }],
      },
    ]),
  )
}

function folderArgument(argv: string[], workingDirectory: string): string | null {
  const positional = argv.slice(1).filter((argument) => !argument.startsWith('-'))
  // `electron .`: the first one is the app itself
  for (const argument of positional.slice(app.isPackaged ? 0 : 1)) {
    const folder = path.resolve(workingDirectory, argument)
    if (fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return folder
  }
  return null
}

function openInitialWindows(): void {
  const requested = folderArgument(process.argv, process.cwd())
  if (requested) {
    openWindow(requested)
    return
  }
  const previous = storage.settings.openFolders.filter(
    (folder) => folder && fs.existsSync(folder),
  )
  for (const folder of previous.length > 0 ? previous : [null]) openWindow(folder)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv, workingDirectory) => {
    const folder = folderArgument(argv, workingDirectory)
    if (folder) openWindow(folder)
    else [...workspaceWindows][0]?.window.focus()
  })
  app.on('open-file', (event, filePath) => {
    event.preventDefault()
    void app.whenReady().then(() => {
      if (fs.statSync(filePath, { throwIfNoEntry: false })?.isDirectory()) openFolder(filePath)
    })
  })
  app.on('before-quit', () => {
    isQuitting = true
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('activate', () => {
    if (app.isReady() && workspaceWindows.size === 0) openInitialWindows()
  })
  void app.whenReady().then(() => {
    adoptLoginShellPath()
    storage = new Storage(app.getPath('userData'))
    // npm install runs the stock Electron.app
    if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, '../media/icon.png'))
    buildMenu()
    openInitialWindows()
  })
}
