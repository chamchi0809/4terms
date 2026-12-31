import { execFile } from 'child_process'
import { normalizePorts, parseLsofPorts, parseSsPorts, parseWindowsPorts } from './ports'
import type { PortEntry } from './ports'
import { resolveWindowsPowerShellPath } from './processTree'

export async function readListeningPorts(): Promise<PortEntry[]> {
  const rows =
    process.platform === 'win32'
      ? await readWindowsPorts()
      : ((await readLsofPorts()) ?? (await readSsPorts()) ?? [])
  return normalizePorts(rows)
}

/** macOS / Linux / BSD: lsof machine-readable output. `+c 0` stops the command
 * name being truncated to 9 characters. */
function readLsofPorts(): Promise<PortEntry[] | null> {
  return new Promise((resolve) => {
    execFile(
      'lsof',
      ['-nP', '+c', '0', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'],
      { maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        // lsof exits non-zero when it simply found nothing, so trust stdout:
        // only fall through to `ss` when there is no usable output at all.
        if (typeof stdout !== 'string' || (err && !stdout)) return resolve(null)
        resolve(parseLsofPorts(stdout))
      },
    )
  })
}

/** Linux fallback when lsof isn't installed (common on slim containers). */
function readSsPorts(): Promise<PortEntry[] | null> {
  return new Promise((resolve) => {
    execFile('ss', ['-tlnpH'], { maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err || typeof stdout !== 'string') return resolve(null)
      resolve(parseSsPorts(stdout))
    })
  })
}

const WINDOWS_PORTS_SCRIPT =
  "$ErrorActionPreference='Stop'; " +
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ' +
  '$names=@{}; Get-Process | ForEach-Object { $names[$_.Id]=$_.ProcessName }; ' +
  'Get-NetTCPConnection -State Listen | ForEach-Object { ' +
  '[pscustomobject]@{ ' +
  'Port=[int]$_.LocalPort; ' +
  'ProcessId=[int]$_.OwningProcess; ' +
  'Address=[string]$_.LocalAddress; ' +
  'Name=[string]$names[[int]$_.OwningProcess] ' +
  '} ' +
  '} | ConvertTo-Json -Compress'

/** Windows: Get-NetTCPConnection (Windows 8 / Server 2012 and newer).
 * ponytail: no netstat fallback — the process-tree scan already requires
 * PowerShell, so a box without it has bigger problems. */
function readWindowsPorts(): Promise<PortEntry[]> {
  return new Promise((resolve) => {
    execFile(
      resolveWindowsPowerShellPath(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        WINDOWS_PORTS_SCRIPT,
      ],
      { maxBuffer: 20 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err || typeof stdout !== 'string') return resolve([])
        resolve(parseWindowsPorts(stdout))
      },
    )
  })
}

/** SIGTERM the process holding a port. Returns an error message, or null on
 * success. Node maps this to TerminateProcess on Windows, so one call covers
 * every platform. */
export function killProcess(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return 'Invalid pid'
  if (pid === process.pid) return 'Refusing to kill 4terms itself'
  try {
    process.kill(pid, 'SIGTERM')
    return null
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'EPERM') return 'Permission denied'
    if (code === 'ESRCH') return 'Process already gone'
    return (e as Error).message
  }
}
