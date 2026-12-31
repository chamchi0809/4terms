import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import type { NoticeAction, PromptRequest } from '../shared/protocol'
import { parseDispatchInputs, parseGitHubUrl } from './actions'
import type { ActionRun, DispatchInput, RepoInfo } from './actions'
import type { GitRepository } from './git'
import {
  RUN_WATCH_MS,
  fetchWorkflowFile,
  githubApi,
  listActionRuns,
  listRunJobs,
  listWorkflows,
} from './github'
import { message } from './messages'

const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

export interface ActionsHostHooks {
  post(message: unknown): void
  notice(level: 'info' | 'error', text: string, actions?: NoticeAction[]): void
  prompt(request: Omit<PromptRequest, 'requestId'>): Promise<string | null>
}

export class ActionsHost {
  private runWatchTimer: ReturnType<typeof setInterval> | null = null
  private isPolling = false
  private readonly runStatuses = new Map<number, 'active' | 'done'>()

  constructor(
    private readonly git: GitRepository | null,
    private readonly hooks: ActionsHostHooks,
  ) {}

  dispose(): void {
    if (this.runWatchTimer) clearInterval(this.runWatchTimer)
  }

  private async repository(): Promise<RepoInfo | null> {
    const url = await this.git?.originUrl()
    return url ? parseGitHubUrl(url) : null
  }

  private async requireRepository(): Promise<RepoInfo> {
    const repository = await this.repository()
    if (!repository) throw new Error(message('noGitHubRemote'))
    return repository
  }

  async postRuns(actionError: string | null = null): Promise<void> {
    const repository = await this.repository()
    if (!repository) {
      this.hooks.post({ type: 'actions', repo: null, runs: [], error: null })
      return
    }
    const repo = `${repository.owner}/${repository.repo}`
    try {
      const runs = await listActionRuns(repository)
      this.hooks.post({ type: 'actions', repo, runs, error: actionError })
      this.runWatchTimer ??= setInterval(() => void this.pollRuns(), RUN_WATCH_MS)
      this.noteRunStatuses(runs)
    } catch (error) {
      this.hooks.post({ type: 'actions', repo, runs: [], error: (error as Error).message })
    }
  }

  async postWorkflows(actionError: string | null = null): Promise<void> {
    const repository = await this.repository()
    if (!repository) {
      this.hooks.post({ type: 'workflows', repo: null, workflows: [], error: null })
      return
    }
    const repo = `${repository.owner}/${repository.repo}`
    try {
      const workflows = await listWorkflows(repository)
      this.hooks.post({ type: 'workflows', repo, workflows, error: actionError })
    } catch (error) {
      this.hooks.post({ type: 'workflows', repo, workflows: [], error: (error as Error).message })
    }
  }

  async changeRun(runId: number, action: 'rerun' | 'rerunFailed' | 'cancel'): Promise<void> {
    const endpoint = { rerun: 'rerun', rerunFailed: 'rerun-failed-jobs', cancel: 'cancel' }[action]
    let failure: string | null = null
    try {
      const { owner, repo } = await this.requireRepository()
      await githubApi(`/repos/${owner}/${repo}/actions/runs/${runId}/${endpoint}`, { method: 'POST' })
      // the runs list still reports the old state right after a 2xx
      await delay(800)
    } catch (error) {
      failure = (error as Error).message
    }
    await this.postRuns(failure)
  }

  async postJobs(runId: number): Promise<void> {
    try {
      const jobs = await listRunJobs(await this.requireRepository(), runId)
      this.hooks.post({ type: 'actionJobs', runId, jobs, error: null })
    } catch (error) {
      this.hooks.post({ type: 'actionJobs', runId, jobs: [], error: (error as Error).message })
    }
  }

  async openJobLogs(jobId: number, name: string): Promise<void> {
    try {
      const { owner, repo } = await this.requireRepository()
      const log = (await githubApi(`/repos/${owner}/${repo}/actions/jobs/${jobId}/logs`, {
        text: true,
      })) as string
      const directory = path.join(os.tmpdir(), '4terms-logs')
      await fs.promises.mkdir(directory, { recursive: true })
      const filePath = path.join(directory, `${name.replace(/[^\p{L}\p{N}._-]+/gu, '-')}-${jobId}.log`)
      await fs.promises.writeFile(filePath, log || message('emptyLog'))
      this.hooks.post({ type: 'openFile', filePath })
    } catch (error) {
      this.hooks.notice('error', message('logsFailed', name, (error as Error).message))
    }
  }

  async dispatchWorkflow(workflowId: number, filePath: string, name: string): Promise<void> {
    try {
      const repository = await this.requireRepository()
      const ref = await this.hooks.prompt({
        placeholder: message('dispatchRef', name),
        initialValue: (await this.git?.currentBranch()) ?? 'main',
        isRequired: true,
      })
      if (!ref) return
      const workflow = filePath ? await fetchWorkflowFile(repository, filePath, ref) : null
      const inputs = await this.promptInputs(workflow ? parseDispatchInputs(workflow) : [])
      if (!inputs) return

      const { owner, repo } = repository
      await githubApi(`/repos/${owner}/${repo}/actions/workflows/${workflowId}/dispatches`, {
        method: 'POST',
        body: { ref, inputs },
      })
      this.hooks.notice('info', message('dispatched', name, ref))
      // new run takes 1-2s to show up in the list
      await delay(2000)
      await this.postRuns()
    } catch (error) {
      await this.postWorkflows((error as Error).message)
    }
  }

  private async promptInputs(definitions: DispatchInput[]): Promise<Record<string, string> | null> {
    const values: Record<string, string> = {}
    for (const definition of definitions) {
      const label = definition.description
        ? `${definition.name}: ${definition.description}`
        : definition.name
      const choices = definition.type === 'boolean' ? ['true', 'false'] : definition.options
      const hasChoices = definition.type === 'boolean' || definition.type === 'choice'
      const value = await this.hooks.prompt({
        placeholder: definition.required ? `${label} (${message('required')})` : label,
        initialValue: hasChoices ? undefined : definition.default,
        isRequired: definition.required,
        choices: hasChoices && choices?.length ? choices : undefined,
      })
      if (value === null) return null
      if (value !== '') values[definition.name] = value
    }
    return values
  }

  private async pollRuns(): Promise<void> {
    if (this.isPolling) return
    this.isPolling = true
    try {
      const repository = await this.requireRepository()
      const runs = await listActionRuns(repository)
      for (const run of runs) {
        if (run.status === 'completed' && this.runStatuses.get(run.id) === 'active') {
          this.announceRun(run)
        }
      }
      this.noteRunStatuses(runs)
      const repo = `${repository.owner}/${repository.repo}`
      this.hooks.post({ type: 'actions', repo, runs, error: null })
    } catch {
      // offline, rate-limited, signed out: next tick
    } finally {
      this.isPolling = false
    }
  }

  private noteRunStatuses(runs: ActionRun[]): void {
    this.runStatuses.clear()
    for (const run of runs) {
      this.runStatuses.set(run.id, run.status === 'completed' ? 'done' : 'active')
    }
  }

  private announceRun(run: ActionRun): void {
    const label = `${run.name} #${run.number}`
    const open: NoticeAction = {
      label: message('openOnGitHub'),
      message: { type: 'openExternal', url: run.url },
    }
    if (run.conclusion === 'success') {
      this.hooks.notice('info', message('runSucceeded', label), [open])
      return
    }
    this.hooks.notice('error', message('runEnded', label, run.conclusion ?? 'finished'), [
      open,
      { label: message('rerun'), message: { type: 'actions.run', action: 'rerun', id: run.id } },
    ])
  }
}
