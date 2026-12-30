/** The desktop plugin and source Portal communicate over separate ephemeral listeners. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { startMockPortal } from '../scripts/lify-mock/portal.ts'
import { installLifyAccount } from '../src/lify-account.ts'
import { createLifyVault, type LifyVault } from '../src/lify-vault.ts'
import { resolveLifyProfile } from '../src/lify-profile.ts'
import type { EnterpriseView } from '../src/welcome-api.ts'

function memoryVault(): LifyVault {
  let saved: { userId: string; refresh: string } | undefined
  return {
    read: () => Promise.resolve(saved),
    save(userId, refresh) { saved = { userId, refresh }; return Promise.resolve() },
    clear() { saved = undefined; return Promise.resolve() },
  }
}

async function fixture(vault = memoryVault()) {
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
    vault,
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
  async function login() {
    await fetch(await decide(await begin(), 'engineer'))
    await vi.waitFor(() => { expect(['signedIn', 'consent']).toContain(history.at(-1)?.phase) })
  }
  async function restart() {
    await account.dispose()
    const next = await installLifyAccount(profile, { vault, open: vi.fn(), changed: view => history.push(view) })
    onTestFinished(async () => { await next.dispose() })
    return next
  }
  return { ...account, history, opened, begin, decide, home, env, profile, vault, login, restart }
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
        "phase": "saving",
      },
      {
        "department": "研发部",
        "name": "林示例",
        "phase": "signedIn",
      },
      {
        "phase": "ending",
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
        "phase": "saving",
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
  const account = await installLifyAccount({ ...f.profile, environment: 'prod', mock: false }, { vault: memoryVault(), open, changed: vi.fn() })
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
    vault: memoryVault(), open: () => Promise.reject(new Error('Browser unavailable')), changed,
  })
  onTestFinished(async () => { await account.dispose() })
  await account.enterprise('start')
  await vi.waitFor(() => { expect(changed).toHaveBeenLastCalledWith({ phase: 'error', reason: 'browser' }) })
})

const day = 86_400_000

function clock() {
  const start = Date.now()
  const now = vi.spyOn(Date, 'now').mockReturnValue(start)
  onTestFinished(() => { now.mockRestore() })
  return (days: number) => now.mockReturnValue(start + days * day)
}

it('rotates once on concurrent expiry and again on restart with the verified owner', async () => {
  const at = clock()
  const f = await fixture()
  await f.login()
  const first = await f.vault.read()
  expect(first?.userId).toBe('mock-001')
  const calls = vi.spyOn(globalThis, 'fetch')
  onTestFinished(() => { calls.mockRestore() })
  at(1)
  await Promise.all([f.ensureAccess(), f.ensureAccess(), f.ensureAccess()])
  expect(calls.mock.calls.filter(([url]) => typeof url === 'string' && url.endsWith('/auth/token'))).toHaveLength(1)
  const rotated = await f.vault.read()
  expect(rotated?.refresh !== first?.refresh).toBe(true)
  const next = await f.restart()
  expect(await next.enterprise('read')).toMatchObject({ phase: 'signedIn', name: '林示例' })
  expect((await f.vault.read())?.refresh !== rotated?.refresh).toBe(true)
  await next.enterprise('logout')
  expect(await f.vault.read()).toBeUndefined()
})

it('never submits an old refresh token again after a lost response', async () => {
  const at = clock()
  const f = await fixture()
  await f.login()
  const request = globalThis.fetch
  let sent = 0
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const res = await request(input, init)
    if (typeof input === 'string' && input.endsWith('/auth/token')) {
      sent++
      await res.body?.cancel()
      throw new Error('Response lost')
    }
    return res
  })
  onTestFinished(() => { spy.mockRestore() })
  at(1)
  await f.ensureAccess()
  expect(await f.enterprise('read')).toMatchObject({ phase: 'error' })
  expect(await f.vault.read()).toBeUndefined()
  expect(await (await f.restart()).enterprise('read')).toEqual({ phase: 'idle' })
  expect(sent).toBe(1)
})

it('does not extend the rolling deadline through background token rotation', async () => {
  const at = clock()
  const f = await fixture()
  await f.login()
  at(29)
  await f.ensureAccess()
  expect(await f.enterprise('read')).toMatchObject({ phase: 'signedIn' })
  at(30)
  await f.ensureAccess()
  expect(await f.enterprise('read')).toMatchObject({ phase: 'error', reason: 'invalid' })
  expect(await f.vault.read()).toBeUndefined()
})

it('extends the server deadline for online use but never beyond ninety days', async () => {
  const at = clock()
  const f = await fixture()
  await f.login()
  for (const days of [29, 58, 87, 89]) {
    at(days)
    await f.activity()
    expect(await f.enterprise('read')).toMatchObject({ phase: 'signedIn' })
  }
  at(90)
  await f.ensureAccess()
  expect(await f.enterprise('read')).toMatchObject({ phase: 'error', reason: 'invalid' })
})

it.each(['first', 'rotation'])('requires explicit temporary consent after %s storage failure', async (stage) => {
  const at = clock()
  const f = await fixture()
  if (stage === 'rotation') await f.login()
  const write = vi.spyOn(f.vault, 'save').mockRejectedValue(new Error('Locked'))
  if (stage === 'first') await f.login()
  else {
    at(1)
    await f.ensureAccess()
  }
  expect(await f.enterprise('read')).toEqual({ phase: 'consent' })
  expect(await f.vault.read()).toBeUndefined()
  expect(await f.enterprise('temporary')).toMatchObject({ phase: 'signedIn', temporary: true })
  at(2)
  await f.ensureAccess()
  expect(await f.enterprise('read')).toMatchObject({ phase: 'signedIn', temporary: true })
  expect(write).toHaveBeenCalledOnce()
  expect(await (await f.restart()).enterprise('read')).toEqual({ phase: 'idle' })
})

it('completes local sign-out when revocation cannot be confirmed', async () => {
  const f = await fixture()
  await f.login()
  const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unavailable'))
  onTestFinished(() => { spy.mockRestore() })
  expect(await f.enterprise('logout')).toEqual({ phase: 'error', reason: 'unconfirmed' })
  expect(await f.vault.read()).toBeUndefined()
  expect(await (await f.restart()).enterprise('read')).toEqual({ phase: 'idle' })
})

it('stores only encrypted recovery data and rejects a different issuer or deployment', async () => {
  const f = await fixture()
  let protectedValue = ''
  const provider = {
    isAsyncEncryptionAvailable: () => Promise.resolve(true),
    encryptStringAsync(value: string) {
      protectedValue = value
      return Promise.resolve(Buffer.from('opaque-test-envelope'))
    },
    decryptStringAsync: () => Promise.resolve({ result: protectedValue, shouldReEncrypt: false }),
  }
  const vault = createLifyVault(f.profile, provider)
  await vault.save('mock-001', 'example-refresh')
  expect(readFileSync(join(f.profile.userData, 'lify-session.bin'), 'utf8')).toBe('opaque-test-envelope')
  expect(await vault.read()).toEqual({ userId: 'mock-001', refresh: 'example-refresh' })
  expect(await createLifyVault({ ...f.profile, portal: 'http://127.0.0.1:1' }, provider).read()).toBeUndefined()
  for (const override of [{ mock: false }, { environment: 'test' as const }]) {
    await expect(createLifyVault({ ...f.profile, ...override }, provider).read()).rejects.toThrow()
  }
  await vault.clear()
  await expect(createLifyVault(f.profile, undefined).save('mock-001', 'example-refresh')).rejects.toThrow()
  expect(await vault.read()).toBeUndefined()
})

it('invalidates a token family on replay and ends desktop access on the next online action', async () => {
  const at = clock()
  const f = await fixture()
  await f.login()
  const old = await f.vault.read()
  if (!old) throw new Error('Missing recovery record')
  at(1)
  await f.ensureAccess()
  const replay = await fetch(f.env.LIFY_MOCK_ORIGIN + '/api/lify/auth/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: 'lify-desktop-dev', grant_type: 'refresh_token', refresh_token: old.refresh }),
  })
  expect(replay.status).toBe(400)
  await f.activity()
  expect(await f.enterprise('read')).toEqual({ phase: 'error', reason: 'denied' })
  expect(await f.vault.read()).toBeUndefined()
})

it('does not write delayed encryption output after the storage deadline', async () => {
  const f = await fixture()
  const pending = Promise.withResolvers<Buffer>()
  const vault = createLifyVault(f.profile, {
    isAsyncEncryptionAvailable: () => Promise.resolve(true),
    encryptStringAsync: () => pending.promise,
    decryptStringAsync: vi.fn(),
  })
  vi.useFakeTimers()
  try {
    const failed = expect(vault.save('mock-001', 'example-refresh')).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(15_001)
    await failed
    pending.resolve(Buffer.from('late'))
  } finally {
    vi.useRealTimers()
  }
  expect(await vault.read()).toBeUndefined()
})

it('never accepts another employee during session recovery', async () => {
  const f = await fixture()
  await f.login()
  const saved = await f.vault.read()
  if (!saved) throw new Error('Missing recovery record')
  await f.vault.save('mock-002', saved.refresh)
  const next = await f.restart()
  expect(await next.enterprise('read')).toEqual({ phase: 'error', reason: 'invalid' })
  expect(await f.vault.read()).toBeUndefined()
})

it('discards the pending identity when temporary access is declined', async () => {
  const f = await fixture()
  vi.spyOn(f.vault, 'save').mockRejectedValue(new Error('Unavailable'))
  await f.login()
  expect(await f.enterprise('read')).toEqual({ phase: 'consent' })
  expect(await f.enterprise('logout')).toEqual({ phase: 'idle' })
  expect(await f.enterprise('temporary')).toEqual({ phase: 'idle' })
  expect(await f.vault.read()).toBeUndefined()
})
