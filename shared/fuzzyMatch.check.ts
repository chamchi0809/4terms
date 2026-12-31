import assert from 'node:assert/strict'
import { fuzzyMatch, fuzzyMatchPath } from './fuzzyMatch.ts'

assert.equal(fuzzyMatch('xyz', 'main.ts'), null)
assert.deepEqual(fuzzyMatch('', 'main.ts')?.positions, [])
assert.deepEqual(fuzzyMatch('MAIN', 'src/main.ts')?.positions, [4, 5, 6, 7])
assert.deepEqual(fuzzyMatch('nv', 'nodeView.ts')?.positions, [0, 4])
assert.deepEqual(fuzzyMatch('파일', '새 파일.md')?.positions, [2, 3])

const rank = (query: string, paths: string[]): string[] =>
  paths
    .flatMap((filePath) => {
      const match = fuzzyMatchPath(query, filePath)
      return match ? [{ filePath, score: match.score }] : []
    })
    .sort((left, right) => right.score - left.score)
    .map(({ filePath }) => filePath)

assert.equal(rank('main', ['main/deep/other.ts', 'renderer/main.ts'])[0], 'renderer/main.ts')
assert.equal(rank('store', ['a/restored.ts', 'a/store.ts'])[0], 'a/store.ts')
assert.equal(rank('src/main', ['test/main.ts', 'src/main.ts'])[0], 'src/main.ts')
assert.deepEqual(fuzzyMatchPath('btn', 'src/Button.tsx')?.positions, [4, 6, 9])
console.log('fuzzyMatch ok')
