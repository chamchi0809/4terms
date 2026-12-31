import { describeAccelerator } from '../shared/keybindings'
import type { DiffTab, GitChange, GitSyncOperation, LineTotal } from '../shared/protocol'
import { encodeDiffTab } from '../shared/protocol'
import { createChangeRow, onActivate } from './changeRow'
import { confirmDialog } from './confirmDialog'
import { openContextMenu } from './contextMenu'
import type { Documents } from './documents'
import { createButton, createElement, errorText } from './dom'
import type { FileNavigator } from './fileNavigator'
import type { GitState } from './gitState'
import { t } from './i18n'
import type { MessageKey } from './i18n'
import { icons } from './icons'
import { showNotice } from './notices'
import type { SidebarView } from './sidebar'
import { createOpenFolderPrompt } from './sidebar'
import { fileBaseName } from './types'

type Section = 'conflicts' | 'staged' | 'changes'
type ToolbarOperation = Exclude<GitSyncOperation, 'sync'>

export class SourceControlView implements SidebarView {
  readonly element = createElement('div', 'source-control')
  readonly actions: HTMLButtonElement[]
  private readonly branchRow = createElement('div', 'branch-row')
  private readonly messageInput = createElement('textarea', 'commit-message')
  private readonly commitButton: HTMLButtonElement
  private readonly commitMenuButton: HTMLButtonElement
  private readonly form = createElement('div', 'commit-form')
  private readonly lists = createElement('div', 'change-lists')
  private readonly collapsed = new Set<Section>()
  private folder: string | null = null
  private isBusy = false

  constructor(
    private readonly navigator: FileNavigator,
    private readonly documents: Documents,
    private readonly gitState: GitState,
  ) {
    const syncButton = (operation: ToolbarOperation, icon: string): HTMLButtonElement =>
      createButton('cnode-btn', t(operation), () => void this.sync(operation), icon)
    this.actions = [
      syncButton('fetch', icons.cloudDown),
      syncButton('pull', icons.arrowDown),
      syncButton('push', icons.arrowUp),
      createButton('cnode-btn', t('refresh'), () => void gitState.refresh(), icons.refresh),
    ]
    this.commitButton = createButton(
      'dialog-btn dialog-btn-primary',
      t('commit'),
      () => void (this.pendingSync() ? this.sync('sync') : this.commit()),
    )
    this.commitMenuButton = createButton(
      'dialog-btn dialog-btn-primary commit-more',
      t('commitMore'),
      () =>
        openContextMenu(this.commitMenuButton, [
          { label: t('commit'), onSelect: () => void this.commit() },
          { label: t('commitAndPush'), onSelect: () => void this.commit('push') },
          { label: t('commitAndSync'), onSelect: () => void this.commit('sync') },
        ]),
      icons.chevronDown,
    )
    const isMac = window.hostBridge.platform === 'darwin'
    this.messageInput.placeholder = t(
      'commitPlaceholder',
      describeAccelerator('CmdOrCtrl+Enter', isMac),
    )
    this.messageInput.rows = 3
    this.messageInput.spellcheck = false
    this.messageInput.addEventListener('input', () => this.syncCommitButton())
    this.messageInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !(isMac ? event.metaKey : event.ctrlKey)) return
      event.preventDefault()
      void this.commit()
    })
    const buttons = createElement('div', 'commit-buttons')
    buttons.append(this.commitButton, this.commitMenuButton)
    this.form.append(this.messageInput, buttons)
    this.element.append(this.branchRow, this.form, this.lists)
    gitState.subscribe(() => this.render())
  }

  setFolder(folder: string | null): void {
    this.folder = folder
    this.render()
  }

  onShown(): void {
    this.gitState.scheduleRefresh()
  }

  focus(): void {
    this.messageInput.focus()
  }

  get message(): string {
    return this.messageInput.value
  }

  set message(message: string) {
    this.messageInput.value = message
    this.syncCommitButton()
  }

  async run(operation: () => Promise<unknown>): Promise<boolean> {
    if (this.isBusy) {
      showNotice('info', t('gitBusy'))
      return false
    }
    this.setBusy(true)
    try {
      await operation()
      return true
    } catch (error) {
      showNotice('error', errorText(error))
      return false
    } finally {
      this.setBusy(false)
      await this.gitState.refresh()
    }
  }

  private setBusy(isBusy: boolean): void {
    this.isBusy = isBusy
    this.element.classList.toggle('is-busy', isBusy)
    for (const button of this.actions) button.disabled = isBusy || !this.gitState.status
    this.syncCommitButton()
  }

  private sync(operation: GitSyncOperation): Promise<boolean> {
    return this.run(() => window.hostBridge.request('git.sync', operation))
  }

  /** Label of the sync offered in place of a commit, null while there is something to commit. */
  private pendingSync(): string | null {
    const { status } = this.gitState
    if (!status?.branch || !status.headCommit) return null
    if (status.staged.length + status.unstaged.length + status.conflicts.length > 0) return null
    if (!status.upstream) return status.hasOrigin ? t('publishBranch') : null
    const counts = [
      status.behind > 0 ? `↓${status.behind}` : '',
      status.ahead > 0 ? `↑${status.ahead}` : '',
    ].filter(Boolean)
    return counts.length > 0 ? `${t('syncChanges')} ${counts.join(' ')}` : null
  }

  private canCommit(): boolean {
    const { status } = this.gitState
    return (
      !this.isBusy &&
      !!status &&
      status.staged.length + status.unstaged.length > 0 &&
      status.conflicts.length === 0 &&
      !!this.messageInput.value.trim()
    )
  }

  private syncCommitButton(): void {
    const { status } = this.gitState
    const pendingSync = this.pendingSync()
    const isCommitAll = !status?.staged.length && !!status?.unstaged.length
    const label = pendingSync ?? t(isCommitAll ? 'commitAll' : 'commit')
    this.commitButton.textContent = label
    this.commitButton.title = label
    this.commitButton.setAttribute('aria-label', label)
    this.commitButton.disabled = pendingSync ? this.isBusy : !this.canCommit()
    this.commitMenuButton.hidden = !!pendingSync
    this.commitMenuButton.disabled = !this.canCommit()
  }

  private async commit(followUp?: 'push' | 'sync'): Promise<void> {
    if (!this.canCommit() || !this.gitState.status) return
    const { staged, unstaged } = this.gitState.status
    const message = this.messageInput.value.trim()
    const isCommitted = await this.run(async () => {
      if (staged.length === 0) await window.hostBridge.request('git.stage', unstaged)
      await window.hostBridge.request('git.commit', message)
    })
    if (!isCommitted) return
    this.messageInput.value = ''
    this.syncCommitButton()
    if (followUp) await this.sync(followUp)
  }

  async discard(changes: GitChange[]): Promise<void> {
    const choice = await confirmDialog(
      changes.length === 1
        ? t('discardConfirm', fileBaseName(changes[0].path))
        : t('discardManyConfirm', changes.length),
      t('discardDetail'),
      [{ value: 'discard', label: t('discard'), isDanger: true }],
    )
    if (!choice) return
    const isDiscarded = await this.run(() => window.hostBridge.request('git.discard', changes))
    if (isDiscarded) this.documents.onFilesChanged(changes.map((change) => change.filePath))
  }

  private render(): void {
    if (!this.folder) {
      this.element.replaceChildren(createOpenFolderPrompt())
      return
    }
    const { status, isLoaded } = this.gitState
    if (!status) {
      this.element.replaceChildren(
        createElement('div', 'sidebar-empty', isLoaded ? t('noRepository') : ''),
      )
      this.setBusy(this.isBusy)
      return
    }
    if (!this.form.isConnected || this.element.firstChild !== this.branchRow) {
      this.element.replaceChildren(this.branchRow, this.form, this.lists)
    }
    this.branchRow.innerHTML = icons.gitBranch
    this.branchRow.append(createElement('span', 'branch-name', status.branch ?? t('detachedHead')))
    if (status.ahead > 0) {
      this.branchRow.append(createElement('span', 'branch-count is-ahead', `↑${status.ahead}`))
    }
    if (status.behind > 0) {
      this.branchRow.append(createElement('span', 'branch-count is-behind', `↓${status.behind}`))
    }
    this.setBusy(this.isBusy)

    const scrollTop = this.lists.scrollTop
    const sections = [
      this.createSection('conflicts', status.conflicts),
      this.createSection('staged', status.staged, status.stagedLines),
      this.createSection('changes', status.unstaged, status.unstagedLines),
    ].filter((section) => section !== null)
    this.lists.replaceChildren(
      ...(sections.length > 0
        ? sections
        : [createElement('div', 'sidebar-empty', t('noChanges'))]),
    )
    this.lists.scrollTop = scrollTop
  }

  private createSection(
    section: Section,
    changes: GitChange[],
    lines: LineTotal | null = null,
  ): HTMLElement | null {
    if (changes.length === 0) return null
    const isCollapsed = this.collapsed.has(section)
    const element = createElement('section', 'change-section')
    const head = createElement('div', 'section-head')
    const toggle = createButton('section-toggle', t(section), () => {
      if (!this.collapsed.delete(section)) this.collapsed.add(section)
      this.render()
    })
    toggle.setAttribute('aria-expanded', String(!isCollapsed))
    const twisty = createElement('span', 'tree-twisty')
    twisty.innerHTML = icons.chevronRight
    twisty.classList.toggle('is-open', !isCollapsed)
    toggle.prepend(twisty)
    toggle.append(createElement('span', 'section-count', String(changes.length)))
    if (lines) {
      toggle.append(
        createElement('span', 'lines-added', `+${lines.added}`),
        createElement('span', 'lines-removed', `−${lines.removed}`),
      )
    }
    head.append(toggle, ...this.actionButtons(section, changes, true))
    element.appendChild(head)
    if (!isCollapsed) {
      element.append(
        ...changes.map((change) => {
          const row = createChangeRow(change, this.actionButtons(section, [change], false))
          onActivate(row, (isPreview) => this.openChange(section, change, isPreview))
          return row
        }),
      )
    }
    return element
  }

  private actionButtons(section: Section, changes: GitChange[], isAll: boolean): HTMLElement[] {
    const button = (key: MessageKey, icon: string, onClick: () => void): HTMLButtonElement =>
      createButton('change-action', t(key), onClick, icon)
    const stage = button(isAll ? 'stageAll' : 'stage', icons.plus, () => {
      void this.run(() => window.hostBridge.request('git.stage', changes))
    })
    if (section === 'conflicts') return isAll ? [] : [stage]
    if (section === 'staged') {
      return [
        button(isAll ? 'unstageAll' : 'unstage', icons.minus, () => {
          void this.run(() => window.hostBridge.request('git.unstage', changes))
        }),
      ]
    }
    return [
      button(isAll ? 'discardAll' : 'discard', icons.arrowBackUp, () => void this.discard(changes)),
      stage,
    ]
  }

  openChange(section: Section, change: GitChange, isPreview: boolean): void {
    // conflict markers are resolved in the file itself
    if (section === 'conflicts') {
      this.navigator.open(change.filePath, { isPreview })
      return
    }
    const diff: DiffTab = {
      source: section === 'staged' ? 'staged' : 'working',
      path: change.path,
      originalPath: change.originalPath,
      filePath: change.filePath,
    }
    const isNewFile = section === 'changes' && change.code === '?'
    this.navigator.open(isNewFile ? change.filePath : encodeDiffTab(diff), { isPreview })
  }
}
