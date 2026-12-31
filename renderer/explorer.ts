import type { DirectoryEntry, GitChange } from '../shared/protocol'
import { confirmDialog } from './confirmDialog'
import { openContextMenu } from './contextMenu'
import type { Documents } from './documents'
import { createButton, createElement, errorText } from './dom'
import { createFileIcon, createFolderIcon } from './fileIcons'
import type { FileNavigator } from './fileNavigator'
import type { GitState } from './gitState'
import { t } from './i18n'
import { icons } from './icons'
import { showNotice } from './notices'
import { SearchView } from './searchView'
import type { SidebarView } from './sidebar'
import { createOpenFolderPrompt } from './sidebar'
import type { CanvasStore } from './store'
import { fileBaseName } from './types'

export const PATH_DRAG_TYPE = 'application/x-4terms-path'

interface VisibleRow {
  entry: DirectoryEntry
  depth: number
}

type InlineInput =
  | { kind: 'create'; parent: string; isDirectory: boolean }
  | { kind: 'rename'; path: string }

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const joinPath = (directory: string, name: string): string =>
  directory ? `${directory}/${name}` : name

export class ExplorerView implements SidebarView {
  readonly element = createElement('div', 'explorer')
  readonly actions: HTMLElement[]
  private readonly tree = createElement('div', 'tree')
  private readonly search: SearchView
  private readonly children = new Map<string, DirectoryEntry[]>()
  private readonly expanded = new Set<string>()
  private rows: VisibleRow[] = []
  private selectedPath: string | null = null
  private inlineInput: InlineInput | null = null
  private folder: string | null = null
  private changeByPath = new Map<string, GitChange['code']>()
  private changedDirectories = new Set<string>()

  constructor(
    private readonly store: CanvasStore,
    private readonly navigator: FileNavigator,
    private readonly documents: Documents,
    private readonly gitState: GitState,
  ) {
    this.search = new SearchView(navigator, () => this.closeSearch())
    this.search.element.hidden = true
    this.actions = [
      createButton('cnode-btn', t('findInFiles'), () => this.toggleSearch(), icons.search),
      createButton('cnode-btn', t('newFile'), () => void this.startCreating(false), icons.filePlus),
      createButton('cnode-btn', t('newFolder'), () => void this.startCreating(true), icons.folderPlus),
      createButton('cnode-btn', t('refresh'), () => this.refresh(), icons.refresh),
      createButton('cnode-btn', t('collapseAll'), () => this.collapseAll(), icons.fold),
    ]
    this.tree.tabIndex = 0
    this.tree.setAttribute('role', 'tree')
    this.tree.setAttribute('aria-label', t('explorer'))
    this.element.append(this.search.element, this.tree)
    this.attachEvents()
    gitState.subscribe(() => this.applyGitStatus())
    store.subscribe((next, previous) => {
      const activeFile = ({ nodes, focusedNodeId }: typeof next): string | undefined => {
        const node = focusedNodeId ? nodes[focusedNodeId] : undefined
        return node?.kind === 'file' ? node.filePath : undefined
      }
      const filePath = activeFile(next)
      if (filePath && filePath !== activeFile(previous)) void this.reveal(filePath)
    })
  }

  setFolder(folder: string | null): void {
    this.folder = folder
    for (const button of this.actions as HTMLButtonElement[]) button.disabled = !folder
    if (!folder) {
      this.element.replaceChildren(createOpenFolderPrompt())
      return
    }
    this.element.replaceChildren(this.search.element, this.tree)
    void this.reload()
  }

  onShown(): void {}

  focus(): void {
    if (this.tree.hidden) this.search.open()
    else this.tree.focus()
  }

  openSearch(text?: string): void {
    if (!this.folder) return
    this.search.element.hidden = false
    this.tree.hidden = true
    this.search.open(text)
  }

  private closeSearch(): void {
    this.search.close()
    this.search.element.hidden = true
    this.tree.hidden = false
    this.tree.focus()
  }

  private toggleSearch(): void {
    if (this.tree.hidden) this.closeSearch()
    else this.openSearch()
  }

  private async readDirectory(directory: string): Promise<void> {
    try {
      this.children.set(directory, await window.hostBridge.request('files.readDirectory', directory))
    } catch {
      this.children.delete(directory)
      this.expanded.delete(directory)
    }
  }

  private refresh(): void {
    if (this.tree.hidden) void this.search.run()
    void this.reload()
  }

  async reload(): Promise<void> {
    if (!this.folder) return
    await Promise.all(['', ...this.expanded].map((directory) => this.readDirectory(directory)))
    this.render()
  }

  async onFilesChanged(paths: string[] | null): Promise<void> {
    if (!this.folder) return
    if (!paths) return this.reload()
    const directories = new Set(
      paths.filter((path) => !path.startsWith('.git/')).flatMap((path) => [parentOf(path), path]),
    )
    const affected = [...directories].filter((directory) => this.children.has(directory))
    if (affected.length === 0) return
    await Promise.all(affected.map((directory) => this.readDirectory(directory)))
    this.render()
  }

  private applyGitStatus(): void {
    const { status } = this.gitState
    this.changeByPath = new Map()
    this.changedDirectories = new Set()
    for (const change of [
      ...(status?.staged ?? []),
      ...(status?.unstaged ?? []),
      ...(status?.conflicts ?? []),
    ]) {
      this.changeByPath.set(change.filePath, change.code)
      for (let path = parentOf(change.filePath); path; path = parentOf(path)) {
        this.changedDirectories.add(path)
      }
    }
    this.render()
  }

  private visibleRows(directory = '', depth = 0): VisibleRow[] {
    return (this.children.get(directory) ?? []).flatMap((entry) => [
      { entry, depth },
      ...(entry.isDirectory && this.expanded.has(entry.path)
        ? this.visibleRows(entry.path, depth + 1)
        : []),
    ])
  }

  private render(): void {
    if (!this.folder || this.tree.querySelector('input')) return
    this.rows = this.visibleRows()
    const { inlineInput } = this
    const elements: HTMLElement[] = []
    if (inlineInput?.kind === 'create' && !inlineInput.parent) {
      elements.push(this.createInputRow(0, inlineInput.isDirectory))
    }
    for (const { entry, depth } of this.rows) {
      if (inlineInput?.kind === 'rename' && inlineInput.path === entry.path) {
        elements.push(this.createInputRow(depth, entry.isDirectory, entry.name))
        continue
      }
      elements.push(this.createRow(entry, depth))
      if (inlineInput?.kind === 'create' && inlineInput.parent === entry.path) {
        elements.push(this.createInputRow(depth + 1, inlineInput.isDirectory))
      }
    }
    this.tree.replaceChildren(...elements)
    const input = this.tree.querySelector('input')
    if (input) {
      input.focus()
      const extensionStart = input.value.lastIndexOf('.')
      input.setSelectionRange(0, extensionStart > 0 ? extensionStart : input.value.length)
    }
  }

  private createRow(entry: DirectoryEntry, depth: number): HTMLElement {
    const isExpanded = this.expanded.has(entry.path)
    const row = createElement('div', 'tree-row')
    row.dataset.path = entry.path
    row.draggable = true
    row.style.setProperty('--depth', String(depth))
    row.title = entry.path
    row.setAttribute('role', 'treeitem')
    row.setAttribute('aria-level', String(depth + 1))
    row.setAttribute('aria-selected', String(entry.path === this.selectedPath))
    row.classList.toggle('is-selected', entry.path === this.selectedPath)
    row.classList.toggle('is-ignored', entry.isIgnored)
    const twisty = createElement('span', 'tree-twisty')
    if (entry.isDirectory) {
      row.setAttribute('aria-expanded', String(isExpanded))
      twisty.innerHTML = icons.chevronRight
      twisty.classList.toggle('is-open', isExpanded)
    }
    row.append(
      twisty,
      entry.isDirectory ? createFolderIcon(entry.name, isExpanded) : createFileIcon(entry.name),
      createElement('span', 'tree-name', entry.name),
    )
    const code = this.changeByPath.get(entry.path)
    if (code) {
      row.dataset.change = code
      row.appendChild(createElement('span', 'change-code', code === '?' ? 'U' : code))
    } else if (entry.isDirectory && this.changedDirectories.has(entry.path)) {
      row.classList.add('has-changes')
    }
    return row
  }

  private createInputRow(depth: number, isDirectory: boolean, value = ''): HTMLElement {
    const row = createElement('div', 'tree-row is-editing')
    row.style.setProperty('--depth', String(depth))
    const input = createElement('input', 'tree-input')
    input.value = value
    input.spellcheck = false
    input.setAttribute('aria-label', t(value ? 'rename' : isDirectory ? 'newFolder' : 'newFile'))
    let isFinished = false
    const finish = (isAccepted: boolean): void => {
      if (isFinished) return
      isFinished = true
      const request = this.inlineInput
      const name = input.value.trim()
      this.inlineInput = null
      input.remove()
      this.render()
      if (isAccepted && request && name && name !== value) void this.applyInput(request, name)
    }
    input.addEventListener('keydown', (event) => {
      event.stopPropagation()
      if (event.isComposing) return
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault()
        finish(event.key === 'Enter')
        this.tree.focus()
      }
    })
    input.addEventListener('blur', () => finish(true))
    row.append(
      createElement('span', 'tree-twisty'),
      isDirectory ? createFolderIcon(value, false) : createFileIcon(value),
      input,
    )
    return row
  }

  private async applyInput(request: InlineInput, name: string): Promise<void> {
    try {
      if (request.kind === 'create') {
        const path = joinPath(request.parent, name)
        await window.hostBridge.request('files.create', path, request.isDirectory)
        this.selectedPath = path
        if (request.isDirectory) this.expanded.add(path)
        await this.reload()
        if (!request.isDirectory) this.navigator.open(path)
      } else {
        await this.rename(request.path, joinPath(parentOf(request.path), name))
      }
    } catch (error) {
      showNotice('error', errorText(error))
    }
  }

  private async rename(from: string, to: string): Promise<void> {
    await window.hostBridge.request('files.rename', from, to)
    // documents first: the store change releases paths no tab refers to
    this.documents.renamePaths(from, to)
    this.store.renameFilePaths(from, to)
    if (this.expanded.delete(from)) this.expanded.add(to)
    this.selectedPath = to
    await this.reload()
  }

  private entryAt(path: string | null): DirectoryEntry | undefined {
    return this.rows.find(({ entry }) => entry.path === path)?.entry
  }

  private async startCreating(isDirectory: boolean, target = this.entryAt(this.selectedPath)): Promise<void> {
    if (this.tree.hidden) this.closeSearch()
    const parent = target ? (target.isDirectory ? target.path : parentOf(target.path)) : ''
    if (parent) {
      this.expanded.add(parent)
      if (!this.children.has(parent)) await this.readDirectory(parent)
    }
    this.inlineInput = { kind: 'create', parent, isDirectory }
    this.render()
  }

  private startRenaming(path: string): void {
    this.inlineInput = { kind: 'rename', path }
    this.render()
  }

  private async trash(entry: DirectoryEntry): Promise<void> {
    const choice = await confirmDialog(t('trashConfirm', entry.name), entry.path, [
      { value: 'trash', label: t('moveToTrash'), isDanger: true },
    ])
    if (!choice) return
    try {
      await window.hostBridge.request('files.trash', entry.path)
      this.closeSavedTabsUnder(entry.path)
      await this.reload()
    } catch (error) {
      showNotice('error', errorText(error))
    }
  }

  private closeSavedTabsUnder(trashedPath: string): void {
    for (const [panelId, node] of Object.entries(this.store.getState().nodes)) {
      for (const tab of node.openFiles ?? []) {
        const isTrashed = tab === trashedPath || tab.startsWith(`${trashedPath}/`)
        if (isTrashed && !this.documents.isDirty(tab)) this.store.closeTab(panelId, tab)
      }
    }
  }

  private collapseAll(): void {
    this.expanded.clear()
    this.render()
  }

  private async toggleDirectory(path: string): Promise<void> {
    if (this.expanded.has(path)) {
      this.expanded.delete(path)
    } else {
      this.expanded.add(path)
      await this.readDirectory(path)
    }
    this.render()
  }

  private select(path: string): void {
    this.selectedPath = path
    this.render()
    this.tree.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' })
  }

  private async reveal(filePath: string): Promise<void> {
    if (!this.folder || filePath.startsWith('/') || filePath === this.selectedPath) return
    const directories: string[] = []
    for (let path = parentOf(filePath); path; path = parentOf(path)) directories.unshift(path)
    for (const directory of directories) {
      if (!this.children.has(directory)) await this.readDirectory(directory)
      if (!this.children.has(directory)) return
      this.expanded.add(directory)
    }
    this.select(filePath)
  }

  private openMenuFor(position: { x: number; y: number }, entry?: DirectoryEntry): void {
    const create = [
      { label: t('newFile'), onSelect: () => void this.startCreating(false, entry) },
      { label: t('newFolder'), onSelect: () => void this.startCreating(true, entry) },
    ]
    if (!entry) {
      openContextMenu(position, create)
      return
    }
    const isMac = window.hostBridge.platform === 'darwin'
    openContextMenu(position, [
      ...(entry.isDirectory
        ? []
        : [{ label: t('openInPanel'), onSelect: () => this.navigator.open(entry.path) }]),
      ...create,
      { label: t('rename'), onSelect: () => this.startRenaming(entry.path) },
      {
        label: t('copyPath'),
        onSelect: () => window.hostBridge.send({ type: 'clipboard.write', text: entry.path }),
      },
      {
        label: t(isMac ? 'revealInFinder' : 'revealInFolder'),
        onSelect: () => void window.hostBridge.request('files.reveal', entry.path),
      },
      { label: t('moveToTrash'), isDanger: true, onSelect: () => void this.trash(entry) },
    ])
  }

  private attachEvents(): void {
    const { tree } = this
    const entryOf = (event: Event): DirectoryEntry | undefined =>
      this.entryAt((event.target as HTMLElement).closest<HTMLElement>('.tree-row')?.dataset.path ?? null)

    tree.addEventListener('click', (event) => {
      const entry = entryOf(event)
      if (!entry) return
      this.select(entry.path)
      if (entry.isDirectory) void this.toggleDirectory(entry.path)
      else this.navigator.open(entry.path, { isPreview: event.detail < 2 })
    })
    tree.addEventListener('contextmenu', (event) => {
      if (event.target instanceof HTMLInputElement) return
      event.preventDefault()
      const entry = entryOf(event)
      if (entry) this.select(entry.path)
      this.openMenuFor(event, entry)
    })
    tree.addEventListener('keydown', (event) => void this.onKey(event))
    tree.addEventListener('dragstart', (event) => {
      const entry = entryOf(event)
      if (!entry || !event.dataTransfer) return
      event.dataTransfer.effectAllowed = 'copyMove'
      event.dataTransfer.setData(PATH_DRAG_TYPE, JSON.stringify(entry))
    })
    this.attachMoveEvents()
  }

  private attachMoveEvents(): void {
    const { tree } = this
    const directoryAt = (event: DragEvent): string => {
      const path = (event.target as HTMLElement).closest<HTMLElement>('.tree-row')?.dataset.path
      const entry = this.entryAt(path ?? null)
      if (!entry) return ''
      return entry.isDirectory ? entry.path : parentOf(entry.path)
    }
    const highlight = (directory: string | null): void => {
      tree.classList.toggle('is-drop-target', directory === '')
      for (const row of tree.querySelectorAll<HTMLElement>('.tree-row')) {
        row.classList.toggle('is-drop-target', !!directory && row.dataset.path === directory)
      }
    }
    tree.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types.includes(PATH_DRAG_TYPE)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      highlight(directoryAt(event))
    })
    tree.addEventListener('dragleave', (event) => {
      if (!tree.contains(event.relatedTarget as Node | null)) highlight(null)
    })
    tree.addEventListener('drop', (event) => {
      highlight(null)
      const dragged = event.dataTransfer?.getData(PATH_DRAG_TYPE)
      if (!dragged) return
      event.preventDefault()
      const { path } = JSON.parse(dragged) as DirectoryEntry
      const directory = directoryAt(event)
      const target = joinPath(directory, fileBaseName(path))
      if (target === path || directory === path || directory.startsWith(`${path}/`)) return
      this.rename(path, target).catch((error) => showNotice('error', errorText(error)))
    })
  }

  private async onKey(event: KeyboardEvent): Promise<void> {
    if (event.ctrlKey || event.altKey || (event.metaKey && event.key !== 'Backspace')) return
    const index = this.rows.findIndex(({ entry }) => entry.path === this.selectedPath)
    const entry = this.rows[index]?.entry
    const isMac = window.hostBridge.platform === 'darwin'
    const selectAt = (target: number): void => {
      const row = this.rows[Math.max(0, Math.min(this.rows.length - 1, target))]
      if (row) this.select(row.entry.path)
    }
    // same keys as the VS Code explorer
    const isRename = event.key === 'F2' || (isMac && event.key === 'Enter')
    const isTrash = isMac ? event.metaKey && event.key === 'Backspace' : event.key === 'Delete'
    const handled = (): void => {
      event.preventDefault()
      event.stopPropagation()
    }
    if (event.key === 'ArrowDown') {
      handled()
      selectAt(index + 1)
    } else if (event.key === 'ArrowUp') {
      handled()
      selectAt(index - 1)
    } else if (!entry) {
      return
    } else if (event.key === 'ArrowRight') {
      handled()
      if (entry.isDirectory && !this.expanded.has(entry.path)) await this.toggleDirectory(entry.path)
      else if (entry.isDirectory) selectAt(index + 1)
    } else if (event.key === 'ArrowLeft') {
      handled()
      if (entry.isDirectory && this.expanded.has(entry.path)) await this.toggleDirectory(entry.path)
      else if (parentOf(entry.path)) this.select(parentOf(entry.path))
    } else if (isRename) {
      handled()
      this.startRenaming(entry.path)
    } else if (isTrash) {
      handled()
      await this.trash(entry)
    } else if (event.key === ' ' || event.key === 'Enter') {
      handled()
      if (entry.isDirectory) await this.toggleDirectory(entry.path)
      else this.navigator.open(entry.path, { isPreview: event.key === ' ' })
    }
  }
}
