import type { GpuSample, ProcessSample } from './usage'

const SYSTEM_PROCESS_INFORMATION = 5
const STATUS_INFO_LENGTH_MISMATCH = 0xc0000004
const PDH_FMT_DOUBLE = 0x200
const PDH_MORE_DATA = 0x800007d2
// PDH_FMT_COUNTERVALUE_ITEM_W: name pointer, status, value
const COUNTER_ITEM_BYTES = 24

/** Native calls: `Get-Counter` takes seconds for the same numbers. */
function loadCounters() {
  // required here: other platforms never load it
  const koffi = require('koffi') as typeof import('koffi')
  const ntdll = koffi.load('ntdll.dll')
  const querySystem = ntdll.func(
    'uint32 __stdcall NtQuerySystemInformation(int kind, void *buffer, uint32 length, _Out_ uint32 *needed)',
  )
  let buffer = Buffer.alloc(2 * 1024 * 1024)

  const readProcesses = (): Map<number, ProcessSample> => {
    const needed = [0]
    let status = querySystem(SYSTEM_PROCESS_INFORMATION, buffer, buffer.length, needed) as number
    while (status === STATUS_INFO_LENGTH_MISMATCH) {
      buffer = Buffer.alloc(Math.max(needed[0], buffer.length) * 2)
      status = querySystem(SYSTEM_PROCESS_INFORMATION, buffer, buffer.length, needed) as number
    }
    const processes = new Map<number, ProcessSample>()
    if (status !== 0) return processes
    // 64-bit SYSTEM_PROCESS_INFORMATION, times in 100 ns
    for (let at = 0, next = -1; next !== 0; at += next) {
      next = buffer.readUInt32LE(at)
      const time = buffer.readBigInt64LE(at + 40) + buffer.readBigInt64LE(at + 48)
      processes.set(Number(buffer.readBigUInt64LE(at + 80)), {
        cpu: { milliseconds: Number(time) / 10_000 },
        // the private working set, as in the Task Manager
        memoryBytes: Number(buffer.readBigInt64LE(at + 8)),
      })
    }
    return processes
  }

  const openGpuCounter = (): (() => GpuSample | null) => {
    const pdh = koffi.load('pdh.dll')
    const query = [0]
    const counter = [0]
    const open = pdh.func(
      'uint32 __stdcall PdhOpenQueryW(void *source, uintptr data, _Out_ intptr *query)',
    )
    const add = pdh.func(
      'uint32 __stdcall PdhAddEnglishCounterW(intptr query, str16 path, uintptr data, _Out_ intptr *counter)',
    )
    const collect = pdh.func('uint32 __stdcall PdhCollectQueryData(intptr query)')
    const format = pdh.func(
      'uint32 __stdcall PdhGetFormattedCounterArrayW(intptr counter, uint32 format, _Inout_ uint32 *size, _Out_ uint32 *count, void *items)',
    )
    if (
      open(null, 0, query) !== 0 ||
      add(query[0], '\\GPU Engine(*)\\Utilization Percentage', 0, counter) !== 0
    ) {
      return () => null
    }
    return () => {
      if (collect(query[0]) !== 0) return null
      const size = [0]
      const count = [0]
      // fails on the first sample: a rate needs two
      if (format(counter[0], PDH_FMT_DOUBLE, size, count, null) !== PDH_MORE_DATA) return null
      const items = Buffer.alloc(size[0])
      if (format(counter[0], PDH_FMT_DOUBLE, size, count, items) !== 0) return null
      const base = koffi.address(items)
      const byProcess = new Map<number, number>()
      const byEngine = new Map<string, number>()
      for (let index = 0; index < count[0]; index++) {
        const item = index * COUNTER_ITEM_BYTES
        const value = items.readDoubleLE(item + 16)
        if (items.readUInt32LE(item + 8) > 1 || !(value > 0)) continue
        const start = Number(items.readBigUInt64LE(item) - base)
        const name = items.toString('utf16le', start, start + 256)
        const [, pid, engine] = /^pid_(\d+)_(luid_\w+?_eng_\d+)/.exec(name) ?? []
        if (!pid) continue
        // engines work in parallel: the busiest one counts, as in the Task Manager
        byProcess.set(Number(pid), Math.max(byProcess.get(Number(pid)) ?? 0, value))
        byEngine.set(engine, (byEngine.get(engine) ?? 0) + value)
      }
      return { total: Math.min(100, Math.max(0, ...byEngine.values())), byProcess }
    }
  }

  return { readProcesses, readGpu: openGpuCounter() }
}

let counters: ReturnType<typeof loadCounters> | null = null

export function readWindowsUsage(): {
  processes: Map<number, ProcessSample>
  gpu: GpuSample | null
} {
  counters ??= loadCounters()
  return { processes: counters.readProcesses(), gpu: counters.readGpu() }
}
