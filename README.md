# 4terms

A desktop IDE (Electron) with four fixed panels per space, or a single one.

## Install

On any platform with Node.js 22.12+:

```bash
npm install -g @chamchi0809/4terms
4t .          # open a folder
4t            # reopen the previous windows
```

On Windows, after the first `4t`, `4terms.exe` (also when pinned or from a shortcut) can be started directly. It reopens the previous windows.

4terms updates itself: a new version is downloaded in the background and installed when you quit, or right away with the update button in the top bar. This needs `npm` on the PATH and a global install.

Linux has no prebuilt node-pty, so the install compiles it (Python, make, a C++ compiler).

## Panels

- A space always has 4 panels. Panels cannot be added, closed or moved. Every panel starts as a terminal.
- The buttons in the panel header switch it between terminal, note, browser, file and (Windows only) program window. The terminal keeps running while another type is shown.
- Drag the red cross where the 4 panels meet to resize all of them. Double-click resets to 50/50. Arrow keys work when it has focus.
- The square button in the top bar (or View menu) switches the space between all 4 panels and only the focused one. Hidden panels keep running and come back as they were. Each space remembers its layout.
- `<` / `>` (or `Ctrl/Alt+←/→`) switches spaces. `+` at either end adds one.
- File panels have editor tabs (Monaco: syntax highlighting, no language server). Tabs can be dragged within a panel or to another one. A single click in the explorer opens a preview tab, a double click keeps it.
- Claude Code and Codex sessions are detected per terminal and shown in the panel header (idle / working / waiting). The Claude and Codex buttons type the command into that terminal. Custom launchers are added with the gear button.
- A program window panel shows a window of another program: pick it from the list. The program keeps running on its own; 4terms only removes its title bar and keeps it aligned with the panel. Releasing it, or closing 4terms, puts it back. 4terms shortcuts do not work while it has focus, and programs running as administrator cannot be shown.
- When a shell exits, press Enter in its panel to restart it.

## Sidebar

- Explorer: create, rename, move, trash, search the text of all files (`Esc` returns to the tree). Drag a file into a terminal to type its path.
- Source control: stage, unstage, discard, commit, fetch, pull, push. The arrow next to the commit button commits and pushes or syncs in one go; with nothing left to commit, the button itself syncs or publishes the branch.
- Git graph: branches (switch, create) and commits with their file diffs.

GitHub Actions uses the login of the `gh` CLI.

## Shortcuts

| Command | macOS | Windows / Linux |
| --- | --- | --- |
| Go to file | `Cmd+P` | `Ctrl+P` |
| Command palette | `Cmd+Shift+P` | `Ctrl+Shift+P` |
| Find in files | `Cmd+Shift+F` | `Ctrl+Shift+F` |

The command palette lists the others.

## Development

```bash
npm install
npm start
npm run typecheck
npm run check
npm run package   # release/, for the current platform
```

Release: `npm version patch`, then push the commit and the `v*` tag. `.github/workflows/publish.yml` checks the package on Linux, Windows and macOS and publishes it to npm with the `NPM_TOKEN` secret.

The macOS build is signed ad hoc, not notarized.

## Credits

- Visual style: [TOTEMui](https://totem.iltim.as/)
- Font: [Departure Mono](https://departuremono.com/), see `media/fonts/LICENSE`
- Runner sprites: see `media/runners/NOTICE.md`
- Editor: [Monaco](https://github.com/microsoft/monaco-editor)
- File icons: [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme), recolored at build time

MIT
