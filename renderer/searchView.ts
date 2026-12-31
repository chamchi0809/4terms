import type { SearchFile, SearchMatch, SearchQuery, SearchResult } from '../shared/protocol'
import { createButton, createElement, errorText } from './dom'
import { createFileIcon } from './fileIcons'
import type { FileNavigator } from './fileNavigator'
import { t } from './i18n'
import type { MessageKey } from './i18n'
import { fileBaseName } from './types'

const TYPING_DELAY_MS = 250

type SearchOption = Exclude<keyof SearchQuery, 'text'>

const OPTIONS: [SearchOption, string, MessageKey][] = [
  ['isCaseSensitive', 'Aa', 'searchCase'],
  ['isWholeWord', 'ab', 'searchWord'],
  ['isRegex', '.*', 'searchRegex'],
]

/** Text search across the folder, shown in place of the explorer's tree. */
export class SearchView {
  readonly element = createElement('div', 'search')
  private readonly input = createElement('input', 'search-input')
  private readonly summary = createElement('div', 'search-summary')
  private readonly results = createElement('div', 'search-results')
  private readonly query: SearchQuery = {
    text: '',
    isCaseSensitive: false,
    isWholeWord: false,
    isRegex: false,
  }
  private timer: ReturnType<typeof setTimeout> | undefined
  private latest = 0

  constructor(
    private readonly navigator: FileNavigator,
    onClose: () => void,
  ) {
    this.input.placeholder = t('searchPlaceholder')
    this.input.setAttribute('aria-label', t('searchPlaceholder'))
    this.input.spellcheck = false
    this.input.addEventListener('input', () => {
      clearTimeout(this.timer)
      this.timer = setTimeout(() => void this.run(), TYPING_DELAY_MS)
    })
    const bar = createElement('div', 'search-bar')
    bar.append(this.input, ...OPTIONS.map((option) => this.createToggle(...option)))
    this.summary.setAttribute('role', 'status')
    this.element.append(bar, this.summary, this.results)
    this.element.addEventListener('keydown', (event) => {
      if (event.isComposing) return
      if (event.key === 'Escape') onClose()
      else if (event.key === 'Enter' && event.target === this.input) void this.run()
      else if (event.key === 'ArrowDown') this.moveFocus(1)
      else if (event.key === 'ArrowUp') this.moveFocus(-1)
      else return
      event.preventDefault()
      event.stopPropagation()
    })
  }

  open(text?: string): void {
    if (text) this.input.value = text
    this.input.focus()
    this.input.select()
    void this.run()
  }

  /** Stops the search and forgets the results, not the text. */
  close(): void {
    clearTimeout(this.timer)
    this.latest++
    this.show(null)
    void window.hostBridge.request('files.search', { ...this.query, text: '' })
  }

  async run(): Promise<void> {
    clearTimeout(this.timer)
    const request = ++this.latest
    this.query.text = this.input.value
    this.summary.classList.remove('is-error')
    if (this.query.text) this.summary.textContent = t('searching')
    try {
      const result = await window.hostBridge.request('files.search', this.query)
      if (request === this.latest) this.show(this.query.text ? result : null)
    } catch (error) {
      if (request !== this.latest) return
      this.show(null)
      this.summary.textContent = errorText(error)
      this.summary.classList.add('is-error')
    }
  }

  private createToggle(option: SearchOption, label: string, title: MessageKey): HTMLButtonElement {
    const button = createButton('search-option', t(title), () => {
      this.query[option] = !this.query[option]
      button.setAttribute('aria-pressed', String(this.query[option]))
      void this.run()
    })
    button.textContent = label
    button.setAttribute('aria-pressed', 'false')
    return button
  }

  private moveFocus(step: 1 | -1): void {
    const stops = [
      this.input,
      ...this.results.querySelectorAll<HTMLElement>('summary, details[open] .search-match'),
    ]
    stops[stops.indexOf(document.activeElement as HTMLElement) + step]?.focus()
  }

  private show(result: SearchResult | null): void {
    const summaryKey = result?.isTruncated ? 'searchTruncated' : 'searchSummary'
    this.summary.textContent = !result
      ? ''
      : result.matchCount === 0
        ? t('noMatches')
        : t(summaryKey, result.matchCount, result.files.length)
    this.results.replaceChildren(...(result?.files ?? []).map((file) => this.createFile(file)))
  }

  private createFile({ path, matches }: SearchFile): HTMLElement {
    const name = fileBaseName(path)
    const group = createElement('details', 'search-file')
    group.open = true
    const head = createElement('summary', 'change-row')
    head.title = path
    head.append(
      createFileIcon(name),
      createElement('span', 'change-name', name),
      createElement('span', 'change-directory', path.slice(0, -name.length - 1)),
      createElement('span', 'section-count', String(matches.length)),
    )
    group.append(head, ...matches.map((match) => this.createMatch(path, match)))
    return group
  }

  private createMatch(path: string, match: SearchMatch): HTMLElement {
    const { line, column, length, preview, previewStart } = match
    const row = createElement('button', 'search-match')
    row.title = `${path}:${line}`
    row.append(
      createElement('span', 'search-line', String(line)),
      preview.slice(0, previewStart),
      createElement('mark', '', preview.slice(previewStart, previewStart + length)),
      preview.slice(previewStart + length),
    )
    row.addEventListener('click', (event) => {
      this.navigator.open(path, {
        isPreview: event.detail < 2,
        selection: { line, column, length },
      })
    })
    return row
  }
}
