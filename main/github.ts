import { execFile } from 'child_process'
import { parseJobs, parseRuns, parseWorkflows } from './actions'
import type { ActionRun, RepoInfo, RunJob, WorkflowInfo } from './actions'
import { message } from './messages'

interface GitHubRequest {
  method?: 'GET' | 'POST'
  body?: unknown
  /** Ask for the raw response text (job logs) instead of JSON. */
  text?: boolean
}

let cachedToken: string | null = null

function githubToken(): Promise<string> {
  if (cachedToken) return Promise.resolve(cachedToken)
  return new Promise((resolve, reject) => {
    execFile('gh', ['auth', 'token'], (error, output) => {
      if (error || !output.trim()) return reject(new Error(message('githubSignIn')))
      cachedToken = output.trim()
      resolve(cachedToken)
    })
  })
}

export async function githubApi(path: string, opts: GitHubRequest = {}): Promise<unknown> {
  const method = opts.method ?? 'GET'
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await githubToken()}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(opts.body ? { 'content-type': 'application/json' } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  })
  if (res.status === 401) cachedToken = null
  if (!res.ok) {
    // GitHub explains refusals (missing workflow_dispatch, bad input) in the
    // body's `message`; the status alone is useless to the user.
    const detail = await res.text().catch(() => '')
    let explanation = ''
    try {
      explanation = String((JSON.parse(detail) as { message?: unknown }).message ?? '')
    } catch {
      /* not JSON — fall back to the status line */
    }
    throw new Error(explanation || `GitHub ${res.status} ${res.statusText}`)
  }
  if (opts.text) return await res.text()
  // rerun / cancel / dispatch answer 201–204 with an empty body.
  return res.status === 204 || method === 'POST' ? null : await res.json()
}

/** How often the background watcher re-lists runs. GitHub's REST budget is
 * 5000 calls/hour, so a 30s tick is nothing; it also matches how fast Actions
 * status actually moves. */
export const RUN_WATCH_MS = 30_000

export async function listActionRuns(repo: RepoInfo): Promise<ActionRun[]> {
  const json = await githubApi(`/repos/${repo.owner}/${repo.repo}/actions/runs?per_page=20`)
  return parseRuns(json)
}

export async function listWorkflows(repo: RepoInfo): Promise<WorkflowInfo[]> {
  const json = await githubApi(`/repos/${repo.owner}/${repo.repo}/actions/workflows?per_page=100`)
  return parseWorkflows(json)
}

export async function listRunJobs(repo: RepoInfo, runId: number): Promise<RunJob[]> {
  const json = await githubApi(
    `/repos/${repo.owner}/${repo.repo}/actions/runs/${runId}/jobs?per_page=100`,
  )
  return parseJobs(json)
}

/** The workflow file at `ref`, so its workflow_dispatch inputs can be prompted
 * for. Null when it can't be read — dispatch then goes ahead with no inputs. */
export async function fetchWorkflowFile(
  repo: RepoInfo,
  filePath: string,
  ref: string,
): Promise<string | null> {
  try {
    const json = (await githubApi(
      `/repos/${repo.owner}/${repo.repo}/contents/${encodeURI(filePath)}?ref=${encodeURIComponent(ref)}`,
    )) as { content?: unknown; encoding?: unknown }
    if (typeof json?.content !== 'string') return null
    return Buffer.from(json.content, 'base64').toString('utf-8')
  } catch {
    return null
  }
}
