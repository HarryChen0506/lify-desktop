/** Exercise real account storage under a disposable installation. */
import { conversation } from './lify-history-fixture.ts'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { resolveLifyProfile } from '../src/lify-profile.ts'
import { lifyWorkspace } from '../src/lify-workspace.ts'
import { localHistory } from './lify-history.ts'

function installation() {
  const home = mkdtempSync(join(tmpdir(), 'lify-owners-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const profile = resolveLifyProfile(false, {}, {
    LIFY_ENV: 'dev', LIFY_MOCK_AUTH: '1', LIFY_MOCK_ORIGIN: 'http://127.0.0.1:33001',
  }, home)
  mkdirSync(profile.root)
  return profile
}

it('separates real history, memory, credentials, preferences, extensions and projects across A → B → A', async () => {
  const profile = installation()
  const legacy = join(profile.root, 'harness-home')
  mkdirSync(legacy)
  writeFileSync(join(legacy, '.credentials.yaml'), 'legacy-example')
  vi.stubEnv('DEEPSEEK_API_KEY', 'example')
  vi.stubEnv('DSH_HOME', legacy)
  onTestFinished(() => { vi.unstubAllEnvs() })
  const a = lifyWorkspace(profile, 'employee-a')
  expect(a.environment.DEEPSEEK_API_KEY).toBeUndefined()
  expect(a.environment.DSH_HOME).toBe(a.home)
  expect(a.environment.LIFY_PORTAL).toBe(profile.portal)
  expect(a.environment.LIFY_ENV).toBe(profile.environment)
  expect(a.environment.LIFY_MOCK_AUTH).toBeUndefined()
  expect(existsSync(join(a.home, '.credentials.yaml'))).toBe(false)
  await conversation(a.home)
  const history = (home: string) => localHistory(home, new AbortController().signal)
  const files = ['.credentials.yaml', 'memory', 'plugins', 'skills', 'mcp', 'settings', 'shortcuts', 'model']
  for (const name of files) writeFileSync(join(a.home, name), name)
  const b = lifyWorkspace(profile, 'employee-b')
  expect(await history(b.home)).toEqual([])
  expect(b.partition).not.toBe(a.partition)
  for (const name of ['HOME', 'DSH_HOME', 'DSH_AGENTS_HOME', 'DSH_DESKTOP_USER_DATA_DIR']) {
    expect(a.environment[name]).not.toBe(b.environment[name])
  }
  for (const name of files) expect(existsSync(join(b.home, name))).toBe(false)
  const again = lifyWorkspace(profile, 'employee-a')
  expect(again.partition).toBe(a.partition)
  expect(await history(again.home)).toEqual([{ createdAt: 1, messages: [{ user: true, text: 'Mock employee A' }] }])
  for (const name of files) expect(readFileSync(join(again.home, name), 'utf8')).toBe(name)
  const project = join(again.documents, 'employee.txt')
  writeFileSync(project, 'keep')
  writeFileSync(join(b.home, 'memory'), 'other')
  await again.remove()
  expect(existsSync(a.root)).toBe(false)
  expect(readFileSync(project, 'utf8')).toBe('keep')
  expect(readFileSync(join(b.home, 'memory'), 'utf8')).toBe('other')
  expect(readFileSync(join(legacy, '.credentials.yaml'), 'utf8')).toBe('legacy-example')
  const fresh = lifyWorkspace(profile, 'employee-a')
  expect(fresh.partition).not.toBe(again.partition)
  await expect(again.remove()).rejects.toThrow()
  expect(existsSync(fresh.home)).toBe(true)
})

it('binds opaque paths to issuer, deployment, mock mode and exact id', () => {
  const profile = installation()
  const account = '../../outside'
  const a = lifyWorkspace(profile, account)
  expect(a.root).toMatch(/[a-f0-9]{64}$/)
  for (const other of [{ mock: false }, { environment: 'test' as const }, { portal: 'https://example.invalid' }]) {
    expect(lifyWorkspace({ ...profile, ...other }, account).root).not.toBe(a.root)
  }
  expect(lifyWorkspace(profile, account.toUpperCase()).root).not.toBe(a.root)
})

it.skipIf(process.platform === 'win32')('refuses replaced workspace paths before opening or deleting another owner', async () => {
  const profile = installation()
  const a = lifyWorkspace(profile, 'a')
  const b = lifyWorkspace(profile, 'b')
  renameSync(a.root, a.root + '-old')
  symlinkSync(b.root, a.root, 'dir')
  expect(() => lifyWorkspace(profile, 'a')).toThrow()
  await expect(a.remove()).rejects.toThrow()
  expect(existsSync(b.home)).toBe(true)
})
