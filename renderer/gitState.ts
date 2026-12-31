import type { GitStatus } from '../shared/protocol'

const REFRESH_DELAY_MS = 200

/** One `git status` shared by the explorer and source control. */
export class GitState {
  status: GitStatus | null = null
  isLoaded = false
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private isRunning = false
  private isStale = false

  subscribe(listener: () => void): void {
    this.listeners.add(listener)
  }

  scheduleRefresh(): void {
    this.timer ??= setTimeout(() => {
      this.timer = null
      void this.refresh()
    }, REFRESH_DELAY_MS)
  }

  async refresh(): Promise<void> {
    if (this.isRunning) {
      this.isStale = true
      return
    }
    this.isRunning = true
    try {
      do {
        this.isStale = false
        this.status = await window.hostBridge.request('git.status')
      } while (this.isStale)
    } catch {
      this.status = null
    } finally {
      this.isRunning = false
      this.isLoaded = true
    }
    for (const listener of this.listeners) listener()
  }
}
