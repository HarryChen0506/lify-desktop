/** Public deployment data shared by packaging, Electron and the desktop Host. */
import { lifyVerificationKey } from './lify-policy.ts'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { isAbsolute, join } from 'node:path'

/** Stable installation identities independent of product display names. */
export const lifyIdentities = {
  dev: { productName: 'Lify Dev', appId: 'com.lify.desktop.dev', directory: '.lify-dev' },
  test: { productName: 'Lify Test', appId: 'com.lify.desktop.test', directory: '.lify-test' },
  prod: { productName: 'Lify', appId: 'com.lify.desktop', directory: '.lify' },
} as const

/** Enterprise deployment selected independently of software version. */
export type LifyEnvironment = keyof typeof lifyIdentities

/** Public fields allowed in the signed application. */
export interface LifyManifest {
  environment: LifyEnvironment
  appId: string
  revision: string
  portal: string
  api: string
  issuer: string
  clientId: string
  audience: string
  verificationKey?: string
  downloadPath?: string
}

function readDeploymentFile(file: string): unknown {
  const contents = readFileSync(file, 'utf8')
  try { return JSON.parse(contents) }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Error('Lify: check deployment JSON syntax')
  }
}

function endpoint(value: unknown, environment: LifyEnvironment): URL {
  const match = typeof value === 'string' && /^https?:\/\/(localhost|[\d.]+):([1-9]\d{0,4})(\/[a-zA-Z0-9._~/-]*)?$/u.exec(value)
  const ip = match && match[1]
  if (!ip || (!isIPv4(ip) && ip !== 'localhost') || Number(match[2]) > 65535
    || match[3]?.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('Lify: expected an IP address, explicit port and fixed service path')
  }
  if (!/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/u.test(ip) && !(environment === 'dev' && (ip === '127.0.0.1' || ip === 'localhost'))) {
    throw new Error('Lify: service address outside the allowed private network')
  }
  return new URL(match[0])
}

/**
 * Read the private Portal registry. Unconfigured source checkouts can still run offline.
 * @param env - Launcher or release variables.
 * @returns Registered entry URLs, or undefined when the optional local file is absent.
 */
export function readLifyPortals(env: NodeJS.ProcessEnv) {
  const file = env.LIFY_PORTALS ?? join(import.meta.dirname, '..', '.lify', 'portals.json')
  if (!isAbsolute(file)) throw new Error('Lify: LIFY_PORTALS requires an absolute path')
  if (env.LIFY_PORTALS === undefined && !lstatSync(file, { throwIfNoEntry: false })) return undefined
  const input = readDeploymentFile(file)
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 3) throw new Error('Lify: invalid Portal registry')
  const fields = input as Record<string, unknown>
  const portals = {
    dev: endpoint(fields.dev, 'dev').href,
    test: endpoint(fields.test, 'test').href,
    prod: endpoint(fields.prod, 'prod').href,
  }
  if (new Set(Object.values(portals).map(value => new URL(value).hostname)).size !== 3) {
    throw new Error('Lify: Portal environments must use distinct hosts')
  }
  return portals
}

/**
 * Resolve the API prefix shared by the Portal Vite proxy and deployment Nginx.
 * @param portal - Selected Portal entry URL.
 * @returns Same-origin API root without a trailing slash.
 */
export function lifyApiRoot(portal: string): string {
  return new URL('/api', portal).href
}

/**
 * Validate a deployment against its independent application identity and reviewed digest.
 * @param input - Parsed deployment JSON.
 * @param appId - Application identifier selected by the build or installed package.
 * @param digest - SHA-256 of the compact JSON in file key order.
 * @returns Validated public deployment.
 */
export function parseLifyManifest(input: unknown, appId: unknown, digest: unknown): LifyManifest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Lify: missing deployment manifest')
  const fields = input as Record<string, unknown>
  const env = fields.environment
  if ((env !== 'dev' && env !== 'test' && env !== 'prod') || appId !== lifyIdentities[env].appId || fields.appId !== appId) {
    throw new Error('Lify: deployment and application identity do not match')
  }
  const keys = ['environment', 'appId', 'revision', 'portal', 'api', 'issuer', 'clientId', 'audience']
  if (Object.hasOwn(fields, 'verificationKey')) {
    if (typeof fields.verificationKey !== 'string') throw new Error('Lify: missing verification key')
    lifyVerificationKey(fields.verificationKey)
    keys.push('verificationKey')
  }
  if (Object.hasOwn(fields, 'downloadPath')) {
    if (env === 'dev' || typeof fields.downloadPath !== 'string' || !/^\/(?:[\w-]+\/)+$/u.test(fields.downloadPath)) {
      throw new Error('Lify: invalid download path')
    }
    keys.push('downloadPath')
  }
  if (Object.keys(fields).length !== keys.length || keys.some(key => typeof fields[key] !== 'string')) {
    throw new Error('Lify: missing or unexpected deployment fields')
  }
  for (const key of ['revision', 'clientId', 'audience']) {
    if (!/^[\w.-][\w.:-]{0,127}$/u.test(String(fields[key]))) throw new Error(`Lify: invalid ${key}`)
  }
  const portal = endpoint(fields.portal, env)
  if (fields.api !== lifyApiRoot(portal.href)) throw new Error('Lify: API must use the selected Portal /api prefix')
  if (endpoint(fields.issuer, env).origin !== portal.origin) throw new Error('Lify: issuer must belong to Portal')
  if (createHash('sha256').update(JSON.stringify(input)).digest('hex') !== digest) throw new Error('Lify: unapproved deployment digest')
  return Object.freeze(input as LifyManifest)
}

/**
 * Load only an explicitly reviewed environment, before any packaging or signing.
 * @param env - Build job variables.
 * @returns Validated manifest and its release pin.
 */
export function loadLifyDeployment(env: NodeJS.ProcessEnv) {
  const target = env.LIFY_ENV
  if (target !== 'dev' && target !== 'test' && target !== 'prod') throw new Error('Lify: LIFY_ENV must be dev, test or prod')
  if (target === 'prod' && (env.CI !== 'true' || env.LIFY_PROTECTED_RELEASE !== '1'
    || env.DSH_DESKTOP_UNSIGNED === '1' || env.DSH_DESKTOP_MACOS_SKIP_NOTARIZATION === '1')) {
    throw new Error('Lify: production requires a protected signed release job')
  }
  if (!env.LIFY_CONFIG || !isAbsolute(env.LIFY_CONFIG)) throw new Error('Lify: set LIFY_CONFIG to an absolute deployment file path')
  const digest = env[`LIFY_${target.toUpperCase()}_SHA256`]
  const identity = lifyIdentities[target]
  const input = readDeploymentFile(env.LIFY_CONFIG)
  const manifest = parseLifyManifest(input, identity.appId, digest)
  const portals = readLifyPortals(env)
  if (!portals || new URL(manifest.portal).href !== portals[target]) throw new Error('Lify: Portal is not registered for this environment')
  return { identity, manifest, digest }
}
