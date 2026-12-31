import {
  activeAfterMove,
  activeAfterRemove,
  clampSplit,
  fileTabsOf,
  normalizeSpaces,
  PANELS_PER_SPACE,
  pathAfterRename,
  visiblePanels,
  withTabClosed,
  withTabOpened,
} from './types'
import type {
  AgentActivity,
  AgentKind,
  CanvasDocument,
  CanvasNodeId,
  CanvasNodeState,
  DockState,
  NodeKind,
  SpaceLayout,
  TerminalAgentState,
} from './types'

export interface CanvasData {
  nodes: Record<CanvasNodeId, CanvasNodeState>
  dock: DockState
  focusedNodeId: CanvasNodeId | null
  /** Bumped on every focus, so re-focusing the same panel still notifies. */
  focusEpoch: number
  /** Not persisted. */
  agents: Record<CanvasNodeId, TerminalAgentState>
}

export type Listener = (data: CanvasData, prev: CanvasData) => void

export type PanelContent = Partial<Omit<CanvasNodeState, 'id' | 'kind'>>

function createId(): string {
  return crypto.randomUUID()
}

/** set() merges shallowly and keeps the identity of untouched slices (Zustand
 *  semantics): `next.nodes !== prev.nodes` means a node changed. */
export class CanvasStore {
  private data: CanvasData = {
    nodes: {},
    dock: { spaces: [], active: 0 },
    focusedNodeId: null,
    focusEpoch: 0,
    agents: {},
  }
  private listeners = new Set<Listener>()

  getState(): CanvasData {
    return this.data
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private set(partial: Partial<CanvasData>): void {
    const prev = this.data
    this.data = { ...this.data, ...partial }
    for (const listener of this.listeners) listener(this.data, prev)
  }

  private patchNode(id: CanvasNodeId, patch: Partial<CanvasNodeState>): void {
    const node = this.data.nodes[id]
    if (!node) return
    const keys = Object.keys(patch) as (keyof CanvasNodeState)[]
    if (keys.every((key) => node[key] === patch[key])) return
    this.set({ nodes: { ...this.data.nodes, [id]: { ...node, ...patch } } })
  }


  setPanelKind(id: CanvasNodeId, kind: NodeKind, content: PanelContent = {}): void {
    this.patchNode(id, { kind, ...content })
    this.focusNode(id)
  }

  openTab(id: CanvasNodeId, tab: string, options: { isPreview?: boolean; index?: number } = {}): void {
    const node = this.data.nodes[id]
    if (!node) return
    this.setPanelKind(id, 'file', { ...withTabOpened(fileTabsOf(node), tab, options) })
  }

  closeTab(id: CanvasNodeId, tab: string): void {
    const node = this.data.nodes[id]
    if (node) this.patchNode(id, { ...withTabClosed(fileTabsOf(node), tab) })
  }

  activateTab(id: CanvasNodeId, tab: string): void {
    this.patchNode(id, { filePath: tab })
  }

  pinTab(id: CanvasNodeId, tab: string): void {
    if (this.data.nodes[id]?.previewFile === tab) this.patchNode(id, { previewFile: undefined })
  }

  moveTab(tab: string, fromId: CanvasNodeId, toId: CanvasNodeId, index?: number): void {
    this.openTab(toId, tab, { index })
    if (fromId !== toId) this.closeTab(fromId, tab)
  }

  renameFilePaths(from: string, to: string): void {
    const renamed = Object.entries(this.data.nodes).map(([id, node]): [string, CanvasNodeState] => {
      const tabs = fileTabsOf(node)
      const openFiles = tabs.openFiles.map((tab) => pathAfterRename(tab, from, to))
      if (openFiles.every((tab, index) => tab === tabs.openFiles[index])) return [id, node]
      return [
        id,
        {
          ...node,
          openFiles,
          filePath: tabs.filePath && pathAfterRename(tabs.filePath, from, to),
          previewFile: tabs.previewFile && pathAfterRename(tabs.previewFile, from, to),
        },
      ]
    })
    this.set({ nodes: Object.fromEntries(renamed) })
  }

  setNodeText(id: CanvasNodeId, text: string): void {
    this.patchNode(id, { text })
  }

  setNodeUrl(id: CanvasNodeId, url: string): void {
    this.patchNode(id, { url })
  }

  setNodeBrowserZoom(id: CanvasNodeId, zoom: number): void {
    // QHD in a 640px panel = 0.25
    this.patchNode(id, { browserZoom: Math.min(3, Math.max(0.1, Math.round(zoom * 100) / 100)) })
  }

  setNodeLastCommand(id: CanvasNodeId, command: string): void {
    this.patchNode(id, { lastCommand: command })
  }

  focusNode(id: CanvasNodeId): void {
    if (!this.data.nodes[id]) return
    const { spaces, active } = this.data.dock
    const hiddenIn = spaces.find(
      (space) => space.panels.includes(id) && !visiblePanels(space).includes(id),
    )
    this.set({
      focusedNodeId: id,
      focusEpoch: this.data.focusEpoch + 1,
      ...(hiddenIn && {
        dock: {
          active,
          spaces: spaces.map((space) =>
            space === hiddenIn ? { ...space, singlePanel: id } : space,
          ),
        },
      }),
    })
  }

  unfocus(): void {
    this.set({ focusedNodeId: null })
  }

  updateTerminalAgent(
    id: CanvasNodeId,
    patch: { agent?: AgentKind | null; activity?: AgentActivity; oscTitle?: string },
  ): void {
    if (!this.data.nodes[id]) return
    const prev: TerminalAgentState = this.data.agents[id] ?? { agent: null, activity: 'idle' }
    let next = prev
    if (patch.agent !== undefined && patch.agent !== next.agent) {
      next = {
        ...next,
        agent: patch.agent,
        agentSince: patch.agent ? Date.now() : undefined,
        activity: patch.agent ? next.activity : 'idle',
      }
    }
    if (patch.activity !== undefined && patch.activity !== next.activity) {
      next = { ...next, activity: patch.activity }
    }
    if (patch.oscTitle !== undefined && patch.oscTitle !== next.oscTitle) {
      next = { ...next, oscTitle: patch.oscTitle, oscTitleAt: Date.now() }
    }
    if (next !== prev) this.set({ agents: { ...this.data.agents, [id]: next } })
  }


  activeSpace(): SpaceLayout | undefined {
    return this.data.dock.spaces[this.data.dock.active]
  }

  addSpace(index: number): SpaceLayout {
    const created = Array.from(
      { length: PANELS_PER_SPACE },
      (): CanvasNodeState => ({ kind: 'terminal', id: createId() }),
    )
    const space: SpaceLayout = {
      id: createId(),
      panels: created.map((node) => node.id),
      splitX: 0.5,
      splitY: 0.5,
    }
    const spaces = [...this.data.dock.spaces]
    spaces.splice(index, 0, space)
    this.set({
      nodes: {
        ...this.data.nodes,
        ...Object.fromEntries(created.map((node) => [node.id, node])),
      },
      dock: { spaces, active: index },
      focusedNodeId: created[0].id,
      focusEpoch: this.data.focusEpoch + 1,
    })
    return space
  }

  removeSpace(index: number): void {
    const { spaces, active } = this.data.dock
    const removed = spaces[index]
    if (!removed || spaces.length <= 1) return
    const survives = ([id]: [string, unknown]): boolean => !removed.panels.includes(id)
    const remaining = spaces.filter((space) => space !== removed)
    const { focusedNodeId } = this.data
    this.set({
      nodes: Object.fromEntries(Object.entries(this.data.nodes).filter(survives)),
      agents: Object.fromEntries(Object.entries(this.data.agents).filter(survives)),
      dock: { spaces: remaining, active: activeAfterRemove(active, index, remaining.length) },
      focusedNodeId:
        focusedNodeId && removed.panels.includes(focusedNodeId) ? null : focusedNodeId,
    })
  }

  moveSpace(from: number, to: number): void {
    const spaces = [...this.data.dock.spaces]
    if (from === to || !spaces[from] || !spaces[to]) return
    spaces.splice(to, 0, ...spaces.splice(from, 1))
    this.set({ dock: { spaces, active: activeAfterMove(this.data.dock.active, from, to) } })
  }

  setActiveSpace(index: number): void {
    const { spaces, active } = this.data.dock
    if (index === active || !spaces[index]) return
    this.set({ dock: { spaces, active: index }, focusedNodeId: null })
  }

  /** Switches the active space between all four panels and only the focused one. */
  toggleSinglePanel(): void {
    const { spaces, active } = this.data.dock
    const current = spaces[active]
    if (!current) return
    const { focusedNodeId } = this.data
    const target =
      current.singlePanel ??
      current.panels.find((id) => id === focusedNodeId) ??
      current.panels[0]
    const singlePanel = current.singlePanel ? undefined : target
    this.set({
      dock: {
        active,
        spaces: spaces.map((space) => (space === current ? { ...space, singlePanel } : space)),
      },
      focusedNodeId: target,
      focusEpoch: this.data.focusEpoch + 1,
    })
  }

  setSplit(spaceId: string, splitX: number, splitY: number): void {
    const { spaces, active } = this.data.dock
    this.set({
      dock: {
        active,
        spaces: spaces.map((space) =>
          space.id === spaceId
            ? { ...space, splitX: clampSplit(splitX), splitY: clampSplit(splitY) }
            : space,
        ),
      },
    })
  }


  loadDocument(document: Partial<CanvasDocument> | null): void {
    const nodes: Record<CanvasNodeId, CanvasNodeState> = {}
    for (const [id, node] of Object.entries(document?.nodes ?? {})) {
      nodes[id] = { ...node, id }
    }
    const spaces = normalizeSpaces(document?.dock?.spaces, Object.keys(nodes), createId, () => {
      const id = createId()
      nodes[id] = { id, kind: 'terminal' }
      return id
    })
    const requestedActive = Number(document?.dock?.active) || 0
    const visible = spaces.flatMap(visiblePanels)
    this.set({
      nodes,
      dock: { spaces, active: Math.min(Math.max(0, requestedActive), spaces.length - 1) },
      focusedNodeId: visible.find((id) => id === document?.focusedNodeId) ?? visible[0],
      focusEpoch: this.data.focusEpoch + 1,
      agents: {},
    })
  }

  toDocument(): CanvasDocument {
    return {
      version: 3,
      nodes: this.data.nodes,
      dock: this.data.dock,
      focusedNodeId: this.data.focusedNodeId,
    }
  }
}
