import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { WALLET_IDLE_LOCK_MS, createTelenoStorage } from './teleno-storage'
import { createWalletService, deriveWalletAccountsFromSeed, walletDerivationPath } from './wallet-service'

const tempDirs: string[] = []

function createTempDir(prefix: string): string {
  const dirPath = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dirPath)
  return dirPath
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dirPath = tempDirs.pop()
    if (dirPath) fs.rmSync(dirPath, { recursive: true, force: true })
  }
})

function createWalletTestService(options?: {
  updateConfigProducerAddress?: (address: string, input?: { network?: string; baseDir?: string }) => string | null
}) {
  const storage = createTelenoStorage(createTempDir('wallet-service-'))

  return {
    storage,
    service: createWalletService({
      loadTelenoWalletFile: (network, migrate) => storage.loadWalletFile(network, migrate),
      telenoWalletFileState: (network) => storage.walletFileState(network),
      inspectTelenoWalletFile: (network) => storage.inspectWalletFile(network),
      telenoProducerWalletFilePath: (network) => storage.producerWalletFilePath(network),
      currentUnlockedProducerWallet: (network) => storage.getUnlockedWallet(network),
      saveTelenoWallet: (privateKey, address, password, options) => storage.saveWallet(privateKey, address, password, options),
      deleteTelenoWallet: (network) => storage.deleteWallet(network),
      closeTelenoWalletSession: (network) => storage.closeWalletSession(network),
      unlockTelenoWalletSession: (password, network) => storage.unlockWalletSession(password, network),
      listWalletAccounts: (network) => storage.listWalletAccounts(network),
      setActiveWalletAccount: (accountId, network) => storage.setActiveWalletAccount(accountId, network),
      createDerivedWalletAccount: (name, network) => storage.createDerivedWalletAccount(name, network),
      importAdditionalWalletAccount: (privateKey, password, name, network) =>
        storage.importWalletAccount(privateKey, password, name, network),
      importWatchWalletAccount: (address, name, network) => storage.importWatchWalletAccount(address, name, network),
      renameWalletAccount: (accountId, name, network) => storage.renameWalletAccount(accountId, name, network),
      removeWalletAccount: (accountId, network) => storage.removeWalletAccount(accountId, network),
      loadWalletAccountSecrets: (accountId, network) => storage.loadWalletAccountSecrets(accountId, network),
      resolveWalletRpcUrl: () => 'http://127.0.0.1:8080/',
      resolveWalletQueryAddress: (address, accountId) => storage.resolveWalletQueryAddress(address, accountId),
      parseWalletArgs: (value) => (typeof value === 'string' ? JSON.parse(value) : value || {}),
      loadContractWithFetchedAbi: async () => {
        throw new Error('Not used in this test.')
      },
      formatWholeUnits: () => null,
      safeIsChecksumAddress: () => true,
      loadProducerProfile: () => null,
      updateConfigProducerAddress: options?.updateConfigProducerAddress
    })
  }
}

describe('wallet-service helpers', () => {
  it('rejects a wrong password on a scoped legacy vault and keeps its response IDs consistent', async () => {
    const { storage, service } = createWalletTestService()
    const [first, second] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 2)
    const network = 'mainnet'
    const walletFilePath = storage.saveWallet(first.privateKeyWif, first.address, 'original-password', { network })
    const legacy = JSON.parse(fs.readFileSync(walletFilePath, 'utf8'))
    delete legacy.version
    delete legacy.accounts
    delete legacy.activeAccountId
    fs.writeFileSync(walletFilePath, JSON.stringify(legacy))
    const before = fs.readFileSync(walletFilePath)
    const unlockedBefore = structuredClone(storage.getUnlockedWallet(network))

    const input = { privateKey: second.privateKeyWif, network } as const
    const result = await service.walletImportAccount({ ...input, password: 'other-password' })
    expect(result).toMatchObject({
      ok: false,
      output: 'Could not import the wallet account.',
      walletAddress: first.address,
      account: null
    })
    expect(result.activeAccountId).toBeTruthy()
    expect(result.accounts).toMatchObject([{ id: result.activeAccountId, address: first.address, isActive: true }])
    expect(fs.readFileSync(walletFilePath)).toEqual(before)
    expect(storage.getUnlockedWallet(network)).toEqual(unlockedBefore)

    const accepted = await service.walletImportAccount({ ...input, password: 'original-password' })
    expect(accepted).toMatchObject({ ok: true, account: { address: second.address } })
    storage.closeWalletSession(network)
    const unlocked = storage.unlockWalletSession('original-password', network)
    expect(unlocked?.accounts.map((account) => account.privateKey)).toEqual([first.privateKeyWif, second.privateKeyWif])
  })

  it.each([
    { action: 'adding a new address', upgrade: false },
    { action: 'upgrading a watched address', upgrade: true }
  ])('sets the first password in a watch-only vault when $action', async ({ upgrade }) => {
    const { storage, service } = createWalletTestService()
    const [original, watched, retained] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 3)
    const network = 'mainnet'
    storage.saveWallet(original.privateKeyWif, original.address, 'previous-password', { network })
    const [priorAccount] = storage.listWalletAccounts(network)
    const watchedAccount = storage.importWatchWalletAccount(watched.address, 'Watched', network)
    const retainedAccount = storage.importWatchWalletAccount(retained.address, 'Retained', network)
    expect(storage.removeWalletAccount(priorAccount.id, network)?.map((account) => account.kind))
      .toEqual(['watch-only', 'watch-only'])

    const imported = upgrade ? watched : original
    const result = await service.walletImportAccount({
      privateKey: imported.privateKeyWif,
      password: 'first-vault-password',
      network
    })
    expect(result).toMatchObject({ ok: true, account: { address: imported.address, kind: 'imported-wif', isActive: true } })
    expect(result.accounts).toHaveLength(upgrade ? 2 : 3)
    expect(result.accounts.find((account) => account.id === watchedAccount?.id)?.kind)
      .toBe(upgrade ? 'imported-wif' : 'watch-only')
    expect(result.accounts.find((account) => account.id === retainedAccount?.id))
      .toMatchObject({ address: retained.address, name: 'Retained', kind: 'watch-only' })

    storage.closeWalletSession(network)
    const unlocked = storage.unlockWalletSession('first-vault-password', network)
    expect(unlocked).toMatchObject({ activeAccountId: result.activeAccountId, privateKey: imported.privateKeyWif })
  })

  it('builds the expected derivation path', () => {
    expect(walletDerivationPath(0)).toBe("m/44'/659'/0'/0/0")
    expect(walletDerivationPath(1)).toBe("m/44'/659'/1'/0/0")
  })

  it('derives deterministic accounts from a seed phrase', () => {
    const accounts = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 2)

    expect(accounts).toEqual([
      {
        index: 1,
        derivationPath: "m/44'/659'/0'/0/0",
        address: '1pVJaALjb2fqumng21HvvBy5Bjv7u3vNZ',
        privateKeyWif: 'L2QJx8FHPi1jBEun99vrtMp7MmsZuNX7KPHndbHJ1gZRRgziCgFe'
      },
      {
        index: 2,
        derivationPath: "m/44'/659'/1'/0/0",
        address: '1BY9XCXrqMeViAEVhYQPcGGSYPzrwyQkEM',
        privateKeyWif: 'Kwek5DC4oZeU7f97DM1Y1hDnUaVL49Z43r3RjA5SbYgUQVxqFjaz'
      }
    ])
  })

  it('manages accounts through the wallet service', async () => {
    const { service } = createWalletTestService()
    const seedPhrase = 'test test test test test test test test test test test junk'
    const [firstAccount, secondAccount] = deriveWalletAccountsFromSeed(seedPhrase, 2)

    const importResult = await service.walletImport({
      privateKey: firstAccount.privateKeyWif,
      password: 'secret-password',
      seedPhrase,
      derivationPath: firstAccount.derivationPath
    })
    expect(importResult.ok).toBe(true)

    const overview = await service.walletOverview()
    expect(overview.ok).toBe(true)
    expect(overview.accountCount).toBe(1)
    expect(overview.activeAccountName).toBe('Account 1')

    const created = await service.walletCreateDerivedAccount({ name: 'Account 2' })
    expect(created.ok).toBe(true)
    expect(created.activeAccountId).toBe(created.account?.id || null)
    expect(created.accounts).toHaveLength(2)

    const importedWatch = await service.walletImportWatchAccount({
      address: '1WatchOnlyAddress',
      name: 'Observer'
    })
    expect(importedWatch.ok).toBe(true)
    expect(importedWatch.account?.kind).toBe('watch-only')

    const listResult = await service.walletListAccounts()
    expect(listResult.accounts).toHaveLength(3)
    expect(listResult.accounts.find((account) => account.address === secondAccount.address)?.kind).toBe('derived')

    const activeResult = await service.walletSetActiveAccount({ accountId: created.account?.id || '' })
    expect(activeResult.ok).toBe(true)
    expect(activeResult.activeAccount?.address).toBe(secondAccount.address)

    const renameResult = await service.walletRenameAccount({
      accountId: importedWatch.account?.id || '',
      name: 'Node Watcher'
    })
    expect(renameResult.ok).toBe(true)
    expect(renameResult.account?.name).toBe('Node Watcher')

    const refusedSecrets = await service.walletShowSeed()
    expect(refusedSecrets.ok).toBe(false)
    expect(refusedSecrets.output).toContain('Enter the wallet password again')
    expect(refusedSecrets.firstAccountPrivateKeyWif).toBeNull()
    expect(refusedSecrets.seedPhrase).toBeNull()

    const wrongPasswordSecrets = await service.walletShowSeed({ password: 'wrong-password' })
    expect(wrongPasswordSecrets.ok).toBe(false)
    expect(wrongPasswordSecrets.firstAccountPrivateKeyWif).toBeNull()
    expect(wrongPasswordSecrets.seedPhrase).toBeNull()

    const showSecrets = await service.walletShowSeed({ password: 'secret-password' })
    expect(showSecrets.ok).toBe(true)
    expect(showSecrets.accountId).toBe(created.account?.id || null)
    expect(showSecrets.accountName).toBe('Account 2')
    expect(showSecrets.firstAccountAddress).toBe(secondAccount.address)
    expect(showSecrets.firstAccountPrivateKeyWif).toBe(secondAccount.privateKeyWif)
    expect(showSecrets.seedPhrase).toBe(seedPhrase)

    const removeResult = await service.walletRemoveAccount({ accountId: importedWatch.account?.id || '' })
    expect(removeResult.ok).toBe(true)
    expect(removeResult.accounts).toHaveLength(2)
  })

  it('preserves the vault when Add Account reaches an expired main-process session', async () => {
    vi.useFakeTimers()
    try {
      const { service, storage } = createWalletTestService()
      const [firstAccount, secondAccount] = deriveWalletAccountsFromSeed(
        'test test test test test test test test test test test junk',
        2
      )
      const password = 'secret-password'
      const initial = await service.walletImport({
        privateKey: firstAccount.privateKeyWif,
        password
      })
      expect(initial.ok).toBe(true)

      const staleUnlockedOverview = await service.walletOverview()
      expect(staleUnlockedOverview.unlocked).toBe(true)
      const walletPath = storage.producerWalletFilePath('mainnet')
      const vaultBeforeExpiry = fs.readFileSync(walletPath)
      const selectedAccountBeforeExpiry = staleUnlockedOverview.activeAccountId

      vi.advanceTimersByTime(WALLET_IDLE_LOCK_MS)

      const refused = await service.walletImportAccount({
        privateKey: secondAccount.privateKeyWif,
        password,
        name: 'Second account'
      })
      expect(refused.ok).toBe(false)
      expect(refused.output).toContain('Unlock the wallet before importing another account')
      expect(refused).toMatchObject({
        walletAddress: null,
        activeAccountId: null,
        account: null,
        accounts: []
      })
      const vaultAfterRefusal = fs.readFileSync(walletPath)
      expect(vaultAfterRefusal).toEqual(vaultBeforeExpiry)
      expect(JSON.parse(vaultAfterRefusal.toString('utf8')).activeAccountId).toBe(selectedAccountBeforeExpiry)
      expect(storage.getUnlockedWallet('mainnet')).toBeNull()

      const unlocked = await service.walletUnlock({ password })
      expect(unlocked.ok).toBe(true)

      const imported = await service.walletImportAccount({
        privateKey: secondAccount.privateKeyWif,
        password,
        name: 'Second account'
      })
      expect(imported.ok).toBe(true)
      expect(imported.account?.address).toBe(secondAccount.address)
      expect(imported.activeAccountId).toBe(imported.account?.id)
      expect(imported.accounts).toHaveLength(2)
      expect(fs.readFileSync(walletPath)).not.toEqual(vaultBeforeExpiry)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a locked flat legacy vault byte-identical when Add Account is refused', async () => {
    const { service, storage } = createWalletTestService()
    const [account] = deriveWalletAccountsFromSeed(
      'test test test test test test test test test test test junk',
      1
    )
    const walletPath = storage.producerWalletFilePath('mainnet')
    const legacyVault = Buffer.from(
      JSON.stringify(
        {
          address: '1LegacyAddress',
          encryptedKey: {
            encrypted: 'deadbeef',
            salt: '00',
            iv: '11',
            authTag: '22'
          },
          encryptedSeedPhrase: null,
          seedDerivationPath: null,
          createdAt: '2026-03-10T00:00:00.000Z'
        },
        null,
        2
      )
    )
    fs.mkdirSync(path.dirname(walletPath), { recursive: true })
    fs.writeFileSync(walletPath, legacyVault)

    const refused = await service.walletImportAccount({
      privateKey: account.privateKeyWif,
      password: 'secret-password',
      name: 'Should not import',
      network: 'mainnet'
    })

    expect(refused.ok).toBe(false)
    expect(refused.output).toContain('Unlock the wallet before importing another account')
    expect(refused).toMatchObject({
      walletAddress: null,
      activeAccountId: null,
      account: null,
      accounts: []
    })
    const vaultAfterRefusal = fs.readFileSync(walletPath)
    expect(vaultAfterRefusal).toEqual(legacyVault)
    expect(JSON.parse(vaultAfterRefusal.toString('utf8')).accounts).toBeUndefined()
  })

  it('returns a recovery-oriented message when wallet decryption fails', async () => {
    const { service } = createWalletTestService()
    const [firstAccount] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 1)

    const importResult = await service.walletImport({
      privateKey: firstAccount.privateKeyWif,
      password: 'correct-password'
    })
    expect(importResult.ok).toBe(true)

    const unlockResult = await service.walletUnlock({ password: 'wrong-password' })

    expect(unlockResult.ok).toBe(false)
    expect(unlockResult.output).toContain('The password did not unlock the stored wallet')
    expect(unlockResult.output).not.toContain('Unsupported state')
    expect(unlockResult.output).not.toContain('authenticate data')
  })

  it('reports an unreadable vault as existing and blocks replacement until explicit deletion', async () => {
    const { service, storage } = createWalletTestService()
    const [account] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 1)
    const file = storage.producerWalletFilePath('mainnet')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{"version":2,"accounts":[')
    const before = fs.readFileSync(file)

    const overview = await service.walletOverview({ network: 'mainnet' })
    expect(overview).toMatchObject({
      ok: false,
      walletExists: true,
      walletState: 'unreadable',
      accountCount: 0,
      accounts: [],
      unlocked: false
    })
    expect(overview.output).toContain('bytes were preserved')

    const imported = await service.walletImport({
      network: 'mainnet',
      privateKey: account.privateKeyWif,
      password: 'replacement-password'
    })
    expect(imported.ok).toBe(false)
    expect(imported.output).toContain('Delete it explicitly')
    expect(fs.readFileSync(file).equals(before)).toBe(true)

    const unlocked = await service.walletUnlock({ network: 'mainnet', password: 'replacement-password' })
    expect(unlocked.ok).toBe(false)
    expect(unlocked.output).toContain('bytes were preserved')
  })

  it('requires an explicit exact revision before root import replaces a vault', async () => {
    const { service, storage } = createWalletTestService()
    const [first, second, third] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 3)
    expect((await service.walletImport({ privateKey: first.privateKeyWif, password: 'first-password' })).ok).toBe(true)
    const approved = await service.walletOverview()
    const walletPath = storage.producerWalletFilePath('mainnet')
    const firstBytes = fs.readFileSync(walletPath)
    const firstSession = structuredClone(storage.getUnlockedWallet('mainnet'))

    const unconfirmed = await service.walletImport({ privateKey: second.privateKeyWif, password: 'second-password' })
    expect(unconfirmed.ok).toBe(false)
    expect(unconfirmed.output).toContain('explicitly confirm replacement')
    expect(unconfirmed.output).toContain('Close and reopen the replacement dialog')
    expect(fs.readFileSync(walletPath).equals(firstBytes)).toBe(true)
    expect(storage.getUnlockedWallet('mainnet')).toEqual(firstSession)

    const confirmed = await service.walletImport({
      privateKey: second.privateKeyWif,
      password: 'second-password',
      replaceExisting: true,
      expectedWalletRevision: approved.walletRevision || undefined
    })
    expect(confirmed.ok).toBe(true)
    expect(confirmed.address).toBe(second.address)
    const replacementBytes = fs.readFileSync(walletPath)
    const replacementSession = structuredClone(storage.getUnlockedWallet('mainnet'))

    const staleConfirmation = await service.walletImport({
      privateKey: third.privateKeyWif,
      password: 'third-password',
      replaceExisting: true,
      expectedWalletRevision: approved.walletRevision || undefined
    })
    expect(staleConfirmation.ok).toBe(false)
    expect(staleConfirmation.output).toContain('no longer current')
    expect(staleConfirmation.output).toContain('Close and reopen the replacement dialog')
    expect(fs.readFileSync(walletPath).equals(replacementBytes)).toBe(true)
    expect(storage.getUnlockedWallet('mainnet')).toEqual(replacementSession)
  })

  it('syncs non-mainnet private-key wallet account changes to the runtime producer config', async () => {
    const updates: Array<{ address: string; network?: string; baseDir?: string }> = []
    const { service } = createWalletTestService({
      updateConfigProducerAddress: (address, input) => {
        updates.push({ address, network: input?.network, baseDir: input?.baseDir })
        return `${input?.baseDir || '/tmp/teleno'}/config.yml`
      }
    })
    const seedPhrase = 'test test test test test test test test test test test junk'
    const [firstAccount] = deriveWalletAccountsFromSeed(seedPhrase, 1)

    const importResult = await service.walletImport({
      privateKey: firstAccount.privateKeyWif,
      password: 'secret-password',
      seedPhrase,
      derivationPath: firstAccount.derivationPath,
      network: 'testnet',
      baseDir: '/tmp/testnet-basedir'
    })
    expect(importResult.ok).toBe(true)
    expect(importResult.output).toContain('/tmp/testnet-basedir/config.yml')
    expect(updates).toEqual([
      {
        address: firstAccount.address,
        network: 'testnet',
        baseDir: '/tmp/testnet-basedir'
      }
    ])

    const derived = await service.walletCreateDerivedAccount({
      name: 'Producer 2',
      network: 'testnet',
      baseDir: '/tmp/testnet-basedir'
    })
    expect(derived.ok).toBe(true)
    expect(updates.at(-1)).toMatchObject({
      address: derived.account?.address,
      network: 'testnet',
      baseDir: '/tmp/testnet-basedir'
    })

    const beforeMainnetImportCount = updates.length
    await service.walletImport({
      privateKey: firstAccount.privateKeyWif,
      password: 'secret-password',
      network: 'mainnet',
      baseDir: '/tmp/mainnet-basedir'
    })
    expect(updates).toHaveLength(beforeMainnetImportCount)
  })

  it('sets a selected private-key wallet account as runtime producer config', async () => {
    const updates: Array<{ address: string; network?: string; baseDir?: string }> = []
    const { service } = createWalletTestService({
      updateConfigProducerAddress: (address, input) => {
        updates.push({ address, network: input?.network, baseDir: input?.baseDir })
        return `${input?.baseDir || '/tmp/teleno'}/config.yml`
      }
    })
    const [firstAccount] = deriveWalletAccountsFromSeed('test test test test test test test test test test test junk', 1)

    const importResult = await service.walletImport({
      privateKey: firstAccount.privateKeyWif,
      password: 'secret-password',
      network: 'testnet',
      baseDir: '/tmp/testnet-basedir'
    })
    expect(importResult.ok).toBe(true)
    updates.length = 0

    const overview = await service.walletOverview({ network: 'testnet' })
    const setProducer = await service.walletSetProducerAccount({
      accountId: overview.activeAccountId || '',
      network: 'testnet',
      baseDir: '/tmp/testnet-basedir'
    })

    expect(setProducer.ok).toBe(true)
    expect(setProducer.configPath).toBe('/tmp/testnet-basedir/config.yml')
    expect(setProducer.activeAccount?.address).toBe(firstAccount.address)
    expect(setProducer.output).toContain('Set block_producer.producer')
    expect(updates).toEqual([
      {
        address: firstAccount.address,
        network: 'testnet',
        baseDir: '/tmp/testnet-basedir'
      }
    ])
  })

  it('does not write a locally protected mainnet producer address to runtime config', async () => {
    const protectedAddress = '1Kjfrv3qxWvb3afwUdFevZHS1WdT4ginPi'
    const previousProtectedAddresses = process.env.KOINOS_ONE_PROTECTED_MAINNET_PRODUCER_ADDRESSES
    process.env.KOINOS_ONE_PROTECTED_MAINNET_PRODUCER_ADDRESSES = protectedAddress
    const updateConfigProducerAddress = vi.fn(() => '/tmp/mainnet-basedir/config.yml')
    try {
      const service = createWalletService({
        loadTelenoWalletFile: () => ({
          address: protectedAddress,
          activeAccountId: 'acc_1'
        }),
        telenoWalletFileState: () => 'ready',
        inspectTelenoWalletFile: () => ({
          state: 'ready',
          wallet: {
            address: protectedAddress,
            activeAccountId: 'acc_1'
          },
          revision: '0'.repeat(64)
        }),
        telenoProducerWalletFilePath: () => '/tmp/wallet.json',
        currentUnlockedProducerWallet: () => null,
        saveTelenoWallet: () => '/tmp/wallet.json',
        deleteTelenoWallet: () => false,
        closeTelenoWalletSession: () => null,
        unlockTelenoWalletSession: () => null,
        listWalletAccounts: () => [
          {
            id: 'acc_1',
            name: 'Account 1',
            kind: 'imported-wif',
            address: protectedAddress,
            derivationPath: null,
            createdAt: '2026-06-17T00:00:00.000Z',
            updatedAt: null,
            hasPrivateKey: true,
            isActive: true
          }
        ],
        setActiveWalletAccount: () => null,
        createDerivedWalletAccount: () => null,
        importAdditionalWalletAccount: () => null,
        importWatchWalletAccount: () => null,
        renameWalletAccount: () => null,
        removeWalletAccount: () => null,
        loadWalletAccountSecrets: () => ({
          walletAddress: null,
          accountId: null,
          accountName: null,
          accountKind: null,
          accountAddress: null,
          privateKeyWif: null,
          derivationPath: null,
          seedPhrase: null
        }),
        resolveWalletRpcUrl: () => 'http://127.0.0.1:8080/',
        resolveWalletQueryAddress: () => null,
        parseWalletArgs: () => ({}),
        loadContractWithFetchedAbi: async () => {
          throw new Error('Not used in this test.')
        },
        formatWholeUnits: () => null,
        safeIsChecksumAddress: () => true,
        loadProducerProfile: () => null,
        updateConfigProducerAddress
      })

      const result = await service.walletSetProducerAccount({
        accountId: 'acc_1',
        network: 'mainnet',
        baseDir: '/tmp/mainnet-basedir'
      })

      expect(result.ok).toBe(false)
      expect(result.output).toContain('protected by local safety configuration')
      expect(result.configPath).toBeNull()
      expect(updateConfigProducerAddress).not.toHaveBeenCalled()
    } finally {
      if (previousProtectedAddresses === undefined) {
        delete process.env.KOINOS_ONE_PROTECTED_MAINNET_PRODUCER_ADDRESSES
      } else {
        process.env.KOINOS_ONE_PROTECTED_MAINNET_PRODUCER_ADDRESSES = previousProtectedAddresses
      }
    }
  })
})
