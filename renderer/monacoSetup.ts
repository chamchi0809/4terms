import * as monaco from 'monaco-editor/editor/editor.api.js'
import { createTokenizationSupport } from 'monaco-editor/languages/features/json/tokenization.js'
import './monacoContributions'

export { monaco }

window.MonacoEnvironment = {
  getWorker: () => new Worker('editor.worker.js'),
}

for (const [id, extensions, filenames] of [
  ['json', ['.json', '.webmanifest', '.map', '.har'], ['.babelrc', '.prettierrc', 'composer.lock']],
  ['jsonc', ['.jsonc', '.code-workspace', '.json5'], ['tsconfig.json', 'jsconfig.json', '.eslintrc.json']],
] as const) {
  monaco.languages.register({ id, extensions: [...extensions], filenames: [...filenames] })
  monaco.languages.setTokensProvider(id, createTokenizationSupport(id === 'jsonc'))
  monaco.languages.setLanguageConfiguration(id, {
    brackets: [
      ['{', '}'],
      ['[', ']'],
    ],
    comments: { lineComment: '//', blockComment: ['/*', '*/'] },
    autoClosingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '"', close: '"', notIn: ['string'] },
    ],
    indentationRules: { increaseIndentPattern: /[{[]\s*$/, decreaseIndentPattern: /^\s*[}\]]/ },
  })
}
// no grammar in monaco: nearest one
monaco.languages.register({ id: 'html', extensions: ['.vue', '.svelte', '.astro'] })
monaco.languages.register({
  id: 'shell',
  extensions: ['.zsh', '.fish', '.env'],
  filenames: ['.env', '.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.profile'],
})
monaco.languages.register({
  id: 'ini',
  extensions: ['.toml', '.conf'],
  filenames: ['.npmrc', '.editorconfig', '.gitconfig', 'Cargo.lock'],
})

// = --tt-* in media/canvas.css
const INK = '#07070a'
const PANEL = '#101015'
const LINE = '#3c3c44'
const MUTED = '#8a8a92'
const PAPER = '#ecebe6'
const BODY = '#c6c6ca'
const BLUE = '#7aa8ff'
const GREEN = '#3ee0a8'
const RED = '#ff5c5c'
const PINK = '#f08ccc'
const YELLOW = '#f2c85b'
const CYAN = '#6fd6e8'

const TOKEN_COLORS: Record<string, string> = {
  '': BODY,
  comment: MUTED,
  meta: MUTED,
  metatag: MUTED,
  delimiter: MUTED,
  'delimiter.html': MUTED,
  'delimiter.xml': MUTED,
  keyword: PINK,
  tag: PINK,
  'keyword.json': YELLOW,
  string: GREEN,
  'string.key.json': CYAN,
  'string.value.json': GREEN,
  'string.escape': YELLOW,
  number: YELLOW,
  constant: YELLOW,
  type: BLUE,
  namespace: BLUE,
  'attribute.name': CYAN,
  'attribute.value': GREEN,
  'attribute.value.number': YELLOW,
  'attribute.value.unit': YELLOW,
  annotation: CYAN,
  variable: CYAN,
  predefined: BLUE,
  regexp: RED,
  invalid: RED,
}

monaco.editor.defineTheme('totem', {
  base: 'vs-dark',
  inherit: false,
  rules: [
    ...Object.entries(TOKEN_COLORS).map(([token, color]) => ({
      token,
      foreground: color.slice(1),
    })),
    { token: 'emphasis', fontStyle: '' },
    { token: 'strong', foreground: PAPER.slice(1) },
  ],
  colors: {
    foreground: BODY,
    focusBorder: BLUE,
    'editor.background': INK,
    'editor.foreground': BODY,
    'editor.lineHighlightBackground': PANEL,
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': `${BLUE}59`,
    'editor.inactiveSelectionBackground': `${BLUE}2e`,
    'editor.selectionHighlightBackground': `${BLUE}26`,
    'editor.wordHighlightBackground': `${BLUE}26`,
    'editor.wordHighlightStrongBackground': `${BLUE}40`,
    'editor.findMatchBackground': `${YELLOW}80`,
    'editor.findMatchHighlightBackground': `${YELLOW}38`,
    'editor.findRangeHighlightBackground': PANEL,
    'editor.hoverHighlightBackground': PANEL,
    'editorCursor.foreground': PINK,
    'editorLineNumber.foreground': LINE,
    'editorLineNumber.activeForeground': PAPER,
    'editorIndentGuide.background1': '#1c1c22',
    'editorIndentGuide.activeBackground1': LINE,
    'editorWhitespace.foreground': LINE,
    'editorBracketMatch.background': '#00000000',
    'editorBracketMatch.border': PINK,
    'editorGutter.background': INK,
    'editorGutter.foldingControlForeground': MUTED,
    'editorOverviewRuler.border': '#00000000',
    'editorWidget.background': INK,
    'editorWidget.foreground': PAPER,
    'editorWidget.border': LINE,
    'editorHoverWidget.background': INK,
    'editorHoverWidget.border': LINE,
    'editorSuggestWidget.background': INK,
    'editorSuggestWidget.border': LINE,
    'editorSuggestWidget.foreground': BODY,
    'editorSuggestWidget.selectedBackground': BLUE,
    'editorSuggestWidget.selectedForeground': INK,
    'editorSuggestWidget.highlightForeground': PINK,
    'editorSuggestWidget.focusHighlightForeground': INK,
    'input.background': INK,
    'input.foreground': PAPER,
    'input.border': LINE,
    'input.placeholderForeground': MUTED,
    'inputOption.activeBackground': BLUE,
    'inputOption.activeForeground': INK,
    'inputOption.activeBorder': BLUE,
    'list.activeSelectionBackground': BLUE,
    'list.activeSelectionForeground': INK,
    'list.hoverBackground': PANEL,
    'menu.background': INK,
    'menu.foreground': PAPER,
    'menu.border': LINE,
    'menu.selectionBackground': BLUE,
    'menu.selectionForeground': INK,
    'menu.separatorBackground': LINE,
    'widget.shadow': '#00000000',
    'scrollbar.shadow': '#00000000',
    'scrollbarSlider.background': LINE,
    'scrollbarSlider.hoverBackground': MUTED,
    'scrollbarSlider.activeBackground': MUTED,
    'sash.hoverBorder': PINK,
    'diffEditor.insertedLineBackground': `${GREEN}1f`,
    'diffEditor.insertedTextBackground': `${GREEN}40`,
    'diffEditor.removedLineBackground': `${RED}1f`,
    'diffEditor.removedTextBackground': `${RED}40`,
    'diffEditor.diagonalFill': LINE,
    'diffEditor.border': LINE,
    'diffEditor.unchangedRegionBackground': PANEL,
    'diffEditor.unchangedRegionForeground': MUTED,
    'diffEditor.unchangedRegionShadow': '#00000000',
  },
})

// panels overflow:hidden, and .spaces-strip's transform captures position:fixed
const overflowHost = document.createElement('div')
overflowHost.className = 'monaco-editor editor-overflow'
document.body.appendChild(overflowHost)

export const EDITOR_OPTIONS: monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions = {
  theme: 'totem',
  fontFamily: '"Departure Mono", Menlo, monospace',
  // Departure Mono is drawn on an 11px grid
  fontSize: 11,
  lineHeight: 18,
  letterSpacing: 0,
  fontLigatures: false,
  automaticLayout: true,
  fixedOverflowWidgets: true,
  minimap: { enabled: false },
  stickyScroll: { enabled: false },
  roundedSelection: false,
  cursorStyle: 'line',
  cursorWidth: 2,
  cursorBlinking: 'solid',
  smoothScrolling: false,
  scrollBeyondLastLine: false,
  overviewRulerLanes: 0,
  overviewRulerBorder: false,
  hideCursorInOverviewRuler: true,
  lineNumbersMinChars: 4,
  lineDecorationsWidth: 12,
  glyphMargin: false,
  renderLineHighlight: 'all',
  renderLineHighlightOnlyWhenFocus: true,
  bracketPairColorization: { enabled: false },
  scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8, useShadows: false },
  padding: { top: 6, bottom: 6 },
  unicodeHighlight: { ambiguousCharacters: false },
  // word-based only: no language services
  wordBasedSuggestions: 'currentDocument',
  multiCursorModifier: 'alt',
}

export const OVERFLOW_HOST = overflowHost

export const fontReady: Promise<void> = document.fonts.load('11px "Departure Mono"').then(() => {
  monaco.editor.remeasureFonts()
})

export function modelUri(filePath: string): monaco.Uri {
  return filePath.startsWith('/') || /^[a-z]:[\\/]/i.test(filePath)
    ? monaco.Uri.file(filePath)
    : monaco.Uri.from({ scheme: 'workspace', path: `/${filePath}` })
}
