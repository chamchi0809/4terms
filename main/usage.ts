import { execFile } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import type { SystemUsage } from '../shared/protocol'
import { readWindowsUsage } from './windowsUsage'

// samples closer together are mostly noise, further apart no longer "now"
const MIN_INTERVAL_MS = 900
const MAX_INTERVAL_MS = 10_000
const FIRST_INTERVAL_MS = 500

export interface ProcessSample {
  /** CPU time since the process started, or the load itself where only that is known. */
  cpu: { milliseconds: number } | { percent: number }
  memoryBytes: number
}

export interface GpuSample {
  total: number
  byProcess: Map<number, number>
}

interface Sample {
  takenAt: number
  busy: number
  elapsed: number
  processes: Map<number, ProcessSample>
  gpu: GpuSample | null
}

const PROC_TICK_MS = 10
const PROC_PAGE_BYTES = 4096

async function readLinuxProcesses(): Promise<Map<number, ProcessSample>> {
  const processes = new Map<number, ProcessSample>()
  const pids = (await fs.promises.readdir('/proc')).filter((name) => /^\d+$/.test(name))
  await Promise.all(
    pids.map(async (pid) => {
      const stat = await fs.promises.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null)
      if (!stat) return
      // the name in parentheses may hold spaces; what follows starts at field 3
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      processes.set(Number(pid), {
        cpu: { milliseconds: (Number(fields[11]) + Number(fields[12])) * PROC_TICK_MS },
        memoryBytes: Number(fields[21]) * PROC_PAGE_BYTES,
      })
    }),
  )
  return processes
}

function readMacProcesses(): Promise<Map<number, ProcessSample>> {
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pid=,pcpu=,rss='], { maxBuffer: 8 * 1024 * 1024 }, (_error, stdout) => {
      const processes = new Map<number, ProcessSample>()
      for (const line of stdout.split('\n')) {
        const [pid, percent, kilobytes] = line.trim().split(/\s+/)
        if (!kilobytes) continue
        processes.set(Number(pid), {
          // a decimal comma in some locales
          cpu: { percent: Number(percent.replace(',', '.')) / os.cpus().length },
          memoryBytes: Number(kilobytes) * 1024,
        })
      }
      resolve(processes)
    })
  })
}

async function takeSample(): Promise<Sample> {
  let busy = 0
  let elapsed = 0
  for (const { times } of os.cpus()) {
    const active = times.user + times.nice + times.sys + times.irq
    busy += active
    elapsed += active + times.idle
  }
  const { processes, gpu } =
    process.platform === 'win32'
      ? readWindowsUsage()
      : {
          processes: await (process.platform === 'darwin'
            ? readMacProcesses()
            : readLinuxProcesses()),
          gpu: null,
        }
  return { takenAt: performance.now(), busy, elapsed, processes, gpu }
}

const percentOf = (part: number, whole: number): number =>
  whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : 0

function compare(before: Sample, after: Sample): SystemUsage {
  const elapsed = after.elapsed - before.elapsed
  const processes: SystemUsage['processes'] = {}
  for (const [pid, { cpu, memoryBytes }] of after.processes) {
    const previous = before.processes.get(pid)?.cpu
    let percent = 0
    if ('percent' in cpu) percent = cpu.percent
    else if (previous && 'milliseconds' in previous) {
      percent = percentOf(cpu.milliseconds - previous.milliseconds, elapsed)
    }
    processes[pid] = {
      cpu: percent,
      gpu: after.gpu && (after.gpu.byProcess.get(pid) ?? 0),
      memoryBytes,
    }
  }
  return {
    cpu: percentOf(after.busy - before.busy, elapsed),
    gpu: after.gpu && after.gpu.total,
    memoryBytes: os.totalmem() - os.freemem(),
    totalMemoryBytes: os.totalmem(),
    processes,
  }
}

let latest: Sample | null = null
let pending: Promise<SystemUsage> | null = null
let result: SystemUsage | null = null

async function measure(): Promise<SystemUsage> {
  const age = latest ? performance.now() - latest.takenAt : Infinity
  if (result && age < MIN_INTERVAL_MS) return result
  let before = latest
  if (!before || age > MAX_INTERVAL_MS) {
    before = await takeSample()
    await new Promise((resolve) => setTimeout(resolve, FIRST_INTERVAL_MS))
  }
  latest = await takeSample()
  result = compare(before, latest)
  return result
}

/** Load since the previous call; shared by all windows. CPU is relative to all cores. */
export function readUsage(): Promise<SystemUsage> {
  pending ??= measure().finally(() => {
    pending = null
  })
  return pending
}
