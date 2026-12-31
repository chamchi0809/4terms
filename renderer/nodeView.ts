import type { CanvasStore, CanvasData } from './store'
import type { CanvasNodeState, AgentActivity, NodeKind, TerminalAgentState } from './types'
import {
  AGENT_ACTIVITY_META,
  AGENT_DISPLAY_NAMES,
  NODE_KINDS,
  agentDisplayTitle,
  normalizeUrl,
} from './types'
import type { ScriptGroup } from './types'
import { TerminalController } from './terminalView'
import type { TerminalBridge } from './terminalView'
import { openContextMenu } from './contextMenu'
import { createButton, createElement } from './dom'
import { FileEditor, tabTitle } from './fileEditor'
import type { FileEditorContext } from './fileEditor'
import type { TextSelection } from './fileNavigator'
import { icons, nodeKindIcons } from './icons'
import { settings } from './settings'
import { t } from './i18n'
import type { WindowMessage } from './persistence'
import { WindowPanel } from './windowPanel'
import type { MessageKey } from './i18n'

export interface CanvasViewHooks {
  onOpenExternal?: (url: string) => void
  onCheckEmbeddable?: (url: string) => Promise<boolean>
  onResolveBrowserUrl?: (id: string, url: string) => Promise<string>
  onReleaseBrowserUrl?: (id: string) => void
  onBrowserAlert?: (message: string) => void
  onOpenDevTools?: () => void
  onCustomizeLaunchers?: () => void
  terminals?: TerminalBridge
  files?: Omit<FileEditorContext, 'store'>
}

export type BrowserShortcut =
  | 'reload'
  | 'location'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'back'
  | 'forward'

interface NodeElements {
  container: HTMLDivElement
  titleEl: HTMLSpanElement
  content: HTMLDivElement
  kindButtons: Record<NodeKind, HTMLButtonElement>
  agentButtons: HTMLButtonElement[]
  launcherBtn: HTMLButtonElement
  customizeBtn: HTMLButtonElement
  scriptsBtn: HTMLButtonElement
  agentBadge: HTMLSpanElement
  agentRunner: HTMLSpanElement
  agentLabel: HTMLSpanElement
  bodies: Partial<Record<NodeKind, HTMLElement>>
  textarea?: HTMLTextAreaElement
  fileEditor?: FileEditor
  terminal?: TerminalController
  windowPanel?: WindowPanel
  iframe?: HTMLIFrameElement
  urlInput?: HTMLInputElement
  browserBackBtn?: HTMLButtonElement
  browserForwardBtn?: HTMLButtonElement
  embedCheckUrl?: string
  browserHint?: HTMLDivElement
  browserZoomLabel?: HTMLButtonElement
  browserHistory?: string[]
  browserIndex?: number
  loadedUrl?: string
}

export const NODE_KIND_LABEL: Record<NodeKind, MessageKey> = {
  terminal: 'kindTerminal',
  note: 'kindNote',
  browser: 'kindBrowser',
  file: 'kindFile',
  window: 'kindWindow',
}

export const AVAILABLE_KINDS = NODE_KINDS.filter(
  (kind) => kind !== 'window' || window.hostBridge.platform === 'win32',
)

const AGENT_ACTIVITY_LABEL: Record<AgentActivity, MessageKey> = {
  idle: 'agentIdle',
  working: 'agentWorking',
  waiting: 'agentWaiting',
}

const BROWSER_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock'

const BROWSER_SHORTCUTS = new Set<BrowserShortcut>([
  'reload',
  'location',
  'zoom-in',
  'zoom-out',
  'zoom-reset',
  'back',
  'forward',
])

export function isBrowserShortcut(value: unknown): value is BrowserShortcut {
  return typeof value === 'string' && BROWSER_SHORTCUTS.has(value as BrowserShortcut)
}

function hostLabel(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

const BROWSER_TEST_WIDTHS: [label: string, width: number, tip: MessageKey][] = [
  ['HD', 1280, 'browserSizeHd'],
  ['FHD', 1920, 'browserSizeFhd'],
  ['QHD', 2560, 'browserSizeQhd'],
]

export class CanvasView {
  private nodeEls = new Map<string, NodeElements>()
  private unsubscribe: () => void
  private scripts: ScriptGroup[] = []

  constructor(
    private store: CanvasStore,
    private hooks: CanvasViewHooks = {},
  ) {
    window.addEventListener('message', this.onBrowserMessage)
    this.unsubscribe = store.subscribe((next, prev) => {
      if (
        next.nodes !== prev.nodes ||
        next.focusedNodeId !== prev.focusedNodeId ||
        next.agents !== prev.agents
      ) {
        this.sync(next)
      }
      if (
        next.focusedNodeId &&
        (next.focusedNodeId !== prev.focusedNodeId || next.focusEpoch !== prev.focusEpoch)
      ) {
        this.focusPanel(next.focusedNodeId)
      }
    })
  }

  createPanel(id: string, slot: number): HTMLElement | null {
    const node = this.store.getState().nodes[id]
    if (!node) return null
    const el = this.createNodeElement(id, slot)
    this.nodeEls.set(id, el)
    this.updateNodeElement(el, node, this.store.getState())
    return el.container
  }

  onMounted(id: string): void {
    const el = this.nodeEls.get(id)
    if (el?.terminal && el.bodies.terminal) el.terminal.mount(el.bodies.terminal)
    if (this.store.getState().focusedNodeId === id) this.focusPanel(id)
  }

  private runInTerminal(id: string, command: string): void {
    const terminal = this.nodeEls.get(id)?.terminal
    if (!terminal) return
    this.store.focusNode(id)
    terminal.runCommand(command)
  }

  /** The terminal holding keyboard focus, not merely the selected panel. */
  focusedTerminal(): TerminalController | undefined {
    const id = this.store.getState().focusedNodeId
    const terminal = id ? this.nodeEls.get(id)?.terminal : undefined
    return document.activeElement?.closest('.xterm') ? terminal : undefined
  }

  focusedFileEditor(): FileEditor | undefined {
    const id = this.store.getState().focusedNodeId
    return id ? this.nodeEls.get(id)?.fileEditor : undefined
  }

  selectText(id: string, tab: string, selection: TextSelection): void {
    this.nodeEls.get(id)?.fileEditor?.select(tab, selection)
  }

  private focusPanel(id: string): void {
    const node = this.store.getState().nodes[id]
    const el = this.nodeEls.get(id)
    if (node?.kind === 'terminal') el?.terminal?.focus()
    // arrow-key browsing in the explorer keeps its focus
    const isBrowsing =
      node?.previewFile === node?.filePath && document.activeElement?.closest('.sidebar')
    if (node?.kind === 'file' && !isBrowsing) el?.fileEditor?.focus()
  }

  onWindowMessage(message: WindowMessage): void {
    const panel = this.nodeEls.get(message.id)?.windowPanel
    if (!panel) return
    if (message.type === 'window.focused') this.store.setPanelKind(message.id, 'window')
    else if (message.type === 'window.title') panel.setTitle(message.title)
    else panel.onDetached()
  }

  onRepositoryChanged(): void {
    for (const { fileEditor } of this.nodeEls.values()) fileEditor?.onRepositoryChanged()
  }

  private sync(state: CanvasData): void {
    for (const [id, el] of this.nodeEls) {
      const node = state.nodes[id]
      if (node) {
        this.updateNodeElement(el, node, state)
      } else {
        this.releaseNode(id, el)
        this.nodeEls.delete(id)
      }
    }
  }

  private releaseNode(id: string, el: NodeElements): void {
    el.fileEditor?.dispose()
    el.terminal?.dispose()
    el.windowPanel?.dispose()
    if (el.iframe) this.hooks.onReleaseBrowserUrl?.(id)
    el.container.remove()
  }

  private selectKind(id: string, kind: NodeKind): void {
    const node = this.store.getState().nodes[id]
    if (!node) return
    this.store.setPanelKind(id, kind)
    const el = this.nodeEls.get(id)
    if (kind === 'note') el?.textarea?.focus()
    if (kind === 'browser' && !node.url) el?.urlInput?.focus()
  }

  private createNodeElement(id: string, slot: number): NodeElements {
    const container = createElement('div', 'cnode')
    container.dataset.nodeId = id
    container.dataset.slot = String(slot + 1)

    const titlebar = createElement('div', 'cnode-titlebar')
    const slotLabel = createElement('span', 'cnode-slot', String(slot + 1).padStart(2, '0'))
    const kindGroup = createElement('div', 'cnode-kinds')
    kindGroup.setAttribute('role', 'group')
    kindGroup.setAttribute('aria-label', t('panelKind'))
    const kindButtons = {} as Record<NodeKind, HTMLButtonElement>
    for (const kind of NODE_KINDS) {
      kindButtons[kind] = createButton(
        'cnode-kind-btn',
        t(NODE_KIND_LABEL[kind]),
        () => this.selectKind(id, kind),
        nodeKindIcons[kind],
      )
      if (AVAILABLE_KINDS.includes(kind)) kindGroup.appendChild(kindButtons[kind])
    }

    const agentBadge = createElement('span', 'cnode-agent')
    const agentRunner = createElement('span', 'cnode-agent-runner')
    const agentLabel = createElement('span', 'cnode-agent-label')
    agentBadge.append(agentRunner, agentLabel)
    const titleEl = createElement('span', 'cnode-title')

    const actions = createElement('div', 'cnode-actions')
    const agentButtons = [
      createButton('cnode-btn', t('launchClaude'), () => this.runInTerminal(id, 'claude'), icons.sparkles),
      createButton('cnode-btn', t('launchCodex'), () => this.runInTerminal(id, 'codex'), icons.brandOpenai),
    ]
    const customizeBtn = createButton(
      'cnode-btn',
      t('customizeLaunchers'),
      () => this.hooks.onCustomizeLaunchers?.(),
      icons.settings,
    )
    const launcherBtn = createButton(
      'cnode-btn',
      t('runLauncher'),
      () => this.openLauncherMenu(launcherBtn, id),
      icons.rocket,
    )
    const scriptsBtn = createButton(
      'cnode-btn',
      t('runScript'),
      () => this.openScriptMenu(scriptsBtn, id),
      icons.playerPlay,
    )
    actions.append(scriptsBtn, ...agentButtons, launcherBtn, customizeBtn)
    titlebar.append(slotLabel, kindGroup, agentBadge, titleEl, actions)

    const content = createElement('div', 'cnode-content')
    container.append(titlebar, content)
    container.addEventListener('mousedown', () => this.store.focusNode(id))

    return {
      container,
      titleEl,
      content,
      kindButtons,
      agentButtons,
      launcherBtn,
      customizeBtn,
      scriptsBtn,
      agentBadge,
      agentRunner,
      agentLabel,
      bodies: {},
    }
  }

  private ensureBody(el: NodeElements, node: CanvasNodeState): void {
    if (el.bodies[node.kind]) return
    const createBody: Record<NodeKind, () => HTMLElement> = {
      terminal: () => this.createTerminalBody(el, node),
      note: () => this.createNoteBody(el, node.id),
      browser: () => this.createBrowserBody(el, node),
      file: () => this.createFileBody(el, node.id),
      window: () => {
        el.windowPanel = new WindowPanel(node.id, () => this.sync(this.store.getState()))
        return el.windowPanel.element
      },
    }
    const body = createBody[node.kind]()
    el.bodies[node.kind] = body
    el.content.appendChild(body)
  }

  private createNoteBody(el: NodeElements, id: string): HTMLElement {
    const textarea = createElement('textarea', 'cnode-note')
    textarea.placeholder = t('notePlaceholder')
    textarea.spellcheck = false
    textarea.addEventListener('focus', () => this.store.focusNode(id))
    textarea.addEventListener('input', () => this.store.setNodeText(id, textarea.value))
    el.textarea = textarea
    return textarea
  }

  private createTerminalBody(el: NodeElements, node: CanvasNodeState): HTMLElement {
    const host = createElement('div', 'cnode-terminal')
    if (!this.hooks.terminals) {
      host.textContent = t('terminalUnavailable')
      return host
    }
    el.terminal = new TerminalController(
      node.id,
      this.hooks.terminals,
      node.cwd,
      {
        onAgent: (agent) => this.store.updateTerminalAgent(node.id, { agent }),
        onTitleChange: (title) => this.store.updateTerminalAgent(node.id, { oscTitle: title }),
        onActivity: (activity) => this.store.updateTerminalAgent(node.id, { activity }),
        onCommand: (command) => this.store.setNodeLastCommand(node.id, command),
      },
      node.lastCommand,
    )
    return host
  }

  private openNodeUrlExternally(id: string): void {
    const url = this.store.getState().nodes[id]?.url
    if (url) this.hooks.onOpenExternal?.(normalizeUrl(url))
  }

  private createBrowserBody(el: NodeElements, node: CanvasNodeState): HTMLElement {
    const { id } = node
    const browser = createElement('div', 'cnode-browser')
    const bar = createElement('div', 'cnode-browser-bar')
    const navButton = (key: MessageKey, icon: string, onClick: () => void): HTMLButtonElement =>
      createButton('cnode-browser-nav', t(key), onClick, icon)

    const backBtn = navButton('browserBack', icons.arrowLeft, () => this.browserGo(el, id, -1))
    const forwardBtn = navButton('browserForward', icons.arrowRight, () => this.browserGo(el, id, 1))

    const urlInput = createElement('input', 'cnode-browser-url')
    urlInput.type = 'text'
    urlInput.placeholder = t('browserAddress')
    urlInput.spellcheck = false
    urlInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      this.browserNavigate(el, id, urlInput.value)
      urlInput.blur()
    })

    const zoomLabel = createButton('cnode-browser-zoom', t('browserZoomReset'), () =>
      this.store.setNodeBrowserZoom(id, 1),
    )
    const sizeButtons = BROWSER_TEST_WIDTHS.map(([label, width, tip]) => {
      const button = createButton('cnode-browser-size', t(tip), () => this.browserFitWidth(id, width))
      button.textContent = label
      return button
    })
    bar.append(
      backBtn,
      forwardBtn,
      navButton('browserReload', icons.reload, () => this.browserReload(id)),
      urlInput,
      navButton('browserZoomOut', icons.zoomOut, () => this.browserZoomBy(id, -0.1)),
      zoomLabel,
      navButton('browserZoomIn', icons.zoomIn, () => this.browserZoomBy(id, 0.1)),
      ...sizeButtons,
      navButton('browserDevTools', icons.bug, () => this.hooks.onOpenDevTools?.()),
      navButton('browserOpenExternal', icons.externalLink, () => this.openNodeUrlExternally(id)),
    )

    const viewport = createElement('div', 'cnode-browser-viewport')
    const iframe = createElement('iframe', 'cnode-browser-frame')
    iframe.setAttribute('sandbox', BROWSER_SANDBOX)
    iframe.setAttribute('referrerpolicy', 'no-referrer-when-downgrade')
    iframe.addEventListener('focus', () => this.store.focusNode(id))
    iframe.addEventListener('load', () => this.captureBrowserFrameLocation(el, id))

    const blocked = createElement('div', 'cnode-browser-blocked')
    blocked.append(
      createElement('p', 'cnode-browser-blocked-msg', t('browserBlocked')),
      createButton('cnode-browser-blocked-open', t('browserOpenExternal'), () =>
        this.openNodeUrlExternally(id),
      ),
    )

    // frame-busting / bot checks blank the page undetectably cross-origin
    const hint = createElement('div', 'cnode-browser-hint')
    hint.append(
      createElement('span', '', t('browserHint')),
      createButton('cnode-browser-hint-open', t('browserOpenExternal'), () =>
        this.openNodeUrlExternally(id),
      ),
    )
    hint.addEventListener('animationend', () => hint.classList.remove('is-visible'))

    viewport.append(
      iframe,
      createElement('div', 'cnode-browser-blank', t('browserBlank')),
      hint,
      blocked,
    )
    browser.append(bar, viewport)

    el.iframe = iframe
    el.urlInput = urlInput
    el.browserBackBtn = backBtn
    el.browserForwardBtn = forwardBtn
    el.browserHint = hint
    el.browserZoomLabel = zoomLabel
    el.browserHistory = node.url ? [node.url] : []
    el.browserIndex = node.url ? 0 : -1
    return browser
  }

  private createFileBody(el: NodeElements, id: string): HTMLElement {
    if (!this.hooks.files) return createElement('div', 'cnode-file')
    el.fileEditor = new FileEditor(id, { store: this.store, ...this.hooks.files })
    return el.fileEditor.element
  }

  private updateNodeElement(el: NodeElements, node: CanvasNodeState, state: CanvasData): void {
    this.ensureBody(el, node)
    if (el.container.dataset.kind !== node.kind) {
      el.container.dataset.kind = node.kind
      for (const kind of NODE_KINDS) {
        const body = el.bodies[kind]
        if (body) body.hidden = kind !== node.kind
        el.kindButtons[kind].classList.toggle('is-active', kind === node.kind)
        el.kindButtons[kind].setAttribute('aria-pressed', String(kind === node.kind))
      }
      this.syncTerminalButtons(el)
    }
    if (el.terminal && el.bodies.terminal?.isConnected && node.kind === 'terminal') {
      el.terminal.mount(el.bodies.terminal)
    }

    const agentRecord = state.agents[node.id]
    this.syncAgentChrome(el, agentRecord)

    let label = ''
    if (node.kind === 'terminal') label = agentDisplayTitle(agentRecord) ?? ''
    if (node.kind === 'browser' && node.url) label = hostLabel(node.url)
    if (node.kind === 'file' && node.filePath) label = tabTitle(node.filePath)
    if (node.kind === 'window') label = el.windowPanel?.title ?? ''
    el.titleEl.textContent = label || t(NODE_KIND_LABEL[node.kind])
    el.titleEl.title = el.titleEl.textContent

    if (node.kind === 'note' && el.textarea) {
      const text = node.text ?? ''
      if (document.activeElement !== el.textarea && el.textarea.value !== text) {
        el.textarea.value = text
      }
    } else if (node.kind === 'file') {
      el.fileEditor?.refresh()
    } else if (node.kind === 'browser') {
      this.syncBrowser(el, node)
    }

    el.container.classList.toggle('is-focused', state.focusedNodeId === node.id)
  }

  private syncTerminalButtons(el: NodeElements): void {
    const isTerminal = el.container.dataset.kind === 'terminal'
    const hasCustomLaunchers =
      settings.customLaunchersGlobal.length + settings.customLaunchersWorkspace.length > 0
    for (const button of [...el.agentButtons, el.customizeBtn]) button.hidden = !isTerminal
    el.scriptsBtn.hidden = !isTerminal || this.scripts.length === 0
    el.launcherBtn.hidden = !isTerminal || !hasCustomLaunchers
  }

  refreshLaunchers(): void {
    for (const el of this.nodeEls.values()) this.syncTerminalButtons(el)
  }

  private syncAgentChrome(el: NodeElements, record: TerminalAgentState | undefined): void {
    const agent = record?.agent ?? null
    el.terminal?.setAgentPresent(!!agent)
    for (const button of el.agentButtons) button.disabled = !!agent
    el.container.classList.toggle('has-agent', !!agent)
    el.container.classList.toggle('agent-waiting', !!agent && record?.activity === 'waiting')
    if (!agent || !record) {
      el.container.style.removeProperty('--agent-color')
      return
    }
    const meta = AGENT_ACTIVITY_META[record.activity]
    el.container.style.setProperty('--agent-color', meta.color)
    // reassigning className restarts the runner's CSS animation
    const runnerClass = `cnode-agent-runner runner-${meta.runner}`
    if (el.agentRunner.className !== runnerClass) el.agentRunner.className = runnerClass
    el.agentLabel.textContent = meta.label
    el.agentBadge.title = `${AGENT_DISPLAY_NAMES[agent]} — ${t(AGENT_ACTIVITY_LABEL[record.activity])}`
  }

  private browserNavigate(el: NodeElements, id: string, raw: string): void {
    this.recordBrowserLocation(el, id, raw, false)
  }

  private recordBrowserLocation(
    el: NodeElements,
    id: string,
    raw: string,
    alreadyLoaded: boolean,
  ): void {
    const url = normalizeUrl(raw)
    if (!url) return
    if (alreadyLoaded) el.loadedUrl = url
    const hist = el.browserHistory ?? (el.browserHistory = [])
    const idx = el.browserIndex ?? -1
    if (hist[idx] !== url) {
      hist.splice(idx + 1)
      hist.push(url)
      el.browserIndex = hist.length - 1
    }
    this.store.setNodeUrl(id, url)
  }

  private onBrowserMessage = (event: MessageEvent): void => {
    const message = event.data as {
      type?: unknown
      action?: unknown
      nodeId?: unknown
      url?: unknown
      message?: unknown
    }
    if (message?.type !== 'fourTerms.browser' || typeof message.nodeId !== 'string') return
    const el = this.nodeEls.get(message.nodeId)
    if (!el?.iframe || event.source !== el.iframe.contentWindow) return

    if (message.action === 'focus') {
      this.store.focusNode(message.nodeId)
    } else if (message.action === 'location' && typeof message.url === 'string') {
      this.recordBrowserLocation(el, message.nodeId, message.url, true)
    } else if (message.action === 'navigate' && typeof message.url === 'string') {
      this.browserNavigate(el, message.nodeId, message.url)
    } else if (message.action === 'alert' && typeof message.message === 'string') {
      this.hooks.onBrowserAlert?.(message.message)
    }
  }

  private captureBrowserFrameLocation(el: NodeElements, id: string): void {
    try {
      const url = el.iframe?.contentWindow?.location.href
      if (url && url !== 'about:blank') this.recordBrowserLocation(el, id, url, true)
    } catch {
      /* cross-origin iframe — URL synchronization requires the local bridge */
    }
  }

  private browserGo(el: NodeElements, id: string, delta: number): void {
    const hist = el.browserHistory ?? []
    const idx = (el.browserIndex ?? -1) + delta
    if (idx < 0 || idx >= hist.length) return
    el.browserIndex = idx
    this.store.setNodeUrl(id, hist[idx])
  }

  private syncBrowser(el: NodeElements, node: CanvasNodeState): void {
    const url = node.url ?? ''
    if (url !== el.loadedUrl) {
      el.loadedUrl = url
      el.container.classList.toggle('browser-blank', !url)
      el.container.classList.remove('browser-blocked')
      if (!url) {
        if (el.iframe) el.iframe.src = 'about:blank'
      } else {
        void this.loadBrowserUrl(el, node.id, url)
      }
      if (url) this.flashBrowserHint(el)
    }
    if (el.urlInput && document.activeElement !== el.urlInput && el.urlInput.value !== url) {
      el.urlInput.value = url
    }
    const hist = el.browserHistory ?? []
    const idx = el.browserIndex ?? -1
    if (el.browserBackBtn) el.browserBackBtn.disabled = idx <= 0
    if (el.browserForwardBtn) el.browserForwardBtn.disabled = idx >= hist.length - 1

    const zoom = node.browserZoom ?? 1
    if (el.iframe) {
      el.iframe.style.transform = zoom === 1 ? '' : `scale(${zoom})`
      el.iframe.style.width = `${100 / zoom}%`
      el.iframe.style.height = `${100 / zoom}%`
    }
    if (el.browserZoomLabel) el.browserZoomLabel.textContent = `${Math.round(zoom * 100)}%`
  }

  private async loadBrowserUrl(el: NodeElements, id: string, url: string): Promise<void> {
    const target = normalizeUrl(url)
    let resolved = target
    try {
      resolved = (await this.hooks.onResolveBrowserUrl?.(id, target)) ?? target
    } catch {
      /* host proxy unavailable — direct iframe navigation still works */
    }
    if (el.loadedUrl !== url) return
    if (el.iframe) el.iframe.src = resolved

    if (resolved !== target || !this.hooks.onCheckEmbeddable) {
      el.embedCheckUrl = undefined
      return
    }
    el.embedCheckUrl = url
    const embeddable = await this.hooks.onCheckEmbeddable(target)
    if (el.embedCheckUrl !== url || el.loadedUrl !== url) return
    if (!embeddable && el.iframe) el.iframe.src = 'about:blank'
    el.container.classList.toggle('browser-blocked', !embeddable)
  }

  private browserReload(id: string): void {
    const node = this.store.getState().nodes[id]
    const el = this.nodeEls.get(id)
    if (!node?.url || !el) return
    el.loadedUrl = undefined
    this.syncBrowser(el, node)
  }

  runBrowserShortcut(action: BrowserShortcut): boolean {
    const state = this.store.getState()
    const id = state.focusedNodeId
    if (!id || state.nodes[id]?.kind !== 'browser') return false
    const el = this.nodeEls.get(id)
    if (!el) return false

    switch (action) {
      case 'reload':
        this.browserReload(id)
        break
      case 'location':
        el.urlInput?.focus()
        el.urlInput?.select()
        break
      case 'zoom-in':
        this.browserZoomBy(id, 0.1)
        break
      case 'zoom-out':
        this.browserZoomBy(id, -0.1)
        break
      case 'zoom-reset':
        this.store.setNodeBrowserZoom(id, 1)
        break
      case 'back':
        this.browserGo(el, id, -1)
        break
      case 'forward':
        this.browserGo(el, id, 1)
        break
    }
    return true
  }

  private browserFitWidth(id: string, width: number): void {
    const viewport = this.nodeEls.get(id)?.iframe?.parentElement
    const vw = viewport?.clientWidth ?? 0
    if (vw > 0) this.store.setNodeBrowserZoom(id, vw / width)
  }

  private browserZoomBy(id: string, delta: number): void {
    const current = this.store.getState().nodes[id]?.browserZoom ?? 1
    this.store.setNodeBrowserZoom(id, current + delta)
  }

  private flashBrowserHint(el: NodeElements): void {
    const hint = el.browserHint
    if (!hint) return
    hint.classList.remove('is-visible')
    // reflow restarts the CSS animation
    void hint.offsetWidth
    hint.classList.add('is-visible')
  }

  setScriptGroups(groups: ScriptGroup[]): void {
    this.scripts = groups
    for (const el of this.nodeEls.values()) this.syncTerminalButtons(el)
  }

  private openLauncherMenu(anchor: HTMLElement, panelId: string): void {
    this.openMenu(
      anchor,
      [
        ...settings.customLaunchersGlobal,
        ...settings.customLaunchersWorkspace,
      ],
      panelId,
    )
  }

  private openScriptMenu(anchor: HTMLElement, panelId: string): void {
    const tree = this.scripts.length > 1
    const rows: { label: string; command?: string; depth?: number }[] = []
    for (const g of this.scripts) {
      if (tree) rows.push({ label: g.dir || '.', depth: g.depth })
      for (const s of g.scripts) {
        const run = `${g.runner} run ${s}`
        rows.push({
          label: s,
          command: g.dir ? `cd ${g.dir} && ${run}` : run,
          depth: tree ? g.depth + 1 : 0,
        })
      }
    }
    this.openMenu(anchor, rows, panelId)
  }

  private openMenu(
    anchor: HTMLElement,
    items: { label: string; command?: string; depth?: number }[],
    panelId: string,
  ): void {
    const body = anchor.closest('.cnode')?.querySelector('.cnode-content')
    openContextMenu(
      anchor,
      items.map(({ label, command, depth }) => ({
        label,
        depth,
        tooltip: command,
        onSelect: command ? () => this.runInTerminal(panelId, command) : undefined,
      })),
      body?.getBoundingClientRect().height,
    )
  }

  destroy(): void {
    window.removeEventListener('message', this.onBrowserMessage)
    this.unsubscribe()
    for (const [id, el] of this.nodeEls) {
      this.releaseNode(id, el)
    }
    this.nodeEls.clear()
  }
}
