import { spawn } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { app } from 'electron'
import type { UpdateState } from '../shared/protocol'
import { isNewerVersion } from './version'

const PACKAGE_NAME = '@chamchi0809/4terms'
const FIRST_CHECK_MS = 10_000
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
const VIEW_TIMEOUT_MS = 60_000
const INSTALL_TIMEOUT_MS = 20 * 60 * 1000

export type CheckResult = 'unsupported' | 'busy' | 'current' | 'ready'

function run(command: string, args: string[], cwd: string, timeout: number): Promise<string> {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  // npm is npm.cmd on Windows, which only starts through a shell
  const isWindows = process.platform === 'win32'
  const child = isWindows
    ? spawn([command, ...args.map((argument) => `"${argument}"`)].join(' '), {
        cwd, env, timeout, shell: true, windowsHide: true,
      })
    : spawn(command, args, { cwd, env, timeout })
  return new Promise((resolve, reject) => {
    let output = ''
    let errors = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (errors += chunk))
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve(output.trim())
      else reject(new Error(errors.trim().slice(-500) || `${command}: exit code ${code}`))
    })
  })
}

/**
 * Updates a global npm install. The new version is installed next to the running one,
 * which Windows keeps locked, and bin/applyUpdate.js swaps the two after the app quits.
 */
export class Updater {
  state: UpdateState = { kind: 'idle' }
  private readonly root = path.join(__dirname, '..')
  // same volume as the install, so the swap is a rename
  private readonly staging = path.join(this.root, '..', '.4terms-update')
  private readonly isSupported =
    this.root.endsWith(path.join('node_modules', PACKAGE_NAME)) &&
    // hoisted dependencies (npx, a local install) would not move with the package
    fs.existsSync(path.join(this.root, 'node_modules/electron')) &&
    fs.existsSync(path.join(this.root, 'node_modules/node-pty'))
  private isBusy = false
  private shouldRelaunch = false

  constructor(private readonly onChange: () => void) {}

  start(): void {
    if (!this.isSupported) return
    // started from a shortcut, the working directory is inside the install; programs
    // opened from here would inherit it and block the swap
    process.chdir(os.homedir())
    const staged = this.stagedVersion()
    if (staged) this.setState({ kind: 'ready', version: staged })
    const check = (): void => void this.check().catch(() => {})
    setTimeout(check, FIRST_CHECK_MS)
    setInterval(check, CHECK_INTERVAL_MS)
  }

  async check(): Promise<CheckResult> {
    if (!this.isSupported) return 'unsupported'
    if (this.isBusy) return 'busy'
    this.isBusy = true
    try {
      const version = await run(
        'npm', ['view', `${PACKAGE_NAME}@latest`, 'version'], os.homedir(), VIEW_TIMEOUT_MS,
      )
      const staged = this.stagedVersion()
      if (!isNewerVersion(version, staged ?? app.getVersion())) return staged ? 'ready' : 'current'
      this.setState({ kind: 'downloading', version })
      try {
        await this.stage(version)
      } catch (error) {
        this.setState({ kind: 'failed', version })
        throw error
      }
      this.setState({ kind: 'ready', version })
      return 'ready'
    } finally {
      this.isBusy = false
    }
  }

  requestRelaunch(): void {
    this.shouldRelaunch = this.state.kind === 'ready'
  }

  cancelRelaunch(): void {
    this.shouldRelaunch = false
  }

  /** Last thing before the process ends. */
  applyOnQuit(): void {
    if (!this.isSupported || !this.stagedVersion()) return
    const script = path.join(this.staging, 'applyUpdate.js')
    fs.copyFileSync(path.join(this.root, 'bin/applyUpdate.js'), script)
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    spawn(
      'node',
      [
        script,
        String(process.pid),
        this.root,
        this.stagedPackage(),
        path.join(app.getPath('userData'), 'update.log'),
        ...(this.shouldRelaunch ? ['--relaunch'] : []),
      ],
      { cwd: os.homedir(), env, detached: true, stdio: 'ignore', windowsHide: true },
    )
      .on('error', () => {})
      .unref()
  }

  private async stage(version: string): Promise<void> {
    await fs.promises.rm(this.staging, { recursive: true, force: true, maxRetries: 3 })
    await fs.promises.mkdir(this.staging)
    await run(
      'npm',
      [
        'install', '--global', '--prefix', this.staging, '--no-audit', '--no-fund',
        `${PACKAGE_NAME}@${version}`,
      ],
      this.staging,
      INSTALL_TIMEOUT_MS,
    )
    // downloads Electron and creates 4terms.exe
    const command = path.join(this.stagedPackage(), 'bin/4t.js')
    await run('node', [command, '--prepare'], this.staging, INSTALL_TIMEOUT_MS)
    // written last: marks the staged install as complete
    await fs.promises.writeFile(this.readyFile(), version)
  }

  private stagedVersion(): string | null {
    try {
      const version = fs.readFileSync(this.readyFile(), 'utf8')
      const isUsable =
        fs.existsSync(path.join(this.stagedPackage(), 'package.json')) &&
        isNewerVersion(version, app.getVersion())
      return isUsable ? version : null
    } catch {
      return null
    }
  }

  private readyFile(): string {
    return path.join(this.staging, 'ready')
  }

  private stagedPackage(): string {
    const library = process.platform === 'win32' ? '' : 'lib'
    return path.join(this.staging, library, 'node_modules', PACKAGE_NAME)
  }

  private setState(state: UpdateState): void {
    this.state = state
    this.onChange()
  }
}
