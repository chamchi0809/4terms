import { createHash } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'

export interface Launcher {
  label: string
  command: string
}

export interface GlobalSettings {
  customLaunchers: Launcher[]
  agentNotifications: boolean
  recentFolders: string[]
  openFolders: (string | null)[]
  windowBounds?: { x: number; y: number; width: number; height: number }
}

export interface WorkspaceState {
  folder: string | null
  document: unknown
  customLaunchers: Launcher[]
}

function readJson<Shape extends object>(filePath: string, defaults: Shape): Shape {
  try {
    return { ...defaults, ...JSON.parse(fs.readFileSync(filePath, 'utf8')) }
  } catch {
    return defaults
  }
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  // rename is atomic; a crash mid-write keeps the previous file
  const temporaryPath = `${filePath}.${process.pid}.tmp`
  fs.writeFileSync(temporaryPath, JSON.stringify(value, null, 2))
  fs.renameSync(temporaryPath, filePath)
}

export class Storage {
  private readonly settingsPath: string
  readonly settings: GlobalSettings

  constructor(private readonly directory: string) {
    this.settingsPath = path.join(directory, 'settings.json')
    this.settings = readJson<GlobalSettings>(this.settingsPath, {
      customLaunchers: [],
      agentNotifications: true,
      recentFolders: [],
      openFolders: [],
    })
  }

  updateSettings(patch: Partial<GlobalSettings>): void {
    Object.assign(this.settings, patch)
    writeJson(this.settingsPath, this.settings)
  }

  private workspacePath(folder: string | null): string {
    const name = folder ? createHash('sha256').update(folder).digest('hex').slice(0, 32) : 'no-folder'
    return path.join(this.directory, 'workspaces', `${name}.json`)
  }

  readWorkspace(folder: string | null): WorkspaceState {
    return readJson<WorkspaceState>(this.workspacePath(folder), {
      folder,
      document: null,
      customLaunchers: [],
    })
  }

  updateWorkspace(folder: string | null, patch: Partial<WorkspaceState>): void {
    writeJson(this.workspacePath(folder), { ...this.readWorkspace(folder), ...patch, folder })
  }
}
