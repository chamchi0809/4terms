import type { NoticeAction } from '../shared/protocol'
import { createButton, createElement } from './dom'
import { t } from './i18n'
import { icons } from './icons'
import type { NoticeLevel } from './persistence'

const INFO_LIFETIME_MS = 6000
const MAX_NOTICES = 4

const list = createElement('div', 'notices')
list.setAttribute('role', 'status')
document.body.appendChild(list)

export function showNotice(level: NoticeLevel, text: string, actions: NoticeAction[] = []): void {
  const notice = createElement('div', `notice is-${level}`)
  const close = (): void => notice.remove()
  const buttons = actions.map((action) =>
    createButton('dialog-btn', action.label, () => {
      window.hostBridge.send(action.message)
      close()
    }),
  )
  notice.append(
    createElement('span', 'notice-text', text),
    ...buttons,
    createButton('notice-close', t('close'), close, icons.x),
  )
  list.appendChild(notice)
  while (list.children.length > MAX_NOTICES) list.firstElementChild?.remove()
  if (level === 'info' && actions.length === 0) setTimeout(close, INFO_LIFETIME_MS)
}
