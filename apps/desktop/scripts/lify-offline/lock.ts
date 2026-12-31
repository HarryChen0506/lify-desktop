/** Project the checked-in pnpm importer edges onto the actual Desktop tarballs. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import yaml from 'js-yaml'
import { satisfies } from 'semver'
import { z } from 'zod'
import { acceptsNpmPlatform } from '../../../../scripts/npm-platform.ts'
import { desktopCorePackageSpec, DESKTOP_PACKAGES_DIR, type DesktopCorePackageSet } from '../../src/core-package-set.ts'
import type { PreparedRuntimePatches } from '../prepare-runtime-patches.ts'

const root = resolve(import.meta.dirname, '../../../..')
const strings = z.record(z.string(), z.string())
const edge = z.object({ version: z.string() })
const importer = z.object({
  dependencies: z.record(z.string(), edge).optional(),
  optionalDependencies: z.record(z.string(), edge).optional(),
})
const snapshot = z.looseObject({ dependencies: strings.optional(), optionalDependencies: strings.optional() })
const manifest = z.object({
  name: z.string(), version: z.string(), dependencies: strings.optional(), optionalDependencies: strings.optional(),
  peerDependencies: strings.optional(), peerDependenciesMeta: z.record(z.string(), z.unknown()).optional(),
  engines: strings.optional(), bin: z.unknown().optional(), os: z.array(z.string()).optional(), cpu: z.array(z.string()).optional(),
})
const workspaceLock = z.object({
  lockfileVersion: z.literal('9.0'),
  importers: z.record(z.string(), importer),
  packages: z.record(z.string(), z.looseObject({ resolution: z.looseObject({ integrity: z.string().optional() }) })),
  snapshots: z.record(z.string(), snapshot),
})

function packed(file: string) {
  return manifest.parse(JSON.parse(execFileSync('tar', ['-xOzf', file, 'package/package.json'], { encoding: 'utf8' })))
}

/**
 * Retain the exact peer-qualified version selected by the consuming workspace.
 * @param owner - Published name of the consumer.
 * @param name - External dependency name.
 * @param range - Range in the packed manifest.
 * @param source - Consumer's workspace lock entry.
 * @returns Frozen reference including any patch and peer qualifiers.
 */
export function lockedReference(owner: string, name: string, range: string, source: z.infer<typeof importer>): string {
  const refs = new Set([source.dependencies?.[name]?.version, source.optionalDependencies?.[name]?.version].filter(Boolean))
  const [ref] = refs
  if (refs.size !== 1 || !ref || !satisfies(ref.split('(')[0]!, range)) {
    throw new Error(`offline: missing, ambiguous or incompatible lock edge ${owner} -> ${name}@${range}`)
  }
  return ref
}

/**
 * Write the build-only lock before pnpm performs its frozen policy check.
 * @param project - Temporary project with verified core archives and staged patches.
 * @param set - Core records verified by the runtime project creator.
 * @param patches - Selected runtime patches with verified hashes.
 * @param cache - Isolated inputs and evidence for this build.
 */
export function prepareOfflineLock(project: string, set: DesktopCorePackageSet, patches: PreparedRuntimePatches, cache: string): void {
  const lock = workspaceLock.parse(yaml.load(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')))
  const directories = new Map<string, string>()
  const owners = new Map<string, z.infer<typeof importer>>()
  for (const [dir, entry] of Object.entries(lock.importers)) {
    const { name } = z.object({ name: z.string() }).parse(JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')))
    if (owners.has(name)) throw new Error('offline: duplicate importer ' + name)
    directories.set(name, dir)
    owners.set(name, entry)
  }
  const packages: Record<string, object> = {}
  const snapshots: Record<string, z.infer<typeof snapshot>> = {}
  const dependencies: Record<string, { specifier: string; version: string }> = {}
  const core = new Map(set.packages.map(record => [record.name, record]))
  function visit(key: string): void {
    if (snapshots[key]) return
    const id = key.split('(')[0]!
    const pkg = lock.packages[id]
    const item = lock.snapshots[key]
    if (!item || !pkg?.resolution.integrity?.startsWith('sha512-')) throw new Error('offline: missing snapshot or integrity ' + key)
    packages[id] = pkg
    snapshots[key] = item
    for (const [name, ref] of Object.entries({ ...item.dependencies, ...item.optionalDependencies })) {
      const child = name + '@' + ref
      visit(lock.snapshots[child] ? child : ref)
    }
  }
  const addon = join(cache, 'addon.tgz')
  const native = packed(addon)
  if (native.name !== '@deepseek-ai/node-addon-system-darwin-arm64' || native.os?.[0] !== 'darwin' || native.cpu?.[0] !== 'arm64') {
    throw new Error('offline: unexpected native package')
  }
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(addon)).digest('base64')
  copyFileSync(addon, join(project, 'addon.tgz'))
  for (const record of set.packages) {
    const item = packed(join(project, DESKTOP_PACKAGES_DIR, record.file))
    const owner = owners.get(record.name)
    if (!owner || item.name !== record.name || item.version !== record.version) throw new Error('offline: invalid core ' + record.name)
    const tarball = desktopCorePackageSpec(record).replace('file:./', 'file:')
    const id = record.name + '@' + tarball
    dependencies[record.name] = { specifier: tarball, version: tarball }
    packages[id] = {
      resolution: { integrity: record.integrity, tarball }, version: record.version,
      peerDependencies: item.peerDependencies, peerDependenciesMeta: item.peerDependenciesMeta,
      engines: item.engines, os: item.os, cpu: item.cpu, hasBin: item.bin ? true : undefined,
    }
    const target: z.infer<typeof snapshot> = {}
    snapshots[id] = target
    for (const section of ['dependencies', 'optionalDependencies'] as const) {
      const refs: Record<string, string> = {}
      for (const [name, range] of Object.entries(item[section] ?? {})) {
        const local = core.get(name)
        if (local) {
          refs[name] = desktopCorePackageSpec(local).replace('file:./', 'file:')
        } else if (name === native.name && satisfies(native.version, range)) {
          refs[name] = 'file:addon.tgz'
          packages[name + '@file:addon.tgz'] = { resolution: { integrity, tarball: refs[name] }, version: native.version, os: native.os, cpu: native.cpu }
          snapshots[name + '@file:addon.tgz'] = { optional: true }
        } else if (section === 'optionalDependencies' && owners.has(name)) {
          const foreign = manifest.parse(JSON.parse(readFileSync(join(root, directories.get(name)!, 'package.json'), 'utf8')))
          if (acceptsNpmPlatform(foreign.os, 'darwin') && acceptsNpmPlatform(foreign.cpu, 'arm64')) {
            throw new Error('offline: missing local target package ' + name)
          }
        } else {
          const ref = lockedReference(record.name, name, range, owner)
          visit(name + '@' + ref)
          refs[name] = ref
        }
      }
      if (Object.keys(refs).length) target[section] = refs
    }
  }
  const config = join(project, 'pnpm-workspace.yaml')
  const runtime = z.looseObject({ overrides: strings }).parse(yaml.load(readFileSync(config, 'utf8')))
  const policy = z.object({ minimumReleaseAgeExclude: z.array(z.string()).default([]) })
    .parse(yaml.load(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')))
  const minimumReleaseAgeExclude = policy.minimumReleaseAgeExclude.filter(key => Object.hasOwn(packages, key))
  writeFileSync(config, yaml.dump({ ...runtime, minimumReleaseAgeExclude }))
  writeFileSync(join(project, 'pnpm-lock.yaml'), yaml.dump({
    lockfileVersion: lock.lockfileVersion, settings: { autoInstallPeers: false, excludeLinksFromLockfile: false },
    overrides: runtime.overrides, patchedDependencies: Object.fromEntries(patches.patches.map(p => [p.spec, p.hash])),
    importers: { '.': { dependencies } }, packages, snapshots,
  }, { noRefs: true, lineWidth: -1 }))
}
