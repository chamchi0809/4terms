import assert from 'node:assert/strict'
import { GIT_COMMANDS, availableGitCommands } from './gitCommands.ts'
import type { GitCommandState } from './gitCommands.ts'

const unique = (values: string[]): number => new Set(values).size
assert.equal(unique(GIT_COMMANDS.map(([id]) => id)), GIT_COMMANDS.length)
assert.equal(unique(GIT_COMMANDS.map(([, title]) => title)), GIT_COMMANDS.length)

const state: GitCommandState = {
  hasFolder: true,
  root: null,
  isClosed: false,
  operations: [],
  parentRepository: null,
  unsafeRepository: null,
  isRepository: false,
  file: null,
}
const ids = (overrides: Partial<GitCommandState>): string[] =>
  availableGitCommands({ ...state, ...overrides }).map(({ id }) => id)

assert.ok(ids({}).includes('init'))
assert.ok(!ids({}).includes('commit'))
const repository = { root: '/repo', isRepository: true }
assert.ok(ids(repository).includes('commit'))
assert.ok(!ids(repository).includes('mergeAbort'))
assert.ok(ids({ ...repository, operations: ['merge'] }).includes('mergeAbort'))
console.log('gitCommands ok')
