import assert from 'node:assert/strict'
import { isNewerVersion } from './version.ts'

assert.equal(isNewerVersion('0.1.10', '0.1.9'), true)
assert.equal(isNewerVersion('1.0.0', '0.9.9'), true)
assert.equal(isNewerVersion('0.1.9', '0.1.9'), false)
assert.equal(isNewerVersion('0.1.9', '0.2.0'), false)
assert.equal(isNewerVersion('0.2.0-beta.1', '0.1.0'), false)
assert.equal(isNewerVersion('', '0.1.0'), false)
console.log('version ok')
