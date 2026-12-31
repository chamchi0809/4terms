// Lists the listening TCP ports with the process behind each, its load, and a kill button.

import type { SystemUsage } from '../shared/protocol'
import { createElement } from './dom'
import type { PortEntry, PortsBridge } from './persistence'
import { icons } from './icons'
import { t } from './i18n'

const USAGE_INTERVAL_MS = 2000
const COLUMNS = ['cpu', 'gpu', 'memory'] as const

type UsageCells = Record<(typeof COLUMNS)[number], HTMLSpanElement>

function createUsageCells(): UsageCells {
  const cell = (): HTMLSpanElement => createElement('span', 'port-usage')
  return { cpu: cell(), gpu: cell(), memory: cell() }
}

const formatPercent = (value: number | null | undefined): string =>
  value === null || value === undefined ? '–' : `${value.toFixed(value < 10 ? 1 : 0)}%`

function formatBytes(bytes: number): string {
  const megabytes = bytes / 1024 ** 2
  if (megabytes >= 1000) return `${(megabytes / 1024).toFixed(1)} GB`
  return `${megabytes.toFixed(megabytes < 10 ? 1 : 0)} MB`
}

export class PortKillerDialog {
  private backdrop: HTMLDivElement | null = null
  private search!: HTMLInputElement
  private rows!: HTMLDivElement
  private status!: HTMLParagraphElement
  private ports: PortEntry[] = []
  private usage: SystemUsage | null = null
  private usageTimer: ReturnType<typeof setTimeout> | undefined
  private readonly totals = createUsageCells()
  private cells: { pid: number; cells: UsageCells }[] = []
  /** pid awaiting a second click to confirm the kill. */
  private pendingKill: number | null = null

  constructor(private bridge: PortsBridge) {
    bridge.onUpdate((ports, error) => {
      this.ports = ports
      this.pendingKill = null
      if (this.backdrop) this.render(error)
    })
  }

  open(): void {
    if (this.backdrop) return

    const backdrop = document.createElement('div')
    backdrop.className = 'dialog-backdrop'
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) this.close()
    })

    const panel = document.createElement('div')
    panel.className = 'dialog'

    const title = document.createElement('h2')
    title.className = 'dialog-title'
    title.textContent = t('portKillerTitle')

    const hint = document.createElement('p')
    hint.className = 'dialog-hint'
    hint.textContent = t('portKillerHint')

    const bar = document.createElement('div')
    bar.className = 'port-bar'
    this.search = document.createElement('input')
    this.search.className = 'launcher-input port-search'
    this.search.placeholder = t('portSearchPlaceholder')
    this.search.addEventListener('input', () => this.render())
    const refresh = document.createElement('button')
    refresh.className = 'launcher-del'
    refresh.title = t('portRefresh')
    refresh.setAttribute('aria-label', t('portRefresh'))
    refresh.innerHTML = icons.refresh
    refresh.addEventListener('click', () => {
      this.status.textContent = t('portLoading')
      this.bridge.refresh()
    })
    bar.append(this.search, refresh)

    this.rows = document.createElement('div')
    this.rows.className = 'port-rows'

    this.status = document.createElement('p')
    this.status.className = 'dialog-hint port-status'
    this.status.textContent = t('portLoading')

    const footer = document.createElement('div')
    footer.className = 'dialog-footer'
    const close = document.createElement('button')
    close.className = 'dialog-btn'
    close.textContent = t('close')
    close.addEventListener('click', () => this.close())
    footer.append(close)

    panel.append(title, hint, bar, this.rows, this.status, footer)
    backdrop.appendChild(panel)
    document.body.appendChild(backdrop)
    this.backdrop = backdrop

    window.addEventListener('keydown', this.onKeydown)
    this.search.focus()
    this.render()
    this.bridge.refresh()
    void this.pollUsage(backdrop)
  }

  private async pollUsage(dialog: HTMLElement): Promise<void> {
    this.usage = await window.hostBridge.request('system.usage').catch(() => null)
    if (this.backdrop !== dialog) return
    this.showUsage()
    this.usageTimer = setTimeout(() => void this.pollUsage(dialog), USAGE_INTERVAL_MS)
  }

  /** Only touches the numbers: new rows would lose focus and hover. */
  private showUsage(): void {
    const { usage, totals } = this
    const memoryShare = (bytes: number): string =>
      formatPercent(usage && (bytes / usage.totalMemoryBytes) * 100)
    totals.cpu.textContent = `CPU ${formatPercent(usage?.cpu)}`
    totals.gpu.textContent = `GPU ${formatPercent(usage?.gpu)}`
    totals.memory.textContent = `RAM ${memoryShare(usage?.memoryBytes ?? 0)}`
    for (const { pid, cells } of this.cells) {
      const load = usage?.processes[pid]
      cells.cpu.textContent = formatPercent(load?.cpu)
      cells.gpu.textContent = formatPercent(load?.gpu)
      cells.memory.textContent = load ? formatBytes(load.memoryBytes) : '–'
      cells.memory.title = load ? memoryShare(load.memoryBytes) : ''
    }
  }

  private header(): HTMLDivElement {
    const header = createElement('div', 'port-row port-head')
    for (const column of COLUMNS) this.totals[column].title = t('usageTotalHint')
    header.append(
      createElement('span', 'port-num', t('portColumn')),
      createElement('span', 'port-name', t('processColumn')),
      ...COLUMNS.map((column) => this.totals[column]),
      createElement('span', 'port-pid', 'PID'),
      createElement('span', 'port-kill'),
    )
    return header
  }

  private matches(p: PortEntry, q: string): boolean {
    if (!q) return true
    return (
      String(p.port).includes(q) ||
      p.name.toLowerCase().includes(q) ||
      String(p.pid).includes(q) ||
      p.address.toLowerCase().includes(q)
    )
  }

  private render(error?: string | null): void {
    const q = this.search.value.trim().toLowerCase()
    const visible = this.ports.filter((p) => this.matches(p, q))

    this.cells = []
    this.rows.replaceChildren(this.header(), ...visible.map((p) => this.row(p)))
    this.showUsage()
    this.status.textContent = error
      ? t('portKillFailed', error)
      : this.ports.length === 0
        ? t('portEmpty')
        : visible.length === 0
          ? t('portNoMatch')
          : ''
    this.status.classList.toggle('is-error', !!error)
  }

  private row(p: PortEntry): HTMLDivElement {
    const row = document.createElement('div')
    row.className = 'port-row'

    const port = document.createElement('span')
    port.className = 'port-num'
    port.textContent = String(p.port)

    const name = document.createElement('span')
    name.className = 'port-name'
    name.textContent = p.name
    name.title = `${p.name} — ${p.address}`

    const pid = document.createElement('span')
    pid.className = 'port-pid'
    pid.textContent = String(p.pid)

    const cells = createUsageCells()
    this.cells.push({ pid: p.pid, cells })

    // Two-step: the first click arms the button, the second kills. Cheaper than
    // a nested confirm dialog and still hard to trigger by accident.
    const kill = document.createElement('button')
    kill.className = 'port-kill'
    const armed = this.pendingKill === p.pid
    kill.classList.toggle('is-armed', armed)
    kill.textContent = armed ? t('portKillConfirm') : t('portKill')
    kill.addEventListener('click', () => {
      if (this.pendingKill === p.pid) {
        this.pendingKill = null
        this.status.textContent = t('portLoading')
        this.bridge.kill(p.pid)
      } else {
        this.pendingKill = p.pid
        this.render()
      }
    })

    row.append(port, name, ...COLUMNS.map((column) => cells[column]), pid, kill)
    return row
  }

  private onKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      this.close()
    }
  }

  close(): void {
    if (!this.backdrop) return
    window.removeEventListener('keydown', this.onKeydown)
    clearTimeout(this.usageTimer)
    this.backdrop.remove()
    this.backdrop = null
    this.pendingKill = null
  }
}
