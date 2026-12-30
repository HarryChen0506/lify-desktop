/** The desktop plugin and source Portal communicate over separate ephemeral listeners. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { startMockPortal } from '../scripts/lify-mock/portal.ts'
import { installLifyAccount } from '../src/lify-account.ts'
import { resolveLifyProfile } from '../src/lify-profile.ts'
import type { EnterpriseView } from '../src/welcome-api.ts'

async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'lify-login-'))
  onTestFinished(() => { rmSync(home, { force: true, recursive: true }) })
  const portal = await startMockPortal({ LIFY_MOCK_AUTH: '1' })
  onTestFinished(() => portal.close())
  const env = { LIFY_ENV: 'dev', LIFY_MOCK_AUTH: '1', LIFY_MOCK_ORIGIN: portal.origin, LIFY_CONFIG: '/unused' }
  const profile = resolveLifyProfile(false, {}, env, home)
  expect(profile.root).toBe(join(home, '.lify-mock'))
  const history: EnterpriseView[] = []
  const opened: string[] = []
  const account = await installLifyAccount(profile, {
    async open(url) { opened.push(url) },
    changed(view) { history.push(view) },
  })
  onTestFinished(async () => { await account.dispose() })
  async function begin() {
    const count = opened.length
    await account.enterprise('start')
    await vi.waitFor(() => { expect(opened.length).toBe(count + 1) })
    const url = opened.at(-1)!
    expect(new URL(url).origin).toBe(portal.origin)
    return url
  }
  async function decide(url: string, choice: string) {
    const response = await fetch(url, {
      method: 'POST', redirect: 'manual', body: new URLSearchParams({ choice }), headers: { Origin: portal.origin },
    })
    expect(response.status).toBe(303)
    return new URL(response.headers.get('location') ?? '')
  }
  return { ...account, history, opened, begin, decide, home, env, profile }
}

it('reuses one browser attempt and verifies two employees without exposing credentials', async () => {
  const f = await fixture()
  const url = await f.begin()
  await f.enterprise('start')
  expect(f.opened).toHaveLength(1)
  await f.enterprise('reopen')
  expect(f.opened[1] === url).toBe(true)
  const callback = await f.decide(url, 'engineer')
  expect((await fetch(callback)).status).toBe(200)
  await vi.waitFor(() => { expect(f.history.at(-1)?.phase).toBe('signedIn') })
  await expect(fetch(callback)).rejects.toThrow()
  await f.enterprise('switch')
  const next = await f.begin()
  expect(next === url).toBe(false)
  await fetch(await f.decide(next, 'manager'))
  await vi.waitFor(() => { expect(f.history.at(-1)?.phase).toBe('signedIn') })
  expect(f.history).toMatchInlineSnapshot(`
    [
      {
        "phase": "opening",
      },
      {
        "phase": "waiting",
      },
      {
        "phase": "checking",
      },
      {
        "department": "研发部",
        "name": "林示例",
        "phase": "signedIn",
      },
      {
        "phase": "idle",
      },
      {
        "phase": "opening",
      },
      {
        "phase": "waiting",
      },
      {
        "phase": "checking",
      },
      {
        "department": "项目组",
        "name": "陈示例",
        "phase": "signedIn",
      },
    ]
  `)
})

it.each([
  ['cancel', { phase: 'idle' }],
  ['denied', { phase: 'error', reason: 'denied' }],
  ['full', { phase: 'error', reason: 'full' }],
] as const)('returns to the desktop after browser choice %s', async (choice, expected) => {
  const f = await fixture()
  const url = await f.begin()
  await fetch(await f.decide(url, choice))
  expect(await f.enterprise('read')).toEqual(expected)
})

it('closes the listener on cancellation and ignores a callback from a replaced attempt', async () => {
  const f = await fixture()
  const url = await f.begin()
  await f.enterprise('cancel')
  const late = await f.decide(url, 'engineer')
  await expect(fetch(late)).rejects.toThrow()
  await f.begin()
  expect(await f.enterprise('read')).toEqual({ phase: 'waiting' })
})

it('does not restore a cancelled identity when a delayed exchange completes', async () => {
  const f = await fixture()
  const callback = await f.decide(await f.begin(), 'engineer')
  const pending = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<boolean>()
  const request = globalThis.fetch
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (typeof input === 'string' && input.endsWith('/auth/token')) {
      started.resolve(true)
      return pending.promise
    }
    return request(input, init)
  })
  onTestFinished(() => { spy.mockRestore() })
  await fetch(callback)
  await started.promise
  await f.enterprise('cancel')
  pending.resolve(Response.json({ access_token: 'unused', refresh_token: 'unused', expires_in: 7200, token_type: 'Bearer' }))
  await new Promise(resolve => setImmediate(resolve))
  expect(await f.enterprise('read')).toEqual({ phase: 'idle' })
  expect(spy).toHaveBeenCalledTimes(2)
})

it('does not extend the original five-minute deadline when reopening the browser', async () => {
  const f = await fixture()
  const now = vi.spyOn(Date, 'now').mockReturnValue(5000)
  onTestFinished(() => { now.mockRestore() })
  const url = await f.begin()
  now.mockReturnValue(304_999)
  await f.enterprise('reopen')
  now.mockReturnValue(305_000)
  expect(await f.enterprise('reopen')).toEqual({ phase: 'error', reason: 'timeout' })
  await expect(fetch(await f.decide(url, 'manager'))).rejects.toThrow()
})

it('rejects mock overrides in packages, test, and non-loopback source launches', async () => {
  const f = await fixture()
  expect(() => resolveLifyProfile(true, {}, f.env, f.home)).toThrow('unset')
  for (const override of [{ LIFY_ENV: 'test' }, { LIFY_MOCK_ORIGIN: 'http://example.invalid:1234' }]) {
    expect(() => resolveLifyProfile(false, {}, { ...f.env, ...override }, f.home)).toThrow('unset')
  }
})

it('stops listening when the account plugin is disposed', async () => {
  const f = await fixture()
  const callback = await f.decide(await f.begin(), 'engineer')
  await f.dispose()
  await expect(fetch(callback)).rejects.toThrow()
  expect(f.history.some(view => view.phase === 'checking')).toBe(false)
})

it.each([
  ['/auth/token', 400, 'invalid'],
  ['/auth/token', 503, 'network'],
  ['/auth/me', 403, 'denied'],
  ['/client/config', 200, 'invalid'],
] as const)('does not accept a rejected or cross-environment response from %s (%i)', async (path, status, reason) => {
  const f = await fixture()
  const callback = await f.decide(await f.begin(), 'manager')
  const request = globalThis.fetch
  let calls = 0
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (typeof input === 'string' && input.endsWith(path)) {
      calls++
      return Promise.resolve(Response.json({ ok: true, data: { environment: 'test', version: 1 } }, { status }))
    }
    return request(input, init)
  })
  onTestFinished(() => { spy.mockRestore() })
  await fetch(callback)
  await vi.waitFor(() => { expect(f.history.at(-1)).toEqual({ phase: 'error', reason }) })
  expect(calls).toBe(1)
})

it('rejects an unprotected production issuer without opening the browser', async () => {
  const f = await fixture()
  const open = vi.fn(async () => {})
  const account = await installLifyAccount({ ...f.profile, environment: 'prod', mock: false }, { open, changed: vi.fn() })
  onTestFinished(async () => { await account.dispose() })
  expect(await account.enterprise('start')).toEqual({ phase: 'error', reason: 'configuration' })
  expect(open).not.toHaveBeenCalled()
})

it('ends an attempt on a mismatched state and allows a fresh authorization', async () => {
  const f = await fixture()
  const callback = await f.decide(await f.begin(), 'engineer')
  callback.searchParams.set('state', 'stale')
  expect((await fetch(callback)).status).toBe(400)
  expect(await f.enterprise('read')).toEqual({ phase: 'error', reason: 'invalid' })
  expect(f.history.some(view => view.phase === 'checking')).toBe(false)
  await f.begin()
  expect(await f.enterprise('read')).toEqual({ phase: 'waiting' })
})

it('reports an unavailable system browser and removes the pending attempt', async () => {
  const f = await fixture()
  const changed = vi.fn()
  const account = await installLifyAccount(f.profile, {
    open: () => Promise.reject(new Error('Browser unavailable')), changed,
  })
  onTestFinished(async () => { await account.dispose() })
  await account.enterprise('start')
  await vi.waitFor(() => { expect(changed).toHaveBeenLastCalledWith({ phase: 'error', reason: 'browser' }) })
})
