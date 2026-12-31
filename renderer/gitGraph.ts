import type { GraphLine, GraphRow } from '../shared/commitGraph'
import { layoutCommitGraph } from '../shared/commitGraph'
import type { GitBranch, GitCommit, GitHistory } from '../shared/protocol'
import { encodeDiffTab } from '../shared/protocol'
import { createChangeRow, onActivate } from './changeRow'
import { createButton, createElement, errorText } from './dom'
import type { FileNavigator } from './fileNavigator'
import { t } from './i18n'
import { icons } from './icons'
import { showNotice } from './notices'
import type { SidebarView } from './sidebar'
import { createOpenFolderPrompt } from './sidebar'

const LANE_WIDTH = 10
const ROW_HEIGHT = 36
const MAX_DRAWN_LANES = 8
const LANE_COLORS = ['blue', 'pink', 'green', 'yellow', 'cyan', 'red']
const REFRESH_DELAY_MS = 300

const laneCenter = (lane: number): number => lane * LANE_WIDTH + LANE_WIDTH / 2

function linePath({ from, to }: GraphLine, top: number, bottom: number): string {
  const [start, end] = [laneCenter(from), laneCenter(to)]
  if (start === end) return `M${start} ${top}V${bottom}`
  // horizontal run on the dot's own line
  return top === 0 ? `M${start} ${top}V${bottom}H${end}` : `M${start} ${top}H${end}V${bottom}`
}

function graphSvg(row: GraphRow, isMerge: boolean): string {
  const middle = ROW_HEIGHT / 2
  const color = (lane: number): string => `var(--tt-${LANE_COLORS[lane % LANE_COLORS.length]})`
  const draw = (line: GraphLine, top: number, bottom: number): string =>
    `<path d="${linePath(line, top, bottom)}" stroke="${color(line.color)}"/>`
  const width = Math.min(row.width, MAX_DRAWN_LANES) * LANE_WIDTH
  const dotLeft = laneCenter(row.column) - 3
  return `<svg width="${width}" height="${ROW_HEIGHT}" fill="none" shape-rendering="crispEdges">
    ${row.incoming.map((line) => draw(line, 0, middle)).join('')}
    ${row.outgoing.map((line) => draw(line, middle, ROW_HEIGHT)).join('')}
    <rect x="${dotLeft}" y="${middle - 3}" width="6" height="6" stroke="${color(row.column)}" fill="${isMerge ? 'var(--tt-ink)' : color(row.column)}"/>
  </svg>`
}

function formatDate(seconds: number): string {
  const date = new Date(seconds * 1000)
  const twoDigits = (value: number): string => String(value).padStart(2, '0')
  const day = `${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`
  return date.getFullYear() === new Date().getFullYear()
    ? `${day} ${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`
    : `${date.getFullYear()}-${day}`
}

export class GitGraphView implements SidebarView {
  readonly element = createElement('div', 'git-graph')
  readonly actions: HTMLButtonElement[]
  private history: GitHistory | null = null
  private historyKey = ''
  private folder: string | null = null
  private openCommit: string | null = null
  private areBranchesOpen = true
  private isLoaded = false
  private isStale = true
  private isBusy = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly navigator: FileNavigator) {
    this.actions = [
      createButton('cnode-btn', t('newBranch'), () => this.startCreatingBranch(), icons.plus),
      createButton('cnode-btn', t('refresh'), () => void this.reload(), icons.refresh),
    ]
  }

  setFolder(folder: string | null): void {
    this.folder = folder
    this.render()
  }

  private get isShown(): boolean {
    return this.element.offsetParent !== null
  }

  onShown(): void {
    if (this.isStale) void this.reload()
  }

  focus(): void {
    this.element.querySelector<HTMLElement>('.branch-item.is-current')?.focus()
  }

  onRepositoryChanged(): void {
    this.isStale = true
    if (!this.isShown) return
    this.timer ??= setTimeout(() => {
      this.timer = null
      void this.reload()
    }, REFRESH_DELAY_MS)
  }

  private async reload(): Promise<void> {
    if (!this.folder) return
    this.isStale = false
    try {
      this.history = await window.hostBridge.request('git.history')
    } catch (error) {
      showNotice('error', errorText(error))
    }
    this.isLoaded = true
    const key = JSON.stringify(this.history)
    if (key === this.historyKey) return
    this.historyKey = key
    this.render()
  }

  private async run(operation: () => Promise<unknown>): Promise<void> {
    if (this.isBusy) return
    this.isBusy = true
    this.element.classList.add('is-busy')
    try {
      await operation()
    } catch (error) {
      showNotice('error', errorText(error))
    } finally {
      this.isBusy = false
      this.element.classList.remove('is-busy')
      await this.reload()
    }
  }

  private render(): void {
    for (const button of this.actions) button.disabled = !this.folder
    if (!this.folder) {
      this.element.replaceChildren(createOpenFolderPrompt())
      return
    }
    const { history } = this
    this.actions[0].disabled = !history
    if (!history) {
      this.element.replaceChildren(
        createElement('div', 'sidebar-empty', this.isLoaded ? t('noRepository') : ''),
      )
      return
    }
    const branchInput = this.element.querySelector('.branch-input')
    if (branchInput) return

    const commitList = createElement('div', 'commit-list')
    const layout = layoutCommitGraph(history.commits)
    commitList.append(
      ...history.commits.map((commit, index) => this.createCommit(commit, layout[index])),
    )
    if (history.commits.length === 0) {
      commitList.append(createElement('div', 'sidebar-empty', t('noCommits')))
    }
    const scrollTop = this.element.querySelector('.commit-list')?.scrollTop ?? 0
    const commitHead = createElement('div', 'section-head')
    commitHead.append(createElement('span', 'section-title', t('commits')))
    this.element.replaceChildren(this.createBranchSection(history.branches), commitHead, commitList)
    commitList.scrollTop = scrollTop
  }

  private createBranchSection(branches: GitBranch[]): HTMLElement {
    const section = createElement('section', 'branch-section')
    const head = createElement('div', 'section-head')
    const toggle = createButton('section-toggle', t('branches'), () => {
      this.areBranchesOpen = !this.areBranchesOpen
      this.render()
    })
    toggle.setAttribute('aria-expanded', String(this.areBranchesOpen))
    const twisty = createElement('span', 'tree-twisty')
    twisty.innerHTML = icons.chevronRight
    twisty.classList.toggle('is-open', this.areBranchesOpen)
    toggle.prepend(twisty)
    toggle.append(createElement('span', 'section-count', String(branches.length)))
    head.appendChild(toggle)
    section.appendChild(head)
    if (!this.areBranchesOpen) return section

    const list = createElement('div', 'branch-list')
    const ordered = [...branches].sort(
      (left, right) =>
        Number(right.isCurrent) - Number(left.isCurrent) ||
        Number(left.isRemote) - Number(right.isRemote),
    )
    for (const branch of ordered) {
      const item = createButton(
        'branch-item',
        t('switchBranch', branch.name),
        () => {
          if (branch.isCurrent) return
          void this.run(() => window.hostBridge.request('git.switchBranch', branch))
        },
        branch.isCurrent ? icons.check : branch.isRemote ? icons.cloudDown : icons.gitBranch,
      )
      item.classList.toggle('is-current', branch.isCurrent)
      item.classList.toggle('is-remote', branch.isRemote)
      item.append(createElement('span', 'branch-name', branch.name))
      list.appendChild(item)
    }
    section.appendChild(list)
    return section
  }

  private startCreatingBranch(): void {
    this.areBranchesOpen = true
    this.render()
    const section = this.element.querySelector('.branch-section')
    if (!section || section.querySelector('.branch-input')) return
    const input = createElement('input', 'branch-input')
    input.placeholder = t('newBranchPlaceholder')
    input.spellcheck = false
    const close = (): void => {
      input.remove()
      this.render()
    }
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        input.blur()
      }
      const name = input.value.trim()
      if (event.key === 'Enter' && name) {
        void this.run(() => window.hostBridge.request('git.createBranch', name))
        input.blur()
      }
    })
    input.addEventListener('blur', close, { once: true })
    section.querySelector('.section-head')?.after(input)
    input.focus()
  }

  private createCommit(commit: GitCommit, graph: GraphRow): HTMLElement {
    const element = createElement('div', 'commit')
    const row = createElement('button', 'commit-row')
    row.title = `${commit.hash}\n${commit.author}\n${commit.subject}`
    row.innerHTML = graphSvg(graph, commit.parents.length > 1)
    const text = createElement('span', 'commit-text')
    const subject = createElement('span', 'commit-subject')
    for (const name of commit.refs) {
      const reference = createElement('span', 'commit-ref', name.replace(/^HEAD -> /, ''))
      reference.classList.toggle('is-head', name.startsWith('HEAD'))
      reference.classList.toggle('is-tag', name.startsWith('tag: '))
      subject.appendChild(reference)
    }
    subject.append(commit.subject)
    text.append(
      subject,
      createElement(
        'span',
        'commit-meta',
        `${commit.hash.slice(0, 7)} ${formatDate(commit.authoredAt)} ${commit.author}`,
      ),
    )
    row.appendChild(text)
    element.appendChild(row)
    row.addEventListener('click', () => {
      this.openCommit = this.openCommit === commit.hash ? null : commit.hash
      this.render()
    })
    if (this.openCommit === commit.hash) {
      element.classList.add('is-open')
      const files = createElement('div', 'commit-files')
      element.appendChild(files)
      void this.fillCommitFiles(files, commit.hash)
    }
    return element
  }

  private async fillCommitFiles(list: HTMLElement, hash: string): Promise<void> {
    try {
      const changes = await window.hostBridge.request('git.commitChanges', hash)
      list.append(
        ...changes.map((change) => {
          const row = createChangeRow(change)
          onActivate(row, (isPreview) => {
            const { path, originalPath, filePath } = change
            const tab = encodeDiffTab({ source: 'commit', path, originalPath, filePath, commit: hash })
            this.navigator.open(tab, { isPreview })
          })
          return row
        }),
      )
      if (changes.length === 0) list.append(createElement('div', 'sidebar-empty', t('noChanges')))
    } catch (error) {
      list.append(createElement('div', 'sidebar-empty', errorText(error)))
    }
  }
}
