const fs = require('fs')
const path = require('path')
const { version } = require('../package.json')

const LANGUAGE = 1033 // en-US, as in the stock electron.exe

/**
 * Started directly (Start menu, Explorer), 4terms.exe gets no app path and would show
 * Electron's welcome page. Electron prefers resources/app over that page, so this adds
 * the path there and hands over to the stock loader.
 */
function writeDirectLaunchEntry(electronDirectory) {
  // relative: an update is prepared in one directory and then moved
  const applicationRoot = path.relative(
    path.join(electronDirectory, 'resources'),
    path.join(__dirname, '..'),
  )
  const files = {
    'package.json': JSON.stringify({ name: '4terms', version, main: 'main.mjs' }),
    'main.mjs': `import { app } from 'electron/main'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const loader = path.join(process.resourcesPath, 'default_app.asar')
const hasPath = process.argv.slice(1).some((argument) => !argument.startsWith('-'))
// electron.exe shares this directory and keeps its own behavior
if (!hasPath && path.basename(process.execPath).toLowerCase() === '4terms.exe') {
  process.argv.splice(1, 0, path.join(process.resourcesPath, ${JSON.stringify(applicationRoot)}))
}
app.setAppPath(loader)
await import(pathToFileURL(path.join(loader, 'main.js')).href)
`,
  }
  const directory = path.join(electronDirectory, 'resources', 'app')
  fs.mkdirSync(directory, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(directory, name)
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== content) {
      fs.writeFileSync(file, content)
    }
  }
}

/**
 * Copy of electron.exe with our icon and name. Windows takes both from the
 * executable for Task Manager, pinned icons and Alt+Tab.
 */
async function ensureWindowsExecutable(electronPath) {
  // sits beside electron.exe: it needs the DLLs there, and an Electron update removes both
  const target = path.join(path.dirname(electronPath), '4terms.exe')
  writeDirectLaunchEntry(path.dirname(electronPath))
  if (fs.existsSync(target)) return target

  const { Data, NtExecutable, NtExecutableResource, Resource } = await import('resedit')
  const executable = NtExecutable.from(fs.readFileSync(electronPath))
  const resources = NtExecutableResource.from(executable)

  const icon = Data.IconFile.from(fs.readFileSync(path.join(__dirname, '../dist/icon.ico')))
  for (const group of Resource.IconGroupEntry.fromEntries(resources.entries)) {
    Resource.IconGroupEntry.replaceIconsForResource(
      resources.entries,
      group.id,
      group.lang,
      icon.icons.map((item) => item.data),
    )
  }

  const [versionInfo] = Resource.VersionInfo.fromEntries(resources.entries)
  versionInfo.setFileVersion(version, LANGUAGE)
  versionInfo.setProductVersion(version, LANGUAGE)
  versionInfo.setStringValues(
    { lang: LANGUAGE, codepage: 1200 },
    {
      FileDescription: '4terms',
      ProductName: '4terms',
      InternalName: '4terms',
      OriginalFilename: '4terms.exe',
    },
  )
  versionInfo.outputToResourceEntries(resources.entries)
  resources.outputResource(executable)

  // renamed into place so an interrupted write never leaves a broken 4terms.exe
  const temporary = `${target}.${process.pid}.tmp`
  try {
    fs.writeFileSync(temporary, Buffer.from(executable.generate()))
    fs.renameSync(temporary, target)
  } catch (error) {
    fs.rmSync(temporary, { force: true })
    // another `4t` may have finished first
    if (!fs.existsSync(target)) throw error
  }
  return target
}

module.exports = { ensureWindowsExecutable }
