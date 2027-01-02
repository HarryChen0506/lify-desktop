/** The desktop plugin and source Portal communicate over separate ephemeral listeners. */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { expect, it, onTestFinished, vi } from 'vitest'
import { config as mockConfig, employees } from '../scripts/lify-mock/examples.ts'
import { startMockPortal } from '../scripts/lify-mock/portal.ts'
import { verifyLifyPolicy, lifyDevice } from '../src/lify-policy.ts'
import { installLifyAccount } from '../src/lify-account.ts'
import * as deviceLabel from '../src/lify-device-label.ts'
import { createLifyVault, type LifyRecovery, type LifyVault } from '../src/lify-vault.ts'
import { resolveLifyProfile } from '../src/lify-profile.ts'
import type { EnterpriseView } from '../src/welcome-api.ts'

function memoryVault(): LifyVault {
  let saved: LifyRecovery | undefined
  return {
    read: () => Promise.resolve(structuredClone(saved)),
    save(userId, refresh, policy) { saved = structuredClone({ userId, refresh, policy }); return Promise.resolve() },
    clear() { saved = undefined; return Promise.resolve() },
  }
}

async function fixture(vault = memoryVault(), locale: 'zh-CN' | 'en' = 'zh-CN') {
  const home = mkdtempSync(join(tmpdir(), 'lify-login-'))
  onTestFinished(() => { rmSync(home, { force: true, recursive: true }) })
  const portal = await startMockPortal({ LIFY_MOCK_AUTH: '1' })
  onTestFinished(() => portal.close())
  const env = { LIFY_ENV: 'dev', LIFY_MOCK_AUTH: '1', LIFY_MOCK_ORIGIN: portal.origin, LIFY_MOCK_PUBLIC_KEY: portal.verificationKey,
    LIFY_CONFIG: '/unused' }
  const profile = resolveLifyProfile(false, {}, env, home)
  expect(profile.root).toBe(join(home, '.lify-mock'))
  const history: EnterpriseView[] = []
  const opened: string[] = []
  const account = await installLifyAccount(profile, {
    locale, clientVersion: '1.2.3', vault,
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
    const next = await installLifyAccount(profile, { locale, vault, open: vi.fn(), changed: view => history.push(view) })
    onTestFinished(async () => { await next.dispose() })
    return next
  }
  return {
    ...account, controls: portal.controls, history, opened, begin, decide, home, env, profile, vault, login, restart,
    feedback: portal.feedback, usage: portal.usage, searches: portal.searches,
  }
}

it('reuses one browser attempt and verifies two employees without exposing credentials', async () => {
  const f = await fixture()
  const url = await f.begin()
  await f.enterprise('start')
  expect(f.opened).toHaveLength(1)
  await f.enterprise('reopen')
  expect(f.opened[1] === url).toBe(true)
  const callback = await f.decide(url, 'engineer')
  const response = await fetch(callback)
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
  const page = await response.text()
  expect(page).not.toContain(callback.searchParams.get('code')!)
  expect(page).not.toContain(callback.searchParams.get('state')!)
  const script = /<script>([\s\S]*?)<\/script>/.exec(page)?.[1]
  expect(script).toBeDefined()
  const hash = createHash('sha256').update(script!).digest('base64')
  expect(response.headers.get('content-security-policy')?.split('; ')).toContain(`script-src 'sha256-${hash}'`)
  expect(page).toContain('<html lang="zh-CN">')
  expect(page.match(/<(?:h1|p)>.*<\/\w+>/g)).toMatchInlineSnapshot(`
    [
      "<h1>返回 Lify 查看登录结果</h1>",
      "<p>现在可以关闭此标签页</p>",
    ]
  `)
  await vi.waitFor(() => { expect(f.history.at(-1)?.phase).toBe('signedIn') })
  await expect(fetch(callback)).rejects.toThrow()
  await f.enterprise('logout')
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

it('counts down from ten and catches up after a background tab resumes without repeating the close request', async () => {
  const f = await fixture()
  const page = await (await fetch(await f.decide(await f.begin(), 'engineer'))).text()
  const script = /<script>([\s\S]*?)<\/script>/.exec(page)![1]!
  const hint = { textContent: '' }
  const close = vi.fn()
  const document = new EventTarget()
  let now = 0
  const pending = new Set<() => void>()
  runInNewContext(script, {
    document: Object.assign(document, { querySelector: () => hint }),
    window: { close }, performance: { now: () => now },
    setTimeout(tick: () => void) { pending.add(tick); return tick },
    clearTimeout(tick: () => void) { pending.delete(tick) },
  })
  expect(hint.textContent).toBe('10 秒后将尝试关闭此标签页')
  now = 1000
  Array.from(pending)[0]!()
  expect(hint.textContent).toBe('9 秒后将尝试关闭此标签页')
  now = 9900
  document.dispatchEvent(new Event('visibilitychange'))
  expect(hint.textContent).toBe('1 秒后将尝试关闭此标签页')
  expect(close).not.toHaveBeenCalled()
  now = 10000
  Array.from(pending)[0]!()
  document.dispatchEvent(new Event('visibilitychange'))
  expect(close).toHaveBeenCalledOnce()
  expect(pending.size).toBe(0)
  expect(hint.textContent).toBe('请手动关闭此标签页')
})

it.each([
  ['cancel', { phase: 'idle' }],
  ['denied', { phase: 'error', reason: 'denied' }],
  ['full', { phase: 'error', reason: 'full' }],
] as const)('returns to the desktop after browser choice %s', async (choice, expected) => {
  const f = await fixture()
  const url = await f.begin()
  const page = await (await fetch(await f.decide(url, choice))).text()
  expect(page).not.toContain('<script')
  expect(page).toContain('<h1>返回 Lify 查看登录结果</h1>')
  expect(await f.enterprise('read')).toEqual(expected)
})

it('uses the welcome language and keeps request parameters out of the return page', async () => {
  const f = await fixture(memoryVault(), 'en')
  const callback = await f.decide(await f.begin(), 'cancel')
  callback.searchParams.set('error_description', '<script>unexpected()</script>')
  const page = await (await fetch(callback)).text()
  expect(page).toContain('<html lang="en">')
  expect(page).toContain('<h1>Check your sign‑in status in Lify</h1>')
  expect(page).toContain('<p>You can close this tab now.</p>')
  expect(page).not.toContain('unexpected')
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
  const response = await fetch(callback)
  await started.promise
  await f.enterprise('cancel')
  expect(await response.text()).not.toContain('<script')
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
  ['/client/config', 200, 'policy'],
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
  expect(await (await fetch(callback)).text()).not.toContain('<script')
  await vi.waitFor(() => { expect(f.history.at(-1)).toEqual({ phase: 'error', reason }) })
  expect(calls).toBe(1)
})

it('opens only the approved production HTTP authorization URL with a loopback callback', async () => {
  const f = await fixture()
  const portal = 'http://10.0.0.3:8082'
  const manifest = {
    environment: 'prod', appId: 'com.lify.desktop', portal, api: portal + '/api', issuer: portal,
    clientId: 'lify-desktop', audience: 'lify-api', revision: '1', allowPrivateHttp: true,
    verificationKey: f.profile.verificationKey!,
  } as const
  const open = vi.fn(async (_url: string) => {})
  const account = await installLifyAccount({ ...f.profile, manifest, portal, environment: 'prod', mock: false },
    { locale: 'zh-CN', vault: memoryVault(), open, changed: vi.fn() })
  onTestFinished(async () => { await account.dispose() })
  await account.enterprise('start')
  await vi.waitFor(() => { expect(open).toHaveBeenCalledOnce() })
  const url = new URL(open.mock.calls[0]![0])
  expect(url.origin).toBe(portal)
  expect(url.searchParams.get('client_id')).toBe('lify-desktop')
  expect(new URL(url.searchParams.get('redirect_uri')!).hostname).toBe('127.0.0.1')
})

it('rejects an unprotected production issuer without opening the browser', async () => {
  const f = await fixture()
  const open = vi.fn(async () => {})
  const account = await installLifyAccount({ ...f.profile, environment: 'prod', mock: false }, { locale: 'zh-CN', vault: memoryVault(), open, changed: vi.fn() })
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
    locale: 'zh-CN', vault: memoryVault(), open: () => Promise.reject(new Error('Browser unavailable')), changed,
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
  const local = vi.spyOn(deviceLabel, 'localDeviceLabel').mockResolvedValue({ name: 'MacBook Air · Apple M4', system: 'macOS 15.6.1' })
  onTestFinished(() => { local.mockRestore() })
  const activityBodies: string[] = []
  const originalFetch = globalThis.fetch
  const observedFetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input, options) => {
    if (typeof input === 'string' && input.endsWith('/auth/activity')) activityBodies.push(String(options?.body))
    return originalFetch(input, options)
  })
  onTestFinished(() => { observedFetch.mockRestore() })
  await f.login()
  for (const days of [29, 58, 87, 89]) {
    if (days === 89) local.mockRejectedValueOnce(new Error('Device description unavailable'))
    at(days)
    await f.activity()
    expect(await f.enterprise('read')).toMatchObject({ phase: 'signedIn' })
  }
  expect(activityBodies).toHaveLength(4)
  for (const body of activityBodies.slice(0, 3)) {
    expect(Object.fromEntries(new URLSearchParams(body))).toEqual({ deviceName: 'MacBook Air · Apple M4', deviceSystem: 'macOS 15.6.1' })
  }
  expect(activityBodies[3]).toBe('')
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

it('restores only local permissions until the original 24-hour deadline', async () => {
  const at = clock()
  const f = await fixture()
  await f.login()
  const first = await f.vault.read()
  expect(f.canUse('model')).toBe(true)
  f.controls.unavailable = true
  at(3 / 24)
  const next = await f.restart()
  expect(await next.enterprise('read')).toMatchObject({ phase: 'offline', until: first?.policy?.lease.data.expiresAt })
  expect((await f.vault.read())?.refresh === first?.refresh).toBe(true)
  for (const op of ['history', 'draft', 'settings'] as const) expect(next.canUse(op)).toBe(true)
  for (const op of ['model', 'agent', 'tool', 'mcp', 'extension'] as const) expect(next.canUse(op)).toBe(false)
  at(23 / 24)
  expect(next.canUse('history')).toBe(true)
  at(1)
  expect(next.canUse('history')).toBe(false)
  expect(await next.enterprise('read')).toEqual({ phase: 'locked', reason: 'expired' })
  f.controls.unavailable = false
  expect(await next.enterprise('reconnect')).toMatchObject({ phase: 'signedIn' })
})

it('locks a clock rollback across offline restarts and clears local recovery on logout', async () => {
  const at = clock()
  const f = await fixture()
  await f.login()
  f.controls.unavailable = true
  at(1 / 24)
  await f.recheck()
  expect(f.canUse('draft')).toBe(true)
  at(1 / 48)
  const next = await f.restart()
  expect(await next.enterprise('read')).toEqual({ phase: 'locked', reason: 'clock' })
  expect(next.canUse('settings')).toBe(false)
  await next.enterprise('logout')
  expect(await f.vault.read()).toBeUndefined()
})

it.each(['revoked', 'incompatible'] as const)('blocks offline reuse when the returning service reports %s', async (flag) => {
  const f = await fixture()
  await f.login()
  f.controls.unavailable = true
  await f.recheck()
  expect(f.canUse('history')).toBe(true)
  f.controls.unavailable = false
  f.controls[flag] = true
  expect(await f.enterprise('reconnect')).toEqual({ phase: 'error', reason: flag === 'revoked' ? 'denied' : flag })
  expect(await f.vault.read()).toBeUndefined()
  expect(f.canUse('history')).toBe(false)
})

it('accepts new signed display labels on upgrade but rejects same-version policy changes', async () => {
  const f = await fixture()
  const model = mockConfig.models[0]
  const label = model.providerName
  try {
    Reflect.deleteProperty(model, 'providerName')
    await f.login()
  } finally {
    Object.assign(model, { providerName: label })
  }
  const next = await f.restart()
  expect(await next.enterprise('read')).toMatchObject({ phase: 'signedIn' })
  expect(next.modelPolicy()?.models[0]?.providerName).toBe(label)
  f.controls.unavailable = true
  await next.recheck()
  f.controls.unavailable = false
  f.controls.noModels = true
  expect(await next.enterprise('reconnect')).toEqual({ phase: 'error', reason: 'policy' })
})

it('applies a newer signed configuration and rejects downgrades', async () => {
  const f = await fixture()
  await f.login()
  expect(f.controls.clientVersion).toBe('1.2.3')
  f.controls.version++
  f.controls.offlineHours = 0
  await f.recheck()
  expect((await f.vault.read())?.policy?.config.data.version).toBe(2)
  f.controls.unavailable = true
  await f.recheck()
  expect(await f.enterprise('read')).toEqual({ phase: 'locked', reason: 'unavailable' })
  f.controls.unavailable = false
  f.controls.version--
  expect(await f.enterprise('reconnect')).toEqual({ phase: 'error', reason: 'policy' })
})

it.each(['config', 'lease'] as const)('rejects a modified %s before offline recovery', async (part) => {
  const f = await fixture()
  await f.login()
  const saved = (await f.vault.read())!
  saved.policy![part].signature = 'A'.repeat(86)
  await f.vault.save(saved.userId, saved.refresh, saved.policy)
  f.controls.unavailable = true
  expect(await (await f.restart()).enterprise('read')).toEqual({ phase: 'error', reason: 'policy' })
  expect(await f.vault.read()).toBeUndefined()
})

it('never grants offline privileges to a temporary login', async () => {
  const f = await fixture()
  vi.spyOn(f.vault, 'save').mockRejectedValue(new Error('Unavailable'))
  await f.login()
  await f.enterprise('temporary')
  f.controls.unavailable = true
  await f.recheck()
  expect(await f.enterprise('read')).toEqual({ phase: 'locked', reason: 'unavailable' })
  expect(f.canUse('history')).toBe(false)
})

it('binds valid signatures to the issuer, environment, device, employee and challenge', async () => {
  const f = await fixture()
  await f.login()
  const record = (await f.vault.read())!.policy!
  const owner = {
    key: f.env.LIFY_MOCK_PUBLIC_KEY, issuer: f.env.LIFY_MOCK_ORIGIN,
    environment: 'dev', deviceId: lifyDevice(f.profile.userData), userId: 'mock-001',
  }
  expect(verifyLifyPolicy(record, owner).grant.name).toBe('林示例')
  for (const field of ['issuer', 'environment', 'deviceId', 'userId']) {
    expect(() => verifyLifyPolicy(record, { ...owner, [field]: 'other' })).toThrow()
  }
  expect(() => verifyLifyPolicy(record, owner, 'new-challenge')).toThrow()
})

it('locks the older cached policy when the new configuration cannot be downloaded', async () => {
  const f = await fixture()
  await f.login()
  f.controls.version++
  const request = globalThis.fetch
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (typeof input === 'string' && input.endsWith('/client/config')) return Promise.resolve(new Response(null, { status: 503 }))
    return request(input, init)
  })
  onTestFinished(() => { spy.mockRestore() })
  await f.recheck()
  expect(await f.enterprise('read')).toEqual({ phase: 'locked', reason: 'unavailable' })
  f.controls.unavailable = true
  expect(await (await f.restart()).enterprise('read')).toMatchObject({ phase: 'locked' })
})

it.each([[true, 5], [false, 15]] as const)('checks focused=%s after %i minutes without activity', async (focused, minutes) => {
  const f = await fixture()
  await f.login()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
  f.controls.revoked = true
  f.setForeground(focused)
  await vi.advanceTimersByTimeAsync(minutes * 60_000 - 1000)
  expect(f.history.at(-1)?.phase).toBe('signedIn')
  await vi.advanceTimersByTimeAsync(1000)
  vi.useRealTimers()
  await vi.waitFor(() => { expect(f.history.at(-1)).toEqual({ phase: 'error', reason: 'denied' }) })
})

it('keeps an expired grant locked after closing and setting the clock back', async () => {
  const at = clock()
  const f = await fixture()
  await f.login()
  f.controls.unavailable = true
  await f.recheck()
  at(1)
  expect(f.canUse('draft')).toBe(false)
  at(4 / 24)
  const next = await f.restart()
  expect(await next.enterprise('read')).toEqual({ phase: 'locked', reason: 'clock' })
  expect(next.canUse('history')).toBe(false)
})

it('keeps tickets, device credentials and employee IDs out of workspace replies', async () => {
  const f = await fixture()
  await f.login()
  const owner = f.workspaceOwner()!
  const window = new AbortController()
  const run = (action: unknown) => f.employee(action, window.signal, owner)
  expect(await run('summary')).toEqual({ summary: {
    name: '林示例', department: '研发部', manager: false, avatarUrl: employees.engineer.user.avatarUrl,
  } })
  expect(await run('admin')).toEqual({ error: 'denied' })
  expect(await run({ revoke: '../revoke' })).toEqual({ error: 'denied' })
  expect(f.opened).toHaveLength(1)
  expect(await run('profile')).toEqual({ ok: true })
  expect(new URL(f.opened.at(-1)!).pathname).toBe('/api/lify/portal/visit')
  const details = await run('details')
  expect(details).toMatchObject({ details: { employeeNo: 'E001', limit: 5 } })
  expect(details).not.toHaveProperty('details.avatarUrl')
  expect(JSON.stringify(details)).not.toMatch(/mock-001|userId|deviceId|ticket|token|refresh/i)
  expect(await f.employee('profile', window.signal, 'mock-002')).toEqual({ error: 'unavailable' })
  f.controls.unavailable = true
  expect(await run('others')).toEqual({ error: 'unconfirmed' })
  f.controls.unavailable = false
  expect(await run('details')).toEqual(details)
  window.abort()
  expect(await run('profile')).toEqual({ error: 'unavailable' })
  expect(f.opened).toHaveLength(2)
})

it('requires an online matching employee, current policy and assigned model for each grant', async () => {
  const f = await fixture()
  f.controls.search = true
  await f.login()
  const signal = new AbortController().signal
  expect(f.modelPolicy()?.searchURL).toBe(f.env.LIFY_MOCK_ORIGIN + '/searxng/search')
  expect(await f.issueModel('mock-002', 1, 'lify-internal', signal)).toBeUndefined()
  expect(await f.issueModel('mock-001', 1, 'missing', signal)).toBeUndefined()
  expect(await f.issueModel('mock-001', 1, 'lify-internal', signal)).toMatch(/^[\w-]{43}$/)
  f.controls.version++
  f.controls.noModels = true
  await f.recheck()
  expect(f.modelPolicy()).toMatchObject({ version: 2, defaultModel: null, models: [] })
  expect(await f.issueModel('mock-001', 1, 'lify-internal', signal)).toBeUndefined()
  expect(await f.issueModel('mock-001', 2, 'lify-internal', signal)).toBeUndefined()
  f.controls.unavailable = true
  await f.recheck()
  expect(f.modelPolicy()).toBeUndefined()
})

const localActions = {
  storage: async () => true,
  save: async () => false,
}
const draft = { body: 'private description', category: 'bug' }

it('exports only public metadata and check outcomes without sending feedback, queries or model calls', async () => {
  const f = await fixture()
  await f.login()
  const epoch = f.support.epoch()
  let output = ''
  const native = { ...localActions, async save(_signal: AbortSignal, data: string) { output = data; return true } }
  const run = (action: unknown) => f.support.run({ action, epoch }, native)
  expect(await run('export')).toEqual({ status: 'denied' })
  expect(await run(draft)).toEqual({ status: 'denied' })
  const result = await run('check')
  expect(result).toMatchObject({ report: { checks: { gateway: 'ok', search: 'missing' } } })
  expect(await run('export')).toEqual({ status: 'saved' })
  expect(output).not.toMatch(/127\.0|mock-001|林示例|token|ticket|refresh|user|device|path|private/i)
  const report: unknown = JSON.parse(output)
  expect(result).toEqual({ report, feedbackProtocol: 2 })
  expect(f.feedback).toHaveLength(0)
  expect(f.usage).toHaveLength(0)
  expect(f.searches()).toBe(0)
  expect(await run(draft)).toHaveProperty('receipt')
  expect(f.feedback[0]?.employee).toBe('mock-001')
  expect(f.feedback[0]?.submission.diagnostics).toEqual(JSON.parse(output))
  const media = [{ name: '录屏.mov', type: 'video/quicktime', base64: Buffer.from('recording bytes').toString('base64') }]
  expect(await run({ ...draft, media })).toHaveProperty('receipt')
  expect(f.feedback[1]?.submission.media).toEqual(media)
  await f.enterprise('logout')
  await fetch(await f.decide(await f.begin(), 'manager'))
  await vi.waitFor(() => { expect(f.workspaceOwner()).toBe('mock-002') })
  expect(await run(draft)).toEqual({ status: 'denied' })
  expect(await f.support.run({ epoch: f.support.epoch(), action: 'export' }, native)).toEqual({ status: 'denied' })
  expect(f.feedback).toHaveLength(2)
})

it('distinguishes disabled, failing and recovered services without a billable request', async () => {
  const f = await fixture()
  f.controls.search = true
  f.controls.noModels = true
  await f.login()
  const epoch = f.support.epoch()
  const check = () => f.support.run({ epoch, action: 'check' }, localActions)
  f.controls.failSearch = f.controls.failModel = true
  expect(await check()).toMatchObject({ report: { checks: { models: 'missing', gateway: 'failed', search: 'failed' } } })
  f.controls.failSearch = f.controls.failModel = false
  expect(await check()).toMatchObject({ report: { checks: { models: 'missing', gateway: 'ok', search: 'ok' } } })
  expect(await f.support.run({ epoch, action: 'export' }, localActions)).toEqual({ status: 'cancelled' })
  expect(f.usage).toHaveLength(0)
  expect(f.searches()).toBe(0)
})

it('rejects invalid submissions and refuses to replay an uncertain upload', async () => {
  const f = await fixture()
  await f.login()
  const run = (action: unknown) => f.support.run({ epoch: f.support.epoch(), action }, localActions)
  for (const extra of [
    { body: '  ' }, { category: 'unknown' }, { body: 'x'.repeat(4001) }, { requestId: 'secret' },
    { screenshot: 'legacy field' }, { media: [{ name: 'demo.mov', type: 'video/quicktime', base64: 'bad===' }] },
    { diagnostics: { log: 'private' } }, { userId: 'mock-002' },
  ]) expect(await run({ ...draft, ...extra })).toEqual({ status: 'invalid' })
  expect(await run(draft)).toEqual({ status: 'denied' })
  expect(await run('check')).toHaveProperty('report')
  expect(f.feedback).toHaveLength(0)
  f.controls.unavailable = true
  expect(await run(draft)).toEqual({ status: 'unconfirmed' })
  f.controls.unavailable = false
  expect(f.feedback).toHaveLength(0)
})

it('shares only synthetic employee, policy, model, device and support fields in the Portal handoff', async () => {
  const f = await fixture()
  const signal = new AbortController().signal
  async function sample() {
    const owner = f.workspaceOwner()
    const policy = f.modelPolicy()
    if (!owner || !policy) throw new Error('Missing simulated employee')
    const result = await f.employee('details', signal, owner)
    if (!('details' in result) || !result.details) throw new Error('Missing simulated devices')
    const { name, department, manager, departments, devices, limit } = result.details
    const { environment, version, offlineHours, foregroundMinutes, backgroundMinutes, models, defaultModel } = policy
    return {
      employee: { userId: owner, name, department, departments, manager },
      devices: { limit, active: devices.length, current: devices.filter(d => d.current).length },
      config: { environment, version, offlineHours, foregroundMinutes, backgroundMinutes, models, defaultModel },
    }
  }
  await f.login()
  const engineer = await sample()
  const epoch = f.support.epoch()
  const check = await f.support.run({ epoch, action: 'check' }, localActions)
  if (!('report' in check)) throw new Error('Missing simulated diagnostics')
  const action = { category: 'feature', body: 'Example feedback' }
  expect(await f.support.run({ epoch, action }, localActions)).toHaveProperty('receipt')
  const submission = f.feedback[0]?.submission
  expect(submission).toBeDefined()
  await f.enterprise('logout')
  await fetch(await f.decide(await f.begin(), 'manager'))
  await vi.waitFor(() => { expect(f.workspaceOwner()).toBe('mock-002') })
  const manager = await sample()
  const denied = await f.issueModel(manager.employee.userId, manager.config.version, 'lify-external', signal)
  expect(denied).toBeUndefined()
  const handoff = {
    engineer, manager, diagnostics: check.report.checks,
    feedback: { category: submission?.category, body: submission?.body, environment: submission?.client.environment },
  }
  await expect(JSON.stringify(handoff, null, 2) + '\n').toMatchFileSnapshot('./expected/lify-enterprise.json')
})
