/** Offline checks for deployment and dev joint acceptance. Never print deployment data. */
import { deploymentPreflight } from '../src/lify-environment.ts'
import { homedir } from 'node:os'
import { resolveLifyProfile } from '../src/lify-profile.ts'

/**
 * Inspect source startup without creating directories or opening sockets.
 * @param env - Explicit dev deployment settings.
 * @param home - Desktop user's home directory.
 * @param rehearsal - Require the isolated 6.1-E configuration and reject server credentials.
 * @returns A redacted result identifying the first blocked check.
 */
export function preflight(env: NodeJS.ProcessEnv, home: string, rehearsal = false) {
  if (env.LIFY_ENV !== 'dev' || Object.keys(env).some(key => key.startsWith('LIFY_MOCK_'))) return 'failed:dev'
  if (rehearsal) {
    if (!env.LIFY_PORTALS) return 'missing:rehearsal-registry'
    const serverKeys = ['LIFY_SIGNING_KEY', 'LIFY_MODEL_GATEWAY', 'API_DATABASE_URL', 'LIFY_JOINT_DATABASE_URL', 'LIFY_TEST_DATABASE_URL']
    if (Object.keys(env).some(key => key.startsWith('LIFY_MODEL_KEY_') || serverKeys.includes(key))) {
      return 'failed:server-credentials'
    }
  }
  if (!env.LIFY_CONFIG || !env.LIFY_DEV_SHA256) return 'missing:deployment'
  try {
    const { manifest, legacy } = resolveLifyProfile(false, {}, env, home)
    if (legacy) return 'failed:legacy-directory'
    if (manifest?.clientId !== 'lify-desktop-dev' || manifest.audience !== 'lify-api-dev') return 'failed:registration'
    if ([manifest.portal, manifest.issuer].some(url => new URL(url).pathname !== '/')) return 'failed:portal-root'
    if (!manifest.verificationKey) return 'missing:verification-key'
    if (rehearsal) {
      if (new URL(manifest.portal).hostname !== '127.0.0.1'
        || !/^rehearsal-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(manifest.revision)) {
        return 'failed:rehearsal-manifest'
      }
      return 'ok:desktop-rehearsal'
    }
    return 'ok:desktop-dev'
  } catch {
    return 'failed:deployment-or-directory'
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const result = args.length === 1 && (args[0] === '--deployment' || args[0] === '--all-deployments')
    ? deploymentPreflight(process.env, args[0] === '--all-deployments')
    : args.length === 0 || (args.length === 1 && args[0] === '--rehearsal')
      ? preflight(process.env, homedir(), args.length === 1)
      : 'failed:arguments'
  console.log(result)
  if (!result.startsWith('ok:')) process.exitCode = 1
}
