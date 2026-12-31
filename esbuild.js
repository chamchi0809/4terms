const esbuild = require('esbuild')
const fs = require('fs')
const path = require('path')

const isProduction = process.argv.includes('--production')
const isWatching = process.argv.includes('--watch')
const outputDirectory = path.join(__dirname, 'dist')

// npm extracts spawn-helper as 0644 -> "posix_spawnp failed" on every terminal
function makeSpawnHelpersExecutable() {
  for (const target of ['darwin-arm64', 'darwin-x64']) {
    const helper = path.join(__dirname, 'node_modules/node-pty/prebuilds', target, 'spawn-helper')
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755)
  }
}

// = --tt-* in media/canvas.css
const ICON_HUES = ['#7aa8ff', '#3ee0a8', '#ff5c5c', '#f08ccc', '#f2c85b', '#6fd6e8']
const ICON_GRAYS = ['#8a8a92', '#c6c6ca', '#ecebe6']
const ICON_SHADE_BACKGROUND = '#07070a'

function channelsOf(hex) {
  const digits = hex.slice(1)
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits
  return [0, 2, 4].map((start) => parseInt(full.slice(start, start + 2), 16))
}

// Oklab, https://bottosson.github.io/posts/oklab/
function perceptualColor(hex) {
  const [red, green, blue] = channelsOf(hex).map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  const long = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue)
  const medium = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue)
  const short = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue)
  const greenRed = 1.9779984951 * long - 2.428592205 * medium + 0.4505937099 * short
  const blueYellow = 0.0259040371 * long + 0.7827717662 * medium - 0.808675766 * short
  return {
    lightness: 0.2104542553 * long + 0.793617785 * medium - 0.0040720468 * short,
    chroma: Math.hypot(greenRed, blueYellow),
    hue: Math.atan2(blueYellow, greenRed),
  }
}

function closestBy(candidates, distance) {
  return candidates.reduce((best, next) => (distance(next) < distance(best) ? next : best))
}

function paletteColor({ lightness, chroma, hue }) {
  // material blue-grey 300/600 = 0.03
  if (chroma < 0.045) {
    return closestBy(ICON_GRAYS, (gray) => Math.abs(perceptualColor(gray).lightness - lightness))
  }
  return closestBy(ICON_HUES, (candidate) => {
    const difference = Math.abs(perceptualColor(candidate).hue - hue)
    return Math.min(difference, 2 * Math.PI - difference)
  })
}

function shade(hex) {
  const background = channelsOf(ICON_SHADE_BACKGROUND)
  return `#${channelsOf(hex)
    .map((channel, index) => Math.round(channel * 0.5 + background[index] * 0.5))
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('')}`
}

function recolorIcon(svg) {
  const hexColor = /(?<!\(|href=")#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi
  const sources = [...new Set(svg.match(hexColor) ?? [])]
    .map((hex) => ({ hex, color: perceptualColor(hex) }))
    .sort((left, right) => right.color.lightness - left.color.lightness)
  const replacements = new Map()
  const brightest = new Map()
  for (const { hex, color } of sources) {
    const target = paletteColor(color)
    if (!brightest.has(target)) brightest.set(target, color.lightness)
    // two shades of one hue would merge into a blob
    const isShade = brightest.get(target) - color.lightness > 0.06
    replacements.set(hex, isShade ? shade(target) : target)
  }
  return svg
    .replace(hexColor, (hex) => replacements.get(hex))
    .replace('<svg ', '<svg shape-rendering="crispEdges" ')
}

function writeFileIcons() {
  const source = path.join(__dirname, 'node_modules/material-icon-theme/icons')
  const target = path.join(outputDirectory, 'file-icons')
  fs.mkdirSync(target, { recursive: true })
  for (const name of fs.readdirSync(source)) {
    if (!name.endsWith('.svg')) continue
    fs.writeFileSync(path.join(target, name), recolorIcon(fs.readFileSync(path.join(source, name), 'utf8')))
  }
}

function copyStaticFiles() {
  fs.rmSync(outputDirectory, { recursive: true, force: true })
  fs.mkdirSync(outputDirectory, { recursive: true })
  fs.copyFileSync(path.join(__dirname, 'renderer/index.html'), path.join(outputDirectory, 'index.html'))
  for (const icon of ['icon.png', 'icon.ico']) {
    fs.copyFileSync(path.join(__dirname, 'media', icon), path.join(outputDirectory, icon))
  }
  writeFileIcons()
}

/** @type {import('esbuild').BuildOptions} */
const sharedOptions = {
  bundle: true,
  minify: isProduction,
  sourcemap: !isProduction,
  logLevel: 'info',
  outdir: outputDirectory,
}

/** @type {import('esbuild').BuildOptions[]} */
const builds = [
  {
    ...sharedOptions,
    entryPoints: ['main/main.ts', 'main/preload.ts', 'main/searchWorker.ts'],
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    external: ['electron', 'node-pty', 'koffi'],
  },
  {
    ...sharedOptions,
    entryPoints: {
      renderer: 'renderer/main.ts',
      'editor.worker': 'monaco-editor/editor/editor.worker.js',
    },
    platform: 'browser',
    // file:// blocks <script type=module>
    format: 'iife',
    target: 'chrome140',
    loader: { '.svg': 'text', '.ttf': 'file', '.woff2': 'file', '.png': 'file' },
    assetNames: 'assets/[name]-[hash]',
  },
]

async function main() {
  makeSpawnHelpersExecutable()
  copyStaticFiles()
  if (!isWatching) {
    await Promise.all(builds.map((options) => esbuild.build(options)))
    return
  }
  const contexts = await Promise.all(builds.map((options) => esbuild.context(options)))
  await Promise.all(contexts.map((context) => context.watch()))
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
