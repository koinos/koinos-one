import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync, randomBytes, scryptSync } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { Signer } from 'koilib'

import {
  DEFAULT_PUBLIC_RPC_URLS,
  TELENO_CONFIG_DIR,
  TELENO_ENCRYPTION_ALGORITHM,
  TELENO_KEY_LENGTH,
  TELENO_PBKDF2_ITERATIONS,
  TELENO_PRODUCER_PROFILE_FILE,
  TELENO_PRODUCER_WALLET_FILE,
  TELENO_PUBLIC_RPCS_FILE,
  TELENO_SECURE_STORAGE_DIR
} from './constants'
import { normalizeKoinosNetworkId, publicRpcUrlsForNetwork, type KoinosNetworkId } from './network-profiles'
import type {
  TelenoAppPreferences,
  TelenoAppPreferencesInput,
  TelenoAppPreferencesResult,
  TelenoEncryptedSecret,
  TelenoEncryptedWallet,
  TelenoEncryptedWalletAccount,
  TelenoProducerProfile,
  TelenoUnlockedWallet,
  TelenoUnlockedWalletAccount,
  TelenoWalletAccountKind,
  TelenoWalletAccountSummary,
  TelenoWalletFileInspection,
  TelenoWalletFileState
} from './main-types'
import { sanitizePublicRpcUrls } from './node-paths'
import { deriveWalletAccountFromPath, parseWalletDerivationIndex, walletDerivationPath } from './wallet-accounts'

type PublicRpcConfigInput = {
  network?: KoinosNetworkId
  publicRpcUrls?: string[]
  publicRpcUrlsByNetwork?: Partial<Record<KoinosNetworkId, string[]>>
}

type PublicRpcConfigResult = {
  ok: boolean
  output: string
  network?: KoinosNetworkId
  publicRpcUrls: string[]
  publicRpcUrlsByNetwork?: Partial<Record<KoinosNetworkId, string[]>>
}

type RemoteInventoryStorageResult = {
  ok: boolean
  output: string
  filePath: string
  inventory: unknown
}

type RemoteReceiptsStorageResult = {
  ok: boolean
  output: string
  filePath: string
  receipts: unknown[]
}

type WalletAccountSecrets = {
  walletAddress: string | null
  accountId: string | null
  accountName: string | null
  accountKind: TelenoWalletAccountKind | null
  accountAddress: string | null
  privateKeyWif: string | null
  derivationPath: string | null
  seedPhrase: string | null
}

type WalletSaveOptions = {
  seedPhrase?: string
  derivationPath?: string
  network?: KoinosNetworkId
  replaceExisting?: boolean
  expectedWalletRevision?: string
}

type WalletFileSnapshot = {
  state: TelenoWalletFileState
  raw: Buffer | null
  parsed: unknown | null
  wallet: TelenoEncryptedWallet | null
  needsStructuralMigration: boolean
}

type WalletCoordinationDatabase = {
  exec: (source: string) => void
  pragma: (source: string) => unknown
  close: () => void
}

type WalletCoordinationDatabaseConstructor = new (
  filename: string,
  options?: { timeout?: number; nativeBinding?: string }
) => WalletCoordinationDatabase

type PublishedWalletFile = {
  filePath: string
  revision: string
}

type PublicRpcUrlsByNetwork = Record<KoinosNetworkId, string[]>

const PUBLIC_RPC_NETWORKS: KoinosNetworkId[] = ['mainnet', 'testnet', 'custom']
const TELENO_APP_PREFERENCES_FILE = 'app-preferences.v1.json'
const TELENO_REMOTE_INVENTORY_FILE = 'remote-nodes.inventory.v1.json'
const TELENO_REMOTE_RECEIPTS_FILE = 'remote-nodes.receipts.v1.json'
export const WALLET_IDLE_LOCK_MS = 5 * 60 * 1000
let cachedWalletCoordinationDatabase: WalletCoordinationDatabaseConstructor | undefined

function walletCoordinationDatabase(): WalletCoordinationDatabaseConstructor {
  if (!cachedWalletCoordinationDatabase) {
    cachedWalletCoordinationDatabase = require('better-sqlite3') as WalletCoordinationDatabaseConstructor
  }
  return cachedWalletCoordinationDatabase
}

function isWalletCoordinationBusy(error: unknown): boolean {
  const code = `${(error as { code?: unknown } | null)?.code || ''}`
  return code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED'
}

function defaultAppPreferences(): TelenoAppPreferences {
  return {
    keepRunningInMenuBar: process.platform === 'darwin'
  }
}

function normalizeAppPreferences(input?: TelenoAppPreferencesInput | null): TelenoAppPreferences {
  const defaults = defaultAppPreferences()
  return {
    keepRunningInMenuBar:
      typeof input?.keepRunningInMenuBar === 'boolean'
        ? input.keepRunningInMenuBar
        : defaults.keepRunningInMenuBar
  }
}

function defaultPublicRpcUrlsByNetwork(): PublicRpcUrlsByNetwork {
  return {
    mainnet: publicRpcUrlsForNetwork('mainnet'),
    testnet: publicRpcUrlsForNetwork('testnet'),
    custom: publicRpcUrlsForNetwork('custom')
  }
}

function sanitizePublicRpcUrlsForNetwork(value: unknown, network: KoinosNetworkId): string[] {
  return sanitizePublicRpcUrls(value, publicRpcUrlsForNetwork(network))
}

function inferLegacyPublicRpcNetwork(publicRpcUrls: string[]): KoinosNetworkId {
  const hasTestnetUrl = publicRpcUrls.some((url) => /testnet/i.test(url))
  const hasMainnetUrl = publicRpcUrls.some((url) => /api\.koinos\.io|api\.koinosblocks\.com/i.test(url))
  return hasTestnetUrl && !hasMainnetUrl ? 'testnet' : 'mainnet'
}

function normalizePublicRpcConfig(input?: PublicRpcConfigInput): {
  network: KoinosNetworkId
  publicRpcUrls: string[]
  publicRpcUrlsByNetwork: PublicRpcUrlsByNetwork
} {
  const network = normalizeKoinosNetworkId(input?.network)
  const publicRpcUrlsByNetwork = defaultPublicRpcUrlsByNetwork()
  const rawByNetwork = input?.publicRpcUrlsByNetwork

  if (rawByNetwork && typeof rawByNetwork === 'object') {
    for (const networkId of PUBLIC_RPC_NETWORKS) {
      if (Object.prototype.hasOwnProperty.call(rawByNetwork, networkId)) {
        publicRpcUrlsByNetwork[networkId] = sanitizePublicRpcUrlsForNetwork(rawByNetwork[networkId], networkId)
      }
    }
  }

  if (Array.isArray(input?.publicRpcUrls)) {
    const legacyPublicRpcUrls = sanitizePublicRpcUrls(input.publicRpcUrls, publicRpcUrlsForNetwork(network))
    const targetNetwork = rawByNetwork && typeof rawByNetwork === 'object' ? network : inferLegacyPublicRpcNetwork(legacyPublicRpcUrls)
    publicRpcUrlsByNetwork[targetNetwork] = legacyPublicRpcUrls
  }

  return {
    network,
    publicRpcUrls: publicRpcUrlsByNetwork[network],
    publicRpcUrlsByNetwork
  }
}

function secureStoragePath(userDataPath: string, ...parts: string[]): string {
  return path.join(userDataPath, TELENO_SECURE_STORAGE_DIR, ...parts)
}

function configPath(userDataPath: string, ...parts: string[]): string {
  return path.join(userDataPath, TELENO_CONFIG_DIR, ...parts)
}

function ensureDir(dirPath: string, mode?: number): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode })
  }
}

function scanRemoteInventoryValue(value: unknown, pathParts: string[] = []): string | null {
  if (typeof value === 'string') {
    const field = pathParts.join('.')
    const loopbackBindAllowed =
      /\.(jsonrpcHostBind|backupAdminListen)$/.test(field) &&
      /^(127\.0\.0\.1|localhost):\d+$/.test(value)
    if ((/@/.test(value) || /\b\d{1,3}(?:\.\d{1,3}){3}\b/.test(value)) && !loopbackBindAllowed) {
      return `Raw host or IP-like value is not allowed in ${field}.`
    }
    if (/-----BEGIN [^-]+PRIVATE KEY-----/i.test(value)) {
      return `Private key material is not allowed in ${field}.`
    }
    if (/(password|passwd|passphrase|token|secret|seed|wif|private.?key)\s*[:=]/i.test(value)) {
      return `Secret-looking value is not allowed in ${field}.`
    }
    return null
  }

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const result = scanRemoteInventoryValue(value[index], [...pathParts, `${index}`])
      if (result) return result
    }
    return null
  }

  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const result = scanRemoteInventoryValue(child, [...pathParts, key])
      if (result) return result
    }
  }

  return null
}

function normalizeRemoteInventoryStoragePayload(input?: unknown): { ok: boolean; output: string; inventory: unknown } {
  if (!input || typeof input !== 'object') {
    return {
      ok: true,
      output: 'Using empty remote inventory.',
      inventory: { version: 1, nodes: [] }
    }
  }

  const inputRecord = input as { version?: unknown; nodes?: unknown }
  const nodes = Array.isArray(inputRecord.nodes) ? inputRecord.nodes : []
  const inventory = {
    ...inputRecord,
    version: 1,
    nodes
  }
  const blocked = scanRemoteInventoryValue(inventory)
  if (blocked) {
    return {
      ok: false,
      output: blocked,
      inventory: { version: 1, nodes: [] }
    }
  }

  return {
    ok: true,
    output: `Remote inventory contains ${nodes.length} node records.`,
    inventory
  }
}

const WALLET_SCRYPT_KDF = { name: 'scrypt', version: 1, N: 131072, r: 8, p: 1, keyLength: TELENO_KEY_LENGTH } as const
const WALLET_SCRYPT_MAXMEM = 256 * 1024 * 1024

function walletSecretKey(secret: TelenoEncryptedSecret, password: string): Buffer {
  if (!secret || typeof secret !== 'object' || typeof secret.salt !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(secret.salt) || typeof secret.iv !== 'string' ||
      !/^[0-9a-f]{32}$/i.test(secret.iv) || typeof secret.authTag !== 'string' ||
      !/^[0-9a-f]{32}$/i.test(secret.authTag) || typeof secret.encrypted !== 'string' ||
      !/^(?:[0-9a-f]{2})*$/i.test(secret.encrypted)) {
    throw new Error('Invalid encrypted wallet secret.')
  }
  const salt = Buffer.from(secret.salt, 'hex')
  if (!Object.prototype.hasOwnProperty.call(secret, 'kdf')) {
    return pbkdf2Sync(password, salt, TELENO_PBKDF2_ITERATIONS, TELENO_KEY_LENGTH, 'sha256')
  }
  const descriptor = secret.kdf
  if (!descriptor || typeof descriptor !== 'object' ||
      Object.keys(descriptor).sort().join(',') !== 'N,keyLength,name,p,r,version' ||
      descriptor.name !== WALLET_SCRYPT_KDF.name || descriptor.version !== WALLET_SCRYPT_KDF.version ||
      descriptor.N !== WALLET_SCRYPT_KDF.N || descriptor.r !== WALLET_SCRYPT_KDF.r ||
      descriptor.p !== WALLET_SCRYPT_KDF.p || descriptor.keyLength !== WALLET_SCRYPT_KDF.keyLength) {
    throw new Error('Unsupported wallet KDF parameters.')
  }
  return scryptSync(password, salt, TELENO_KEY_LENGTH, {
    N: WALLET_SCRYPT_KDF.N, r: WALLET_SCRYPT_KDF.r, p: WALLET_SCRYPT_KDF.p, maxmem: WALLET_SCRYPT_MAXMEM
  })
}

function decryptTelenoWalletSecret(secret: TelenoEncryptedSecret, password: string): string {
  const iv = Buffer.from(secret.iv, 'hex')
  const authTag = Buffer.from(secret.authTag, 'hex')
  const key = walletSecretKey(secret, password)
  const decipher = createDecipheriv(TELENO_ENCRYPTION_ALGORITHM, key, iv)
  decipher.setAuthTag(authTag)
  let decrypted = decipher.update(secret.encrypted, 'hex', 'utf8')
  decrypted += decipher.final('utf8')
  return decrypted
}

function encryptTelenoWalletSecret(value: string, password: string): TelenoEncryptedSecret {
  const salt = randomBytes(32)
  const iv = randomBytes(16)
  const key = scryptSync(password, salt, TELENO_KEY_LENGTH, {
    N: WALLET_SCRYPT_KDF.N, r: WALLET_SCRYPT_KDF.r, p: WALLET_SCRYPT_KDF.p, maxmem: WALLET_SCRYPT_MAXMEM
  })
  const cipher = createCipheriv(TELENO_ENCRYPTION_ALGORITHM, key, iv)
  let encrypted = cipher.update(value, 'utf8', 'hex')
  encrypted += cipher.final('hex')
  const authTag = cipher.getAuthTag()
  return {
    encrypted,
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    authTag: authTag.toString('hex'),
    kdf: { ...WALLET_SCRYPT_KDF }
  }
}

function prepareWalletMigration(wallet: TelenoEncryptedWallet, password: string): {
  wallet: TelenoEncryptedWallet
  changed: boolean
  authenticatedPlaintext: ReadonlyMap<TelenoEncryptedSecret, string>
} {
  const allSecrets = [wallet.encryptedSeedPhrase, wallet.encryptedKey, ...(wallet.accounts || []).map((account) => account.encryptedKey)]
    .filter((secret): secret is TelenoEncryptedSecret => Boolean(secret))
  if ((wallet.accounts || []).some((account) =>
    account.kind !== 'watch-only' && !account.encryptedKey && !(wallet.encryptedSeedPhrase && account.derivationPath))) {
    throw new Error('Wallet account has no recoverable secret.')
  }

  // Authenticate every stored secret before generating any replacement ciphertext.
  const plaintext = new Map<TelenoEncryptedSecret, string>()
  for (const secret of allSecrets) plaintext.set(secret, decryptTelenoWalletSecret(secret, password))

  const activeAccount = (wallet.accounts || []).find((account) => account.id === wallet.activeAccountId) || wallet.accounts?.[0]
  if (wallet.encryptedKey && (!activeAccount?.encryptedKey ||
      plaintext.get(wallet.encryptedKey) !== plaintext.get(activeAccount.encryptedKey))) {
    throw new Error('Wallet compatibility key does not match the active account.')
  }

  const replacement = (secret: TelenoEncryptedSecret | null | undefined): TelenoEncryptedSecret | null => {
    if (!secret) return null
    return Object.prototype.hasOwnProperty.call(secret, 'kdf')
      ? secret
      : encryptTelenoWalletSecret(plaintext.get(secret)!, password)
  }
  const changed = allSecrets.some((secret) => !Object.prototype.hasOwnProperty.call(secret, 'kdf'))
  if (!changed) return { wallet, changed: false, authenticatedPlaintext: plaintext }

  const accounts = (wallet.accounts || []).map((account) => ({ ...account, encryptedKey: replacement(account.encryptedKey) }))
  const migrated: TelenoEncryptedWallet = {
    ...wallet,
    accounts,
    encryptedSeedPhrase: replacement(wallet.encryptedSeedPhrase)
  }
  // The top-level key is a compatibility alias for the active account.
  const active = accounts.find((account) => account.id === wallet.activeAccountId) || accounts[0]
  migrated.encryptedKey = active?.encryptedKey ?? null
  return { wallet: migrated, changed: true, authenticatedPlaintext: plaintext }
}

function accountSummary(account: TelenoEncryptedWalletAccount, activeAccountId: string | null): TelenoWalletAccountSummary {
  return {
    id: account.id,
    name: account.name,
    kind: account.kind,
    address: account.address,
    derivationPath: account.derivationPath?.trim() || null,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt || null,
    hasPrivateKey: account.kind !== 'watch-only',
    isActive: activeAccountId === account.id
  }
}

export function summarizeWalletAccounts(wallet: TelenoEncryptedWallet | null): TelenoWalletAccountSummary[] {
  return (wallet?.accounts || []).map((account) => accountSummary(account, wallet?.activeAccountId || null))
}

function sanitizeAccountName(name: string | undefined, fallback: string): string {
  const trimmed = `${name || ''}`.trim()
  return trimmed || fallback
}

function createWalletAccountId(kind: TelenoWalletAccountKind): string {
  return `acc_${kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

function stableLegacyWalletAccountId(input: {
  address: string
  kind: TelenoWalletAccountKind
  derivationPath: string | null
}): string {
  const digest = createHash('sha256')
    .update(JSON.stringify(input))
    .digest('hex')
    .slice(0, 24)
  return `acc_legacy_${digest}`
}

function nextDefaultAccountName(accounts: TelenoEncryptedWalletAccount[], kind: TelenoWalletAccountKind): string {
  if (kind === 'derived') {
    const maxIndex = accounts
      .filter((account) => account.kind === 'derived')
      .reduce((max, account) => Math.max(max, parseWalletDerivationIndex(account.derivationPath) ?? -1), -1)
    return `Account ${maxIndex + 2}`
  }

  if (kind === 'watch-only') {
    const count = accounts.filter((account) => account.kind === 'watch-only').length + 1
    return `Watch Account ${count}`
  }

  const count = accounts.filter((account) => account.kind === 'imported-wif').length + 1
  return `Imported Account ${count}`
}

function sanitizeWalletAccount(value: unknown): TelenoEncryptedWalletAccount | null {
  const parsed = value as Partial<TelenoEncryptedWalletAccount> | null
  if (parsed?.encryptedKey != null && (typeof parsed.encryptedKey !== 'object' || Array.isArray(parsed.encryptedKey))) return null
  const id = `${parsed?.id || ''}`.trim()
  const name = `${parsed?.name || ''}`.trim()
  const kind = `${parsed?.kind || ''}`.trim() as TelenoWalletAccountKind
  const address = `${parsed?.address || ''}`.trim()
  if (!id || !name || !address || !['derived', 'imported-wif', 'watch-only'].includes(kind)) {
    return null
  }

  const createdAt = typeof parsed?.createdAt === 'string' && parsed.createdAt ? parsed.createdAt : new Date().toISOString()
  const updatedAt = typeof parsed?.updatedAt === 'string' && parsed.updatedAt ? parsed.updatedAt : createdAt
  const derivationPath =
    typeof parsed?.derivationPath === 'string' && parsed.derivationPath.trim() ? parsed.derivationPath.trim() : null
  const encryptedKey =
    parsed?.encryptedKey && typeof parsed.encryptedKey === 'object'
      ? (parsed.encryptedKey as TelenoEncryptedSecret)
      : null

  return {
    id,
    name,
    kind,
    address,
    createdAt,
    updatedAt,
    derivationPath,
    encryptedKey
  }
}

function normalizeWalletFilePayload(parsed: unknown): TelenoEncryptedWallet | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const legacy = parsed as Partial<TelenoEncryptedWallet> | null
  const nowIso = new Date().toISOString()
  if (legacy?.version !== undefined && legacy.version !== 1 && legacy.version !== 2) return null
  if (legacy?.encryptedKey != null && (typeof legacy.encryptedKey !== 'object' || Array.isArray(legacy.encryptedKey))) return null
  if (legacy?.encryptedSeedPhrase != null && (typeof legacy.encryptedSeedPhrase !== 'object' || Array.isArray(legacy.encryptedSeedPhrase))) return null

  if (legacy?.version === 2) {
    if (!Array.isArray(legacy.accounts) || legacy.accounts.length === 0) return null
    const accounts = legacy.accounts
      .map((account) => sanitizeWalletAccount(account))
      .filter((account): account is TelenoEncryptedWalletAccount => Boolean(account))
    if (accounts.length !== legacy.accounts.length) return null
    const activeAccountId = `${legacy?.activeAccountId || ''}`.trim() || accounts[0].id
    const activeAccount = accounts.find((account) => account.id === activeAccountId) || accounts[0]

    return {
      version: 2,
      address: activeAccount.address,
      encryptedKey:
        legacy?.encryptedKey && typeof legacy.encryptedKey === 'object'
          ? (legacy.encryptedKey as TelenoEncryptedSecret)
          : activeAccount.encryptedKey ?? null,
      encryptedSeedPhrase:
        legacy?.encryptedSeedPhrase && typeof legacy.encryptedSeedPhrase === 'object'
          ? (legacy.encryptedSeedPhrase as TelenoEncryptedSecret)
          : null,
      seedDerivationPath: activeAccount.derivationPath ?? null,
      activeAccountId: activeAccount.id,
      accounts,
      createdAt: typeof legacy?.createdAt === 'string' && legacy.createdAt ? legacy.createdAt : nowIso,
      updatedAt: typeof legacy?.updatedAt === 'string' && legacy.updatedAt ? legacy.updatedAt : nowIso
    }
  }

  // Only the supported flat v1/untagged shape may be normalized as legacy.
  // A declared v2 payload is never allowed to fall through to this parser.
  if (Object.prototype.hasOwnProperty.call(legacy, 'accounts')) return null

  const address = `${legacy?.address || ''}`.trim()
  const encryptedKey =
    legacy?.encryptedKey && typeof legacy.encryptedKey === 'object'
      ? (legacy.encryptedKey as TelenoEncryptedSecret)
      : null

  if (!address || !encryptedKey) return null

  const hasSeedPhrase = Boolean(legacy?.encryptedSeedPhrase)
  const derivationPath =
    typeof legacy?.seedDerivationPath === 'string' && legacy.seedDerivationPath.trim()
      ? legacy.seedDerivationPath.trim()
      : hasSeedPhrase
        ? walletDerivationPath(0)
        : null
  const createdAt = typeof legacy?.createdAt === 'string' && legacy.createdAt ? legacy.createdAt : nowIso
  const encryptedSeedPhrase =
    legacy?.encryptedSeedPhrase && typeof legacy.encryptedSeedPhrase === 'object'
      ? (legacy.encryptedSeedPhrase as TelenoEncryptedSecret)
      : null
  const legacyAccount: TelenoEncryptedWalletAccount = {
    id: stableLegacyWalletAccountId({
      address,
      kind: hasSeedPhrase ? 'derived' : 'imported-wif',
      derivationPath
    }),
    name: hasSeedPhrase ? 'Account 1' : 'Imported Account 1',
    kind: hasSeedPhrase ? 'derived' : 'imported-wif',
    address,
    createdAt,
    updatedAt: createdAt,
    derivationPath,
    encryptedKey
  }

  return {
    version: 2,
    address,
    encryptedKey,
    encryptedSeedPhrase,
    seedDerivationPath: derivationPath,
    activeAccountId: legacyAccount.id,
    accounts: [legacyAccount],
    createdAt,
    updatedAt: typeof legacy?.updatedAt === 'string' && legacy.updatedAt ? legacy.updatedAt : createdAt
  }
}

function findWalletAccount(wallet: TelenoEncryptedWallet | null, accountId?: string | null): TelenoEncryptedWalletAccount | null {
  if (!wallet?.accounts?.length) return null
  const requestedId = `${accountId || ''}`.trim()
  if (requestedId) {
    const exact = wallet.accounts.find((account) => account.id === requestedId)
    if (exact) return exact
  }
  const activeId = `${wallet.activeAccountId || ''}`.trim()
  return wallet.accounts.find((account) => account.id === activeId) || wallet.accounts[0] || null
}

function syncWalletCompatibilityFields(wallet: TelenoEncryptedWallet): TelenoEncryptedWallet {
  const activeAccount = findWalletAccount(wallet, wallet.activeAccountId)
  const nextUpdatedAt = new Date().toISOString()
  return {
    ...wallet,
    version: 2,
    address: activeAccount?.address || wallet.address,
    encryptedKey: activeAccount?.encryptedKey ?? null,
    seedDerivationPath: activeAccount?.derivationPath ?? null,
    activeAccountId: activeAccount?.id || null,
    createdAt: wallet.createdAt || nextUpdatedAt,
    updatedAt: nextUpdatedAt,
    accounts: [...(wallet.accounts || [])]
  }
}

function unlockedWalletFromFile(
  wallet: TelenoEncryptedWallet,
  password: string,
  authenticatedPlaintext?: ReadonlyMap<TelenoEncryptedSecret, string>
): TelenoUnlockedWallet {
  const decrypt = (secret: TelenoEncryptedSecret): string => {
    if (!authenticatedPlaintext) return decryptTelenoWalletSecret(secret, password)
    const value = authenticatedPlaintext.get(secret)
    if (value === undefined) throw new Error('Wallet secret was not authenticated.')
    return value
  }
  const seedPhrase = wallet.encryptedSeedPhrase ? decrypt(wallet.encryptedSeedPhrase) : null
  const accounts: TelenoUnlockedWalletAccount[] = (wallet.accounts || []).map((account) => {
    let privateKey: string | null = null

    if (account.kind !== 'watch-only') {
      if (account.encryptedKey) {
        privateKey = decrypt(account.encryptedKey)
      } else if (seedPhrase && account.derivationPath) {
        privateKey = deriveWalletAccountFromPath(seedPhrase, account.derivationPath).privateKeyWif
      }
    }

    return {
      id: account.id,
      name: account.name,
      kind: account.kind,
      address: account.address,
      derivationPath: account.derivationPath ?? null,
      privateKey,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt || null
    }
  })

  const activeAccount =
    accounts.find((account) => account.id === wallet.activeAccountId) ||
    accounts.find((account) => account.address === wallet.address) ||
    accounts[0] ||
    null

  return {
    address: activeAccount?.address || wallet.address,
    privateKey: activeAccount?.privateKey ?? null,
    seedPhrase,
    seedDerivationPath: activeAccount?.derivationPath ?? wallet.seedDerivationPath ?? null,
    activeAccountId: activeAccount?.id || null,
    accountName: activeAccount?.name || null,
    accountKind: activeAccount?.kind || null,
    accounts
  }
}

function isWatchOnlyVaultWithoutSecrets(parsed: unknown): boolean {
  const wallet = parsed as Partial<TelenoEncryptedWallet> | null
  if (
    wallet?.version !== 2 ||
    wallet.encryptedKey != null ||
    wallet.encryptedSeedPhrase != null ||
    wallet.seedDerivationPath != null ||
    !Array.isArray(wallet.accounts) ||
    wallet.accounts.length === 0
  ) return false

  const ids = new Set<string>()
  const addresses = new Set<string>()
  for (const account of wallet.accounts) {
    if (
      account?.kind !== 'watch-only' ||
      account.encryptedKey != null ||
      account.derivationPath != null ||
      typeof account.id !== 'string' || !account.id.trim() ||
      typeof account.name !== 'string' || !account.name.trim() ||
      typeof account.address !== 'string' || !account.address.trim()
    ) return false

    const id = account.id.trim()
    const address = account.address.trim().toLowerCase()
    if (ids.has(id) || addresses.has(address)) return false
    ids.add(id)
    addresses.add(address)
  }

  return wallet.accounts.some((account) => account.id === wallet.activeAccountId && account.address === wallet.address)
}

function authenticateVaultForImport(
  wallet: TelenoEncryptedWallet,
  parsed: unknown,
  password: string
): TelenoUnlockedWallet {
  const secrets = [
    wallet.encryptedSeedPhrase,
    wallet.encryptedKey,
    ...(wallet.accounts || []).map((account) => account.encryptedKey)
  ].filter((secret): secret is TelenoEncryptedSecret => Boolean(secret))

  if (secrets.length === 0) {
    // Check the stored record because normalization can discard malformed accounts and secret fields.
    if (isWatchOnlyVaultWithoutSecrets(parsed)) return unlockedWalletFromFile(wallet, password)
    throw new Error('Could not import the wallet account.')
  }
  try {
    const authenticatedPlaintext = new Map<TelenoEncryptedSecret, string>()
    for (const secret of secrets) authenticatedPlaintext.set(secret, decryptTelenoWalletSecret(secret, password))
    return unlockedWalletFromFile(wallet, password, authenticatedPlaintext)
  } catch {
    throw new Error('Could not import the wallet account.')
  }
}

export function createTelenoStorage(userDataPath: string) {
  let unlockedWallet: TelenoUnlockedWallet | null = null
  let unlockedWalletNetwork: KoinosNetworkId | null = null
  let unlockedWalletRevision: string | null = null
  let walletIdleDeadline = 0
  let walletIdleTimer: ReturnType<typeof setTimeout> | null = null

  const clearWalletSession = () => {
    if (walletIdleTimer) clearTimeout(walletIdleTimer)
    walletIdleTimer = null
    walletIdleDeadline = 0
    unlockedWallet = null
    unlockedWalletNetwork = null
    unlockedWalletRevision = null
  }

  const startWalletSessionDeadline = () => {
    if (walletIdleTimer) clearTimeout(walletIdleTimer)
    walletIdleDeadline = Date.now() + WALLET_IDLE_LOCK_MS
    walletIdleTimer = setTimeout(clearWalletSession, WALLET_IDLE_LOCK_MS)
    walletIdleTimer.unref?.()
  }

  const scopedSecureStoragePath = (network?: KoinosNetworkId) => {
    if (!network) return secureStoragePath(userDataPath)
    return secureStoragePath(userDataPath, normalizeKoinosNetworkId(network))
  }

  const producerWalletFilePath = (network?: KoinosNetworkId) =>
    path.join(scopedSecureStoragePath(network), TELENO_PRODUCER_WALLET_FILE)
  const producerProfileFilePath = (network?: KoinosNetworkId) =>
    path.join(scopedSecureStoragePath(network), TELENO_PRODUCER_PROFILE_FILE)
  const appPreferencesFilePath = () => configPath(userDataPath, TELENO_APP_PREFERENCES_FILE)
  const publicRpcsFilePath = () => configPath(userDataPath, TELENO_PUBLIC_RPCS_FILE)
  const remoteInventoryFilePath = () => configPath(userDataPath, TELENO_REMOTE_INVENTORY_FILE)
  const remoteReceiptsFilePath = () => configPath(userDataPath, TELENO_REMOTE_RECEIPTS_FILE)

  const ensureSecureStorageDir = (network?: KoinosNetworkId) => ensureDir(scopedSecureStoragePath(network), 0o700)
  const ensureConfigDir = () => ensureDir(configPath(userDataPath))

  const requestedWalletNetwork = (network?: KoinosNetworkId): KoinosNetworkId | null =>
    network ? normalizeKoinosNetworkId(network) : null

  const getUnlockedWalletForNetwork = (network?: KoinosNetworkId): TelenoUnlockedWallet | null => {
    if (unlockedWallet && Date.now() >= walletIdleDeadline) clearWalletSession()
    const requestedNetwork = requestedWalletNetwork(network)
    if (!requestedNetwork) return unlockedWallet
    if (unlockedWalletNetwork !== requestedNetwork) return null
    return unlockedWallet
  }

  const clearUnlockedWalletForNetwork = (network?: KoinosNetworkId): void => {
    const requestedNetwork = requestedWalletNetwork(network)
    if (requestedNetwork && unlockedWalletNetwork !== requestedNetwork) return
    clearWalletSession()
  }

  const loadAppPreferences = (): TelenoAppPreferencesResult => {
    const filePath = appPreferencesFilePath()
    if (!fs.existsSync(filePath)) {
      return {
        ok: true,
        output: 'Using default app preferences.',
        filePath,
        preferences: defaultAppPreferences()
      }
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as TelenoAppPreferencesInput
      return {
        ok: true,
        output: `Loaded app preferences from ${filePath}`,
        filePath,
        preferences: normalizeAppPreferences(parsed)
      }
    } catch (error) {
      return {
        ok: false,
        output: error instanceof Error ? error.message : 'Could not read app preferences.',
        filePath,
        preferences: defaultAppPreferences()
      }
    }
  }

  const saveAppPreferences = (input?: TelenoAppPreferencesInput): TelenoAppPreferencesResult => {
    const filePath = appPreferencesFilePath()
    const existing = loadAppPreferences().preferences
    const preferences = normalizeAppPreferences({
      ...existing,
      ...(input && typeof input === 'object' ? input : {})
    })

    try {
      ensureConfigDir()
      const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
      fs.writeFileSync(tempPath, JSON.stringify(preferences, null, 2), { mode: 0o600 })
      fs.renameSync(tempPath, filePath)
      fs.chmodSync(filePath, 0o600)
      return {
        ok: true,
        output: `Saved app preferences to ${filePath}`,
        filePath,
        preferences
      }
    } catch (error) {
      return {
        ok: false,
        output: error instanceof Error ? error.message : 'Could not save app preferences.',
        filePath,
        preferences
      }
    }
  }

  const readWalletFileSnapshot = (network?: KoinosNetworkId): WalletFileSnapshot => {
    const filePath = producerWalletFilePath(network)
    let raw: Buffer
    try {
      raw = fs.readFileSync(filePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { state: 'missing', raw: null, parsed: null, wallet: null, needsStructuralMigration: false }
      }
      return { state: 'unreadable', raw: null, parsed: null, wallet: null, needsStructuralMigration: false }
    }

    try {
      const parsed = JSON.parse(raw.toString('utf8')) as { version?: unknown; accounts?: unknown }
      const wallet = normalizeWalletFilePayload(parsed)
      if (!wallet) return { state: 'unreadable', raw, parsed, wallet: null, needsStructuralMigration: false }
      return {
        state: 'ready',
        raw,
        parsed,
        wallet,
        needsStructuralMigration: parsed.version !== 2 || !Array.isArray(parsed.accounts)
      }
    } catch {
      return { state: 'unreadable', raw, parsed: null, wallet: null, needsStructuralMigration: false }
    }
  }

  const walletSnapshotRevision = (snapshot: WalletFileSnapshot): string | null =>
    snapshot.state === 'ready' && snapshot.raw
      ? createHash('sha256').update(snapshot.raw).digest('hex')
      : null

  const inspectWalletFile = (network?: KoinosNetworkId): TelenoWalletFileInspection => {
    const snapshot = readWalletFileSnapshot(network)
    return {
      state: snapshot.state,
      wallet: snapshot.wallet,
      revision: walletSnapshotRevision(snapshot)
    }
  }

  const unreadableWalletError = () =>
    new Error('The existing wallet vault is unreadable and has been preserved. Delete it explicitly from Wallet recovery before importing or creating a replacement.')

  const assertWalletSaveTarget = (snapshot: WalletFileSnapshot, options?: WalletSaveOptions): void => {
    if (snapshot.state === 'unreadable') throw unreadableWalletError()
    if (options?.replaceExisting) {
      const expectedRevision = `${options.expectedWalletRevision || ''}`.trim().toLowerCase()
      const actualRevision = walletSnapshotRevision(snapshot)
      if (!/^[0-9a-f]{64}$/.test(expectedRevision) || snapshot.state !== 'ready' || actualRevision !== expectedRevision) {
        throw new Error('The wallet vault approved for replacement is no longer current. Its bytes and session were preserved. Close and reopen the replacement dialog, then confirm again.')
      }
      return
    }
    if (snapshot.state !== 'missing') {
      throw new Error('A wallet vault now exists and was preserved. Close and reopen the replacement dialog, then explicitly confirm replacement.')
    }
  }

  const assertWalletSnapshotCurrent = (snapshot: WalletFileSnapshot, network?: KoinosNetworkId): void => {
    const filePath = producerWalletFilePath(network)
    let current: Buffer | null
    try {
      current = fs.readFileSync(filePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        current = null
      } else {
        throw new Error('Could not verify the current wallet vault before publication. Retry after checking the local vault.')
      }
    }

    if (snapshot.state === 'unreadable') throw unreadableWalletError()
    const unchanged = snapshot.state === 'missing'
      ? current === null
      : Boolean(current && snapshot.raw && current.equals(snapshot.raw))
    if (!unchanged) {
      throw new Error('The wallet vault changed while this operation was in progress. The newer vault was preserved; retry the operation.')
    }
  }

  const withWalletFileLock = <T>(network: KoinosNetworkId | undefined, action: () => T): T => {
    ensureSecureStorageDir(network)
    const coordinationPath = `${producerWalletFilePath(network)}.coordination.sqlite3`
    let database: WalletCoordinationDatabase | null = null
    let transactionOpen = false
    try {
      const Database = walletCoordinationDatabase()
      const nativeBinding = `${process.env.TELENO_ELECTRON_BETTER_SQLITE3_BINDING || ''}`.trim()
      database = new Database(coordinationPath, nativeBinding ? { timeout: 0, nativeBinding } : { timeout: 0 })
      database.pragma('busy_timeout = 0')
      fs.chmodSync(coordinationPath, 0o600)
      database.exec('BEGIN IMMEDIATE')
      transactionOpen = true
      return action()
    } catch (error) {
      if (isWalletCoordinationBusy(error)) {
        throw new Error('The wallet vault is being updated by another process. Retry the operation after it finishes.')
      }
      throw error
    } finally {
      if (database) {
        if (transactionOpen) {
          try {
            database.exec('ROLLBACK')
          } catch {
            // Closing the connection still releases its process-owned lock.
          }
        }
        try {
          database.close()
        } catch {
          // Process exit remains the final release boundary for this native lock.
        }
      }
    }
  }

  const writeWalletFileLocked = (
    wallet: TelenoEncryptedWallet,
    snapshot: WalletFileSnapshot,
    network?: KoinosNetworkId
  ): PublishedWalletFile => {
    const normalized = syncWalletCompatibilityFields(wallet)
    const filePath = producerWalletFilePath(network)
    const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
    const serialized = Buffer.from(JSON.stringify(normalized, null, 2))

    try {
      fs.writeFileSync(tempPath, serialized, { mode: 0o600 })
      // Keep the compare immediately adjacent to the atomic replacement. Normal
      // writers hold the same lock, and a stale snapshot never reaches rename.
      assertWalletSnapshotCurrent(snapshot, network)
      fs.renameSync(tempPath, filePath)
    } finally {
      if (fs.existsSync(tempPath)) {
        try {
          fs.unlinkSync(tempPath)
        } catch {
          // best effort
        }
      }
    }

    return {
      filePath,
      revision: createHash('sha256').update(serialized).digest('hex')
    }
  }

  const publishWalletFile = (
    wallet: TelenoEncryptedWallet,
    snapshot: WalletFileSnapshot,
    network?: KoinosNetworkId,
    onCommit?: (revision: string) => void
  ): string => withWalletFileLock(network, () => {
    const published = writeWalletFileLocked(wallet, snapshot, network)
    onCommit?.(published.revision)
    return published.filePath
  })

  const verifyWalletSnapshot = (
    snapshot: WalletFileSnapshot,
    network?: KoinosNetworkId,
    onVerified?: (revision: string) => void
  ): void => withWalletFileLock(network, () => {
    assertWalletSnapshotCurrent(snapshot, network)
    const revision = walletSnapshotRevision(snapshot)
    if (!revision) throw new Error('Could not bind the unlocked session to the current wallet vault.')
    onVerified?.(revision)
  })

  const getBoundUnlockedWalletForSnapshot = (
    snapshot: WalletFileSnapshot,
    network?: KoinosNetworkId
  ): TelenoUnlockedWallet | null => {
    const scopedUnlockedWallet = getUnlockedWalletForNetwork(network)
    if (!scopedUnlockedWallet) return null
    const snapshotRevision = walletSnapshotRevision(snapshot)
    if (!snapshotRevision || snapshotRevision !== unlockedWalletRevision) {
      clearUnlockedWalletForNetwork(network)
      throw new Error('The wallet vault changed after this session was unlocked. Its current bytes were preserved. Unlock the wallet again before making this change.')
    }
    return scopedUnlockedWallet
  }

  const prospectiveAuthenticatedImportSession = (
    authenticatedWallet: TelenoUnlockedWallet,
    snapshot: WalletFileSnapshot,
    network?: KoinosNetworkId
  ): TelenoUnlockedWallet | null => {
    const scopedUnlockedWallet = getUnlockedWalletForNetwork(network)
    if (!scopedUnlockedWallet) return null
    const snapshotRevision = walletSnapshotRevision(snapshot)
    if (!snapshotRevision) {
      clearUnlockedWalletForNetwork(network)
      throw new Error('The current wallet vault could not be authenticated for import.')
    }
    return authenticatedWallet
  }

  const preserveCurrentOrClearStaleUnlockedWallet = (network?: KoinosNetworkId): void => {
    if (!getUnlockedWalletForNetwork(network)) return
    const currentRevision = walletSnapshotRevision(readWalletFileSnapshot(network))
    if (!currentRevision || currentRevision !== unlockedWalletRevision) {
      clearUnlockedWalletForNetwork(network)
    }
  }

  const loadPublicRpcConfig = (): PublicRpcConfigResult => {
    const filePath = publicRpcsFilePath()
    if (!fs.existsSync(filePath)) {
      const defaults = normalizePublicRpcConfig()
      return {
        ok: true,
        output: `Using default public RPC list (${DEFAULT_PUBLIC_RPC_URLS.length} entries)`,
        network: defaults.network,
        publicRpcUrls: defaults.publicRpcUrls,
        publicRpcUrlsByNetwork: defaults.publicRpcUrlsByNetwork
      }
    }

    try {
      const raw = fs.readFileSync(filePath, 'utf8')
      const parsed = JSON.parse(raw) as PublicRpcConfigInput
      const normalized = normalizePublicRpcConfig(parsed)
      return {
        ok: true,
        output: `Loaded ${normalized.publicRpcUrls.length} public RPC URLs from ${filePath}`,
        network: normalized.network,
        publicRpcUrls: normalized.publicRpcUrls,
        publicRpcUrlsByNetwork: normalized.publicRpcUrlsByNetwork
      }
    } catch (error) {
      const defaults = normalizePublicRpcConfig()
      return {
        ok: false,
        output: error instanceof Error ? error.message : 'Could not read public RPC config',
        network: defaults.network,
        publicRpcUrls: defaults.publicRpcUrls,
        publicRpcUrlsByNetwork: defaults.publicRpcUrlsByNetwork
      }
    }
  }

  const savePublicRpcConfig = (input?: PublicRpcConfigInput): PublicRpcConfigResult => {
    try {
      ensureConfigDir()
      const filePath = publicRpcsFilePath()
      const existing = fs.existsSync(filePath) ? loadPublicRpcConfig() : normalizePublicRpcConfig()
      const publicRpcUrlsByNetwork = {
        ...defaultPublicRpcUrlsByNetwork(),
        ...normalizePublicRpcConfig(existing).publicRpcUrlsByNetwork
      }
      const network = normalizeKoinosNetworkId(input?.network ?? existing.network)

      if (input?.publicRpcUrlsByNetwork && typeof input.publicRpcUrlsByNetwork === 'object') {
        for (const networkId of PUBLIC_RPC_NETWORKS) {
          if (Object.prototype.hasOwnProperty.call(input.publicRpcUrlsByNetwork, networkId)) {
            publicRpcUrlsByNetwork[networkId] = sanitizePublicRpcUrlsForNetwork(
              input.publicRpcUrlsByNetwork[networkId],
              networkId
            )
          }
        }
      }

      if (Array.isArray(input?.publicRpcUrls)) {
        publicRpcUrlsByNetwork[network] = sanitizePublicRpcUrlsForNetwork(input.publicRpcUrls, network)
      }

      const publicRpcUrls = publicRpcUrlsByNetwork[network]
      fs.writeFileSync(filePath, JSON.stringify({ network, publicRpcUrls, publicRpcUrlsByNetwork }, null, 2))
      return {
        ok: true,
        output: `Saved ${publicRpcUrls.length} public RPC URLs to ${filePath}`,
        network,
        publicRpcUrls,
        publicRpcUrlsByNetwork
      }
    } catch (error) {
      const defaults = normalizePublicRpcConfig()
      return {
        ok: false,
        output: error instanceof Error ? error.message : 'Could not save public RPC config',
        network: defaults.network,
        publicRpcUrls: defaults.publicRpcUrls,
        publicRpcUrlsByNetwork: defaults.publicRpcUrlsByNetwork
      }
    }
  }

  const loadRemoteInventory = (): RemoteInventoryStorageResult => {
    const filePath = remoteInventoryFilePath()
    if (!fs.existsSync(filePath)) {
      const empty = normalizeRemoteInventoryStoragePayload()
      return {
        ok: true,
        output: 'No local remote inventory exists yet.',
        filePath,
        inventory: empty.inventory
      }
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      const normalized = normalizeRemoteInventoryStoragePayload(parsed)
      return {
        ok: normalized.ok,
        output: normalized.ok ? `Loaded local remote inventory from ${filePath}` : normalized.output,
        filePath,
        inventory: normalized.inventory
      }
    } catch (error) {
      return {
        ok: false,
        output: error instanceof Error ? error.message : 'Could not read local remote inventory.',
        filePath,
        inventory: { version: 1, nodes: [] }
      }
    }
  }

  const saveRemoteInventory = (input?: unknown): RemoteInventoryStorageResult => {
    const normalized = normalizeRemoteInventoryStoragePayload(input)
    const filePath = remoteInventoryFilePath()
    if (!normalized.ok) {
      return {
        ok: false,
        output: normalized.output,
        filePath,
        inventory: normalized.inventory
      }
    }

    try {
      ensureConfigDir()
      const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
      fs.writeFileSync(tempPath, JSON.stringify(normalized.inventory, null, 2), { mode: 0o600 })
      fs.renameSync(tempPath, filePath)
      fs.chmodSync(filePath, 0o600)
      return {
        ok: true,
        output: `Saved local remote inventory to ${filePath}`,
        filePath,
        inventory: normalized.inventory
      }
    } catch (error) {
      return {
        ok: false,
        output: error instanceof Error ? error.message : 'Could not save local remote inventory.',
        filePath,
        inventory: normalized.inventory
      }
    }
  }

  const loadRemoteReceipts = (): RemoteReceiptsStorageResult => {
    const filePath = remoteReceiptsFilePath()
    if (!fs.existsSync(filePath)) {
      return {
        ok: true,
        output: 'No local remote execution receipts exist yet.',
        filePath,
        receipts: []
      }
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      const receipts = Array.isArray((parsed as { receipts?: unknown }).receipts)
        ? (parsed as { receipts: unknown[] }).receipts
        : []
      const sanitizedReceipts = receipts.slice(0, 50)
      return {
        ok: true,
        output: `Loaded ${sanitizedReceipts.length} local remote execution receipts from ${filePath}`,
        filePath,
        receipts: sanitizedReceipts
      }
    } catch (error) {
      return {
        ok: false,
        output: error instanceof Error ? error.message : 'Could not read local remote execution receipts.',
        filePath,
        receipts: []
      }
    }
  }

  const appendRemoteReceipt = (receipt?: unknown): RemoteReceiptsStorageResult => {
    const filePath = remoteReceiptsFilePath()
    try {
      ensureConfigDir()
      const existing = loadRemoteReceipts()
      const receipts = [
        ...(existing.receipts || []),
        receipt && typeof receipt === 'object' ? receipt : { status: 'failed', output: 'Invalid remote execution receipt.' }
      ].slice(-50)
      const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
      fs.writeFileSync(tempPath, JSON.stringify({ version: 1, receipts }, null, 2), { mode: 0o600 })
      fs.renameSync(tempPath, filePath)
      fs.chmodSync(filePath, 0o600)
      return {
        ok: true,
        output: `Stored ${receipts.length} local remote execution receipts in ${filePath}`,
        filePath,
        receipts
      }
    } catch (error) {
      return {
        ok: false,
        output: error instanceof Error ? error.message : 'Could not store local remote execution receipt.',
        filePath,
        receipts: []
      }
    }
  }

  // A wallet read cannot migrate encrypted material without authenticating its password.
  const loadWalletFile = (network?: KoinosNetworkId, _migrate = true): TelenoEncryptedWallet | null => {
    return readWalletFileSnapshot(network).wallet
  }

  const walletFileState = (network?: KoinosNetworkId): TelenoWalletFileState =>
    readWalletFileSnapshot(network).state

  const loadProducerProfile = (network?: KoinosNetworkId): TelenoProducerProfile | null => {
    const requestedNetwork = requestedWalletNetwork(network)
    const profileFilePath = producerProfileFilePath(network)
    if (!fs.existsSync(profileFilePath)) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(profileFilePath, 'utf8')) as Partial<TelenoProducerProfile>
      const profileNetwork = normalizeKoinosNetworkId(parsed?.network)
      if (requestedNetwork && profileNetwork !== requestedNetwork) return null
      const producerAddress = `${parsed?.producerAddress || ''}`.trim()
      const registrationSignerAccountId = `${parsed?.registrationSignerAccountId || ''}`.trim()
      const burnAccountId = `${parsed?.burnAccountId || ''}`.trim()
      const localPublicKey = `${parsed?.localPublicKey || ''}`.trim()
      const localPublicKeyPath = `${parsed?.localPublicKeyPath || ''}`.trim()
      if (!producerAddress || !registrationSignerAccountId || !burnAccountId || !localPublicKey || !localPublicKeyPath) {
        return null
      }
      return {
        network: requestedNetwork ?? profileNetwork,
        producerAddress,
        registrationSignerAccountId,
        burnAccountId,
        localPublicKey,
        localPublicKeyPath,
        registeredPublicKey: typeof parsed?.registeredPublicKey === 'string' ? parsed.registeredPublicKey : null,
        lastRegistrationTxId: typeof parsed?.lastRegistrationTxId === 'string' ? parsed.lastRegistrationTxId : null,
        updatedAt: typeof parsed?.updatedAt === 'string' && parsed.updatedAt ? parsed.updatedAt : new Date().toISOString()
      }
    } catch {
      return null
    }
  }

  const saveProducerProfile = (profile: TelenoProducerProfile, network?: KoinosNetworkId): string => {
    const requestedNetwork = requestedWalletNetwork(network) ?? normalizeKoinosNetworkId(profile.network)
    ensureSecureStorageDir(requestedNetwork)
    const filePath = producerProfileFilePath(requestedNetwork)
    const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
    try {
      fs.writeFileSync(tempPath, JSON.stringify({ ...profile, network: requestedNetwork }, null, 2), { mode: 0o600 })
      fs.renameSync(tempPath, filePath)
    } finally {
      if (fs.existsSync(tempPath)) {
        try {
          fs.unlinkSync(tempPath)
        } catch {
          // best effort
        }
      }
    }
    return filePath
  }

  const clearProducerProfile = (network?: KoinosNetworkId): boolean => {
    const profileFilePath = producerProfileFilePath(network)
    if (!fs.existsSync(profileFilePath)) return false
    fs.unlinkSync(profileFilePath)
    return true
  }

  const loadAuthenticatedWallet = (
    password: string,
    network: KoinosNetworkId | undefined,
    installSession: boolean
  ): TelenoUnlockedWallet | null => {
    const snapshot = readWalletFileSnapshot(network)
    if (snapshot.state === 'missing') return null
    if (snapshot.state === 'unreadable' || !snapshot.wallet) throw unreadableWalletError()

    const prepared = prepareWalletMigration(snapshot.wallet, password)
    // Authenticate and decrypt the exact bytes captured by this snapshot. No reread
    // may silently substitute a different vault before publication or session install.
    const unlocked = unlockedWalletFromFile(snapshot.wallet, password, prepared.authenticatedPlaintext)
    const requestedNetwork = requestedWalletNetwork(network)
    const install = installSession
      ? (revision: string) => {
          unlockedWallet = unlocked
          unlockedWalletNetwork = requestedNetwork
          unlockedWalletRevision = revision
          startWalletSessionDeadline()
        }
      : undefined

    if (prepared.changed || snapshot.needsStructuralMigration) {
      publishWalletFile(prepared.wallet, snapshot, network, install)
    } else {
      verifyWalletSnapshot(snapshot, network, install)
    }
    return unlocked
  }

  const loadWallet = (password: string, network?: KoinosNetworkId): TelenoUnlockedWallet | null =>
    loadAuthenticatedWallet(password, network, false)

  const unlockWalletSession = (password: string, network?: KoinosNetworkId): TelenoUnlockedWallet | null =>
    loadAuthenticatedWallet(password, network, true)

  const saveWalletAgainstSnapshot = (
    privateKey: string,
    address: string,
    password: string,
    snapshot: WalletFileSnapshot,
    options?: WalletSaveOptions
  ): string => {
    const requestedNetwork = requestedWalletNetwork(options?.network)
    const seedPhrase = `${options?.seedPhrase || ''}`.trim()
    const derivationPath = `${options?.derivationPath || ''}`.trim()
    const createdAt = new Date().toISOString()
    const firstAccount: TelenoEncryptedWalletAccount = {
      id: createWalletAccountId(seedPhrase ? 'derived' : 'imported-wif'),
      name: seedPhrase ? 'Account 1' : 'Imported Account 1',
      kind: seedPhrase ? 'derived' : 'imported-wif',
      address,
      createdAt,
      updatedAt: createdAt,
      derivationPath: derivationPath || (seedPhrase ? walletDerivationPath(0) : null),
      encryptedKey: encryptTelenoWalletSecret(privateKey, password)
    }
    const payload: TelenoEncryptedWallet = {
      version: 2,
      address,
      encryptedKey: firstAccount.encryptedKey,
      encryptedSeedPhrase: seedPhrase ? encryptTelenoWalletSecret(seedPhrase, password) : null,
      seedDerivationPath: firstAccount.derivationPath ?? null,
      activeAccountId: firstAccount.id,
      accounts: [firstAccount],
      createdAt,
      updatedAt: createdAt
    }
    const unlocked = unlockedWalletFromFile(payload, password)
    return publishWalletFile(payload, snapshot, requestedNetwork ?? undefined, (revision) => {
      unlockedWallet = unlocked
      unlockedWalletNetwork = requestedNetwork
      unlockedWalletRevision = revision
      startWalletSessionDeadline()
    })
  }

  const saveWallet = (
    privateKey: string,
    address: string,
    password: string,
    options?: WalletSaveOptions
  ): string => {
    const requestedNetwork = requestedWalletNetwork(options?.network)
    const snapshot = readWalletFileSnapshot(requestedNetwork ?? undefined)
    assertWalletSaveTarget(snapshot, options)
    return saveWalletAgainstSnapshot(privateKey, address, password, snapshot, options)
  }

  const deleteWallet = (network?: KoinosNetworkId): boolean => {
    const requestedNetwork = requestedWalletNetwork(network)
    let deleted = false
    withWalletFileLock(requestedNetwork ?? undefined, () => {
      const walletFilePath = producerWalletFilePath(requestedNetwork ?? undefined)
      if (!fs.existsSync(walletFilePath)) return
      fs.unlinkSync(walletFilePath)
      deleted = true
      try {
        clearProducerProfile(requestedNetwork ?? undefined)
      } catch {
        // best effort
      }
      if (!requestedNetwork || unlockedWalletNetwork === requestedNetwork) {
        clearUnlockedWalletForNetwork(requestedNetwork ?? undefined)
      }
    })
    return deleted
  }

  const closeWalletSession = (network?: KoinosNetworkId): string | null => {
    const requestedNetwork = requestedWalletNetwork(network)
    const scopedUnlockedWallet = getUnlockedWalletForNetwork(requestedNetwork ?? undefined)
    const walletAddress = scopedUnlockedWallet?.address || loadWalletFile(requestedNetwork ?? undefined)?.address || null
    if (!requestedNetwork || unlockedWalletNetwork === requestedNetwork) {
      clearUnlockedWalletForNetwork(requestedNetwork ?? undefined)
    }
    return walletAddress
  }

  const listWalletAccounts = (network?: KoinosNetworkId): TelenoWalletAccountSummary[] =>
    summarizeWalletAccounts(loadWalletFile(network))

  const resolveWalletQueryAddress = (address?: string, accountId?: string, network?: KoinosNetworkId): string | null => {
    const scopedUnlockedWallet = getUnlockedWalletForNetwork(network)
    const explicit = `${address || ''}`.trim()
    if (explicit) return explicit
    const unlockedRequested = scopedUnlockedWallet?.accounts.find((account) => account.id === `${accountId || ''}`.trim())
    if (unlockedRequested?.address) return unlockedRequested.address
    if (accountId) {
      const storedRequested = findWalletAccount(loadWalletFile(network), accountId)
      if (storedRequested?.address) return storedRequested.address
    }
    if (scopedUnlockedWallet?.address) return scopedUnlockedWallet.address
    const storedWallet = loadWalletFile(network)
    return findWalletAccount(storedWallet, storedWallet?.activeAccountId)?.address || storedWallet?.address?.trim() || null
  }

  const setActiveWalletAccount = (accountId: string, network?: KoinosNetworkId): TelenoWalletAccountSummary | null => {
    const snapshot = readWalletFileSnapshot(network)
    if (snapshot.state === 'unreadable') throw unreadableWalletError()
    const wallet = snapshot.wallet
    const account = findWalletAccount(wallet, accountId)
    if (!wallet || !account) return null
    const scopedUnlockedWallet = getBoundUnlockedWalletForSnapshot(snapshot, network)
    wallet.activeAccountId = account.id
    publishWalletFile(wallet, snapshot, network, (revision) => {
      if (scopedUnlockedWallet) {
        const unlockedAccount =
          scopedUnlockedWallet.accounts.find((entry) => entry.id === account.id) ||
          scopedUnlockedWallet.accounts[0] ||
          null
        unlockedWallet = {
          ...scopedUnlockedWallet,
          address: unlockedAccount?.address || wallet.address,
          privateKey: unlockedAccount?.privateKey ?? null,
          seedDerivationPath: unlockedAccount?.derivationPath ?? null,
          activeAccountId: unlockedAccount?.id || null,
          accountName: unlockedAccount?.name || null,
          accountKind: unlockedAccount?.kind || null
        }
        unlockedWalletRevision = revision
      }
    })
    return accountSummary(account, account.id)
  }

  const createDerivedWalletAccount = (name?: string, network?: KoinosNetworkId): TelenoWalletAccountSummary | null => {
    const snapshot = readWalletFileSnapshot(network)
    if (snapshot.state === 'unreadable') throw unreadableWalletError()
    const wallet = snapshot.wallet
    if (!wallet?.accounts?.length || !wallet.encryptedSeedPhrase) return null
    const scopedUnlockedWallet = getBoundUnlockedWalletForSnapshot(snapshot, network)
    if (!scopedUnlockedWallet?.seedPhrase) return null

    const nextDerivationIndex =
      wallet.accounts
        .filter((account) => account.kind === 'derived')
        .reduce((max, account) => Math.max(max, parseWalletDerivationIndex(account.derivationPath) ?? -1), -1) + 1
    const derivationPath = walletDerivationPath(nextDerivationIndex)
    const derived = deriveWalletAccountFromPath(scopedUnlockedWallet.seedPhrase, derivationPath)
    if (wallet.accounts.some((account) => account.address.toLowerCase() === derived.address.toLowerCase())) {
      return null
    }

    const createdAt = new Date().toISOString()
    const account: TelenoEncryptedWalletAccount = {
      id: createWalletAccountId('derived'),
      name: sanitizeAccountName(name, nextDefaultAccountName(wallet.accounts, 'derived')),
      kind: 'derived',
      address: derived.address,
      createdAt,
      updatedAt: createdAt,
      derivationPath,
      encryptedKey: null
    }

    wallet.accounts.push(account)
    wallet.activeAccountId = account.id
    publishWalletFile(wallet, snapshot, network, (revision) => {
      scopedUnlockedWallet.accounts.push({
        id: account.id,
        name: account.name,
        kind: account.kind,
        address: account.address,
        derivationPath: account.derivationPath ?? null,
        privateKey: derived.privateKeyWif,
        createdAt,
        updatedAt: createdAt
      })
      scopedUnlockedWallet.address = account.address
      scopedUnlockedWallet.privateKey = derived.privateKeyWif
      scopedUnlockedWallet.seedDerivationPath = account.derivationPath ?? null
      scopedUnlockedWallet.activeAccountId = account.id
      scopedUnlockedWallet.accountName = account.name
      scopedUnlockedWallet.accountKind = account.kind
      unlockedWalletRevision = revision
    })

    return accountSummary(account, wallet.activeAccountId || null)
  }

  const importWalletAccount = (
    privateKey: string,
    password: string,
    name?: string,
    network?: KoinosNetworkId
  ): TelenoWalletAccountSummary | null => {
    const signer = Signer.fromWif(privateKey)
    const address = signer.getAddress()
    const snapshot = readWalletFileSnapshot(network)
    if (snapshot.state === 'unreadable') throw unreadableWalletError()
    const existingWallet = snapshot.wallet
    if (snapshot.state === 'missing') {
      assertWalletSaveTarget(snapshot)
      saveWalletAgainstSnapshot(privateKey, address, password, snapshot, { network })
      return listWalletAccounts(network)[0] || null
    }
    if (!existingWallet) return null
    const authenticatedWallet = authenticateVaultForImport(existingWallet, snapshot.parsed, password)
    const prospectiveUnlockedWallet = prospectiveAuthenticatedImportSession(authenticatedWallet, snapshot, network)

    const existingAccounts = existingWallet.accounts || []
    const existingIndex = existingAccounts.findIndex((account) => account.address.toLowerCase() === address.toLowerCase())
    if (existingIndex >= 0) {
      const existingAccount = existingAccounts[existingIndex]
      if (existingAccount.kind !== 'watch-only') {
        preserveCurrentOrClearStaleUnlockedWallet(network)
        return null
      }

      const updatedAt = new Date().toISOString()
      const upgradedAccount: TelenoEncryptedWalletAccount = {
        ...existingAccount,
        name: sanitizeAccountName(name, existingAccount.name),
        kind: 'imported-wif',
        updatedAt,
        derivationPath: null,
        encryptedKey: encryptTelenoWalletSecret(privateKey, password)
      }

      existingWallet.accounts = [...existingAccounts]
      existingWallet.accounts[existingIndex] = upgradedAccount
      existingWallet.activeAccountId = upgradedAccount.id
      try {
        publishWalletFile(existingWallet, snapshot, network, (revision) => {
          if (!prospectiveUnlockedWallet) return
          const unlockedAccount: TelenoUnlockedWalletAccount = {
            id: upgradedAccount.id,
            name: upgradedAccount.name,
            kind: upgradedAccount.kind,
            address: upgradedAccount.address,
            derivationPath: null,
            privateKey,
            createdAt: upgradedAccount.createdAt,
            updatedAt
          }
          const unlockedIndex = prospectiveUnlockedWallet.accounts.findIndex(
            (account) => account.id === upgradedAccount.id || account.address.toLowerCase() === address.toLowerCase()
          )
          if (unlockedIndex >= 0) {
            prospectiveUnlockedWallet.accounts[unlockedIndex] = unlockedAccount
          } else {
            prospectiveUnlockedWallet.accounts.push(unlockedAccount)
          }
          prospectiveUnlockedWallet.address = upgradedAccount.address
          prospectiveUnlockedWallet.privateKey = privateKey
          prospectiveUnlockedWallet.seedDerivationPath = null
          prospectiveUnlockedWallet.activeAccountId = upgradedAccount.id
          prospectiveUnlockedWallet.accountName = upgradedAccount.name
          prospectiveUnlockedWallet.accountKind = upgradedAccount.kind
          unlockedWallet = prospectiveUnlockedWallet
          unlockedWalletNetwork = requestedWalletNetwork(network)
          unlockedWalletRevision = revision
        })
      } catch (error) {
        preserveCurrentOrClearStaleUnlockedWallet(network)
        throw error
      }

      return accountSummary(upgradedAccount, existingWallet.activeAccountId || null)
    }

    const createdAt = new Date().toISOString()
    const account: TelenoEncryptedWalletAccount = {
      id: createWalletAccountId('imported-wif'),
      name: sanitizeAccountName(name, nextDefaultAccountName(existingWallet.accounts || [], 'imported-wif')),
      kind: 'imported-wif',
      address,
      createdAt,
      updatedAt: createdAt,
      derivationPath: null,
      encryptedKey: encryptTelenoWalletSecret(privateKey, password)
    }

    existingWallet.accounts = [...(existingWallet.accounts || []), account]
    existingWallet.activeAccountId = account.id
    try {
      publishWalletFile(existingWallet, snapshot, network, (revision) => {
        if (!prospectiveUnlockedWallet) return
        prospectiveUnlockedWallet.accounts.push({
          id: account.id,
          name: account.name,
          kind: account.kind,
          address: account.address,
          derivationPath: null,
          privateKey,
          createdAt,
          updatedAt: createdAt
        })
        prospectiveUnlockedWallet.address = account.address
        prospectiveUnlockedWallet.privateKey = privateKey
        prospectiveUnlockedWallet.seedDerivationPath = null
        prospectiveUnlockedWallet.activeAccountId = account.id
        prospectiveUnlockedWallet.accountName = account.name
        prospectiveUnlockedWallet.accountKind = account.kind
        unlockedWallet = prospectiveUnlockedWallet
        unlockedWalletNetwork = requestedWalletNetwork(network)
        unlockedWalletRevision = revision
      })
    } catch (error) {
      preserveCurrentOrClearStaleUnlockedWallet(network)
      throw error
    }

    return accountSummary(account, existingWallet.activeAccountId || null)
  }

  const importWatchWalletAccount = (
    address: string,
    name?: string,
    network?: KoinosNetworkId
  ): TelenoWalletAccountSummary | null => {
    const trimmedAddress = address.trim()
    if (!trimmedAddress) return null

    const snapshot = readWalletFileSnapshot(network)
    if (snapshot.state === 'unreadable') throw unreadableWalletError()
    const existingWallet = snapshot.wallet
    if (!existingWallet) return null
    if (existingWallet.accounts?.some((account) => account.address.toLowerCase() === trimmedAddress.toLowerCase())) {
      return null
    }
    const scopedUnlockedWallet = getBoundUnlockedWalletForSnapshot(snapshot, network)

    const createdAt = new Date().toISOString()
    const account: TelenoEncryptedWalletAccount = {
      id: createWalletAccountId('watch-only'),
      name: sanitizeAccountName(name, nextDefaultAccountName(existingWallet.accounts || [], 'watch-only')),
      kind: 'watch-only',
      address: trimmedAddress,
      createdAt,
      updatedAt: createdAt,
      derivationPath: null,
      encryptedKey: null
    }

    existingWallet.accounts = [...(existingWallet.accounts || []), account]
    existingWallet.activeAccountId = account.id
    publishWalletFile(existingWallet, snapshot, network, (revision) => {
      if (scopedUnlockedWallet) {
        scopedUnlockedWallet.accounts.push({
          id: account.id,
          name: account.name,
          kind: account.kind,
          address: account.address,
          derivationPath: null,
          privateKey: null,
          createdAt,
          updatedAt: createdAt
        })
        scopedUnlockedWallet.address = account.address
        scopedUnlockedWallet.privateKey = null
        scopedUnlockedWallet.seedDerivationPath = null
        scopedUnlockedWallet.activeAccountId = account.id
        scopedUnlockedWallet.accountName = account.name
        scopedUnlockedWallet.accountKind = account.kind
        unlockedWalletRevision = revision
      }
    })

    return accountSummary(account, existingWallet.activeAccountId || null)
  }

  const renameWalletAccount = (
    accountId: string,
    name: string,
    network?: KoinosNetworkId
  ): TelenoWalletAccountSummary | null => {
    const snapshot = readWalletFileSnapshot(network)
    if (snapshot.state === 'unreadable') throw unreadableWalletError()
    const wallet = snapshot.wallet
    const account = findWalletAccount(wallet, accountId)
    const trimmedName = name.trim()
    if (!wallet || !account || !trimmedName) return null
    const scopedUnlockedWallet = getBoundUnlockedWalletForSnapshot(snapshot, network)
    account.name = trimmedName
    account.updatedAt = new Date().toISOString()
    publishWalletFile(wallet, snapshot, network, (revision) => {
      if (scopedUnlockedWallet) {
        const unlockedAccount = scopedUnlockedWallet.accounts.find((entry) => entry.id === account.id)
        if (unlockedAccount) unlockedAccount.name = trimmedName
        if (scopedUnlockedWallet.activeAccountId === account.id) scopedUnlockedWallet.accountName = trimmedName
        unlockedWalletRevision = revision
      }
    })

    return accountSummary(account, wallet.activeAccountId || null)
  }

  const removeWalletAccount = (accountId: string, network?: KoinosNetworkId): TelenoWalletAccountSummary[] | null => {
    const snapshot = readWalletFileSnapshot(network)
    if (snapshot.state === 'unreadable') throw unreadableWalletError()
    const wallet = snapshot.wallet
    if (!wallet?.accounts?.length || wallet.accounts.length <= 1) return null
    const nextAccounts = wallet.accounts.filter((account) => account.id !== accountId)
    if (nextAccounts.length === wallet.accounts.length) return null
    const scopedUnlockedWallet = getBoundUnlockedWalletForSnapshot(snapshot, network)

    wallet.accounts = nextAccounts
    if (!nextAccounts.some((account) => account.id === wallet.activeAccountId)) {
      wallet.activeAccountId = nextAccounts[0]?.id || null
    }
    publishWalletFile(wallet, snapshot, network, (revision) => {
      if (scopedUnlockedWallet) {
        scopedUnlockedWallet.accounts = scopedUnlockedWallet.accounts.filter((account) => account.id !== accountId)
        const activeUnlocked =
          scopedUnlockedWallet.accounts.find((account) => account.id === wallet.activeAccountId) || scopedUnlockedWallet.accounts[0] || null
        scopedUnlockedWallet.address = activeUnlocked?.address || wallet.address
        scopedUnlockedWallet.privateKey = activeUnlocked?.privateKey ?? null
        scopedUnlockedWallet.seedDerivationPath = activeUnlocked?.derivationPath ?? null
        scopedUnlockedWallet.activeAccountId = activeUnlocked?.id || null
        scopedUnlockedWallet.accountName = activeUnlocked?.name || null
        scopedUnlockedWallet.accountKind = activeUnlocked?.kind || null
        unlockedWalletRevision = revision
      }
    })

    return wallet.accounts.map((account) => accountSummary(account, wallet.activeAccountId || null))
  }

  const loadWalletAccountSecrets = (accountId?: string, network?: KoinosNetworkId): WalletAccountSecrets => {
    const snapshot = readWalletFileSnapshot(network)
    const wallet = snapshot.wallet
    const scopedUnlockedWallet = getBoundUnlockedWalletForSnapshot(snapshot, network)
    const unlockedActiveAccountId = scopedUnlockedWallet?.activeAccountId || null
    const unlockedAccount =
      scopedUnlockedWallet?.accounts.find((account) => account.id === `${accountId || ''}`.trim()) ||
      scopedUnlockedWallet?.accounts.find((account) => account.id === unlockedActiveAccountId) ||
      scopedUnlockedWallet?.accounts[0] ||
      null

    return {
      walletAddress: wallet?.address || scopedUnlockedWallet?.address || null,
      accountId: unlockedAccount?.id || null,
      accountName: unlockedAccount?.name || null,
      accountKind: unlockedAccount?.kind || null,
      accountAddress: unlockedAccount?.address || null,
      privateKeyWif: unlockedAccount?.privateKey ?? null,
      derivationPath: unlockedAccount?.derivationPath ?? null,
      seedPhrase: scopedUnlockedWallet?.seedPhrase || null
    }
  }

  const getUnlockedWallet = (network?: KoinosNetworkId) => getUnlockedWalletForNetwork(network)

  return {
    producerWalletFilePath,
    producerProfileFilePath,
    appPreferencesFilePath,
    publicRpcsFilePath,
    remoteInventoryFilePath,
    remoteReceiptsFilePath,
    loadAppPreferences,
    saveAppPreferences,
    loadPublicRpcConfig,
    savePublicRpcConfig,
    loadRemoteInventory,
    saveRemoteInventory,
    loadRemoteReceipts,
    appendRemoteReceipt,
    loadWalletFile,
    walletFileState,
    inspectWalletFile,
    loadProducerProfile,
    saveProducerProfile,
    clearProducerProfile,
    loadWallet,
    unlockWalletSession,
    getUnlockedWallet,
    saveWallet,
    deleteWallet,
    closeWalletSession,
    listWalletAccounts,
    setActiveWalletAccount,
    createDerivedWalletAccount,
    importWalletAccount,
    importWatchWalletAccount,
    renameWalletAccount,
    removeWalletAccount,
    loadWalletAccountSecrets,
    resolveWalletQueryAddress
  }
}
