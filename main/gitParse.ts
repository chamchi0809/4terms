import type { GitBlame, GitBranch, GitChange, GitChangeCode, GitCommit, GitStatus, LineTotal } from '../shared/protocol'

type ParsedChange = Omit<GitChange, 'filePath'>
export type ParsedStatus = Omit<
  GitStatus,
  'hasOrigin' | 'conflicts' | 'staged' | 'unstaged' | 'stagedLines' | 'unstagedLines'
> & {
  conflicts: ParsedChange[]
  staged: ParsedChange[]
  unstaged: ParsedChange[]
}

/** `git status --porcelain=v2 --branch -z` */
export function parseStatus(output: string): ParsedStatus {
  const status: ParsedStatus = {
    branch: null,
    headCommit: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    conflicts: [],
    staged: [],
    unstaged: [],
  }
  const records = output.split('\0')
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    const fields = record.split(' ')
    const pathAfter = (fieldCount: number): string => fields.slice(fieldCount).join(' ')
    switch (fields[0]) {
      case '#':
        if (fields[1] === 'branch.oid') status.headCommit = fields[2] === '(initial)' ? null : fields[2]
        if (fields[1] === 'branch.head') status.branch = fields[2] === '(detached)' ? null : fields[2]
        if (fields[1] === 'branch.upstream') status.upstream = fields[2]
        if (fields[1] === 'branch.ab') {
          status.ahead = Math.abs(Number(fields[2]))
          status.behind = Math.abs(Number(fields[3]))
        }
        break
      case '1':
      case '2': {
        const isRename = fields[0] === '2'
        const path = pathAfter(isRename ? 9 : 8)
        const originalPath = isRename ? records[++index] : undefined
        const [indexCode, worktreeCode] = fields[1]
        const change = (code: string): ParsedChange => ({
          path,
          code: code as GitChangeCode,
          ...(originalPath && (code === 'R' || code === 'C') ? { originalPath } : {}),
        })
        if (indexCode !== '.') status.staged.push(change(indexCode))
        if (worktreeCode !== '.') status.unstaged.push(change(worktreeCode))
        break
      }
      case 'u':
        status.conflicts.push({ path: pathAfter(10), code: 'U' })
        break
      case '?':
        status.unstaged.push({ path: pathAfter(1), code: '?' })
        break
    }
  }
  return status
}

export const LOG_FORMAT = '%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s%x1e'

export function parseLog(output: string): GitCommit[] {
  return output
    .split('\x1e')
    .map((record) => record.replace(/^\n/, ''))
    .filter(Boolean)
    .map((record) => {
      const [hash, parents, author, authoredAt, refs, subject] = record.split('\x1f')
      return {
        hash,
        parents: parents ? parents.split(' ') : [],
        author,
        authoredAt: Number(authoredAt),
        refs: refs ? refs.split(', ') : [],
        subject,
      }
    })
}

export const BRANCH_FORMAT = '%(refname)%1f%(HEAD)%1f%(symref)'

export function parseBranches(output: string): GitBranch[] {
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\x1f'))
    .filter(([, , symbolicTarget]) => !symbolicTarget)
    .map(([ref, head]) => ({
      name: ref.replace(/^refs\/(heads|remotes)\//, ''),
      isRemote: ref.startsWith('refs/remotes/'),
      isCurrent: head === '*',
    }))
}

/** `git blame --porcelain` */
export function parseBlame(output: string): GitBlame {
  const blame: GitBlame = { commits: {}, lines: [] }
  let hash = ''
  for (const line of output.split('\n')) {
    if (line.startsWith('\t')) continue
    const header = /^([0-9a-f]{40,64}) \d+ (\d+)/.exec(line)
    if (header) {
      hash = header[1]
      blame.commits[hash] ??= { author: '', authoredAt: 0, subject: '' }
      blame.lines[Number(header[2]) - 1] = hash
      continue
    }
    const commit = blame.commits[hash]
    if (!commit) continue
    if (line.startsWith('author ')) commit.author = line.slice(7)
    if (line.startsWith('author-time ')) commit.authoredAt = Number(line.slice(12))
    if (line.startsWith('summary ')) commit.subject = line.slice(8)
  }
  return blame
}

/** `git diff --numstat -z`, by path; binary files count as 0. */
export function parseNumstat(output: string): Map<string, LineTotal> {
  const totals = new Map<string, LineTotal>()
  const records = output.split('\0')
  for (let index = 0; index < records.length; index++) {
    const fields = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(records[index])
    if (!fields) continue
    // a rename leaves the path empty and appends the old and the new one
    const path = fields[3] || records[(index += 2)]
    totals.set(path, { added: Number(fields[1]) || 0, removed: Number(fields[2]) || 0 })
  }
  return totals
}

/** `git diff-tree --name-status -z` */
export function parseNameStatus(output: string): ParsedChange[] {
  const fields = output.split('\0').filter(Boolean)
  const changes: ParsedChange[] = []
  for (let index = 0; index < fields.length; ) {
    const code = fields[index++][0] as GitChangeCode
    if (code === 'R' || code === 'C') {
      const originalPath = fields[index++]
      changes.push({ code, originalPath, path: fields[index++] })
    } else {
      changes.push({ code, path: fields[index++] })
    }
  }
  return changes
}
