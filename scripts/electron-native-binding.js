'use strict'

const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
const path = require('node:path')

const ELECTRON_SQLITE_BINDING_ENV = 'TELENO_ELECTRON_BETTER_SQLITE3_BINDING'

function resolveInstalledPackage(projectRoot, packageName) {
  return require.resolve(`${packageName}/package.json`, { paths: [projectRoot] })
}

function readInstalledPackage(projectRoot, packageName) {
  const packagePath = resolveInstalledPackage(projectRoot, packageName)
  return {
    packagePath,
    packageRoot: path.dirname(packagePath),
    manifest: JSON.parse(fs.readFileSync(packagePath, 'utf8'))
  }
}

function existingNativeBinding(input) {
  const resolved = path.resolve(input)
  const candidates = resolved.endsWith('.node') ? [resolved] : [resolved, `${resolved}.node`]
  const binding = candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile())
  if (!binding) {
    throw new Error(`Electron better-sqlite3 binding does not exist: ${resolved}`)
  }
  return binding
}

function electronNativeBindingPaths(projectRoot, options = {}) {
  const electron = readInstalledPackage(projectRoot, 'electron')
  const betterSqlite3 = readInstalledPackage(projectRoot, 'better-sqlite3')
  const platform = options.platform || process.platform
  const arch = options.arch || process.arch
  const identity = [
    `better-sqlite3-${betterSqlite3.manifest.version}`,
    `electron-${electron.manifest.version}`,
    platform,
    arch
  ].join('-')
  const nativeRoot = path.join(projectRoot, '.native-build-cache', 'electron')
  const targetRoot = path.join(nativeRoot, identity)
  return {
    electronVersion: electron.manifest.version,
    betterSqlite3Version: betterSqlite3.manifest.version,
    betterSqlite3Root: betterSqlite3.packageRoot,
    nativeRoot,
    targetRoot,
    bindingPath: path.join(targetRoot, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node')
  }
}

async function prepareElectronBetterSqlite3(projectRoot, options = {}) {
  const explicitBinding = `${options.binding || process.env[ELECTRON_SQLITE_BINDING_ENV] || ''}`.trim()
  if (explicitBinding) return existingNativeBinding(explicitBinding)

  const paths = electronNativeBindingPaths(projectRoot, options)
  if (fs.existsSync(paths.bindingPath)) return existingNativeBinding(paths.bindingPath)

  fs.mkdirSync(paths.nativeRoot, { recursive: true })
  const workRoot = path.join(paths.nativeRoot, `.prepare-${path.basename(paths.targetRoot)}-${process.pid}-${Date.now()}`)
  const workModuleRoot = path.join(workRoot, 'node_modules', 'better-sqlite3')
  const workBinding = path.join(workModuleRoot, 'build', 'Release', 'better_sqlite3.node')

  try {
    fs.mkdirSync(path.dirname(workModuleRoot), { recursive: true })
    fs.writeFileSync(
      path.join(workRoot, 'package.json'),
      `${JSON.stringify({ private: true, dependencies: { 'better-sqlite3': paths.betterSqlite3Version } }, null, 2)}\n`,
      { mode: 0o600 }
    )
    fs.cpSync(paths.betterSqlite3Root, workModuleRoot, {
      recursive: true,
      filter(source) {
        const relative = path.relative(paths.betterSqlite3Root, source)
        const firstPart = relative.split(path.sep)[0]
        return firstPart !== 'build' && firstPart !== 'node_modules'
      }
    })

    const { rebuild } = require(require.resolve('@electron/rebuild', { paths: [projectRoot] }))
    await rebuild({
      buildPath: workRoot,
      projectRootPath: workRoot,
      electronVersion: paths.electronVersion,
      platform: options.platform || process.platform,
      arch: options.arch || process.arch,
      onlyModules: ['better-sqlite3'],
      force: true
    })
    existingNativeBinding(workBinding)

    try {
      fs.renameSync(workRoot, paths.targetRoot)
    } catch (error) {
      if (!fs.existsSync(paths.bindingPath)) throw error
    }
    return existingNativeBinding(paths.bindingPath)
  } catch (error) {
    const message = error instanceof Error ? error.message : `${error}`
    throw new Error(`Could not prepare the isolated Electron better-sqlite3 binding. ${message}`)
  } finally {
    if (fs.existsSync(workRoot)) fs.rmSync(workRoot, { recursive: true, force: true })
  }
}

function resolveElectronRuntime(projectRoot) {
  const electronEntry = require.resolve('electron', { paths: [projectRoot] })
  const electronBinary = require(electronEntry)
  if (typeof electronBinary !== 'string' || !electronBinary) {
    throw new Error('Could not resolve the Electron development executable.')
  }
  return electronBinary
}

function verifyElectronBetterSqlite3Binding(projectRoot, electronBinary, nativeBinding) {
  const moduleEntry = require.resolve('better-sqlite3', { paths: [projectRoot] })
  const probe = [
    `const Database = require(${JSON.stringify(moduleEntry)})`,
    `const database = new Database(':memory:', { nativeBinding: process.env.${ELECTRON_SQLITE_BINDING_ENV} })`,
    `const row = database.prepare('select 1 as ok').get()`,
    `database.close()`,
    `if (!row || row.ok !== 1) process.exit(2)`
  ].join(';')
  const result = spawnSync(electronBinary, ['-e', probe], {
    cwd: projectRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      [ELECTRON_SQLITE_BINDING_ENV]: nativeBinding
    },
    encoding: 'utf8',
    maxBuffer: 1024 * 1024
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = `${result.stderr || result.stdout || ''}`.trim()
    throw new Error(`Electron could not open its isolated better-sqlite3 binding${detail ? `: ${detail}` : '.'}`)
  }
}

function electronDevelopmentEnvironment(baseEnv, nativeBinding) {
  const env = {
    ...baseEnv,
    VITE_DEV_SERVER_URL: 'http://localhost:5173',
    [ELECTRON_SQLITE_BINDING_ENV]: nativeBinding
  }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

module.exports = {
  ELECTRON_SQLITE_BINDING_ENV,
  electronDevelopmentEnvironment,
  electronNativeBindingPaths,
  prepareElectronBetterSqlite3,
  resolveElectronRuntime,
  verifyElectronBetterSqlite3Binding
}
