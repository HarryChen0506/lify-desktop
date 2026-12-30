/** Prepare isolated macOS acceptance profiles without starting Electron or a browser. */
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { preflight } from './lify-preflight.ts'
import { resolveLifyProfile } from '../src/lify-profile.ts'

const origin = 'http://127.0.0.1:39160'

function checkDirectory(path: string) {
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) throw new Error('Expected private directory')
}

/**
 * Use only an approved public registration and dedicated profile paths.
 * @param directory - Absolute private directory reserved for this Desktop batch.
 * @param digest - Independently reviewed dev digest.
 * @param source - Public manifest path for first setup only.
 * @returns Explicit environment and browser profile for subsequent acceptance.
 */
export function localProfiles(directory: string, digest: string, source?: string) {
  if (!isAbsolute(directory) || !digest) throw new Error('Missing local registration')
  const home = join(directory, 'home')
  const browser = join(directory, 'chrome')
  const env = {
    HOME: home, LIFY_ENV: 'dev', LIFY_DEV_SHA256: digest,
    LIFY_CONFIG: join(directory, 'dev.json'), LIFY_PORTALS: join(directory, 'portals.json'),
  }
  if (source !== undefined) {
    const registry = JSON.parse(readFileSync(join(import.meta.dirname, 'lify-rehearsal-portals.example.json'), 'utf8'))
    const config = readFileSync(source, 'utf8')
    mkdirSync(directory, { mode: 0o700 })
    mkdirSync(home, { mode: 0o700 })
    mkdirSync(browser, { mode: 0o700 })
    writeFileSync(env.LIFY_PORTALS, JSON.stringify({ ...registry, dev: origin }), { flag: 'wx', mode: 0o600 })
    if (preflight({ ...env, LIFY_CONFIG: source }, home, true) !== 'ok:desktop-rehearsal') throw new Error('Invalid source')
    writeFileSync(env.LIFY_CONFIG, config, { flag: 'wx', mode: 0o600 })
  }
  for (const path of [directory, home, browser]) checkDirectory(path)
  if (preflight(env, home, true) !== 'ok:desktop-rehearsal'
    || new URL(resolveLifyProfile(false, {}, env, home).manifest!.portal).origin !== origin) throw new Error('Invalid local profile')
  return { env, browser }
}

if (import.meta.main) {
  try {
    const [directory, source] = process.argv.slice(2)
    if (!directory || process.argv.length > 4) throw new Error('Expected a directory and optional public manifest')
    localProfiles(directory, process.env.LIFY_DEV_SHA256 ?? '', source)
    console.log('ok:desktop-local')
  } catch {
    console.error('failed:desktop-local')
    process.exitCode = 1
  }
}
