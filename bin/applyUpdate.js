// Runs from a copy outside the install: node applyUpdate.js <pid> <installed> <staged> <log> [--relaunch]
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')

const [pid, installed, staged, logPath, relaunch] = process.argv.slice(2)
const staging = __dirname
const previous = path.join(staging, 'previous')
const EXIT_TIMEOUT_MS = 60_000
const RENAME_TIMEOUT_MS = 30_000

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

function isRunning(processId) {
  try {
    process.kill(processId, 0)
    return true
  } catch {
    return false
  }
}

// helper processes and virus scanners hold files a little longer than the app itself
async function rename(from, to) {
  const deadline = Date.now() + RENAME_TIMEOUT_MS
  for (;;) {
    try {
      fs.renameSync(from, to)
      return
    } catch (error) {
      if (error.code === 'ENOENT' || Date.now() > deadline) throw error
      await sleep(250)
    }
  }
}

async function swap() {
  const deadline = Date.now() + EXIT_TIMEOUT_MS
  while (isRunning(Number(pid))) {
    if (Date.now() > deadline) throw new Error('4terms is still running')
    await sleep(100)
  }
  await rename(installed, previous)
  try {
    await rename(staged, installed)
  } catch (error) {
    await rename(previous, installed)
    throw error
  }
}

async function main() {
  let isSwapped = false
  try {
    await swap()
    isSwapped = true
  } catch (error) {
    // the staged version stays for the next quit
    fs.writeFileSync(logPath, `${new Date().toISOString()} ${error.stack}\n`)
  }
  if (relaunch) {
    spawn(process.execPath, [path.join(installed, 'bin/4t.js')], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref()
  }
  if (isSwapped) fs.rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

main()
