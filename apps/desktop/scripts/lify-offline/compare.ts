/** Compare isolated Test builds without removing local integrity records from the lock. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import yaml from 'js-yaml'
import { list } from 'tar'
import { z } from 'zod'
import { DESKTOP_PACKAGES_DIR, readDesktopCorePackageSet, verifyDesktopCorePackageSet } from '../../src/core-package-set.ts'
import primary from '../../../../scripts/primary-runtime/lock.json' with { type: 'json' }
import { compareApplications } from './application.ts'
import { sha256 } from './inputs.ts'

const digest = z.string().regex(/^[a-f0-9]{64}$/u)
const buildSchema = z.object({
  application: digest.optional(), electron: z.string().min(1), pnpm: z.string().min(1),
  revision: z.string().min(1), sourceTree: z.string().min(1), node: z.string().min(1), materials: digest,
  version: z.string().regex(/^[0-9A-Za-z.+_-]+$/u), packageSet: digest, runtimeLock: digest, digest, asar: digest,
})
const lockSchema = z.object({
  packages: z.record(z.string(), z.object({ resolution: z.object({ integrity: z.string() }) })),
  snapshots: z.record(z.string(), z.unknown()),
})

function readBuild(directory: string) {
  const build = buildSchema.parse(JSON.parse(readFileSync(join(directory, 'build.json'), 'utf8')))
  const runtime = join(directory, 'runtime')
  const file = 'Lify-Test-' + build.version + '-mac-arm64-unsigned.dmg'
  const image = join(directory, file)
  if (sha256(image) !== build.digest || readFileSync(image + '.sha256', 'utf8').trim() !== build.digest + '  ' + file) {
    throw new Error('offline: image checksum mismatch')
  }
  const lockPath = join(runtime, 'pnpm-lock.yaml')
  if (sha256(lockPath) !== build.runtimeLock || sha256(join(runtime, 'desktop-packages.json')) !== build.packageSet) {
    throw new Error('offline: runtime evidence mismatch')
  }
  const lock = lockSchema.parse(yaml.load(readFileSync(lockPath, 'utf8')))
  const version = readDesktopCorePackageSet(runtime).packages.find(record => record.name === '@deepseek-ai/dsh')!.version
  const { packages } = verifyDesktopCorePackageSet(runtime, version)
  function verifyLocal(key: string, integrity: string): void {
    if (!Object.hasOwn(lock.snapshots, key) || lock.packages[key]?.resolution.integrity !== integrity) {
      throw new Error('offline: inconsistent local lock record ' + key)
    }
  }
  for (const record of packages) verifyLocal(record.name + '@file:' + DESKTOP_PACKAGES_DIR + '/' + record.file, record.integrity)
  const addon = readFileSync(join(runtime, 'addon.tgz'))
  const native = 'sha512-' + createHash('sha512').update(addon).digest('base64')
  verifyLocal('@deepseek-ai/node-addon-system-darwin-arm64@file:addon.tgz', native)
  return { build, image, runtime, packages, native, snapshots: Object.keys(lock.snapshots).length }
}

function members(file: string, suffix = '') {
  const hashes = new Map<string, string>()
  list({ file, strict: true, sync: true, onReadEntry(entry) {
    if (!entry.path.endsWith(suffix)) return
    if (hashes.has(entry.path)) throw new Error('offline: duplicate tar member ' + entry.path)
    const hash = createHash('sha256')
    entry.on('data', chunk => hash.update(chunk))
    entry.on('end', () => { hashes.set(entry.path, hash.digest('hex')) })
  } })
  return hashes
}

/**
 * Read the original bytecode from the pinned interpreter without running Python.
 * @param downloads - Local checksum-addressed runtime archives.
 * @returns Expected Python cache paths and SHA-256 digests relative to dependencies.
 */
export function lockedBytecode(downloads: string): ReadonlyMap<string, string> {
  const digest = primary.targets['mac-arm64'].pythonSha256
  const archive = join(downloads, digest)
  if (sha256(archive) !== digest) throw new Error('offline: corrupt Python archive')
  return members(archive, '.pyc')
}

/**
 * Identify changed member contents without extracting any archive paths.
 * @param left - First package archive.
 * @param right - Second package archive.
 * @returns Added, missing or changed files. An empty list still permits archive metadata differences.
 */
export function changedMembers(left: string, right: string): string[] {
  const a = members(left)
  const b = members(right)
  return [...new Set([...a.keys(), ...b.keys()])].sort().filter(path => a.get(path) !== b.get(path))
}

function compareImages(a: ReturnType<typeof readBuild>, b: ReturnType<typeof readBuild>) {
  const output = execFileSync('/usr/bin/python3', ['-I', '-B', join(import.meta.dirname, 'dmg.py'), a.image, b.image],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const image = z.looseObject({ sha256: digest })
  const result = z.looseObject({ equal: z.boolean(), images: z.tuple([image, image]) }).parse(JSON.parse(output))
  if (result.images[0].sha256 !== a.build.digest || result.images[1].sha256 !== b.build.digest) {
    throw new Error('offline: image changed during comparison')
  }
  return { ...result, equal: result.equal && a.build.digest === b.build.digest }
}

/**
 * Check packages and locks, plus retained application payloads when present.
 * @param left - First retained package or release batch.
 * @param right - Independent second batch.
 * @param requireApplication - Require retained files when true. Supply locked bytecode for full application checks.
 * @param requireImage - Also compare original DMG bytes and diagnose UDIF differences.
 * @returns Comparison to persist before failing the gate.
 */
export function compareBuilds(
  left: string, right: string, requireApplication: boolean | ReadonlyMap<string, string> = false, requireImage = false,
) {
  if (requireImage && typeof requireApplication === 'boolean') throw new Error('offline: DMG comparison requires full application checks')
  if (realpathSync(left) === realpathSync(right)) throw new Error('offline: expected distinct batches')
  const a = readBuild(left)
  const b = readBuild(right)
  const fields = ['revision', 'sourceTree', 'version', 'node', 'pnpm', 'electron', 'materials', 'packageSet', 'runtimeLock'] as const
  const differences = fields.filter(field => a.build[field] !== b.build[field])
  const records = (batch: typeof a) => new Map(batch.packages.map(record => [record.name, record]))
  const first = records(a)
  const second = records(b)
  const changed = []
  for (const name of new Set([...first.keys(), ...second.keys()])) {
    const x = first.get(name)
    const y = second.get(name)
    if (x && y && isDeepStrictEqual(x, y)) continue
    const files = x && y
      ? changedMembers(join(a.runtime, DESKTOP_PACKAGES_DIR, x.file), join(b.runtime, DESKTOP_PACKAGES_DIR, y.file))
      : undefined
    changed.push({ name, left: x?.integrity, right: y?.integrity, files })
  }
  const nativeEqual = a.native === b.native
  const application = requireApplication || a.build.application || b.build.application
    ? compareApplications(
      { directory: left, asar: a.build.asar, fingerprint: a.build.application },
      { directory: right, asar: b.build.asar, fingerprint: b.build.application },
      typeof requireApplication === 'boolean' ? undefined : requireApplication,
    )
    : undefined
  const dmg = requireImage ? compareImages(a, b) : undefined
  const dependenciesEqual = differences.length === 0 && changed.length === 0 && nativeEqual
  return {
    equal: dependenciesEqual && application?.equal !== false && dmg?.equal !== false, dependenciesEqual, application, dmg,
    differences, changed, nativeEqual, packages: [first.size, second.size], snapshots: [a.snapshots, b.snapshots],
    asarEqual: a.build.asar === b.build.asar, builds: [a.build, b.build],
  }
}
