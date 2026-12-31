#!/usr/bin/env node
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')

const applicationRoot = path.join(__dirname, '..')
const commandArguments = process.argv.slice(2)
const flags = commandArguments.filter((argument) => argument.startsWith('-'))
const [requestedPath] = commandArguments.filter((argument) => !argument.startsWith('-'))

if (flags.includes('--version') || flags.includes('-v')) {
  console.log(require('../package.json').version)
  process.exit()
}
if (flags.includes('--help') || flags.includes('-h')) {
  console.log('Usage: 4t [folder]\n\nWithout a folder, reopens the previous windows.')
  process.exit()
}

const folder = requestedPath === undefined ? null : path.resolve(requestedPath)
if (folder && !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
  console.error(`4t: not a folder: ${folder}`)
  process.exit(1)
}

function makeSpawnHelperExecutable() {
  if (process.platform !== 'darwin') return
  const helper = path.join(
    path.dirname(require.resolve('node-pty/package.json')),
    'prebuilds',
    `darwin-${process.arch}`,
    'spawn-helper',
  )
  try {
    // npm extracts it as 0644 -> "posix_spawnp failed"
    if (!(fs.statSync(helper).mode & 0o100)) fs.chmodSync(helper, 0o755)
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`4t: ${error.message}`)
  }
}

makeSpawnHelperExecutable()

const environment = { ...process.env }
// set inside VS Code terminals; Electron would start as plain Node
delete environment.ELECTRON_RUN_AS_NODE

// electron 45 downloads its binary on the first require
const child = spawn(require('electron'), [applicationRoot, ...(folder ? [folder] : []), ...flags], {
  detached: true,
  stdio: 'ignore',
  env: environment,
})
child.on('error', (error) => {
  console.error(`4t: ${error.message}`)
  process.exitCode = 1
})
child.unref()
