/** Read-only checks never consume a refresh credential or extend employee activity. */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { policyRecord, verifyLifyPolicy, type PolicyRecord } from './lify-policy.ts'

const failure = z.object({ details: z.object({ code: z.string() }) })
const status = z.object({ data: z.object({ configVersion: z.number().int().positive() }) })

interface Installation {
  base: string
  key: string
  deviceId: string
  environment: string
  clientVersion: string
}

/** Distinguish unreachable services from definitive rejection and unusable responses. */
type Result<T> = { ok: true; value: T } | { ok: false; reason: 'network' | 'denied' | 'incompatible' | 'policy' }

async function read(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<Result<unknown>> {
  let response: Response
  try {
    response = await fetch(url, {
      headers, credentials: 'omit', redirect: 'manual', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    })
  } catch {
    return { ok: false, reason: 'network' }
  }
  let value: unknown
  try {
    value = await response.json()
  } catch {
    // Empty or malformed error bodies still carry authoritative HTTP status codes.
    value = undefined
  }
  if (response.ok) return { ok: true, value }
  const code = failure.safeParse(value).data?.details.code
  if (response.status === 426 || code === 'CLIENT_VERSION_UNSUPPORTED') return { ok: false, reason: 'incompatible' }
  if (response.status === 401 || response.status === 403) return { ok: false, reason: 'denied' }
  if ([408, 429, 500, 502, 503, 504].includes(response.status)) return { ok: false, reason: 'network' }
  return { ok: false, reason: 'policy' }
}

/** The verified settings and the encrypted representation are updated together. */
export type VerifiedPolicy = ReturnType<typeof verifyLifyPolicy> & { record: PolicyRecord }

// A Portal upgrade can add display labels without publishing a new policy revision.
function policyContent(settings: VerifiedPolicy['settings']) {
  return JSON.stringify({ ...settings, models: settings.models.map(({ providerName: _label, ...model }) => model) })
}

/**
 * Scope all checks to the pinned issuer and device.
 * @param installation - Immutable public installation settings.
 * @returns Online verification, preflight and recovery readers for the account owner.
 */
export function policyClient(installation: Installation) {
  const { base, clientVersion } = installation
  const headers = { 'x-lify-version': clientVersion }
  function validate(record: PolicyRecord, userId: string, nonce?: string): VerifiedPolicy {
    const owner = { ...installation, issuer: new URL(base).origin, userId }
    const verified = verifyLifyPolicy(record, owner, nonce)
    return { ...verified, record }
  }

  async function online(userId: string, access: string, signal: AbortSignal, previous?: VerifiedPolicy, reload = false):
  Promise<Result<VerifiedPolicy>> {
    const nonce = randomUUID()
    const auth = { ...headers, Authorization: 'Bearer ' + access, 'x-lify-nonce': nonce }
    const lease = await read(base + '/auth/session', auth, signal)
    if (!lease.ok) return lease
    const version = status.safeParse(lease.value).data?.data.configVersion
    if (!version || (previous && version < previous.settings.version)) return { ok: false, reason: 'policy' }
    let config: unknown = previous?.record.config
    if (reload || previous?.settings.version !== version) {
      const response = await read(base + '/client/config', { ...auth, 'x-lify-model-groups': '1', 'x-lify-model-capabilities': '1' }, signal)
      if (!response.ok) {
        if (previous && response.reason === 'network') previous.record.blocked = true
        return response
      }
      config = response.value
    }
    try {
      const record = policyRecord.parse({ config, lease: lease.value, lastSeen: Date.now() })
      const value = validate(record, userId, nonce)
      if (previous && version === previous.settings.version
        && policyContent(previous.settings) !== policyContent(value.settings)) return { ok: false, reason: 'policy' }
      return { ok: true, value }
    } catch {
      return { ok: false, reason: 'policy' }
    }
  }

  return {
    validate, online,
    async available(signal: AbortSignal): Promise<Result<unknown>> {
      const response = await read(base + '/auth/availability', headers, signal)
      if (response.ok && !z.object({ ok: z.literal(true) }).safeParse(response.value).success) {
        return { ok: false, reason: 'policy' }
      }
      return response
    },
  }
}
