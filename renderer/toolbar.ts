import type { CanvasStore } from './store'
import type { SpaceManager } from './spaces'
import type { CanvasNodeState, TerminalAgentState } from './types'
import { AGENT_ACTIVITY_META, AGENT_DISPLAY_NAMES, visiblePanels } from './types'
import { NODE_KIND_LABEL } from './nodeView'
import { icons, nodeKindIcons } from './icons'
import { t } from './i18n'

export interface ToolbarHooks {
  menuBar?: HTMLElement
  updateButton?: HTMLElement
  onOpenPortKiller?: () => void
  onToggleActions?: (anchor: HTMLElement) => void
}

// = .space-preview-stage width in canvas.css
const PREVIEW_WIDTH = 240

export class CanvasToolbar {
  private root: HTMLDivElement
  private unsubscribe: () => void
  private spaceDots: HTMLDivElement
  private layoutBtn: HTMLButtonElement
  private spacePrevBtn!: HTMLButtonElement
  private spaceNextBtn!: HTMLButtonElement
  // reorder rebuilds pills, trailing click may never arrive; timestamp instead of a flag
  private dragEndedAt = 0
  private spaceAwaitingDelete: string | null = null

  constructor(
    parent: HTMLElement,
    private store: CanvasStore,
    private spaces: SpaceManager,
    private hooks: ToolbarHooks = {},
  ) {
    this.root = document.createElement('div')
    this.root.className = 'toolbar'

    const portKillerBtn = this.button('Ports', icons.plugConnectedX, t('portKillerOpen'), () => {
      this.hooks.onOpenPortKiller?.()
    })

    const actionsBtn = this.button('Actions', icons.brandGithub, t('actionsOpenPanel'), () => {
      this.hooks.onToggleActions?.(actionsBtn)
    })

    this.layoutBtn = this.button('Layout', icons.square, t('showSinglePanel'), () =>
      this.store.toggleSinglePanel(),
    )
    this.spacePrevBtn = this.button('SpacePrev', icons.chevronLeft, t('spacePrev'), () =>
      this.spaces.stepOrAdd('left'),
    )
    this.spaceDots = document.createElement('div')
    this.spaceDots.className = 'space-dots'
    this.spaceNextBtn = this.button('SpaceNext', icons.chevronRight, t('spaceNext'), () =>
      this.spaces.stepOrAdd('right'),
    )

    if (hooks.menuBar) this.root.append(hooks.menuBar)
    this.root.append(
      portKillerBtn,
      actionsBtn,
      this.sep(),
      this.layoutBtn,
      this.spacePrevBtn,
      this.spaceDots,
      this.spaceNextBtn,
    )
    if (hooks.updateButton) this.root.append(hooks.updateButton)
    parent.prepend(this.root)

    this.syncSpaces()
    this.unsubscribe = store.subscribe((next, prev) => {
      if (next.dock !== prev.dock || next.nodes !== prev.nodes || next.agents !== prev.agents) {
        this.syncSpaces()
      }
    })
  }

  syncSpaces(): void {
    const count = this.spaces.spaceCount
    const active = this.spaces.activeIndex
    const state = this.store.getState()
    const isSingle = state.dock.spaces[active]?.singlePanel !== undefined
    this.setButton(
      this.layoutBtn,
      isSingle ? icons.layoutGrid : icons.square,
      t(isSingle ? 'showFourPanels' : 'showSinglePanel'),
    )
    this.swapArrow(this.spacePrevBtn, active === 0, icons.chevronLeft, t('spacePrev'))
    this.swapArrow(this.spaceNextBtn, active === count - 1, icons.chevronRight, t('spaceNext'))
    this.spaceDots.replaceChildren(
      ...Array.from({ length: count }, (_, i) => {
        const dot = document.createElement('button')
        dot.className = 'space-dot'
        dot.classList.toggle('is-active', i === active)
        dot.setAttribute('aria-label', t('spaceLabel', i + 1))
        const panels = document.createElement('span')
        panels.className = 'space-dot-panels'
        const space = state.dock.spaces[i]
        const visible = visiblePanels(space)
        for (const id of space.panels) {
          const node = state.nodes[id]
          const isHidden = !visible.includes(id)
          // a hidden agent may still be waiting for the user
          if (!node || (isHidden && !state.agents[id]?.agent)) continue
          const icon = this.panelIcon(node, state.agents[id])
          icon.classList.toggle('is-hidden', isHidden)
          panels.appendChild(icon)
        }
        const preview = document.createElement('div')
        preview.className = 'space-preview'
        dot.append(panels, preview)
        dot.addEventListener('mouseenter', () => this.renderPreview(preview, i))
        dot.addEventListener('click', () => {
          if (performance.now() - this.dragEndedAt > 250) this.store.setActiveSpace(i)
        })
        dot.addEventListener('mousedown', (e) => e.stopPropagation())
        dot.addEventListener('pointerdown', (e) => {
          if (e.button === 0 && count > 1 && e.target === dot) this.beginReorder(dot, i, e)
        })

        if (count > 1) {
          dot.classList.add('has-delete')
          const del = document.createElement('span')
          del.className = 'space-dot-del'
          const spaceId = space.id
          const isArmed = this.spaceAwaitingDelete === spaceId
          dot.classList.toggle('is-delete-armed', isArmed)
          del.textContent = isArmed ? '?' : '×'
          del.title = t(isArmed ? 'spaceDeleteConfirm' : 'spaceDelete')
          del.addEventListener('click', (e) => {
            e.stopPropagation()
            this.spaceAwaitingDelete = isArmed ? null : spaceId
            if (isArmed) this.store.removeSpace(i)
            else this.syncSpaces()
          })
          if (isArmed) {
            dot.addEventListener('mouseleave', () => {
              this.spaceAwaitingDelete = null
              this.syncSpaces()
            })
          }
          dot.appendChild(del)
        }
        return dot
      }),
    )
  }

  private panelIcon(
    node: CanvasNodeState,
    rec: TerminalAgentState | undefined,
  ): HTMLSpanElement {
    const item = document.createElement('span')
    item.className = 'space-dot-panel'
    item.title = t(NODE_KIND_LABEL[node.kind])

    if (node.kind !== 'terminal' || !rec?.agent) {
      item.innerHTML = nodeKindIcons[node.kind]
      return item
    }

    const meta = AGENT_ACTIVITY_META[rec.activity]
    item.style.setProperty('--agent-color', meta.color)
    item.title = `${AGENT_DISPLAY_NAMES[rec.agent]} — ${meta.label}`
    const runner = document.createElement('span')
    runner.className = `cnode-agent-runner runner-${meta.runner}`
    item.appendChild(runner)
    return item
  }

  private swapArrow(btn: HTMLButtonElement, atEnd: boolean, arrow: string, title: string): void {
    this.setButton(btn, atEnd ? icons.plus : arrow, atEnd ? t('spaceNew') : title)
  }

  private setButton(btn: HTMLButtonElement, icon: string, title: string): void {
    btn.innerHTML = icon
    btn.dataset.tooltip = title
    btn.setAttribute('aria-label', title)
  }

  // HTML5 dnd gave only a ghost image
  private beginReorder(dot: HTMLElement, from: number, start: PointerEvent): void {
    const dots = this.spaceDots
    const rects = Array.from(dots.children).map((p) => p.getBoundingClientRect())
    const marker = document.createElement('div')
    marker.className = 'space-drop-marker'
    let slot = from
    let lifted = false

    const move = (e: PointerEvent): void => {
      const dx = e.clientX - start.clientX
      if (!lifted) {
        if (Math.abs(dx) < 4) return
        lifted = true
        dots.classList.add('is-reordering')
        dot.classList.add('is-dragging')
        dots.appendChild(marker)
      }
      dot.style.transform = `translateX(${dx}px)`
      slot = rects.filter((r) => e.clientX > r.left + r.width / 2).length
      const edge = slot < rects.length ? rects[slot].left : rects[rects.length - 1].right
      marker.style.left = `${edge - dots.getBoundingClientRect().left}px`
    }

    const end = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      dot.style.transform = ''
      dot.classList.remove('is-dragging')
      dots.classList.remove('is-reordering')
      marker.remove()
      if (!lifted) return
      this.dragEndedAt = performance.now()
      this.store.moveSpace(from, slot > from ? slot - 1 : slot)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  private renderPreview(host: HTMLDivElement, index: number): void {
    const caption = document.createElement('div')
    caption.className = 'space-preview-caption'
    caption.textContent = t('spaceLabel', index + 1)

    const stage = document.createElement('div')
    stage.className = 'space-preview-stage'
    const shot = this.spaces.snapshotOf(index, PREVIEW_WIDTH)
    if (shot) {
      stage.style.height = `${Math.round(shot.height)}px`
      stage.appendChild(shot.el)
    } else {
      stage.style.height = `${Math.round(PREVIEW_WIDTH * 0.62)}px`
      stage.dataset.empty = t('spaceEmpty')
    }
    host.replaceChildren(caption, stage)
  }

  private button(
    key: string,
    label: string,
    title: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const b = document.createElement('button')
    b.className = 'toolbar-btn'
    b.dataset.key = key
    if (label.startsWith('<svg')) b.innerHTML = label
    else b.textContent = label
    b.dataset.tooltip = title
    b.setAttribute('aria-label', title)
    b.addEventListener('click', (e) => {
      e.stopPropagation()
      onClick()
    })
    b.addEventListener('mousedown', (e) => e.stopPropagation())
    return b
  }

  private sep(): HTMLSpanElement {
    const s = document.createElement('span')
    s.className = 'toolbar-sep'
    return s
  }

  destroy(): void {
    this.unsubscribe()
    this.root.remove()
  }
}
