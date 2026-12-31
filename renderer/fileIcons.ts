import iconTheme from 'material-icon-theme/dist/material-icons.json'

type IconNames = Record<string, string>

const theme = iconTheme as unknown as {
  iconDefinitions: Record<string, { iconPath: string }>
  fileNames: IconNames
  fileExtensions: IconNames
  languageIds: IconNames
  folderNames: IconNames
  folderNamesExpanded: IconNames
  file: string
  folder: string
  folderExpanded: string
}

// the theme leaves these to VS Code's language detection
const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  bash: 'shellscript',
  c: 'c',
  cjs: 'javascript',
  cs: 'csharp',
  css: 'css',
  diff: 'diff',
  go: 'go',
  htm: 'html',
  html: 'html',
  java: 'java',
  js: 'javascript',
  json: 'json',
  jsonc: 'jsonc',
  jsx: 'javascriptreact',
  less: 'less',
  lua: 'lua',
  md: 'markdown',
  mjs: 'javascript',
  php: 'php',
  ps1: 'powershell',
  py: 'python',
  r: 'r',
  rb: 'ruby',
  rs: 'rust',
  scss: 'scss',
  sh: 'shellscript',
  sql: 'sql',
  swift: 'swift',
  toml: 'toml',
  ts: 'typescript',
  tsx: 'typescriptreact',
  txt: 'plaintext',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  zsh: 'shellscript',
}

function lookUp(names: IconNames, key: string): string | undefined {
  return Object.hasOwn(names, key) ? names[key] : undefined
}

function fileIconName(name: string): string {
  const lowered = name.toLowerCase()
  const exact = lookUp(theme.fileNames, lowered)
  if (exact) return exact
  // longest suffix first: 'a.test.ts' -> 'test.ts' -> 'ts'
  const segments = lowered.split('.')
  for (let start = 1; start < segments.length; start++) {
    const extension = segments.slice(start).join('.')
    const language = lookUp(LANGUAGE_BY_EXTENSION, extension)
    const icon =
      lookUp(theme.fileExtensions, extension) ?? (language && lookUp(theme.languageIds, language))
    if (icon) return icon
  }
  return theme.file
}

function iconUrl(iconName: string): string {
  const file = theme.iconDefinitions[iconName].iconPath.split('/').pop()
  return `file-icons/${file}`
}

function createIcon(iconName: string): HTMLImageElement {
  const icon = document.createElement('img')
  icon.className = 'file-icon'
  icon.src = iconUrl(iconName)
  icon.alt = ''
  icon.draggable = false
  return icon
}

export function createFileIcon(name: string): HTMLImageElement {
  return createIcon(fileIconName(name))
}

export function createFolderIcon(name: string, isExpanded: boolean): HTMLImageElement {
  const lowered = name.toLowerCase()
  return createIcon(
    isExpanded
      ? (lookUp(theme.folderNamesExpanded, lowered) ?? theme.folderExpanded)
      : (lookUp(theme.folderNames, lowered) ?? theme.folder),
  )
}
