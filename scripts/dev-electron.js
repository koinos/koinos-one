const fs = require('node:fs')
const { spawn, spawnSync } = require('node:child_process')
const os = require('node:os')
const path = require('node:path')

const {
  electronDevelopmentEnvironment,
  prepareElectronBetterSqlite3,
  resolveElectronRuntime,
  verifyElectronBetterSqlite3Binding
} = require('./electron-native-binding')

const projectRoot = path.join(__dirname, '..')
const watchedFiles = [path.join(projectRoot, 'dist-electron', 'main.js'), path.join(projectRoot, 'dist-electron', 'preload.js')]

let electronBinary = null
let env = null
let child = null
let restarting = false
let shutdownRequested = false
let restartTimer = null

function spawnElectron() {
  if (!electronBinary || !env) throw new Error('Electron development runtime was not prepared.')
  child = spawn(electronBinary, [projectRoot], {
    cwd: projectRoot,
    env,
    stdio: 'inherit'
  })

  child.on('exit', (code, signal) => {
    const expectedChild = child
    child = null

    if (restarting) {
      restarting = false
      spawnElectron()
      return
    }

    if (shutdownRequested) {
      process.exit(code ?? 0)
      return
    }

    if (signal) {
      process.kill(process.pid, signal)
      return
    }

    if (expectedChild) {
      process.exit(code ?? 0)
    }
  })

  child.on('error', (error) => {
    console.error(error.message)
    process.exit(1)
  })
}

function verifyDevelopmentWalletRuntime() {
  if (!electronBinary || !env) throw new Error('Electron development runtime was not prepared.')
  const storageModule = path.join(projectRoot, 'dist-electron', 'lib', 'teleno-storage.js')
  if (!fs.existsSync(storageModule)) {
    throw new Error('Build the Electron main process before checking its native wallet runtime.')
  }
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'koinos-one-electron-native-check-'))
  const probe = [
    `const { createTelenoStorage } = require(${JSON.stringify(storageModule)})`,
    `const storage = createTelenoStorage(process.env.TELENO_ELECTRON_NATIVE_CHECK_PROFILE)`,
    `storage.saveWallet('SYNTHETIC_WIF', 'SyntheticAddress', 'synthetic-password')`,
    `storage.closeWalletSession()`,
    `const unlocked = storage.unlockWalletSession('synthetic-password')`,
    `if (!unlocked || unlocked.privateKey !== 'SYNTHETIC_WIF') process.exit(2)`
  ].join(';')

  try {
    const result = spawnSync(electronBinary, ['-e', probe], {
      cwd: projectRoot,
      env: {
        ...env,
        ELECTRON_RUN_AS_NODE: '1',
        TELENO_ELECTRON_NATIVE_CHECK_PROFILE: userDataPath
      },
      encoding: 'utf8',
      maxBuffer: 1024 * 1024
    })
    if (result.error) throw result.error
    if (result.status !== 0) {
      const detail = `${result.stderr || result.stdout || ''}`.trim()
      throw new Error(`Electron could not create and unlock a disposable wallet${detail ? `: ${detail}` : '.'}`)
    }
  } finally {
    fs.rmSync(userDataPath, { recursive: true, force: true })
  }
}

function restartElectron() {
  if (shutdownRequested) return
  if (!electronBinary || !env) return
  if (!child) {
    spawnElectron()
    return
  }

  if (restarting) return
  restarting = true

  try {
    child.kill('SIGTERM')
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}

for (const watchedFile of watchedFiles) {
  fs.watchFile(
    watchedFile,
    { interval: 250 },
    (current, previous) => {
      if (current.mtimeMs === 0 || current.mtimeMs === previous.mtimeMs) return
      clearTimeout(restartTimer)
      restartTimer = setTimeout(() => {
        restartElectron()
      }, 150)
    }
  )
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    shutdownRequested = true
    clearTimeout(restartTimer)
    for (const watchedFile of watchedFiles) {
      fs.unwatchFile(watchedFile)
    }

    if (!child) {
      process.exit(0)
      return
    }

    try {
      child.kill(signal)
    } catch {
      process.exit(0)
    }
  })
}

async function start() {
  electronBinary = resolveElectronRuntime(projectRoot)
  const nativeBinding = await prepareElectronBetterSqlite3(projectRoot)
  verifyElectronBetterSqlite3Binding(projectRoot, electronBinary, nativeBinding)
  env = electronDevelopmentEnvironment(process.env, nativeBinding)

  if (process.argv.includes('--native-binding-check')) {
    verifyDevelopmentWalletRuntime()
    for (const watchedFile of watchedFiles) fs.unwatchFile(watchedFile)
    console.log(`Electron native binding and disposable wallet runtime ready: ${nativeBinding}`)
    return
  }

  spawnElectron()
}

start().catch((error) => {
  console.error(error instanceof Error ? error.message : `${error}`)
  process.exit(1)
})
