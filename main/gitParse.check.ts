import assert from 'node:assert/strict'
import { parseBlame, parseBranches, parseLog, parseNameStatus, parseNumstat, parseStatus } from './gitParse.ts'

const hash = 'a'.repeat(40)
const status = parseStatus(
  [
    `# branch.oid ${hash}`,
    '# branch.head main',
    '# branch.upstream origin/main',
    '# branch.ab +2 -3',
    `1 MM N... 100644 100644 100644 ${hash} ${hash} src/with space.ts`,
    `2 R. N... 100644 100644 100644 ${hash} ${hash} R100 new name.ts`,
    'old name.ts',
    `1 .D N... 100644 100644 000000 ${hash} ${hash} gone.ts`,
    `u UU N... 100644 100644 100644 100644 ${hash} ${hash} ${hash} both sides.ts`,
    '? 한글 파일.md',
    '',
  ].join('\0'),
)
assert.equal(status.branch, 'main')
assert.equal(status.headCommit, hash)
assert.equal(status.upstream, 'origin/main')
assert.deepEqual([status.ahead, status.behind], [2, 3])
assert.deepEqual(status.staged, [
  { path: 'src/with space.ts', code: 'M' },
  { path: 'new name.ts', code: 'R', originalPath: 'old name.ts' },
])
assert.deepEqual(status.unstaged, [
  { path: 'src/with space.ts', code: 'M' },
  { path: 'gone.ts', code: 'D' },
  { path: '한글 파일.md', code: '?' },
])
assert.deepEqual(status.conflicts, [{ path: 'both sides.ts', code: 'U' }])

const unborn = parseStatus('# branch.oid (initial)\0# branch.head (detached)\0')
assert.equal(unborn.headCommit, null)
assert.equal(unborn.branch, null)

const commits = parseLog(
  'c1\x1fp1 p2\x1fAda\x1f1700000000\x1fHEAD -> main, tag: v1\x1fMerge, with comma\x1e\n' +
    'p1\x1f\x1fAda\x1f1600000000\x1f\x1f\x1e\n',
)
assert.deepEqual(commits[0].parents, ['p1', 'p2'])
assert.deepEqual(commits[0].refs, ['HEAD -> main', 'tag: v1'])
assert.equal(commits[0].subject, 'Merge, with comma')
assert.deepEqual([commits[1].parents, commits[1].refs, commits[1].subject], [[], [], ''])

assert.deepEqual(
  parseBranches(
    'refs/heads/feature/login\x1f*\x1f\nrefs/remotes/origin/HEAD\x1f \x1frefs/remotes/origin/main\nrefs/remotes/origin/main\x1f \x1f\n',
  ),
  [
    { name: 'feature/login', isRemote: false, isCurrent: true },
    { name: 'origin/main', isRemote: true, isCurrent: false },
  ],
)

assert.deepEqual(parseNameStatus('M\0a.ts\0R087\0old.ts\0new.ts\0D\0b.ts\0'), [
  { code: 'M', path: 'a.ts' },
  { code: 'R', originalPath: 'old.ts', path: 'new.ts' },
  { code: 'D', path: 'b.ts' },
])

assert.deepEqual(
  [...parseNumstat('3\t1\ta b.ts\0-\t-\ticon.png\x000\t2\t\0old.ts\0new.ts\x005\t0\t한글.md\0')],
  [
    ['a b.ts', { added: 3, removed: 1 }],
    ['icon.png', { added: 0, removed: 0 }],
    ['new.ts', { added: 0, removed: 2 }],
    ['한글.md', { added: 5, removed: 0 }],
  ],
)

const other = 'b'.repeat(40)
assert.deepEqual(
  parseBlame(
    [
      `${hash} 1 1 1`,
      'author Kim',
      'author-time 1700000000',
      'summary first',
      '\tauthor not a header',
      `${other} 2 2 1`,
      'author Lee',
      'author-time 1700000001',
      'summary second',
      '\tx',
      `${hash} 2 3 1`,
      '\ty',
      '',
    ].join('\n'),
  ),
  {
    commits: {
      [hash]: { author: 'Kim', authoredAt: 1700000000, subject: 'first' },
      [other]: { author: 'Lee', authoredAt: 1700000001, subject: 'second' },
    },
    lines: [hash, other, hash],
  },
)
console.log('gitParse ok')
