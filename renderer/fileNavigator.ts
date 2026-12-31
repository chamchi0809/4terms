import { decodeDiffTab } from '../shared/protocol'
import { confirmDialog } from './confirmDialog'
import type { Documents } from './documents'
import { t } from './i18n'
import type { CanvasStore } from './store'
import { fileBaseName, fileTabsOf, visiblePanels } from './types'

export function filePathOfTab(tab: string): string {
  return decodeDiffTab(tab)?.filePath ?? tab
}

// right column first: the left one holds the terminals used most
const SLOT_PREFERENCE = [1, 3, 0, 2]

/** 1-based, on a single line. */
export interface TextSelection {
  line: number
  column: number
  length: number
}

export class FileNavigator {
  onSelect?: (panelId: string, tab: string, selection: TextSelection) => void
  private lastFilePanelId: string | null = null

  constructor(
    private readonly store: CanvasStore,
    private readonly documents: Documents,
  ) {
    store.subscribe(({ nodes, focusedNodeId }, previous) => {
      if (focusedNodeId && nodes[focusedNodeId]?.kind === 'file') this.lastFilePanelId = focusedNodeId
      if (nodes !== previous.nodes) this.documents.releaseUnused(this.openPaths())
    })
  }

  private openPaths(exceptPanelId?: string, exceptTabs: string[] = []): Set<string> {
    const tabs = Object.values(this.store.getState().nodes).flatMap((node) =>
      fileTabsOf(node).openFiles.filter(
        (tab) => node.id !== exceptPanelId || !exceptTabs.includes(tab),
      ),
    )
    return new Set(tabs.map(filePathOfTab))
  }

  private panelFor(tab: string): string | null {
    const { nodes, agents, focusedNodeId } = this.store.getState()
    const space = this.store.activeSpace()
    if (!space) return null
    const visible = visiblePanels(space)
    const filePanels = visible.filter((id) => nodes[id]?.kind === 'file')
    const showing = filePanels.find((id) => fileTabsOf(nodes[id]).openFiles.includes(tab))
    if (showing) return showing
    for (const id of [focusedNodeId, this.lastFilePanelId]) {
      if (id && filePanels.includes(id)) return id
    }
    if (filePanels.length > 0) return filePanels[0]

    const isReplaceable = (id: string): boolean => {
      const node = nodes[id]
      if (!node || id === focusedNodeId) return false
      if (node.kind === 'terminal') return !agents[id]?.agent
      return node.kind === 'note' ? !node.text?.trim() : !node.url
    }
    const byPreference = SLOT_PREFERENCE.map((slot) => space.panels[slot]).filter((id) =>
      visible.includes(id),
    )
    return byPreference.find(isReplaceable) ?? focusedNodeId ?? byPreference[0] ?? null
  }

  open(
    tab: string,
    options: { panelId?: string; isPreview?: boolean; selection?: TextSelection } = {},
  ): void {
    const panelId = options.panelId ?? this.panelFor(tab)
    if (!panelId) return
    this.store.openTab(panelId, tab, { isPreview: options.isPreview })
    if (options.selection) this.onSelect?.(panelId, tab, options.selection)
  }

  async close(panelId: string, tabs: string[]): Promise<void> {
    const stillOpen = this.openPaths(panelId, tabs)
    const unsaved = [...new Set(tabs.map(filePathOfTab))].filter(
      (filePath) => this.documents.isDirty(filePath) && !stillOpen.has(filePath),
    )
    if (unsaved.length > 0) {
      const choice = await confirmDialog(
        unsaved.length === 1
          ? t('unsavedOne', fileBaseName(unsaved[0]))
          : t('unsavedMany', unsaved.length),
        t('unsavedDetail'),
        [
          { value: 'save', label: t('save') },
          { value: 'discard', label: t('dontSave'), isDanger: true },
        ],
      )
      if (!choice) return
      for (const filePath of unsaved) {
        if (choice === 'discard') this.documents.discard(filePath)
        else if (!(await this.documents.save(filePath))) return
      }
    }
    for (const tab of tabs) this.store.closeTab(panelId, tab)
  }
}
