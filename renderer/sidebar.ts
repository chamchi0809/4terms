import { createButton, createElement } from './dom'
import { t } from './i18n'
import type { MessageKey } from './i18n'
import { icons } from './icons'

export type SidebarViewName = 'explorer' | 'sourceControl' | 'gitGraph'

export interface SidebarView {
  readonly element: HTMLElement
  readonly actions: HTMLElement[]
  onShown(): void
  focus(): void
}

const VIEW_ICONS: Record<SidebarViewName, string> = {
  explorer: icons.files,
  sourceControl: icons.gitBranch,
  gitGraph: icons.gitCommit,
}

const STORAGE_KEY = 'sidebar'
const DEFAULT_WIDTH = 240
const MIN_WIDTH = 180
const MIN_CANVAS_WIDTH = 320

interface SidebarState {
  view: SidebarViewName
  isOpen: boolean
  width: number
}

function readState(): SidebarState {
  const initial: SidebarState = { view: 'explorer', isOpen: true, width: DEFAULT_WIDTH }
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<SidebarState>
    const isKnownView = saved.view && Object.hasOwn(VIEW_ICONS, saved.view)
    return { ...initial, ...saved, view: isKnownView ? saved.view! : initial.view }
  } catch {
    return initial
  }
}

export class Sidebar {
  readonly element = createElement('aside', 'sidebar')
  private readonly buttons = {} as Record<SidebarViewName, HTMLButtonElement>
  private readonly title = createElement('span', 'sidebar-title')
  private readonly actionRow = createElement('div', 'sidebar-actions')
  private readonly body = createElement('div', 'sidebar-body')
  private readonly state = readState()

  constructor(private readonly views: Record<SidebarViewName, SidebarView>) {
    const switcher = createElement('div', 'cnode-kinds')
    switcher.setAttribute('role', 'tablist')
    for (const name of Object.keys(views) as SidebarViewName[]) {
      const button = createButton(
        'cnode-kind-btn',
        t(name satisfies MessageKey),
        () => this.show(name),
        VIEW_ICONS[name],
      )
      button.setAttribute('role', 'tab')
      this.buttons[name] = button
      switcher.appendChild(button)
      this.body.appendChild(views[name].element)
    }
    const head = createElement('div', 'sidebar-head')
    head.append(switcher, this.title, this.actionRow)
    this.element.append(head, this.body, this.createResizer())
    this.render()
  }

  get isOpen(): boolean {
    return this.state.isOpen
  }

  toggle(): void {
    this.state.isOpen = !this.state.isOpen
    this.render()
  }

  show(view: SidebarViewName): void {
    this.state.view = view
    this.state.isOpen = true
    this.render()
    this.views[view].focus()
  }

  setBadge(view: SidebarViewName, count: number): void {
    this.buttons[view].dataset.count = count > 0 ? String(Math.min(count, 99)) : ''
  }

  private render(): void {
    const { view, isOpen, width } = this.state
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state))
    this.element.hidden = !isOpen
    this.element.style.width = `${width}px`
    this.title.textContent = t(view)
    this.actionRow.replaceChildren(...this.views[view].actions)
    for (const name of Object.keys(this.views) as SidebarViewName[]) {
      this.views[name].element.hidden = name !== view
      this.buttons[name].classList.toggle('is-active', name === view)
      this.buttons[name].setAttribute('aria-selected', String(name === view))
    }
    if (isOpen) this.views[view].onShown()
  }

  private createResizer(): HTMLElement {
    const resizer = createElement('div', 'sidebar-resizer')
    resizer.title = t('sidebarResize')
    resizer.addEventListener('pointerdown', (event) => {
      resizer.setPointerCapture(event.pointerId)
      const left = this.element.getBoundingClientRect().left
      document.body.classList.add('canvas-interacting', 'is-resizing-sidebar')
      const onMove = (move: PointerEvent): void => {
        const widest = window.innerWidth - left - MIN_CANVAS_WIDTH
        this.state.width = Math.max(MIN_WIDTH, Math.min(widest, move.clientX - left))
        this.element.style.width = `${this.state.width}px`
      }
      const onEnd = (): void => {
        resizer.removeEventListener('pointermove', onMove)
        document.body.classList.remove('canvas-interacting', 'is-resizing-sidebar')
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state))
      }
      resizer.addEventListener('pointermove', onMove)
      resizer.addEventListener('lostpointercapture', onEnd, { once: true })
    })
    return resizer
  }
}

export function createOpenFolderPrompt(): HTMLElement {
  const prompt = createElement('div', 'sidebar-empty')
  prompt.append(
    createElement('span', '', t('noFolder')),
    createButton('dialog-btn dialog-btn-primary', t('openFolder'), () =>
      window.hostBridge.send({ type: 'runCommand', command: 'openFolder' }),
    ),
  )
  return prompt
}
