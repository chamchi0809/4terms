import type { GitBlame } from '../shared/protocol'
import { createElement } from './dom'
import { monaco } from './monacoSetup'

const STORAGE_KEY = '4terms.blame'
const REFRESH_DELAY_MS = 150
const UNCOMMITTED = /^0+$/

type BlameSurface = 'decoration' | 'statusBar'

const listeners = new Set<() => void>()
const shown: Record<BlameSurface, boolean> = { decoration: false, statusBar: false }
try {
  Object.assign(shown, JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'))
} catch {
  // unreadable: keep both off
}

export function toggleBlame(surface: BlameSurface): void {
  shown[surface] = !shown[surface]
  localStorage.setItem(STORAGE_KEY, JSON.stringify(shown))
  for (const listener of listeners) listener()
}

const relativeTime = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 31536000],
  ['month', 2592000],
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60],
]

function timeAgo(epochSeconds: number): string {
  const elapsed = Date.now() / 1000 - epochSeconds
  const [unit, seconds] = UNITS.find(([, size]) => elapsed >= size) ?? ['second', 1]
  return relativeTime.format(-Math.floor(Math.max(0, elapsed) / seconds), unit)
}

/** Blame of the caret line: after the line, in a bar under the editor, or both. */
export class BlameView {
  readonly element = createElement('div', 'blame-bar')
  private readonly decorations: monaco.editor.IEditorDecorationsCollection
  private loaded: { model: monaco.editor.ITextModel; versionId: number; blame: GitBlame } | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private request = 0
  private readonly onToggled = (): void => this.schedule()

  constructor(
    private readonly editor: monaco.editor.IStandaloneCodeEditor,
    private readonly filePath: () => string | null,
  ) {
    this.element.hidden = true
    this.decorations = editor.createDecorationsCollection()
    editor.onDidChangeCursorPosition(() => this.schedule())
    editor.onDidChangeModelContent(() => this.schedule())
    editor.onDidChangeModel(() => this.schedule())
    listeners.add(this.onToggled)
    this.schedule()
  }

  /** HEAD may have moved. */
  onRepositoryChanged(): void {
    this.loaded = null
    this.schedule()
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.update()
    }, REFRESH_DELAY_MS)
  }

  private clear(): void {
    this.decorations.clear()
    this.element.hidden = true
  }

  private async update(): Promise<void> {
    const request = ++this.request
    const model = this.editor.getModel()
    const filePath = this.filePath()
    if (!model || !filePath || !(shown.decoration || shown.statusBar)) return this.clear()
    const versionId = model.getVersionId()
    if (this.loaded?.model !== model || this.loaded.versionId !== versionId) {
      const content = model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true)
      const blame = await window.hostBridge
        .request('git.blame', filePath, content)
        .catch((): GitBlame => ({ commits: {}, lines: [] }))
      if (request !== this.request) return
      this.loaded = { model, versionId, blame }
    }
    this.render(model, this.loaded.blame)
  }

  private render(model: monaco.editor.ITextModel, { commits, lines }: GitBlame): void {
    const line = this.editor.getPosition()?.lineNumber ?? 1
    const hash = lines[line - 1]
    if (!hash) return this.clear()
    const { author, authoredAt, subject } = commits[hash]
    const isCommitted = !UNCOMMITTED.test(hash)
    const who = isCommitted ? `${author} (${timeAgo(authoredAt)})` : 'Not Committed Yet'
    const column = model.getLineMaxColumn(line)
    this.decorations.set(
      shown.decoration
        ? [
            {
              range: new monaco.Range(line, column, line, column),
              options: {
                showIfCollapsed: true,
                after: {
                  content: `\u2003${isCommitted ? `${subject}, ${who}` : who}`,
                  inlineClassName: 'blame-inline',
                  cursorStops: monaco.editor.InjectedTextCursorStops.None,
                },
              },
            },
          ]
        : [],
    )
    this.element.textContent = isCommitted ? `${who} — ${subject}` : who
    this.element.hidden = !shown.statusBar
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.request++
    listeners.delete(this.onToggled)
  }
}
