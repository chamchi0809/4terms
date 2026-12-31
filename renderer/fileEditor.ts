import { describeAccelerator } from '../shared/keybindings'
import type { LineRange } from '../shared/lineChanges'
import type { DiffSource, FileReadResult } from '../shared/protocol'
import { decodeDiffTab } from '../shared/protocol'
import { BlameView } from './blame'
import { openContextMenu } from './contextMenu'
import { createReadOnlyModel } from './documents'
import type { Documents } from './documents'
import { createButton, createElement, errorText } from './dom'
import { createFileIcon } from './fileIcons'
import type { FileNavigator, TextSelection } from './fileNavigator'
import { filePathOfTab } from './fileNavigator'
import { t } from './i18n'
import type { MessageKey } from './i18n'
import { icons } from './icons'
import { EDITOR_OPTIONS, OVERFLOW_HOST, monaco } from './monacoSetup'
import type { CanvasStore } from './store'
import type { CanvasNodeState } from './types'
import { fileBaseName, fileTabsOf } from './types'

export const TAB_DRAG_TYPE = 'application/x-4terms-tab'

type ReadError = Extract<FileReadResult, { kind: 'error' }>['reason']

const READ_ERROR_TEXT: Record<ReadError, MessageKey> = {
  missing: 'fileMissing',
  binary: 'fileBinary',
  tooLarge: 'fileTooLarge',
  unreadable: 'fileUnreadable',
}

export interface FileEditorContext {
  store: CanvasStore
  documents: Documents
  navigator: FileNavigator
}

interface LoadedDiff {
  tab: string
  original: monaco.editor.ITextModel
  /** null: the working-tree document. */
  modified: monaco.editor.ITextModel | null
}

export function tabTitle(tab: string): string {
  const diff = decodeDiffTab(tab)
  if (!diff) return fileBaseName(tab)
  const commit = String(diff.commit).slice(0, 7)
  const side: Record<DiffSource, string> = {
    working: t('diffWorking'),
    staged: t('diffStaged'),
    commit,
    compare: `${commit} ↔`,
    head: 'HEAD',
    merge: 'Merge',
  }
  return `${fileBaseName(diff.path)} (${side[diff.source]})`
}

export class FileEditor {
  readonly element = createElement('div', 'cnode-file')
  private readonly tabRow = createElement('div', 'file-tabs')
  private readonly editorHost = createElement('div', 'file-editor')
  private readonly diffHost = createElement('div', 'file-editor')
  private readonly imageHost = createElement('div', 'file-image')
  private readonly image = createElement('img', '')
  private readonly statusText = createElement('div', 'file-status')
  private editor: monaco.editor.IStandaloneCodeEditor | null = null
  private blame: BlameView | null = null
  private diffEditor: monaco.editor.IStandaloneDiffEditor | null = null
  private loadedDiff: LoadedDiff | null = null
  private diffRequest = 0
  private readonly viewStates = new Map<string, monaco.editor.ICodeEditorViewState | null>()
  private shownTab: string | null = null
  private renderedTabs = ''
  private hasPendingFocus = false
  private pendingSelection: { tab: string; selection: TextSelection } | null = null
  private readonly unsubscribe: () => void

  constructor(
    private readonly panelId: string,
    private readonly context: FileEditorContext,
  ) {
    this.imageHost.appendChild(this.image)
    this.element.append(
      this.tabRow,
      this.editorHost,
      this.diffHost,
      this.imageHost,
      this.statusText,
    )
    this.tabRow.setAttribute('role', 'tablist')
    this.attachTabEvents()
    this.unsubscribe = context.documents.subscribe(() => this.refresh())
  }

  private get node(): CanvasNodeState | undefined {
    return this.context.store.getState().nodes[this.panelId]
  }

  refresh(): void {
    const { node } = this
    if (node?.kind !== 'file') return
    const { openFiles, filePath, previewFile } = fileTabsOf(node)
    if (previewFile && this.context.documents.isDirty(filePathOfTab(previewFile))) {
      this.context.store.pinTab(this.panelId, previewFile)
      return
    }
    for (const tab of this.viewStates.keys()) {
      if (!openFiles.includes(tab)) this.viewStates.delete(tab)
    }
    this.renderTabs(openFiles, filePath, previewFile)
    this.showTab(filePath ?? null)
  }

  private renderTabs(openFiles: string[], activeTab?: string, previewTab?: string): void {
    const { documents } = this.context
    const described = openFiles.map((tab) => ({
      tab,
      isActive: tab === activeTab,
      isPreview: tab === previewTab,
      isDirty: documents.isDirty(filePathOfTab(tab)),
    }))
    const key = JSON.stringify(described)
    if (key === this.renderedTabs) return
    this.renderedTabs = key

    this.tabRow.replaceChildren(
      ...described.map(({ tab, isActive, isPreview, isDirty }, index) => {
        const element = createElement('div', 'file-tab')
        element.classList.toggle('is-active', isActive)
        element.classList.toggle('is-preview', isPreview)
        element.classList.toggle('is-dirty', isDirty)
        element.classList.toggle('is-diff', !!decodeDiffTab(tab))
        element.dataset.tabIndex = String(index)
        element.draggable = true
        element.title = filePathOfTab(tab)
        element.setAttribute('role', 'tab')
        element.setAttribute('aria-selected', String(isActive))
        const close = createButton('file-tab-close', t('tabClose'), () => {}, icons.x)
        close.tabIndex = -1
        element.append(
          createFileIcon(fileBaseName(filePathOfTab(tab))),
          createElement('span', 'file-tab-name', tabTitle(tab)),
          close,
        )
        return element
      }),
    )
    this.tabRow.hidden = openFiles.length === 0
    this.tabRow.querySelector('.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  private tabAt(event: Event): string | null {
    const element = (event.target as HTMLElement).closest<HTMLElement>('.file-tab')
    if (!element || !this.node) return null
    return fileTabsOf(this.node).openFiles[Number(element.dataset.tabIndex)] ?? null
  }

  private attachTabEvents(): void {
    const { store, navigator } = this.context
    const { tabRow, panelId } = this
    tabRow.addEventListener('click', (event) => {
      const tab = this.tabAt(event)
      if (!tab) return
      if ((event.target as HTMLElement).closest('.file-tab-close')) {
        void navigator.close(panelId, [tab])
        return
      }
      store.activateTab(panelId, tab)
      if (event.detail === 2) store.pinTab(panelId, tab)
      this.focus()
    })
    tabRow.addEventListener('mousedown', (event) => {
      // middle press starts autoscroll
      if (event.button === 1) event.preventDefault()
    })
    tabRow.addEventListener('auxclick', (event) => {
      const tab = this.tabAt(event)
      if (tab && event.button === 1) void navigator.close(panelId, [tab])
    })
    tabRow.addEventListener('wheel', (event) => {
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) tabRow.scrollLeft += event.deltaY
    }, { passive: true })
    tabRow.addEventListener('contextmenu', (event) => {
      event.preventDefault()
      const tab = this.tabAt(event)
      if (tab) this.openTabMenu(event, tab)
    })
    tabRow.addEventListener('dragstart', (event) => {
      const tab = this.tabAt(event)
      if (!tab || !event.dataTransfer) return
      event.dataTransfer.effectAllowed = 'copyMove'
      event.dataTransfer.setData(TAB_DRAG_TYPE, JSON.stringify({ tab, panelId }))
    })
  }

  private openTabMenu(event: MouseEvent, tab: string): void {
    const { navigator } = this.context
    const openFiles = this.node ? fileTabsOf(this.node).openFiles : []
    const filePath = filePathOfTab(tab)
    openContextMenu(event, [
      { label: t('tabClose'), onSelect: () => void navigator.close(this.panelId, [tab]) },
      {
        label: t('tabCloseOthers'),
        onSelect: () =>
          void navigator.close(
            this.panelId,
            openFiles.filter((other) => other !== tab),
          ),
      },
      { label: t('tabCloseAll'), onSelect: () => void navigator.close(this.panelId, openFiles) },
      {
        label: t('copyPath'),
        onSelect: () => window.hostBridge.send({ type: 'clipboard.write', text: filePath }),
      },
      {
        label: t(window.hostBridge.platform === 'darwin' ? 'revealInFinder' : 'revealInFolder'),
        onSelect: () => void window.hostBridge.request('files.reveal', filePath),
      },
    ])
  }

  private showOnly(shown: HTMLElement): void {
    for (const host of [this.editorHost, this.diffHost, this.imageHost, this.statusText]) {
      host.hidden = host !== shown
    }
  }

  private showStatus(text: string, isError = false): void {
    this.statusText.textContent = text
    this.statusText.classList.toggle('is-error', isError)
    this.showOnly(this.statusText)
  }

  private showTab(tab: string | null): void {
    if (this.shownTab && this.shownTab !== tab && this.editor?.getModel()) {
      this.viewStates.set(this.shownTab, this.editor.saveViewState())
    }
    const isNewTab = this.shownTab !== tab
    this.shownTab = tab

    const diff = tab === null ? null : decodeDiffTab(tab)
    if (this.loadedDiff && this.loadedDiff.tab !== tab) this.releaseDiff()
    const isHeadShown = diff?.source === 'head' && !isNewTab
    if ((tab === null || diff) && !isHeadShown) this.editor?.setModel(null)

    if (tab === null) {
      const { platform } = window.hostBridge
      this.showStatus('')
      this.statusText.append(
        createElement('span', 'file-status-title', t('fileEmpty')),
        createElement(
          'span',
          '',
          t('fileEmptyHint', describeAccelerator('CmdOrCtrl+P', platform === 'darwin')),
        ),
      )
      return
    }
    if (diff) {
      if (isNewTab) void this.loadDiff(tab)
      else this.attachDiffModels()
      return
    }

    const { content, model, isReadOnly } = this.context.documents.ensure(tab)
    if (content.kind !== 'text' || !model) this.editor?.setModel(null)
    if (content.kind === 'loading') this.showStatus(t('fileLoading'))
    if (content.kind === 'error') this.showStatus(t(READ_ERROR_TEXT[content.reason]), true)
    if (content.kind === 'image') {
      if (this.image.src !== content.dataUrl) this.image.src = content.dataUrl
      this.showOnly(this.imageHost)
    }
    if (content.kind === 'text' && model) {
      this.showOnly(this.editorHost)
      const editor = this.ensureEditor()
      if (editor.getModel() !== model) {
        editor.setModel(model)
        const viewState = this.viewStates.get(tab)
        if (viewState) editor.restoreViewState(viewState)
      }
      editor.updateOptions({
        readOnly: isReadOnly,
        readOnlyMessage: { value: t('fileReadOnly') },
      })
      this.applyPendingSelection()
      this.applyPendingFocus()
    }
  }

  private ensureEditor(): monaco.editor.IStandaloneCodeEditor {
    this.editor ??= monaco.editor.create(this.editorHost, {
      ...EDITOR_OPTIONS,
      model: null,
      overflowWidgetsDomNode: OVERFLOW_HOST,
    })
    if (!this.blame) {
      this.blame = new BlameView(this.editor, () =>
        this.shownTab && !decodeDiffTab(this.shownTab) ? this.shownTab : null,
      )
      this.element.append(this.blame.element)
    }
    return this.editor
  }

  /** Caret and selection lines in the focused text, or the changed side of a diff. */
  selectedLines(): LineRange[] {
    const editor = this.diffHost.hidden ? this.editor : this.diffEditor?.getModifiedEditor()
    return (editor?.getSelections() ?? []).map((selection) => {
      const endsBeforeLine = selection.endColumn === 1 && !selection.isEmpty()
      return {
        start: selection.startLineNumber - 1,
        end: selection.endLineNumber - (endsBeforeLine ? 1 : 0),
      }
    })
  }

  /** Empty unless the selection is within one line. */
  selectedText(): string {
    const editor = this.diffHost.hidden ? this.editor : this.diffEditor?.getModifiedEditor()
    const selection = editor?.getSelection()
    if (!selection || selection.startLineNumber !== selection.endLineNumber) return ''
    return editor?.getModel()?.getValueInRange(selection) ?? ''
  }

  /** Applied once the file is loaded. */
  select(tab: string, selection: TextSelection): void {
    this.pendingSelection = { tab, selection }
    if (this.shownTab === tab && !this.editorHost.hidden) this.applyPendingSelection()
  }

  private applyPendingSelection(): void {
    if (!this.editor || this.pendingSelection?.tab !== this.shownTab) return
    const { line, column, length } = this.pendingSelection.selection
    this.pendingSelection = null
    const range = new monaco.Range(line, column, line, column + length)
    this.editor.setSelection(range)
    this.editor.revealRangeInCenter(range)
  }

  private releaseDiff(): void {
    this.diffRequest++
    this.diffEditor?.setModel(null)
    this.loadedDiff?.original.dispose()
    this.loadedDiff?.modified?.dispose()
    this.loadedDiff = null
  }

  private async loadDiff(tab: string): Promise<void> {
    const diff = decodeDiffTab(tab)
    if (!diff) return
    const request = ++this.diffRequest
    if (!this.loadedDiff) this.showStatus(t('fileLoading'))
    try {
      const sides = await window.hostBridge.request('git.diffSides', diff)
      if (request !== this.diffRequest) return
      const isSame =
        this.loadedDiff?.original.getValue() === sides.original &&
        (this.loadedDiff.modified?.getValue() ?? null) === sides.modified
      if (isSame && !sides.isBinary) return
      this.releaseDiff()
      if (sides.isBinary) {
        this.showStatus(t('fileBinary'))
        return
      }
      this.loadedDiff = {
        tab,
        original: createReadOnlyModel(sides.original, diff.originalPath ?? diff.path),
        modified: sides.modified === null ? null : createReadOnlyModel(sides.modified, diff.path),
      }
      this.attachDiffModels()
    } catch (error) {
      if (request === this.diffRequest) this.showStatus(errorText(error), true)
    }
  }

  private attachDiffModels(): void {
    const { loadedDiff } = this
    const diff = loadedDiff && decodeDiffTab(loadedDiff.tab)
    if (!loadedDiff || !diff) return
    if (diff.source === 'head') {
      this.showOnly(this.editorHost)
      const editor = this.ensureEditor()
      if (editor.getModel() !== loadedDiff.original) editor.setModel(loadedDiff.original)
      editor.updateOptions({ readOnly: true, readOnlyMessage: { value: t('fileReadOnly') } })
      this.applyPendingFocus()
      return
    }
    let { modified } = loadedDiff
    let isReadOnly = true
    if (!modified) {
      const working = this.context.documents.ensure(diff.filePath)
      if (working.content.kind === 'loading') return
      if (working.content.kind === 'error' && working.content.reason === 'missing') {
        loadedDiff.modified = createReadOnlyModel('', diff.path)
        modified = loadedDiff.modified
      } else if (working.content.kind === 'text' && working.model) {
        modified = working.model
        isReadOnly = working.isReadOnly
      } else {
        this.showStatus(t('fileBinary'))
        return
      }
    }
    this.showOnly(this.diffHost)
    this.diffEditor ??= monaco.editor.createDiffEditor(this.diffHost, {
      ...EDITOR_OPTIONS,
      overflowWidgetsDomNode: OVERFLOW_HOST,
      renderSideBySide: true,
      useInlineViewWhenSpaceIsLimited: true,
      renderSideBySideInlineBreakpoint: 700,
      renderOverviewRuler: false,
      renderMarginRevertIcon: false,
      renderGutterMenu: false,
      hideUnchangedRegions: { enabled: true },
    })
    const shown = this.diffEditor.getModel()
    if (shown?.original !== loadedDiff.original || shown.modified !== modified) {
      this.diffEditor.setModel({ original: loadedDiff.original, modified })
    }
    this.diffEditor.updateOptions({ readOnly: isReadOnly })
    this.applyPendingFocus()
  }

  onRepositoryChanged(): void {
    this.blame?.onRepositoryChanged()
    const { shownTab } = this
    const diff = shownTab ? decodeDiffTab(shownTab) : null
    if (!shownTab || !diff || diff.source === 'commit') return
    // the deleted-file placeholder: the file may be back
    const isWorkingTree = ['working', 'compare', 'merge'].includes(diff.source)
    if (isWorkingTree && this.loadedDiff?.modified) this.releaseDiff()
    void this.loadDiff(shownTab)
  }

  focus(): void {
    this.hasPendingFocus = true
    this.applyPendingFocus()
  }

  private applyPendingFocus(): void {
    if (!this.hasPendingFocus) return
    if (this.context.store.getState().focusedNodeId !== this.panelId) {
      this.hasPendingFocus = false
      return
    }
    const target = !this.editorHost.hidden
      ? this.editor
      : !this.diffHost.hidden
        ? this.diffEditor
        : null
    if (!target) return
    this.hasPendingFocus = false
    target.focus()
  }

  dispose(): void {
    this.unsubscribe()
    this.releaseDiff()
    this.blame?.dispose()
    this.editor?.dispose()
    this.diffEditor?.dispose()
  }
}
