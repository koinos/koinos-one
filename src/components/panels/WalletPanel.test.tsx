import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { createTelenoStorage } from '../../../electron/lib/teleno-storage'
import { createWalletService, deriveWalletAccountsFromSeed } from '../../../electron/lib/wallet-service'
import { translate } from '../../i18n'
import { dispatchWalletWifImport, resolveWalletImportIntentAtOpen, WalletPanel } from './WalletPanel'

const t = (key: string, values?: Record<string, string | number>) => translate('en', key, values)

function walletOverview(): TelenoWalletOverviewResult {
  return {
    ok: true,
    output: 'Wallet ready',
    network: 'mainnet',
    walletExists: true,
    unlocked: true,
    walletAddress: '16VX7BrVScLMhJqFxdnnJcuLnsFebTEc5N',
    activeAccountId: 'account-1',
    activeAccountName: 'Account 1',
    activeAccountKind: 'seed',
    accountCount: 1,
    hasSeedPhrase: true,
    accounts: [{
      id: 'account-1',
      name: 'Account 1',
      address: '16VX7BrVScLMhJqFxdnnJcuLnsFebTEc5N',
      kind: 'seed',
      hasPrivateKey: true,
      derivationPath: "m/44'/659'/0'/0/0"
    }]
  } as TelenoWalletOverviewResult
}

describe('WalletPanel setup mode', () => {
  it('hides raw wallet action output in the first-run assistant', () => {
    const html = renderToStaticMarkup(
      <WalletPanel
        t={t}
        setupMode
        advancedMode
        hasWalletControls
        walletOverview={walletOverview()}
        walletLoading={false}
        walletActionLoading={null}
        walletError={null}
        nativeTokenSymbol="KOIN"
        walletResultTitle="Create wallet"
        walletResultText={'{"ok":true,"output":"Wallet created and imported."}'}
        walletResultData={{ ok: true }}
        activeWalletAccountId="account-1"
        activeWalletAddress="16VX7BrVScLMhJqFxdnnJcuLnsFebTEc5N"
        activeWalletCanSign
        walletBalance={null}
        walletImportPrivateKey=""
        setWalletImportPrivateKey={vi.fn()}
        walletImportPassword=""
        setWalletImportPassword={vi.fn()}
        walletImportSeedPhrase=""
        setWalletImportSeedPhrase={vi.fn()}
        walletImportSeedPassword=""
        setWalletImportSeedPassword={vi.fn()}
        walletUnlockPassword=""
        setWalletUnlockPassword={vi.fn()}
        unlockWalletAccount={vi.fn()}
        importWalletAccount={vi.fn()}
        importWalletFromSeed={vi.fn()}
        createWalletAccount={vi.fn()}
        generateWalletDraft={vi.fn()}
        showWalletSeed={vi.fn()}
        closeWalletAccount={vi.fn()}
        deleteWalletAccount={vi.fn()}
        walletTransferAsset="koin"
        setWalletTransferAsset={vi.fn()}
        walletTransferAddressDraft=""
        setWalletTransferAddressDraft={vi.fn()}
        walletTransferAmountDraft=""
        setWalletTransferAmountDraft={vi.fn()}
        walletTransferDryRun
        setWalletTransferDryRun={vi.fn()}
        walletTransferUseFreeMana={false}
        setWalletTransferUseFreeMana={vi.fn()}
        transferWalletToken={vi.fn()}
        walletBurnTargetAddressDraft=""
        setWalletBurnTargetAddressDraft={vi.fn()}
        walletBurnPercentDraft="95"
        setWalletBurnPercentDraft={vi.fn()}
        walletBurnAmountDraft=""
        setWalletBurnAmountDraft={vi.fn()}
        walletBurnDryRun
        setWalletBurnDryRun={vi.fn()}
        walletBurnUseFreeMana={false}
        setWalletBurnUseFreeMana={vi.fn()}
        burnKoinToVhp={vi.fn()}
        setWalletActiveAccount={vi.fn()}
        setWalletAccountAsProducer={vi.fn()}
        createWalletDerivedAccount={vi.fn()}
        importWalletWatchAccount={vi.fn()}
        renameWalletVaultAccount={vi.fn()}
        removeWalletVaultAccount={vi.fn()}
      />
    )

    expect(html).toContain('Use this wallet?')
    expect(html).toContain('Keep this wallet')
    expect(html).toContain('Create new wallet')
    expect(html).toContain('Import WIF')
    expect(html).toContain('Import seed')
    expect(html).toContain('16VX7BrVScLMhJqFxdnnJcuLnsFebTEc5N')
    expect(html).not.toContain('wallet-output')
    expect(html).not.toContain('Create wallet')
    expect(html).not.toContain('Wallet created and imported')
    expect(html).not.toContain('&quot;ok&quot;')
  })
})

describe('WalletPanel WIF import intent', () => {
  it('uses the visible localized Import action in lock recovery copy', () => {
    for (const language of ['en', 'es'] as const) {
      const action = translate(language, 'wallet.importAccountAction')
      const message = translate(language, 'wallet.addAccountRequiresUnlock', { action })

      expect(message).toContain(action)
      expect(message).not.toContain('Add Account')
    }
  })

  it.each([
    { entryPoint: 'Wallet', setupMode: false },
    { entryPoint: 'first-run', setupMode: true }
  ])('routes an empty-vault import from $entryPoint through root creation', async ({ setupMode }) => {
    const intent = resolveWalletImportIntentAtOpen({
      setupMode,
      hasWallet: false,
      walletUnlocked: false
    })
    const importWalletAccount = vi.fn(async () => true)
    const importRootWallet = vi.fn(async (
      _key: string,
      _password: string,
      _confirm: string,
      replaceExisting: boolean
    ) => !replaceExisting)

    const result = await dispatchWalletWifImport({
      intent,
      walletUnlocked: false,
      importWalletAccount,
      importRootWallet,
      privateKey: 'synthetic-wif',
      password: 'synthetic-password',
      confirmPassword: 'synthetic-password',
      name: ''
    })

    expect(intent).toBe('create')
    expect(result).toBe(true)
    expect(importWalletAccount).not.toHaveBeenCalled()
    expect(importRootWallet).toHaveBeenCalledWith(
      'synthetic-wif',
      'synthetic-password',
      'synthetic-password',
      false
    )
  })

  it.each([
    { entryPoint: 'Wallet', setupMode: false },
    { entryPoint: 'first-run', setupMode: true }
  ])('creates a disposable vault from the $entryPoint import boundary', async ({ setupMode }) => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'wallet-panel-first-import-'))
    try {
      const storage = createTelenoStorage(userDataPath)
      const service = createWalletService({
        loadTelenoWalletFile: (network, migrate) => storage.loadWalletFile(network, migrate),
        telenoWalletFileState: (network) => storage.walletFileState(network),
        inspectTelenoWalletFile: (network) => storage.inspectWalletFile(network),
        telenoProducerWalletFilePath: (network) => storage.producerWalletFilePath(network),
        currentUnlockedProducerWallet: (network) => storage.getUnlockedWallet(network),
        saveTelenoWallet: (privateKey, address, password, options) =>
          storage.saveWallet(privateKey, address, password, options),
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
        loadProducerProfile: () => null
      })
      const [account] = deriveWalletAccountsFromSeed(
        'test test test test test test test test test test test junk',
        1
      )
      const password = 'first-import-password'
      const importWalletAccount = vi.fn(async () => false)
      // This adapter is the direct importRootWallet contract supplied by App.
      const importRootWallet = vi.fn(
        async (
          privateKey: string,
          walletPassword: string,
          confirmPassword: string,
          replaceExisting: boolean,
          expectedWalletRevision?: string
        ) => {
          if (walletPassword !== confirmPassword) return false
          const result = await service.walletImport({
            privateKey,
            password: walletPassword,
            replaceExisting,
            expectedWalletRevision
          })
          return result.ok
        }
      )
      const intent = resolveWalletImportIntentAtOpen({
        setupMode,
        hasWallet: false,
        walletUnlocked: false
      })

      const accepted = await dispatchWalletWifImport({
        intent,
        walletUnlocked: false,
        importWalletAccount,
        importRootWallet,
        privateKey: account.privateKeyWif,
        password,
        confirmPassword: password,
        name: ''
      })

      expect(intent).toBe('create')
      expect(accepted).toBe(true)
      expect(importWalletAccount).not.toHaveBeenCalled()
      expect(importRootWallet).toHaveBeenCalledWith(account.privateKeyWif, password, password, false)
      expect(storage.walletFileState('mainnet')).toBe('ready')
      expect(storage.loadWallet(password, 'mainnet')?.address).toBe(account.address)
    } finally {
      fs.rmSync(userDataPath, { recursive: true, force: true })
    }
  })

  it('keeps Add Account selected and refuses every import handler after an idle lock', async () => {
    const intent = resolveWalletImportIntentAtOpen({
      setupMode: false,
      hasWallet: true,
      walletUnlocked: true
    })
    const importWalletAccount = vi.fn(async () => true)
    const importRootWallet = vi.fn(async () => true)

    const result = await dispatchWalletWifImport({
      intent,
      walletUnlocked: false,
      importWalletAccount,
      importRootWallet,
      privateKey: 'synthetic-wif',
      password: 'synthetic-password',
      confirmPassword: 'synthetic-password',
      name: 'Synthetic account'
    })

    expect(intent).toBe('add')
    expect(result).toBe(false)
    expect(importWalletAccount).not.toHaveBeenCalled()
    expect(importRootWallet).not.toHaveBeenCalled()
  })

  it('uses replacement only when it was deliberately opened from a locked vault', async () => {
    const intent = resolveWalletImportIntentAtOpen({
      setupMode: false,
      hasWallet: true,
      walletUnlocked: false
    })
    const importWalletAccount = vi.fn(async () => true)
    const importRootWallet = vi.fn(async () => true)

    const result = await dispatchWalletWifImport({
      intent,
      walletUnlocked: false,
      importWalletAccount,
      importRootWallet,
      privateKey: 'synthetic-wif',
      password: 'synthetic-password',
      confirmPassword: 'synthetic-password',
      name: '',
      expectedWalletRevision: 'synthetic-revision'
    })

    expect(intent).toBe('replace')
    expect(result).toBe(true)
    expect(importWalletAccount).not.toHaveBeenCalled()
    expect(importRootWallet).toHaveBeenCalledWith(
      'synthetic-wif',
      'synthetic-password',
      'synthetic-password',
      true,
      'synthetic-revision'
    )
  })

  it('refuses replacement when the captured vault revision is absent', async () => {
    const importWalletAccount = vi.fn(async () => true)
    const importRootWallet = vi.fn(async () => true)

    const result = await dispatchWalletWifImport({
      intent: 'replace',
      walletUnlocked: false,
      importWalletAccount,
      importRootWallet,
      privateKey: 'synthetic-wif',
      password: 'synthetic-password',
      confirmPassword: 'synthetic-password',
      name: ''
    })

    expect(result).toBe(false)
    expect(importWalletAccount).not.toHaveBeenCalled()
    expect(importRootWallet).not.toHaveBeenCalled()
  })
})
