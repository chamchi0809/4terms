import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as nodePty from 'node-pty'
import { message } from './messages'
import { AGENT_POLL_MS, findAgent, readProcessTree } from './processTree'
import type { AgentKind } from './processTree'

// VS Code's integrated terminal uses the same ACK scheme
const FLOW_HIGH_WATER = 100_000
const FLOW_LOW_WATER = 20_000

interface TerminalProc {
  proc: nodePty.IPty
  /** Bytes posted to the renderer but not yet acknowledged as drained. */
  unacked: number
  paused: boolean
}

export class TerminalManager {
  private readonly procs = new Map<string, TerminalProc>()
  private agentTimer: ReturnType<typeof setInterval> | null = null
  private agentScanInFlight = false
  /** Last agent posted per terminal id, so only changes are messaged. */
  private readonly lastAgents = new Map<string, AgentKind | null>()

  constructor(
    private readonly workspaceFolder: string | null,
    private readonly post: (msg: unknown) => void,
  ) {}

  create(id: string, cols: number, rows: number, cwd?: string): void {
    // Replace any stale PTY under this id (renderer reload re-mounts nodes).
    this.kill(id)

    const shellPath = resolveShellPath()
    const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as {
      [key: string]: string
    }
    delete env.ELECTRON_RUN_AS_NODE
    // Finder launches have no LANG; zsh then prints non-ASCII as <ffff>
    env.LANG ??= 'en_US.UTF-8'

    let proc: nodePty.IPty
    try {
      proc = nodePty.spawn(shellPath, shellArgs(shellPath), {
        name: 'xterm-256color',
        cols: clampDim(cols, 80),
        rows: clampDim(rows, 24),
        cwd: this.resolveCwd(cwd),
        env,
      })
    } catch (err) {
      this.post({
        type: 'terminal.data',
        id,
        data: `\r\n\x1b[31m${message('shellFailed', String(err))}\x1b[0m\r\n`,
      })
      this.post({ type: 'terminal.exit', id, exitCode: 1 })
      return
    }

    const entry: TerminalProc = { proc, unacked: 0, paused: false }
    this.procs.set(id, entry)
    this.ensureAgentPolling()

    proc.onData((data) => {
      // Output from a superseded PTY (killed inside a create→recreate) must not
      // bleed into the live replacement terminal now owning this id.
      if (this.procs.get(id) !== entry) return
      this.post({ type: 'terminal.data', id, data })
      entry.unacked += data.length
      if (!entry.paused && entry.unacked > FLOW_HIGH_WATER) {
        entry.paused = true
        try {
          proc.pause()
        } catch {
          /* PTY gone */
        }
      }
    })
    proc.onExit(({ exitCode }) => {
      // Only the live entry reports its exit. A superseded PTY (killed by a
      // recreate, or via kill()) stays silent, so it cannot inject a bogus
      // "process exited" line into whatever terminal now owns this id.
      if (this.procs.get(id) !== entry) return
      this.procs.delete(id)
      this.post({ type: 'terminal.exit', id, exitCode })
    })
  }

  input(id: string, data: string): void {
    try {
      this.procs.get(id)?.proc.write(data)
    } catch {
      /* PTY fd closed between exit and an in-flight write */
    }
  }

  /** Agents read an image from the clipboard themselves, on their own paste key. */
  pasteImage(id: string): void {
    const agent = this.lastAgents.get(id)
    if (!agent) return
    const usesAltV = process.platform === 'win32' && (agent === 'claude' || agent === 'pi')
    this.input(id, usesAltV ? '\x1bv' : '\x16')
  }

  resize(id: string, cols: number, rows: number): void {
    try {
      this.procs.get(id)?.proc.resize(clampDim(cols, 80), clampDim(rows, 24))
    } catch {
      /* PTY gone */
    }
  }

  /** Webview acked `bytes` of drained output; release backpressure if caught up. */
  ack(id: string, bytes: number): void {
    const entry = this.procs.get(id)
    if (!entry) return
    entry.unacked = Math.max(0, entry.unacked - (Number.isFinite(bytes) ? bytes : 0))
    if (entry.paused && entry.unacked < FLOW_LOW_WATER) {
      entry.paused = false
      try {
        entry.proc.resume()
      } catch {
        /* PTY gone */
      }
    }
  }

  kill(id: string): void {
    const entry = this.procs.get(id)
    if (!entry) return
    this.procs.delete(id)
    try {
      entry.proc.kill()
    } catch {
      /* already exited */
    }
  }

  disposeAll(): void {
    this.stopAgentPolling()
    this.lastAgents.clear()
    for (const entry of this.procs.values()) {
      try {
        entry.proc.kill()
      } catch {
        /* already exited */
      }
    }
    this.procs.clear()
  }

  // ---- Coding-agent polling --------------------------------------------------

  private ensureAgentPolling(): void {
    if (this.agentTimer) return
    this.agentTimer = setInterval(() => void this.pollAgents(), AGENT_POLL_MS)
  }

  private stopAgentPolling(): void {
    if (this.agentTimer) {
      clearInterval(this.agentTimer)
      this.agentTimer = null
    }
  }

  private async pollAgents(): Promise<void> {
    if (this.agentScanInFlight) return
    if (this.procs.size === 0) {
      // Flush "agent gone" for terminals whose PTY exited, then go idle.
      for (const [id, agent] of this.lastAgents) {
        if (agent) this.post({ type: 'terminal.agent', id, agent: null })
      }
      this.lastAgents.clear()
      this.stopAgentPolling()
      return
    }
    this.agentScanInFlight = true
    try {
      const tree = await readProcessTree()
      if (!tree) return
      for (const [id, entry] of this.procs) {
        const agent = findAgent(tree, entry.proc.pid)
        if ((this.lastAgents.get(id) ?? null) !== agent) {
          this.post({ type: 'terminal.agent', id, agent })
        }
        this.lastAgents.set(id, agent)
      }
      // PTYs that exited since the last pass: report their agent as gone.
      for (const id of [...this.lastAgents.keys()]) {
        if (!this.procs.has(id)) {
          if (this.lastAgents.get(id)) this.post({ type: 'terminal.agent', id, agent: null })
          this.lastAgents.delete(id)
        }
      }
    } catch {
      /* scan failed — retry on the next tick */
    } finally {
      this.agentScanInFlight = false
    }
  }

  private resolveCwd(cwd?: string): string {
    const folder = this.workspaceFolder
    if (cwd) {
      const abs = path.isAbsolute(cwd) ? cwd : folder ? path.join(folder, cwd) : cwd
      try {
        if (fs.statSync(abs).isDirectory()) return abs
      } catch {
        /* fall through to defaults */
      }
    }
    return folder ?? os.homedir()
  }
}

export function resolveShellPath(): string {
  if (process.platform === 'win32') return process.env.ComSpec || 'powershell.exe'
  return process.env.SHELL || os.userInfo().shell || '/bin/bash'
}

/** Login-shell args for POSIX shells (full PATH, like VS Code's terminal). */
function shellArgs(shellPath: string): string[] {
  if (process.platform === 'win32') return []
  const base = path.basename(shellPath).toLowerCase()
  if (base.includes('zsh') || base.includes('bash') || base === 'sh' || base.includes('fish')) {
    return ['-l']
  }
  return []
}

function clampDim(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}
