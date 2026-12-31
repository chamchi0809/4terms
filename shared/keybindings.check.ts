import assert from 'node:assert/strict'
import type { PanelFocus, PressedKey } from './keybindings.ts'
import { describeAccelerator, findKeybinding, letterOf } from './keybindings.ts'

const press = (key: string, code: string, ...modifiers: string[]): PressedKey => ({
  key,
  code,
  control: modifiers.includes('control'),
  meta: modifiers.includes('meta'),
  shift: modifiers.includes('shift'),
  alt: modifiers.includes('alt'),
})
const commandFor = (pressed: PressedKey, focus: PanelFocus, isMac: boolean): string | undefined =>
  findKeybinding(pressed, focus, isMac)?.command

assert.equal(commandFor(press('p', 'KeyP', 'meta'), 'terminal', true), 'quickOpen')
assert.equal(commandFor(press('P', 'KeyP', 'meta', 'shift'), 'file', true), 'commandPalette')
assert.equal(commandFor(press('p', 'KeyP', 'control'), 'terminal', false), 'quickOpen')
assert.equal(commandFor(press('P', 'KeyP', 'control', 'shift'), null, false), 'commandPalette')
// macOS Ctrl+P = previous history line in the shell
assert.equal(commandFor(press('p', 'KeyP', 'control'), 'terminal', true), undefined)
assert.equal(commandFor(press('ㅔ', 'KeyP', 'meta'), 'terminal', true), 'quickOpen')
// Dvorak: physical KeyR types 'p'
assert.equal(commandFor(press('p', 'KeyR', 'meta'), null, true), 'quickOpen')

assert.equal(commandFor(press('s', 'KeyS', 'meta'), 'file', true), 'saveFile')
assert.equal(commandFor(press('s', 'KeyS', 'control'), 'terminal', false), undefined)
assert.equal(commandFor(press('w', 'KeyW', 'control'), 'terminal', false), undefined)
assert.equal(commandFor(press('b', 'KeyB', 'control'), 'terminal', false), undefined)
assert.equal(commandFor(press('b', 'KeyB', 'control'), 'file', false), 'toggleSidebar')
assert.equal(commandFor(press('b', 'KeyB', 'meta'), 'terminal', true), 'toggleSidebar')
assert.equal(commandFor(press('F', 'KeyF', 'control', 'shift'), 'terminal', false), 'findInFiles')
assert.equal(commandFor(press('F', 'KeyF', 'meta', 'shift'), 'terminal', true), 'findInFiles')
assert.equal(commandFor(press('G', 'KeyG', 'control', 'shift'), null, true), 'showSourceControl')
assert.equal(findKeybinding(press('=', 'Equal', 'meta'), 'browser', true)?.action, 'zoom-in')
assert.equal(commandFor(press('=', 'Equal', 'meta'), 'file', true), undefined)
assert.equal(commandFor(press('F11', 'F11'), 'terminal', false), 'toggleFullScreen')
assert.equal(commandFor(press('F11', 'F11'), 'terminal', true), undefined)
assert.equal(commandFor(press('W', 'KeyW', 'control', 'shift'), 'terminal', false), 'closeWindow')

assert.equal(letterOf({ key: 'ㅍ', code: 'KeyV' }), 'V')
assert.equal(letterOf({ key: 'Process', code: 'KeyC' }), 'C')
assert.equal(letterOf({ key: 'v', code: 'KeyK' }), 'V')
assert.equal(letterOf({ key: 'Enter', code: 'Enter' }), null)

assert.equal(describeAccelerator('CmdOrCtrl+Shift+P', true), '⌘⇧P')
assert.equal(describeAccelerator('CmdOrCtrl+Shift+P', false), 'Ctrl+Shift+P')
console.log('keybindings ok')
