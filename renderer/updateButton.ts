import type { UpdateState } from '../shared/protocol'
import { confirmDialog } from './confirmDialog'
import { createElement } from './dom'
import { t } from './i18n'

/** Top bar button, hidden while there is nothing to install. */
export class UpdateButton {
  readonly element = createElement('button', 'update-button')
  private state: UpdateState = { kind: 'idle' }

  constructor(private readonly run: (command: string) => void) {
    this.element.addEventListener('click', () => void this.onClick())
    this.setState(this.state)
  }

  setState(state: UpdateState): void {
    this.state = state
    this.element.hidden = state.kind === 'idle'
    this.element.disabled = state.kind === 'downloading'
    this.element.classList.toggle('is-ready', state.kind === 'ready')
    this.element.title = state.kind === 'ready' ? t('updateHint') : ''
    if (state.kind === 'downloading') this.element.textContent = t('updateDownloading', state.version)
    if (state.kind === 'ready') this.element.textContent = t('updateReady', state.version)
    if (state.kind === 'failed') this.element.textContent = t('updateRetry')
  }

  private async onClick(): Promise<void> {
    if (this.state.kind === 'failed') this.run('checkForUpdates')
    if (this.state.kind !== 'ready') return
    const choice = await confirmDialog(
      t('updateConfirm', this.state.version),
      t('updateConfirmDetail'),
      [{ value: 'restart', label: t('updateRestart') }],
    )
    if (choice) this.run('restartToUpdate')
  }
}
