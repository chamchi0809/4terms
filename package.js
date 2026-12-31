const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const PACKAGED_PATHS = [
  '/package.json',
  '/dist',
  '/node_modules/node-pty',
  // only loaded on Windows
  ...(process.platform === 'win32' ? ['/node_modules/koffi', '/node_modules/@koromix'] : []),
]
const NODE_PTY_BUILD_INPUTS = /^\/node_modules\/node-pty\/(deps|scripts|src|third_party|typings|binding\.gyp)/

function isIgnored(filePath) {
  if (!filePath) return false
  const isPackaged = PACKAGED_PATHS.some(
    (kept) =>
      filePath === kept || filePath.startsWith(`${kept}/`) || kept.startsWith(`${filePath}/`),
  )
  if (/^\/node_modules\/koffi\/(doc|lib|src|vendor)(\/|$)/.test(filePath)) return true
  if (!isPackaged || NODE_PTY_BUILD_INPUTS.test(filePath)) return true
  const prebuild = /^\/node_modules\/node-pty\/prebuilds\/([^/]+)/.exec(filePath)
  if (prebuild) return prebuild[1] !== `${process.platform}-${process.arch}` || filePath.endsWith('.pdb')
  return false
}

async function main() {
  // @electron/packager 20 = ESM only
  const { packager } = await import('@electron/packager')
  const [outputPath] = await packager({
    dir: __dirname,
    out: path.join(__dirname, 'release'),
    overwrite: true,
    appBundleId: 'local.4terms',
    appCategoryType: 'public.app-category.developer-tools',
    icon: path.join(__dirname, 'media/icon'),
    ignore: isIgnored,
    // spawn-helper and *.node cannot be executed from inside an asar
    asar: { unpack: '**/{node-pty,@koromix}/**' },
    extendInfo: {
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: 'Folder',
          CFBundleTypeRole: 'Editor',
          LSHandlerRank: 'Alternate',
          LSItemContentTypes: ['public.folder'],
        },
      ],
    },
  })
  const applicationBundle = path.join(outputPath, '4terms.app')
  if (!fs.existsSync(applicationBundle)) {
    console.log(outputPath)
    return
  }
  // packager keeps Electron's linker signature; `codesign --verify` then fails on the changed bundle
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', applicationBundle], { stdio: 'inherit' })
  console.log(applicationBundle)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
