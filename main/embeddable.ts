export async function checkEmbeddable(url: string): Promise<boolean> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6000)
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        // Some servers vary framing headers by UA; present a normal browser UA.
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        // Mimic an actual iframe navigation: some servers only emit
        // X-Frame-Options / frame-ancestors when they see these.
        'Sec-Fetch-Dest': 'iframe',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'cross-site',
        'Upgrade-Insecure-Requests': '1',
      },
    })
    // We only need the headers — stop downloading the body.
    try {
      await res.body?.cancel()
    } catch {
      /* ignore */
    }
    const xfo = res.headers.get('x-frame-options')
    if (xfo && /\b(deny|sameorigin)\b/i.test(xfo)) return false
    const csp = res.headers.get('content-security-policy')
    if (csp) {
      const m = /frame-ancestors([^;]*)/i.exec(csp)
      if (m) {
        const value = m[1].trim().toLowerCase()
        if (value && !value.split(/\s+/).includes('*')) return false
      }
    }
    return true
  } catch {
    return true
  } finally {
    clearTimeout(timer)
  }
}
