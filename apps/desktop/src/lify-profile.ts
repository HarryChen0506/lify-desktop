/** Shared source and packaged profile selection before Electron acquires its lock. */
import { lifyApiRoot, lifyIdentities, loadLifyDeployment, parseLifyManifest, readLifyPortals, type LifyEnvironment } from './lify-environment.ts'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

function directoryExists(path: string): boolean {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (entry === undefined) return false
  if (!entry.isDirectory()) throw new Error(`Lify: expected a local directory at ${path}. Check the path before starting.`)
  return true
}

/**
 * Select local state without moving, merging or creating any existing profiles.
 * @param value - Source launch LIFY_ENV, defaulting to dev only when absent.
 * @param home - Operating system user's home.
 * @returns Source environment, data root and whether the previous dev root is still active.
 */
export function resolveLifyDevelopment(value: string | undefined, home: string) {
  const environment = value ?? 'dev'
  if (environment !== 'dev' && environment !== 'test') {
    throw new Error('Lify: source launches require LIFY_ENV=dev or LIFY_ENV=test. Production requires a packaged build.')
  }
  return profile(environment, home)
}

function profile<T extends LifyEnvironment>(environment: T, home: string) {
  const root = join(home, lifyIdentities[environment].directory)
  const current = directoryExists(root)
  const previous = join(home, '.lify-desktop-dev')
  const legacy = environment === 'dev' && directoryExists(previous)
  if (current && legacy) {
    throw new Error(`Lify: both ${root} and ${previous} exist. Back up both and keep only the intended development directory in place.`)
  }
  const selected = legacy ? previous : root
  const children = ['harness-home', 'agents-home', 'electron-user-data', 'logs']
  for (const child of children) directoryExists(join(selected, child))
  if (current || legacy) {
    const entries = readdirSync(selected).filter(name => name !== '.DS_Store')
    if (entries.length && !entries.some(name => children.includes(name))) {
      throw new Error(`Lify: cannot confirm directory ownership at ${selected}. Back it up and check its contents before starting.`)
    }
  }
  return { environment, root: selected, legacy } as const
}

/**
 * Select installed state exclusively from the package, or optional source settings.
 * @param packaged - Whether the app owns a signed or locally packaged manifest.
 * @param metadata - Electron application package JSON.
 * @param env - Source settings. Installed applications reject the mock switch and ignore deployment overrides.
 * @param home - OS user home.
 * @returns Local paths and the public values passed to every desktop Host.
 */
export function resolveLifyProfile(packaged: boolean, metadata: unknown, env: NodeJS.ProcessEnv, home: string) {
  const mock = env.LIFY_MOCK_AUTH !== undefined || env.LIFY_MOCK_ORIGIN !== undefined
  const origin = env.LIFY_MOCK_ORIGIN
  if (mock && (packaged || env.LIFY_ENV !== 'dev' || env.LIFY_MOCK_AUTH !== '1'
    || !origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !URL.canParse(origin))) {
    throw new Error('Lify: unset LIFY_MOCK_AUTH and LIFY_MOCK_ORIGIN or use the source dev launcher')
  }
  if (!metadata || typeof metadata !== 'object') throw new Error('Lify: missing application metadata')
  const fields = metadata as Record<string, unknown>
  const installed = packaged ? parseLifyManifest(fields.lifyManifest, fields.dshDesktopAppId, fields.lifyDigest) : undefined
  const selected = mock ? { environment: 'dev' as const, root: join(home, '.lify-mock'), legacy: false }
    : selectProfile(installed, env, home)
  if (mock) {
    directoryExists(selected.root)
    directoryExists(join(selected.root, 'electron-user-data'))
    directoryExists(join(selected.root, 'logs'))
  }
  const manifest = mock ? undefined : installed ?? sourceManifest(env)
  const identity = lifyIdentities[selected.environment]
  if (packaged && fields.productName !== identity.productName) throw new Error('Lify: incorrect installed product identity')
  const userData = join(selected.root, 'electron-user-data')
  const portal = mock ? origin : manifest?.portal ?? readLifyPortals(env)?.[selected.environment]
  const api = portal && lifyApiRoot(portal)
  const host = {
    LIFY_API: api ?? '',
    LIFY_PORTAL: portal ?? '',
    LIFY_ENV: selected.environment,
    LIFY_MANIFEST: manifest ? JSON.stringify(manifest) : '',
    DSH_HOME: join(selected.root, 'harness-home'),
    DSH_AGENTS_HOME: join(selected.root, 'agents-home'),
    DSH_DESKTOP_USER_DATA_DIR: userData,
  }
  const download = manifest?.downloadPath ? new URL(manifest.downloadPath, manifest.portal).href : undefined
  const verificationKey = mock ? env.LIFY_MOCK_PUBLIC_KEY : manifest?.verificationKey
  return { ...selected, ...identity, userData, host, portal, api, manifest, download, mock, verificationKey }
}

function selectProfile(installed: { environment: LifyEnvironment } | undefined, env: NodeJS.ProcessEnv, home: string) {
  return installed ? profile(installed.environment, home) : resolveLifyDevelopment(env.LIFY_ENV, home)
}

function sourceManifest(env: NodeJS.ProcessEnv) {
  if (env.LIFY_CONFIG === undefined) return undefined
  return loadLifyDeployment({ ...env, LIFY_ENV: env.LIFY_ENV ?? 'dev' }).manifest
}
