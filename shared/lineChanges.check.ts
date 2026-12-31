import assert from 'node:assert/strict'
import {
  applyLineChanges,
  invertLineChanges,
  parseLineChanges,
  selectLineChanges,
} from './lineChanges.ts'

// b,c -> B,C; e deleted; X,Y added at the end
const original = 'a\nb\nc\nd\ne\nf\n'
const modified = 'a\nB\nC\nd\nf\nX\nY\n'
const changes = parseLineChanges('@@ -2,2 +2,2 @@\n-b\n@@ -5 +4,0 @@ d\n-e\n@@ -6,0 +6,2 @@ f\n+X\n')
assert.deepEqual(changes[1], { originalStart: 4, originalEnd: 5, modifiedStart: 4, modifiedEnd: 4 })
assert.equal(applyLineChanges(original, modified, changes), modified)
assert.equal(applyLineChanges(modified, original, invertLineChanges(changes)), original)

const pick = (start: number, end: number, isWhole = false): string =>
  applyLineChanges(original, modified, selectLineChanges(changes, [{ start, end }], isWhole))
assert.equal(pick(2, 3), 'a\nb\nC\nd\ne\nf\n')
assert.equal(pick(2, 3, true), 'a\nB\nC\nd\ne\nf\n')
assert.equal(pick(3, 4), 'a\nb\nc\nd\nf\n')
assert.equal(pick(6, 7), 'a\nb\nc\nd\ne\nf\nY\n')
assert.equal(pick(0, 1), original)

const unaligned = parseLineChanges('@@ -1 +1,3 @@')
const twoPieces = selectLineChanges(unaligned, [{ start: 2, end: 3 }, { start: 0, end: 1 }])
assert.equal(applyLineChanges('old\n', '1\n2\n3\n', twoPieces), '1\n3\n')

assert.equal(applyLineChanges('a\nb\n', 'a\r\nB\r\n', parseLineChanges('@@ -2 +2 @@')), 'a\nB\n')
assert.equal(applyLineChanges('a\r\nb\r\n', 'a\nB\n', parseLineChanges('@@ -2 +2 @@')), 'a\r\nB\r\n')
assert.equal(applyLineChanges('a', 'a\nb', parseLineChanges('@@ -1 +1,2 @@')), 'a\nb')
assert.equal(applyLineChanges('a\n', 'a', parseLineChanges('@@ -1 +1 @@')), 'a')
console.log('lineChanges ok')
