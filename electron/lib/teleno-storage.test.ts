import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Signer } from 'koilib'

import { createTelenoStorage } from './teleno-storage'
import { deriveWalletAccountsFromSeed } from './wallet-accounts'

const tempDirs: string[] = []

function createTempDir(prefix: string): string {
  const dirPath = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dirPath)
  return dirPath
}

function legacySecret(value: string, password: string) {
  const salt = randomBytes(32)
  const iv = randomBytes(16)
  const key = pbkdf2Sync(password, salt, 100000, 32, 'sha256')
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return {
    encrypted: encrypted.toString('hex'),
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    authTag: cipher.getAuthTag().toString('hex')
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dirPath = tempDirs.pop()
    if (dirPath) fs.rmSync(dirPath, { recursive: true, force: true })
  }
})

describe('teleno storage', () => {
  it('persists and reloads public rpc config', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-rpc-'))

    expect(storage.loadPublicRpcConfig().publicRpcUrls).toEqual([
      'https://api.koinos.io/',
      'https://api.koinosblocks.com/'
    ])

    const saveResult = storage.savePublicRpcConfig({
      publicRpcUrls: ['https://api.koinos.io', 'http://localhost:8080']
    })

    expect(saveResult.ok).toBe(true)
    expect(storage.loadPublicRpcConfig().publicRpcUrls).toEqual([
      'https://api.koinos.io/',
      'http://localhost:8080/'
    ])
  })

  it('persists local app preferences', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-prefs-'))

    const initial = storage.loadAppPreferences()
    expect(initial.ok).toBe(true)
    expect(typeof initial.preferences.keepRunningInMenuBar).toBe('boolean')

    const saved = storage.saveAppPreferences({ keepRunningInMenuBar: false })
    expect(saved.ok).toBe(true)
    expect(saved.filePath).toContain('app-preferences.v1.json')
    expect(saved.preferences).toEqual({ keepRunningInMenuBar: false })
    expect(storage.loadAppPreferences().preferences).toEqual({ keepRunningInMenuBar: false })
  })

  it('keeps public rpc config separate per network', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-rpc-network-'))

    const testnetSave = storage.savePublicRpcConfig({
      network: 'testnet',
      publicRpcUrls: ['https://testnet.koinosfoundation.org/jsonrpc']
    })
    expect(testnetSave.ok).toBe(true)
    expect(testnetSave.publicRpcUrls).toEqual(['https://testnet.koinosfoundation.org/jsonrpc'])
    expect(testnetSave.publicRpcUrlsByNetwork?.mainnet).toEqual([
      'https://api.koinos.io/',
      'https://api.koinosblocks.com/'
    ])
    expect(testnetSave.publicRpcUrlsByNetwork?.testnet).toEqual(['https://testnet.koinosfoundation.org/jsonrpc'])

    const mainnetSave = storage.savePublicRpcConfig({
      network: 'mainnet',
      publicRpcUrls: ['https://api.koinos.io', 'https://api.koinosblocks.com']
    })
    expect(mainnetSave.ok).toBe(true)

    const loaded = storage.loadPublicRpcConfig()
    expect(loaded.publicRpcUrlsByNetwork?.mainnet).toEqual([
      'https://api.koinos.io/',
      'https://api.koinosblocks.com/'
    ])
    expect(loaded.publicRpcUrlsByNetwork?.testnet).toEqual(['https://testnet.koinosfoundation.org/jsonrpc'])
  })

  it('persists local-only remote inventory and receipts', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-remote-'))
    const inventory = {
      version: 1,
      nodes: [{
        id: 'testnet-observer-a',
        network: 'testnet',
        hostRef: 'host-testnet-a',
        connectionRef: 'ssh-testnet-a',
        ports: {
          jsonrpcHostBind: '127.0.0.1:18122',
          p2pPublic: '28890',
          backupAdminListen: '127.0.0.1:18188'
        }
      }]
    }

    const saveResult = storage.saveRemoteInventory(inventory)
    expect(saveResult.ok).toBe(true)
    expect(saveResult.filePath).toContain('remote-nodes.inventory.v1.json')
    expect(storage.loadRemoteInventory().inventory).toMatchObject(inventory)

    const receiptResult = storage.appendRemoteReceipt({
      id: 'receipt-1',
      nodeId: 'testnet-observer-a',
      output: 'sanitized'
    })
    expect(receiptResult.ok).toBe(true)
    expect(storage.loadRemoteReceipts().receipts).toHaveLength(1)
  })

  it('rejects raw remote inventory targets and secret-looking values', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-remote-blocked-'))
    const rawTarget = storage.saveRemoteInventory({
      version: 1,
      nodes: [{
        id: 'unsafe',
        connectionRef: 'operator@192.0.2.10'
      }]
    })
    const secretValue = storage.saveRemoteInventory({
      version: 1,
      nodes: [{
        id: 'unsafe',
        connectionRef: 'ssh-safe',
        authRef: 'token=abc123'
      }]
    })

    expect(rawTarget.ok).toBe(false)
    expect(secretValue.ok).toBe(false)
  })

  it('persists, unlocks, closes and deletes a wallet', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-wallet-'))

    const walletFilePath = storage.saveWallet('KOIN_PRIVATE_WIF', '1WalletAddress', 'secret-password', {
      seedPhrase: 'seed words example',
      derivationPath: "m/44'/659'/0'/0/0"
    })

    expect(walletFilePath).toContain('producer-wallet.json')
    expect(storage.loadWalletFile()?.address).toBe('1WalletAddress')
    expect(storage.getUnlockedWallet()?.address).toBe('1WalletAddress')

    storage.closeWalletSession()
    expect(storage.getUnlockedWallet()).toBeNull()

    const unlocked = storage.unlockWalletSession('secret-password')
    expect(unlocked?.privateKey).toBe('KOIN_PRIVATE_WIF')
    expect(unlocked?.seedPhrase).toBe('seed words example')
    expect(storage.resolveWalletQueryAddress()).toBe('1WalletAddress')

    expect(storage.deleteWallet()).toBe(true)
    expect(storage.loadWalletFile()).toBeNull()
    expect(storage.getUnlockedWallet()).toBeNull()
  })

  it('persists and clears the producer profile', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-profile-'))

    const profilePath = storage.saveProducerProfile({
      network: 'mainnet',
      producerAddress: '1Producer',
      registrationSignerAccountId: '1Wallet',
      burnAccountId: '1Wallet',
      localPublicKey: 'LOCAL_KEY',
      localPublicKeyPath: '/tmp/public.key',
      registeredPublicKey: null,
      lastRegistrationTxId: null,
      updatedAt: new Date().toISOString()
    })

    expect(profilePath).toContain('producer-profile.v1.json')
    expect(storage.loadProducerProfile('mainnet')?.producerAddress).toBe('1Producer')
    expect(storage.clearProducerProfile('mainnet')).toBe(true)
    expect(storage.loadProducerProfile('mainnet')).toBeNull()
  })

  it('only normalizes a legacy single-account wallet in memory before authentication', () => {
    const userDataPath = createTempDir('teleno-storage-legacy-')
    const storage = createTelenoStorage(userDataPath)
    const walletFilePath = storage.producerWalletFilePath()

    fs.mkdirSync(path.dirname(walletFilePath), { recursive: true })
    fs.writeFileSync(
      walletFilePath,
      JSON.stringify(
        {
          address: '1LegacyAddress',
          encryptedKey: legacySecret('SYNTHETIC_LEGACY_WIF', 'correct-password'),
          encryptedSeedPhrase: null,
          seedDerivationPath: null,
          createdAt: '2026-03-10T00:00:00.000Z'
        },
        null,
        2
      )
    )
    const before = fs.readFileSync(walletFilePath)

    const wallet = storage.loadWalletFile()
    expect(wallet?.version).toBe(2)
    expect(wallet?.activeAccountId).toBeTruthy()
    const stableAccountId = wallet?.activeAccountId
    expect(wallet?.accounts).toHaveLength(1)
    expect(wallet?.accounts?.[0]).toMatchObject({
      address: '1LegacyAddress',
      kind: 'imported-wif'
    })
    expect(storage.loadWalletFile()?.activeAccountId).toBe(stableAccountId)
    expect(storage.listWalletAccounts()[0]?.id).toBe(stableAccountId)

    expect(fs.readFileSync(walletFilePath).equals(before)).toBe(true)
    expect(() => storage.unlockWalletSession('wrong-password')).toThrow()
    expect(fs.readFileSync(walletFilePath).equals(before)).toBe(true)
    expect(storage.unlockWalletSession('correct-password')?.privateKey).toBe('SYNTHETIC_LEGACY_WIF')
    const migrated = JSON.parse(fs.readFileSync(walletFilePath, 'utf8'))
    expect(migrated.version).toBe(2)
    expect(migrated.accounts).toHaveLength(1)
    expect(migrated.accounts[0].id).toBe(stableAccountId)
    expect(migrated.accounts[0].encryptedKey.kdf).toMatchObject({ name: 'scrypt', N: 131072 })
  })

  it('does not reinterpret a declared v2 vault with no valid accounts as flat legacy', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-invalid-v2-'))
    const file = storage.producerWalletFilePath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({
      version: 2,
      address: 'SyntheticAddress',
      encryptedKey: legacySecret('SYNTHETIC_WIF', 'correct-password'),
      accounts: []
    }))
    const before = fs.readFileSync(file)

    expect(storage.walletFileState()).toBe('unreadable')
    expect(storage.loadWalletFile()).toBeNull()
    expect(() => storage.unlockWalletSession('correct-password')).toThrow(/unreadable.*preserved/i)
    expect(fs.readFileSync(file).equals(before)).toBe(true)
  })

  it('preserves an unreadable vault until the explicit recovery deletion route is used', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-unreadable-'))
    const [account] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 1)
    const file = storage.saveWallet(account.privateKeyWif, account.address, 'initial-password')
    const originalSession = structuredClone(storage.getUnlockedWallet())
    fs.writeFileSync(file, '{"version":2,"accounts":[')
    const unreadableBytes = fs.readFileSync(file)

    expect(storage.walletFileState()).toBe('unreadable')
    expect(() => storage.saveWallet(account.privateKeyWif, account.address, 'replacement-password')).toThrow(/preserved/i)
    expect(() => storage.importWalletAccount(account.privateKeyWif, 'replacement-password')).toThrow(/preserved/i)
    expect(fs.readFileSync(file).equals(unreadableBytes)).toBe(true)
    expect(storage.getUnlockedWallet()).toEqual(originalSession)

    expect(storage.deleteWallet()).toBe(true)
    expect(storage.walletFileState()).toBe('missing')
    storage.saveWallet(account.privateKeyWif, account.address, 'replacement-password')
    expect(storage.walletFileState()).toBe('ready')
  })

  it('preserves a vault created after an initial creation request captured absence, then allows confirmed retry', () => {
    const userDataPath = createTempDir('teleno-storage-create-race-')
    const storage = createTelenoStorage(userDataPath)
    const competingStorage = createTelenoStorage(userDataPath)
    const [first, second] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 2)
    const file = storage.producerWalletFilePath()
    const originalReadFileSync = fs.readFileSync.bind(fs) as (...args: unknown[]) => unknown
    let competed = false
    const read = vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: unknown[]) => {
      if (!competed && path.resolve(`${args[0]}`) === path.resolve(file)) {
        competed = true
        competingStorage.saveWallet(first.privateKeyWif, first.address, 'first-password')
        throw Object.assign(new Error('synthetic captured absence'), { code: 'ENOENT' })
      }
      return originalReadFileSync(...args)
    }) as typeof fs.readFileSync)

    try {
      expect(() => storage.saveWallet(second.privateKeyWif, second.address, 'second-password')).toThrow(/newer vault was preserved/i)
    } finally {
      read.mockRestore()
    }

    const beforeRetry = fs.readFileSync(file)
    expect(competed).toBe(true)
    expect(storage.getUnlockedWallet()).toBeNull()
    expect(competingStorage.loadWallet('first-password')?.address).toBe(first.address)
    const approvedRevision = storage.inspectWalletFile().revision
    storage.saveWallet(second.privateKeyWif, second.address, 'second-password', {
      replaceExisting: true,
      expectedWalletRevision: approvedRevision || undefined
    })
    expect(fs.readFileSync(file).equals(beforeRetry)).toBe(false)
    expect(storage.loadWallet('second-password')?.address).toBe(second.address)
  })

  it('preserves a vault created after the missing-vault account import read and retries against the current vault', () => {
    const userDataPath = createTempDir('teleno-storage-import-race-')
    const storage = createTelenoStorage(userDataPath)
    const competingStorage = createTelenoStorage(userDataPath)
    const [first, second] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 2)
    const file = storage.producerWalletFilePath()
    const originalReadFileSync = fs.readFileSync.bind(fs) as (...args: unknown[]) => unknown
    let competed = false
    const read = vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: unknown[]) => {
      if (!competed && path.resolve(`${args[0]}`) === path.resolve(file)) {
        competed = true
        competingStorage.saveWallet(first.privateKeyWif, first.address, 'first-password')
        throw Object.assign(new Error('synthetic captured absence'), { code: 'ENOENT' })
      }
      return originalReadFileSync(...args)
    }) as typeof fs.readFileSync)

    try {
      expect(() => storage.importWalletAccount(second.privateKeyWif, 'first-password')).toThrow(/newer vault was preserved/i)
    } finally {
      read.mockRestore()
    }

    const winnerBytes = fs.readFileSync(file)
    expect(competed).toBe(true)
    expect(storage.getUnlockedWallet()).toBeNull()
    expect(storage.importWalletAccount(second.privateKeyWif, 'first-password')?.address).toBe(second.address)
    expect(fs.readFileSync(file).equals(winnerBytes)).toBe(false)
    expect(storage.listWalletAccounts()).toHaveLength(2)
  })

  it('serializes ordinary writers on one stable coordination file and permits retry', () => {
    const userDataPath = createTempDir('teleno-storage-lock-contention-')
    const storage = createTelenoStorage(userDataPath)
    const contender = createTelenoStorage(userDataPath)
    const [first, second, third] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 3)
    const file = storage.saveWallet(first.privateKeyWif, first.address, 'first-password')
    const coordinationPath = `${file}.coordination.sqlite3`
    const coordinationBefore = fs.statSync(coordinationPath)
    const approvedRevision = storage.inspectWalletFile().revision
    const originalWriteFileSync = fs.writeFileSync.bind(fs) as (...args: unknown[]) => unknown
    let contended = false
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementation(((...args: unknown[]) => {
      if (!contended && `${args[0]}`.startsWith(`${file}.tmp-`)) {
        contended = true
        const currentBytes = fs.readFileSync(file)
        expect(() => contender.saveWallet(third.privateKeyWif, third.address, 'third-password', {
          replaceExisting: true,
          expectedWalletRevision: approvedRevision || undefined
        })).toThrow(/another process.*retry/i)
        expect(fs.readFileSync(file).equals(currentBytes)).toBe(true)
        expect(contender.getUnlockedWallet()).toBeNull()
      }
      return originalWriteFileSync(...args)
    }) as typeof fs.writeFileSync)

    try {
      storage.saveWallet(second.privateKeyWif, second.address, 'second-password', {
        replaceExisting: true,
        expectedWalletRevision: approvedRevision || undefined
      })
    } finally {
      write.mockRestore()
    }

    expect(contended).toBe(true)
    expect(storage.loadWallet('second-password')?.address).toBe(second.address)
    let coordinationAfter = fs.statSync(coordinationPath)
    expect([coordinationAfter.dev, coordinationAfter.ino]).toEqual([coordinationBefore.dev, coordinationBefore.ino])

    contender.saveWallet(third.privateKeyWif, third.address, 'third-password', {
      replaceExisting: true,
      expectedWalletRevision: contender.inspectWalletFile().revision || undefined
    })
    expect(contender.loadWallet('third-password')?.address).toBe(third.address)
    coordinationAfter = fs.statSync(coordinationPath)
    expect([coordinationAfter.dev, coordinationAfter.ino]).toEqual([coordinationBefore.dev, coordinationBefore.ino])

    expect(contender.deleteWallet()).toBe(true)
    expect(storage.walletFileState()).toBe('missing')
    storage.saveWallet(first.privateKeyWif, first.address, 'first-password')
    coordinationAfter = fs.statSync(coordinationPath)
    expect([coordinationAfter.dev, coordinationAfter.ino]).toEqual([coordinationBefore.dev, coordinationBefore.ino])
    expect(coordinationAfter.mode & 0o777).toBe(0o600)
  })

  it('distinguishes live contention and retries after the owner process exits', async () => {
    const userDataPath = createTempDir('teleno-storage-lock-recovery-')
    const storage = createTelenoStorage(userDataPath)
    const file = storage.saveWallet('SYNTHETIC_WIF', 'SyntheticAddress', 'correct-password')
    storage.closeWalletSession()
    const before = fs.readFileSync(file)
    const coordinationPath = `${file}.coordination.sqlite3`
    const coordinationBefore = fs.statSync(coordinationPath)
    const childSource = `
      const holdUntilInterrupted = () => {
        process.stdout.write('ready\\n');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
      };
      if (process.env.TEST_WALLET_STORAGE_MODULE) {
        const fs = require('node:fs');
        const path = require('node:path');
        const originalReadFileSync = fs.readFileSync.bind(fs);
        const walletFilePath = path.resolve(process.env.TEST_WALLET_FILE_PATH);
        let walletReads = 0;
        fs.readFileSync = (...args) => {
          const value = originalReadFileSync(...args);
          if (path.resolve(String(args[0])) === walletFilePath) {
            walletReads += 1;
            if (walletReads === 2) holdUntilInterrupted();
          }
          return value;
        };
        const { createTelenoStorage } = require(process.env.TEST_WALLET_STORAGE_MODULE);
        createTelenoStorage(process.env.TEST_WALLET_USER_DATA_PATH).unlockWalletSession('correct-password');
      } else {
        const Database = require('better-sqlite3');
        const database = new Database(process.env.TEST_WALLET_COORDINATION_PATH, { timeout: 0 });
        database.pragma('busy_timeout = 0');
        database.exec('BEGIN IMMEDIATE');
        holdUntilInterrupted();
      }
    `
    const owner = spawn(process.execPath, ['-e', childSource], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: process.versions.electron ? '1' : process.env.ELECTRON_RUN_AS_NODE,
        TEST_WALLET_COORDINATION_PATH: coordinationPath,
        TEST_WALLET_USER_DATA_PATH: userDataPath,
        TEST_WALLET_FILE_PATH: file
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let ownerStderr = ''
    owner.stderr.on('data', (chunk) => {
      ownerStderr += `${chunk}`
    })

    try {
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer)
          owner.off('error', onError)
          owner.off('exit', onExit)
          if (error) reject(error)
          else resolve()
        }
        const onError = (error: Error) => finish(error)
        const onExit = (code: number | null) => finish(new Error(`Synthetic lock owner exited early (${code}): ${ownerStderr}`))
        const timer = setTimeout(() => finish(new Error('Synthetic lock owner did not become ready.')), 5000)
        owner.once('error', onError)
        owner.once('exit', onExit)
        owner.stdout.once('data', (chunk) => {
          if (!`${chunk}`.includes('ready')) return
          finish()
        })
      })

      expect(() => storage.unlockWalletSession('correct-password')).toThrow(/another process.*retry/i)
      expect(fs.readFileSync(file).equals(before)).toBe(true)
      expect(storage.getUnlockedWallet()).toBeNull()
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) {
        owner.kill('SIGKILL')
        await new Promise<void>((resolve) => owner.once('exit', () => resolve()))
      }
    }

    expect(storage.unlockWalletSession('correct-password')?.privateKey).toBe('SYNTHETIC_WIF')
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    const coordinationAfter = fs.statSync(coordinationPath)
    expect([coordinationAfter.dev, coordinationAfter.ino]).toEqual([coordinationBefore.dev, coordinationBefore.ino])
    expect(fs.existsSync(`${file}.lock`)).toBe(false)
  })

  it('uses the production scrypt descriptor for a new vault and rejects a wrong password', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-scrypt-new-'))
    const file = storage.saveWallet('SYNTHETIC_WIF', 'SyntheticAddress', 'correct-password')
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(raw.accounts[0].encryptedKey.kdf).toEqual({ name: 'scrypt', version: 1, N: 131072, r: 8, p: 1, keyLength: 32 })
    expect(raw.accounts[0].encryptedKey.salt).toMatch(/^[0-9a-f]{64}$/)
    expect(storage.loadWallet('correct-password')?.privateKey).toBe('SYNTHETIC_WIF')
    const before = fs.readFileSync(file)
    expect(() => storage.unlockWalletSession('wrong-password')).toThrow()
    expect(fs.readFileSync(file).equals(before)).toBe(true)
  })

  it('migrates every legacy secret and preserves account metadata only after a valid unlock', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-scrypt-legacy-'))
    const password = 'correct-password'
    const seed = 'synthetic seed words'
    const file = storage.saveWallet('SYNTHETIC_WIF_1', 'SyntheticAddress1', password, { seedPhrase: seed })
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    const first = legacySecret('SYNTHETIC_WIF_1', password)
    raw.encryptedKey = first
    raw.accounts[0].encryptedKey = first
    raw.encryptedSeedPhrase = legacySecret(seed, password)
    raw.accounts.push({
      ...raw.accounts[0],
      id: 'second',
      name: 'Second',
      address: 'SyntheticAddress2',
      kind: 'imported-wif',
      derivationPath: null,
      encryptedKey: legacySecret('SYNTHETIC_WIF_2', password)
    })
    raw.activeAccountId = 'second'
    raw.address = 'SyntheticAddress2'
    raw.encryptedKey = raw.accounts[1].encryptedKey
    fs.writeFileSync(file, JSON.stringify(raw))
    const before = fs.readFileSync(file)
    storage.closeWalletSession()

    expect(() => storage.unlockWalletSession('wrong-password')).toThrow()
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    expect(storage.getUnlockedWallet()).toBeNull()

    const unlocked = storage.unlockWalletSession(password)
    expect(unlocked?.accounts.map((account) => account.privateKey)).toEqual(['SYNTHETIC_WIF_1', 'SYNTHETIC_WIF_2'])
    expect(unlocked?.seedPhrase).toBe(seed)
    const migrated = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(migrated.accounts.map((account: { name: string }) => account.name)).toEqual(['Account 1', 'Second'])
    expect(migrated.accounts.map((account: { encryptedKey: { kdf: unknown } }) => account.encryptedKey.kdf)).toEqual([
      expect.objectContaining({ name: 'scrypt', N: 131072 }),
      expect.objectContaining({ name: 'scrypt', N: 131072 })
    ])
    expect(migrated.encryptedSeedPhrase.kdf).toMatchObject({ name: 'scrypt', N: 131072 })
    expect(migrated.encryptedKey).toEqual(migrated.accounts[1].encryptedKey)
    storage.closeWalletSession()
    expect(storage.unlockWalletSession(password)?.accounts.map((account) => account.privateKey)).toEqual([
      'SYNTHETIC_WIF_1',
      'SYNTHETIC_WIF_2'
    ])
  })

  it('keeps a mixed-KDF vault unchanged when a legacy secret is corrupt, then migrates it when valid', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-scrypt-mixed-'))
    const password = 'correct-password'
    const seedPhrase = 'synthetic seed words'
    const file = storage.saveWallet('SYNTHETIC_WIF', 'SyntheticAddress', password, { seedPhrase })
    const mixed = JSON.parse(fs.readFileSync(file, 'utf8'))
    mixed.encryptedSeedPhrase = legacySecret(seedPhrase, password)
    const originalKey = structuredClone(mixed.accounts[0].encryptedKey)
    storage.closeWalletSession()

    const corrupt = structuredClone(mixed)
    corrupt.encryptedSeedPhrase.authTag = '00'.repeat(16)
    fs.writeFileSync(file, JSON.stringify(corrupt))
    const before = fs.readFileSync(file)
    expect(() => storage.unlockWalletSession(password)).toThrow()
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    expect(storage.getUnlockedWallet()).toBeNull()

    fs.writeFileSync(file, JSON.stringify(mixed))
    expect(storage.unlockWalletSession(password)?.seedPhrase).toBe(seedPhrase)
    const migrated = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(migrated.encryptedSeedPhrase.kdf).toMatchObject({ name: 'scrypt', N: 131072 })
    expect(migrated.accounts[0].encryptedKey).toEqual(originalKey)
  })

  it('preserves the vault and session on unsupported KDF, corrupt legacy data, and failed publication', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-scrypt-failure-'))
    const file = storage.saveWallet('SYNTHETIC_WIF', 'SyntheticAddress', 'correct-password')
    const originalSession = structuredClone(storage.getUnlockedWallet())
    const original = JSON.parse(fs.readFileSync(file, 'utf8'))

    const invalid = structuredClone(original)
    invalid.accounts[0].encryptedKey.kdf.N = 2 ** 25
    invalid.encryptedKey = invalid.accounts[0].encryptedKey
    fs.writeFileSync(file, JSON.stringify(invalid))
    let before = fs.readFileSync(file)
    expect(() => storage.unlockWalletSession('correct-password')).toThrow(/KDF/)
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    expect(storage.getUnlockedWallet()).toEqual(originalSession)

    const corruptAlias = structuredClone(original)
    corruptAlias.encryptedKey.authTag = '00'.repeat(16)
    fs.writeFileSync(file, JSON.stringify(corruptAlias))
    before = fs.readFileSync(file)
    expect(() => storage.unlockWalletSession('correct-password')).toThrow()
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    expect(storage.getUnlockedWallet()).toEqual(originalSession)

    const corrupt = structuredClone(original)
    corrupt.accounts[0].encryptedKey = legacySecret('SYNTHETIC_WIF', 'correct-password')
    corrupt.accounts[0].encryptedKey.authTag = '00'.repeat(16)
    corrupt.encryptedKey = corrupt.accounts[0].encryptedKey
    fs.writeFileSync(file, JSON.stringify(corrupt))
    before = fs.readFileSync(file)
    expect(() => storage.unlockWalletSession('correct-password')).toThrow()
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    expect(storage.getUnlockedWallet()).toEqual(originalSession)

    const legacy = structuredClone(original)
    legacy.accounts[0].encryptedKey = legacySecret('SYNTHETIC_WIF', 'correct-password')
    legacy.encryptedKey = legacy.accounts[0].encryptedKey
    fs.writeFileSync(file, JSON.stringify(legacy))
    before = fs.readFileSync(file)
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('synthetic publication failure') })
    try {
      expect(() => storage.unlockWalletSession('correct-password')).toThrow(/publication failure/)
    } finally {
      rename.mockRestore()
    }
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    expect(storage.getUnlockedWallet()).toEqual(originalSession)
  })

  it('rejects a migration when an ordinary competing writer publishes a newer vault', () => {
    const userDataPath = createTempDir('teleno-storage-competing-write-')
    const storage = createTelenoStorage(userDataPath)
    const competingStorage = createTelenoStorage(userDataPath)
    const file = storage.saveWallet('SYNTHETIC_OLD_WIF', 'SyntheticOldAddress', 'correct-password')
    const legacy = JSON.parse(fs.readFileSync(file, 'utf8'))
    legacy.accounts[0].encryptedKey = legacySecret('SYNTHETIC_OLD_WIF', 'correct-password')
    legacy.encryptedKey = legacy.accounts[0].encryptedKey
    const legacyBytes = JSON.stringify(legacy)
    storage.saveWallet('SYNTHETIC_SESSION_WIF', 'SyntheticSessionAddress', 'session-password', {
      replaceExisting: true,
      expectedWalletRevision: storage.inspectWalletFile().revision || undefined
    })
    const originalSession = structuredClone(storage.getUnlockedWallet())
    fs.writeFileSync(file, legacyBytes)
    const legacyRevision = competingStorage.inspectWalletFile().revision

    const originalReadFileSync = fs.readFileSync.bind(fs) as (...args: unknown[]) => unknown
    let competed = false
    const read = vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: unknown[]) => {
      const result = originalReadFileSync(...args)
      if (!competed && path.resolve(`${args[0]}`) === path.resolve(file)) {
        competed = true
        competingStorage.saveWallet('SYNTHETIC_NEW_WIF', 'SyntheticNewAddress', 'new-password', {
          replaceExisting: true,
          expectedWalletRevision: legacyRevision || undefined
        })
      }
      return result
    }) as typeof fs.readFileSync)

    try {
      expect(() => storage.unlockWalletSession('correct-password')).toThrow(/newer vault was preserved/i)
    } finally {
      read.mockRestore()
    }

    expect(competed).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).address).toBe('SyntheticNewAddress')
    expect(competingStorage.loadWallet('new-password')?.privateKey).toBe('SYNTHETIC_NEW_WIF')
    expect(storage.getUnlockedWallet()).toEqual(originalSession)
  })

  it('keeps a valid watch-only vault usable without inventing an authentication secret', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-scrypt-watch-only-'))
    const file = storage.saveWallet('SYNTHETIC_WIF', 'SyntheticAddress', 'initial-password')
    const first = storage.listWalletAccounts()[0]
    storage.importWatchWalletAccount('SyntheticWatchAddress', 'Observer')
    storage.removeWalletAccount(first.id)
    storage.closeWalletSession()
    const before = fs.readFileSync(file)

    const unlocked = storage.unlockWalletSession('irrelevant-for-watch-only')
    expect(unlocked?.accounts).toMatchObject([{ kind: 'watch-only', privateKey: null }])
    expect(fs.readFileSync(file).equals(before)).toBe(true)
  })

  it('refuses a derived-account write after vault replacement and succeeds after fresh authentication', () => {
    const userDataPath = createTempDir('teleno-storage-session-revision-')
    const originalStorage = createTelenoStorage(userDataPath)
    const replacementStorage = createTelenoStorage(userDataPath)
    const originalSeed = 'test test test test test test test test test test test junk'
    const replacementSeed = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
    const [originalAccount] = deriveWalletAccountsFromSeed(originalSeed, 1)
    const [replacementAccount, expectedDerived] = deriveWalletAccountsFromSeed(replacementSeed, 2)

    const file = originalStorage.saveWallet(originalAccount.privateKeyWif, originalAccount.address, 'original-password', {
      seedPhrase: originalSeed,
      derivationPath: originalAccount.derivationPath
    })
    replacementStorage.saveWallet(replacementAccount.privateKeyWif, replacementAccount.address, 'replacement-password', {
      seedPhrase: replacementSeed,
      derivationPath: replacementAccount.derivationPath,
      replaceExisting: true,
      expectedWalletRevision: replacementStorage.inspectWalletFile().revision || undefined
    })
    const replacementBytes = fs.readFileSync(file)

    expect(() => originalStorage.createDerivedWalletAccount('Stale derived account')).toThrow(/changed.*unlock.*again/i)
    expect(fs.readFileSync(file).equals(replacementBytes)).toBe(true)
    expect(originalStorage.getUnlockedWallet()).toBeNull()

    expect(originalStorage.unlockWalletSession('replacement-password')?.address).toBe(replacementAccount.address)
    const created = originalStorage.createDerivedWalletAccount('Replacement account 2')
    expect(created?.address).toBe(expectedDerived.address)
    originalStorage.closeWalletSession()

    const reopenedStorage = createTelenoStorage(userDataPath)
    expect(reopenedStorage.unlockWalletSession('replacement-password')?.address).toBe(expectedDerived.address)
    const secrets = reopenedStorage.loadWalletAccountSecrets(created?.id)
    expect(secrets.privateKeyWif).toBe(expectedDerived.privateKeyWif)
    expect(Signer.fromWif(secrets.privateKeyWif || '').getAddress()).toBe(created?.address)
  })

  it('keeps authenticated import state prospective through duplicate and publication refusal paths', () => {
    const userDataPath = createTempDir('teleno-storage-import-session-publication-')
    const storage = createTelenoStorage(userDataPath)
    const replacementStorage = createTelenoStorage(userDataPath)
    const [original, duplicate, replacement, imported] = deriveWalletAccountsFromSeed(
      'test test test test test test test test test test test junk',
      4
    )
    const password = 'shared-password'
    const file = storage.saveWallet(original.privateKeyWif, original.address, password)
    const currentSession = structuredClone(storage.getUnlockedWallet())
    expect(storage.importWalletAccount(original.privateKeyWif, password)).toBeNull()
    expect(storage.getUnlockedWallet()).toEqual(currentSession)

    replacementStorage.saveWallet(duplicate.privateKeyWif, duplicate.address, password, {
      replaceExisting: true,
      expectedWalletRevision: replacementStorage.inspectWalletFile().revision || undefined
    })
    const duplicateVaultBytes = fs.readFileSync(file)
    expect(storage.importWalletAccount(duplicate.privateKeyWif, password)).toBeNull()
    expect(fs.readFileSync(file)).toEqual(duplicateVaultBytes)
    expect(storage.getUnlockedWallet()).toBeNull()

    expect(storage.unlockWalletSession(password)?.privateKey).toBe(duplicate.privateKeyWif)
    replacementStorage.saveWallet(replacement.privateKeyWif, replacement.address, password, {
      replaceExisting: true,
      expectedWalletRevision: replacementStorage.inspectWalletFile().revision || undefined
    })
    const replacementVaultBytes = fs.readFileSync(file)
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('synthetic publication refusal')
    })
    try {
      expect(() => storage.importWalletAccount(imported.privateKeyWif, password)).toThrow(/publication refusal/)
    } finally {
      rename.mockRestore()
    }
    expect(fs.readFileSync(file)).toEqual(replacementVaultBytes)
    expect(storage.getUnlockedWallet()).toBeNull()

    expect(storage.unlockWalletSession(password)?.privateKey).toBe(replacement.privateKeyWif)
    expect(storage.importWalletAccount(imported.privateKeyWif, password)?.address).toBe(imported.address)
    expect(storage.getUnlockedWallet()?.privateKey).toBe(imported.privateKeyWif)
    storage.closeWalletSession()
    expect(storage.unlockWalletSession(password)?.accounts.map((account) => account.privateKey)).toEqual([
      replacement.privateKeyWif,
      imported.privateKeyWif
    ])
  }, 15000)

  it('manages multiple wallet accounts inside the same vault', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-accounts-'))
    const seedPhrase = 'test test test test test test test test test test test junk'
    const [firstAccount] = deriveWalletAccountsFromSeed(seedPhrase, 1)

    storage.saveWallet(firstAccount.privateKeyWif, firstAccount.address, 'secret-password', {
      seedPhrase,
      derivationPath: firstAccount.derivationPath
    })

    const secondDerived = storage.createDerivedWalletAccount('Account 2')
    expect(secondDerived).toMatchObject({
      name: 'Account 2',
      kind: 'derived',
      isActive: true
    })

    const watchOnly = storage.importWatchWalletAccount('1WatchOnlyAddress', 'Observer')
    expect(watchOnly).toMatchObject({
      name: 'Observer',
      kind: 'watch-only',
      isActive: true
    })

    const renamed = storage.renameWalletAccount(watchOnly?.id || '', 'Node Watcher')
    expect(renamed?.name).toBe('Node Watcher')

    const activeFirst = storage.setActiveWalletAccount(secondDerived?.id || '')
    expect(activeFirst?.id).toBe(secondDerived?.id)
    expect(storage.resolveWalletQueryAddress(undefined, secondDerived?.id)).toBe(secondDerived?.address || null)

    const accountsBeforeRemove = storage.listWalletAccounts()
    expect(accountsBeforeRemove).toHaveLength(3)
    expect(accountsBeforeRemove.find((account) => account.id === secondDerived?.id)?.isActive).toBe(true)

    const remaining = storage.removeWalletAccount(watchOnly?.id || '')
    expect(remaining).toHaveLength(2)
    expect(remaining?.some((account) => account.id === watchOnly?.id)).toBe(false)
    expect(storage.loadWalletFile()?.accounts).toHaveLength(2)
  })

  it('upgrades a matching watch-only account when its WIF is imported', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-upgrade-watch-'))
    const seedPhrase = 'test test test test test test test test test test test junk'
    const [firstAccount, secondAccount] = deriveWalletAccountsFromSeed(seedPhrase, 2)

    storage.saveWallet(firstAccount.privateKeyWif, firstAccount.address, 'secret-password', {
      seedPhrase,
      derivationPath: firstAccount.derivationPath
    })

    const watchOnly = storage.importWatchWalletAccount(secondAccount.address, 'Producer address')
    expect(watchOnly).toMatchObject({
      address: secondAccount.address,
      kind: 'watch-only',
      hasPrivateKey: false,
      isActive: true
    })

    const upgraded = storage.importWalletAccount(secondAccount.privateKeyWif, 'secret-password', 'Producer address')
    expect(upgraded).toMatchObject({
      id: watchOnly?.id,
      address: secondAccount.address,
      kind: 'imported-wif',
      hasPrivateKey: true,
      isActive: true
    })

    const accounts = storage.listWalletAccounts()
    expect(accounts).toHaveLength(2)
    expect(accounts.filter((account) => account.address === secondAccount.address)).toHaveLength(1)
    expect(storage.getUnlockedWallet()?.activeAccountId).toBe(watchOnly?.id)
    expect(storage.getUnlockedWallet()?.privateKey).toBe(secondAccount.privateKeyWif)
  })

  it('rejects a different password before changing an existing vault or unlocked session', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-password-'))
    const seedPhrase = 'test test test test test test test test test test test junk'
    const [first, second] = deriveWalletAccountsFromSeed(seedPhrase, 2)
    const walletFilePath = storage.saveWallet(first.privateKeyWif, first.address, 'original-password', {
      seedPhrase,
      derivationPath: first.derivationPath
    })
    const before = fs.readFileSync(walletFilePath)
    const unlockedBefore = structuredClone(storage.getUnlockedWallet())

    expect(() => storage.importWalletAccount(second.privateKeyWif, 'other-password')).toThrow()
    expect(fs.readFileSync(walletFilePath).equals(before)).toBe(true)
    expect(storage.getUnlockedWallet()).toEqual(unlockedBefore)
    expect(storage.loadWallet('original-password')?.privateKey).toBe(first.privateKeyWif)
  })

  it('rejects a different password when upgrading a watch-only account', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-password-watch-'))
    const [first, second] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 2)
    const walletFilePath = storage.saveWallet(first.privateKeyWif, first.address, 'original-password')
    const watch = storage.importWatchWalletAccount(second.address)
    const before = fs.readFileSync(walletFilePath)
    const unlockedBefore = structuredClone(storage.getUnlockedWallet())

    expect(() => storage.importWalletAccount(second.privateKeyWif, 'other-password')).toThrow()
    expect(fs.readFileSync(walletFilePath).equals(before)).toBe(true)
    expect(storage.getUnlockedWallet()).toEqual(unlockedBefore)
    expect(storage.loadWallet('original-password')?.accounts.find((account) => account.id === watch?.id)?.kind).toBe('watch-only')
  })

  it('imports with the original password and keeps previous secrets readable', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-password-valid-'))
    const [first, second] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 2)
    storage.saveWallet(first.privateKeyWif, first.address, 'original-password')
    expect(storage.importWalletAccount(second.privateKeyWif, 'original-password')?.address).toBe(second.address)
    const loaded = storage.loadWallet('original-password')
    expect(loaded?.accounts.map((account) => account.privateKey)).toEqual([first.privateKeyWif, second.privateKeyWif])
    expect(() => storage.loadWallet('other-password')).toThrow()
  })

  it('creates a new vault through account import when no file exists', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-password-new-'))
    const [first] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 1)
    expect(storage.importWalletAccount(first.privateKeyWif, 'original-password')?.address).toBe(first.address)
    expect(storage.loadWallet('original-password')?.privateKey).toBe(first.privateKeyWif)
  })

  it('leaves an existing vault without an authenticatable secret unchanged', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-password-empty-'))
    const [first, second] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 2)
    const walletFilePath = storage.saveWallet(first.privateKeyWif, first.address, 'original-password')
    const wallet = JSON.parse(fs.readFileSync(walletFilePath, 'utf8'))
    wallet.encryptedKey = null
    wallet.accounts[0].encryptedKey = null
    fs.writeFileSync(walletFilePath, JSON.stringify(wallet))
    const before = fs.readFileSync(walletFilePath)

    expect(() => storage.importWalletAccount(second.privateKeyWif, 'original-password')).toThrow()
    expect(fs.readFileSync(walletFilePath).equals(before)).toBe(true)
  })

  it.each(['malformed encrypted field', 'malformed account'])('refuses first password setup with a %s', (damage) => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-watch-only-invalid-'))
    const [first, second] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 2)
    const walletFilePath = storage.saveWallet(first.privateKeyWif, first.address, 'original-password')
    const [priorAccount] = storage.listWalletAccounts()
    storage.importWatchWalletAccount(second.address)
    storage.removeWalletAccount(priorAccount.id)
    const wallet = JSON.parse(fs.readFileSync(walletFilePath, 'utf8'))
    if (damage === 'malformed encrypted field') {
      wallet.encryptedKey = 'incomplete'
    } else {
      wallet.accounts.push(null)
    }
    fs.writeFileSync(walletFilePath, JSON.stringify(wallet))
    const before = fs.readFileSync(walletFilePath)

    expect(storage.walletFileState()).toBe('unreadable')
    expect(() => storage.importWalletAccount(first.privateKeyWif, 'other-password')).toThrow(/unreadable.*preserved/i)
    expect(fs.readFileSync(walletFilePath)).toEqual(before)
  })

  it('does not migrate a legacy file before rejecting a different password', () => {
    const storage = createTelenoStorage(createTempDir('teleno-storage-password-legacy-'))
    const [first, second] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 2)
    const walletFilePath = storage.saveWallet(first.privateKeyWif, first.address, 'original-password')
    const wallet = JSON.parse(fs.readFileSync(walletFilePath, 'utf8'))
    delete wallet.version
    delete wallet.accounts
    delete wallet.activeAccountId
    fs.writeFileSync(walletFilePath, JSON.stringify(wallet))
    const before = fs.readFileSync(walletFilePath)

    expect(() => storage.importWalletAccount(second.privateKeyWif, 'other-password')).toThrow()
    expect(fs.readFileSync(walletFilePath).equals(before)).toBe(true)
    expect(storage.importWalletAccount(second.privateKeyWif, 'original-password')?.address).toBe(second.address)
    expect(storage.loadWallet('original-password')?.accounts).toHaveLength(2)
  })
})
