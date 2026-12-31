import type { ApplicationWindow } from '../shared/protocol'
import { createButton, createElement, errorText } from './dom'
import { t } from './i18n'
import { icons } from './icons'
import { showNotice } from './notices'

// a program window is always drawn above the page, so it has to give way to these
const OVERLAYS =
  '.context-menu, .dialog-backdrop, .palette-backdrop, .actions-panel, .notices > *, .space-preview'

const isIntersecting = (left: DOMRect, right: DOMRect): boolean =>
  left.left < right.right &&
  right.left < left.right &&
  left.top < right.bottom &&
  right.top < left.bottom

/** Lets the user pick a window of another program and reports where it belongs. */
export class WindowPanel {
  readonly element = createElement('div', 'cnode-window')
  private readonly bar = createElement('div', 'cnode-browser-bar')
  private readonly heading = createElement('span', 'cnode-window-title')
  private readonly viewport = createElement('div', 'cnode-window-viewport')
  private attachedTitle: string | null = null
  private frame = 0
  private reported = ''
  private lastBounds: { x: number; y: number; width: number; height: number } | null = null

  constructor(
    private readonly panelId: string,
    private readonly onTitleChange: () => void,
  ) {
    this.element.append(this.bar, this.viewport)
    if (window.hostBridge.platform === 'win32') this.showPicker()
    else this.viewport.textContent = t('windowUnsupported')
  }

  get title(): string | null {
    return this.attachedTitle
  }

  setTitle(title: string): void {
    if (this.attachedTitle === null) return
    this.attachedTitle = title
    this.heading.textContent = title
    this.onTitleChange()
  }

  onDetached(): void {
    cancelAnimationFrame(this.frame)
    this.attachedTitle = null
    this.showPicker()
    this.onTitleChange()
  }

  dispose(): void {
    if (this.attachedTitle === null) return
    cancelAnimationFrame(this.frame)
    window.hostBridge.send({ type: 'window.detach', id: this.panelId })
  }

  private showPicker(): void {
    this.heading.textContent = t('windowPick')
    this.bar.replaceChildren(
      this.heading,
      createButton('cnode-browser-nav', t('windowRefresh'), () => void this.refresh(), icons.refresh),
    )
    void this.refresh()
  }

  private async refresh(): Promise<void> {
    try {
      const windows = await window.hostBridge.request('windows.list')
      if (this.attachedTitle !== null) return
      this.viewport.replaceChildren(
        ...(windows.length > 0
          ? windows.map((candidate) => this.createRow(candidate))
          : [createElement('div', 'cnode-window-empty', t('windowEmpty'))]),
      )
    } catch (error) {
      this.viewport.textContent = errorText(error)
    }
  }

  private createRow({ handle, title, processName }: ApplicationWindow): HTMLElement {
    const row = createButton('cnode-window-row', title, () => void this.attach(handle))
    row.append(createElement('span', 'cnode-window-process', processName))
    return row
  }

  private async attach(handle: number): Promise<void> {
    try {
      this.attachedTitle = await window.hostBridge.request('windows.attach', this.panelId, handle)
    } catch (error) {
      showNotice('error', errorText(error), [])
      void this.refresh()
      return
    }
    this.bar.replaceChildren(
      this.heading,
      createButton(
        'cnode-browser-nav',
        t('windowDetach'),
        () => {
          this.dispose()
          this.onDetached()
        },
        icons.unlink,
      ),
    )
    // seen while the window is minimized or behind ours
    const placeholder = createButton('cnode-window-empty', '', () =>
      window.hostBridge.send({ type: 'window.activate', id: this.panelId }),
    )
    placeholder.textContent = t('windowActivate', this.attachedTitle)
    this.viewport.replaceChildren(placeholder)
    this.setTitle(this.attachedTitle)
    this.reported = ''
    this.track()
  }

  // splitter, sidebar, space slide and overlays all move or cover it; no single event does
  private track = (): void => {
    this.frame = requestAnimationFrame(this.track)
    const box = this.viewport.getBoundingClientRect()
    const isShown = box.width > 0 && this.isUncovered(box)
    const { x, y, width, height } = box
    // while hidden it keeps its last place behind our window
    const report = isShown ? [x, y, width, height].join() : 'hidden'
    if (report === this.reported) return
    if (isShown) this.lastBounds = { x, y, width, height }
    this.reported = report
    if (!this.lastBounds) return
    window.hostBridge.send({
      type: 'window.place',
      id: this.panelId,
      bounds: this.lastBounds,
      isShown,
    })
  }

  private isUncovered(box: DOMRect): boolean {
    const canvas = this.element.closest('.canvas')?.getBoundingClientRect()
    // half a pixel of slack for fractional layouts
    if (!canvas || box.left < canvas.left - 0.5 || box.right > canvas.right + 0.5) return false
    return [...document.querySelectorAll(OVERLAYS)].every(
      (overlay) =>
        !overlay.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
        !isIntersecting(box, overlay.getBoundingClientRect()),
    )
  }
}
