import { createElement } from './dom'

export interface MenuItem {
  label: string
  /** Absent: a group label. */
  onSelect?: () => void
  tooltip?: string
  shortcut?: string
  depth?: number
  isDanger?: boolean
}

let closeOpenMenu: (() => void) | null = null

export function closeContextMenu(): void {
  closeOpenMenu?.()
}

export function openContextMenu(
  anchor: HTMLElement | { x: number; y: number },
  items: MenuItem[],
  maxHeight?: number,
  menuBar?: { element: HTMLElement; onClose: () => void },
): void {
  closeOpenMenu?.()
  const menu = createElement('div', 'context-menu')
  menu.setAttribute('role', 'menu')

  const close = (): void => {
    window.removeEventListener('mousedown', onOutsidePress, true)
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('blur', close)
    menu.remove()
    closeOpenMenu = null
    menuBar?.onClose()
  }
  const onOutsidePress = (event: MouseEvent): void => {
    const target = event.target as Node
    if (!menu.contains(target) && !menuBar?.element.contains(target)) close()
  }
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close()
  }
  closeOpenMenu = close

  for (const item of items) {
    const { onSelect } = item
    const row = onSelect
      ? createElement('button', 'context-menu-item', item.label)
      : createElement('div', 'context-menu-label', item.label)
    if (item.depth) row.style.paddingLeft = `${10 + item.depth * 12}px`
    if (item.shortcut) row.append(createElement('span', 'context-menu-shortcut', item.shortcut))
    if (item.tooltip) row.title = item.tooltip
    row.classList.toggle('is-danger', !!item.isDanger)
    if (onSelect) {
      row.addEventListener('click', (event) => {
        event.stopPropagation()
        close()
        onSelect()
      })
    }
    menu.appendChild(row)
  }
  // edit commands act on whatever had focus
  if (menuBar) menu.addEventListener('mousedown', (event) => event.preventDefault())
  document.body.appendChild(menu)
  if (maxHeight) menu.style.maxHeight = `${maxHeight}px`

  const bounds = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : null
  const left = !bounds
    ? (anchor as { x: number }).x
    : menuBar
      ? bounds.left
      : bounds.right - menu.offsetWidth
  const top = bounds ? bounds.bottom + 4 : (anchor as { y: number }).y
  menu.style.left = `${Math.max(4, Math.min(left, window.innerWidth - menu.offsetWidth - 4))}px`
  menu.style.top = `${Math.max(4, Math.min(top, window.innerHeight - menu.offsetHeight - 4))}px`

  window.addEventListener('mousedown', onOutsidePress, true)
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('blur', close)
}
