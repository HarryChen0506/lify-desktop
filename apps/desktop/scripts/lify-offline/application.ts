/** Inspect retained macOS application files without launching the application or following framework links. */
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { DESKTOP_RUNTIME_FILE } from '../../src/runtime-tree.ts'
import { sha256 } from './inputs.ts'

const unpacked = 'Contents/Resources/app.asar.unpacked/'
const animator = 'node_modules/@deepseek-ai/dsh-cua-animations/native/bin/darwin-arm64/dsh-cua-animator'
const record = z.object({ platform: z.literal('darwin-arm64'), sha256: z.string() })
const descriptor = z.object({
  platform: z.literal('darwin'), arch: z.literal('arm64'),
  files: z.array(z.object({ path: z.string(), sha256: z.string(), bytes: z.number(), executable: z.boolean() })),
})

/**
 * Bind the unpacked helper and its adjacent build record to the prepared runtime descriptor.
 * @param root - Private evidence directory with Contents and the original descriptor.
 * @returns File fingerprints and the digest to save in the batch record.
 */
export function inspectApplication(root: string) {
  const files = new Map<string, string>()
  const directories = new Map<string, number>()
  function visit(path: string): void {
    const file = join(root, path)
    const stat = lstatSync(file)
    if (stat.isDirectory()) {
      directories.set(path, stat.mode & 0o7777)
      for (const name of readdirSync(file).sort()) visit(path + '/' + name)
    } else if (stat.isSymbolicLink()) {
      files.set(path, 'link:' + readlinkSync(file))
    } else {
      files.set(path, (stat.mode & 0o777).toString(8) + ':' + sha256(file))
    }
  }
  visit('Contents')
  visit(DESKTOP_RUNTIME_FILE)
  const prefix = unpacked + 'dsh/'
  for (const path of [prefix + animator, prefix + animator + '.json', 'Contents/Resources/app.asar', DESKTOP_RUNTIME_FILE]) {
    const entry = files.get(path)
    if (!entry || entry.startsWith('link:')) throw new Error('offline: missing regular application file ' + path)
  }
  const runtime = descriptor.parse(JSON.parse(readFileSync(join(root, DESKTOP_RUNTIME_FILE), 'utf8')))
  const binary = join(root, prefix, animator)
  const manifest = record.parse(JSON.parse(readFileSync(binary + '.json', 'utf8')))
  if (manifest.sha256 !== sha256(binary)) throw new Error('offline: animator checksum mismatch')
  for (const path of [animator, animator + '.json']) {
    const file = join(root, prefix, path)
    const entries = runtime.files.filter(entry => entry.path === path)
    const stat = lstatSync(file)
    const [entry] = entries
    if (entries.length !== 1 || !entry || entry.sha256 !== sha256(file) || entry.bytes !== stat.size
      || entry.executable !== Boolean(stat.mode & 0o111) || (path === animator && !entry.executable)) {
      throw new Error('offline: animator differs from runtime descriptor ' + path)
    }
  }
  return {
    files, directories, fingerprint: createHash('sha256').update(JSON.stringify([...files])).digest('hex'),
    asar: sha256(join(root, 'Contents/Resources/app.asar')), animator: manifest.sha256,
    temporaryPaths: /lify-offline-|dsh-cua-animator-[\w-]{6}\//u.test(readFileSync(binary).toString('latin1')),
  }
}

/**
 * Check retained files against the build before comparing the ASAR and unpacked payload.
 * @param left - First retained batch.
 * @param right - Independent second batch.
 * @param bytecode - When present, require unchanged Python caches and identical outer files and directories.
 * @returns Application comparison with outer bundle changes reported separately.
 */
export function compareApplications(
  left: { directory: string; asar: string; fingerprint: string | undefined },
  right: { directory: string; asar: string; fingerprint: string | undefined },
  bytecode?: ReadonlyMap<string, string>,
) {
  function checked(batch: typeof left) {
    if (!batch.fingerprint) throw new Error('offline: application comparison requires two retained application batches')
    const app = inspectApplication(join(batch.directory, 'application'))
    if (app.fingerprint !== batch.fingerprint || app.asar !== batch.asar) throw new Error('offline: modified application evidence')
    return app
  }
  const a = checked(left)
  const b = checked(right)
  const changes = [...new Set([...a.files.keys(), ...b.files.keys()])].filter(path => a.files.get(path) !== b.files.get(path))
  const payload = changes.filter(path => path === DESKTOP_RUNTIME_FILE || path.startsWith(unpacked))
  const outer = changes.filter(path => !payload.includes(path) && path !== 'Contents/Resources/app.asar')
  const directories = [...new Set([...a.directories.keys(), ...b.directories.keys()])]
    .filter(path => a.directories.get(path) !== b.directories.get(path))
  const prefix = 'Contents/Resources/runtime/primary-runtime/dependencies/'
  const cacheChanges = new Set<string>()
  if (bytecode) {
    for (const app of [a, b]) {
      for (const [path, digest] of bytecode) {
        const file = app.files.get(prefix + path)
        if (!file || file.startsWith('link:') || !file.endsWith(':' + digest)) cacheChanges.add(prefix + path)
      }
      for (const path of app.files.keys()) {
        if (path.startsWith(prefix) && path.endsWith('.pyc') && !bytecode.has(path.slice(prefix.length))) cacheChanges.add(path)
      }
    }
  }
  const temporaryPaths = a.temporaryPaths || b.temporaryPaths
  return {
    equal: a.asar === b.asar && !payload.length && !temporaryPaths
      && (!bytecode || (!outer.length && !directories.length && !cacheChanges.size)),
    directories, bytecode: bytecode && { expected: bytecode.size, changed: [...cacheChanges].sort() },
    animator: [a.animator, b.animator], temporaryPaths, payload, outer,
  }
}
