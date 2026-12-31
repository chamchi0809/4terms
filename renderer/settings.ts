/** A user-defined toolbar button that runs `command` in a terminal. */
export interface LauncherButton {
  label: string
  command: string
}

export interface CanvasSettings {
  // Launcher buttons split by config scope; the toolbar shows both.
  customLaunchersGlobal: LauncherButton[]
  customLaunchersWorkspace: LauncherButton[]
}

export const settings: CanvasSettings = {
  customLaunchersGlobal: [],
  customLaunchersWorkspace: [],
}

/** Keep only well-formed, non-empty launcher entries from user-authored config. */
function cleanLaunchers(value: unknown): LauncherButton[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (l): l is LauncherButton =>
      !!l && typeof l.label === 'string' && typeof l.command === 'string' && l.label.trim() !== '',
  )
}

export function applySettings(partial: Partial<CanvasSettings>): void {
  if ('customLaunchersGlobal' in partial) settings.customLaunchersGlobal = cleanLaunchers(partial.customLaunchersGlobal)
  if ('customLaunchersWorkspace' in partial)
    settings.customLaunchersWorkspace = cleanLaunchers(partial.customLaunchersWorkspace)
}
