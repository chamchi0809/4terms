import { exec, execFile } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'

export const AGENT_POLL_MS = 2000

export type AgentKind = 'claude' | 'codex' | 'opencode' | 'pi'

/** Classify a process command line as an agent CLI. Only the leading tokens are
 * inspected ("claude --resume", "node …/claude-code/cli.js", "bun x codex") so
 * arbitrary argument text cannot false-positive. */
function classifyAgentCommand(command: string): AgentKind | null {
  for (const raw of leadingCommandTokens(command, 8)) {
    const tok = raw.trim().replace(/^[`"']+|[`"']+$/g, '').toLowerCase()
    const base = path.win32.basename(tok)
    const stem = base.replace(/\.(?:exe|cmd|bat|ps1|js|cjs|mjs)$/i, '')
    if (stem === 'claude' || tok.includes('claude-code')) return 'claude'
    if (stem === 'codex' || stem.startsWith('codex-') || tok.includes('@openai/codex')) {
      return 'codex'
    }
    if (stem === 'opencode' || tok.includes('opencode-ai')) return 'opencode'
    // ponytail: bare "pi" stem is a narrow match — pi has no scoped-package
    // wrapper to lean on. Widen if it collides with another local `pi` binary.
    if (stem === 'pi' || tok.includes('@earendil-works/pi') || tok.includes('@mariozechner/pi')) {
      return 'pi'
    }
  }
  return null
}

function leadingCommandTokens(command: string, limit: number): string[] {
  const tokens: string[] = []
  const re = /"([^"]*)"|'([^']*)'|[^\s]+/g
  let m: RegExpExecArray | null
  while (tokens.length < limit && (m = re.exec(command))) {
    tokens.push(m[1] ?? m[2] ?? m[0])
  }
  return tokens
}

type ProcessTree = Map<number, Array<{ pid: number; command: string }>>

/** One process-list pass -> children-by-parent-pid map. Null when unavailable. */
export function readProcessTree(): Promise<ProcessTree | null> {
  if (process.platform === 'win32') return readWindowsProcessTree()
  return readPosixProcessTree()
}

function readPosixProcessTree(): Promise<ProcessTree | null> {
  return new Promise((resolve) => {
    exec('ps -axo pid=,ppid=,command=', { maxBuffer: 10 * 1024 * 1024 }, (err, stdout) => {
      if (err || typeof stdout !== 'string') return resolve(null)
      const byParent: ProcessTree = new Map()
      for (const line of stdout.split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
        if (!m) continue
        const entry = { pid: Number(m[1]), command: m[3] }
        const ppid = Number(m[2])
        const siblings = byParent.get(ppid)
        if (siblings) siblings.push(entry)
        else byParent.set(ppid, [entry])
      }
      resolve(byParent)
    })
  })
}

interface WindowsProcessEntry {
  ProcessId?: unknown
  ParentProcessId?: unknown
  CommandLine?: unknown
}

const WINDOWS_PROCESS_TREE_SCRIPT =
  "$ErrorActionPreference='Stop'; " +
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ' +
  '$OutputEncoding=[System.Text.Encoding]::UTF8; ' +
  'Get-CimInstance Win32_Process | ForEach-Object { ' +
  '[pscustomobject]@{ ' +
  'ProcessId=[int]$_.ProcessId; ' +
  'ParentProcessId=[int]$_.ParentProcessId; ' +
  'CommandLine=$(if ($_.CommandLine) { [string]$_.CommandLine } else { [string]$_.Name }) ' +
  '} ' +
  '} | ConvertTo-Json -Compress'

function readWindowsProcessTree(): Promise<ProcessTree | null> {
  return new Promise((resolve) => {
    execFile(
      resolveWindowsPowerShellPath(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        WINDOWS_PROCESS_TREE_SCRIPT,
      ],
      { maxBuffer: 20 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err || typeof stdout !== 'string') return resolve(null)
        resolve(parseWindowsProcessTree(stdout))
      },
    )
  })
}

export function resolveWindowsPowerShellPath(): string {
  const root = process.env.SystemRoot || process.env.WINDIR
  if (root) {
    const exe = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    if (fs.existsSync(exe)) return exe
  }
  return 'powershell.exe'
}

function parseWindowsProcessTree(stdout: string): ProcessTree | null {
  const text = stdout.trim()
  if (!text) return new Map()

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }

  const rows = Array.isArray(parsed) ? parsed : [parsed]
  const byParent: ProcessTree = new Map()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const rec = row as WindowsProcessEntry
    const pid = Number(rec.ProcessId)
    const ppid = Number(rec.ParentProcessId)
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue
    const command = typeof rec.CommandLine === 'string' ? rec.CommandLine : ''
    const siblings = byParent.get(ppid)
    const entry = { pid, command }
    if (siblings) siblings.push(entry)
    else byParent.set(ppid, [entry])
  }
  return byParent
}

/** Breadth-first search of a PTY's descendants for an agent CLI, so the
 * shallowest match wins (the agent itself, not subshells it spawns). */
export function findAgent(tree: ProcessTree, rootPid: number): AgentKind | null {
  const queue = [rootPid]
  const seen = new Set<number>()
  while (queue.length > 0) {
    const pid = queue.shift()!
    if (seen.has(pid)) continue
    seen.add(pid)
    for (const child of tree.get(pid) ?? []) {
      const kind = classifyAgentCommand(child.command)
      if (kind) return kind
      queue.push(child.pid)
    }
  }
  return null
}
