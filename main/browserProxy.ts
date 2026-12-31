import * as http from 'http'
import * as https from 'https'
import { randomUUID } from 'crypto'
import type { Duplex } from 'stream'

const BRIDGE_PATH = '/.4terms/browser-bridge.js'
const REQUEST_PATH = '/.4terms/browser-request'
const MAX_HTML_BYTES = 10 * 1024 * 1024
const CSP_META_RE =
  /<meta\b(?=[^>]*\bhttp-equiv\s*=\s*(?:"content-security-policy"|'content-security-policy'|content-security-policy))[^>]*>/gi
const HEAD_RE = /<head(?:\s[^>]*)?>/i

interface ProxyEntry {
  nodeId: string
  port: number
  ready: Promise<void>
  requestToken: string
  server: http.Server
  targetOrigin: string
}

type ProxyMode = 'page' | 'request'

function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    /^127(?:\.\d{1,3}){3}$/.test(host) ||
    host.endsWith('.local')
  )
}

/** Only local development servers are proxied. Public pages remain direct
 * iframe navigations, so this helper cannot become a general-purpose SSRF
 * endpoint for arbitrary remote origins. */
export function isBrowserProxyUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return (url.protocol === 'http:' || url.protocol === 'https:') && isLocalHostname(url.hostname)
  } catch {
    return false
  }
}

/** API requests may target remote services as well as another local port. The
 * endpoint itself is protected by a per-panel token and is only created for a
 * local development page. */
export function isBrowserRequestUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function isBrowserRequestWebSocketUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'ws:' || url.protocol === 'wss:'
  } catch {
    return false
  }
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/** Insert the bridge before application scripts run. Local development pages
 * occasionally ship a CSP meta tag, which cannot describe our injected script;
 * the proxy removes it just as it removes the equivalent response header. */
export function injectBrowserBridgeHtml(
  html: string,
  nodeId: string,
  targetOrigin: string,
  requestToken: string,
): string {
  const withoutCsp = html.replace(CSP_META_RE, '')
  const script =
    `<script src="${BRIDGE_PATH}" data-node-id="${escapeAttribute(nodeId)}" ` +
    `data-target-origin="${escapeAttribute(targetOrigin)}" ` +
    `data-request-token="${escapeAttribute(requestToken)}"></script>`
  if (HEAD_RE.test(withoutCsp)) {
    return withoutCsp.replace(HEAD_RE, (head) => `${head}${script}`)
  }
  return `${script}${withoutCsp}`
}

/** Script injected into proxied local pages. It reports document loads, History
 * API navigation, link destinations, and focus changes. */
export const BROWSER_BRIDGE_SCRIPT = `;(() => {
  const script = document.currentScript
  const nodeId = script?.dataset.nodeId
  const targetOrigin = script?.dataset.targetOrigin
  const requestToken = script?.dataset.requestToken
  if (!nodeId || !targetOrigin || !requestToken) return

  function send(action, url) {
    window.parent.postMessage({ type: 'fourTerms.browser', action, nodeId, url }, '*')
  }
  function actualUrl() {
    return targetOrigin + location.pathname + location.search + location.hash
  }
  let lastUrl = ''
  function reportLocation() {
    const url = actualUrl()
    if (url === lastUrl) return
    lastUrl = url
    send('location', url)
  }
  function localHistoryUrl(value) {
    if (value == null || value === '') return value
    try {
      const url = new URL(String(value), actualUrl())
      return url.origin === targetOrigin ? url.pathname + url.search + url.hash : value
    } catch {
      return value
    }
  }
  function proxyEndpoint(url, websocket = false) {
    const proxy = new URL('${REQUEST_PATH}', location.href)
    if (websocket) proxy.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    proxy.searchParams.set('token', requestToken)
    proxy.searchParams.set('url', url.href)
    return proxy.href
  }
  function proxyRequestUrl(value) {
    try {
      const url = new URL(String(value), actualUrl())
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return value
      if (url.origin === targetOrigin || url.origin === location.origin) {
        return location.origin + url.pathname + url.search + url.hash
      }
      return proxyEndpoint(url)
    } catch {
      return value
    }
  }
  function proxyWebSocketUrl(value) {
    try {
      const base = actualUrl().replace(/^http/, 'ws')
      const url = new URL(String(value), base)
      if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return value
      return proxyEndpoint(url, true)
    } catch {
      return value
    }
  }
  function originalResponseUrl(value) {
    try {
      const url = new URL(String(value))
      if (url.host !== location.host || url.pathname !== '${REQUEST_PATH}') return value
      return url.searchParams.get('url') || value
    } catch {
      return value
    }
  }
  function exposeOriginalUrl(prototype, property) {
    try {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, property)
      if (!descriptor?.get || descriptor.configurable === false) return
      Object.defineProperty(prototype, property, {
        ...descriptor,
        get() {
          return originalResponseUrl(descriptor.get.call(this))
        },
      })
    } catch {
      // A browser may expose a non-configurable native descriptor.
    }
  }

  exposeOriginalUrl(Response.prototype, 'url')
  exposeOriginalUrl(XMLHttpRequest.prototype, 'responseURL')
  if (window.EventSource) exposeOriginalUrl(EventSource.prototype, 'url')
  if (window.WebSocket) exposeOriginalUrl(WebSocket.prototype, 'url')

  const nativeFetch = window.fetch
  window.fetch = function (input, init) {
    if (input instanceof Request) {
      const url = proxyRequestUrl(input.url)
      input = url === input.url ? input : new Request(url, input)
    } else {
      input = proxyRequestUrl(input)
    }
    return nativeFetch.call(this, input, init)
  }

  const nativeXhrOpen = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function (method, url, ...args) {
    return nativeXhrOpen.call(this, method, proxyRequestUrl(url), ...args)
  }

  const NativeEventSource = window.EventSource
  if (NativeEventSource) {
    window.EventSource = class extends NativeEventSource {
      constructor(url, options) {
        super(proxyRequestUrl(url), options)
      }
    }
  }

  const NativeWebSocket = window.WebSocket
  if (NativeWebSocket) {
    function ProxiedWebSocket(url, protocols) {
      const target = proxyWebSocketUrl(url)
      return protocols === undefined
        ? new NativeWebSocket(target)
        : new NativeWebSocket(target, protocols)
    }
    ProxiedWebSocket.prototype = NativeWebSocket.prototype
    Object.setPrototypeOf(ProxiedWebSocket, NativeWebSocket)
    window.WebSocket = ProxiedWebSocket
  }

  const nativeSendBeacon = navigator.sendBeacon?.bind(navigator)
  if (nativeSendBeacon) {
    navigator.sendBeacon = function (url, data) {
      return nativeSendBeacon(proxyRequestUrl(url), data)
    }
  }

  window.alert = function (message) {
    window.parent.postMessage({
      type: 'fourTerms.browser',
      action: 'alert',
      nodeId,
      message: String(message),
    }, '*')
  }

  for (const method of ['pushState', 'replaceState']) {
    const original = history[method]
    history[method] = function (state, unused, url) {
      const result = original.call(this, state, unused, localHistoryUrl(url))
      reportLocation()
      return result
    }
  }

  addEventListener('pageshow', reportLocation)
  addEventListener('popstate', reportLocation)
  addEventListener('hashchange', reportLocation)
  addEventListener('pointerdown', function () { send('focus') }, true)

  document.addEventListener('click', function (event) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) return
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!anchor || anchor.hasAttribute('download')) return
    const target = anchor.getAttribute('target')
    if (target && target.toLowerCase() !== '_self') return
    let url
    try {
      url = new URL(anchor.href)
    } catch {
      return
    }
    if (url.origin === location.origin) return
    event.preventDefault()
    send('navigate', url.href)
  }, true)

  reportLocation()
})()`

function rewriteRequestUrl(
  value: string | undefined,
  proxyOrigin: string,
  targetOrigin: string,
): string | undefined {
  if (!value) return value
  return value.startsWith(proxyOrigin) ? targetOrigin + value.slice(proxyOrigin.length) : value
}

function rewriteSetCookie(value: string): string {
  return value.replace(/;\s*domain=[^;]+/gi, '')
}

export class BrowserProxyManager {
  private readonly entries = new Map<string, ProxyEntry>()

  async resolve(nodeId: string, raw: string): Promise<string> {
    if (!isBrowserProxyUrl(raw)) {
      this.release(nodeId)
      return raw
    }
    const target = new URL(raw)
    let entry = this.entries.get(nodeId)
    if (entry && entry.targetOrigin !== target.origin) {
      this.release(nodeId)
      entry = undefined
    }
    if (!entry) {
      entry = this.createEntry(nodeId, target.origin)
      this.entries.set(nodeId, entry)
    }
    try {
      await entry.ready
    } catch (error) {
      if (this.entries.get(nodeId) === entry) this.entries.delete(nodeId)
      entry.server.close()
      throw error
    }
    return `http://127.0.0.1:${entry.port}${target.pathname}${target.search}${target.hash}`
  }

  release(nodeId: string): void {
    const entry = this.entries.get(nodeId)
    if (!entry) return
    this.entries.delete(nodeId)
    entry.server.close()
  }

  dispose(): void {
    for (const entry of this.entries.values()) entry.server.close()
    this.entries.clear()
  }

  private createEntry(nodeId: string, targetOrigin: string): ProxyEntry {
    const server = http.createServer()
    const entry: ProxyEntry = {
      nodeId,
      port: 0,
      ready: Promise.resolve(),
      requestToken: randomUUID(),
      server,
      targetOrigin,
    }
    server.on('request', (request, response) => {
      this.handleRequest(entry, request, response)
    })
    server.on('upgrade', (request, socket, head) => {
      this.handleUpgrade(entry, request, socket, head)
    })
    entry.ready = new Promise<void>((resolve, reject) => {
      let listening = false
      server.on('error', (error) => {
        if (!listening) reject(error)
      })
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (!address || typeof address === 'string') {
          server.close()
          reject(new Error('Browser proxy did not receive a TCP port'))
          return
        }
        entry.port = address.port
        listening = true
        resolve()
      })
    })
    return entry
  }

  private handleRequest(
    entry: ProxyEntry,
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ): void {
    const proxyOrigin = `http://127.0.0.1:${entry.port}`
    const requestUrl = new URL(request.url ?? '/', proxyOrigin)
    if (requestUrl.pathname === BRIDGE_PATH) {
      response.writeHead(200, {
        'cache-control': 'no-store',
        'content-type': 'application/javascript; charset=utf-8',
      })
      response.end(BROWSER_BRIDGE_SCRIPT)
      return
    }

    let mode: ProxyMode = 'page'
    let target: URL
    if (requestUrl.pathname === REQUEST_PATH) {
      const rawTarget = requestUrl.searchParams.get('url') ?? ''
      const authorized = requestUrl.searchParams.get('token') === entry.requestToken
      if (!authorized || !isBrowserRequestUrl(rawTarget)) {
        response.writeHead(403, { 'content-type': 'text/plain' })
        response.end('4terms browser proxy: unauthorized API target')
        return
      }
      mode = 'request'
      target = new URL(rawTarget)
      if (target.origin === proxyOrigin) {
        response.writeHead(403, { 'content-type': 'text/plain' })
        response.end('4terms browser proxy: recursive API target')
        return
      }
    } else {
      target = new URL(requestUrl.pathname + requestUrl.search, entry.targetOrigin)
    }
    const transport = target.protocol === 'https:' ? https : http
    const headers = { ...request.headers }
    headers.host = target.host
    headers['accept-encoding'] = 'identity'
    const origin =
      mode === 'request'
        ? entry.targetOrigin
        : rewriteRequestUrl(headers.origin, proxyOrigin, entry.targetOrigin)
    const referer =
      mode === 'request' && headers.referer
        ? `${entry.targetOrigin}/`
        : rewriteRequestUrl(headers.referer, proxyOrigin, entry.targetOrigin)
    if (origin) headers.origin = origin
    else delete headers.origin
    if (referer) headers.referer = referer
    else delete headers.referer
    if (mode === 'request') {
      // Browser cookies belong to the loopback page proxy, not the API target.
      // Never leak them across origins; cookie-authenticated APIs are a known
      // limitation until target-partitioned cookie storage is implemented.
      delete headers.cookie
      const pageHostname = new URL(entry.targetOrigin).hostname
      headers['sec-fetch-site'] = pageHostname === target.hostname ? 'same-site' : 'cross-site'
      headers['sec-fetch-mode'] = 'cors'
      headers['sec-fetch-dest'] = 'empty'
    }
    delete headers.connection

    const upstream = transport.request(
      target,
      { method: request.method, headers },
      (upstreamResponse) => {
        this.forwardResponse(entry, target, mode, upstreamResponse, response)
      },
    )
    upstream.on('error', (error) => {
      if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain' })
      response.end(`4terms browser proxy: ${error.message}`)
    })
    request.pipe(upstream)
  }

  private forwardResponse(
    entry: ProxyEntry,
    target: URL,
    mode: ProxyMode,
    upstream: http.IncomingMessage,
    response: http.ServerResponse,
  ): void {
    const headers = { ...upstream.headers }
    delete headers.connection
    if (mode === 'page') {
      delete headers['content-security-policy']
      delete headers['content-security-policy-report-only']
      delete headers['x-frame-options']
    }

    if (headers.location) {
      try {
        const location = new URL(headers.location, target)
        if (mode === 'request' && isBrowserRequestUrl(location.href)) {
          const proxyLocation = new URL(REQUEST_PATH, `http://127.0.0.1:${entry.port}`)
          proxyLocation.searchParams.set('token', entry.requestToken)
          proxyLocation.searchParams.set('url', location.href)
          headers.location = proxyLocation.pathname + proxyLocation.search
        } else if (mode === 'page' && location.origin === entry.targetOrigin) {
          headers.location = location.pathname + location.search + location.hash
        }
      } catch {
        delete headers.location
      }
    }
    if (mode === 'request') {
      // A public API cookie cannot safely be stored on the shared loopback
      // origin without leaking it to another API target.
      delete headers['set-cookie']
    } else if (Array.isArray(headers['set-cookie'])) {
      headers['set-cookie'] = headers['set-cookie'].map(rewriteSetCookie)
    }

    if (mode === 'request') {
      response.writeHead(upstream.statusCode ?? 502, headers)
      upstream.pipe(response)
      return
    }

    const contentType = String(headers['content-type'] ?? '')
    if (!/\btext\/html\b/i.test(contentType)) {
      response.writeHead(upstream.statusCode ?? 502, headers)
      upstream.pipe(response)
      return
    }

    const chunks: Buffer[] = []
    let bytes = 0
    upstream.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes <= MAX_HTML_BYTES) chunks.push(chunk)
    })
    upstream.on('end', () => {
      if (bytes > MAX_HTML_BYTES) {
        response.writeHead(502, { 'content-type': 'text/plain' })
        response.end('4terms browser proxy: HTML response is too large')
        return
      }
      const html = injectBrowserBridgeHtml(
        Buffer.concat(chunks).toString('utf8'),
        entry.nodeId,
        entry.targetOrigin,
        entry.requestToken,
      )
      delete headers['content-length']
      delete headers['content-encoding']
      response.writeHead(upstream.statusCode ?? 200, headers)
      response.end(html)
    })
  }

  private handleUpgrade(
    entry: ProxyEntry,
    request: http.IncomingMessage,
    clientSocket: Duplex,
    head: Buffer,
  ): void {
    const proxyOrigin = `http://127.0.0.1:${entry.port}`
    const requestUrl = new URL(request.url ?? '/', proxyOrigin)
    const requestMode = requestUrl.pathname === REQUEST_PATH
    let target: URL
    if (requestMode) {
      const rawTarget = requestUrl.searchParams.get('url') ?? ''
      const authorized = requestUrl.searchParams.get('token') === entry.requestToken
      if (!authorized || !isBrowserRequestWebSocketUrl(rawTarget)) {
        clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return
      }
      target = new URL(rawTarget)
      const proxyWebSocketOrigin = proxyOrigin.replace(/^http/, 'ws')
      if (target.origin === proxyWebSocketOrigin) {
        clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return
      }
    } else {
      target = new URL(requestUrl.pathname + requestUrl.search, entry.targetOrigin)
    }
    const upstreamTarget = new URL(target)
    if (upstreamTarget.protocol === 'ws:') upstreamTarget.protocol = 'http:'
    if (upstreamTarget.protocol === 'wss:') upstreamTarget.protocol = 'https:'
    const transport = upstreamTarget.protocol === 'https:' ? https : http
    const headers = { ...request.headers, host: target.host }
    const origin = rewriteRequestUrl(headers.origin, proxyOrigin, entry.targetOrigin)
    const referer = rewriteRequestUrl(headers.referer, proxyOrigin, entry.targetOrigin)
    if (origin) headers.origin = origin
    else delete headers.origin
    if (referer) headers.referer = referer
    else delete headers.referer
    if (requestMode) delete headers.cookie
    const upstream = transport.request(upstreamTarget, { method: request.method, headers })
    upstream.on('upgrade', (upstreamResponse, upstreamSocket, upstreamHead) => {
      const status =
        `HTTP/${upstreamResponse.httpVersion} ${upstreamResponse.statusCode} ` +
        `${upstreamResponse.statusMessage}\r\n`
      const responseHeaders = Object.entries(upstreamResponse.headers)
        .flatMap(([name, value]) => {
          if (value === undefined) return []
          return Array.isArray(value)
            ? value.map((item) => `${name}: ${item}\r\n`)
            : [`${name}: ${value}\r\n`]
        })
        .join('')
      clientSocket.write(status + responseHeaders + '\r\n')
      if (upstreamHead.length) clientSocket.write(upstreamHead)
      if (head.length) upstreamSocket.write(head)
      upstreamSocket.pipe(clientSocket).pipe(upstreamSocket)
    })
    upstream.on('response', (upstreamResponse) => {
      clientSocket.end(
        `HTTP/1.1 ${upstreamResponse.statusCode ?? 502} ${upstreamResponse.statusMessage ?? ''}\r\n` +
          'Connection: close\r\n\r\n',
      )
      upstreamResponse.resume()
    })
    upstream.on('error', () => clientSocket.destroy())
    upstream.end()
  }
}
