import type { FileReadResult } from '../shared/protocol'
import { confirmDialog } from './confirmDialog'
import { errorText } from './dom'
import { t } from './i18n'
import { modelUri, monaco } from './monacoSetup'
import { showNotice } from './notices'
import { fileBaseName, pathAfterRename } from './types'

type LoadedContent =
  | { kind: 'loading' }
  | { kind: 'text' }
  | Exclude<FileReadResult, { kind: 'text' }>

export interface FileDocument {
  filePath: string
  content: LoadedContent
  model: monaco.editor.ITextModel | null
  isReadOnly: boolean
  modifiedAt: number
  savedVersionId: number
  /** Saves run one at a time: each needs the previous one's modifiedAt. */
  pendingSave: Promise<unknown>
}

let nextModelNumber = 1

function createModel(content: string, filePath: string): monaco.editor.ITextModel {
  // renamed files keep their model, so a path alone is not unique
  const uri = modelUri(filePath).with({ query: String(nextModelNumber++) })
  return monaco.editor.createModel(content, undefined, uri)
}

export function createReadOnlyModel(content: string, filePath: string): monaco.editor.ITextModel {
  return createModel(content, filePath)
}

const textOf = (model: monaco.editor.ITextModel): string =>
  model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true)

/** Only the differing middle, so cursors and folds outside it survive. */
function replaceChangedText(model: monaco.editor.ITextModel, content: string): void {
  const before = model.getValue()
  const after = content.replace(/^\uFEFF/, '')
  let start = 0
  const shortest = Math.min(before.length, after.length)
  while (start < shortest && before[start] === after[start]) start++
  let end = 0
  while (
    end < shortest - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++
  }
  const range = monaco.Range.fromPositions(
    model.getPositionAt(start),
    model.getPositionAt(before.length - end),
  )
  model.pushStackElement()
  model.pushEditOperations([], [{ range, text: after.slice(start, after.length - end) }], () => null)
  model.pushStackElement()
}

export class Documents {
  private readonly documents = new Map<string, FileDocument>()
  private readonly listeners = new Set<() => void>()
  private reportedUnsavedCount = 0

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(): void {
    const unsavedCount = this.unsavedPaths().length
    if (unsavedCount !== this.reportedUnsavedCount) {
      this.reportedUnsavedCount = unsavedCount
      window.hostBridge.send({ type: 'unsavedFiles', count: unsavedCount })
    }
    for (const listener of this.listeners) listener()
  }

  ensure(filePath: string): FileDocument {
    const existing = this.documents.get(filePath)
    if (existing) return existing
    const created: FileDocument = {
      filePath,
      content: { kind: 'loading' },
      model: null,
      isReadOnly: false,
      modifiedAt: 0,
      savedVersionId: 0,
      pendingSave: Promise.resolve(),
    }
    this.documents.set(filePath, created)
    void this.load(created)
    void window.hostBridge.request('files.watchExternal', filePath)
    return created
  }

  private isDocumentDirty(target: FileDocument): boolean {
    return !!target.model && target.model.getAlternativeVersionId() !== target.savedVersionId
  }

  isDirty(filePath: string): boolean {
    const target = this.documents.get(filePath)
    return !!target && this.isDocumentDirty(target)
  }

  unsavedPaths(): string[] {
    return [...this.documents.values()]
      .filter((target) => this.isDocumentDirty(target))
      .map((target) => target.filePath)
  }

  private async load(target: FileDocument, discardsEdits = false): Promise<void> {
    const result = await window.hostBridge
      .request('files.read', target.filePath)
      .catch((): FileReadResult => ({ kind: 'error', reason: 'unreadable' }))
    if (this.documents.get(target.filePath) !== target) return

    const isDirty = this.isDocumentDirty(target)
    if (result.kind !== 'text') {
      if (isDirty && !discardsEdits) return
      target.content = result
      this.changed()
      return
    }
    if (target.model) {
      const isSame = textOf(target.model) === result.content
      if (!isSame) {
        // the next save reports the conflict
        if (isDirty && !discardsEdits) return
        replaceChangedText(target.model, result.content)
      }
    } else {
      target.model = createModel(result.content, target.filePath)
      target.model.onDidChangeContent(() => this.changed())
    }
    target.savedVersionId = target.model.getAlternativeVersionId()
    target.modifiedAt = result.modifiedAt
    target.isReadOnly = result.isReadOnly
    target.content = { kind: 'text' }
    this.changed()
  }

  /** null: anything may have changed. */
  onFilesChanged(paths: string[] | null): void {
    for (const target of this.documents.values()) {
      const isAffected =
        !paths ||
        paths.some((path) => target.filePath === path || target.filePath.startsWith(`${path}/`))
      if (isAffected) void target.pendingSave.then(() => this.load(target))
    }
  }

  save(filePath: string): Promise<boolean> {
    const target = this.documents.get(filePath)
    if (!target?.model) return Promise.resolve(true)
    const saving = target.pendingSave.then(() => this.write(target, target.modifiedAt))
    target.pendingSave = saving
    return saving
  }

  private async write(target: FileDocument, expectedModifiedAt: number | null): Promise<boolean> {
    const { model, filePath } = target
    if (!model || target.isReadOnly) return !this.isDocumentDirty(target)
    if (!this.isDocumentDirty(target) && target.content.kind === 'text') return true
    const versionId = model.getAlternativeVersionId()
    try {
      const result = await window.hostBridge.request(
        'files.write',
        filePath,
        textOf(model),
        expectedModifiedAt,
      )
      if (result.kind === 'saved') {
        target.modifiedAt = result.modifiedAt
        target.savedVersionId = versionId
        target.content = { kind: 'text' }
        this.changed()
        return true
      }
    } catch (error) {
      showNotice('error', t('saveFailed', fileBaseName(filePath), errorText(error)))
      return false
    }
    const choice = await confirmDialog(
      t('saveConflict', fileBaseName(filePath)),
      t('saveConflictDetail'),
      [
        { value: 'overwrite', label: t('overwrite') },
        { value: 'reload', label: t('reloadFromDisk') },
      ],
    )
    if (choice === 'overwrite') return this.write(target, null)
    if (choice === 'reload') {
      await this.load(target, true)
      return !this.isDocumentDirty(target)
    }
    return false
  }

  async saveAll(): Promise<boolean> {
    let isEverythingSaved = true
    for (const filePath of this.unsavedPaths()) {
      if (!(await this.save(filePath))) isEverythingSaved = false
    }
    return isEverythingSaved
  }

  discard(filePath: string): void {
    const target = this.documents.get(filePath)
    if (!target) return
    this.documents.delete(filePath)
    this.changed()
    target.model?.dispose()
  }

  /** Undoable, and not saved. */
  edit(filePath: string, content: string): void {
    const model = this.documents.get(filePath)?.model
    if (model) replaceChangedText(model, content)
  }

  /** Unsaved ones stay: a removed space must not take edits with it. */
  releaseUnused(openPaths: Set<string>): void {
    for (const filePath of [...this.documents.keys()]) {
      if (!openPaths.has(filePath) && !this.isDirty(filePath)) this.discard(filePath)
    }
  }

  renamePaths(from: string, to: string): void {
    for (const target of [...this.documents.values()]) {
      const filePath = pathAfterRename(target.filePath, from, to)
      if (filePath === target.filePath) continue
      this.documents.delete(target.filePath)
      this.documents.set(filePath, target)
      target.filePath = filePath
      if (target.model) {
        const probe = createModel('', filePath)
        monaco.editor.setModelLanguage(target.model, probe.getLanguageId())
        probe.dispose()
      }
    }
    this.changed()
  }
}
