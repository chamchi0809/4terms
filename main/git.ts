import { spawn } from 'child_process'
import * as path from 'path'
import type {
  DiffSides,
  DiffTab,
  GitBranch,
  GitChange,
  GitHistory,
  GitStatus,
  GitSyncOperation,
} from '../shared/protocol'
import {
  BRANCH_FORMAT,
  LOG_FORMAT,
  parseBranches,
  parseLog,
  parseNameStatus,
  parseStatus,
} from './gitParse'
import { looksBinary } from './workspaceFiles'

const HISTORY_LIMIT = 300

export function runGit(cwd: string, args: string[], input?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['--literal-pathspecs', '-c', 'core.quotepath=false', ...args], {
      cwd,
      windowsHide: true,
      env: {
        ...process.env,
        // status rewriting .git/index would retrigger our own watcher
        GIT_OPTIONAL_LOCKS: '0',
        // no tty: a credential or editor prompt would hang forever
        GIT_TERMINAL_PROMPT: '0',
        GIT_MERGE_AUTOEDIT: 'no',
      },
    })
    const output: Buffer[] = []
    const errors: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk))
    child.on('error', reject)
    child.on('close', (exitCode) => {
      if (exitCode === 0) return resolve(Buffer.concat(output))
      const detail = Buffer.concat(errors).toString('utf8').trim()
      // `git commit` with nothing to do explains itself on stdout
      reject(new Error(detail || Buffer.concat(output).toString('utf8').trim() || `git ${args[0]}: exit ${exitCode}`))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input ?? '')
  })
}

export class GitRepository {
  constructor(
    private readonly workspaceFolder: string,
    private readonly trashFile: (absolutePath: string) => Promise<void>,
  ) {}

  private async text(args: string[], input?: string): Promise<string> {
    return (await runGit(this.workspaceFolder, args, input)).toString('utf8')
  }

  /** Not --show-toplevel: that resolves symlinks, so /tmp/x no longer prefixes /private/tmp/x. */
  async root(): Promise<string | null> {
    try {
      const upwards = (await this.text(['rev-parse', '--show-cdup'])).trim()
      return path.resolve(this.workspaceFolder, upwards)
    } catch {
      return null
    }
  }

  async gitDirectory(): Promise<string | null> {
    try {
      return (await this.text(['rev-parse', '--absolute-git-dir'])).trim()
    } catch {
      return null
    }
  }

  private async requireRoot(): Promise<string> {
    const root = await this.root()
    if (!root) throw new Error('Not a git repository')
    return root
  }

  private withFilePath(root: string): <Change extends { path: string }>(change: Change) => Change & { filePath: string } {
    return (change) => {
      const absolutePath = path.join(root, change.path)
      const relative = path.relative(this.workspaceFolder, absolutePath)
      const filePath = relative.startsWith('..') ? absolutePath : relative.split(path.sep).join('/')
      return { ...change, filePath }
    }
  }

  async status(): Promise<GitStatus | null> {
    const root = await this.root()
    if (!root) return null
    const parsed = parseStatus(
      (
        await runGit(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'])
      ).toString('utf8'),
    )
    const addFilePath = this.withFilePath(root)
    return {
      ...parsed,
      conflicts: parsed.conflicts.map(addFilePath),
      staged: parsed.staged.map(addFilePath),
      unstaged: parsed.unstaged.map(addFilePath),
    }
  }

  private async withPaths(args: string[], paths: string[]): Promise<void> {
    if (paths.length === 0) return
    // argv caps at ~32KB on Windows
    await runGit(
      await this.requireRoot(),
      [...args, '--pathspec-from-file=-', '--pathspec-file-nul'],
      paths.join('\0'),
    )
  }

  private pathsOf(changes: GitChange[]): string[] {
    return changes.flatMap((change) =>
      change.originalPath && change.code === 'R' ? [change.path, change.originalPath] : [change.path],
    )
  }

  stage(changes: GitChange[]): Promise<void> {
    return this.withPaths(['add', '-A'], this.pathsOf(changes))
  }

  async unstage(changes: GitChange[]): Promise<void> {
    const hasHead = await this.text(['rev-parse', '--verify', '--quiet', 'HEAD']).then(
      () => true,
      () => false,
    )
    await this.withPaths(
      hasHead ? ['restore', '--staged'] : ['rm', '--cached', '-r', '--quiet'],
      this.pathsOf(changes),
    )
  }

  async discard(changes: GitChange[]): Promise<void> {
    const root = await this.requireRoot()
    const untracked = changes.filter((change) => change.code === '?')
    await this.withPaths(['restore'], this.pathsOf(changes.filter((change) => change.code !== '?')))
    for (const change of untracked) await this.trashFile(path.join(root, change.path))
  }

  async commit(message: string): Promise<void> {
    await this.text(['commit', '-F', '-'], message)
  }

  async history(): Promise<GitHistory | null> {
    if (!(await this.root())) return null
    const branches = parseBranches(
      await this.text(['for-each-ref', `--format=${BRANCH_FORMAT}`, 'refs/heads', 'refs/remotes']),
    )
    // fails on a repository without commits
    const log = await this.text([
      'log',
      '--topo-order',
      `--max-count=${HISTORY_LIMIT}`,
      `--format=${LOG_FORMAT}`,
      '--decorate=short',
      '--branches',
      '--remotes',
      '--tags',
      'HEAD',
    ]).catch(() => '')
    return { commits: parseLog(log), branches }
  }

  async commitChanges(hash: string): Promise<GitChange[]> {
    const root = await this.requireRoot()
    const output = await this.text([
      'diff-tree',
      '-r',
      '-z',
      '-M',
      '--root',
      '--no-commit-id',
      '--name-status',
      '--diff-merges=first-parent',
      hash,
    ])
    return parseNameStatus(output).map(this.withFilePath(root))
  }

  private async blob(revision: string, filePath: string): Promise<Buffer> {
    try {
      return await runGit(await this.requireRoot(), ['show', `${revision}:${filePath}`])
    } catch {
      // absent on this side: added or deleted
      return Buffer.alloc(0)
    }
  }

  async diffSides(diff: DiffTab): Promise<DiffSides> {
    const originalPath = diff.originalPath ?? diff.path
    const originalRevision =
      diff.source === 'commit' ? `${diff.commit}^` : diff.source === 'staged' ? 'HEAD' : ''
    const original = await this.blob(originalRevision, originalPath)
    const modified =
      diff.source === 'working'
        ? null
        : await this.blob(diff.source === 'commit' ? String(diff.commit) : '', diff.path)
    return {
      original: original.toString('utf8'),
      modified: modified?.toString('utf8') ?? null,
      isBinary: looksBinary(original) || (modified !== null && looksBinary(modified)),
    }
  }

  async switchBranch(branch: GitBranch): Promise<void> {
    if (!branch.isRemote) {
      await this.text(['switch', branch.name])
      return
    }
    const localName = branch.name.slice(branch.name.indexOf('/') + 1)
    const hasLocal = await this.text(['show-ref', '--verify', '--quiet', `refs/heads/${localName}`]).then(
      () => true,
      () => false,
    )
    await this.text(hasLocal ? ['switch', localName] : ['switch', '--track', branch.name])
  }

  async createBranch(name: string): Promise<void> {
    await this.text(['switch', '-c', name])
  }

  async sync(operation: GitSyncOperation): Promise<void> {
    if (operation === 'fetch') await this.text(['fetch', '--all', '--prune'])
    if (operation === 'pull') await this.text(['pull'])
    if (operation === 'push') {
      const status = await this.status()
      if (!status?.branch) throw new Error('HEAD is detached')
      await this.text(status.upstream ? ['push'] : ['push', '--set-upstream', 'origin', status.branch])
    }
  }

  async currentBranch(): Promise<string | undefined> {
    return (await this.text(['branch', '--show-current']).catch(() => '')).trim() || undefined
  }

  async originUrl(): Promise<string | null> {
    const url = await this.text(['config', '--get', 'remote.origin.url']).catch(() => '')
    if (url.trim()) return url.trim()
    const anyRemote = await this.text(['config', '--get-regexp', '^remote\\..*\\.url$']).catch(() => '')
    return anyRemote.split('\n')[0]?.split(' ')[1] ?? null
  }

  async listFiles(): Promise<string[]> {
    const [listed, deleted] = await Promise.all([
      this.text(['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
      this.text(['ls-files', '-z', '--deleted']),
    ])
    const missing = new Set(deleted.split('\0'))
    return [...new Set(listed.split('\0'))].filter((file) => file && !missing.has(file))
  }

  async ignoredAmong(paths: string[]): Promise<Set<string>> {
    if (paths.length === 0) return new Set()
    // check-ignore dies on --literal-pathspecs; exit 1 = none ignored
    const output = await this.text(
      ['--no-literal-pathspecs', 'check-ignore', '-z', '--stdin'],
      paths.join('\0'),
    ).catch(() => '')
    return new Set(output.split('\0').filter(Boolean))
  }
}
