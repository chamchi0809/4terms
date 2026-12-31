import { spawn } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import type {
  DiffSides,
  DiffTab,
  GitBlame,
  GitBranch,
  GitChange,
  GitContext,
  GitHistory,
  GitLineChanges,
  GitStatus,
  GitSyncOperation,
  LineTotal,
} from '../shared/protocol'
import { parseLineChanges } from '../shared/lineChanges'
import {
  BRANCH_FORMAT,
  LOG_FORMAT,
  parseBlame,
  parseBranches,
  parseLog,
  parseNameStatus,
  parseNumstat,
  parseStatus,
} from './gitParse'
import { looksBinary } from './workspaceFiles'

const HISTORY_LIMIT = 300

const MAX_COUNTED_UNTRACKED = 2000
const MAX_COUNTED_BYTES = 20 * 1024 * 1024

const MAX_LOG_ENTRIES = 2000
const log: string[] = []

export const gitLog = (): string => log.join('\n')

function record(cwd: string, args: string[], startedAt: number, error = ''): void {
  const text = `${new Date(startedAt).toISOString()} [${cwd}] git ${args.join(' ')} [${Date.now() - startedAt}ms]`
  // user:token@host
  log.push((error ? `${text}\n${error}` : text).replace(/:\/\/[^/@\s]+@/g, '://***@'))
  if (log.length > MAX_LOG_ENTRIES) log.splice(0, log.length - MAX_LOG_ENTRIES)
}

export function runGit(cwd: string, args: string[], input?: string): Promise<Buffer> {
  const startedAt = Date.now()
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
        GIT_EDITOR: 'true',
        // error texts are matched, and paths stay UTF-8
        LC_ALL: 'en_US.UTF-8',
        LANGUAGE: 'en',
      },
    })
    const output: Buffer[] = []
    const errors: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk))
    child.on('error', reject)
    child.on('close', (exitCode) => {
      const detail = Buffer.concat(errors).toString('utf8').trim()
      record(cwd, args, startedAt, detail)
      if (exitCode === 0) return resolve(Buffer.concat(output))
      // `git commit` with nothing to do explains itself on stdout
      reject(new Error(detail || Buffer.concat(output).toString('utf8').trim() || `git ${args[0]}: exit ${exitCode}`))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input ?? '')
  })
}

const isMissing = async (filePath: string): Promise<boolean> =>
  fs.promises.access(filePath).then(
    () => false,
    () => true,
  )

/** As git counts them: a last line without a line break is one too. */
function countLines(bytes: Buffer): number {
  let lines = bytes.length > 0 && bytes[bytes.length - 1] !== 10 ? 1 : 0
  for (let at = bytes.indexOf(10); at !== -1; at = bytes.indexOf(10, at + 1)) lines++
  return lines
}

/** Text that survives a decode and encode round trip. */
function exactText(bytes: Buffer): string {
  const text = bytes.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error('The file is not UTF-8 text.')
  return text
}

export async function cloneRepository(
  url: string,
  parentFolder: string,
  isRecursive: boolean,
): Promise<string> {
  const name =
    url
      .replace(/[\\/]+$/, '')
      .replace(/^.*[\\/:]/, '')
      .replace(/\.git$/, '') || 'repository'
  let target = path.join(parentFolder, name)
  for (let suffix = 1; !(await isMissing(target)); suffix++) {
    target = path.join(parentFolder, `${name}-${suffix}`)
  }
  await runGit(parentFolder, [
    'clone',
    ...(isRecursive ? ['--recursive'] : []),
    '--',
    url,
    target,
  ])
  return target
}

export async function initRepository(folder: string): Promise<void> {
  const configured = await runGit(folder, ['config', '--get', 'init.defaultBranch']).catch(() => '')
  await runGit(folder, ['init', '-b', configured.toString().trim() || 'main'])
}

export class GitRepository {
  /** Hidden from the UI by "Close Repository"; nothing on disk changes. */
  isClosed = false
  private untrackedLines = new Map<string, { version: string; lines: number }>()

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
    const root = this.isClosed ? null : await this.root()
    if (!root) return null
    const parsed = parseStatus(
      (
        await runGit(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'])
      ).toString('utf8'),
    )
    const addFilePath = this.withFilePath(root)
    const [hasOrigin, stagedLines, unstagedLines] = await Promise.all([
      this.text(['remote', 'get-url', 'origin']).then(
        () => true,
        () => false,
      ),
      this.lineTotal(root, parsed.staged, true),
      this.lineTotal(root, parsed.unstaged, false),
    ])
    return {
      ...parsed,
      hasOrigin,
      stagedLines,
      unstagedLines,
      conflicts: parsed.conflicts.map(addFilePath),
      staged: parsed.staged.map(addFilePath),
      unstaged: parsed.unstaged.map(addFilePath),
    }
  }

  private async lineTotal(
    root: string,
    changes: Omit<GitChange, 'filePath'>[],
    isStaged: boolean,
  ): Promise<LineTotal | null> {
    const untracked = changes.filter((change) => change.code === '?')
    if (untracked.length > MAX_COUNTED_UNTRACKED) return null
    const total: LineTotal = { added: 0, removed: 0 }
    try {
      if (changes.length > untracked.length) {
        const output = await runGit(root, [
          'diff',
          '--numstat',
          '-z',
          '-M',
          '--no-ext-diff',
          ...(isStaged ? ['--cached'] : []),
        ])
        const byPath = parseNumstat(output.toString('utf8'))
        // conflicted files are listed by git, but not part of the section
        for (const { path: changedPath } of changes) {
          total.added += byPath.get(changedPath)?.added ?? 0
          total.removed += byPath.get(changedPath)?.removed ?? 0
        }
      }
      if (!isStaged) {
        const paths = untracked.map((change) => path.join(root, change.path))
        total.added += await this.countUntrackedLines(paths)
      }
      return total
    } catch {
      return null
    }
  }

  private async countUntrackedLines(paths: string[]): Promise<number> {
    const counted: typeof this.untrackedLines = new Map()
    let total = 0
    for (const filePath of paths) {
      const stats = await fs.promises.lstat(filePath).catch(() => null)
      if (!stats?.isFile() || stats.size > MAX_COUNTED_BYTES) continue
      const version = `${stats.mtimeMs}:${stats.size}`
      let entry = this.untrackedLines.get(filePath)
      if (entry?.version !== version) {
        const bytes = await fs.promises.readFile(filePath).catch(() => Buffer.alloc(0))
        entry = { version, lines: looksBinary(bytes) ? 0 : countLines(bytes) }
      }
      counted.set(filePath, entry)
      total += entry.lines
    }
    this.untrackedLines = counted
    return total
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
    if (this.isClosed || !(await this.root())) return null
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
    const commit = String(diff.commit)
    const originalRevision = {
      working: '',
      staged: 'HEAD',
      commit: `${commit}^`,
      compare: commit,
      head: 'HEAD',
      merge: ':3',
    }[diff.source]
    const original = await this.blob(originalRevision, originalPath)
    const modified = {
      working: () => null,
      staged: () => this.blob('', diff.path),
      commit: () => this.blob(commit, diff.path),
      compare: () => null,
      head: () => original,
      merge: () => null,
    }
    return this.sidesOf(original, await modified[diff.source]())
  }

  private sidesOf(original: Buffer, modified: Buffer | null): DiffSides {
    return {
      original: original.toString('utf8'),
      modified: modified?.toString('utf8') ?? null,
      isBinary: looksBinary(original) || (modified !== null && looksBinary(modified)),
    }
  }

  async context(): Promise<GitContext> {
    const context: GitContext = {
      hasFolder: true,
      root: await this.root(),
      isClosed: this.isClosed,
      operations: [],
      parentRepository: null,
      unsafeRepository: null,
    }
    if (!context.root) {
      const failure = await this.text(['rev-parse', '--git-dir']).catch((error) => String(error))
      context.unsafeRepository =
        /dubious ownership in repository at '(.+)'/.exec(failure)?.[1] ?? null
      return context
    }
    if (path.relative(context.root, this.workspaceFolder)) context.parentRepository = context.root
    const gitDirectory = await this.gitDirectory()
    const markers = [
      ['MERGE_HEAD', 'merge'],
      ['rebase-merge', 'rebase'],
      ['rebase-apply', 'rebase'],
      ['CHERRY_PICK_HEAD', 'cherryPick'],
    ] as const
    for (const [marker, operation] of markers) {
      if (gitDirectory && !(await isMissing(path.join(gitDirectory, marker)))) {
        context.operations.push(operation)
      }
    }
    return context
  }

  async run(args: string[], input?: string): Promise<string> {
    const root = (await this.root()) ?? this.workspaceFolder
    return (await runGit(root, args, input)).toString('utf8')
  }

  async repositoryPath(absolutePath: string): Promise<string | null> {
    const relative = path.relative(await this.requireRoot(), absolutePath)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
    return relative.split(path.sep).join('/')
  }

  async absolutePath(repositoryPath: string): Promise<string> {
    return path.join(await this.requireRoot(), repositoryPath)
  }

  async changesSince(revision: string): Promise<GitChange[]> {
    const root = await this.requireRoot()
    const output = await runGit(root, ['diff', '--name-status', '-z', '-M', revision, '--'])
    return parseNameStatus(output.toString('utf8')).map(this.withFilePath(root))
  }

  async lineChanges(
    source: 'working' | 'staged',
    filePath: string,
    originalPath = filePath,
  ): Promise<GitLineChanges> {
    const root = await this.requireRoot()
    const isStaged = source === 'staged'
    const filter = (await runGit(root, ['check-attr', '-z', 'filter', '--', filePath]))
      .toString('utf8')
      .split('\0')[2]
    if (filter !== 'unspecified' && filter !== 'unset') {
      throw new Error(`Partial staging does not work on files with a git filter (${filter}).`)
    }
    const diff = await runGit(root, [
      'diff',
      ...(isStaged ? ['--cached'] : []),
      '-M',
      '--unified=0',
      '--inter-hunk-context=0',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--',
      ...new Set([filePath, originalPath]),
    ])
    const [original, modified] = await Promise.all([
      this.blob(isStaged ? 'HEAD' : '', isStaged ? originalPath : filePath),
      isStaged ? this.blob('', filePath) : fs.promises.readFile(path.join(root, filePath)),
    ])
    return {
      original: exactText(original),
      modified: exactText(modified),
      changes: parseLineChanges(diff.toString('utf8')),
    }
  }

  async writeIndex(filePath: string, content: string): Promise<void> {
    const root = await this.requireRoot()
    const entry = (await runGit(root, ['ls-files', '-s', '-z', '--', filePath])).toString('utf8')
    const mode = entry.split(' ')[0]
    if (!mode) throw new Error(`${filePath} is not in the index.`)
    const hash = await runGit(root, ['hash-object', '-w', '--no-filters', '--stdin'], content)
    await runGit(root, [
      'update-index',
      '--cacheinfo',
      `${mode},${hash.toString('utf8').trim()},${filePath}`,
    ])
  }

  async blame(absolutePath: string, content: string): Promise<GitBlame> {
    const root = await this.requireRoot()
    const filePath = await this.repositoryPath(absolutePath)
    if (!filePath) return { commits: {}, lines: [] }
    const args = ['blame', '--porcelain', '--contents', '-', '--', filePath]
    // untracked files have no blame
    const output = await runGit(root, args, content).catch(() => '')
    return parseBlame(output.toString())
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
    if (operation === 'push' || operation === 'sync') {
      const status = await this.status()
      if (!status?.branch) throw new Error('HEAD is detached')
      if (operation === 'sync' && status.upstream) await this.text(['pull'])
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
