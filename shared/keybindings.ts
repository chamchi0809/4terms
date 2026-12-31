export type PanelFocus = 'terminal' | 'note' | 'browser' | 'file' | 'window' | null

/** 'outsideTerminalUnlessMac': on Windows/Linux the Ctrl chord belongs to the shell. */
export type KeybindingScope = 'always' | 'file' | 'browser' | 'outsideTerminalUnlessMac' | 'notMac'

export interface Keybinding {
  command: string
  action?: string
  /** Electron accelerator syntax. */
  accelerator: string
  scope: KeybindingScope
}

export const KEYBINDINGS: Keybinding[] = [
  { command: 'quickOpen', accelerator: 'CmdOrCtrl+P', scope: 'always' },
  { command: 'commandPalette', accelerator: 'CmdOrCtrl+Shift+P', scope: 'always' },
  { command: 'saveFile', accelerator: 'CmdOrCtrl+S', scope: 'file' },
  { command: 'saveAllFiles', accelerator: 'CmdOrCtrl+Alt+S', scope: 'always' },
  { command: 'closeTab', accelerator: 'CmdOrCtrl+W', scope: 'file' },
  { command: 'openFolder', accelerator: 'CmdOrCtrl+O', scope: 'outsideTerminalUnlessMac' },
  { command: 'newWindow', accelerator: 'CmdOrCtrl+Shift+N', scope: 'always' },
  { command: 'toggleSidebar', accelerator: 'CmdOrCtrl+B', scope: 'outsideTerminalUnlessMac' },
  { command: 'showExplorer', accelerator: 'CmdOrCtrl+Shift+E', scope: 'always' },
  { command: 'findInFiles', accelerator: 'CmdOrCtrl+Shift+F', scope: 'always' },
  { command: 'showSourceControl', accelerator: 'Ctrl+Shift+G', scope: 'always' },
  // macOS gets these from the application menu
  { command: 'closeWindow', accelerator: 'CmdOrCtrl+Shift+W', scope: 'notMac' },
  { command: 'toggleFullScreen', accelerator: 'F11', scope: 'notMac' },
  { command: 'toggleDevTools', accelerator: 'Ctrl+Shift+I', scope: 'notMac' },
  { command: 'browserShortcut', action: 'reload', accelerator: 'CmdOrCtrl+R', scope: 'browser' },
  { command: 'browserShortcut', action: 'reload', accelerator: 'CmdOrCtrl+Shift+R', scope: 'browser' },
  { command: 'browserShortcut', action: 'location', accelerator: 'CmdOrCtrl+L', scope: 'browser' },
  { command: 'browserShortcut', action: 'zoom-in', accelerator: 'CmdOrCtrl+=', scope: 'browser' },
  { command: 'browserShortcut', action: 'zoom-out', accelerator: 'CmdOrCtrl+-', scope: 'browser' },
  { command: 'browserShortcut', action: 'zoom-reset', accelerator: 'CmdOrCtrl+0', scope: 'browser' },
  { command: 'browserShortcut', action: 'back', accelerator: 'CmdOrCtrl+[', scope: 'browser' },
  { command: 'browserShortcut', action: 'forward', accelerator: 'CmdOrCtrl+]', scope: 'browser' },
]

export interface PressedKey {
  key: string
  code: string
  control: boolean
  meta: boolean
  shift: boolean
  alt: boolean
}

const CODE_BY_SYMBOL: Record<string, string> = {
  '=': 'Equal',
  '-': 'Minus',
  '0': 'Digit0',
  '[': 'BracketLeft',
  ']': 'BracketRight',
}

function matchesAccelerator(accelerator: string, pressed: PressedKey, isMac: boolean): boolean {
  const parts = accelerator.split('+')
  const key = parts[parts.length - 1]
  const has = (modifier: string): boolean => parts.includes(modifier)
  const wantsControl = has('Ctrl') || (has('CmdOrCtrl') && !isMac)
  const wantsMeta = has('CmdOrCtrl') && isMac
  if (
    pressed.control !== wantsControl ||
    pressed.meta !== wantsMeta ||
    pressed.shift !== has('Shift') ||
    pressed.alt !== has('Alt')
  ) {
    return false
  }
  if (/^F\d+$/.test(key)) return pressed.key === key
  if (/^[A-Z]$/.test(key)) return letterOf(pressed) === key
  return pressed.code === CODE_BY_SYMBOL[key]
}

/** Upper-case letter of a chord, whatever the input language. */
export function letterOf({ key, code }: { key: string; code: string }): string | null {
  // Hangul IME: key = 'ㅔ' or 'Process', code = 'KeyP'. Dvorak: code lies, key doesn't.
  if (/^[a-z]$/i.test(key)) return key.toUpperCase()
  return /^Key([A-Z])$/.exec(code)?.[1] ?? null
}

export function findKeybinding(
  pressed: PressedKey,
  focus: PanelFocus,
  isMac: boolean,
): Keybinding | undefined {
  return KEYBINDINGS.find(({ accelerator, scope }) => {
    if (!matchesAccelerator(accelerator, pressed, isMac)) return false
    if (scope === 'always') return true
    if (scope === 'notMac') return !isMac
    if (scope === 'outsideTerminalUnlessMac') return isMac || focus !== 'terminal'
    return focus === scope
  })
}

export function describeAccelerator(accelerator: string, isMac: boolean): string {
  if (!isMac) return accelerator.replace('CmdOrCtrl', 'Ctrl')
  return accelerator
    .split('+')
    .map((part) => ({ CmdOrCtrl: '⌘', Ctrl: '⌃', Shift: '⇧', Alt: '⌥' })[part] ?? part)
    .join('')
}
