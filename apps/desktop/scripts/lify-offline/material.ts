/** Export original pnpm metadata and check the inventory before unpacking into a fresh cache. */
import { isDeepStrictEqual } from 'node:util'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { create, list, extract } from 'tar'
import yaml from 'js-yaml'
import { z } from 'zod'
import { sha256 } from './inputs.ts'

const archive = 'pnpm-metadata-v12.tar.gz'
const inventoryFile = 'dependency-inventory.json'
const registry = 'https%3A+registry.npmmirror.com'
const lockSchema = z.object({
  packages: z.record(z.string(), z.object({ resolution: z.object({ integrity: z.string().optional() }) })),
  importers: z.record(z.string(), z.unknown()),
})
const inventorySchema = z.object({
  lock: z.string(), files: z.record(z.string(), z.string()), packages: z.record(z.string(), z.string()),
})

/**
 * Inspect local metadata against the installed workspace lock.
 * @param lock - Repository pnpm lock path.
 * @param cache - Read-only pnpm cache root.
 * @returns Inventory and workspace directories for copying local dependencies.
 */
export function inspect(lock: string, cache: string) {
  const workspace = lockSchema.parse(yaml.load(readFileSync(lock, 'utf8')))
  const packages: Record<string, string> = {}
  const files: Record<string, string> = {}
  for (const [key, pkg] of Object.entries(workspace.packages)) {
    if (!pkg.resolution.integrity) continue
    packages[key] = pkg.resolution.integrity
    const name = key.slice(0, key.lastIndexOf('@'))
    if (!/^(?:@[\w.-]+\/)?[\w.-]+$/u.test(name)) throw new Error('offline: invalid registry package ' + name)
    for (const kind of ['metadata', 'metadata-full']) {
      const relative = ['v12', kind, registry, name + '.jsonl'].join('/')
      const file = join(cache, relative)
      if (!files[relative] && existsSync(file)) files[relative] = sha256(file)
    }
  }
  if (!Object.keys(files).length) throw new Error('offline: missing v12 registry metadata')
  return { inventory: { lock: sha256(lock), files, packages }, directories: Object.keys(workspace.importers) }
}

/**
 * Export only the original registry files referenced by the workspace.
 * @param directory - New material directory.
 * @param cache - Read-only metadata cache root.
 * @param inventory - Audit result.
 * @param source - Source revision and package manager.
 */
export function exportMaterial(directory: string, cache: string, inventory: z.infer<typeof inventorySchema>, source: string): void {
  mkdirSync(directory, { mode: 0o700 })
  create({ cwd: cache, file: join(directory, archive), sync: true, gzip: true, portable: true, noMtime: true },
    Object.keys(inventory.files).sort())
  writeFileSync(join(directory, inventoryFile), JSON.stringify(inventory, null, 2) + '\n')
  writeFileSync(join(directory, 'SOURCE.md'), `# Lify Test macOS ARM64\n\n${source}\n\nLocal pnpm v12 registry.npmmirror.com metadata. The separate package store supplies content. Workspace lock SHA-256 ${inventory.lock}.\n`)
  writeFileSync(join(directory, 'SHA256SUMS'), checksums(directory))
}

function checksums(directory: string): string {
  return [archive, inventoryFile, 'SOURCE.md'].map(file => sha256(join(directory, file)) + '  ' + file + '\n').join('')
}

/**
 * Validate the archive before extracting regular files into an exclusive directory.
 * @param directory - Export from the local audit.
 * @param lock - Current workspace lock.
 * @param destination - New private cache root.
 */
export function importMaterial(directory: string, lock: string, destination: string): void {
  if (readFileSync(join(directory, 'SHA256SUMS'), 'utf8') !== checksums(directory)) throw new Error('offline: SHA256SUMS mismatch')
  const inventory = inventorySchema.parse(JSON.parse(readFileSync(join(directory, inventoryFile), 'utf8')))
  if (inventory.lock !== sha256(lock)) throw new Error('offline: stale workspace lock')
  const file = join(directory, archive)
  const seen = new Set<string>()
  list({ file, sync: true, strict: true, onReadEntry(entry) {
    const parts = entry.path.split('/')
    const name = parts.slice(3).join('/')
    if (entry.type !== 'File' || seen.has(entry.path) || !Object.hasOwn(inventory.files, entry.path)
      || parts[0] !== 'v12' || !['metadata', 'metadata-full'].includes(parts[1] ?? '') || parts[2] !== registry
      || !/^(?:@[\w.-]+\/)?[\w.-]+\.jsonl$/u.test(name)) throw new Error('offline: unsafe metadata archive entry')
    seen.add(entry.path)
  } })
  if (!seen.size || seen.size !== Object.keys(inventory.files).length) throw new Error('offline: incomplete metadata')
  mkdirSync(destination, { mode: 0o700 })
  extract({ file, sync: true, strict: true, cwd: destination, noChmod: true, preserveOwner: false })
  for (const path of seen) {
    if (sha256(join(destination, path)) !== inventory.files[path]) throw new Error('offline: metadata mismatch ' + path)
  }
  if (!isDeepStrictEqual(inspect(lock, destination).inventory, inventory)) throw new Error('offline: unexpected metadata inventory')
}
