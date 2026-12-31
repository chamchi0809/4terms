import type { NodeKind } from './types'

import note from '@tabler/icons/outline/note.svg'
import terminal from '@tabler/icons/outline/terminal-2.svg'
import zoomOut from '@tabler/icons/outline/zoom-out.svg'
import zoomIn from '@tabler/icons/outline/zoom-in.svg'
import x from '@tabler/icons/outline/x.svg'
import file from '@tabler/icons/outline/file.svg'
import sparkles from '@tabler/icons/outline/sparkles.svg'
import brandOpenai from '@tabler/icons/outline/brand-openai.svg'
import world from '@tabler/icons/outline/world.svg'
import arrowLeft from '@tabler/icons/outline/arrow-left.svg'
import arrowRight from '@tabler/icons/outline/arrow-right.svg'
import reload from '@tabler/icons/outline/reload.svg'
import externalLink from '@tabler/icons/outline/external-link.svg'
import bug from '@tabler/icons/outline/bug.svg'
import settings from '@tabler/icons/outline/settings.svg'
import plus from '@tabler/icons/outline/plus.svg'
import trash from '@tabler/icons/outline/trash.svg'
import rocket from '@tabler/icons/outline/rocket.svg'
import playerPlay from '@tabler/icons/outline/player-play.svg'
import chevronLeft from '@tabler/icons/outline/chevron-left.svg'
import chevronRight from '@tabler/icons/outline/chevron-right.svg'
import plugConnectedX from '@tabler/icons/outline/plug-connected-x.svg'
import refresh from '@tabler/icons/outline/refresh.svg'
import brandGithub from '@tabler/icons/outline/brand-github.svg'
import refreshAlert from '@tabler/icons/outline/refresh-alert.svg'
import fileText from '@tabler/icons/outline/file-text.svg'
import arrowBackUp from '@tabler/icons/outline/arrow-back-up.svg'
import arrowDown from '@tabler/icons/outline/arrow-down.svg'
import arrowUp from '@tabler/icons/outline/arrow-up.svg'
import check from '@tabler/icons/outline/check.svg'
import chevronDown from '@tabler/icons/outline/chevron-down.svg'
import cloudDown from '@tabler/icons/outline/cloud-down.svg'
import deviceFloppy from '@tabler/icons/outline/device-floppy.svg'
import filePlus from '@tabler/icons/outline/file-plus.svg'
import files from '@tabler/icons/outline/files.svg'
import fold from '@tabler/icons/outline/fold.svg'
import folderOpen from '@tabler/icons/outline/folder-open.svg'
import folderPlus from '@tabler/icons/outline/folder-plus.svg'
import gitBranch from '@tabler/icons/outline/git-branch.svg'
import gitCommit from '@tabler/icons/outline/git-commit.svg'
import appWindow from '@tabler/icons/outline/app-window.svg'
import unlink from '@tabler/icons/outline/unlink.svg'
import search from '@tabler/icons/outline/search.svg'
import layoutGrid from '@tabler/icons/outline/layout-grid.svg'
import square from '@tabler/icons/outline/square.svg'
import minus from '@tabler/icons/outline/minus.svg'

export const nodeKindIcons: Record<NodeKind, string> = {
  note,
  terminal,
  browser: world,
  file,
  window: appWindow,
}

export const icons = {
  arrowBackUp,
  arrowDown,
  arrowUp,
  check,
  chevronDown,
  cloudDown,
  deviceFloppy,
  filePlus,
  files,
  fold,
  folderOpen,
  folderPlus,
  gitBranch,
  gitCommit,
  layoutGrid,
  minus,
  arrowLeft,
  arrowRight,
  brandGithub,
  brandOpenai,
  bug,
  chevronLeft,
  chevronRight,
  externalLink,
  fileText,
  playerPlay,
  plugConnectedX,
  plus,
  refresh,
  refreshAlert,
  reload,
  rocket,
  settings,
  sparkles,
  square,
  trash,
  unlink,
  search,
  x,
  zoomIn,
  zoomOut,
} as const
