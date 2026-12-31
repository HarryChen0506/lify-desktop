/** Cache-only inputs for the local Test build. */
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { z } from 'zod'
import primary from '../../../../scripts/primary-runtime/lock.json' with { type: 'json' }

/**
 * Limit the offline stages to the unsigned Test target.
 * @param stage - Optional local command stage.
 * @param environment - Selected deployment identity.
 * @param target - Desktop build target.
 * @param unsigned - Whether the package uses the unsigned workflow.
 * @returns Validated stage, absent for ordinary builds.
 */
export function offlineStage(stage: string | undefined, environment: string | undefined, target: string, unsigned: boolean) {
  if (stage === undefined) return undefined
  if ((stage !== 'prepare' && stage !== 'package') || environment !== 'test' || target !== 'mac-arm64' || !unsigned) {
    throw new Error('Lify offline requires unsigned Test mac-arm64')
  }
  return stage
}

/**
 * Hash a regular file without following a replacement symlink.
 * @param file - Local input.
 * @returns Lowercase SHA-256.
 */
export function sha256(file: string): string {
  if (!lstatSync(file).isFile()) throw new Error('offline: expected regular file ' + file)
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/**
 * Reject missing or altered archives before the downloader runs.
 * @param downloads - Isolated checksum-addressed cache.
 * @param electron - Local Electron distribution zip.
 * @returns Verified Electron path.
 */
export function verifyArchives(downloads: string, electron: string): string {
  const target = primary.targets['mac-arm64']
  const wheels = [...primary.wheels, ...target.wheels]
  for (const digest of [target.nodeSha256, target.pythonSha256, ...wheels.map(item => item.sha256)]) {
    if (sha256(join(downloads, digest)) !== digest) throw new Error('offline: corrupt runtime archive ' + digest)
  }
  const require = createRequire(import.meta.url)
  const { version } = z.object({ version: z.string() }).parse(require('electron/package.json'))
  const checksums = z.record(z.string(), z.string()).parse(require('electron/checksums.json'))
  const name = `electron-v${version}-darwin-arm64.zip`
  if (sha256(electron) !== checksums[name]) throw new Error('offline: corrupt ' + name)
  return electron
}

/**
 * Check every Office engine payload before native smoke.
 * @param modules - Materialized runtime node_modules.
 * @returns Number of verified files.
 */
export function verifyOffice(modules: string): number {
  const base = join(modules, '@deepseek-ai')
  const name = 'libreoffice-kit-darwin-arm64'
  const root = join(base, name)
  const kit = z.object({ optionalDependencies: z.record(z.string(), z.string()) })
    .parse(JSON.parse(readFileSync(join(base, 'libreoffice-kit/package.json'), 'utf8')))
  const office = z.object({
    platform: z.literal('darwin-arm64'), status: z.literal('built'), version: z.string(),
    files: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/u)),
  }).parse(JSON.parse(readFileSync(join(root, 'prebuilds.json'), 'utf8')))
  if (!office.files['bin/dsoffice'] || kit.optionalDependencies['@deepseek-ai/' + name] !== office.version) {
    throw new Error('offline: incompatible Office engine')
  }
  for (const [path, digest] of Object.entries(office.files)) {
    const file = resolve(root, path)
    if (!realpathSync(file).startsWith(realpathSync(root) + sep) || sha256(file) !== digest) throw new Error('offline: invalid Office file ' + path)
  }
  return Object.keys(office.files).length
}
