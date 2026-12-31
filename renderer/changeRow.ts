import type { GitChange } from '../shared/protocol'
import { createElement } from './dom'
import { createFileIcon } from './fileIcons'
import { fileBaseName } from './types'

export function createChangeRow(change: GitChange, actions: HTMLElement[] = []): HTMLElement {
  const row = createElement('div', 'change-row')
  row.dataset.change = change.code
  row.title = change.originalPath ? `${change.originalPath} → ${change.path}` : change.path
  row.tabIndex = 0
  const name = fileBaseName(change.path)
  const actionGroup = createElement('span', 'change-actions')
  actionGroup.append(...actions)
  row.append(
    createFileIcon(name),
    createElement('span', 'change-name', name),
    createElement('span', 'change-directory', change.path.slice(0, -name.length - 1)),
    actionGroup,
    createElement('span', 'change-code', change.code === '?' ? 'U' : change.code),
  )
  return row
}

export function onActivate(row: HTMLElement, activate: (isPreview: boolean) => void): void {
  row.addEventListener('click', (event) => {
    if (!(event.target as HTMLElement).closest('.change-actions')) activate(event.detail < 2)
  })
  row.addEventListener('keydown', (event) => {
    if (event.target !== row || event.key !== 'Enter') return
    event.preventDefault()
    activate(false)
  })
}
