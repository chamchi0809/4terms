import type { GitCommandId, GitCommandState } from '../shared/gitCommands'
import { availableGitCommands } from '../shared/gitCommands'
import type { LineChange } from '../shared/lineChanges'
import { applyLineChanges, invertLineChanges, selectLineChanges } from '../shared/lineChanges'
import type { DiffTab, GitChange, GitContext, GitStatus } from '../shared/protocol'
import { decodeDiffTab, encodeDiffTab } from '../shared/protocol'
import { toggleBlame } from './blame'
import { confirmDialog } from './confirmDialog'
import type { ConfirmChoice } from './confirmDialog'
import type { Documents } from './documents'
import { errorText } from './dom'
import type { FileEditor } from './fileEditor'
import type { FileNavigator } from './fileNavigator'
import { filePathOfTab } from './fileNavigator'
import type { GitState } from './gitState'
import { showNotice } from './notices'
import type { Palette, PaletteChoice } from './palette'
import type { SourceControlView } from './sourceControl'
import type { CanvasStore } from './store'
import { fileBaseName, fileTabsOf } from './types'

const MANY_FILES = 15
const CONFLICT_MARKER = /^(<{7}|>{7})( |$)/m
const HEADS = 'refs/heads'
const REMOTES = 'refs/remotes'
const TAGS = 'refs/tags'

interface Reference {
  /** Without the refs/heads, refs/remotes or refs/tags part. */
  name: string
  kind: 'head' | 'remote' | 'tag'
  isCurrent: boolean
  hash: string
}

interface Worktree {
  path: string
  branch: string | null
}

interface CommitOptions {
  /** undefined: everything, but only when nothing is staged. */
  all?: boolean
  amend?: boolean
  signoff?: boolean
  empty?: boolean
  noVerify?: boolean
}

export interface GitCommandHooks {
  store: CanvasStore
  documents: Documents
  navigator: FileNavigator
  gitState: GitState
  sourceControl: SourceControlView
  palette: Palette
  focusedFile: () => { panelId: string; tab: string } | null
  focusedFileEditor: () => FileEditor | undefined
  openFolder: (folder: string) => void
  onRepositoryChanged: () => void
}

/** Dismissed prompt: the command ends without a message. */
class Cancelled extends Error {}

const request = window.hostBridge.request.bind(window.hostBridge)
const git = (...args: string[]): Promise<string> => request('git.run', args)
const info = (text: string): void => showNotice('info', text)

const isUntracked = (change: GitChange): boolean => change.code === '?'
const samePath = (left: string, right: string): boolean => {
  const normalized = (path: string): string => path.replaceAll('\\', '/').replace(/\/$/, '')
  return window.hostBridge.platform === 'win32'
    ? normalized(left).toLowerCase() === normalized(right).toLowerCase()
    : normalized(left) === normalized(right)
}

async function confirm(title: string, detail: string, label: string, isDanger = false): Promise<void> {
  await choose(title, detail, [{ value: 'yes', label, isDanger }])
}

/** False when git found nothing to stash: popping then would take an unrelated stash. */
async function pushStash(args: string[] = [], worktree = '.'): Promise<boolean> {
  const latest = (): Promise<string> => git('for-each-ref', '--format=%(objectname)', 'refs/stash')
  const before = await latest()
  // --include-untracked cleans up with the magic pathspec `:/`
  await git('--no-literal-pathspecs', '-C', worktree, 'stash', 'push', ...args)
  return (await latest()) !== before
}

async function choose<Value extends string>(
  title: string,
  detail: string,
  choices: ConfirmChoice<Value>[],
): Promise<Value> {
  const value = await confirmDialog(title, detail, choices, 'Cancel')
  if (value === null) throw new Cancelled()
  return value
}

export class GitCommands {
  private context: GitContext = {
    hasFolder: false,
    root: null,
    isClosed: false,
    operations: [],
    parentRepository: null,
    unsafeRepository: null,
  }

  constructor(private readonly hooks: GitCommandHooks) {
    hooks.gitState.subscribe(() => void this.refreshContext())
    void this.refreshContext()
  }

  private async refreshContext(): Promise<void> {
    this.context = await request('git.context').catch(() => this.context)
  }

  available(): Array<{ id: GitCommandId; label: string }> {
    return availableGitCommands({
      ...this.context,
      isRepository: !!this.context.root && !this.context.isClosed,
      file: this.focusedFileState(),
    })
  }

  private focusedFileState(): GitCommandState['file'] {
    const focused = this.hooks.focusedFile()
    if (!focused) return null
    const { status } = this.hooks.gitState
    const filePath = filePathOfTab(focused.tab)
    const isAmong = (changes?: GitChange[]): boolean =>
      !!changes?.some((change) => change.filePath === filePath)
    const source = decodeDiffTab(focused.tab)?.source
    const isConflicted = isAmong(status?.conflicts)
    return {
      kind: !source
        ? 'file'
        : source === 'working' || source === 'staged' || source === 'merge'
          ? source
          : 'other',
      isChanged: isConflicted || isAmong(status?.staged) || isAmong(status?.unstaged),
      isConflicted,
    }
  }

  async run(id: GitCommandId): Promise<void> {
    try {
      await this.handlers[id]()
    } catch (error) {
      if (!(error instanceof Cancelled)) showNotice('error', errorText(error))
    }
  }

  // ---- prompts ----

  private async ask(placeholder: string, initialValue = '', isRequired = true): Promise<string> {
    const value = await this.hooks.palette.ask({ placeholder, initialValue, isRequired })
    if (value === null) throw new Cancelled()
    return value
  }

  private async pick<Value>(placeholder: string, choices: PaletteChoice<Value>[]): Promise<Value> {
    const picked = await this.hooks.palette.pick(placeholder, choices)
    if (!picked) throw new Cancelled()
    return picked.value
  }

  private async askBranchName(initialValue = ''): Promise<string> {
    const name = await this.ask('Please provide a new branch name', initialValue)
    return name.replace(/\s+/g, '-')
  }

  // ---- state ----

  private get status(): GitStatus {
    const { status } = this.hooks.gitState
    if (!status) throw new Error('There is no open repository.')
    return status
  }

  private async freshStatus(): Promise<GitStatus> {
    const status = await request('git.status')
    if (!status) throw new Error('There is no open repository.')
    return status
  }

  private get branchName(): string {
    const { branch } = this.status
    if (!branch) throw new Error('Please check out a branch first: HEAD is detached.')
    return branch
  }

  /** Runs one git operation and reports its failure. */
  private async mutate(operation: () => Promise<unknown>): Promise<void> {
    const isDone = await this.hooks.sourceControl.run(operation)
    this.hooks.documents.onFilesChanged(null)
    this.hooks.onRepositoryChanged()
    if (!isDone) throw new Cancelled()
  }

  /** For operations that stop on conflicts, where git's own output is misleading. */
  private async mutateMerging(operation: () => Promise<unknown>): Promise<void> {
    await this.mutate(async () => {
      try {
        await operation()
      } catch (error) {
        const { conflicts } = await this.freshStatus()
        if (conflicts.length === 0) throw error
        throw new Error(
          'There are merge conflicts. Please resolve them before committing your changes.',
        )
      }
    })
  }

  private async remotes(): Promise<string[]> {
    return (await git('remote')).split('\n').filter(Boolean)
  }

  private async pickRemote(placeholder: string, purpose: string): Promise<string> {
    const remotes = await this.remotes()
    if (remotes.length === 0) {
      throw new Error(`Your repository has no remotes configured to ${purpose}.`)
    }
    if (remotes.length === 1) return remotes[0]
    return this.pick(placeholder, remotes.map((remote) => ({ label: remote, value: remote })))
  }

  private async requireRemotes(purpose: string): Promise<void> {
    if ((await this.remotes()).length === 0) {
      throw new Error(`Your repository has no remotes configured to ${purpose}.`)
    }
  }

  private async references(...patterns: string[]): Promise<Reference[]> {
    const output = await git(
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname)%09%(HEAD)%09%(objectname:short)%09%(symref)',
      ...patterns,
    )
    const references = output.split('\n').flatMap((line): Reference[] => {
      const [refname, head, hash, symref] = line.split('\t')
      const match = /^refs\/(heads|remotes|tags)\/(.+)$/.exec(refname)
      if (!match || symref) return []
      const kind = match[1] === 'heads' ? 'head' : match[1] === 'remotes' ? 'remote' : 'tag'
      return [{ name: match[2], kind, isCurrent: head === '*', hash }]
    })
    const order = ['head', 'remote', 'tag']
    return references.sort((left, right) => order.indexOf(left.kind) - order.indexOf(right.kind))
  }

  private referenceChoices(references: Reference[]): PaletteChoice<Reference>[] {
    const kinds = { head: 'branch', remote: 'remote branch', tag: 'tag' }
    return references.map((reference) => ({
      label: reference.name,
      note: `${kinds[reference.kind]} ${reference.hash}`,
      value: reference,
    }))
  }

  private async pickReference(placeholder: string, references: Reference[]): Promise<Reference> {
    if (references.length === 0) throw new Error('There is nothing to choose from.')
    return this.pick(placeholder, this.referenceChoices(references))
  }

  /** Full name: a branch and a tag may share the short one. */
  private fullName({ kind, name }: Reference): string {
    return `${{ head: HEADS, remote: REMOTES, tag: TAGS }[kind]}/${name}`
  }

  /** Remote names may contain slashes. */
  private async splitRemoteBranch(name: string): Promise<{ remote: string; branch: string }> {
    const remote = (await this.remotes())
      .filter((candidate) => name.startsWith(`${candidate}/`))
      .sort((left, right) => right.length - left.length)[0]
    if (!remote) throw new Error(`No remote matches "${name}".`)
    return { remote, branch: name.slice(remote.length + 1) }
  }

  // ---- files ----

  /** The focused file's changes in the given lists, or one the user picks. */
  private async targetChanges(placeholder: string, changes: GitChange[]): Promise<GitChange[]> {
    const focused = this.hooks.focusedFile()
    const filePath = focused && filePathOfTab(focused.tab)
    const ofFocused = changes.filter((change) => change.filePath === filePath)
    if (ofFocused.length > 0) return ofFocused
    if (changes.length === 0) throw new Error('There are no such changes.')
    return [
      await this.pick(
        placeholder,
        changes.map((change) => ({ label: change.path, note: change.code, value: change })),
      ),
    ]
  }

  private focusedPath(): string {
    const focused = this.hooks.focusedFile()
    if (!focused) throw new Error('No file is focused.')
    return filePathOfTab(focused.tab)
  }

  private async repositoryPath(filePath: string): Promise<string> {
    const path = await request('git.repositoryPath', filePath)
    if (!path) throw new Error(`${fileBaseName(filePath)} is outside the repository.`)
    return path
  }

  private changeOf(filePath: string): GitChange | undefined {
    const { conflicts, staged, unstaged } = this.status
    return [...conflicts, ...unstaged, ...staged].find((change) => change.filePath === filePath)
  }

  private async openAll<Item>(items: Item[], open: (item: Item) => void): Promise<void> {
    if (items.length > MANY_FILES) {
      await confirm(`Open ${items.length} files?`, 'Each one opens in its own tab.', 'Open All')
    }
    items.forEach(open)
  }

  private async openChanges(section: 'staged' | 'changes', changes: GitChange[], empty: string): Promise<void> {
    if (changes.length === 0) return info(empty)
    await this.openAll(changes, (change) =>
      this.hooks.sourceControl.openChange(section, change, false),
    )
  }

  private async offerToSave(paths: string[], verb: string): Promise<void> {
    const { documents } = this.hooks
    const unsaved = documents.unsavedPaths().filter((path) => paths.includes(path))
    if (unsaved.length === 0) return
    const choice = await choose(
      unsaved.length === 1
        ? `${fileBaseName(unsaved[0])} has unsaved changes.`
        : `There are ${unsaved.length} unsaved files.`,
      `Unsaved edits are left out unless you save them first.`,
      [
        { value: 'save', label: `Save All & ${verb}` },
        { value: 'skip', label: verb },
      ],
    )
    if (choice === 'skip') return
    for (const path of unsaved) if (!(await documents.save(path))) throw new Cancelled()
  }

  private async confirmConflicts(changes: GitChange[]): Promise<void> {
    const contents = await Promise.all(changes.map(({ filePath }) => request('files.read', filePath)))
    const unresolved = changes.filter((_change, index) => {
      const read = contents[index]
      return read.kind === 'text' && CONFLICT_MARKER.test(read.content)
    })
    if (unresolved.length === 0) return
    await confirm(
      unresolved.length === 1
        ? `Are you sure you want to stage ${fileBaseName(unresolved[0].path)} with merge conflicts?`
        : `Are you sure you want to stage ${unresolved.length} files with merge conflicts?`,
      'Conflict markers are still in the file.',
      'Stage',
      true,
    )
  }

  private async stage(changes: GitChange[]): Promise<void> {
    if (changes.length === 0) return info('There are no changes to stage.')
    const { conflicts } = this.status
    await this.confirmConflicts(changes.filter((change) => conflicts.includes(change)))
    await this.mutate(() => request('git.stage', changes))
  }

  private async unstage(changes: GitChange[]): Promise<void> {
    if (changes.length === 0) return info('There are no staged changes.')
    await this.mutate(() => request('git.unstage', changes))
  }

  private async discard(changes: GitChange[]): Promise<void> {
    if (changes.length === 0) return info('There are no changes to discard.')
    await this.hooks.sourceControl.discard(changes)
  }

  /** Index and working tree match by line only when the file is saved. */
  private async editRanges(
    source: 'working' | 'staged',
    isWhole: boolean,
    apply: (
      sides: { original: string; modified: string; selected: LineChange[] },
      paths: { path: string; filePath: string },
    ) => Promise<unknown>,
  ): Promise<void> {
    const ranges = this.hooks.focusedFileEditor()?.selectedLines() ?? []
    const filePath = this.focusedPath()
    const { documents, focusedFile } = this.hooks
    const diff = decodeDiffTab(focusedFile()?.tab ?? '')
    const path = diff?.path ?? (await this.repositoryPath(filePath))
    if (source === 'working' && documents.isDirty(filePath)) {
      await confirm(`Save ${fileBaseName(filePath)} first?`, 'Git reads the saved file.', 'Save')
      if (!(await documents.save(filePath))) return
    }
    const status = await this.freshStatus()
    if (status.unstaged.some((change) => change.path === path && isUntracked(change))) {
      await git('add', '--intent-to-add', '--', path)
    }
    const sides = await request('git.lineChanges', source, path, diff?.originalPath)
    const selected = selectLineChanges(sides.changes, ranges, isWhole)
    if (selected.length === 0) {
      return info('The selection range does not contain any changes.')
    }
    await this.mutate(() => apply({ ...sides, selected }, { path, filePath }))
  }

  private stageRanges(isWhole: boolean): Promise<void> {
    return this.editRanges('working', isWhole, ({ original, modified, selected }, { path }) =>
      request('git.writeIndex', path, applyLineChanges(original, modified, selected)),
    )
  }

  // ---- commit ----

  private async commit(options: CommitOptions = {}): Promise<void> {
    const { sourceControl } = this.hooks
    let { staged, unstaged, conflicts } = await this.freshStatus()
    if (conflicts.length > 0) {
      throw new Error('There are merge conflicts. Please resolve them before committing.')
    }
    const { operations } = await request('git.context')
    const isContinuing = operations.length > 0

    if (!options.empty) {
      const included = options.all || staged.length === 0 ? [...staged, ...unstaged] : staged
      const unsavedOutside = included.length === 0 ? this.hooks.documents.unsavedPaths() : []
      await this.offerToSave(
        [...included.map((change) => change.filePath), ...unsavedOutside],
        'Commit',
      )
      ;({ staged, unstaged } = await this.freshStatus())
    }

    let includesAll = !!options.all
    let isEmpty = !!options.empty
    if (!isEmpty && !options.amend && !isContinuing) {
      if (staged.length === 0 && unstaged.length === 0) {
        await confirm('There are no changes to commit.', '', 'Create Empty Commit')
        isEmpty = true
      } else if (staged.length === 0 && !includesAll) {
        await confirm(
          'There are no staged changes to commit.',
          'Would you like to stage all your changes and commit them directly?',
          'Yes',
        )
        includesAll = true
      }
    }
    if (options.noVerify) {
      await confirm(
        'You are about to commit your changes without verification.',
        'This skips pre-commit hooks and can be undesirable.',
        'OK',
      )
    }

    let message = sourceControl.message.trim()
    const canReuseMessage = !!options.amend || isContinuing
    if (!message && !canReuseMessage) {
      const { branch } = this.status
      message = await this.ask(branch ? `Message (commit on "${branch}")` : 'Commit message')
    }
    const flags = [
      ...(options.amend ? ['--amend'] : []),
      ...(options.signoff ? ['--signoff'] : []),
      ...(isEmpty ? ['--allow-empty'] : []),
      ...(options.noVerify ? ['--no-verify'] : []),
      // a merge's prepared message has commented-out conflict lines
      ...(message ? ['-F', '-'] : ['--no-edit', '--cleanup=strip']),
    ]
    await this.mutateMerging(async () => {
      if (includesAll && unstaged.length > 0) await request('git.stage', unstaged)
      const isRebasing = operations.includes('rebase')
      const hasChanges = staged.length > 0 || (includesAll && unstaged.length > 0)
      if (!isRebasing || options.amend || isEmpty || (message && hasChanges)) {
        await request('git.run', ['commit', ...flags], message)
      }
      if (isRebasing) await git('rebase', '--continue')
    })
    sourceControl.message = ''
  }

  private async undoCommit(): Promise<void> {
    if (!this.status.headCommit) {
      throw new Error("Can't undo because HEAD doesn't point to any commit.")
    }
    const output = await git('log', '-1', '--format=%P%n%B')
    const parents = output.split('\n', 1)[0]
    const message = output.slice(parents.length + 1).trim()
    if (parents.includes(' ')) {
      await confirm(
        'The last commit was a merge commit.',
        'Are you sure you want to undo it?',
        'Undo merge commit',
      )
    }
    await this.mutate(async () => {
      if (parents) await git('reset', '--soft', 'HEAD~')
      else {
        await git('update-ref', '-d', 'HEAD')
        await git('rm', '--cached', '-r', '-q', '--', '.')
      }
    })
    this.hooks.sourceControl.message = message
  }

  // ---- branches ----

  private async checkout(isDetached = false): Promise<void> {
    const references = await this.references(HEADS, REMOTES, TAGS)
    type Choice = Reference | 'create' | 'createFrom' | 'detached'
    const commands: PaletteChoice<Choice>[] = isDetached
      ? []
      : [
          { label: '+ Create new branch...', value: 'create' },
          { label: '+ Create new branch from...', value: 'createFrom' },
          { label: 'Checkout detached...', value: 'detached' },
        ]
    const choice = await this.pick<Choice>(
      isDetached
        ? 'Select a branch to checkout in detached mode'
        : 'Select a branch or tag to checkout',
      [...commands, ...this.referenceChoices(references)],
    )
    if (choice === 'create') return this.createBranch()
    if (choice === 'createFrom') return this.createBranchFrom()
    if (choice === 'detached') return this.checkout(true)
    await this.switchTo((isForced) => {
      const force = isForced ? ['--force'] : []
      if (isDetached || choice.kind === 'tag') {
        return git('checkout', ...force, '--detach', this.fullName(choice), '--')
      }
      if (choice.kind === 'head') return git('checkout', ...force, choice.name, '--')
      return this.checkoutRemote(choice.name, force)
    })
  }

  private async checkoutRemote(name: string, force: string[]): Promise<void> {
    const { branch } = await this.splitRemoteBranch(name)
    const locals = await this.references(HEADS)
    if (locals.some((local) => local.name === branch)) await git('checkout', ...force, branch, '--')
    else await git('checkout', ...force, '-b', branch, '--track', `${REMOTES}/${name}`)
  }

  private async switchTo(checkout: (isForced: boolean) => Promise<unknown>): Promise<void> {
    let isBlocked = false
    await this.mutate(() =>
      checkout(false).catch((error: unknown) => {
        if (!errorText(error).includes('would be overwritten by checkout')) throw error
        isBlocked = true
      }),
    )
    if (!isBlocked) return
    const choice = await choose(
      'Your local changes would be overwritten by checkout.',
      'Stash them, carry them over to the other branch, or throw them away.',
      [
        { value: 'stash', label: 'Stash & Checkout' },
        { value: 'migrate', label: 'Migrate Changes' },
        { value: 'force', label: 'Force Checkout', isDanger: true },
      ],
    )
    if (choice === 'force') return this.mutate(() => checkout(true))
    await this.mutateMerging(async () => {
      const isStashed = await pushStash(['--include-untracked'])
      try {
        await checkout(false)
      } catch (error) {
        if (isStashed) await git('stash', 'pop', '--index')
        throw error
      }
      if (isStashed && choice === 'migrate') await git('stash', 'pop')
    })
  }

  private async createBranch(from?: Reference): Promise<void> {
    const name = await this.askBranchName()
    await this.switchTo((isForced) =>
      git(
        'checkout',
        ...(isForced ? ['--force'] : []),
        '-b',
        name,
        ...(from ? ['--no-track', this.fullName(from)] : []),
      ),
    )
  }

  private async createBranchFrom(): Promise<void> {
    const references = await this.references(HEADS, REMOTES, TAGS)
    await this.createBranch(
      await this.pickReference('Select a ref to create the branch from', references),
    )
  }

  private async deleteBranch(): Promise<void> {
    const branches = (await this.references(HEADS)).filter((branch) => !branch.isCurrent)
    const { name } = await this.pickReference('Select a branch to delete', branches)
    let isUnmerged = false
    await this.mutate(() =>
      git('branch', '-d', '--', name).catch((error: unknown) => {
        if (!errorText(error).includes('not fully merged')) throw error
        isUnmerged = true
      }),
    )
    if (!isUnmerged) return
    await confirm(
      `The branch "${name}" is not fully merged. Delete anyway?`,
      'Commits that are only on this branch will be lost.',
      'Delete Branch',
      true,
    )
    await this.mutate(() => git('branch', '-D', '--', name))
  }

  private async deleteRemoteBranch(): Promise<void> {
    const picked = await this.pickReference(
      'Select a remote branch to delete',
      await this.references(REMOTES),
    )
    const { remote, branch } = await this.splitRemoteBranch(picked.name)
    await confirm(
      `Delete "${branch}" from ${remote}?`,
      'This removes the branch on the remote for everyone.',
      'Delete Branch',
      true,
    )
    await this.mutate(() => git('push', remote, '--delete', `${HEADS}/${branch}`))
  }

  private async mergeLike(command: 'merge' | 'rebase'): Promise<void> {
    const patterns = command === 'merge' ? [HEADS, REMOTES, TAGS] : [HEADS, REMOTES]
    const { upstream } = this.status
    const references = (await this.references(...patterns)).filter((each) => !each.isCurrent)
    references.sort((left, right) => Number(right.name === upstream) - Number(left.name === upstream))
    const picked = await this.pickReference(
      command === 'merge'
        ? 'Select a branch or tag to merge from'
        : 'Select a branch to rebase onto',
      references,
    )
    // merge puts the given name into the commit message
    const isUnique = references.filter(({ name }) => name === picked.name).length === 1
    await this.mutateMerging(() => git(command, isUnique ? picked.name : this.fullName(picked)))
  }

  private async deleteRemoteTag(): Promise<void> {
    const remote = await this.pickRemote('Select a remote to delete a tag from', 'delete a tag from')
    const listed = await git('ls-remote', '--tags', '--refs', remote)
    const tags = [...listed.matchAll(/^(\S+)\trefs\/tags\/(.+)$/gm)]
    if (tags.length === 0) return info(`Remote "${remote}" has no tags.`)
    const tag = await this.pick(
      'Select a remote tag to delete',
      tags.map(([, hash, name]) => ({ label: name, note: hash.slice(0, 7), value: name })),
    )
    await confirm(
      `Delete tag "${tag}" from ${remote}?`,
      'This removes the tag on the remote for everyone.',
      'Delete Tag',
      true,
    )
    await this.mutate(() => git('push', remote, '--delete', `${TAGS}/${tag}`))
  }

  // ---- worktrees ----

  /** The main worktree comes first. */
  private async worktrees(): Promise<Worktree[]> {
    const output = await git('worktree', 'list', '--porcelain', '-z')
    return output
      .split('\0\0')
      .filter(Boolean)
      .map((entry) => {
        const fields = entry.split('\0')
        const field = (name: string): string | undefined =>
          fields.find((each) => each.startsWith(`${name} `))?.slice(name.length + 1)
        return {
          path: field('worktree') ?? '',
          branch: field('branch')?.replace(`${HEADS}/`, '') ?? null,
        }
      })
  }

  private pickWorktree(placeholder: string, worktrees: Worktree[]): Promise<Worktree> {
    return this.pick(
      placeholder,
      worktrees.map((each) => ({ label: each.path, note: each.branch ?? 'detached', value: each })),
    )
  }

  private async createWorktree(): Promise<void> {
    const references = await this.references(HEADS, REMOTES, TAGS)
    const choice = await this.pick<Reference | 'create'>(
      'Select a branch or tag to create the new worktree from',
      [
        { label: '+ Create new branch...', value: 'create' },
        ...this.referenceChoices(references.filter((each) => !each.isCurrent)),
      ],
    )
    let args: string[]
    let name: string
    let target = 'HEAD'
    if (choice === 'create') {
      name = await this.askBranchName()
      args = ['-b', name]
    } else if (choice.kind === 'remote') {
      name = (await this.splitRemoteBranch(choice.name)).branch
      args = ['--track', '-b', name]
      target = this.fullName(choice)
    } else {
      name = choice.name
      args = []
      target = choice.kind === 'head' ? name : this.fullName(choice)
    }
    const main = (await this.worktrees())[0].path
    const path = await this.ask(
      'Worktree path',
      `${main}.worktrees/${name.replaceAll('/', '-')}`,
    )
    await this.mutate(() => git('worktree', 'add', ...args, '--', path, target))
    await confirm('Would you like to open the created worktree?', path, 'Open Worktree')
    this.hooks.openFolder(path)
  }

  private async deleteWorktree(): Promise<void> {
    const removable = (await this.worktrees())
      .slice(1)
      .filter((each) => !samePath(each.path, this.context.root ?? ''))
    if (removable.length === 0) return info('This repository has no worktrees to delete.')
    const { path } = await this.pickWorktree('Select a worktree to delete', removable)
    let isDirty = false
    await this.mutate(() =>
      git('worktree', 'remove', '--', path).catch((error: unknown) => {
        if (!errorText(error).includes('contains modified or untracked files')) throw error
        isDirty = true
      }),
    )
    if (!isDirty) return
    await confirm(
      'The worktree contains modified or untracked files. Delete anyway?',
      path,
      'Force Delete',
      true,
    )
    await this.mutate(() => git('worktree', 'remove', '--force', '--', path))
  }

  private async migrateWorktreeChanges(): Promise<void> {
    const others = (await this.worktrees()).filter(
      (each) => !samePath(each.path, this.context.root ?? ''),
    )
    if (others.length === 0) return info('This repository has no other worktrees.')
    const { path } = await this.pickWorktree('Select a worktree to migrate changes from', others)
    const list = async (...args: string[]): Promise<string[]> =>
      (await git('-C', path, ...args, '-z')).split('\0').filter(Boolean)
    const changed = [
      ...(await list('diff', '--name-only', '--no-renames', 'HEAD')),
      ...(await list('ls-files', '--others', '--exclude-standard')),
    ]
    if (changed.length === 0) {
      return info('There are no changes in the selected worktree to migrate.')
    }
    const { conflicts, staged, unstaged } = await this.freshStatus()
    const local = new Set([...conflicts, ...staged, ...unstaged].map((change) => change.path))
    const overlapping = changed.filter((each) => local.has(each))
    if (overlapping.length > 0) {
      throw new Error(
        `Your local changes to these files would be overwritten: ${overlapping.slice(0, 5).join(', ')}. ` +
          'Commit or stash them before migrating changes.',
      )
    }
    await confirm(
      'Proceed with migrating changes to the current repository?',
      "This applies the worktree's changes here and discards them in the worktree.",
      'Proceed',
      true,
    )
    await this.mutateMerging(async () => {
      if (!(await pushStash(['--include-untracked', '-m', 'migration'], path))) {
        throw new Error('The changes in the selected worktree could not be stashed.')
      }
      try {
        await git('stash', 'pop')
      } catch (error) {
        // a failed pop keeps the stash: give the worktree its changes back
        await git('-C', path, 'stash', 'pop', '--index')
        throw error
      }
    })
  }

  // ---- remotes ----

  private async publish(): Promise<void> {
    const branch = this.branchName
    const remote = await this.pickRemote(
      `Pick a remote to publish the branch "${branch}" to`,
      'publish to',
    )
    await this.mutate(() => git('push', '--set-upstream', remote, `${HEADS}/${branch}`))
    info(`Published "${branch}" to ${remote}.`)
  }

  private async upstream(): Promise<{ remote: string; branch: string } | null> {
    const { upstream } = this.status
    return upstream ? this.splitRemoteBranch(upstream) : null
  }

  private async push(...flags: string[]): Promise<void> {
    await this.requireRemotes('push to')
    const branch = this.branchName
    const upstream = await this.upstream()
    if (!upstream) {
      await confirm(
        `The branch "${branch}" has no remote branch.`,
        'Would you like to publish this branch?',
        'OK',
      )
      return this.publish()
    }
    await this.mutate(() =>
      git('push', ...flags, upstream.remote, `${HEADS}/${branch}:${HEADS}/${upstream.branch}`),
    )
  }

  private confirmForcePush(): Promise<void> {
    return confirm(
      'You are about to force push your changes.',
      'This can be destructive and could inadvertently overwrite changes made by others.',
      'OK',
      true,
    )
  }

  private async pushTo(isForced: boolean): Promise<void> {
    const branch = this.branchName
    const remote = await this.pickRemote(
      `Pick a remote to publish the branch "${branch}" to`,
      'push to',
    )
    if (isForced) await this.confirmForcePush()
    await this.mutate(() =>
      git('push', ...(isForced ? FORCE : []), remote, `${HEADS}/${branch}:${HEADS}/${branch}`),
    )
  }

  private async pull(...flags: string[]): Promise<void> {
    await this.requireRemotes('pull from')
    await this.mutateMerging(() => git('pull', ...flags))
  }

  private async pullFrom(): Promise<void> {
    const remote = await this.pickRemote('Pick a remote to pull the branch from', 'pull from')
    const branches = (await this.references(`${REMOTES}/${remote}`)).map((each) => ({
      ...each,
      name: each.name.slice(remote.length + 1),
    }))
    const { name } = await this.pickReference('Pick a branch to pull from', branches)
    await this.mutateMerging(() => git('pull', remote, `${HEADS}/${name}`))
  }

  private async sync(...pullFlags: string[]): Promise<void> {
    const branch = this.branchName
    const upstream = await this.upstream()
    if (!upstream) return this.push()
    const target = `${upstream.remote}/${upstream.branch}`
    await confirm(
      `This action will pull and push commits from and to "${target}".`,
      '',
      'OK',
    )
    await this.mutateMerging(async () => {
      await git('pull', ...pullFlags)
      const { ahead } = await this.freshStatus()
      if (ahead > 0) {
        await git('push', upstream.remote, `${HEADS}/${branch}:${HEADS}/${upstream.branch}`)
      }
    })
  }

  private async addRemote(): Promise<void> {
    const url = await this.ask('Provide repository URL')
    const name = (await this.ask('Remote name', '')).replace(/\s+/g, '-')
    if ((await this.remotes()).includes(name)) throw new Error(`Remote "${name}" already exists.`)
    await this.mutate(async () => {
      await git('remote', 'add', '--', name, url)
      await git('fetch', name)
    })
  }

  // ---- stashes ----

  private async stash(kind: 'tracked' | 'untracked' | 'staged'): Promise<void> {
    const { staged, unstaged, conflicts } = await this.freshStatus()
    if (conflicts.length > 0) throw new Error('Resolve the merge conflicts before stashing.')
    const hasTracked = staged.length > 0 || unstaged.some((change) => !isUntracked(change))
    if (kind === 'staged' ? staged.length === 0 : staged.length + unstaged.length === 0) {
      return info(
        kind === 'staged' ? 'There are no staged changes to stash.' : 'There are no changes to stash.',
      )
    }
    let includesUntracked = kind === 'untracked'
    if (kind === 'tracked' && !hasTracked) {
      await confirm(
        'There are only untracked files to stash.',
        'Would you like to include them?',
        'Include Untracked',
      )
      includesUntracked = true
    }
    const included = kind === 'staged' ? staged : [...staged, ...unstaged]
    await this.offerToSave(included.map((change) => change.filePath), 'Stash')
    const message = await this.ask('Optionally provide a stash message', '', false)
    await this.mutate(() =>
      pushStash([
        ...(includesUntracked ? ['--include-untracked'] : []),
        ...(kind === 'staged' ? ['--staged'] : []),
        ...(message ? ['-m', message] : []),
      ]),
    )
  }

  private async stashes(): Promise<Array<{ name: string; description: string }>> {
    const output = await git('stash', 'list', '-z', '--format=%gs')
    return output
      .split('\0')
      .filter(Boolean)
      .map((description, index) => ({ name: `stash@{${index}}`, description }))
  }

  private async pickStash(placeholder: string): Promise<{ name: string; description: string }> {
    const stashes = await this.stashes()
    if (stashes.length === 0) throw new Error('There are no stashes in the repository.')
    return this.pick(
      placeholder,
      stashes.map((stash, index) => ({
        label: `#${index}: ${stash.description}`,
        value: stash,
      })),
    )
  }

  private async restoreStash(command: 'pop' | 'apply', placeholder?: string): Promise<void> {
    if (!placeholder && (await this.stashes()).length === 0) {
      throw new Error('There are no stashes in the repository.')
    }
    const name = placeholder ? (await this.pickStash(placeholder)).name : 'stash@{0}'
    await this.mutateMerging(() => git('stash', command, name))
  }

  private async dropStash(): Promise<void> {
    const { name, description } = await this.pickStash('Pick a stash to drop')
    await confirm(
      `Are you sure you want to drop the stash: ${description}?`,
      'The stashed changes will be lost.',
      'Drop Stash',
      true,
    )
    await this.mutate(() => git('stash', 'drop', name))
  }

  private async dropAllStashes(): Promise<void> {
    const { length } = await this.stashes()
    if (length === 0) return info('There are no stashes in the repository.')
    await confirm(
      length === 1
        ? 'Are you sure you want to drop ALL stashes? There is 1 stash.'
        : `Are you sure you want to drop ALL stashes? There are ${length} stashes.`,
      'They will be subject to pruning, and MAY BE IMPOSSIBLE TO RECOVER.',
      'Drop All Stashes',
      true,
    )
    await this.mutate(() => git('stash', 'clear'))
  }

  private async viewStash(): Promise<void> {
    const { name } = await this.pickStash('Pick a stash to view')
    // third parent: the untracked files
    const parents = (await git('rev-parse', name, `${name}^@`)).split('\n').filter(Boolean)
    const commits = [parents[0], parents[3]].filter(Boolean)
    const tabs = await Promise.all(
      commits.map(async (commit) =>
        (await request('git.commitChanges', commit)).map(
          (change): DiffTab => ({ ...change, source: 'commit', commit }),
        ),
      ),
    )
    await this.openAll(tabs.flat(), ({ source, path, originalPath, filePath, commit }) =>
      this.hooks.navigator.open(encodeDiffTab({ source, path, originalPath, filePath, commit })),
    )
  }

  // ---- editor ----

  private async compareWithWorkspace(): Promise<void> {
    const references = await this.references(HEADS, REMOTES, TAGS)
    const reference = await this.pickReference('Select a branch or tag to compare with', references)
    const commit = (await git('rev-parse', `${this.fullName(reference)}^{commit}`)).trim()
    const focused = this.hooks.focusedFile()
    let change: { path: string; originalPath?: string; filePath: string }
    if (focused) {
      const filePath = filePathOfTab(focused.tab)
      change = { filePath, path: await this.repositoryPath(filePath) }
    } else {
      const changes = await request('git.changesSince', commit)
      if (changes.length === 0) return info(`There are no changes since "${reference.name}".`)
      change = (await this.targetChanges('Select a file to compare', changes))[0]
    }
    const { path, originalPath, filePath } = change
    this.hooks.navigator.open(
      encodeDiffTab({ source: 'compare', path, originalPath, filePath, commit }),
    )
  }

  private async openChange(): Promise<void> {
    const { conflicts, staged, unstaged } = this.status
    const [change] = await this.targetChanges('Select a change to open', [
      ...conflicts,
      ...unstaged,
      ...staged,
    ])
    const section = conflicts.includes(change)
      ? 'conflicts'
      : unstaged.includes(change)
        ? 'changes'
        : 'staged'
    this.hooks.sourceControl.openChange(section, change, false)
  }

  private async openHeadFile(): Promise<void> {
    const filePath = this.focusedPath()
    const diff = decodeDiffTab(this.hooks.focusedFile()?.tab ?? '')
    const change = this.changeOf(filePath)
    const path =
      change?.originalPath ?? diff?.originalPath ?? (await this.repositoryPath(filePath))
    const exists = await git('cat-file', '-e', `HEAD:${path}`).then(
      () => true,
      () => false,
    )
    if (!exists) return info(`HEAD version of "${fileBaseName(path)}" is not available.`)
    this.hooks.navigator.open(encodeDiffTab({ source: 'head', path, filePath }))
  }

  private async rename(): Promise<void> {
    const { documents, store } = this.hooks
    const filePath = this.focusedPath()
    const from = await this.repositoryPath(filePath)
    const to = (await this.ask('New path, relative to the repository', from)).replaceAll('\\', '/')
    if (to === from) return
    const target = await request('git.panelPath', to)
    await this.mutate(async () => {
      await git('mv', '--', from, to)
      // documents first: the store change releases paths no tab refers to
      documents.renamePaths(filePath, target)
      store.renameFilePaths(filePath, target)
    })
  }

  private async delete(): Promise<void> {
    const { documents } = this.hooks
    const filePath = this.focusedPath()
    const path = await this.repositoryPath(filePath)
    await confirm(
      `Are you sure you want to DELETE ${fileBaseName(path)}?`,
      'Its uncommitted changes will be lost.',
      'Delete file',
      true,
    )
    await this.mutate(() => git('rm', '-f', '--', path))
    documents.discard(filePath)
    this.closeTabs((tab) => filePathOfTab(tab) === filePath)
  }

  private closeTabs(shouldClose: (tab: string) => boolean): void {
    const { store } = this.hooks
    for (const [panelId, node] of Object.entries(store.getState().nodes)) {
      for (const tab of fileTabsOf(node).openFiles) {
        if (shouldClose(tab)) store.closeTab(panelId, tab)
      }
    }
  }

  private async ignore(): Promise<void> {
    const path = await this.repositoryPath(this.focusedPath())
    const ignoreFile = `${this.context.root}/.gitignore`
    const read = await request('files.read', ignoreFile)
    if (read.kind !== 'text' && !(read.kind === 'error' && read.reason === 'missing')) {
      throw new Error('.gitignore could not be read.')
    }
    const content = read.kind === 'text' ? read.content : ''
    const newline = content.includes('\r\n') ? '\r\n' : '\n'
    const line = `/${path.replace(/[\\*?[\]]/g, '\\$&')}`
    if (content.split(/\r?\n/).includes(line)) return info(`${path} is already in .gitignore.`)
    const separator = content && !content.endsWith('\n') ? newline : ''
    await this.mutate(async () => {
      const result = await request(
        'files.write',
        ignoreFile,
        `${content}${separator}${line}${newline}`,
        read.kind === 'text' ? read.modifiedAt : null,
      )
      if (result.kind === 'conflict') throw new Error('.gitignore changed meanwhile. Try again.')
    })
  }

  // ---- merge conflicts ----

  private async focusedConflict(): Promise<GitChange> {
    const filePath = this.focusedPath()
    const conflict = this.status.conflicts.find((change) => change.filePath === filePath)
    if (!conflict) throw new Error(`${fileBaseName(filePath)} has no merge conflict.`)
    return conflict
  }

  private async acceptMerge(): Promise<void> {
    const conflict = await this.focusedConflict()
    if (!(await this.hooks.documents.save(conflict.filePath))) return
    await this.stage([conflict])
    this.closeTabs(
      (tab) => decodeDiffTab(tab)?.source === 'merge' && filePathOfTab(tab) === conflict.filePath,
    )
  }

  private async computeConflicts(style: 'merge' | 'diff3'): Promise<void> {
    const { path, filePath } = await this.focusedConflict()
    await confirm(
      `Compute the conflicts of ${fileBaseName(path)} again?`,
      'The file is written anew with conflict markers. Resolutions made so far are lost.',
      'Compute Conflicts',
      true,
    )
    await this.mutate(() => git('checkout', `--conflict=${style}`, '--', path))
    if (this.hooks.documents.isDirty(filePath)) {
      info('The file has unsaved edits: save or close it to see the new conflicts.')
    }
  }

  // ---- repositories ----

  private async clone(isRecursive: boolean): Promise<void> {
    const url = await this.ask('Provide repository URL')
    const parent = await request('dialog.pickFolder', 'Select as Repository Destination')
    if (!parent) return
    info(`Cloning "${url.replace(/:\/\/[^/@\s]+@/, '://')}"...`)
    const folder = await request('git.clone', url, parent, isRecursive)
    await confirm('Would you like to open the cloned repository?', folder, 'Open')
    this.hooks.openFolder(folder)
  }

  private async init(): Promise<void> {
    const { hasFolder, root } = this.context
    let folder: string | null = null
    const choosesFolder =
      !hasFolder ||
      !!root ||
      (await this.pick('Pick workspace folder to initialize git repo in', [
        { label: 'Current Folder', value: false },
        { label: 'Choose Folder...', value: true },
      ]))
    if (choosesFolder) {
      folder = await request('dialog.pickFolder', 'Initialize Repository')
      if (!folder) return
    }
    await this.mutate(() => request('git.init', folder))
    if (folder) {
      await confirm('Would you like to open the initialized repository?', folder, 'Open')
      this.hooks.openFolder(folder)
    }
  }

  private async setClosed(isClosed: boolean): Promise<void> {
    await request('git.setClosed', isClosed)
    await this.hooks.gitState.refresh()
    this.hooks.onRepositoryChanged()
  }

  private async trustRepository(): Promise<void> {
    const { unsafeRepository } = await request('git.context')
    if (!unsafeRepository) return info('There are no unsafe repositories.')
    await confirm(
      'Mark this repository as safe?',
      `${unsafeRepository} is owned by another user. It will be added to safe.directory in your global git configuration.`,
      'Mark Repository as Safe',
    )
    await this.mutate(() => git('config', '--global', '--add', 'safe.directory', unsafeRepository))
  }

  private readonly handlers: Record<GitCommandId, () => unknown> = {
    clone: () => this.clone(false),
    cloneRecursive: () => this.clone(true),
    init: () => this.init(),
    openRepository: async () => {
      const folder = await request('dialog.pickFolder', 'Open Repository')
      if (folder) this.hooks.openFolder(folder)
    },
    reopenClosedRepositories: () => this.setClosed(false),
    close: () => this.setClosed(true),
    refresh: () => this.mutate(async () => {}),
    compareWithWorkspace: () => this.compareWithWorkspace(),
    openChange: () => this.openChange(),
    openAllChanges: () =>
      this.openChanges(
        'changes',
        this.status.unstaged,
        'The repository does not have any changes.',
      ),
    openFile: () => this.hooks.navigator.open(this.focusedPath()),
    openHEADFile: () => this.openHeadFile(),
    stage: async () =>
      this.stage(
        await this.targetChanges('Select a change to stage', [
          ...this.status.conflicts,
          ...this.status.unstaged,
        ]),
      ),
    stageAll: () => this.stage([...this.status.conflicts, ...this.status.unstaged]),
    stageAllTracked: () =>
      this.stage(this.status.unstaged.filter((change) => !isUntracked(change))),
    stageAllUntracked: () => this.stage(this.status.unstaged.filter(isUntracked)),
    stageAllMerge: () => this.stage(this.status.conflicts),
    stageSelectedRanges: () => this.stageRanges(false),
    stageHunk: () => this.stageRanges(true),
    stageSelection: () => this.stageRanges(false),
    revertSelectedRanges: () =>
      this.editRanges(
        'working',
        false,
        async ({ original, modified, selected }, { filePath }) => {
          const reverted = applyLineChanges(modified, original, invertLineChanges(selected))
          this.hooks.documents.edit(filePath, reverted)
        },
      ),
    unstage: async () =>
      this.unstage(await this.targetChanges('Select a change to unstage', this.status.staged)),
    unstageAll: () => this.unstage(this.status.staged),
    unstageSelectedRanges: () =>
      this.editRanges('staged', false, ({ original, modified, selected }, { path }) =>
        request(
          'git.writeIndex',
          path,
          applyLineChanges(modified, original, invertLineChanges(selected)),
        ),
      ),
    clean: async () =>
      this.discard(await this.targetChanges('Select a change to discard', this.status.unstaged)),
    cleanAll: () => this.discard(this.status.unstaged),
    cleanAllTracked: () =>
      this.discard(this.status.unstaged.filter((change) => !isUntracked(change))),
    cleanAllUntracked: () => this.discard(this.status.unstaged.filter(isUntracked)),
    rename: () => this.rename(),
    delete: () => this.delete(),
    commit: () => this.commit(),
    commitAmend: () => this.commit({ amend: true }),
    commitSigned: () => this.commit({ signoff: true }),
    commitStaged: () => this.commit({ all: false }),
    commitEmpty: () => this.commit({ empty: true }),
    commitStagedSigned: () => this.commit({ all: false, signoff: true }),
    commitStagedAmend: () => this.commit({ all: false, amend: true }),
    commitAll: () => this.commit({ all: true }),
    commitAllSigned: () => this.commit({ all: true, signoff: true }),
    commitAllAmend: () => this.commit({ all: true, amend: true }),
    commitNoVerify: () => this.commit({ noVerify: true }),
    commitStagedNoVerify: () => this.commit({ all: false, noVerify: true }),
    commitEmptyNoVerify: () => this.commit({ empty: true, noVerify: true }),
    commitStagedSignedNoVerify: () => this.commit({ all: false, signoff: true, noVerify: true }),
    commitAmendNoVerify: () => this.commit({ amend: true, noVerify: true }),
    commitSignedNoVerify: () => this.commit({ signoff: true, noVerify: true }),
    commitStagedAmendNoVerify: () => this.commit({ all: false, amend: true, noVerify: true }),
    commitAllNoVerify: () => this.commit({ all: true, noVerify: true }),
    commitAllSignedNoVerify: () => this.commit({ all: true, signoff: true, noVerify: true }),
    commitAllAmendNoVerify: () => this.commit({ all: true, amend: true, noVerify: true }),
    undoCommit: () => this.undoCommit(),
    checkout: () => this.checkout(),
    checkoutDetached: () => this.checkout(true),
    branch: () => this.createBranch(),
    branchFrom: () => this.createBranchFrom(),
    deleteBranch: () => this.deleteBranch(),
    deleteRemoteBranch: () => this.deleteRemoteBranch(),
    renameBranch: async () => {
      const name = await this.askBranchName(this.branchName)
      await this.mutate(() => git('branch', '-m', name))
    },
    merge: () => this.mergeLike('merge'),
    mergeAbort: () => this.mutate(() => git('merge', '--abort')),
    rebase: () => this.mergeLike('rebase'),
    createTag: async () => {
      const name = (await this.ask('Please provide a tag name')).replace(/\s+/g, '-')
      const message = await this.ask('Please provide a message to annotate the tag', '', false)
      await this.mutate(() => git('tag', ...(message ? ['-a', '-m', message] : []), '--', name))
    },
    deleteTag: async () => {
      const { name } = await this.pickReference('Select a tag to delete', await this.references(TAGS))
      await this.mutate(() => git('tag', '-d', '--', name))
    },
    migrateWorktreeChanges: () => this.migrateWorktreeChanges(),
    createWorktree: () => this.createWorktree(),
    deleteWorktree: () => this.deleteWorktree(),
    deleteRemoteTag: () => this.deleteRemoteTag(),
    fetch: () => this.fetch(),
    fetchPrune: () => this.fetch('--prune'),
    fetchAll: () => this.fetch('--all'),
    pull: () => this.pull(),
    pullRebase: () => this.pull('--rebase'),
    pullFrom: () => this.pullFrom(),
    push: () => this.push(),
    pushForce: async () => {
      await this.confirmForcePush()
      await this.push(...FORCE)
    },
    pushTo: () => this.pushTo(false),
    pushToForce: () => this.pushTo(true),
    pushTags: async () => {
      const remote = await this.pickRemote('Pick a remote to push tags to', 'push to')
      await this.mutate(() => git('push', remote, '--tags'))
    },
    pushWithTags: () => this.push('--follow-tags'),
    pushWithTagsForce: async () => {
      await this.confirmForcePush()
      await this.push('--follow-tags', ...FORCE)
    },
    cherryPick: async () => {
      const commit = await this.ask('Please provide the commit hash')
      const hash = (await git('rev-parse', '--verify', '--end-of-options', `${commit}^{commit}`))
        .trim()
        .split('\n')
        .pop()
      await this.mutateMerging(() => git('cherry-pick', String(hash)))
    },
    cherryPickAbort: () => this.mutate(() => git('cherry-pick', '--abort')),
    addRemote: () => this.addRemote(),
    removeRemote: async () => {
      const remotes = await this.remotes()
      if (remotes.length === 0) return info('Your repository has no remotes.')
      const remote = await this.pick(
        'Pick a remote to remove',
        remotes.map((each) => ({ label: each, value: each })),
      )
      await this.mutate(() => git('remote', 'remove', '--', remote))
    },
    sync: () => this.sync(),
    syncRebase: () => this.sync('--rebase'),
    publish: () => this.publish(),
    showOutput: () => request('git.openLog'),
    ignore: () => this.ignore(),
    stashIncludeUntracked: () => this.stash('untracked'),
    stash: () => this.stash('tracked'),
    stashStaged: () => this.stash('staged'),
    stashPop: () => this.restoreStash('pop', 'Pick a stash to pop'),
    stashPopLatest: () => this.restoreStash('pop'),
    stashApply: () => this.restoreStash('apply', 'Pick a stash to apply'),
    stashApplyLatest: () => this.restoreStash('apply'),
    stashDrop: () => this.dropStash(),
    stashDropAll: () => this.dropAllStashes(),
    stashView: () => this.viewStash(),
    rebaseAbort: () => this.mutate(() => git('rebase', '--abort')),
    closeAllDiffEditors: () => this.closeEditors((tab) => !!decodeDiffTab(tab)),
    closeAllUnmodifiedEditors: () =>
      this.closeEditors((tab) => {
        const filePath = filePathOfTab(tab)
        return !this.changeOf(filePath) && !this.hooks.documents.isDirty(filePath)
      }),
    acceptMerge: () => this.acceptMerge(),
    openMergeEditor: async () => {
      const { path, filePath } = await this.focusedConflict()
      this.hooks.navigator.open(encodeDiffTab({ source: 'merge', path, filePath }))
    },
    runGitMerge: () => this.computeConflicts('merge'),
    runGitMergeDiff3: () => this.computeConflicts('diff3'),
    manageUnsafeRepositories: () => this.trustRepository(),
    openRepositoriesInParentFolders: () => {
      if (this.context.parentRepository) this.hooks.openFolder(this.context.parentRepository)
    },
    viewChanges: () =>
      this.openChanges(
        'changes',
        this.status.unstaged,
        'The repository does not have any changes.',
      ),
    viewStagedChanges: () =>
      this.openChanges(
        'staged',
        this.status.staged,
        'The repository does not have any staged changes.',
      ),
    viewUntrackedChanges: () =>
      this.openChanges(
        'changes',
        this.status.unstaged.filter(isUntracked),
        'The repository does not have any untracked changes.',
      ),
    blameEditorDecoration: () => toggleBlame('decoration'),
    blameStatusBarItem: () => toggleBlame('statusBar'),
  }

  private async fetch(...flags: string[]): Promise<void> {
    await this.requireRemotes('fetch from')
    await this.mutate(() => git('fetch', ...flags))
  }

  private async closeEditors(shouldClose: (tab: string) => boolean): Promise<void> {
    const { store, navigator } = this.hooks
    for (const [panelId, node] of Object.entries(store.getState().nodes)) {
      const tabs = fileTabsOf(node).openFiles.filter(shouldClose)
      if (tabs.length > 0) await navigator.close(panelId, tabs)
    }
  }
}

const FORCE = ['--force-with-lease', '--force-if-includes']
