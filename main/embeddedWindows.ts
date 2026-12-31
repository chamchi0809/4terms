import { screen } from 'electron'
import type { BrowserWindow, Rectangle } from 'electron'
import type { ApplicationWindow } from '../shared/protocol'
import { message } from './messages'
import {
  GWL_STYLE,
  SWP_ASYNCWINDOWPOS,
  SWP_FRAMECHANGED,
  SWP_NOACTIVATE,
  SWP_NOMOVE,
  SWP_NOOWNERZORDER,
  SWP_NOSIZE,
  SWP_NOZORDER,
  SW_RESTORE,
  SW_SHOWMINNOACTIVE,
  SW_SHOWNOACTIVATE,
  WPF_ASYNCWINDOWPLACEMENT,
  WS_CAPTION,
  WS_THICKFRAME,
  win32,
} from './win32'
import type { Placement, Rect } from './win32'

const POLL_MS = 100
const MAX_FRAME_INSET = 32
const MOVE_FLAGS = SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS
const ORDER_FLAGS = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER

interface Embedded {
  handle: number
  title: string
  originalStyle: number
  originalPlacement: Placement | null
  /** Page coordinates; null until the panel has reported them. */
  bounds: Rectangle | null
  isShown: boolean
  wasMinimized: boolean
  /** Where it ended up, which differs from the panel when the app has a minimum size. */
  settled: Rect | null
  /** Invisible borders around what is drawn. */
  insets: Rect
}

const NO_INSETS: Rect = { left: 0, top: 0, right: 0, bottom: 0 }

const isSameRect = (left: Rect | null, right: Rect | null): boolean =>
  left?.left === right?.left &&
  left?.top === right?.top &&
  left?.right === right?.right &&
  left?.bottom === right?.bottom

/**
 * Keeps windows of other programs on top of their panels. They are neither children nor
 * owned: both would share our input queue with them (one hangs, both hang), and an owned
 * window is destroyed together with its owner. A hidden one is put behind our window.
 */
export class EmbeddedWindows {
  /** Across all workspace windows. */
  private static readonly embeddedHandles = new Set<number>()
  private readonly entries = new Map<string, Embedded>()
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private lastForeground = 0
  private ownHandle = 0

  constructor(
    private readonly window: BrowserWindow,
    private readonly post: (payload: unknown) => void,
  ) {
    if (process.platform !== 'win32') return
    this.ownHandle = Number(window.getNativeWindowHandle().readBigInt64LE())
    window.on('move', () => this.placeAll())
    window.on('resize', () => this.placeAll())
    window.on('focus', () => this.restack())
    window.on('minimize', () => this.showAll(SW_SHOWMINNOACTIVE))
    window.on('restore', () => this.showAll(SW_SHOWNOACTIVATE))
  }

  list(): ApplicationWindow[] {
    const api = win32()
    return api
      .listApplicationWindows()
      .filter(
        ({ handle, processId }) =>
          processId !== process.pid && !EmbeddedWindows.embeddedHandles.has(handle),
      )
      .map(({ handle, title, processId }) => ({
        handle,
        title,
        processName: api.processName(processId),
      }))
  }

  attach(panelId: string, handle: number): string {
    const api = win32()
    if (!this.list().some((candidate) => candidate.handle === handle)) {
      throw new Error(message('windowGone'))
    }
    // the calls below wait for the other program
    if (api.isHung(handle)) throw new Error(message('windowHung'))
    this.detach(panelId)

    const originalStyle = api.getStyle(handle, GWL_STYLE)
    const originalPlacement = api.placementOf(handle)
    if (api.isMaximized(handle) || api.isMinimized(handle)) api.showAsync(handle, SW_RESTORE)
    api.setStyle(handle, GWL_STYLE, originalStyle & ~(WS_CAPTION | WS_THICKFRAME))
    const isAllowed = api.setPosition(
      handle, 0, 0, 0, 0, 0,
      MOVE_FLAGS | SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED,
    )
    if (!isAllowed) throw new Error(message('windowElevated'))

    const title = api.titleOf(handle)
    this.entries.set(panelId, {
      handle,
      title,
      originalStyle,
      originalPlacement,
      bounds: null,
      isShown: false,
      wasMinimized: false,
      settled: null,
      insets: NO_INSETS,
    })
    EmbeddedWindows.embeddedHandles.add(handle)
    this.pollTimer ??= setInterval(() => this.poll(), POLL_MS)
    return title
  }

  setBounds(panelId: string, bounds: Rectangle, isShown: boolean): void {
    const entry = this.entries.get(panelId)
    if (!entry) return
    const isShownChanged = entry.isShown !== isShown
    entry.bounds = bounds
    entry.isShown = isShown
    this.place(entry)
    if (isShownChanged) this.restack()
  }

  activate(panelId: string): void {
    const entry = this.entries.get(panelId)
    if (!entry) return
    const api = win32()
    if (api.isMinimized(entry.handle)) api.showAsync(entry.handle, SW_RESTORE)
    api.activate(entry.handle)
  }

  detach(panelId: string): void {
    const entry = this.entries.get(panelId)
    if (!entry) return
    this.forget(panelId, entry)
    const api = win32()
    if (!api.exists(entry.handle) || api.isHung(entry.handle)) return
    api.setStyle(entry.handle, GWL_STYLE, entry.originalStyle)
    api.setPosition(
      entry.handle, 0, 0, 0, 0, 0,
      MOVE_FLAGS | SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED,
    )
    if (entry.originalPlacement) {
      const { showCmd } = entry.originalPlacement
      api.setPlacement(entry.handle, {
        ...entry.originalPlacement,
        flags: WPF_ASYNCWINDOWPLACEMENT,
        showCmd: showCmd === 3 ? showCmd : SW_SHOWNOACTIVATE,
      })
    }
  }

  detachAll(): void {
    for (const panelId of [...this.entries.keys()]) this.detach(panelId)
  }

  private forget(panelId: string, entry: Embedded): void {
    this.entries.delete(panelId)
    EmbeddedWindows.embeddedHandles.delete(entry.handle)
    if (this.entries.size > 0 || !this.pollTimer) return
    clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  private showAll(command: number): void {
    for (const { handle } of this.entries.values()) win32().showAsync(handle, command)
  }

  private placeAll(): void {
    if (this.window.isMinimized()) return
    for (const entry of this.entries.values()) this.place(entry)
  }

  private place({ handle, bounds, insets }: Embedded): void {
    const api = win32()
    if (!bounds || this.window.isMinimized() || api.isMinimized(handle)) return
    const content = this.window.getContentBounds()
    const zoom = this.window.webContents.getZoomFactor()
    const target = screen.dipToScreenRect(this.window, {
      x: Math.round(content.x + bounds.x * zoom),
      y: Math.round(content.y + bounds.y * zoom),
      width: Math.round(bounds.width * zoom),
      height: Math.round(bounds.height * zoom),
    })
    api.setPosition(
      handle,
      0,
      target.x - insets.left,
      target.y - insets.top,
      target.width + insets.left + insets.right,
      target.height + insets.top + insets.bottom,
      MOVE_FLAGS,
    )
  }

  private restack(): void {
    if (this.entries.size === 0 || this.window.isDestroyed()) return
    const api = win32()
    const entries = [...this.entries.values()].filter(({ handle }) => !api.isHung(handle))
    const foreground = api.rootOwner(api.foreground())
    const active = entries.find(({ handle }) => handle === foreground)

    if (active?.isShown) api.setPosition(this.ownHandle, active.handle, 0, 0, 0, 0, ORDER_FLAGS)
    for (const entry of entries) {
      if (entry === active && entry.isShown) continue
      api.setPosition(entry.handle, this.ownHandle, 0, 0, 0, 0, ORDER_FLAGS)
      // HWND_TOP is ignored unless the window's own program is in the foreground
      if (entry.isShown) api.setPosition(this.ownHandle, entry.handle, 0, 0, 0, 0, ORDER_FLAGS)
    }
  }

  private poll(): void {
    const api = win32()
    for (const [panelId, entry] of [...this.entries]) {
      if (!api.exists(entry.handle)) {
        this.forget(panelId, entry)
        this.post({ type: 'window.detached', id: panelId })
        continue
      }
      this.follow(panelId, entry)
    }

    const foreground = api.foreground()
    if (foreground === this.lastForeground) return
    this.lastForeground = foreground
    const owner = api.rootOwner(foreground)
    for (const [panelId, { handle }] of this.entries) {
      if (handle !== owner || api.isMinimized(handle)) continue
      this.post({ type: 'window.focused', id: panelId })
      this.restack()
    }
  }

  private follow(panelId: string, entry: Embedded): void {
    const api = win32()
    const title = api.titleOf(entry.handle)
    if (title !== entry.title) {
      entry.title = title
      this.post({ type: 'window.title', id: panelId, title })
    }

    const isMinimized = api.isMinimized(entry.handle)
    const isRestored = entry.wasMinimized && !isMinimized
    entry.wasMinimized = isMinimized
    if (isRestored) {
      // its taskbar button was clicked while we are minimized
      if (this.window.isMinimized()) this.window.restore()
      this.restack()
    }
    if (isMinimized || this.window.isMinimized() || api.isMouseDown()) return

    if (api.isMaximized(entry.handle)) api.showAsync(entry.handle, SW_RESTORE)
    const rect = api.rectOf(entry.handle)
    if (isSameRect(rect, entry.settled)) {
      // only at rest: the drawn frame lags behind a moving window
      const insets = this.measureInsets(entry.handle)
      if (isSameRect(insets, entry.insets)) return
      entry.insets = insets
    }
    entry.settled = rect
    this.place(entry)
  }

  private measureInsets(handle: number): Rect {
    const rect = win32().rectOf(handle)
    const frame = win32().frameOf(handle)
    if (!rect || !frame) return NO_INSETS
    const limit = (inset: number): number => (inset > 0 && inset <= MAX_FRAME_INSET ? inset : 0)
    return {
      left: limit(frame.left - rect.left),
      top: limit(frame.top - rect.top),
      right: limit(rect.right - frame.right),
      bottom: limit(rect.bottom - frame.bottom),
    }
  }
}
