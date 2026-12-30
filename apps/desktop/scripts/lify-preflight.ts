/** Offline checks for the dev joint acceptance profile. Never print deployment data. */
import { homedir } from 'node:os'
import { resolveLifyProfile } from '../src/lify-profile.ts'

/**
 * Inspect source startup without creating directories or opening sockets.
 * @param env - Explicit dev deployment settings.
 * @param home - Desktop user's home directory.
 * @returns A redacted result identifying the first blocked check.
 */
export function preflight(env: NodeJS.ProcessEnv, home: string) {
  if (env.LIFY_ENV !== 'dev' || Object.keys(env).some(key => key.startsWith('LIFY_MOCK_'))) return 'failed:dev'
  if (!env.LIFY_CONFIG || !env.LIFY_DEV_SHA256) return 'missing:deployment'
  try {
    const { manifest, legacy } = resolveLifyProfile(false, {}, env, home)
    if (legacy) return 'failed:legacy-directory'
    if (manifest?.clientId !== 'lify-desktop-dev' || manifest.audience !== 'lify-api-dev') return 'failed:registration'
    if ([manifest.portal, manifest.issuer].some(url => new URL(url).pathname !== '/')) return 'failed:portal-root'
    if (!manifest.verificationKey) return 'missing:verification-key'
    return 'ok:desktop-dev'
  } catch {
    return 'failed:deployment-or-directory'
  }
}

if (import.meta.main) {
  const result = preflight(process.env, homedir())
  console.log(result)
  if (!result.startsWith('ok:')) process.exitCode = 1
}
