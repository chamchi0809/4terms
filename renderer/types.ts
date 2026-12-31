export type NodeKind = 'terminal' | 'note' | 'browser' | 'file' | 'window'

export const NODE_KINDS: NodeKind[] = ['terminal', 'note', 'browser', 'file', 'window']

export type CanvasNodeId = string

/** Fields of kinds other than the current one are kept, so switching back restores them. */
export interface CanvasNodeState {
  id: CanvasNodeId
  kind: NodeKind
  text?: string
  /** Active tab: a workspace-relative path, absolute outside the workspace, or encodeDiffTab(). */
  filePath?: string
  openFiles?: string[]
  previewFile?: string
  url?: string
  browserZoom?: number
  /** Absolute or workspace-relative; defaults to the workspace root on the host. */
  cwd?: string
  /** Agent launcher commands only: replaying arbitrary shell history on startup is unsafe. */
  lastCommand?: string
}

// ---- Coding-agent status (terminal nodes) ------------------------------------

/** Coding-agent CLIs recognized inside a terminal's PTY process tree. */
export type AgentKind = 'claude' | 'codex' | 'opencode' | 'pi'

/** What the agent is doing, derived from its TUI screen contents. */
export type AgentActivity = 'idle' | 'working' | 'waiting'

/** Ephemeral per-terminal agent state — runtime only, never persisted. */
export interface TerminalAgentState {
  agent: AgentKind | null
  activity: AgentActivity
  /** Last OSC 0/2 title from the PTY, state prefixes already stripped — agents
   * publish their session title here (see cleanAgentTitle). */
  oscTitle?: string
  oscTitleAt?: number
  /** When the current agent was first detected (epoch ms). */
  agentSince?: number
}

// ---- Agent title signals ------------------------------------------------------
// Both agent TUIs encode their state into the OSC 0 terminal title, which makes
// the title a structured signal rather than a guess (verified against Claude
// Code 2.1.162's bundle and openai/codex's status_surfaces.rs):
//  - Claude Code:  "⠂ <topic>" / "⠐ <topic>" while a task runs (frames swap
//    ~960ms), "✳ <topic>" otherwise. Waiting-for-permission is NOT title-coded —
//    that still needs the screen-scan fallback.
//  - Codex:        "⠋ <project>" (10 braille frames, 100ms) while working,
//    "[ ! ] Action Required | <project>" (blinking "[ . ]") while blocked on
//    user input, and the bare "<project>" when idle.
//  - opencode:     does NOT title-code state (its TUI footer uses a "blocks"
//    spinner, not braille) — relies entirely on the screen-scan fallback.
//  - Pi:           only title-codes when the user enables its `titlebar-spinner`
//    extension ("⠋ π - <session> - <cwd>", caught by TITLE_WORKING_RE); the
//    default build relies on the screen-scan ("(<key> to cancel)" hint).

/** Leading braille spinner frame — either agent is actively working. */
const TITLE_WORKING_RE = /^[⠀-⣿]\s/
/** Codex's blocked-on-input title ("[ ! ] Action Required | project"). */
const TITLE_WAITING_RE = /^\[\s*[!.]\s*\]\s*action required\s*(\|\s*)?/i

/** Read the activity state an agent encoded into its OSC title, if any. */
export function classifyAgentTitle(raw: string): 'working' | 'waiting' | null {
  const s = raw.trimStart()
  if (TITLE_WORKING_RE.test(s)) return 'working'
  if (TITLE_WAITING_RE.test(s)) return 'waiting'
  return null
}

/** Strip the per-state prefixes off an OSC title, leaving the session/topic
 * text. The result is stable across spinner frames (Codex rewrites the title
 * every 100ms while working), so storing the cleaned title dedupes upstream. */
export function cleanAgentTitle(raw: string): string {
  return raw
    .replace(TITLE_WAITING_RE, '')
    .replace(/^[\s⠀-⣿✳✶✻✽·∗*]+/, '')
    .trim()
}

export const AGENT_DISPLAY_NAMES: Record<AgentKind, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'opencode',
  pi: 'Pi',
}

/** Per-activity accent color, RunCat365 runner sprite (media/runners/), and the
 *  short English badge label (matches Claude Code's own status wording):
 *  idle → horse, working → cat, waiting → parrot. */
export const AGENT_ACTIVITY_META: Record<
  AgentActivity,
  { color: string; runner: 'cat' | 'horse' | 'parrot'; label: string }
> = {
  idle: { color: '#7aa8ff', runner: 'horse', label: 'Idle' },
  working: { color: '#3ee0a8', runner: 'cat', label: 'Working…' },
  waiting: { color: '#f08ccc', runner: 'parrot', label: 'Waiting' },
}

/** One emoji per agent activity, shown in the window title.
 *  working → running, waiting → needs user input, idle → attached but quiet. */
export const AGENT_ACTIVITY_EMOJI: Record<AgentActivity, string> = {
  working: '🏃',
  waiting: '🙋',
  idle: '💤',
}

/** Build the panel-title agent summary: one emoji per terminal that currently
 *  hosts a coding agent, grouped by activity (working → waiting → idle) so the
 *  string stays stable as individual agents change state. Empty when none run. */
export function agentActivityEmojiSummary(
  agents: Record<string, TerminalAgentState>,
): string {
  const counts: Record<AgentActivity, number> = { working: 0, waiting: 0, idle: 0 }
  for (const rec of Object.values(agents)) {
    if (rec?.agent) counts[rec.activity]++
  }
  const order: AgentActivity[] = ['working', 'waiting', 'idle']
  return order.map((a) => AGENT_ACTIVITY_EMOJI[a].repeat(counts[a])).join('')
}

/** A shell title set long before the agent attached belongs to the shell, not
 * the agent; only titles from (just before or) during the session are trusted. */
const AGENT_TITLE_GRACE_MS = 8000

/** Panel title for a terminal hosting an agent: the agent's session title when
 * known, else the agent's display name. Null when no agent is attached. */
export function agentDisplayTitle(rec: TerminalAgentState | undefined): string | null {
  if (!rec?.agent) return null
  const raw = rec.oscTitle?.trim()
  if (
    raw &&
    rec.oscTitleAt != null &&
    rec.agentSince != null &&
    rec.oscTitleAt >= rec.agentSince - AGENT_TITLE_GRACE_MS
  ) {
    // Stored titles are already cleaned; re-clean defensively (idempotent).
    const cleaned = cleanAgentTitle(raw)
    if (cleaned) return cleaned
  }
  return AGENT_DISPLAY_NAMES[rec.agent]
}

export interface FileTabs {
  openFiles: string[]
  filePath?: string
  previewFile?: string
}

/** Documents saved before tabs existed carry only filePath. */
export function fileTabsOf(node: Partial<CanvasNodeState>): FileTabs {
  const { filePath, previewFile } = node
  const openFiles = node.openFiles ?? (filePath ? [filePath] : [])
  return { openFiles, filePath, previewFile }
}

export function withTabOpened(
  tabs: FileTabs,
  tab: string,
  options: { isPreview?: boolean; index?: number } = {},
): FileTabs {
  const { isPreview = false } = options
  const openFiles = [...tabs.openFiles]
  if (openFiles.includes(tab)) {
    const previewFile = tabs.previewFile === tab && !isPreview ? undefined : tabs.previewFile
    const { index } = options
    if (index !== undefined) {
      const from = openFiles.indexOf(tab)
      openFiles.splice(from, 1)
      openFiles.splice(index > from ? index - 1 : index, 0, tab)
    }
    return { openFiles, filePath: tab, previewFile }
  }
  const previewIndex = tabs.previewFile ? openFiles.indexOf(tabs.previewFile) : -1
  if (isPreview && previewIndex !== -1) {
    openFiles[previewIndex] = tab
  } else {
    const activeIndex = tabs.filePath ? openFiles.indexOf(tabs.filePath) : -1
    const afterActive = activeIndex === -1 ? openFiles.length : activeIndex + 1
    openFiles.splice(options.index ?? afterActive, 0, tab)
  }
  return { openFiles, filePath: tab, previewFile: isPreview ? tab : tabs.previewFile }
}

export function withTabClosed(tabs: FileTabs, tab: string): FileTabs {
  const index = tabs.openFiles.indexOf(tab)
  if (index === -1) return tabs
  const openFiles = tabs.openFiles.filter((other) => other !== tab)
  return {
    openFiles,
    filePath:
      tabs.filePath === tab ? openFiles[Math.min(index, openFiles.length - 1)] : tabs.filePath,
    previewFile: tabs.previewFile === tab ? undefined : tabs.previewFile,
  }
}

/** The new location of `filePath` after `from` (a file or a directory) moved to `to`. */
export function pathAfterRename(filePath: string, from: string, to: string): string {
  if (filePath === from) return to
  return filePath.startsWith(`${from}/`) ? to + filePath.slice(from.length) : filePath
}

export const PANELS_PER_SPACE = 4

export interface SpaceLayout {
  id: string
  /** Row-major: top-left, top-right, bottom-left, bottom-right. */
  panels: CanvasNodeId[]
  /** Left column / top row share, 0–1. */
  splitX: number
  splitY: number
  /** The only panel shown; the other three keep running. Unset: all four are shown. */
  singlePanel?: CanvasNodeId
}

export function visiblePanels({ panels, singlePanel }: SpaceLayout): CanvasNodeId[] {
  return singlePanel ? [singlePanel] : panels
}

export interface DockState {
  spaces: SpaceLayout[]
  active: number
}

const MIN_SPLIT = 0.1

export function clampSplit(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5
  return Math.min(1 - MIN_SPLIT, Math.max(MIN_SPLIT, ratio))
}

/** Force untrusted layout data (disk, JSON import, older exports) into
 *  spaces of exactly four panels. Nodes no space claims fill holes, then new spaces. */
export function normalizeSpaces(
  rawSpaces: unknown,
  nodeIds: CanvasNodeId[],
  createId: () => string,
  createPanel: () => CanvasNodeId,
): SpaceLayout[] {
  const unclaimed = new Set(nodeIds)
  const claim = (id: unknown): CanvasNodeId | null =>
    typeof id === 'string' && unclaimed.delete(id) ? id : null

  const drafts = (Array.isArray(rawSpaces) ? rawSpaces : [])
    .filter((raw) => Array.isArray(raw?.panels))
    .map((raw) => ({
      splitX: clampSplit(raw.splitX),
      splitY: clampSplit(raw.splitY),
      singlePanel: raw.singlePanel as unknown,
      slots: Array.from({ length: PANELS_PER_SPACE }, (_, slot) => claim(raw.panels[slot])),
    }))

  const leftovers = [...unclaimed]
  for (const draft of drafts) {
    draft.slots = draft.slots.map((id) => id ?? leftovers.shift() ?? null)
  }
  while (leftovers.length > 0 || drafts.length === 0) {
    const slots = Array.from({ length: PANELS_PER_SPACE }, () => leftovers.shift() ?? null)
    drafts.push({ splitX: 0.5, splitY: 0.5, singlePanel: undefined, slots })
  }
  return drafts.map(({ splitX, splitY, singlePanel, slots }) => {
    const panels = slots.map((id) => id ?? createPanel())
    return {
      id: createId(),
      splitX,
      splitY,
      panels,
      singlePanel: panels.find((id) => id === singlePanel),
    }
  })
}

/** Where switching by `delta` spaces lands. `create` means one new space has to
 *  be appended first (walking right off the end adds a desktop, like macOS);
 *  null means the move is out of bounds and should be ignored. */
export function spaceTarget(
  active: number,
  count: number,
  delta: number,
): { index: number; create: boolean } | null {
  if (delta === 0) return null
  const index = Math.min(active + delta, count)
  if (index < 0) return null
  return index >= count ? { index: count, create: true } : { index, create: false }
}

/** Where the on-screen space ends up after the space at `from` is dragged to
 *  `to` — i.e. whatever was visible stays visible. */
export function activeAfterMove(active: number, from: number, to: number): number {
  if (active === from) return to
  if (from < active && to >= active) return active - 1
  if (from > active && to <= active) return active + 1
  return active
}

/** Where the on-screen space ends up after space `removed` is deleted, given the
 *  count *after* the removal. */
export function activeAfterRemove(active: number, removed: number, count: number): number {
  if (active >= count) return count - 1
  return removed < active ? active - 1 : active
}

export interface CanvasDocument {
  version: 3
  nodes: Record<CanvasNodeId, CanvasNodeState>
  dock?: DockState
  focusedNodeId: CanvasNodeId | null
}

export function fileBaseName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath
}

/** localhost / ::1 / an IPv4 literal / a *.local name, with an optional port. */
const LOCAL_HOST_RE = /^(localhost|\[::1\]|\d{1,3}(\.\d{1,3}){3}|[\w-]+\.local)(:\d+)?([/?#]|$)/i

/** Turn what the user typed in the address bar into a navigable URL: keep an
 * explicit scheme, assume http for local hosts (localhost:3000, 127.0.0.1,
 * dev.local — these rarely serve TLS) and https for public ones. Anything that
 * is not a host is ignored: there is no search fallback, since every search
 * engine refuses to be framed anyway (X-Frame-Options). */
export function normalizeUrl(raw: string): string {
  const s = raw.trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s)) return s
  if (LOCAL_HOST_RE.test(s)) return 'http://' + s
  return /^[\w-]+(\.[\w-]+)+/.test(s) ? 'https://' + s : ''
}

/** The runnable `scripts` of a package.json, plus its corepack `packageManager`
 * if it pins one. Anything unparseable yields no scripts. */
export function packageScripts(json?: string): { packageManager?: string; scripts: string[] } {
  let pkg: { scripts?: unknown; packageManager?: unknown }
  try {
    pkg = JSON.parse(json ?? '')
  } catch {
    return { scripts: [] }
  }
  const pm = typeof pkg?.packageManager === 'string' ? /^[a-z]+/.exec(pkg.packageManager) : null
  const scripts =
    pkg?.scripts && typeof pkg.scripts === 'object'
      ? Object.entries(pkg.scripts)
          .filter(([, v]) => typeof v === 'string')
          .map(([name]) => name)
      : []
  return { packageManager: pm?.[0], scripts }
}

/** One package.json's scripts, ready for the terminal's run menu. */
export interface ScriptGroup {
  /** Workspace-relative directory holding the package.json ('' = root). */
  dir: string
  /** Path depth, so the menu can indent nested packages as a tree. */
  depth: number
  /** Command prefix — `npm`, `pnpm`, `yarn` or `bun`. */
  runner: string
  scripts: string[]
}

/** Which package manager a lockfile means. Checked longest-path-first, so a
 *  nested lockfile beats the workspace root's. */
const LOCK_RUNNERS: [file: string, runner: string][] = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'],
  ['bun.lock', 'bun'],
  ['package-lock.json', 'npm'],
]

function dirOf(filePath: string): string {
  const i = filePath.lastIndexOf('/')
  return i === -1 ? '' : filePath.slice(0, i)
}

/** The runner implied by the nearest lockfile at or above `dir`. */
function lockRunner(dir: string, lockfiles: string[]): string | undefined {
  let best = -1
  let runner: string | undefined
  for (const lock of lockfiles) {
    const at = dirOf(lock)
    if (at && dir !== at && !dir.startsWith(at + '/')) continue
    const hit = LOCK_RUNNERS.find(([file]) => lock.endsWith(file))
    if (hit && at.length > best) {
      best = at.length
      runner = hit[1]
    }
  }
  return runner
}

/** Turn the host's package.json listing into the run menu: one group per package
 *  that declares scripts, root first, each with the package manager its own
 *  `packageManager` field or nearest lockfile implies (npm when neither says). */
export function scriptGroups(
  files: { path: string; json: string }[],
  lockfiles: string[] = [],
): ScriptGroup[] {
  return files
    .map((file) => {
      const dir = dirOf(file.path)
      const { packageManager, scripts } = packageScripts(file.json)
      return {
        dir,
        depth: dir ? dir.split('/').length : 0,
        runner: packageManager ?? lockRunner(dir, lockfiles) ?? 'npm',
        scripts,
      }
    })
    .filter((g) => g.scripts.length > 0)
    .sort((a, b) => a.dir.localeCompare(b.dir))
}
