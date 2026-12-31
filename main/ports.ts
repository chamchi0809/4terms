// =============================================================================
// Port killer — pure parsers for the three listening-port sources (lsof, ss,
// Get-NetTCPConnection).
//
// ponytail: listening TCP only — that's what "port is taken" means in practice.
// Add UDP / established sockets if someone actually asks.
// =============================================================================

export interface PortEntry {
  port: number
  pid: number
  name: string
  address: string
}

/** Port out of `*:3000`, `127.0.0.1:8080`, `[::1]:8080`, `::1.8080`. */
export function parsePortFromAddress(addr: string): number {
  const m = /[:.](\d+)$/.exec(addr)
  return m ? Number(m[1]) : NaN
}

/** lsof -F machine-readable output: `p<pid>` starts a process block, `c<name>`
 * names it, each following `n<addr>` is one socket it holds. */
export function parseLsofPorts(stdout: string): PortEntry[] {
  const out: PortEntry[] = []
  let pid = 0
  let name = ''
  for (const line of stdout.split('\n')) {
    const tag = line[0]
    const value = line.slice(1).trim()
    if (tag === 'p') {
      pid = Number(value)
      name = ''
    } else if (tag === 'c') {
      name = value
    } else if (tag === 'n') {
      const port = parsePortFromAddress(value)
      if (Number.isFinite(port)) out.push({ port, pid, name, address: value })
    }
  }
  return out
}

/** `ss -tlnpH` rows: LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=12,fd=6)) */
export function parseSsPorts(stdout: string): PortEntry[] {
  const out: PortEntry[] = []
  for (const line of stdout.split('\n')) {
    const cols = line.trim().split(/\s+/)
    if (cols.length < 4) continue
    const address = cols[3]
    const port = parsePortFromAddress(address)
    if (!Number.isFinite(port)) continue
    // Without root, ss omits the users:(...) part for other users' sockets —
    // a row we can neither name nor kill, so drop it.
    const owner = /\(\("([^"]+)",pid=(\d+)/.exec(line)
    if (!owner) continue
    out.push({ port, pid: Number(owner[2]), name: owner[1], address })
  }
  return out
}

/** JSON from WINDOWS_PORTS_SCRIPT — an array, or a bare object for one row. */
export function parseWindowsPorts(stdout: string): PortEntry[] {
  const text = stdout.trim()
  if (!text) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  const out: PortEntry[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const r = row as { Port?: unknown; ProcessId?: unknown; Address?: unknown; Name?: unknown }
    out.push({
      port: Number(r.Port),
      pid: Number(r.ProcessId),
      name: typeof r.Name === 'string' && r.Name ? r.Name : '?',
      address: typeof r.Address === 'string' ? r.Address : '',
    })
  }
  return out
}

/** Drop unusable rows and collapse the IPv4 + IPv6 duplicates one server
 * produces, then sort by port. */
export function normalizePorts(rows: PortEntry[]): PortEntry[] {
  const byKey = new Map<string, PortEntry>()
  for (const r of rows) {
    if (!Number.isFinite(r.port) || !Number.isFinite(r.pid) || r.pid <= 0) continue
    const key = `${r.port}:${r.pid}`
    if (!byKey.has(key)) byKey.set(key, r)
  }
  return [...byKey.values()].sort((a, b) => a.port - b.port)
}
