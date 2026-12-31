export function createElement<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  className: string,
  text = '',
): HTMLElementTagNameMap[Tag] {
  const element = document.createElement(tag)
  element.className = className
  element.textContent = text
  return element
}

export function createButton(
  className: string,
  title: string,
  onClick: (event: MouseEvent) => void,
  icon?: string,
): HTMLButtonElement {
  const button = createElement('button', className)
  button.title = title
  button.setAttribute('aria-label', title)
  if (icon) button.innerHTML = icon
  else button.textContent = title
  button.addEventListener('click', onClick)
  return button
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
