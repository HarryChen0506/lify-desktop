import { createHash } from 'node:crypto'
import { inspectApplication } from '../scripts/lify-offline/application.ts'
import { compareBuilds } from '../scripts/lify-offline/compare.ts'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { create } from 'tar'
import { afterEach, expect, it } from 'vitest'
import { accept } from '../scripts/lify-offline/accept.ts'
import { offlineStage, sha256, verifyOffice } from '../scripts/lify-offline/inputs.ts'
import { lockedReference } from '../scripts/lify-offline/lock.ts'
import { exportMaterial, importMaterial, inspect } from '../scripts/lify-offline/material.ts'

const roots: string[] = []
function temporary(): string {
  const root = mkdtempSync(join(tmpdir(), 'lify-offline-test-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('leaves ordinary packaging alone and scopes both offline stages to unsigned Test', () => {
  expect(offlineStage(undefined, 'prod', 'mac-x64', false)).toBeUndefined()
  for (const stage of ['package', 'prepare']) {
    expect(offlineStage(stage, 'test', 'mac-arm64', true)).toBe(stage)
    expect(() => offlineStage(stage, 'prod', 'mac-arm64', true)).toThrow(/Test/u)
    expect(() => offlineStage(stage, 'test', 'mac-arm64', false)).toThrow(/unsigned/u)
    expect(() => offlineStage(stage, 'test', 'mac-x64', true)).toThrow(/arm64/u)
  }
  expect(() => offlineStage('publish', 'test', 'mac-arm64', true)).toThrow()
})

it('keeps the importer peer reference and rejects missing, ambiguous and incompatible versions', () => {
  const version = '1.2.3(peer@2.0.0)'
  const dependencies = { example: { version } }
  expect(lockedReference('core', 'example', '^1', { dependencies })).toBe(version)
  expect(() => lockedReference('core', 'example', '^2', { dependencies })).toThrow(/incompatible/u)
  expect(() => lockedReference('core', 'example', '^1', {})).toThrow(/missing/u)
  expect(() => lockedReference('core', 'example', '^1', {
    dependencies, optionalDependencies: { example: { version: '1.2.4' } },
  })).toThrow(/ambiguous/u)
})

function fixture() {
  const root = temporary()
  const lock = join(root, 'pnpm-lock.yaml')
  const material = join(root, 'material')
  const relative = 'v12/metadata/https%3A+registry.npmmirror.com/@example/tool.jsonl'
  const path = join(root, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '{}\n')
  writeFileSync(lock, JSON.stringify({ importers: { '.': {} }, packages: {
    '@example/tool@1.0.0': { resolution: { integrity: 'sha512-example' } },
  } }))
  const { inventory } = inspect(lock, root)
  exportMaterial(material, root, inventory, 'fixture')
  return { root, lock, material, relative, destination: join(root, 'imported') }
}

it('imports original files once and binds the material to its source lock', () => {
  const { lock, material, destination, relative } = fixture()
  importMaterial(material, lock, destination)
  expect(readFileSync(join(destination, relative), 'utf8')).toBe('{}\n')
  expect(() => { importMaterial(material, lock, destination) }).toThrow(/EEXIST/u)
  writeFileSync(lock, '{}')
  expect(() => { importMaterial(material, lock, destination) }).toThrow(/stale/u)
})

it.each(['SOURCE.md', 'dependency-inventory.json', 'pnpm-metadata-v12.tar.gz'])('refuses changes to %s', (file) => {
  const { lock, material, destination } = fixture()
  writeFileSync(join(material, file), 'changed')
  expect(() => { importMaterial(material, lock, destination) }).toThrow(/SHA256SUMS/u)
})

it.each(['link', 'traversal', 'changed'])('rejects a repacked archive with %s', (kind) => {
  const { root, lock, material, destination, relative } = fixture()
  const file = join(material, 'pnpm-metadata-v12.tar.gz')
  const path = join(root, relative)
  rmSync(path)
  if (kind === 'link') symlinkSync(lock, path)
  else writeFileSync(path, 'changed')
  create({ file, cwd: root, gzip: true, sync: true, prefix: kind === 'traversal' ? '..' : '' }, [relative])
  const sums = join(material, 'SHA256SUMS')
  writeFileSync(sums, sha256(file) + readFileSync(sums, 'utf8').slice(64))
  expect(() => { importMaterial(material, lock, destination) }).toThrow(/unsafe|metadata mismatch/u)
})

it('requires the selected ARM64 Office payload and verifies its bytes', () => {
  const root = temporary()
  const kit = join(root, '@deepseek-ai/libreoffice-kit')
  const engine = kit + '-darwin-arm64'
  mkdirSync(kit, { recursive: true })
  mkdirSync(join(engine, 'bin'), { recursive: true })
  writeFileSync(join(kit, 'package.json'), JSON.stringify({ optionalDependencies: { '@deepseek-ai/libreoffice-kit-darwin-arm64': '1.0.0' } }))
  const file = join(engine, 'bin/dsoffice')
  writeFileSync(file, 'test')
  const files = { 'bin/dsoffice': sha256(file) }
  const manifest = (platform: string, version: string) => {
    writeFileSync(join(engine, 'prebuilds.json'), JSON.stringify({ platform, version, status: 'built', files }))
  }
  manifest('darwin-x64', '1.0.0')
  expect(() => verifyOffice(root)).toThrow()
  manifest('darwin-arm64', '1.0.1')
  expect(() => verifyOffice(root)).toThrow(/incompatible/u)
  manifest('darwin-arm64', '1.0.0')
  expect(verifyOffice(root)).toBe(1)
  writeFileSync(file, 'corrupt')
  expect(() => verifyOffice(root)).toThrow(/invalid Office file/u)
})

it('rejects a production image before mounting it', async () => {
  await expect(accept('Lify-1.0.0-mac-arm64.dmg', 'candidate', false)).rejects.toThrow(/Test DMG/u)
})

it('refuses corrupt or non-increasing Test images before mounting', async () => {
  const root = temporary()
  const name = 'Lify-Test-1.0.0-mac-arm64-unsigned.dmg'
  const image = join(root, name)
  writeFileSync(image, 'fixture')
  writeFileSync(image + '.sha256', sha256(image) + '  ' + name)
  await expect(accept(image, image, false)).rejects.toThrow(/newer version/u)
  writeFileSync(image, 'changed')
  await expect(accept(image, image, false)).rejects.toThrow(/equal/u)
})

function batch(content = 'original', sourceTree = 'source', native = 'native') {
  const root = temporary()
  const runtime = join(root, 'runtime')
  const archives = join(runtime, 'desktop-packages')
  mkdirSync(archives, { recursive: true })
  const integrity = (file: string) => 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64')
  const packages: Record<string, object> = {}
  const records = ['dsh', 'dsh-desktop-host'].map((id) => {
    const name = '@deepseek-ai/' + id
    const file = id + '.tgz'
    const path = join(archives, file)
    writeFileSync(join(root, 'client.js'), id === 'dsh' ? content : 'host')
    create({ cwd: root, file: path, sync: true, gzip: true, portable: true, noMtime: true }, ['client.js'])
    packages[name + '@file:desktop-packages/' + file] = { resolution: { integrity: integrity(path) } }
    return { name, version: '1.0.0', file, integrity: integrity(path), bytes: readFileSync(path).length }
  })
  const addon = join(runtime, 'addon.tgz')
  writeFileSync(addon, native)
  packages['@deepseek-ai/node-addon-system-darwin-arm64@file:addon.tgz'] = { resolution: { integrity: integrity(addon) } }
  const lock = join(runtime, 'pnpm-lock.yaml')
  const manifest = join(runtime, 'desktop-packages.json')
  writeFileSync(lock, JSON.stringify({ packages, snapshots: packages }))
  writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, packages: records }))
  const file = 'Lify-Test-1.0.0-mac-arm64-unsigned.dmg'
  const image = join(root, file)
  writeFileSync(image, 'image')
  writeFileSync(image + '.sha256', sha256(image) + '  ' + file)
  writeFileSync(join(root, 'build.json'), JSON.stringify({
    revision: 'commit', sourceTree, node: '26', pnpm: '11', electron: '44', version: '1.0.0', materials: '0'.repeat(64),
    packageSet: sha256(manifest), runtimeLock: sha256(lock), digest: sha256(image), asar: '1'.repeat(64),
  }))
  return root
}

it('requires distinct batches with matching source trees, native archives and exact runtime locks', () => {
  const first = batch()
  expect(() => compareBuilds(first, first)).toThrow(/distinct/u)
  expect(compareBuilds(first, batch()).equal).toBe(true)
  expect(compareBuilds(first, batch('original', 'changed')).equal).toBe(false)
  expect(compareBuilds(first, batch('original', 'source', 'changed'))).toMatchObject({ equal: false, nativeEqual: false })
  expect(compareBuilds(first, batch('changed'))).toMatchObject({
    equal: false, differences: ['packageSet', 'runtimeLock'], changed: [{ name: '@deepseek-ai/dsh', files: ['client.js'] }],
  })
})

it.each(['runtime/desktop-packages/dsh.tgz', 'runtime/addon.tgz', 'runtime/pnpm-lock.yaml', 'Lify-Test-1.0.0-mac-arm64-unsigned.dmg'])(
  'refuses modified evidence in %s', (path) => {
    const second = batch()
    writeFileSync(join(second, path), 'tampered')
    expect(() => compareBuilds(batch(), second)).toThrow(/integrity|inconsistent|mismatch/u)
  },
)

function retained(asar = 'asar', helper = 'helper', outer = 'plist', cache?: string) {
  const root = batch()
  const app = join(root, 'application')
  const resources = join(app, 'Contents/Resources')
  const unpacked = join(resources, 'app.asar.unpacked/dsh')
  const path = 'node_modules/@deepseek-ai/dsh-cua-animations/native/bin/darwin-arm64/dsh-cua-animator'
  const binary = join(unpacked, path)
  mkdirSync(dirname(binary), { recursive: true })
  writeFileSync(binary, helper, { mode: 0o755 })
  writeFileSync(binary + '.json', JSON.stringify({ platform: 'darwin-arm64', sha256: sha256(binary) }))
  const files = [path, path + '.json'].map(name => ({
    path: name, sha256: sha256(join(unpacked, name)), executable: name === path, bytes: readFileSync(join(unpacked, name)).length,
  }))
  writeFileSync(join(app, 'desktop-runtime.json'), JSON.stringify({ platform: 'darwin', arch: 'arm64', files }))
  writeFileSync(join(app, 'Contents/Info.plist'), outer)
  writeFileSync(join(resources, 'app.asar'), asar)
  if (cache !== undefined) {
    const file = join(resources, 'runtime/primary-runtime/dependencies/python/module.pyc')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, cache)
  }
  const build = join(root, 'build.json')
  const inspection = inspectApplication(app)
  writeFileSync(build, JSON.stringify({
    ...JSON.parse(readFileSync(build, 'utf8')), application: inspection.fingerprint, asar: inspection.asar,
  }))
  return { root, binary, app }
}

it.skipIf(process.platform === 'win32')('requires matching retained payloads and reports outer bundle differences separately', () => {
  const { root } = retained()
  expect(() => compareBuilds(batch(), batch(), true)).toThrow(/retained/u)
  expect(() => compareBuilds(root, batch())).toThrow(/retained/u)
  expect(compareBuilds(root, retained('asar', 'helper', 'other').root, true)).toMatchObject({
    equal: true, application: { outer: ['Contents/Info.plist'], payload: [] },
  })
  expect(compareBuilds(root, retained('other').root)).toMatchObject({ equal: false, asarEqual: false })
  expect(compareBuilds(root, retained('asar', 'other').root)).toMatchObject({ equal: false, asarEqual: true })
  const leak = () => retained('asar', '/tmp/dsh-cua-animator-abcdef/file').root
  expect(compareBuilds(leak(), leak())).toMatchObject({ equal: false, application: { temporaryPaths: true } })
})

it.skipIf(process.platform === 'win32')('rejects changed evidence even when the original build records match', () => {
  const { root, binary, app } = retained()
  const other = retained().root
  writeFileSync(join(app, 'Contents/Info.plist'), 'changed')
  expect(() => compareBuilds(root, other)).toThrow(/modified application/u)
  writeFileSync(binary, 'tampered')
  expect(() => compareBuilds(root, other)).toThrow(/animator checksum/u)
  writeFileSync(binary + '.json', JSON.stringify({ platform: 'darwin-arm64', sha256: sha256(binary) }))
  expect(() => compareBuilds(root, other)).toThrow(/runtime descriptor/u)
})

it.skipIf(process.platform === 'win32')('checks both applications against the locked interpreter even when caches match each other', () => {
  const locked = new Map([['python/module.pyc', createHash('sha256').update('original').digest('hex')]])
  const cached = (body = 'original') => retained('asar', 'helper', 'plist', body).root
  expect(compareBuilds(cached(), cached(), locked)).toMatchObject({
    equal: true, application: { bytecode: { expected: 1, changed: [] } },
  })
  expect(compareBuilds(cached(), cached(), new Map()).equal).toBe(false)
  expect(compareBuilds(cached('changed'), cached('changed'), locked).equal).toBe(false)
  expect(compareBuilds(retained().root, retained().root, locked).equal).toBe(false)
})

it.skipIf(process.platform === 'win32')('enforces outer files and directory presence only for full application comparisons', () => {
  const first = retained()
  const second = retained()
  const other = retained('asar', 'helper', 'other')
  expect(compareBuilds(first.root, other.root, new Map()).equal).toBe(false)
  expect(compareBuilds(first.root, other.root, true).equal).toBe(true)
  mkdirSync(join(second.app, 'Contents/extra'))
  expect(compareBuilds(first.root, second.root, new Map())).toMatchObject({
    equal: false, application: { directories: ['Contents/extra'] },
  })
})

it('requires the locked Python inventory before comparing disk images', () => {
  expect(() => compareBuilds(batch(), batch(), true, true)).toThrow(/full application/u)
})

it.skipIf(process.platform !== 'darwin')('rejects identical non-UDIF files even when the recorded digests match', () => {
  expect(() => compareBuilds(retained().root, retained().root, new Map(), true)).toThrow(/single-segment UDIF/u)
})
