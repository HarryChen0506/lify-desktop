/** One encrypted recovery record for the active desktop account. No access tokens reach disk. */
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { lstat, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { policyRecord, type PolicyRecord } from './lify-policy.ts'
import type { resolveLifyProfile } from './lify-profile.ts'

const record = z.object({
  version: z.literal(1),
  issuer: z.string(),
  environment: z.string(),
  mock: z.boolean(),
  userId: z.string().min(1),
  refresh: z.string().min(1),
  policy: policyRecord.optional(),
})

/** The encrypted session may predate signed offline support. */
export interface LifyRecovery {
  userId: string
  refresh: string
  policy?: PolicyRecord | undefined
}

/** Main-process persistence operations. A missing record starts a new authorization. */
export interface LifyVault {
  /** @returns The active owner's refresh credential or undefined after sign-out. */
  read(): Promise<LifyRecovery | undefined>
  /**
   * @param userId - Verified employee.
   * @param refresh - Current opaque refresh credential.
   * @param policy - Verified signed offline data.
   */
  save(userId: string, refresh: string, policy?: PolicyRecord): Promise<void>
  /** Remove the only recoverable credential before rotation or sign-out. */
  clear(): Promise<void>
}

type Storage = Pick<Electron.SafeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'>

async function bounded<T>(work: Promise<T>) {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(new Error('Lify: secure storage timed out')) }, 15_000)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Bind recovery to the selected issuer, environment, mock mode and verified user.
 * @param profile - Selected installation.
 * @param storage - OS-backed Electron encryption, absent on unsupported platforms.
 * @returns Encrypted single-account storage for this profile.
 */
export function createLifyVault(profile: ReturnType<typeof resolveLifyProfile>, storage: Storage | undefined): LifyVault {
  const file = join(profile.userData, 'lify-session.bin')
  const issuer = profile.portal ? new URL(profile.portal).origin : ''
  const { environment, mock } = profile
  async function provider() {
    if (!storage || !await bounded(storage.isAsyncEncryptionAvailable())) throw new Error('Lify: secure storage unavailable')
    return storage
  }
  return {
    async read() {
      const info = await lstat(file).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
        throw error
      })
      if (!info) return
      if (!info.isFile() || info.size > 65_536) throw new Error('Lify: invalid recovery file')
      const decrypted = await bounded((await provider()).decryptStringAsync(await readFile(file)))
      const saved = record.parse(JSON.parse(decrypted.result))
      if (saved.issuer !== issuer && saved.mock && mock && saved.environment === environment) return
      if (saved.issuer !== issuer || saved.environment !== environment || saved.mock !== mock) {
        throw new Error('Lify: session belongs to another deployment')
      }
      return { userId: saved.userId, refresh: saved.refresh, policy: saved.policy }
    },
    async save(userId, refresh, policy) {
      const data = JSON.stringify({ version: 1, issuer, environment, mock, userId, refresh, policy })
      const encrypted = await bounded((await provider()).encryptStringAsync(data))
      if (encrypted.length > 65_536) throw new Error('Lify: recovery record too large')
      await writeFileAtomic(file, encrypted, { mode: 0o600, dirMode: 0o700 })
    },
    async clear() {
      await unlink(file).catch((error: unknown) => {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      })
    },
  }
}
