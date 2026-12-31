import { createButton, createElement } from './dom'
import { t } from './i18n'

export interface ConfirmChoice<Value extends string> {
  value: Value
  label: string
  isDanger?: boolean
}

/** First choice is the default; null = cancelled. */
export function confirmDialog<Value extends string>(
  title: string,
  detail: string,
  choices: ConfirmChoice<Value>[],
  cancelLabel = t('cancel'),
): Promise<Value | null> {
  return new Promise((resolve) => {
    const previouslyFocused = document.activeElement as HTMLElement | null
    const backdrop = createElement('div', 'dialog-backdrop')
    const dialog = createElement('div', 'dialog confirm-dialog')
    dialog.setAttribute('role', 'alertdialog')
    dialog.setAttribute('aria-label', title)

    const finish = (value: Value | null): void => {
      window.removeEventListener('keydown', onKey, true)
      backdrop.remove()
      previouslyFocused?.focus()
      resolve(value)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      finish(null)
    }

    const footer = createElement('div', 'dialog-footer')
    const buttons = choices.map(({ value, label, isDanger }, index) => {
      const button = createButton(
        `dialog-btn${index === 0 ? ' dialog-btn-primary' : ''}`,
        label,
        () => finish(value),
      )
      button.classList.toggle('is-danger', !!isDanger)
      return button
    })
    footer.append(createButton('dialog-btn', cancelLabel, () => finish(null)), ...buttons.reverse())
    dialog.append(
      createElement('div', 'dialog-title', title),
      createElement('div', 'dialog-hint', detail),
      footer,
    )
    backdrop.appendChild(dialog)
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) finish(null)
    })
    document.body.appendChild(backdrop)
    window.addEventListener('keydown', onKey, true)
    buttons[buttons.length - 1].focus()
  })
}
