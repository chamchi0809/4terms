import { spaceTarget, visiblePanels } from './types'
import type { CanvasNodeId, SpaceLayout } from './types'
import type { CanvasStore } from './store'
import type { CanvasView } from './nodeView'
import { t } from './i18n'
import { icons } from './icons'
import { createSplitKnob } from './splitKnob'

const EDGE_ZONE_PX = 64

export class SpaceManager {
  private strip: HTMLDivElement
  private spaceElements = new Map<string, HTMLDivElement>()
  private shownSpaceId: string | null = null
  private shownIndex = 0
  private leftArrow: HTMLButtonElement
  private rightArrow: HTMLButtonElement

  constructor(
    private root: HTMLElement,
    private store: CanvasStore,
    private view: CanvasView,
  ) {
    this.strip = document.createElement('div')
    this.strip.className = 'spaces-strip'
    this.leftArrow = this.createArrow('left')
    this.rightArrow = this.createArrow('right')
    root.append(this.strip, this.leftArrow, this.rightArrow)
    root.addEventListener('mousemove', this.onRootMouseMove)
    root.addEventListener('mouseleave', () => this.showArrows(false, false))

    this.store.subscribe((next, prev) => {
      if (next.dock !== prev.dock) this.render()
    })
  }

  get spaceCount(): number {
    return this.store.getState().dock.spaces.length
  }

  get activeIndex(): number {
    return this.store.getState().dock.active
  }

  private render(): void {
    const { spaces, active } = this.store.getState().dock
    const liveIds = new Set(spaces.map((space) => space.id))
    for (const [id, root] of this.spaceElements) {
      if (liveIds.has(id)) continue
      root.remove()
      this.spaceElements.delete(id)
    }
    spaces.forEach((space, index) => {
      const root = this.spaceElements.get(space.id) ?? this.createSpace(space)
      root.style.left = `${index * 100}%`
      root.style.setProperty('--split-x', String(space.splitX))
      root.style.setProperty('--split-y', String(space.splitY))
      root.toggleAttribute('inert', index !== active)
      root.classList.toggle('is-single', space.singlePanel !== undefined)
      const visible = visiblePanels(space)
      for (const panel of root.querySelectorAll<HTMLElement>(':scope > .cnode')) {
        panel.classList.toggle('is-hidden', !visible.includes(panel.dataset.nodeId ?? ''))
      }
    })

    this.slideTo(spaces, active)
    const isFirst = active === 0
    const isLast = active === spaces.length - 1
    this.leftArrow.innerHTML = isFirst ? icons.plus : icons.chevronLeft
    this.leftArrow.title = isFirst ? t('spaceNew') : t('spacePrev')
    this.rightArrow.innerHTML = isLast ? icons.plus : icons.chevronRight
    this.rightArrow.title = isLast ? t('spaceNew') : t('spaceNext')
  }

  private slideTo(spaces: SpaceLayout[], active: number): void {
    const reindexed = spaces.findIndex((space) => space.id === this.shownSpaceId)
    const startIndex = this.shownSpaceId === null ? active : reindexed
    if (startIndex !== -1 && startIndex !== this.shownIndex) {
      this.strip.style.transition = 'none'
      this.strip.style.transform = `translateX(${-startIndex * 100}%)`
      // reflow, else both transforms coalesce and the jump animates
      void this.strip.offsetWidth
      this.strip.style.transition = ''
    }
    this.strip.style.transform = `translateX(${-active * 100}%)`
    this.shownSpaceId = spaces[active].id
    this.shownIndex = active
  }

  private createSpace(space: SpaceLayout): HTMLDivElement {
    const root = document.createElement('div')
    root.className = 'space'
    space.panels.forEach((panelId, slot) => {
      const panel = this.view.createPanel(panelId, slot)
      if (panel) root.appendChild(panel)
    })
    root.appendChild(createSplitKnob(root, this.store, space.id))
    this.spaceElements.set(space.id, root)
    this.strip.appendChild(root)
    for (const panelId of space.panels) this.view.onMounted(panelId)
    return root
  }

  /** Stepping right past the last space creates one. */
  switchSpace(delta: number): void {
    const target = spaceTarget(this.activeIndex, this.spaceCount, delta)
    if (!target) return
    if (target.create) this.store.addSpace(target.index)
    else this.store.setActiveSpace(target.index)
  }

  reveal(panelId: CanvasNodeId): void {
    const { spaces } = this.store.getState().dock
    this.store.setActiveSpace(spaces.findIndex((space) => space.panels.includes(panelId)))
  }

  stepOrAdd(side: 'left' | 'right'): void {
    if (side === 'left' && this.activeIndex === 0) this.store.addSpace(0)
    else this.switchSpace(side === 'left' ? -1 : +1)
  }

  snapshotOf(index: number, width: number): { el: HTMLElement; height: number } | null {
    const spaceId = this.store.getState().dock.spaces[index]?.id
    const source = spaceId ? this.spaceElements.get(spaceId) : undefined
    const box = source?.getBoundingClientRect()
    if (!source || !box?.width || !box.height) return null

    const clone = source.cloneNode(true) as HTMLElement
    for (const element of [clone, ...Array.from(clone.querySelectorAll('[id]'))]) {
      element.removeAttribute('id')
    }
    // cloneNode drops canvas pixels; xterm's cursor/selection layers are canvases
    const sourceCanvases = source.querySelectorAll('canvas')
    Array.from(clone.querySelectorAll('canvas')).forEach((canvas, canvasIndex) => {
      const sourceCanvas = sourceCanvases[canvasIndex]
      if (!sourceCanvas?.width || !sourceCanvas.height) return
      canvas.width = sourceCanvas.width
      canvas.height = sourceCanvas.height
      canvas.getContext('2d')?.drawImage(sourceCanvas, 0, 0)
    })
    for (const frame of Array.from(clone.querySelectorAll('iframe'))) {
      const placeholder = document.createElement('div')
      placeholder.className = 'space-preview-frame'
      placeholder.textContent = frame.getAttribute('src') ?? ''
      frame.replaceWith(placeholder)
    }

    const scale = width / box.width
    Object.assign(clone.style, {
      left: '0',
      top: '0',
      width: `${box.width}px`,
      height: `${box.height}px`,
      transform: `scale(${scale})`,
      transformOrigin: 'top left',
    })
    return { el: clone, height: box.height * scale }
  }

  private createArrow(side: 'left' | 'right'): HTMLButtonElement {
    const button = document.createElement('button')
    button.className = `space-arrow space-arrow-${side}`
    button.addEventListener('click', () => this.stepOrAdd(side))
    return button
  }

  private onRootMouseMove = (event: MouseEvent): void => {
    const box = this.root.getBoundingClientRect()
    this.showArrows(
      event.clientX - box.left < EDGE_ZONE_PX,
      box.right - event.clientX < EDGE_ZONE_PX,
    )
  }

  private showArrows(left: boolean, right: boolean): void {
    this.leftArrow.classList.toggle('is-visible', left)
    this.rightArrow.classList.toggle('is-visible', right)
  }
}
