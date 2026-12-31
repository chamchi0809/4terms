import type { CanvasStore } from './store'
import { t } from './i18n'

const KEYBOARD_STEP = 0.02

// red marker in the TOTEMui header, 5×5 px art
const KNOB_SVG =
  '<svg viewBox="0 0 20 20" shape-rendering="crispEdges" fill="currentColor" aria-hidden="true">' +
  '<path d="M9 0h2v9h9v2h-9v9h-2v-9h-9v-2h9z"/></svg>'

export function createSplitKnob(
  spaceRoot: HTMLElement,
  store: CanvasStore,
  spaceId: string,
): HTMLButtonElement {
  const knob = document.createElement('button')
  knob.className = 'split-knob'
  knob.title = t('resizeKnob')
  knob.setAttribute('aria-label', t('resizeKnob'))
  knob.innerHTML = KNOB_SVG

  knob.addEventListener('pointerdown', (start) => {
    if (start.button !== 0) return
    start.preventDefault()
    knob.setPointerCapture(start.pointerId)
    knob.classList.add('is-dragging')
    document.body.classList.add('canvas-interacting')

    const spaceBox = spaceRoot.getBoundingClientRect()
    const knobBox = knob.getBoundingClientRect()
    const grabOffsetX = start.clientX - (knobBox.left + knobBox.width / 2)
    const grabOffsetY = start.clientY - (knobBox.top + knobBox.height / 2)
    const style = getComputedStyle(spaceRoot)
    const padding = parseFloat(style.paddingLeft)
    const gap = parseFloat(style.columnGap)
    const ratio = (position: number, origin: number, size: number): number =>
      (position - origin - padding - gap / 2) / (size - padding * 2 - gap)

    const move = (event: PointerEvent): void => {
      store.setSplit(
        spaceId,
        ratio(event.clientX - grabOffsetX, spaceBox.left, spaceBox.width),
        ratio(event.clientY - grabOffsetY, spaceBox.top, spaceBox.height),
      )
    }
    const end = (): void => {
      knob.removeEventListener('pointermove', move)
      knob.classList.remove('is-dragging')
      document.body.classList.remove('canvas-interacting')
    }
    knob.addEventListener('pointermove', move)
    // also fires after pointerup and pointercancel
    knob.addEventListener('lostpointercapture', end, { once: true })
  })

  knob.addEventListener('dblclick', () => store.setSplit(spaceId, 0.5, 0.5))

  knob.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return
    const steps: Record<string, [number, number]> = {
      ArrowLeft: [-KEYBOARD_STEP, 0],
      ArrowRight: [KEYBOARD_STEP, 0],
      ArrowUp: [0, -KEYBOARD_STEP],
      ArrowDown: [0, KEYBOARD_STEP],
    }
    const step = steps[event.key]
    const space = store.getState().dock.spaces.find((candidate) => candidate.id === spaceId)
    if (!step || !space) return
    event.preventDefault()
    store.setSplit(spaceId, space.splitX + step[0], space.splitY + step[1])
  })

  return knob
}
