import assert from 'node:assert/strict'
import type { SearchQuery } from '../shared/protocol.ts'
import { createPattern, findMatches } from './textSearch.ts'

const find = (content: string, text: string, options: Partial<SearchQuery> = {}, limit = 100) =>
  findMatches(
    content,
    createPattern({ text, isRegex: false, isCaseSensitive: false, isWholeWord: false, ...options }),
    limit,
  )

assert.deepEqual(find('a\r\n  Foo foo', 'foo'), [
  { line: 2, column: 3, length: 3, preview: 'Foo foo', previewStart: 0 },
  { line: 2, column: 7, length: 3, preview: 'Foo foo', previewStart: 4 },
])
assert.equal(find('Foo foo', 'foo', { isCaseSensitive: true }).length, 1)
assert.equal(find('a.b axb', 'a.b').length, 1)
assert.equal(find('a.b axb', 'a.b', { isRegex: true }).length, 2)
assert.equal(find('사항 변경사항', '사항', { isWholeWord: true }).length, 1)
assert.equal(find('foo_bar foo', 'foo', { isWholeWord: true }).length, 1)
assert.equal(find('abc', 'x*', { isRegex: true }).length, 0)
assert.equal(find('\uFEFFabc', 'abc')[0].column, 1)
assert.equal(find('a a a', 'a', {}, 2).length, 2)
const [far] = find(`${'x'.repeat(5000)}needle`, 'needle')
assert.equal(far.preview.slice(far.previewStart), 'needle')
assert.throws(() => find('', '(', { isRegex: true }), SyntaxError)
console.log('textSearch ok')
