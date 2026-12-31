// Self-check for the listening-port parsers: `npm run check`.
import assert from 'node:assert/strict'
import {
  normalizePorts,
  parseLsofPorts,
  parseSsPorts,
  parseWindowsPorts,
  parsePortFromAddress,
} from './ports.ts'

// Addresses, in every shape the three tools emit.
assert.equal(parsePortFromAddress('*:3000'), 3000)
assert.equal(parsePortFromAddress('127.0.0.1:8080'), 8080)
assert.equal(parsePortFromAddress('[::1]:8080'), 8080)
assert.equal(parsePortFromAddress('::1.5432'), 5432)
assert.ok(Number.isNaN(parsePortFromAddress('/tmp/socket')))

// lsof -F pcn: one process block, several sockets under it.
const lsof = parseLsofPorts(
  ['p421', 'cnode', 'n*:3000', 'n127.0.0.1:9229', 'p900', 'cPostgres', 'n[::1]:5432', ''].join('\n'),
)
assert.deepEqual(lsof, [
  { port: 3000, pid: 421, name: 'node', address: '*:3000' },
  { port: 9229, pid: 421, name: 'node', address: '127.0.0.1:9229' },
  { port: 5432, pid: 900, name: 'Postgres', address: '[::1]:5432' },
])

// ss -tlnpH: owner-less rows (another user's socket, no root) are dropped.
const ss = parseSsPorts(
  [
    'LISTEN 0      511          0.0.0.0:80        0.0.0.0:*    users:(("nginx",pid=12,fd=6))',
    'LISTEN 0      4096       127.0.0.1:5432      0.0.0.0:*',
    'LISTEN 0      511             [::]:80           [::]:*    users:(("nginx",pid=12,fd=7))',
  ].join('\n'),
)
assert.deepEqual(ss, [
  { port: 80, pid: 12, name: 'nginx', address: '0.0.0.0:80' },
  { port: 80, pid: 12, name: 'nginx', address: '[::]:80' },
])

// Windows: ConvertTo-Json collapses a single row to a bare object.
assert.deepEqual(
  parseWindowsPorts('{"Port":5173,"ProcessId":77,"Address":"0.0.0.0","Name":"node"}'),
  [{ port: 5173, pid: 77, name: 'node', address: '0.0.0.0' }],
)
// A process PowerShell couldn't name still yields a killable row.
assert.equal(parseWindowsPorts('{"Port":80,"ProcessId":4,"Address":"::","Name":""}')[0].name, '?')
assert.deepEqual(parseWindowsPorts('not json'), [])
assert.deepEqual(parseWindowsPorts('  '), [])

// Normalize: IPv4+IPv6 duplicates collapse, pid 0 (the Windows System idle /
// unknown owner) is dropped, and the result is port-sorted.
assert.deepEqual(
  normalizePorts([
    { port: 80, pid: 12, name: 'nginx', address: '0.0.0.0:80' },
    { port: 80, pid: 12, name: 'nginx', address: '[::]:80' },
    { port: 80, pid: 13, name: 'nginx-worker', address: '[::]:80' },
    { port: 22, pid: 0, name: '?', address: '*:22' },
    { port: 3000, pid: 421, name: 'node', address: '*:3000' },
  ]).map((p) => `${p.port}/${p.pid}`),
  ['80/12', '80/13', '3000/421'],
)
assert.deepEqual(normalizePorts(parseLsofPorts('')), [])

console.log('ports.check ok')
