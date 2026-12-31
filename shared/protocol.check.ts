import assert from 'node:assert/strict'
import type { DiffTab } from './protocol.ts'
import { decodeDiffTab, encodeDiffTab } from './protocol.ts'

const renamed: DiffTab = {
  source: 'commit',
  path: '폴더 이름/new & name?.ts',
  originalPath: 'old=name#1.ts',
  filePath: 'sub/폴더 이름/new & name?.ts',
  commit: 'abc123',
}
assert.deepEqual(decodeDiffTab(encodeDiffTab(renamed)), renamed)
assert.equal(decodeDiffTab('src/main.ts'), null)
assert.equal(decodeDiffTab(encodeDiffTab({ ...renamed, source: 'other' as 'commit' })), null)
console.log('protocol ok')
