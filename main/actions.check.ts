// Self-check for the GitHub Actions helpers: `npm run check`.
import assert from 'node:assert/strict'
import {
  parseGitHubUrl,
  parseRuns,
  isRunActive,
  parseWorkflows,
  parseJobs,
  parseDispatchInputs,
  elapsedSeconds,
} from './actions.ts'

// Remote URLs, in the shapes `git remote -v` actually prints.
assert.deepEqual(parseGitHubUrl('git@github.com:octocat/hello-world.git'), {
  owner: 'octocat',
  repo: 'hello-world',
})
assert.deepEqual(parseGitHubUrl('https://github.com/octocat/hello-world'), {
  owner: 'octocat',
  repo: 'hello-world',
})
// A token-bearing https remote, and a dotted repo name (the `.git` strip must
// not eat it).
assert.deepEqual(parseGitHubUrl('https://x-token:abc@github.com/acme/my.repo.git'), {
  owner: 'acme',
  repo: 'my.repo',
})
assert.equal(parseGitHubUrl('git@gitlab.com:acme/repo.git'), null)
assert.equal(parseGitHubUrl(''), null)

// Runs payload: display_title wins, head_commit's first line is the fallback,
// and rows without an id are dropped.
const runs = parseRuns({
  workflow_runs: [
    {
      id: 12,
      name: 'CI',
      display_title: 'fix the thing',
      status: 'in_progress',
      conclusion: null,
      head_branch: 'main',
      actor: { login: 'octocat' },
      run_number: 41,
      created_at: '2026-08-06T00:00:00Z',
      html_url: 'https://github.com/a/b/actions/runs/12',
    },
    {
      id: 11,
      name: 'Release',
      head_commit: { message: 'v0.9.0\n\nchangelog…' },
      status: 'completed',
      conclusion: 'failure',
    },
    { name: 'no id' },
  ],
})
assert.equal(runs.length, 2)
assert.equal(runs[0].title, 'fix the thing')
assert.equal(runs[0].actor, 'octocat')
assert.equal(runs[1].title, 'v0.9.0')
assert.equal(runs[1].branch, '')
assert.equal(runs[1].number, 0)
assert.deepEqual(parseRuns(null), [])
assert.deepEqual(parseRuns({ workflow_runs: 'nope' }), [])

assert.ok(isRunActive(runs[0]))
assert.ok(!isRunActive(runs[1]))

// Workflows list.
const workflows = parseWorkflows({
  workflows: [
    {
      id: 7,
      name: 'CI',
      path: '.github/workflows/ci.yml',
      state: 'active',
      html_url: 'https://github.com/a/b/actions/workflows/ci.yml',
    },
    { name: 'no id' },
  ],
})
assert.equal(workflows.length, 1)
assert.equal(workflows[0].path, '.github/workflows/ci.yml')
assert.deepEqual(parseWorkflows({}), [])

// Jobs + steps, with a job still running (no completed_at → timed against now).
const jobs = parseJobs({
  jobs: [
    {
      id: 5,
      name: 'build',
      status: 'completed',
      conclusion: 'success',
      started_at: '2026-08-06T00:00:00Z',
      completed_at: '2026-08-06T00:01:30Z',
      html_url: 'https://github.com/a/b/actions/runs/1/job/5',
      steps: [
        { number: 1, name: 'checkout', status: 'completed', conclusion: 'success' },
        { name: 'test', status: 'completed', conclusion: 'failure' },
      ],
    },
  ],
})
assert.equal(jobs[0].seconds, 90)
assert.equal(jobs[0].steps[1].number, 2, 'a step without a number falls back to its position')
assert.equal(
  elapsedSeconds('2026-08-06T00:00:00Z', '', Date.parse('2026-08-06T00:00:20Z')),
  20,
  'a running job is timed against now',
)
assert.equal(elapsedSeconds('', ''), 0)

// workflow_dispatch inputs: 2-space file, every input type.
const twoSpace = `
name: Release
on:
  workflow_dispatch:
    inputs:
      version:
        description: 'Version to cut'
        required: true
        default: "1.0.0"
      env:
        type: choice
        options:
          - staging
          - production
      dry_run:
        type: boolean
        required: false
  push:
    branches: [main]
jobs:
  build:
    runs-on: ubuntu-latest
`
const inputs = parseDispatchInputs(twoSpace)
assert.deepEqual(
  inputs.map((i) => i.name),
  ['version', 'env', 'dry_run'],
  'the inputs block ends before the sibling `push:` trigger',
)
assert.equal(inputs[0].description, 'Version to cut')
assert.equal(inputs[0].required, true)
assert.equal(inputs[0].default, '1.0.0')
assert.deepEqual(inputs[1].options, ['staging', 'production'])
assert.equal(inputs[2].type, 'boolean')
assert.equal(inputs[2].required, false)

// 4-space indentation: the scanner reads the block's own step, not a fixed 2.
const fourSpace = `
on:
    workflow_dispatch:
        inputs:
            tag:
                description: which tag
                required: true
`
assert.deepEqual(parseDispatchInputs(fourSpace), [
  { name: 'tag', description: 'which tag', required: true },
])

// No dispatch trigger, or a dispatch with no inputs → nothing to prompt for.
assert.deepEqual(parseDispatchInputs('on:\n  push:\n    branches: [main]\n'), [])
assert.deepEqual(parseDispatchInputs('on:\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: x\n'), [])

console.log('actions.check: ok')
