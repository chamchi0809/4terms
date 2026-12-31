import { fuzzyMatch, fuzzyMatchPath } from '../shared/fuzzyMatch'
import type { PromptRequest } from '../shared/protocol'
import { createElement } from './dom'
import { createFileIcon } from './fileIcons'
import { t } from './i18n'
import { fileBaseName } from './types'

export interface PaletteCommand {
  label: string
  shortcut?: string
  run: () => void
}

export interface PaletteChoice<Value = string> {
  label: string
  note?: string
  value: Value
}

interface Prompt {
  placeholder: string
  initialValue?: string
  isRequired?: boolean
  choices?: PaletteChoice<unknown>[]
  /** Gets the typed text, or the index of the picked choice. */
  respond: (answer: string | number | null) => void
}

interface PaletteRow {
  text: string
  positions: number[]
  isFile?: boolean
  note?: string
  onAccept: () => void
}

const MAX_ROWS = 60
const MAX_RECENT_FILES = 20
const COMMAND_PREFIX = '>'

function highlighted(text: string, positions: number[], offset = 0): DocumentFragment {
  const fragment = document.createDocumentFragment()
  const matched = new Set(positions)
  let run = ''
  let isRunMatched = false
  const flush = (): void => {
    if (run) fragment.append(isRunMatched ? createElement('mark', '', run) : run)
    run = ''
  }
  for (let index = 0; index < text.length; index++) {
    if (matched.has(index + offset) !== isRunMatched) {
      flush()
      isRunMatched = !isRunMatched
    }
    run += text[index]
  }
  flush()
  return fragment
}

export class Palette {
  private readonly backdrop = createElement('div', 'palette-backdrop')
  private readonly input = createElement('input', 'palette-input')
  private readonly list = createElement('div', 'palette-list')
  private rows: PaletteRow[] = []
  private selectedIndex = 0
  private files: string[] | null = null
  private readonly recentFiles: string[] = []
  private prompt: Prompt | null = null
  private previouslyFocused: HTMLElement | null = null

  constructor(
    private readonly commands: () => PaletteCommand[],
    private readonly openFile: (filePath: string) => void,
  ) {
    const box = createElement('div', 'palette')
    box.setAttribute('role', 'dialog')
    this.input.spellcheck = false
    this.list.setAttribute('role', 'listbox')
    box.append(this.input, this.list)
    this.backdrop.appendChild(box)
    this.backdrop.addEventListener('mousedown', (event) => {
      if (event.target === this.backdrop) this.close()
    })
    this.input.addEventListener('input', () => this.update())
    this.input.addEventListener('keydown', (event) => this.onKey(event))
    this.list.addEventListener('mousedown', (event) => event.preventDefault())
    this.list.addEventListener('click', (event) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('.palette-row')
      if (row) this.accept(Number(row.dataset.index))
    })
  }

  noteOpened(filePath: string): void {
    const index = this.recentFiles.indexOf(filePath)
    if (index !== -1) this.recentFiles.splice(index, 1)
    this.recentFiles.unshift(filePath)
    this.recentFiles.length = Math.min(this.recentFiles.length, MAX_RECENT_FILES)
  }

  openFiles(): void {
    this.files = null
    this.show('')
    window.hostBridge
      .request('files.list')
      .catch(() => [])
      .then((files) => {
        this.files = files
        if (this.backdrop.isConnected) this.update()
      })
  }

  openCommands(): void {
    this.show(COMMAND_PREFIX)
  }

  openPrompt(request: PromptRequest): void {
    const { requestId, choices } = request
    this.startPrompt({
      ...request,
      choices: choices?.map((choice) => ({ label: choice, value: choice })),
      respond: (answer) => {
        const value = typeof answer === 'number' ? (choices?.[answer] ?? null) : answer
        window.hostBridge.send({ type: 'prompt.response', requestId, value })
      },
    })
  }

  ask(prompt: Omit<Prompt, 'choices' | 'respond'>): Promise<string | null> {
    return new Promise((resolve) => {
      this.startPrompt({ ...prompt, respond: (answer) => resolve(answer as string | null) })
    })
  }

  pick<Value>(
    placeholder: string,
    choices: PaletteChoice<Value>[],
  ): Promise<PaletteChoice<Value> | null> {
    return new Promise((resolve) => {
      this.startPrompt({
        placeholder,
        choices,
        respond: (answer) => resolve(typeof answer === 'number' ? choices[answer] : null),
      })
    })
  }

  private startPrompt(prompt: Prompt): void {
    this.show(prompt.initialValue ?? '', prompt)
    if (!prompt.choices) this.input.select()
  }

  private show(value: string, prompt: Prompt | null = null): void {
    const wasOpen = this.backdrop.isConnected
    if (this.prompt) this.answer(null)
    this.prompt = prompt
    if (!wasOpen) {
      this.previouslyFocused = document.activeElement as HTMLElement | null
      document.body.appendChild(this.backdrop)
    }
    this.input.value = value
    this.input.placeholder = prompt?.placeholder ?? t('filesPlaceholder')
    this.input.setAttribute('aria-label', this.input.placeholder)
    this.input.focus()
    this.update()
  }

  private answer(value: string | number | null): void {
    const { prompt } = this
    this.prompt = null
    prompt?.respond(value)
  }

  close(): void {
    this.answer(null)
    this.backdrop.remove()
    this.previouslyFocused?.focus()
    this.previouslyFocused = null
  }

  private update(): void {
    const { value } = this.input
    if (this.prompt) this.rows = this.promptRows(value)
    else if (value.startsWith(COMMAND_PREFIX)) this.rows = this.commandRows(value.slice(1).trim())
    else this.rows = this.fileRows(value.trim())
    this.selectedIndex = 0
    this.render()
  }

  private promptRows(query: string): PaletteRow[] {
    return (this.prompt?.choices ?? []).flatMap(({ label, note }, index) => {
      const match = fuzzyMatch(query, label)
      if (!match) return []
      return [
        { text: label, note, positions: match.positions, onAccept: () => this.answer(index) },
      ]
    })
  }

  private commandRows(query: string): PaletteRow[] {
    return this.commands()
      .flatMap((command) => {
        const match = fuzzyMatch(query, command.label)
        return match ? [{ command, match }] : []
      })
      .sort((left, right) => right.match.score - left.match.score)
      .map(({ command, match }) => ({
        text: command.label,
        positions: match.positions,
        note: command.shortcut,
        onAccept: command.run,
      }))
  }

  private fileRows(query: string): PaletteRow[] {
    const files = this.files ?? []
    const known = new Set(files)
    const recent = this.recentFiles.filter((filePath) => known.has(filePath))
    const recentPaths = new Set(recent)
    const ordered = [...recent, ...files.filter((filePath) => !recentPaths.has(filePath))]
    const matches = query
      ? ordered
          .flatMap((filePath) => {
            const match = fuzzyMatchPath(query, filePath)
            return match ? [{ filePath, match }] : []
          })
          .sort((left, right) => right.match.score - left.match.score)
      : ordered.map((filePath) => ({ filePath, match: { positions: [] as number[] } }))
    return matches.slice(0, MAX_ROWS).map(({ filePath, match }) => ({
      text: filePath,
      positions: match.positions,
      isFile: true,
      onAccept: () => this.openFile(filePath),
    }))
  }

  private render(): void {
    this.list.replaceChildren(
      ...this.rows.map((row, index) => {
        const element = createElement('div', 'palette-row')
        element.dataset.index = String(index)
        element.setAttribute('role', 'option')
        if (row.isFile) {
          const name = fileBaseName(row.text)
          const nameStart = row.text.length - name.length
          const nameElement = createElement('span', 'palette-name')
          nameElement.append(highlighted(name, row.positions, nameStart))
          const directory = createElement('span', 'palette-directory')
          directory.append(highlighted(row.text.slice(0, Math.max(0, nameStart - 1)), row.positions))
          element.append(createFileIcon(name), nameElement, directory)
        } else {
          const label = createElement('span', 'palette-name')
          label.append(highlighted(row.text, row.positions))
          element.append(label, createElement('span', 'palette-note', row.note ?? ''))
        }
        return element
      }),
    )
    if (this.rows.length === 0 && (!this.prompt || this.prompt.choices)) {
      const isLoading = !this.prompt && this.files === null && !this.input.value.startsWith('>')
      this.list.append(
        createElement('div', 'palette-empty', t(isLoading ? 'fileLoading' : 'noMatches')),
      )
    }
    this.list.hidden = this.list.childElementCount === 0
    this.markSelected()
  }

  private markSelected(): void {
    for (const [index, element] of [...this.list.querySelectorAll('.palette-row')].entries()) {
      element.classList.toggle('is-selected', index === this.selectedIndex)
      element.setAttribute('aria-selected', String(index === this.selectedIndex))
      if (index === this.selectedIndex) element.scrollIntoView({ block: 'nearest' })
    }
  }

  private accept(index: number): void {
    const row = this.rows[index]
    if (this.prompt && !this.prompt.choices) {
      const value = this.input.value.trim()
      if (this.prompt.isRequired && !value) return
      this.answer(value)
      this.close()
      return
    }
    if (!row) return
    if (this.prompt) {
      row.onAccept()
      this.close()
      return
    }
    // closed first: the command may open the palette again or move focus
    this.close()
    row.onAccept()
  }

  private onKey(event: KeyboardEvent): void {
    event.stopPropagation()
    if (event.isComposing) return
    const move = (offset: number): void => {
      event.preventDefault()
      if (this.rows.length === 0) return
      this.selectedIndex = (this.selectedIndex + offset + this.rows.length) % this.rows.length
      this.markSelected()
    }
    if (event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey)) move(1)
    else if (event.key === 'ArrowUp' || event.key === 'Tab') move(-1)
    else if (event.key === 'Escape') {
      event.preventDefault()
      this.close()
    } else if (event.key === 'Enter') {
      event.preventDefault()
      this.accept(this.selectedIndex)
    }
  }
}
