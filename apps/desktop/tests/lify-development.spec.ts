/** Source launches select independent profiles without modifying previous data. */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { resolveLifyDevelopment } from '../scripts/lify-development.ts'

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'lify-home-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  return home
}

it('uses distinct dev and test roots without creating them during validation', () => {
  const home = fixture()
  expect(resolveLifyDevelopment(undefined, home)).toEqual({ environment: 'dev', root: join(home, '.lify-dev'), legacy: false })
  expect(resolveLifyDevelopment('test', home).root).toBe(join(home, '.lify-test'))
  expect(readdirSync(home)).toEqual([])
})

it.each(['prod', '', 'TEST', '../dev'])('rejects source environment %j', (value) => {
  expect(() => resolveLifyDevelopment(value, fixture())).toThrow('LIFY_ENV')
})

it('retains old development state and refuses to merge two profiles', () => {
  const home = fixture()
  const previous = join(home, '.lify-desktop-dev')
  mkdirSync(join(previous, 'harness-home'), { recursive: true })
  writeFileSync(join(previous, 'harness-home', 'history'), 'original')
  expect(resolveLifyDevelopment('dev', home)).toEqual({ environment: 'dev', root: previous, legacy: true })
  mkdirSync(join(home, '.lify-dev'))
  expect(() => resolveLifyDevelopment('dev', home)).toThrow('Back up both')
  expect(resolveLifyDevelopment('test', home).root).toBe(join(home, '.lify-test'))
  expect(readFileSync(join(previous, 'harness-home', 'history'), 'utf8')).toBe('original')
})

it('stops when the selected data root is a file', () => {
  const home = fixture()
  writeFileSync(join(home, '.lify-test'), 'unrelated')
  expect(() => resolveLifyDevelopment('test', home)).toThrow('expected a local directory')
})

it('retains settings and history across a manual migration and rollback', () => {
  const home = fixture()
  const previous = join(home, '.lify-desktop-dev')
  const current = join(home, '.lify-dev')
  mkdirSync(join(previous, 'harness-home'), { recursive: true })
  mkdirSync(join(previous, 'electron-user-data'))
  writeFileSync(join(previous, 'harness-home', 'history'), 'session')
  writeFileSync(join(previous, 'electron-user-data', 'settings.json'), '{}')
  for (const [from, to] of [[previous, current], [current, previous]] as const) {
    renameSync(from, to)
    const { root } = resolveLifyDevelopment('dev', home)
    expect(root).toBe(to)
    expect(readFileSync(join(root, 'harness-home', 'history'), 'utf8')).toBe('session')
    expect(readFileSync(join(root, 'electron-user-data', 'settings.json'), 'utf8')).toBe('{}')
  }
})

it('leaves an unrelated directory untouched', () => {
  const home = fixture()
  const root = join(home, '.lify-test')
  mkdirSync(root)
  writeFileSync(join(root, 'unrelated'), 'private')
  expect(() => resolveLifyDevelopment('test', home)).toThrow('ownership')
  expect(readdirSync(root)).toEqual(['unrelated'])
})
