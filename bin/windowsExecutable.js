const fs = require('fs')
const path = require('path')
const { version } = require('../package.json')

const LANGUAGE = 1033 // en-US, as in the stock electron.exe

/**
 * Copy of electron.exe with our icon and name. Windows takes both from the
 * executable for Task Manager, pinned icons and Alt+Tab.
 */
async function ensureWindowsExecutable(electronPath) {
  // sits beside electron.exe: it needs the DLLs there, and an Electron update removes both
  const target = path.join(path.dirname(electronPath), '4terms.exe')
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
