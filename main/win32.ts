import * as path from 'path'

export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface Placement {
  length: number
  flags: number
  showCmd: number
  minPosition: { x: number; y: number }
  maxPosition: { x: number; y: number }
  normalPosition: Rect
}

export const GWL_STYLE = -16
const GWL_EXSTYLE = -20
export const WS_CAPTION = 0x00c00000
export const WS_THICKFRAME = 0x00040000
const WS_EX_TOOLWINDOW = 0x00000080
const GW_OWNER = 4
const GA_ROOTOWNER = 3
const DWMWA_EXTENDED_FRAME_BOUNDS = 9
const DWMWA_CLOAKED = 14
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
const VK_LBUTTON = 1

export const SWP_NOSIZE = 0x0001
export const SWP_NOMOVE = 0x0002
export const SWP_NOZORDER = 0x0004
export const SWP_NOACTIVATE = 0x0010
export const SWP_FRAMECHANGED = 0x0020
export const SWP_NOOWNERZORDER = 0x0200
export const SWP_ASYNCWINDOWPOS = 0x4000

export const SW_SHOWNOACTIVATE = 4
export const SW_SHOWMINNOACTIVE = 7
export const SW_RESTORE = 9
export const WPF_ASYNCWINDOWPLACEMENT = 4

/** Window handles are plain numbers: only their low 32 bits are significant. */
function loadWin32() {
  // required here: other platforms never load it
  const koffi = require('koffi') as typeof import('koffi')
  const user32 = koffi.load('user32.dll')
  const kernel32 = koffi.load('kernel32.dll')
  const dwmapi = koffi.load('dwmapi.dll')

  const point = koffi.struct({ x: 'int32', y: 'int32' })
  const rect = koffi.struct({ left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' })
  const placement = koffi.struct({
    length: 'uint32',
    flags: 'uint32',
    showCmd: 'uint32',
    minPosition: point,
    maxPosition: point,
    normalPosition: rect,
  })
  const enumProc = koffi.proto('bool __stdcall EnumWindowsProc(intptr hwnd, intptr parameter)')
  const outRect = koffi.out(koffi.pointer(rect))
  const outUint = koffi.out(koffi.pointer('uint32'))

  const enumWindows = user32.func('__stdcall', 'EnumWindows', 'bool', [
    koffi.pointer(enumProc),
    'intptr',
  ])
  const getWindowText = user32.func('__stdcall', 'GetWindowTextW', 'int', ['intptr', 'void *', 'int'])
  const getWindowThreadProcessId = user32.func('__stdcall', 'GetWindowThreadProcessId', 'uint32', [
    'intptr',
    outUint,
  ])
  const getWindowRect = user32.func('__stdcall', 'GetWindowRect', 'bool', ['intptr', outRect])
  const getWindowPlacement = user32.func('__stdcall', 'GetWindowPlacement', 'bool', [
    'intptr',
    koffi.inout(koffi.pointer(placement)),
  ])
  const setWindowPlacement = user32.func('__stdcall', 'SetWindowPlacement', 'bool', [
    'intptr',
    koffi.pointer(placement),
  ])
  const dwmRect = dwmapi.func('__stdcall', 'DwmGetWindowAttribute', 'int32', [
    'intptr',
    'uint32',
    outRect,
    'uint32',
  ])
  const dwmUint = dwmapi.func('__stdcall', 'DwmGetWindowAttribute', 'int32', [
    'intptr',
    'uint32',
    outUint,
    'uint32',
  ])
  const getWindow = user32.func('intptr __stdcall GetWindow(intptr hwnd, uint32 command)')
  const getAncestor = user32.func('intptr __stdcall GetAncestor(intptr hwnd, uint32 flags)')
  const getAsyncKeyState = user32.func('int16 __stdcall GetAsyncKeyState(int key)')
  const openProcess = kernel32.func(
    'intptr __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)',
  )
  const closeHandle = kernel32.func('bool __stdcall CloseHandle(intptr handle)')
  const queryImageName = kernel32.func('__stdcall', 'QueryFullProcessImageNameW', 'bool', [
    'intptr',
    'uint32',
    'void *',
    koffi.inout(koffi.pointer('uint32')),
  ])

  const getStyle = user32.func(
    'intptr __stdcall GetWindowLongPtrW(intptr hwnd, int index)',
  ) as unknown as (handle: number, index: number) => number
  const isWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr hwnd)')

  const processIdOf = (handle: number): number => {
    const pid = [0]
    getWindowThreadProcessId(handle, pid)
    return pid[0]
  }
  const titleOf = (handle: number): string => {
    const buffer = Buffer.alloc(1024)
    const length = getWindowText(handle, buffer, buffer.length / 2) as number
    return buffer.toString('utf16le', 0, length * 2)
  }
  const isCloaked = (handle: number): boolean => {
    const cloaked = [0]
    return dwmUint(handle, DWMWA_CLOAKED, cloaked, 4) === 0 && cloaked[0] !== 0
  }

  return {
    getStyle,
    titleOf,
    setStyle: user32.func(
      'intptr __stdcall SetWindowLongPtrW(intptr hwnd, int index, intptr value)',
    ) as unknown as (handle: number, index: number, value: number) => number,
    setPosition: user32.func(
      'bool __stdcall SetWindowPos(intptr hwnd, intptr after, int x, int y, int width, int height, uint32 flags)',
    ) as unknown as (
      handle: number,
      after: number,
      x: number,
      y: number,
      width: number,
      height: number,
      flags: number,
    ) => boolean,
    showAsync: user32.func(
      'bool __stdcall ShowWindowAsync(intptr hwnd, int command)',
    ) as unknown as (handle: number, command: number) => boolean,
    activate: user32.func('bool __stdcall SetForegroundWindow(intptr hwnd)') as unknown as (
      handle: number,
    ) => boolean,
    foreground: user32.func('intptr __stdcall GetForegroundWindow()') as unknown as () => number,
    exists: user32.func('bool __stdcall IsWindow(intptr hwnd)') as unknown as (
      handle: number,
    ) => boolean,
    isMinimized: user32.func('bool __stdcall IsIconic(intptr hwnd)') as unknown as (
      handle: number,
    ) => boolean,
    isMaximized: user32.func('bool __stdcall IsZoomed(intptr hwnd)') as unknown as (
      handle: number,
    ) => boolean,
    isHung: user32.func('bool __stdcall IsHungAppWindow(intptr hwnd)') as unknown as (
      handle: number,
    ) => boolean,
    isMouseDown: (): boolean => ((getAsyncKeyState(VK_LBUTTON) as number) & 0x8000) !== 0,
    /** Follows a dialog to the main window that owns it. */
    rootOwner: (handle: number): number => getAncestor(handle, GA_ROOTOWNER) as number,

    rectOf(handle: number): Rect | null {
      const result = {} as Rect
      return getWindowRect(handle, result) ? result : null
    },
    /** What is actually drawn, without the invisible resize borders. */
    frameOf(handle: number): Rect | null {
      const result = {} as Rect
      return dwmRect(handle, DWMWA_EXTENDED_FRAME_BOUNDS, result, 16) === 0 ? result : null
    },
    placementOf(handle: number): Placement | null {
      const result = { length: koffi.sizeof(placement) } as Placement
      return getWindowPlacement(handle, result) ? result : null
    },
    setPlacement: (handle: number, value: Placement): boolean =>
      setWindowPlacement(handle, value) as boolean,

    /** Windows a user would find in the taskbar. */
    listApplicationWindows(): { handle: number; title: string; processId: number }[] {
      const handles: number[] = []
      enumWindows((handle: number) => {
        handles.push(handle)
        return true
      }, 0)
      return handles
        .filter(
          (handle) =>
            isWindowVisible(handle) &&
            getWindow(handle, GW_OWNER) === 0 &&
            !(getStyle(handle, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) &&
            !isCloaked(handle),
        )
        .map((handle) => ({ handle, title: titleOf(handle), processId: processIdOf(handle) }))
        .filter(({ title }) => title !== '' && title !== 'Program Manager')
    },

    processName(processId: number): string {
      const process = openProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId) as number
      if (!process) return ''
      const buffer = Buffer.alloc(2048)
      const length = [buffer.length / 2]
      const isRead = queryImageName(process, 0, buffer, length)
      closeHandle(process)
      return isRead ? path.win32.basename(buffer.toString('utf16le', 0, length[0] * 2), '.exe') : ''
    },
  }
}

export type Win32 = ReturnType<typeof loadWin32>

let loaded: Win32 | null = null

export function win32(): Win32 {
  if (process.platform !== 'win32') throw new Error('Window panels need Windows')
  loaded ??= loadWin32()
  return loaded
}
