import assert from 'node:assert/strict'
import { layoutCommitGraph } from './commitGraph.ts'

const commit = (hash: string, ...parents: string[]) => ({ hash, parents })

assert.deepEqual(
  layoutCommitGraph([commit('b', 'a'), commit('a')]).map(({ column, width }) => [column, width]),
  [
    [0, 1],
    [0, 1],
  ],
)

const merged = layoutCommitGraph([
  commit('merge', 'main', 'side'),
  commit('side', 'base'),
  commit('main', 'base'),
  commit('base'),
])
assert.deepEqual(merged[0].outgoing, [
  { from: 0, to: 0, color: 0 },
  { from: 0, to: 1, color: 1 },
])
assert.equal(merged[1].column, 1)
assert.equal(merged[2].column, 0)
assert.deepEqual(merged[3].outgoing, [])

// each row's bottom lanes = next row's top lanes
const history = [
  commit('tip2', 'fork'),
  commit('tip1', 'octopus'),
  commit('octopus', 'fork', 'left', 'right'),
  commit('left', 'root'),
  commit('right', 'root'),
  commit('fork', 'root'),
  commit('root'),
  commit('unrelated'),
]
const rows = layoutCommitGraph(history)
for (let index = 1; index < rows.length; index++) {
  const above = new Set(rows[index - 1].outgoing.map((line) => line.to))
  const below = new Set(rows[index].incoming.map((line) => line.from))
  assert.deepEqual([...below].sort(), [...above].sort(), `row ${index}`)
}
for (const { column, incoming, outgoing, width } of rows) {
  for (const { from, to } of [...incoming, ...outgoing]) assert.ok(from < width && to < width)
  assert.ok(column < width)
}
console.log('commitGraph ok')
