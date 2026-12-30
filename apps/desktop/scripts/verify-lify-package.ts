/** Read the assembled application without launching it or touching a user's profile. */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readAsar } from 'app-builder-lib/out/asar/asar.js'
import { parseLifyManifest, type loadLifyDeployment } from '../src/lify-environment.ts'

/**
 * Reject a mismatched deployment or an upstream updater left in the packaged resources.
 * @param resources - Electron resources directory alongside the executable.
 * @param deployment - Selected and reviewed configuration from the packaging job.
 * @returns Resolves when the archive carries exactly the expected deployment.
 */
export async function verifyLifyPackage(resources: string, deployment: ReturnType<typeof loadLifyDeployment>): Promise<void> {
  const entries = await readdir(resources)
  if (entries.some(name => /^(?:dev-)?app-update\.ya?ml$/iu.test(name))) throw new Error('Lify: unexpected update feed')
  const archive = await readAsar(join(resources, 'app.asar'))
  const metadata: unknown = JSON.parse((await archive.readFile('package.json')).toString('utf8'))
  if (!metadata || typeof metadata !== 'object') throw new Error('Lify: missing application metadata')
  const fields = metadata as Record<string, unknown>
  if (fields.productName !== deployment.identity.productName || fields.dshDesktopAppId !== deployment.identity.appId
    || fields.lifyDigest !== deployment.digest) throw new Error('Lify: packaged identity differs from the selected deployment')
  if ('dshMandatoryUpdatePolicy' in fields || 'dshDesktopUpdateChannel' in fields) throw new Error('Lify: unexpected update policy')
  parseLifyManifest(fields.lifyManifest, fields.dshDesktopAppId, deployment.digest)
}
