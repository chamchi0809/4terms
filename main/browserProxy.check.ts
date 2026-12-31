import assert from 'node:assert/strict'
import * as http from 'node:http'
import {
  BROWSER_BRIDGE_SCRIPT,
  BrowserProxyManager,
  injectBrowserBridgeHtml,
  isBrowserProxyUrl,
  isBrowserRequestUrl,
} from './browserProxy.ts'

assert.ok(isBrowserProxyUrl('http://localhost:5173/path'))
assert.ok(isBrowserProxyUrl('https://127.0.0.1:8443/'))
assert.ok(isBrowserProxyUrl('http://app.local/dashboard'))
assert.ok(!isBrowserProxyUrl('https://example.com/'))
assert.ok(!isBrowserProxyUrl('file:///tmp/index.html'))
assert.ok(isBrowserRequestUrl('https://example.com/api'))
assert.ok(isBrowserRequestUrl('http://localhost:8080/api'))
assert.ok(!isBrowserRequestUrl('file:///tmp/data.json'))

const injected = injectBrowserBridgeHtml(
  '<html><head><meta http-equiv="Content-Security-Policy" content="default-src none"><script>app()</script></head></html>',
  'browser-1',
  'http://localhost:5173',
  'request-token',
)
assert.ok(!injected.includes('Content-Security-Policy'))
assert.ok(injected.indexOf('/.4terms/browser-bridge.js') < injected.indexOf('app()'))
assert.ok(injected.includes('data-node-id="browser-1"'))
assert.ok(injected.includes('data-request-token="request-token"'))
assert.ok(BROWSER_BRIDGE_SCRIPT.includes("history[method]"))
assert.ok(BROWSER_BRIDGE_SCRIPT.includes('XMLHttpRequest.prototype.open'))
assert.ok(BROWSER_BRIDGE_SCRIPT.includes("window.fetch = function"))
assert.ok(BROWSER_BRIDGE_SCRIPT.includes("window.alert = function"))

const upstream = http.createServer((request, response) => {
  if (request.url === '/redirect') {
    response.writeHead(302, { location: '/next?from=redirect' })
    response.end()
    return
  }
  if (request.url === '/asset.txt') {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('asset')
    return
  }
  response.writeHead(200, {
    'content-security-policy': "default-src 'self'",
    'content-type': 'text/html; charset=utf-8',
    'x-frame-options': 'DENY',
  })
  response.end('<!doctype html><html><head></head><body><a href="/next">next</a></body></html>')
})

const api = http.createServer((request, response) => {
  response.writeHead(200, {
    'content-type': 'application/json',
    'set-cookie': 'api-session=secret; Path=/; HttpOnly',
  })
  response.end(
    JSON.stringify({
      cookie: request.headers.cookie,
      fetchSite: request.headers['sec-fetch-site'],
      origin: request.headers.origin,
      path: request.url,
      referer: request.headers.referer,
    }),
  )
})

await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
const address = upstream.address()
const apiAddress = api.address()
assert.ok(address && typeof address !== 'string')
assert.ok(apiAddress && typeof apiAddress !== 'string')
const target = `http://127.0.0.1:${address.port}`
const apiTarget = `http://127.0.0.1:${apiAddress.port}`
const manager = new BrowserProxyManager()

try {
  const proxyUrl = await manager.resolve('browser-2', `${target}/start?q=1#top`)
  assert.notEqual(new URL(proxyUrl).origin, target)
  assert.equal(new URL(proxyUrl).pathname, '/start')
  assert.equal(new URL(proxyUrl).search, '?q=1')
  assert.equal(new URL(proxyUrl).hash, '#top')

  const htmlResponse = await fetch(proxyUrl)
  const html = await htmlResponse.text()
  assert.equal(htmlResponse.headers.get('content-security-policy'), null)
  assert.equal(htmlResponse.headers.get('x-frame-options'), null)
  assert.ok(html.includes('data-node-id="browser-2"'))
  assert.ok(html.includes(`data-target-origin="${target}"`))
  const requestToken = /data-request-token="([^"]+)"/.exec(html)?.[1]
  assert.ok(requestToken)

  const proxyOrigin = new URL(proxyUrl).origin
  assert.equal(await (await fetch(`${proxyOrigin}/asset.txt`)).text(), 'asset')
  const redirect = await fetch(`${proxyOrigin}/redirect`, { redirect: 'manual' })
  assert.equal(redirect.headers.get('location'), '/next?from=redirect')

  const requestUrl =
    `${proxyOrigin}/.4terms/browser-request?token=${encodeURIComponent(requestToken)}&url=` +
    encodeURIComponent(`${apiTarget}/api?value=1`)
  const apiResponse = await fetch(requestUrl, {
    headers: { cookie: 'frontend-session=private', origin: proxyOrigin, referer: `${proxyOrigin}/page` },
  })
  assert.equal(apiResponse.headers.get('set-cookie'), null)
  assert.deepEqual(await apiResponse.json(), {
    fetchSite: 'same-site',
    origin: target,
    path: '/api?value=1',
    referer: `${target}/`,
  })
  const blocked = await fetch(
    `${proxyOrigin}/.4terms/browser-request?url=${encodeURIComponent('https://example.com')}`,
  )
  assert.equal(blocked.status, 403)

  const concurrent = await Promise.all([
    manager.resolve('browser-3', `${target}/one`),
    manager.resolve('browser-3', `${target}/two`),
  ])
  assert.equal(new URL(concurrent[0]).origin, new URL(concurrent[1]).origin)
  assert.notEqual(new URL(concurrent[0]).origin, proxyOrigin)

  const switchedOrigin = await manager.resolve('browser-2', `${apiTarget}/other-app`)
  assert.notEqual(new URL(switchedOrigin).origin, proxyOrigin)
  assert.equal(await manager.resolve('browser-2', 'https://example.com'), 'https://example.com')

  manager.release('browser-2')
  manager.release('browser-3')
} finally {
  manager.dispose()
  await new Promise<void>((resolve, reject) => {
    upstream.close((error) => (error ? reject(error) : resolve()))
  })
  await new Promise<void>((resolve, reject) => {
    api.close((error) => (error ? reject(error) : resolve()))
  })
}

console.log('ok')
