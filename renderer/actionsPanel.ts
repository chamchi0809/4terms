// =============================================================================
// ActionsPanel — GitHub Actions in a dropdown centred under the top bar, in two
// columns:
//   Workflows (left)  — the repo's workflow files, each triggerable
//                       (workflow_dispatch).
//   Runs (right)      — recent workflow runs, expandable into jobs → steps,
//                       with rerun / rerun-failed / cancel and per-job logs.
// Polls while open and a run is still moving; the host keeps watching in the
// background and notifies when a run finishes.
// =============================================================================

import type { ActionRun, ActionsBridge, RunJob, WorkflowInfo } from './persistence'
import { icons } from './icons'
import { t } from './i18n'

/** How often to re-list while the panel is open and a run is still active. */
const POLL_MS = 8000

/** One column: its scrolling row list plus the status line under it. */
interface Column {
  rows: HTMLDivElement
  status: HTMLParagraphElement
}

export class ActionsPanel {
  private el: HTMLDivElement | null = null
  private runsCol!: Column
  private workflowsCol!: Column
  private titleEl!: HTMLSpanElement
  private timer: number | null = null

  private repo: string | null = null
  private runs: ActionRun[] = []
  private workflows: WorkflowInfo[] = []
  private loadedRuns = false
  private loadedWorkflows = false
  private runsError: string | null = null
  private workflowsError: string | null = null
  /** Jobs per expanded run — absent while the fetch is still in flight. */
  private jobs = new Map<number, RunJob[]>()
  private expandedRuns = new Set<number>()
  private expandedJobs = new Set<number>()

  constructor(private bridge: ActionsBridge) {
    bridge.onUpdate((repo, runs, error) => {
      this.repo = repo
      this.runs = runs
      this.loadedRuns = true
      this.runsError = error ?? null
      // A run that finished while expanded has new job states — refetch those.
      for (const id of this.expandedRuns) this.bridge.jobs(id)
      if (this.el) this.render()
    })
    bridge.onWorkflows((repo, workflows, error) => {
      this.repo = repo ?? this.repo
      this.workflows = workflows
      this.loadedWorkflows = true
      this.workflowsError = error ?? null
      if (this.el) this.render()
    })
    bridge.onJobs((runId, jobs, error) => {
      this.jobs.set(runId, jobs)
      if (error) this.runsError = error
      if (this.el) this.render()
    })
  }

  toggle(anchor: HTMLElement): void {
    if (this.el) this.close()
    else this.open(anchor)
  }

  private open(anchor: HTMLElement): void {
    const el = document.createElement('div')
    el.className = 'actions-panel'

    const head = document.createElement('div')
    head.className = 'actions-head'
    this.titleEl = document.createElement('span')
    this.titleEl.className = 'actions-repo'
    const refresh = this.iconButton(icons.refresh, t('actionsRefresh'), () => this.load())
    head.append(this.titleEl, refresh)

    const cols = document.createElement('div')
    cols.className = 'actions-cols'
    const workflows = this.column(t('actionsTabWorkflows'))
    const runs = this.column(t('actionsTabRuns'))
    this.workflowsCol = workflows.col
    this.runsCol = runs.col
    cols.append(workflows.el, runs.el)

    el.append(head, cols)
    document.body.appendChild(el)

    // Horizontally centred in the viewport, hanging below the top bar.
    const r = anchor.getBoundingClientRect()
    el.style.left = `${Math.max(8, Math.round((window.innerWidth - el.offsetWidth) / 2))}px`
    el.style.top = `${r.bottom + 12}px`

    this.el = el
    this.render()
    this.load()
    // Next frame, so the browser has a start state to animate the open from.
    requestAnimationFrame(() => el.classList.add('is-open'))

    // Defer so the opening click doesn't immediately dismiss it.
    setTimeout(() => {
      window.addEventListener('mousedown', this.onOutside, true)
      window.addEventListener('keydown', this.onKey, true)
    }, 0)
    this.timer = window.setInterval(() => {
      if (this.runs.some(isActive)) this.bridge.refresh()
    }, POLL_MS)
  }

  /** (Re-)fetch both columns. */
  private load(): void {
    this.bridge.refresh()
    this.bridge.listWorkflows()
  }

  private column(heading: string): { el: HTMLDivElement; col: Column } {
    const el = document.createElement('div')
    el.className = 'actions-col'
    const h = document.createElement('div')
    h.className = 'actions-col-head'
    h.textContent = heading
    const rows = document.createElement('div')
    rows.className = 'actions-rows'
    const status = document.createElement('p')
    status.className = 'actions-status'
    el.append(h, rows, status)
    return { el, col: { rows, status } }
  }

  private iconButton(svg: string, title: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.className = 'actions-icon-btn'
    b.title = title
    b.setAttribute('aria-label', title)
    b.innerHTML = svg
    b.addEventListener('click', (e) => {
      e.stopPropagation()
      onClick()
    })
    return b
  }

  private render(): void {
    this.titleEl.textContent = this.repo ?? t('actionsTitle')
    this.fill(
      this.workflowsCol,
      this.workflows.map((w) => this.workflowRow(w)),
      this.loadedWorkflows,
      this.workflowsError,
      t('actionsNoWorkflows'),
    )
    this.fill(
      this.runsCol,
      this.runs.flatMap((run) => this.runRows(run)),
      this.loadedRuns,
      this.runsError,
      t('actionsEmpty'),
    )
  }

  /** Put one column's rows in place and pick the line under them. */
  private fill(
    col: Column,
    rows: HTMLDivElement[],
    loaded: boolean,
    error: string | null,
    empty: string,
  ): void {
    col.rows.replaceChildren(...rows)
    col.status.textContent = error
      ? error
      : !loaded
        ? t('actionsLoading')
        : !this.repo
          ? t('actionsNoRepo')
          : rows.length === 0
            ? empty
            : ''
    col.status.classList.toggle('is-error', !!error)
    col.status.hidden = !col.status.textContent
  }

  // ---- Runs column ---------------------------------------------------------

  /** A run and, when expanded, its jobs and their steps — a flat list of rows
   * with an indent class, which keeps hit-testing and scrolling simple. */
  private runRows(run: ActionRun): HTMLDivElement[] {
    const rows = [this.runRow(run)]
    if (!this.expandedRuns.has(run.id)) return rows

    const jobs = this.jobs.get(run.id)
    if (!jobs) {
      rows.push(this.leafRow(t('actionsLoading'), 1))
      return rows
    }
    if (jobs.length === 0) rows.push(this.leafRow(t('actionsNoJobs'), 1))
    for (const job of jobs) {
      rows.push(this.jobRow(job))
      if (!this.expandedJobs.has(job.id)) continue
      for (const step of job.steps) {
        const row = this.leafRow(`${step.number}. ${step.name}`, 2)
        row.prepend(dot(step.status, step.conclusion))
        rows.push(row)
      }
    }
    return rows
  }

  private runRow(run: ActionRun): HTMLDivElement {
    const row = document.createElement('div')
    row.className = 'actions-row'

    row.append(
      this.twisty(this.expandedRuns.has(run.id), () => {
        if (this.expandedRuns.delete(run.id)) return this.render()
        this.expandedRuns.add(run.id)
        if (!this.jobs.has(run.id)) this.bridge.jobs(run.id)
        this.render()
      }),
      dot(run.status, run.conclusion),
      this.textButton(
        run.title || run.name,
        [run.name, run.branch, run.actor, relativeTime(run.createdAt)].filter(Boolean).join(' · '),
        () => run.url && this.bridge.openExternal(run.url),
      ),
    )

    if (isActive(run)) {
      row.append(
        this.iconButton(icons.x, t('actionsCancel'), () => {
          this.working()
          this.bridge.cancel(run.id)
        }),
      )
    } else {
      if (run.conclusion === 'failure') {
        row.append(
          this.iconButton(icons.refreshAlert, t('actionsRerunFailed'), () => {
            this.working()
            this.bridge.rerunFailed(run.id)
          }),
        )
      }
      row.append(
        this.iconButton(icons.reload, t('actionsRerun'), () => {
          this.working()
          this.bridge.rerun(run.id)
        }),
      )
    }
    return row
  }

  private jobRow(job: RunJob): HTMLDivElement {
    const row = document.createElement('div')
    row.className = 'actions-row is-child'
    row.append(
      this.twisty(
        this.expandedJobs.has(job.id),
        () => {
          if (!this.expandedJobs.delete(job.id)) this.expandedJobs.add(job.id)
          this.render()
        },
        job.steps.length > 0,
      ),
      dot(job.status, job.conclusion),
      this.textButton(job.name, duration(job.seconds), () => {
        if (job.url) this.bridge.openExternal(job.url)
      }),
      this.iconButton(icons.fileText, t('actionsLogs'), () => this.bridge.logs(job.id, job.name)),
    )
    return row
  }

  // ---- Workflows column ----------------------------------------------------

  private workflowRow(w: WorkflowInfo): HTMLDivElement {
    const row = document.createElement('div')
    row.className = 'actions-row'
    const disabled = w.state !== 'active'
    const meta = disabled ? `${w.path} · ${t('actionsDisabled')}` : w.path
    row.append(
      spacer(),
      stateDot(disabled ? 'neutral' : 'success', w.state),
      this.textButton(w.name, meta, () => w.url && this.bridge.openExternal(w.url)),
      this.iconButton(icons.playerPlay, t('actionsTrigger'), () =>
        this.bridge.dispatch(w.id, w.path, w.name),
      ),
    )
    return row
  }

  // ---- Row parts -----------------------------------------------------------

  private twisty(open: boolean, onClick: () => void, enabled = true): HTMLElement {
    if (!enabled) return spacer()
    const b = document.createElement('button')
    b.className = `actions-twisty${open ? ' is-open' : ''}`
    b.innerHTML = icons.chevronRight
    b.setAttribute('aria-label', open ? t('actionsCollapse') : t('actionsExpand'))
    b.addEventListener('click', (e) => {
      e.stopPropagation()
      onClick()
    })
    return b
  }

  private textButton(title: string, meta: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.className = 'actions-text'
    const name = document.createElement('span')
    name.className = 'actions-name'
    name.textContent = title
    b.append(name)
    if (meta) {
      const sub = document.createElement('span')
      sub.className = 'actions-meta'
      sub.textContent = meta
      b.append(sub)
    }
    b.title = title
    b.addEventListener('click', onClick)
    return b
  }

  private leafRow(text: string, depth: number): HTMLDivElement {
    const row = document.createElement('div')
    row.className = `actions-row is-${depth === 2 ? 'grandchild' : 'child'} is-leaf`
    const label = document.createElement('span')
    label.className = 'actions-name'
    label.textContent = text
    row.append(spacer(), label)
    return row
  }

  /** Rerun/cancel is in flight — say so under the runs column until it lands. */
  private working(): void {
    this.runsCol.status.hidden = false
    this.runsCol.status.classList.remove('is-error')
    this.runsCol.status.textContent = t('actionsWorking')
  }

  private onOutside = (e: MouseEvent): void => {
    // The toolbar button handles its own click (toggle) — ignore it here.
    const target = e.target as HTMLElement
    if (this.el && !this.el.contains(target) && !target.closest('[data-key="Actions"]')) this.close()
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') this.close()
  }

  close(): void {
    if (!this.el) return
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = null
    window.removeEventListener('mousedown', this.onOutside, true)
    window.removeEventListener('keydown', this.onKey, true)
    this.el.remove()
    this.el = null
  }
}

function isActive(run: ActionRun): boolean {
  return run.status !== 'completed'
}

/** Status + conclusion collapsed into the states the dot colors. */
function dot(status: string, conclusion: string | null): HTMLSpanElement {
  const state =
    status !== 'completed'
      ? status === 'queued' || status === 'waiting' || status === 'pending'
        ? 'queued'
        : 'running'
      : conclusion === 'success'
        ? 'success'
        : conclusion === 'failure' || conclusion === 'timed_out'
          ? 'failure'
          : 'neutral'
  return stateDot(state, conclusion ?? status)
}

function stateDot(state: string, title: string): HTMLSpanElement {
  const el = document.createElement('span')
  el.className = `actions-dot is-${state}`
  el.title = title
  return el
}

/** Keeps rows without a twisty aligned with the ones that have one. */
function spacer(): HTMLSpanElement {
  const s = document.createElement('span')
  s.className = 'actions-twisty-spacer'
  return s
}

function duration(seconds: number): string {
  if (!seconds) return ''
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

/** "3m", "2h", "4d" — coarse on purpose, runs older than a week show the date. */
function relativeTime(iso: string): string {
  const then = Date.parse(iso)
  if (!Number.isFinite(then)) return ''
  const mins = Math.round((Date.now() - then) / 60000)
  if (mins < 1) return t('actionsJustNow')
  if (mins < 60) return `${mins}m`
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h`
  if (mins < 60 * 24 * 7) return `${Math.round(mins / (60 * 24))}d`
  return new Date(then).toLocaleDateString()
}
