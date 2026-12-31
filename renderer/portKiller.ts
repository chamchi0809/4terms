// =============================================================================
// PortKillerDialog — modal listing every listening TCP port with the process
// holding it, filterable by port number or process name, with a per-row kill
// button. The host does the scanning (lsof / ss / Get-NetTCPConnection) and
// pushes a fresh list after every kill.
// =============================================================================

import type { PortEntry, PortsBridge } from './persistence'
import { icons } from './icons'
import { t } from './i18n'

export class PortKillerDialog {
  private backdrop: HTMLDivElement | null = null
  private search!: HTMLInputElement
  private rows!: HTMLDivElement
  private status!: HTMLParagraphElement
  private ports: PortEntry[] = []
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

    this.rows.replaceChildren(...visible.map((p) => this.row(p)))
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
    pid.textContent = `PID ${p.pid}`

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

    row.append(port, name, pid, kill)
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
    this.backdrop.remove()
    this.backdrop = null
    this.pendingKill = null
  }
}
