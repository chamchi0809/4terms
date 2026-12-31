// =============================================================================
// GitHub Actions — pure helpers (origin-remote parsing, API payload → panel
// row). Ported from the github-actions-manager extension.
//
// ponytail: runs list + rerun/cancel + workflow_dispatch. No log viewer and no
// background run watcher — add if someone asks.
// =============================================================================

export interface RepoInfo {
  owner: string
  repo: string
}

/** One workflow run, trimmed to what the dropdown shows. */
export interface ActionRun {
  id: number
  /** Workflow name, e.g. "CI". */
  name: string
  /** Commit / dispatch title of this run. */
  title: string
  /** queued | in_progress | completed | waiting | … */
  status: string
  /** success | failure | cancelled | … — null until the run completes. */
  conclusion: string | null
  branch: string
  actor: string
  number: number
  createdAt: string
  url: string
}

/** owner/repo out of an `origin` URL, ssh or https, with or without `.git`. */
export function parseGitHubUrl(url: string): RepoInfo | null {
  const m =
    /git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/.exec(url.trim()) ??
    /https?:\/\/(?:[^@]+@)?github\.com\/([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(url.trim())
  return m ? { owner: m[1], repo: m[2] } : null
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback
}

/** GET /actions/runs payload → rows, dropping anything without a usable id. */
export function parseRuns(payload: unknown): ActionRun[] {
  const list = (payload as { workflow_runs?: unknown })?.workflow_runs
  if (!Array.isArray(list)) return []
  const out: ActionRun[] = []
  for (const row of list) {
    const r = row as Record<string, unknown>
    const id = Number(r?.id)
    if (!Number.isFinite(id)) continue
    out.push({
      id,
      name: str(r.name, 'Workflow'),
      title: str(r.display_title) || str(r.head_commit && (r.head_commit as Record<string, unknown>).message).split('\n')[0],
      status: str(r.status, 'unknown'),
      conclusion: typeof r.conclusion === 'string' ? r.conclusion : null,
      branch: str(r.head_branch),
      actor: str((r.actor as Record<string, unknown>)?.login),
      number: Number(r.run_number) || 0,
      createdAt: str(r.created_at),
      url: str(r.html_url),
    })
  }
  return out
}

/** A run GitHub may still change — the panel keeps polling while one exists. */
export function isRunActive(run: ActionRun): boolean {
  return run.status !== 'completed'
}

/** One step inside a job. */
export interface JobStep {
  number: number
  name: string
  status: string
  conclusion: string | null
}

/** One job of a run, with its steps — the panel's expandable tree. */
export interface RunJob {
  id: number
  name: string
  status: string
  conclusion: string | null
  /** Wall-clock seconds the job took (or has taken so far), 0 if unknown. */
  seconds: number
  url: string
  steps: JobStep[]
}

/** GET /actions/runs/{id}/jobs payload → the panel's job rows. */
export function parseJobs(payload: unknown): RunJob[] {
  const list = (payload as { jobs?: unknown })?.jobs
  if (!Array.isArray(list)) return []
  const out: RunJob[] = []
  for (const row of list) {
    const j = row as Record<string, unknown>
    const id = Number(j?.id)
    if (!Number.isFinite(id)) continue
    const steps = Array.isArray(j.steps) ? j.steps : []
    out.push({
      id,
      name: str(j.name, 'job'),
      status: str(j.status, 'unknown'),
      conclusion: typeof j.conclusion === 'string' ? j.conclusion : null,
      seconds: elapsedSeconds(str(j.started_at), str(j.completed_at)),
      url: str(j.html_url),
      steps: steps.map((s, i) => {
        const st = s as Record<string, unknown>
        return {
          number: Number(st?.number) || i + 1,
          name: str(st?.name, 'step'),
          status: str(st?.status, 'unknown'),
          conclusion: typeof st?.conclusion === 'string' ? st.conclusion : null,
        }
      }),
    })
  }
  return out
}

/** Seconds between two ISO stamps; a missing end means "still running", timed
 * against now. 0 when there is no usable start. */
export function elapsedSeconds(startedAt: string, completedAt: string, now = Date.now()): number {
  const start = Date.parse(startedAt)
  if (!Number.isFinite(start)) return 0
  const end = Date.parse(completedAt)
  return Math.max(0, Math.round(((Number.isFinite(end) ? end : now) - start) / 1000))
}

/** One workflow definition in .github/workflows. */
export interface WorkflowInfo {
  id: number
  name: string
  path: string
  /** active | disabled_manually | disabled_inactivity */
  state: string
  url: string
}

/** GET /actions/workflows payload → rows. */
export function parseWorkflows(payload: unknown): WorkflowInfo[] {
  const list = (payload as { workflows?: unknown })?.workflows
  if (!Array.isArray(list)) return []
  const out: WorkflowInfo[] = []
  for (const row of list) {
    const w = row as Record<string, unknown>
    const id = Number(w?.id)
    if (!Number.isFinite(id)) continue
    out.push({
      id,
      name: str(w.name, 'Workflow'),
      path: str(w.path),
      state: str(w.state, 'active'),
      url: str(w.html_url),
    })
  }
  return out
}

/** One `on.workflow_dispatch.inputs` entry, as the trigger prompt needs it. */
export interface DispatchInput {
  name: string
  description: string
  required: boolean
  default?: string
  /** string | boolean | choice | environment | number */
  type?: string
  options?: string[]
}

/** Pull `on.workflow_dispatch.inputs` out of a workflow file.
 *
 * ponytail: an indentation scanner, not a YAML parser — these few keys are all
 * we need and a real parser would be a new dependency. It reads the block's own
 * indent step instead of assuming two spaces, so 4-space files work too. Swap in
 * a YAML library if we ever need more of the file. */
export function parseDispatchInputs(yaml: string): DispatchInput[] {
  const lines = yaml.split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith('#'))
  const indentOf = (l: string): number => l.length - l.trimStart().length

  // Find `workflow_dispatch:` and the `inputs:` mapping nested under it.
  let i = lines.findIndex((l) => /^\s*workflow_dispatch\s*:/.test(l))
  if (i < 0) return []
  const dispatchIndent = indentOf(lines[i])
  let inputsIndent = -1
  for (i++; i < lines.length; i++) {
    if (indentOf(lines[i]) <= dispatchIndent) return [] // block ended, no inputs
    if (/^\s*inputs\s*:/.test(lines[i])) {
      inputsIndent = indentOf(lines[i])
      i++
      break
    }
  }
  if (inputsIndent < 0) return []

  const out: DispatchInput[] = []
  // The first child of `inputs:` sets the indent every input name sits at;
  // anything deeper is that input's properties.
  let nameIndent = -1
  let current: DispatchInput | null = null
  for (; i < lines.length; i++) {
    const line = lines[i]
    const indent = indentOf(line)
    if (indent <= inputsIndent) break
    if (nameIndent < 0) nameIndent = indent

    const body = line.trim()
    if (indent === nameIndent) {
      const name = /^([\w.-]+)\s*:/.exec(body)?.[1]
      current = name ? { name, description: '', required: false } : null
      if (current) out.push(current)
      continue
    }
    if (!current) continue

    const prop = /^(description|required|default|type)\s*:\s*(.*)$/.exec(body)
    if (prop) {
      const value = unquote(prop[2])
      if (prop[1] === 'description') current.description = value
      else if (prop[1] === 'required') current.required = value === 'true'
      else if (prop[1] === 'default') current.default = value
      else current.type = value
      continue
    }
    if (/^options\s*:/.test(body)) current.options = []
    else if (current.options && body.startsWith('- ')) current.options.push(unquote(body.slice(2)))
  }
  return out
}

function unquote(v: string): string {
  return v.trim().replace(/^['"]|['"]$/g, '')
}
