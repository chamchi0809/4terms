import type { GitContext } from './protocol'

/** Titles and visibility follow VS Code's built-in git extension (10.0). */
export interface GitCommandState extends GitContext {
  isRepository: boolean
  file: {
    kind: 'file' | 'working' | 'staged' | 'merge' | 'other'
    isChanged: boolean
    isConflicted: boolean
  } | null
}

type Condition = (state: GitCommandState) => boolean

const repository: Condition = (state) => state.isRepository
const file: Condition = (state) => state.isRepository && state.file !== null
const changedFile: Condition = (state) =>
  state.isRepository && !!state.file && (state.file.isChanged || state.file.kind !== 'file')
const conflictedFile: Condition = (state) => state.isRepository && !!state.file?.isConflicted
const workingFile: Condition = (state) =>
  state.isRepository && (state.file?.kind === 'file' || state.file?.kind === 'working')
const workingDiff: Condition = (state) => state.isRepository && state.file?.kind === 'working'
const stagedDiff: Condition = (state) => state.isRepository && state.file?.kind === 'staged'
const during =
  (operation: GitContext['operations'][number]): Condition =>
  (state) =>
    state.isRepository && state.operations.includes(operation)

export const GIT_COMMANDS = [
  ['clone', 'Clone', () => true],
  ['cloneRecursive', 'Clone (Recursive)', () => true],
  ['init', 'Initialize Repository', () => true],
  ['openRepository', 'Open Repository', () => true],
  ['reopenClosedRepositories', 'Reopen Closed Repositories...', (state) => state.isClosed],
  ['close', 'Close Repository', repository],
  ['refresh', 'Refresh', repository],
  ['compareWithWorkspace', 'Compare with Workspace', repository],
  ['openChange', 'Open Changes', repository],
  ['openAllChanges', 'Open All Changes', repository],
  ['openFile', 'Open File', changedFile],
  ['openHEADFile', 'Open File (HEAD)', changedFile],
  ['stage', 'Stage Changes', repository],
  ['stageAll', 'Stage All Changes', repository],
  ['stageAllTracked', 'Stage All Tracked Changes', repository],
  ['stageAllUntracked', 'Stage All Untracked Changes', repository],
  ['stageAllMerge', 'Stage All Merge Changes', repository],
  ['stageSelectedRanges', 'Stage Selected Ranges', workingFile],
  ['stageHunk', 'Stage Block', workingDiff],
  ['stageSelection', 'Stage Selection', workingDiff],
  ['revertSelectedRanges', 'Revert Selected Ranges', workingFile],
  ['unstage', 'Unstage Changes', repository],
  ['unstageAll', 'Unstage All Changes', repository],
  ['unstageSelectedRanges', 'Unstage Selected Ranges', stagedDiff],
  ['clean', 'Discard Changes', repository],
  ['cleanAll', 'Discard All Changes', repository],
  ['cleanAllTracked', 'Discard All Tracked Changes', repository],
  ['cleanAllUntracked', 'Discard All Untracked Changes', repository],
  ['rename', 'Rename', file],
  ['delete', 'Delete', file],
  ['commit', 'Commit', repository],
  ['commitAmend', 'Commit (Amend)', repository],
  ['commitSigned', 'Commit (Signed Off)', repository],
  ['commitStaged', 'Commit Staged', repository],
  ['commitEmpty', 'Commit Empty', repository],
  ['commitStagedSigned', 'Commit Staged (Signed Off)', repository],
  ['commitStagedAmend', 'Commit Staged (Amend)', repository],
  ['commitAll', 'Commit All', repository],
  ['commitAllSigned', 'Commit All (Signed Off)', repository],
  ['commitAllAmend', 'Commit All (Amend)', repository],
  ['commitNoVerify', 'Commit (No Verify)', repository],
  ['commitStagedNoVerify', 'Commit Staged (No Verify)', repository],
  ['commitEmptyNoVerify', 'Commit Empty (No Verify)', repository],
  ['commitStagedSignedNoVerify', 'Commit Staged (Signed Off, No Verify)', repository],
  ['commitAmendNoVerify', 'Commit (Amend, No Verify)', repository],
  ['commitSignedNoVerify', 'Commit (Signed Off, No Verify)', repository],
  ['commitStagedAmendNoVerify', 'Commit Staged (Amend, No Verify)', repository],
  ['commitAllNoVerify', 'Commit All (No Verify)', repository],
  ['commitAllSignedNoVerify', 'Commit All (Signed Off, No Verify)', repository],
  ['commitAllAmendNoVerify', 'Commit All (Amend, No Verify)', repository],
  ['undoCommit', 'Undo Last Commit', repository],
  ['checkout', 'Checkout to...', repository],
  ['checkoutDetached', 'Checkout to (Detached)...', repository],
  ['branch', 'Create Branch...', repository],
  ['branchFrom', 'Create Branch From...', repository],
  ['deleteBranch', 'Delete Branch...', repository],
  ['deleteRemoteBranch', 'Delete Remote Branch...', repository],
  ['renameBranch', 'Rename Branch...', repository],
  ['merge', 'Merge...', repository],
  ['mergeAbort', 'Abort Merge', during('merge')],
  ['rebase', 'Rebase Branch...', repository],
  ['createTag', 'Create Tag...', repository],
  ['deleteTag', 'Delete Tag...', repository],
  ['migrateWorktreeChanges', 'Migrate Worktree Changes...', repository],
  ['createWorktree', 'Create Worktree...', repository],
  ['deleteWorktree', 'Delete Worktree...', repository],
  ['deleteRemoteTag', 'Delete Remote Tag...', repository],
  ['fetch', 'Fetch', repository],
  ['fetchPrune', 'Fetch (Prune)', repository],
  ['fetchAll', 'Fetch From All Remotes', repository],
  ['pull', 'Pull', repository],
  ['pullRebase', 'Pull (Rebase)', repository],
  ['pullFrom', 'Pull from...', repository],
  ['push', 'Push', repository],
  ['pushForce', 'Push (Force)', repository],
  ['pushTo', 'Push to...', repository],
  ['pushToForce', 'Push to... (Force)', repository],
  ['pushTags', 'Push Tags', repository],
  ['pushWithTags', 'Push (Follow Tags)', repository],
  ['pushWithTagsForce', 'Push (Follow Tags, Force)', repository],
  ['cherryPick', 'Cherry Pick...', repository],
  ['cherryPickAbort', 'Abort Cherry Pick', during('cherryPick')],
  ['addRemote', 'Add Remote...', repository],
  ['removeRemote', 'Remove Remote', repository],
  ['sync', 'Sync', repository],
  ['syncRebase', 'Sync (Rebase)', repository],
  ['publish', 'Publish Branch...', repository],
  ['showOutput', 'Show Git Output', () => true],
  ['ignore', 'Add to .gitignore', file],
  ['stashIncludeUntracked', 'Stash (Include Untracked)', repository],
  ['stash', 'Stash', repository],
  ['stashStaged', 'Stash Staged', repository],
  ['stashPop', 'Pop Stash...', repository],
  ['stashPopLatest', 'Pop Latest Stash', repository],
  ['stashApply', 'Apply Stash...', repository],
  ['stashApplyLatest', 'Apply Latest Stash', repository],
  ['stashDrop', 'Drop Stash...', repository],
  ['stashDropAll', 'Drop All Stashes...', repository],
  ['stashView', 'View Stash...', repository],
  ['rebaseAbort', 'Abort Rebase', during('rebase')],
  ['closeAllDiffEditors', 'Close All Diff Editors', repository],
  ['closeAllUnmodifiedEditors', 'Close All Unmodified Editors', repository],
  ['acceptMerge', 'Complete Merge', conflictedFile],
  ['openMergeEditor', 'Resolve in Merge Editor', conflictedFile],
  ['runGitMerge', 'Compute Conflicts With Git', conflictedFile],
  ['runGitMergeDiff3', 'Compute Conflicts With Git (Diff3)', conflictedFile],
  ['manageUnsafeRepositories', 'Manage Unsafe Repositories', (state) => !!state.unsafeRepository],
  [
    'openRepositoriesInParentFolders',
    'Open Repositories In Parent Folders',
    (state) => state.isRepository && !!state.parentRepository,
  ],
  ['viewChanges', 'Open Changes (All Files)', repository],
  ['viewStagedChanges', 'Open Staged Changes', repository],
  ['viewUntrackedChanges', 'Open Untracked Changes', repository],
  ['blameEditorDecoration', 'Toggle Git Blame Editor Decoration', () => true],
  ['blameStatusBarItem', 'Toggle Git Blame Status Bar Item', () => true],
] as const satisfies ReadonlyArray<readonly [string, string, Condition]>

export type GitCommandId = (typeof GIT_COMMANDS)[number][0]

export function availableGitCommands(
  state: GitCommandState,
): Array<{ id: GitCommandId; label: string }> {
  return GIT_COMMANDS.filter(([, , isAvailable]) => isAvailable(state)).map(([id, title]) => ({
    id,
    label: `Git: ${title}`,
  }))
}
