/** Signed desktop business configuration and time-limited offline permissions. */
import { createPublicKey, randomUUID, verify } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { lifyEndpoint } from './lify-endpoint.ts'

/**
 * Load the installation ID independently of any employee's recovery file.
 * @param directory - Environment-specific Electron data directory.
 * @returns The installation's persistent random identifier.
 */
export function lifyDevice(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, 'lify-device')
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info) {
    if (!info.isFile() || info.size !== 36) throw new Error('Lify: invalid device file')
    return z.uuid().parse(readFileSync(path, 'utf8'))
  }
  const id = randomUUID()
  writeFileSync(path, id, { mode: 0o600, flag: 'wx' })
  return id
}

/**
 * Parse a deployment-pinned Ed25519 verification key.
 * @param key - Base64 DER SubjectPublicKeyInfo.
 * @returns The validated public key.
 */
export function lifyVerificationKey(key: string) {
  const publicKey = createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' })
  if (publicKey.asymmetricKeyType !== 'ed25519' || publicKey.export({ format: 'der', type: 'spki' }).toString('base64') !== key) {
    throw new Error('Lify: invalid policy verification key')
  }
  return publicKey
}

const binding = {
  issuer: z.string(), environment: z.string(), userId: z.string().min(1), deviceId: z.uuid(),
}
const version = z.number().int().positive()
const effort = z.enum(['low', 'medium', 'high', 'xhigh'])
const config = z.strictObject({
  ...binding, kind: z.literal('config'), version,
  offlineHours: z.number().int().nonnegative().max(2160), deviceLimit: version,
  foregroundMinutes: version.max(1440), backgroundMinutes: version.max(1440),
  models: z.array(z.strictObject({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), name: z.string().trim().min(1).max(100),
    providerName: z.string().trim().min(1).max(100).optional(),
    source: z.enum(['internal', 'external']), contextWindow: version,
    maxOutputTokens: z.number().int().positive().optional(),
    supportsImages: z.boolean().optional(), supportsTools: z.boolean().optional(),
    reasoning: z.strictObject({
      levels: z.array(effort).min(1).max(4), defaultEffort: effort,
    }).refine(({ levels, defaultEffort }) => levels.includes(defaultEffort) && new Set(levels).size === levels.length).optional(),
  })),
  defaultModel: z.string().nullable(),
  searchURL: z.string().min(1).optional(),
})
const lease = z.strictObject({
  ...binding, kind: z.literal('offline'), configVersion: version,
  issuedAt: version, expiresAt: version, canUseLify: z.literal(true), nonce: z.string().min(1),
  name: z.string().min(1), department: z.string(),
})
const signed = z.object({ ok: z.literal(true), data: z.record(z.string(), z.unknown()), signature: z.string() })

/** Raw signed objects stay in wire key order until verification, including after decryption. */
export const policyRecord = z.object({ config: signed, lease: signed, lastSeen: version, blocked: z.boolean().optional() })

/** Data protected by the recovery vault. */
export type PolicyRecord = z.infer<typeof policyRecord>

interface Owner {
  key: string
  issuer: string
  environment: string
  userId: string
  deviceId: string
}

/**
 * Validate both signatures before interpreting or reusing any policy values.
 * @param record - Signed wire responses and the local high-water mark.
 * @param owner - Trusted installation and verified employee.
 * @param nonce - Fresh challenge for online revalidation, omitted only for cached records.
 * @returns Policy and lease bound to the same user, device and version.
 */
export function verifyLifyPolicy(record: PolicyRecord, owner: Owner, nonce?: string) {
  const key = lifyVerificationKey(owner.key)
  for (const { data, signature } of [record.config, record.lease]) {
    if (!/^[\w-]{86}$/.test(signature) || !verify(null, Buffer.from(JSON.stringify(data)), key, Buffer.from(signature, 'base64url'))
      || data.issuer !== owner.issuer || data.environment !== owner.environment
      || data.userId !== owner.userId || data.deviceId !== owner.deviceId) throw new Error('Lify: untrusted policy')
  }
  const settings = config.parse(record.config.data)
  if (settings.searchURL) lifyEndpoint(settings.searchURL, z.enum(['dev', 'test', 'prod']).parse(owner.environment))
  const grant = lease.parse(record.lease.data)
  if (settings.version !== grant.configVersion || (nonce !== undefined && grant.nonce !== nonce)
    || grant.expiresAt < grant.issuedAt || grant.expiresAt - grant.issuedAt > settings.offlineHours * 3_600_000
    || new Set(settings.models.map(m => m.id)).size !== settings.models.length
    || (settings.models.length === 0 ? settings.defaultModel !== null
      : !settings.models.some(m => m.id === settings.defaultModel && m.source === 'internal'))) {
    throw new Error('Lify: inconsistent policy')
  }
  return { settings, grant }
}

/** Operations the workspace may request from the account owner. */
export type EnterpriseOperation = 'workspace' | 'history' | 'draft' | 'settings' | 'model' | 'agent' | 'tool' | 'mcp' | 'extension'
