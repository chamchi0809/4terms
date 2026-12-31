// Self-check for the space-switch arithmetic: `npm run check`.
import assert from 'node:assert/strict'
import {
  activeAfterMove,
  activeAfterRemove,
  clampSplit,
  isLocalUrl,
  normalizeSpaces,
  normalizeUrl,
  packageScripts,
  scriptGroups,
  spaceTarget,
} from './types.ts'

// Inside bounds — plain move.
assert.deepEqual(spaceTarget(1, 3, -1), { index: 0, create: false })
assert.deepEqual(spaceTarget(1, 3, +1), { index: 2, create: false })
// Off the left edge / no-op — ignored.
assert.equal(spaceTarget(0, 3, -1), null)
assert.equal(spaceTarget(0, 3, 0), null)
// Off the right edge — appends exactly one space, even for a big step.
assert.deepEqual(spaceTarget(2, 3, +1), { index: 3, create: true })
assert.deepEqual(spaceTarget(2, 3, +5), { index: 3, create: true })

// Drag-reorder: the visible space follows the drag, or shifts to stay visible.
assert.equal(activeAfterMove(1, 1, 3), 3) // dragged the visible one
assert.equal(activeAfterMove(1, 0, 2), 0) // one from its left moved past it
assert.equal(activeAfterMove(1, 3, 0), 2) // one from its right moved before it
assert.equal(activeAfterMove(1, 2, 3), 1) // both ends right of it — untouched
// Delete: clamp off the end, shift down only when the removed space was left.
assert.equal(activeAfterRemove(2, 2, 2), 1) // deleted the last, which was visible
assert.equal(activeAfterRemove(2, 0, 3), 1)
assert.equal(activeAfterRemove(1, 2, 3), 1)

// Every space holds exactly four panels, whatever the stored layout says.
const normalize = (rawSpaces: unknown, nodeIds: string[]) => {
  let spaceCounter = 0
  let panelCounter = 0
  return normalizeSpaces(
    rawSpaces,
    nodeIds,
    () => `space${++spaceCounter}`,
    () => `new${++panelCounter}`,
  )
}
const panelsOf = (rawSpaces: unknown, nodeIds: string[]) =>
  normalize(rawSpaces, nodeIds).map((space) => space.panels)
assert.deepEqual(panelsOf(undefined, []), [['new1', 'new2', 'new3', 'new4']])
assert.deepEqual(panelsOf([{ panels: ['d', 'c', 'b', 'a'] }], ['a', 'b', 'c', 'd']), [
  ['d', 'c', 'b', 'a'],
])
// Unknown and duplicate ids leave a hole; the slot order of the rest is kept.
assert.deepEqual(panelsOf([{ panels: ['a', 'gone', 'a', 'b'] }], ['a', 'b']), [
  ['a', 'new1', 'new2', 'b'],
])
// A fifth panel moves to a new space instead of being dropped.
assert.deepEqual(panelsOf([{ panels: ['a', 'b', 'c', 'd', 'e'] }], ['a', 'b', 'c', 'd', 'e']), [
  ['a', 'b', 'c', 'd'],
  ['e', 'new1', 'new2', 'new3'],
])
// v2 export: `panels` is an object, so only the nodes survive.
assert.deepEqual(panelsOf([{ grid: {}, panels: { a: {} } }, null], ['a']), [
  ['a', 'new1', 'new2', 'new3'],
])
assert.equal(normalize([{ panels: [], splitX: 7, splitY: 'x' }], [])[0].splitX, 0.9)
assert.equal(normalize([{ panels: [], splitX: 7, splitY: 'x' }], [])[0].splitY, 0.5)
assert.equal(clampSplit(-1), 0.1)

// Address bar: local hosts get http, public hosts https, free text is not a URL.
assert.equal(normalizeUrl('localhost:5173'), 'http://localhost:5173')
assert.equal(normalizeUrl('127.0.0.1:8080/health'), 'http://127.0.0.1:8080/health')
assert.equal(normalizeUrl('dev.local'), 'http://dev.local')
assert.equal(normalizeUrl('example.com/a?b=1'), 'https://example.com/a?b=1')
assert.equal(normalizeUrl('http://example.com'), 'http://example.com')
assert.equal(normalizeUrl('how do i center a div'), '')
assert.equal(normalizeUrl('  '), '')

// Terminal links: only this machine's URLs get a browser panel of their own.
assert.ok(isLocalUrl('http://localhost:5173/'))
assert.ok(isLocalUrl('http://127.0.0.1:8080/health?x=1'))
assert.ok(isLocalUrl('http://[::1]:3000'))
assert.ok(isLocalUrl('https://dev.local'))
assert.ok(!isLocalUrl('https://example.com'))
assert.ok(!isLocalUrl('https://localhost.example.com'))

// package.json scripts: names in file order, only string values.
assert.deepEqual(packageScripts('{"scripts":{"dev":"vite","build":"tsc"}}').scripts, [
  'dev',
  'build',
])
assert.deepEqual(packageScripts('{"scripts":{"a":{"nested":1}}}').scripts, [])
assert.deepEqual(packageScripts('not json').scripts, [])
assert.deepEqual(packageScripts(undefined).scripts, [])

// Script groups: root first, packages without scripts dropped, depth = nesting.
const groups = scriptGroups(
  [
    { path: 'apps/web/package.json', json: '{"scripts":{"dev":"vite"}}' },
    { path: 'package.json', json: '{"scripts":{"build":"tsc"}}' },
    { path: 'tools/empty/package.json', json: '{"name":"x"}' },
  ],
  ['pnpm-lock.yaml', 'apps/web/yarn.lock'],
)
assert.deepEqual(
  groups.map((g) => [g.dir, g.depth, g.runner, g.scripts]),
  [
    ['', 0, 'pnpm', ['build']],
    ['apps/web', 2, 'yarn', ['dev']],
  ],
)
// The nearest lockfile wins; `packageManager` wins over any lockfile; npm is the
// fallback when nothing says otherwise.
assert.equal(scriptGroups([{ path: 'a/package.json', json: '{"scripts":{"s":"x"}}' }], [])[0].runner, 'npm')
assert.equal(
  scriptGroups([{ path: 'a/package.json', json: '{"scripts":{"s":"x"}}' }], ['bun.lockb'])[0].runner,
  'bun',
)
assert.equal(
  scriptGroups(
    [{ path: 'a/package.json', json: '{"packageManager":"yarn@4","scripts":{"s":"x"}}' }],
    ['pnpm-lock.yaml'],
  )[0].runner,
  'yarn',
)
// A sibling's lockfile must not leak across directories.
assert.equal(
  scriptGroups([{ path: 'a/package.json', json: '{"scripts":{"s":"x"}}' }], ['b/yarn.lock'])[0]
    .runner,
  'npm',
)

console.log('ok')
