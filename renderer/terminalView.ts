import { Terminal } from '@xterm/xterm'
import type { ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { letterOf } from '../shared/keybindings'
import { t } from './i18n'
import type { AgentActivity, AgentKind } from './types'
import { classifyAgentTitle, cleanAgentTitle } from './types'

export interface TerminalBridge {
  /** Ask the host to spawn a PTY for this terminal id. */
  create(id: string, cols: number, rows: number, cwd?: string): void
  /** Forward keystrokes / pasted text to the PTY. */
  input(id: string, data: string): void
  /** Tell the PTY the viewport changed. */
  resize(id: string, cols: number, rows: number): void
  /** Acknowledge that `bytes` of output have been drained (for host backpressure). */
  ack(id: string, bytes: number): void
  /** Kill the PTY and release host resources. */
  kill(id: string): void
  /** Copy text to the system clipboard (routed through the host). */
  copy(text: string): void
  /** Request the system clipboard contents be pasted into terminal `id`. */
  paste(id: string): void
  openExternal(url: string): void
  /** Subscribe to PTY output / exit / paste for this id. Returns an unsubscribe fn. */
  subscribe(
    id: string,
    handlers: {
      onData: (data: string) => void
      onExit: (code: number) => void
      /** Clipboard text resolved by the host in response to paste(id). */
      onPaste?: (text: string) => void
    },
  ): () => void
}

/** Optional callbacks reporting agent-relevant terminal events upward. */
export interface TerminalControllerHooks {
  /** OSC 0/2 title set by the PTY, agent state prefixes stripped (agents
   * publish their session title here). */
  onTitleChange?: (title: string) => void
  /** Agent inferred from local terminal signals before/without host process scan. */
  onAgent?: (agent: AgentKind) => void
  /** A coding-agent launcher command the user ran here, so it can be replayed
   * when the desk reopens. Ordinary shell commands are not reported. */
  onCommand?: (command: string) => void
  /** Derived coding-agent activity changed (only fires while an agent is attached). */
  onActivity?: (activity: AgentActivity) => void
}

// ---- Coding-agent activity signals --------------------------------------------
// Activity is fused from layered signals, most-structured first:
//
//  1. OSC 0 title (classifyAgentTitle): both agents encode working — and Codex
//     also blocked-on-input — into the terminal title they already set.
//  2. OSC 9: ConEmu/iTerm2 progress ("4;<state>;…", Claude Code emits it when
//     the terminal advertises support) and iTerm2-style notification messages
//     (Codex `tui.notifications` — approval / plan prompts mean blocked).
//  3. Screen scan (fallback, throttled): the visible buffer is searched for
//     marker text. This is the only source for Claude Code's permission
//     dialogs, which are not title-coded; Codex's "esc to interrupt" footer is
//     pinned by a test in openai/codex, so the strings are stabler than they
//     look.
//
// Fusion: waiting beats working beats idle — a permission dialog can pop while
// the title still says "working", and the user being asked something is the
// state that matters.

// Working footer hint: a cancel/interrupt key hint. Claude & Codex say "esc to
// interrupt"; Pi says "(<key> to cancel)" (status-indicator.ts). opencode only
// shows a bare "esc" beside a block spinner, so its working state is NOT caught
// here — see the ceiling note on AGENT_WAITING_RES.
const AGENT_WORKING_RE = /(?:\besc\b|\bescape\b|ctrl[-+ ]?c|⌃c|⎋)[^\n]{0,16}\bto (?:interrupt|cancel|stop)\b/i

const AGENT_WAITING_RES: RegExp[] = [
  /❯\s*\d+\./, // Claude Code option selector ("❯ 1. Yes")
  /[❯›]\s*(yes|approve|allow)\b/i, // Codex-style approval selector
  /\(y\/n\)/i,
  /│\s*do you (want|trust)/i, // boxed Claude Code permission prompts
  /│\s*would you like/i,
  /press enter to continue/i,
  /waiting for (your )?(input|approval|confirmation)/i,
  /allow command\?/i,
  /\ballow once\b/i, // opencode permission prompt ("Allow once / Always / Reject")
  /\besc to reject\b/i, // opencode permission footer hint
]

/** OSC 9 notification payloads that mean the agent is blocked on user input
 * (Codex chatwidget/notifications.rs message templates). */
const OSC9_WAITING_RE = /^(approval requested|codex wants to edit|plan mode prompt)/i

/** Trailing scan delay after PTY output settles (also the max scan rate). */
const ACTIVITY_SCAN_MS = 250

/** After a launched terminal's startup output settles, wait this long before
 * typing its command, so the shell prompt is ready to receive it. */
const INITIAL_COMMAND_SETTLE_MS = 500

const CODEX_WAITING_TITLE_RE = /^\[\s*[!.]\s*\]\s*action required/i
const CLAUDE_IDLE_TITLE_RE = /^[\u2733\u2736\u273b\u273d]\s/
/** Pi titlebar-spinner extension format: an optional braille spinner, then
 *  "\u03c0 -" / "\u03c0 \u2013". The \u03c0 is the distinctive marker. */
const PI_TITLE_RE = /^[\u2800-\u28ff]?\s*\u03c0\s*[-\u2013\u2014]/

const INPUT_PREFIX_COMMANDS = new Set(['command', 'env', 'rlwrap', 'sudo', 'winpty'])
const DIRECT_EXEC_COMMANDS = new Set(['bunx', 'npx', 'uvx'])
const PACKAGE_EXEC_COMMANDS = new Map([
  ['bun', new Set(['x'])],
  ['npm', new Set(['exec', 'x'])],
  ['pnpm', new Set(['dlx', 'exec'])],
  ['yarn', new Set(['dlx', 'exec'])],
])

const OUTPUT_AGENT_PROBES: Array<{ agent: AgentKind; re: RegExp }> = [
  { agent: 'claude', re: /\bClaude Code\b|claude-code/i },
  { agent: 'codex', re: /\bOpenAI Codex\b|esc to interrupt|Action Required/i },
  // ponytail: no output probe for opencode/pi — "opencode"/"pi" are too generic
  // to grep from raw output without sticky false positives. Both are caught by
  // the host process scan and the typed launch command (and Pi by its title).
]

function leadingCommandTokens(command: string, limit: number): string[] {
  const tokens: string[] = []
  const re = /"([^"]*)"|'([^']*)'|[^\s]+/g
  let m: RegExpExecArray | null
  while (tokens.length < limit && (m = re.exec(command))) {
    tokens.push(m[1] ?? m[2] ?? m[0])
  }
  return tokens
}

function commandStem(token: string): string {
  const clean = token.trim().replace(/^[`"']+|[`"']+$/g, '').toLowerCase()
  const base = clean.split(/[\\/]/).pop() ?? clean
  return base.replace(/\.(?:exe|cmd|bat|ps1|js|cjs|mjs)$/i, '')
}

function classifyAgentToken(token: string | undefined): AgentKind | null {
  if (!token) return null
  const clean = token.trim().replace(/^[`"']+|[`"']+$/g, '').toLowerCase()
  const stem = commandStem(clean)
  if (stem === 'claude' || clean.includes('claude-code')) return 'claude'
  if (stem === 'codex' || stem.startsWith('codex-') || clean.includes('@openai/codex')) {
    return 'codex'
  }
  if (stem === 'opencode' || clean.includes('opencode-ai')) return 'opencode'
  if (stem === 'pi' || clean.includes('@earendil-works/pi') || clean.includes('@mariozechner/pi')) {
    return 'pi'
  }
  return null
}

function nextNonOption(tokens: string[], start: number): string | undefined {
  for (let i = start; i < tokens.length; i++) {
    if (!tokens[i].startsWith('-')) return tokens[i]
  }
  return undefined
}

function isInputPrefixToken(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token) || INPUT_PREFIX_COMMANDS.has(commandStem(token))
}

function classifyAgentLaunchCommand(command: string): AgentKind | null {
  const tokens = leadingCommandTokens(command, 12)
  let i = 0
  while (i < tokens.length && isInputPrefixToken(tokens[i])) i++

  const direct = classifyAgentToken(tokens[i])
  if (direct) return direct

  const stem = commandStem(tokens[i] ?? '')
  if (DIRECT_EXEC_COMMANDS.has(stem)) return classifyAgentToken(nextNonOption(tokens, i + 1))

  const subcommands = PACKAGE_EXEC_COMMANDS.get(stem)
  const subcommand = commandStem(tokens[i + 1] ?? '')
  if (subcommands?.has(subcommand)) {
    return classifyAgentToken(nextNonOption(tokens, i + 2))
  }

  if (stem === 'node') return classifyAgentToken(nextNonOption(tokens, i + 1))
  return null
}

function inferAgentFromTitle(title: string): AgentKind | null {
  const s = title.trimStart()
  if (CODEX_WAITING_TITLE_RE.test(s)) return 'codex'
  if (CLAUDE_IDLE_TITLE_RE.test(s)) return 'claude'
  // Pi's titlebar-spinner extension: "⠋ π - <session> - <cwd>" / "π - <cwd>".
  if (PI_TITLE_RE.test(s)) return 'pi'
  return null
}

const TERMINAL_FONT_FAMILY = '"Departure Mono", Menlo, Monaco, "Courier New", monospace'
// Departure Mono is drawn on an 11px grid
const TERMINAL_FONT_SIZE = 11

function readTheme(): ITheme {
  const styles = getComputedStyle(document.documentElement)
  // xterm can't parse color-mix(); tokens must stay plain hex
  const token = (name: string): string => styles.getPropertyValue(`--tt-${name}`).trim()
  return {
    background: token('ink'),
    foreground: token('paper'),
    cursor: token('blue'),
    cursorAccent: token('ink'),
    selectionBackground: token('blue'),
    selectionForeground: token('ink'),
    black: token('panel'),
    red: token('red'),
    green: token('green'),
    yellow: token('yellow'),
    blue: token('blue'),
    magenta: token('pink'),
    cyan: token('cyan'),
    white: token('paper'),
    brightBlack: token('muted'),
    brightRed: token('red'),
    brightGreen: token('green'),
    brightYellow: token('yellow'),
    brightBlue: token('blue'),
    brightMagenta: token('pink'),
    brightCyan: token('cyan'),
    brightWhite: '#ffffff',
  }
}

export class TerminalController {
  private term: Terminal
  private fit: FitAddon
  private unsub: (() => void) | null = null
  private ro: ResizeObserver | null = null
  private fitRaf = 0
  private disposed = false
  private mounted = false
  private exited = false
  /** focus() requested before mount() ran; applied once the term is open. */
  private wantFocus = false
  /** Host detected a coding agent in this PTY — enables activity scanning. */
  private agentPresent = false
  /** Agent inferred from typed commands / title / output probes. */
  private inferredAgent: AgentKind | null = null
  private pendingInputLine = ''
  private outputProbe = ''
  private scanTimer: number | null = null
  private lastReportedActivity: AgentActivity | null = null
  // Layered activity signals (see "Coding-agent activity signals" above).
  /** State the agent encoded into its OSC title. Tracked even before the host's
   * process scan lands, since agents write their title within the poll gap. */
  private titleState: 'working' | 'waiting' | null = null
  /** Latched by an OSC 9 approval/plan notification; cleared by a keystroke
   * (the user answered), a turn-complete notification, or the title going busy. */
  private osc9Waiting = false
  /** OSC 9;4 progress state — a task is running (Claude Code progress report). */
  private progressWorking = false
  /** Last screen-scan verdict; null until the first scan after attach. */
  private scanState: AgentActivity | null = null
  /** Pending one-shot launcher command (Claude Code / Codex buttons); cleared
   * once typed into the shell, or cancelled if the user types first. */
  private initialCommand: string | undefined
  private initialCommandTimer: number | null = null

  constructor(
    private id: string,
    private bridge: TerminalBridge,
    private cwd?: string,
    private hooks: TerminalControllerHooks = {},
    initialCommand?: string,
  ) {
    this.initialCommand = initialCommand
    const openLink = (_event: MouseEvent, url: string): void => {
      if (!this.disposed) this.bridge.openExternal(url)
    }
    const showLinkTarget = (url: string): void => {
      if (this.term.element) this.term.element.title = url
    }
    this.term = new Terminal({
      // OSC 8 links: xterm's default opens a blank window first, which main denies.
      // Their text can hide the target, hence the tooltip.
      linkHandler: {
        activate: openLink,
        hover: (_event, url) => showLinkTarget(url),
        leave: () => showLinkTarget(''),
      },
      theme: readTheme(),
      fontFamily: TERMINAL_FONT_FAMILY,
      fontSize: TERMINAL_FONT_SIZE,
      cursorBlink: true,
      scrollback: 1000,
      allowProposedApi: false,
      // PTY output already carries CRLF; do not translate.
      convertEol: false,
    })
    this.fit = new FitAddon()
    this.term.loadAddon(this.fit)

    this.term.loadAddon(new WebLinksAddon(openLink))

    // OSC 0/2 window-title sequences. Always classified (so a state set just
    // before agent detection lands is not lost) and reported cleaned — the
    // cleaned text is stable across spinner frames, so the store
    // dedupes Codex's 100ms title rewrites for free.
    this.term.onTitleChange((title) => {
      if (this.disposed) return
      const titleAgent = inferAgentFromTitle(title)
      if (titleAgent) this.reportInferredAgent(titleAgent)
      const state = classifyAgentTitle(title)
      if (state !== this.titleState) {
        this.titleState = state
        // The agent resumed working — any approval it was blocked on is gone.
        if (state === 'working') this.osc9Waiting = false
        this.recomputeActivity()
        this.scheduleActivityScan()
      }
      this.hooks.onTitleChange?.(cleanAgentTitle(title))
    })

    // OSC 9 — two protocols share the slot (see signal notes above).
    this.term.parser.registerOscHandler(9, (data) => {
      this.handleOsc9(data)
      return true
    })

    // OSC 52: full-screen TUIs own the mouse selection and copy through this.
    this.term.parser.registerOscHandler(52, (data) => {
      const payload = data.slice(data.indexOf(';') + 1)
      // '?' asks to read the clipboard; never answer that
      if (!payload || payload === '?' || this.disposed) return true
      try {
        const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))
        this.bridge.copy(new TextDecoder().decode(bytes))
      } catch {
        /* not base64 */
      }
      return true
    })

    // xterm.js sends Shift+Enter as a plain CR, which TUIs like Claude Code
    // treat as submit. Send backslash+CR (line continuation) instead so
    // Claude Code inserts a newline; shells (zsh/bash) show a PS2
    // continuation prompt, which is also a newline-like behavior.
    // NOTE: the handler fires for keydown, keypress AND keyup. Returning
    // false on keydown does not preventDefault, so the browser still fires
    // keypress — xterm would then send a plain \r and submit anyway. Block
    // every event type for Shift+Enter; emit our sequence on keydown only.
    this.term.attachCustomKeyEventHandler((ev) => {
      if (ev.key === 'Enter' && ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
        if (ev.type === 'keydown' && !this.disposed) this.bridge.input(this.id, '\\\r')
        return false
      }

      // Copy / paste. Ctrl (Win/Linux) or Cmd (mac) + C / V, plus Shift+Insert.
      // We preventDefault + route clipboard through the host so behavior is
      // identical across platforms and the browser's own copy/paste (which the
      // hidden xterm helper textarea would otherwise mishandle) never fires.
      const mod = ev.ctrlKey || ev.metaKey
      const letter = letterOf(ev)
      if (mod && !ev.altKey && letter === 'C' && this.term.hasSelection()) {
        // Without a selection Ctrl+C falls through and stays SIGINT.
        if (ev.type === 'keydown') {
          ev.preventDefault()
          this.copySelection()
        }
        return false
      }
      if (mod && !ev.altKey && letter === 'V') {
        if (ev.type === 'keydown') {
          ev.preventDefault()
          this.requestPaste()
        }
        return false
      }
      if (ev.shiftKey && ev.key === 'Insert') {
        if (ev.type === 'keydown') {
          ev.preventDefault()
          this.requestPaste()
        }
        return false
      }
      // xterm drops keyCode 229 (key taken by the IME), so Ctrl+letter would be lost
      if (
        ev.type === 'keydown' &&
        ev.keyCode === 229 &&
        letter &&
        ev.ctrlKey &&
        !ev.altKey &&
        !ev.metaKey &&
        !ev.shiftKey
      ) {
        ev.preventDefault()
        this.term.input(String.fromCharCode(letter.charCodeAt(0) - 64))
        return false
      }
      return true
    })
  }

  /** Attach to a host element (already in the DOM and laid out) and start the PTY. */
  mount(host: HTMLElement): void {
    if (this.mounted || this.disposed) return
    this.mounted = true

    this.term.open(host)
    this.fitNow()
    // xterm caches cell width at open(); a late webfont leaves glyphs misaligned
    void document.fonts.load(`${TERMINAL_FONT_SIZE}px "Departure Mono"`).then(() => {
      if (this.disposed) return
      this.term.options.fontFamily = 'monospace'
      this.term.options.fontFamily = TERMINAL_FONT_FAMILY
      this.fitNow()
    })

    // Right-click in the terminal copies the selection (if any), else pastes —
    // the common GUI-terminal convention. Stop the right mousedown from bubbling
    // to the canvas (which would otherwise start a right-drag pan), and suppress
    // the native context menu.
    host.addEventListener('mousedown', (e) => {
      if (e.button === 2) e.stopPropagation()
    })
    host.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (this.disposed) return
      if (this.term.hasSelection()) this.copySelection()
      else this.requestPaste()
    })

    // Paste is routed through the host — see requestPaste(). xterm ALSO binds
    // native `paste` listeners to its root element and hidden textarea, and on
    // macOS that paste event still fires on Cmd+V (preventDefault on the keydown
    // doesn't cancel it), pasting a second time. Swallow the native paste in the
    // capture phase (before it reaches either xterm listener) so only our
    // host-routed paste runs.
    host.addEventListener(
      'paste',
      (e) => {
        e.preventDefault()
        e.stopImmediatePropagation()
      },
      true,
    )

    // Subscribe BEFORE create so no early output is dropped.
    this.unsub = this.bridge.subscribe(this.id, {
      onPaste: (text) => {
        if (this.disposed || !text) return
        // term.paste() routes through onData (and bracketed-paste mode when the
        // app enabled it), so multi-line pastes into agents stay intact.
        this.term.paste(text)
      },
      onData: (data) => {
        if (this.disposed) return
        this.observeOutput(data)
        // Ack once xterm has parsed/buffered the chunk — this is the drain
        // signal the host uses to release PTY backpressure. Same units (string
        // length) the host counts, so the byte tally stays balanced.
        this.term.write(data, () => {
          if (!this.disposed) this.bridge.ack(this.id, data.length)
        })
        this.scheduleActivityScan()
        // Push the launcher command out until startup output stops streaming.
        this.scheduleInitialCommand()
      },
      onExit: (code) => {
        if (this.disposed) return
        this.exited = true
        this.term.write(`\r\n\x1b[2m${t('processExited', code)}\x1b[0m\r\n`)
      },
    })

    this.startShell()

    // Fallback for a shell that prints nothing on startup: run anyway after a beat.
    if (this.initialCommand != null) this.scheduleInitialCommand()

    this.term.onData((data) => {
      if (this.disposed) return
      if (this.exited) {
        if (data === '\r') this.restartShell()
        return
      }
      // The user started typing before the launcher fired — let them drive.
      // Ignore automatic terminal replies, which xterm also routes through
      // onData (cursor-position reports `ESC[…R`, device-attributes `ESC[…c`):
      // PSReadLine probes terminal capabilities on startup, and treating its
      // reply as a keystroke would cancel the launcher before it ever runs.
      if (this.initialCommand != null && !data.startsWith('\x1b')) this.cancelInitialCommand()
      // A keystroke answers whatever the OSC 9 notification was about; let the
      // next scan decide whether a dialog is still up.
      if (this.osc9Waiting) {
        this.osc9Waiting = false
        this.scheduleActivityScan()
      }
      this.observeInput(data)
      this.bridge.input(this.id, data)
    })
    this.term.onResize(({ cols, rows }) => {
      if (!this.disposed) this.bridge.resize(this.id, cols, rows)
    })

    this.ro = new ResizeObserver(() => this.scheduleFit())
    this.ro.observe(host)

    // Apply a focus() that arrived before the term was open (e.g. the node was
    // created focused, before this rAF-deferred mount ran).
    if (this.wantFocus) {
      this.wantFocus = false
      this.term.focus()
    }
  }

  private startShell(): void {
    this.bridge.create(this.id, this.term.cols || 80, this.term.rows || 24, this.cwd)
  }

  private restartShell(): void {
    this.exited = false
    this.inferredAgent = null
    this.outputProbe = ''
    this.titleState = null
    this.term.reset()
    this.startShell()
  }

  focus(): void {
    if (this.disposed) return
    // term.focus() is a no-op before term.open(); remember and apply in mount().
    if (!this.mounted) {
      this.wantFocus = true
      return
    }
    this.term.focus()
  }

  // ---- Clipboard ------------------------------------------------------------

  runEditCommand(action: string): void {
    if (action === 'copy') this.copySelection()
    else if (action === 'paste') this.requestPaste()
    else if (action === 'selectAll') this.term.selectAll()
  }

  /** Copy the current selection to the system clipboard, then clear it. */
  private copySelection(): void {
    if (this.disposed) return
    const text = this.term.getSelection()
    if (!text) return
    this.bridge.copy(text)
    this.term.clearSelection()
  }

  /** Ask the host for the clipboard text; it comes back via the onPaste hook. */
  private requestPaste(): void {
    if (this.disposed) return
    this.term.focus()
    this.bridge.paste(this.id)
  }

  // ---- Launcher command -----------------------------------------------------

  /** (Re)arm the settle timer that types the one-shot launcher command into the
   * shell. Each call resets it, so the command fires only after output quiets. */
  private scheduleInitialCommand(): void {
    if (this.initialCommand == null || this.disposed) return
    if (this.initialCommandTimer != null) clearTimeout(this.initialCommandTimer)
    this.initialCommandTimer = window.setTimeout(() => {
      this.initialCommandTimer = null
      const cmd = this.initialCommand
      if (cmd == null || this.disposed) return
      this.initialCommand = undefined
      // Route through observeInput too, so the agent badge can light up at once.
      this.observeInput(cmd + '\r')
      this.bridge.input(this.id, cmd + '\r')
    }, INITIAL_COMMAND_SETTLE_MS)
  }

  /** Type a launcher command into this (already running) terminal and submit it. */
  runCommand(command: string): void {
    if (this.disposed || !command) return
    this.cancelInitialCommand()
    if (this.exited) {
      this.initialCommand = command
      this.restartShell()
      this.focus()
      return
    }
    this.observeInput(command + '\r')
    this.bridge.input(this.id, command + '\r')
    this.focus()
  }

  private cancelInitialCommand(): void {
    if (this.initialCommandTimer != null) {
      clearTimeout(this.initialCommandTimer)
      this.initialCommandTimer = null
    }
    this.initialCommand = undefined
  }

  // ---- Coding-agent activity ------------------------------------------------

  /** Host-side process scan attached/detached an agent. Scanning (and activity
   * reporting) only runs while an agent is present, so plain shells produce no
   * store churn. Safe to call from a store-listener render path: it never
   * mutates state synchronously, only schedules a deferred scan. */
  setAgentPresent(present: boolean): void {
    if (this.agentPresent === present || this.disposed) return
    this.agentPresent = present
    this.lastReportedActivity = null
    // Reset per-agent latches; titleState survives on purpose — agents write
    // their title within the host's detection poll gap, before this lands.
    this.osc9Waiting = false
    this.progressWorking = false
    this.scanState = null
    if (present) this.scheduleActivityScan()
  }

  private reportInferredAgent(agent: AgentKind): void {
    if (this.inferredAgent === agent && this.agentPresent) return
    this.inferredAgent = agent
    this.hooks.onAgent?.(agent)
    if (!this.agentPresent) this.setAgentPresent(true)
  }

  private observeInput(data: string): void {
    if (data.includes('\x1b')) return

    for (const ch of data) {
      if (ch === '\x03') {
        this.pendingInputLine = ''
      } else if (ch === '\x7f' || ch === '\b') {
        this.pendingInputLine = this.pendingInputLine.slice(0, -1)
      } else if (ch === '\r' || ch === '\n') {
        const line = this.pendingInputLine.trim()
        const agent = classifyAgentLaunchCommand(this.pendingInputLine)
        this.pendingInputLine = ''
        if (agent) {
          this.hooks.onCommand?.(line)
          this.reportInferredAgent(agent)
        }
      } else if (ch >= ' ') {
        this.pendingInputLine = (this.pendingInputLine + ch).slice(-512)
      }
    }
  }

  private observeOutput(data: string): void {
    if (this.agentPresent) return
    const plain = data.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    this.outputProbe = (this.outputProbe + plain).slice(-4096)
    for (const probe of OUTPUT_AGENT_PROBES) {
      if (probe.re.test(this.outputProbe)) {
        this.reportInferredAgent(probe.agent)
        return
      }
    }
  }

  /** OSC 9: "4;<state>;<progress>" is ConEmu/iTerm2 progress reporting; any
   * other payload is an iTerm2-style notification message. */
  private handleOsc9(data: string): void {
    if (this.disposed) return
    if (!this.agentPresent && OSC9_WAITING_RE.test(data)) this.reportInferredAgent('codex')
    if (!this.agentPresent) return
    const progress = /^4;(\d*)/.exec(data)
    if (progress) {
      // 1 = running, 3 = indeterminate; 0/2 = cleared/error.
      this.progressWorking = progress[1] === '1' || progress[1] === '3'
      this.recomputeActivity()
      return
    }
    this.osc9Waiting = OSC9_WAITING_RE.test(data)
    this.recomputeActivity()
    // Turn-complete and the like: rescan so a stale screen verdict clears.
    if (!this.osc9Waiting) this.scheduleActivityScan()
  }

  private scheduleActivityScan(): void {
    if (!this.agentPresent || this.disposed || this.scanTimer != null) return
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = null
      if (!this.agentPresent || this.disposed) return
      this.scanState = this.scanActivity()
      this.recomputeActivity()
    }, ACTIVITY_SCAN_MS)
  }

  /** Fuse the signal layers into one activity and report it on change. */
  private recomputeActivity(): void {
    if (!this.agentPresent || this.disposed) return
    const activity: AgentActivity =
      this.osc9Waiting || this.titleState === 'waiting' || this.scanState === 'waiting'
        ? 'waiting'
        : this.titleState === 'working' || this.progressWorking || this.scanState === 'working'
          ? 'working'
          : 'idle'
    if (activity !== this.lastReportedActivity) {
      this.lastReportedActivity = activity
      this.hooks.onActivity?.(activity)
    }
  }

  /** Classify the agent's state from the bottom screen of the buffer (the live
   * TUI area, regardless of how far the user has scrolled back). */
  private scanActivity(): AgentActivity {
    const buf = this.term.buffer.active
    const start = Math.max(0, buf.length - this.term.rows)
    const lines: string[] = []
    for (let i = start; i < buf.length; i++) {
      const line = buf.getLine(i)
      if (line) lines.push(line.translateToString(true))
    }
    const screen = lines.join('\n')
    if (AGENT_WORKING_RE.test(screen)) return 'working'
    if (AGENT_WAITING_RES.some((re) => re.test(screen))) return 'waiting'
    return 'idle'
  }

  private scheduleFit(): void {
    if (this.fitRaf) cancelAnimationFrame(this.fitRaf)
    this.fitRaf = requestAnimationFrame(() => {
      this.fitRaf = 0
      this.fitNow()
    })
  }

  private fitNow(): void {
    // display:none reports size 0; fitting then would resize the PTY to 2x1
    if (!this.term.element?.offsetParent) return
    try {
      this.fit.fit()
    } catch {
      // Host not laid out yet (zero size) — a later ResizeObserver tick refits.
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.scanTimer != null) {
      clearTimeout(this.scanTimer)
      this.scanTimer = null
    }
    if (this.initialCommandTimer != null) {
      clearTimeout(this.initialCommandTimer)
      this.initialCommandTimer = null
    }
    if (this.fitRaf) cancelAnimationFrame(this.fitRaf)
    this.ro?.disconnect()
    this.ro = null
    this.unsub?.()
    this.unsub = null
    this.bridge.kill(this.id)
    this.term.dispose()
  }
}
