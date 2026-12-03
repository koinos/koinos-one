import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

const trace = vi.hoisted(() => ({ calls: [] as string[] }))
const tempDirs: string[] = []

vi.mock('koilib', () => {
  class Provider {
    constructor(_urls: string[]) {}

    async getAccountRc(address: string) {
      trace.calls.push(`provider.getAccountRc:${address}`)
      return '1000000000'
    }
  }

  class Signer {
    provider?: Provider

    static fromWif(_privateKey: string) {
      trace.calls.push('signer.fromWif')
      return new Signer()
    }

    async signTransaction(transaction: { signatures?: string[] }) {
      trace.calls.push('signer.signTransaction')
      transaction.signatures = ['synthetic-signature']
      return transaction
    }
  }

  class Transaction {
    signer: Signer
    transaction = {
      id: 'synthetic-transaction',
      header: {},
      signatures: [] as string[],
      operations: [] as unknown[]
    }

    constructor({ signer }: { signer: Signer }) {
      this.signer = signer
    }

    async pushOperation(operation: unknown) {
      this.transaction.operations.push(operation)
    }

    async prepare() {
      trace.calls.push('transaction.prepare')
    }

    async sign() {
      await this.signer.signTransaction(this.transaction)
    }

    async send() {
      trace.calls.push('transaction.send')
      return { rc_used: '1000000' }
    }

    async wait() {
      trace.calls.push('transaction.wait')
      return {}
    }
  }

  return { Contract: class {}, Provider, Signer, Transaction }
})

import { WALLET_IDLE_LOCK_MS, createTelenoStorage } from './teleno-storage'
import { createWalletService } from './wallet-service'

afterEach(() => {
  vi.useRealTimers()
  trace.calls.length = 0
  while (tempDirs.length > 0) {
    const dirPath = tempDirs.pop()
    if (dirPath) fs.rmSync(dirPath, { recursive: true, force: true })
  }
})

describe('wallet fresh authentication after idle expiry', () => {
  it('refuses an ordinary transfer after expiry and accepts fresh credentials with mocked signing', async () => {
    vi.useFakeTimers()
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'koinos-one-wallet-fresh-auth-'))
    tempDirs.push(userDataPath)
    const storage = createTelenoStorage(userDataPath)
    storage.saveWallet('synthetic-private-key', 'synthetic-account', 'synthetic-password')
    expect(storage.getUnlockedWallet()?.address).toBe('synthetic-account')

    vi.advanceTimersByTime(WALLET_IDLE_LOCK_MS)
    expect(storage.getUnlockedWallet()).toBeNull()

    const unlock = vi.fn((password: string) => storage.unlockWalletSession(password))
    const service = createWalletService({
      loadTelenoWalletFile: () => storage.loadWalletFile(),
      unlockTelenoWalletSession: unlock,
      resolveWalletRpcUrl: () => 'http://synthetic.invalid/',
      loadContractWithFetchedAbi: async () => ({
        functions: {
          balance_of: async () => {
            trace.calls.push('koin.balance_of')
            return { result: { value: '1000000000' } }
          },
          transfer: async () => {
            trace.calls.push('koin.transfer')
            return { operation: { synthetic_transfer: {} } }
          }
        }
      }),
      formatWholeUnits: (value: bigint | string | number | null | undefined) => `${value}`,
      safeIsChecksumAddress: () => true,
      loadProducerProfile: () => null
    } as unknown as Parameters<typeof createWalletService>[0])

    const refused = await service.walletTransferKoin({
      amount: 1,
      toAddress: 'synthetic-recipient'
    })
    expect(refused.ok).toBe(false)
    expect(refused.output).toContain('Enter the wallet password again')
    expect(unlock).not.toHaveBeenCalled()
    expect(trace.calls).toEqual([])

    const accepted = await service.walletTransferKoin({
      amount: 1,
      toAddress: 'synthetic-recipient',
      password: 'synthetic-password'
    })
    expect(accepted.ok, accepted.output).toBe(true)
    expect(unlock).toHaveBeenCalledWith('synthetic-password', 'mainnet')
    expect(trace.calls).toEqual([
      'signer.fromWif',
      'koin.balance_of',
      'provider.getAccountRc:synthetic-account',
      'koin.transfer',
      'transaction.prepare',
      'signer.signTransaction',
      'transaction.send',
      'transaction.wait'
    ])

    storage.closeWalletSession()
  })
})
