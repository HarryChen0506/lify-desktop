/** Source launcher settings for the local Desktop and Portal workspaces. */
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkLifyRegistration, loadLifyDeployment } from '../src/lify-environment.ts'

export { resolveLifyDevelopment } from '../src/lify-profile.ts'

/**
 * Select an optional, reviewed loopback deployment before building the desktop shell.
 * @param appRoot - Absolute Desktop workspace directory.
 * @param env - Explicit launch settings take precedence as a group.
 * @returns Public deployment settings, or undefined for other launch modes and unconfigured checkouts.
 */
export function localEnterpriseDevelopment(appRoot: string, env: NodeJS.ProcessEnv) {
  if ((env.LIFY_ENV ?? 'dev') !== 'dev' || env.LIFY_MOCK_AUTH !== undefined || env.LIFY_MOCK_ORIGIN !== undefined
    || env.LIFY_CONFIG !== undefined) return undefined
  const directory = join(appRoot, '.lify', 'dev')
  const entry = lstatSync(directory, { throwIfNoEntry: false })
  if (!entry) return undefined
  if (!entry.isDirectory()) throw new Error('Lify: expected a directory at apps/desktop/.lify/dev')
  if (env.LIFY_PORTALS !== undefined || env.LIFY_DEV_SHA256 !== undefined) {
    throw new Error('Lify: set LIFY_CONFIG for an explicit deployment or unset LIFY_PORTALS and LIFY_DEV_SHA256')
  }
  const deployment = {
    LIFY_ENV: 'dev',
    LIFY_CONFIG: join(directory, 'dev.json'),
    LIFY_PORTALS: join(directory, 'portals.json'),
    LIFY_DEV_SHA256: readFileSync(join(directory, 'review.sha256'), 'utf8').trim(),
  }
  const { manifest } = loadLifyDeployment(deployment)
  checkLifyRegistration(manifest)
  if (!['localhost', '127.0.0.1'].includes(new URL(manifest.portal).hostname)) {
    throw new Error('Lify: apps/desktop/.lify/dev requires a loopback Portal')
  }
  return deployment
}
