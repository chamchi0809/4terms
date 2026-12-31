import { KEYBINDINGS, describeAccelerator } from '../shared/keybindings'
import type { MenuItem } from './contextMenu'
import { closeContextMenu, openContextMenu } from './contextMenu'
import { createElement } from './dom'
import type { MessageKey } from './i18n'
import { t } from './i18n'

type RunCommand = (command: string, action?: string) => void

/** Windows and Linux only; macOS has its own menu bar (main/main.ts). */
export class MenuBar {
  readonly element = createElement('div', 'menu-bar')
  private openButton: HTMLElement | null = null
  private recentFolders: string[] = []

  constructor(private readonly run: RunCommand) {
    this.element.setAttribute('role', 'menubar')
    this.addMenu('menuFile', () => [
      this.command('newWindow', 'newWindow'),
      this.command('openFolder', 'openFolder'),
      ...this.recentItems(),
      this.command('save', 'saveFile'),
      this.command('saveAll', 'saveAllFiles'),
      this.command('exportLayout', 'export'),
      this.command('importLayout', 'import'),
      this.command('closeTabCommand', 'closeTab'),
      this.command('closeWindow', 'closeWindow'),
      this.command('checkForUpdates', 'checkForUpdates'),
      this.command('quit', 'quit'),
    ])
    this.addMenu('menuEdit', () => [
      this.edit('undo', 'Ctrl+Z'),
      this.edit('redo', 'Ctrl+Y'),
      this.edit('cut', 'Ctrl+X'),
      this.edit('copy', 'Ctrl+C'),
      this.edit('paste', 'Ctrl+V'),
      this.edit('selectAll', 'Ctrl+A'),
    ])
    this.addMenu('menuView', () => [
      this.command('showCommands', 'commandPalette'),
      this.command('explorer', 'showExplorer'),
      this.command('sourceControl', 'showSourceControl'),
      this.command('gitGraph', 'showGitGraph'),
      this.command('toggleSidebar', 'toggleSidebar'),
      this.command('toggleSinglePanel', 'toggleSinglePanel'),
      this.command('toggleFullScreen', 'toggleFullScreen'),
      this.command('toggleDevTools', 'toggleDevTools'),
    ])
    this.addMenu('menuGo', () => [
      this.command('goToFile', 'quickOpen'),
      this.command('findInFiles', 'findInFiles'),
      this.command('previousSpace', 'previousSpace'),
      this.command('nextSpace', 'nextSpace'),
    ])
  }

  setRecentFolders(folders: string[]): void {
    this.recentFolders = folders
  }

  private addMenu(label: MessageKey, items: () => MenuItem[]): void {
    const button = createElement('button', 'menu-bar-item', t(label))
    button.setAttribute('aria-haspopup', 'menu')
    const open = (): void => {
      openContextMenu(button, items(), window.innerHeight - 40, {
        element: this.element,
        onClose: () => {
          button.classList.remove('is-open')
          this.openButton = null
        },
      })
      button.classList.add('is-open')
      this.openButton = button
    }
    // keeps focus where the edit commands should land
    button.addEventListener('mousedown', (event) => event.preventDefault())
    button.addEventListener('click', () => {
      if (this.openButton === button) closeContextMenu()
      else open()
    })
    button.addEventListener('mouseenter', () => {
      if (this.openButton && this.openButton !== button) open()
    })
    this.element.append(button)
  }

  private command(label: MessageKey, command: string): MenuItem {
    const binding = KEYBINDINGS.find((candidate) => candidate.command === command)
    return {
      label: t(label),
      shortcut: binding && describeAccelerator(binding.accelerator, false),
      onSelect: () => this.run(command),
    }
  }

  private edit(action: MessageKey, shortcut: string): MenuItem {
    return { label: t(action), shortcut, onSelect: () => this.run('edit', action) }
  }

  private recentItems(): MenuItem[] {
    if (this.recentFolders.length === 0) return []
    return [
      { label: t('openRecent') },
      ...this.recentFolders.map((folder) => ({
        label: folder,
        depth: 1,
        onSelect: () => this.run('openRecent', folder),
      })),
    ]
  }
}
