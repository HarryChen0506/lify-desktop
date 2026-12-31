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
  expect(() => importMaterial(material, lock, destination)).toThrow(/EEXIST/u)
  writeFileSync(lock, '{}')
  expect(() => importMaterial(material, lock, destination)).toThrow(/stale/u)
})

it.each(['SOURCE.md', 'dependency-inventory.json', 'pnpm-metadata-v12.tar.gz'])('refuses changes to %s', (file) => {
  const { lock, material, destination } = fixture()
  writeFileSync(join(material, file), 'changed')
  expect(() => importMaterial(material, lock, destination)).toThrow(/SHA256SUMS/u)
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
  expect(() => importMaterial(material, lock, destination)).toThrow(/unsafe|metadata mismatch/u)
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
  const manifest = (platform: string, version: string) => writeFileSync(join(engine, 'prebuilds.json'),
    JSON.stringify({ platform, version, status: 'built', files }))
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
