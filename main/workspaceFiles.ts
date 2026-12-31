import * as fs from 'fs'
import * as path from 'path'
import type { DirectoryEntry, FileReadResult, FileWriteResult } from '../shared/protocol'

const MAX_TEXT_BYTES = 20 * 1024 * 1024
const MAX_IMAGE_BYTES = 30 * 1024 * 1024
const MAX_WALKED_FILES = 50_000
const HIDDEN_NAMES = new Set(['.git', '.DS_Store'])
const UNWALKED_NAMES = new Set(['.git', 'node_modules', '.DS_Store', 'Library'])

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
}

export function looksBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0)
}

export class WorkspaceFiles {
  constructor(readonly folder: string | null) {}

  absolutePath(filePath: string): string {
    if (path.isAbsolute(filePath) || !this.folder) return path.resolve(filePath)
    return path.join(this.folder, filePath)
  }

  /** Workspace-relative when inside the folder, else absolute. */
  panelPath(absolutePath: string): string {
    if (!this.folder) return absolutePath
    const relative = path.relative(this.folder, absolutePath)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return absolutePath
    return relative.split(path.sep).join('/')
  }

  async readDirectory(directory: string): Promise<Omit<DirectoryEntry, 'isIgnored'>[]> {
    const absoluteDirectory = this.absolutePath(directory)
    const entries = await fs.promises.readdir(absoluteDirectory, { withFileTypes: true })
    const described = await Promise.all(
      entries
        .filter((entry) => !HIDDEN_NAMES.has(entry.name))
        .map(async (entry) => ({
          name: entry.name,
          path: directory ? `${directory}/${entry.name}` : entry.name,
          isDirectory: entry.isSymbolicLink()
            ? await fs.promises.stat(path.join(absoluteDirectory, entry.name)).then(
                (stats) => stats.isDirectory(),
                () => false,
              )
            : entry.isDirectory(),
        })),
    )
    return described.sort(
      (left, right) =>
        Number(right.isDirectory) - Number(left.isDirectory) ||
        left.name.localeCompare(right.name, undefined, { numeric: true }),
    )
  }

  async read(filePath: string): Promise<FileReadResult> {
    const absolutePath = this.absolutePath(filePath)
    try {
      const stats = await fs.promises.stat(absolutePath)
      if (!stats.isFile()) return { kind: 'error', reason: 'unreadable' }
      const imageType = IMAGE_TYPES[path.extname(absolutePath).toLowerCase()]
      if (stats.size > (imageType ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES)) {
        return { kind: 'error', reason: 'tooLarge' }
      }
      const bytes = await fs.promises.readFile(absolutePath)
      if (imageType) {
        return { kind: 'image', dataUrl: `data:${imageType};base64,${bytes.toString('base64')}` }
      }
      if (looksBinary(bytes)) return { kind: 'error', reason: 'binary' }
      try {
        const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
        return { kind: 'text', content, modifiedAt: stats.mtimeMs, isReadOnly: false }
      } catch {
        // not UTF-8: saving would rewrite undecodable bytes as U+FFFD
        const content = bytes.toString('latin1')
        return { kind: 'text', content, modifiedAt: stats.mtimeMs, isReadOnly: true }
      }
    } catch (error) {
      const isMissing = (error as NodeJS.ErrnoException).code === 'ENOENT'
      return { kind: 'error', reason: isMissing ? 'missing' : 'unreadable' }
    }
  }

  async write(
    filePath: string,
    content: string,
    expectedModifiedAt: number | null,
  ): Promise<FileWriteResult> {
    const absolutePath = this.absolutePath(filePath)
    if (expectedModifiedAt !== null) {
      const stats = await fs.promises.stat(absolutePath).catch(() => null)
      if (stats && stats.mtimeMs !== expectedModifiedAt) return { kind: 'conflict' }
    }
    await fs.promises.mkdir(path.dirname(absolutePath), { recursive: true })
    await fs.promises.writeFile(absolutePath, content)
    return { kind: 'saved', modifiedAt: (await fs.promises.stat(absolutePath)).mtimeMs }
  }

  async create(filePath: string, isDirectory: boolean): Promise<void> {
    const absolutePath = this.absolutePath(filePath)
    if (isDirectory) {
      await fs.promises.mkdir(path.dirname(absolutePath), { recursive: true })
      await fs.promises.mkdir(absolutePath)
      return
    }
    await fs.promises.mkdir(path.dirname(absolutePath), { recursive: true })
    await fs.promises.writeFile(absolutePath, '', { flag: 'wx' })
  }

  async rename(fromPath: string, toPath: string): Promise<void> {
    const from = this.absolutePath(fromPath)
    const to = this.absolutePath(toPath)
    const [fromStats, toStats] = await Promise.all([
      fs.promises.stat(from),
      fs.promises.stat(to).catch(() => null),
    ])
    // same inode = case-only rename on a case-insensitive disk
    if (toStats && toStats.ino !== fromStats.ino) throw new Error(`${toPath} already exists`)
    await fs.promises.mkdir(path.dirname(to), { recursive: true })
    await fs.promises.rename(from, to)
  }

  async walk(): Promise<string[]> {
    if (!this.folder) return []
    const files: string[] = []
    const pending = ['']
    while (pending.length > 0 && files.length < MAX_WALKED_FILES) {
      const directory = pending.shift() as string
      const entries = await fs.promises
        .readdir(this.absolutePath(directory), { withFileTypes: true })
        .catch(() => [])
      for (const entry of entries) {
        if (UNWALKED_NAMES.has(entry.name)) continue
        const entryPath = directory ? `${directory}/${entry.name}` : entry.name
        if (entry.isDirectory()) pending.push(entryPath)
        else files.push(entryPath)
      }
    }
    return files
  }
}

export interface WorkspaceChange {
  /** Workspace-relative; null = too many to list. */
  paths: string[] | null
}

const CHANGE_DEBOUNCE_MS = 150
const MAX_LISTED_CHANGES = 300
const GIT_STATE_PATH = /^(HEAD|index|packed-refs|MERGE_HEAD|CHERRY_PICK_HEAD|rebase-merge|rebase-apply|refs\/.*)$/

export class WorkspaceWatcher {
  private readonly watchers: fs.FSWatcher[] = []
  private readonly externalFiles = new Set<string>()
  private readonly changedPaths = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly onChange: (change: WorkspaceChange) => void) {}

  watchFolder(folder: string): void {
    this.watch(folder, (changedPath) => {
      if (/(^|\/)\.git\//.test(changedPath)) {
        const inside = changedPath.replace(/^.*?\.git\//, '')
        return GIT_STATE_PATH.test(inside) && !inside.endsWith('.lock')
      }
      return !/(^|\/)node_modules\//.test(changedPath) && !changedPath.endsWith('.DS_Store')
    })
  }

  watchGitDirectory(gitDirectory: string): void {
    this.watch(gitDirectory, (changedPath) => GIT_STATE_PATH.test(changedPath), '.git/')
  }

  watchExternalFile(absolutePath: string): void {
    if (this.externalFiles.has(absolutePath)) return
    this.externalFiles.add(absolutePath)
    fs.watchFile(absolutePath, { interval: 1000 }, () => this.record(absolutePath))
  }

  private watch(directory: string, isRelevant: (path: string) => boolean, prefix = ''): void {
    try {
      const watcher = fs.watch(directory, { recursive: true }, (_event, fileName) => {
        const changedPath = fileName?.split(path.sep).join('/')
        if (changedPath && isRelevant(changedPath)) this.record(prefix + changedPath)
      })
      watcher.on('error', () => watcher.close())
      this.watchers.push(watcher)
    } catch {
      // inotify limit, network mount: refresh-on-focus still covers it
    }
  }

  private record(changedPath: string): void {
    this.changedPaths.add(changedPath)
    this.timer ??= setTimeout(() => {
      this.timer = null
      const paths = [...this.changedPaths]
      this.changedPaths.clear()
      this.onChange({ paths: paths.length > MAX_LISTED_CHANGES ? null : paths })
    }, CHANGE_DEBOUNCE_MS)
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    for (const watcher of this.watchers) watcher.close()
    for (const file of this.externalFiles) fs.unwatchFile(file)
  }
}
