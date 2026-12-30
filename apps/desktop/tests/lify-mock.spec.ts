/** Exercise the source simulator through real IPv4 listeners without browser or Portal credentials. */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect, it, onTestFinished, vi } from 'vitest'
import { startMockPortal } from '../scripts/lify-mock/portal.ts'
import { resolveLifyProfile } from '../src/lify-profile.ts'

const enabled = { LIFY_MOCK_AUTH: '1', LIFY_CONFIG: '/missing/real-config', LIFY_PORTALS: '/missing/real-portals' }
const client = 'lify-desktop-dev'
const random = () => randomBytes(32).toString('base64url')

async function readAccess(response: Response | undefined) {
  const tokens: unknown = await response?.json()
  if (!tokens || typeof tokens !== 'object' || !('access_token' in tokens) || typeof tokens.access_token !== 'string'
    || !('refresh_token' in tokens) || typeof tokens.refresh_token !== 'string') throw new Error('Missing mock tokens')
  expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 7200 })
  return tokens.access_token
}

async function fixture() {
  const portal = await startMockPortal(enabled)
  onTestFinished(() => portal.close())
  expect(portal.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  const api = portal.origin + '/api/lify'
  const state = random()
  const verifier = random()
  let exchanges = 0
  let access = ''
  const callback = createServer((request, response) => {
    const target = new URL(request.url ?? '/', redirect)
    const code = target.searchParams.get('code')
    if (target.pathname !== '/oauth/callback' || target.searchParams.get('state') !== state || !code) {
      response.writeHead(400).end()
      return
    }
    void exchange(code).then(async (result) => {
      access = await readAccess(result)
      response.writeHead(result.status).end()
    }).catch(() => response.writeHead(500).end())
  })
  callback.listen(0, '127.0.0.1')
  await once(callback, 'listening')
  async function cancel() {
    if (!callback.listening) return
    const closed = once(callback, 'close')
    callback.close()
    callback.closeAllConnections()
    await closed
  }
  onTestFinished(cancel)
  const address = callback.address()
  if (!address || typeof address === 'string') throw new Error('Missing callback port')
  const redirect = `http://127.0.0.1:${address.port}/oauth/callback`
  const params = new URLSearchParams({
    client_id: client, redirect_uri: redirect, response_type: 'code', state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  })
  const url = api + '/auth/authorize?' + params.toString()
  async function decide(choice: string) {
    const response = await fetch(url, { method: 'POST', redirect: 'manual',
      headers: { Origin: portal.origin }, body: new URLSearchParams({ choice }) })
    expect(response.status).toBe(303)
    const location = new URL(response.headers.get('location') ?? '')
    expect(location.origin + location.pathname).toBe(redirect)
    expect(location.searchParams.get('state')).toBe(state)
    return location
  }
  function exchange(code: string, overrides: Record<string, string> = {}) {
    exchanges++
    const body = new URLSearchParams({
      grant_type: 'authorization_code', device_id: randomUUID(), client_id: client, redirect_uri: redirect,
      code_verifier: verifier, code, ...overrides,
    })
    return fetch(api + '/auth/token', { method: 'POST', body })
  }
  function read(path: string, token = access) {
    return fetch(api + path, {
      method: path === '/auth/revoke' ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'x-lify-nonce': random() },
    })
  }
  return { usage: portal.usage, controls: portal.controls, api, url, decide, exchange, cancel, read,
    exchanges: () => exchanges, access: () => access }
}

it('confirms the employee and exchanges once before reading the profile, session and config', async () => {
  const f = await fixture()
  const page = await fetch(f.url)
  expect(await page.text()).toContain('林示例')
  const target = await f.decide('engineer')
  expect([...target.searchParams.keys()]).toEqual(['state', 'code'])
  expect((await fetch(target)).status).toBe(200)
  expect(f.exchanges()).toBe(1)
  expect(await (await f.read('/auth/me')).json()).toMatchObject({
    ok: true, data: { user: { userId: 'mock-001', departments: [{ isPrimary: true }, { isPrimary: false }] } },
  })
  expect(await (await f.read('/client/config')).json()).toMatchObject({ data: { version: 1, defaultModel: 'lify-internal' } })
  expect(await (await f.read('/auth/session')).json()).toMatchObject({ data: { configVersion: 1, canUseLify: true } })
  expect(await (await f.exchange(target.searchParams.get('code') ?? '')).json()).toEqual({ error: 'invalid_grant' })
  for (let i = 0; i < 2; i++) expect(await (await f.read('/auth/revoke')).json()).toEqual({ ok: true })
  const refused = await f.read('/auth/me')
  expect(refused.status).toBe(401)
  expect(await refused.json()).toMatchObject({
    ok: false, requestId: refused.headers.get('x-request-id'), details: { code: 'SESSION_REVOKED' },
  })
})

it('cannot deliver a delayed approval after the desktop cancels and stops listening', async () => {
  const f = await fixture()
  await f.cancel()
  const target = await f.decide('manager')
  await expect(fetch(target)).rejects.toThrow()
  expect(f.exchanges()).toBe(0)
  expect(f.access()).toBe('')
})

it.each([
  ['cancel', null], ['denied', 'LIFY_ACCESS_DENIED'], ['full', 'DEVICE_LIMIT_EXCEEDED'],
])('returns state without a grant for %s', async (choice, expected) => {
  const f = await fixture()
  const { searchParams } = await f.decide(choice)
  expect(searchParams.get('error')).toBe('access_denied')
  expect(searchParams.get('error_code')).toBe(expected)
  expect(searchParams.has('code')).toBe(false)
})

it('keeps grants and sessions local to each issuer and checks S256, callback and client', async () => {
  const a = await fixture()
  const b = await fixture()
  const target = await a.decide('manager')
  const code = target.searchParams.get('code') ?? ''
  expect((await b.exchange(code)).status).toBe(400)
  for (const overrides of [{ client_id: 'lify-desktop-test' }, { code_verifier: random() }, { redirect_uri: b.url }]) {
    expect((await a.exchange(code, overrides)).status).toBe(400)
  }
  target.searchParams.set('state', 'wrong')
  expect((await fetch(target)).status).toBe(400)
  const responses = await Promise.all([a.exchange(code), a.exchange(code)])
  expect(responses.map(r => r.status).sort()).toEqual([200, 400])
  const token = await readAccess(responses.find(r => r.ok))
  expect((await b.read('/auth/me', token)).status).toBe(401)
  expect(await (await a.read('/auth/me', token)).json()).toMatchObject({
    data: { user: { userId: 'mock-002' }, permissions: { canManageLify: true } },
  })
})

it('refuses unregistered redirects and duplicate or foreign client parameters without redirecting', async () => {
  const f = await fixture()
  for (const [name, value] of [['redirect_uri', 'https://example.invalid/'], ['client_id', 'lify'], ['code_challenge_method', 'plain']] as const) {
    const url = new URL(f.url)
    url.searchParams.set(name, value)
    const result = await fetch(url, { redirect: 'manual' })
    expect(result.status).toBe(400)
    expect(result.headers.has('location')).toBe(false)
  }
  expect((await fetch(f.url + '&client_id=' + client)).status).toBe(400)
  const crossOrigin = await fetch(f.url, {
    method: 'POST', headers: { Origin: 'https://example.invalid' }, redirect: 'manual',
    body: new URLSearchParams({ choice: 'manager' }),
  })
  expect(crossOrigin.status).toBe(403)
  expect(crossOrigin.headers.has('location')).toBe(false)
})

it('expires codes at sixty seconds and access tokens at two hours', async () => {
  const f = await fixture()
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
  onTestFinished(() => { now.mockRestore() })
  const target = await f.decide('engineer')
  const other = await f.decide('manager')
  expect((await fetch(target)).status).toBe(200)
  now.mockReturnValue(61_000)
  expect((await f.exchange(other.searchParams.get('code') ?? '')).status).toBe(400)
  now.mockReturnValue(7_201_000)
  expect(await (await f.read('/auth/session')).json()).toMatchObject({ details: { code: 'ACCESS_TOKEN_EXPIRED' } })
})

it('requires explicit source dev and rejects the switch in Electron before reading deployment files', async () => {
  for (const env of [{}, { LIFY_MOCK_AUTH: 'yes' }, ...['test', 'prod', ''].map(LIFY_ENV => ({ ...enabled, LIFY_ENV }))]) {
    await expect(startMockPortal(env)).rejects.toThrow('source dev')
  }
  for (const packaged of [true, false]) {
    expect(() => resolveLifyProfile(packaged, {}, enabled, '/unused')).toThrow('unset LIFY_MOCK_AUTH')
  }
})

const inventory = z.object({ data: z.object({
  devices: z.array(z.object({ id: z.string(), name: z.string(), current: z.boolean() })),
}) })

it('keeps devices until a valid replacement exchange and counts a repeat login once', async () => {
  const f = await fixture()
  f.controls.deviceLimit = 3
  const device = randomUUID()
  const login = async () => readAccess(await f.exchange((await f.decide('engineer')).searchParams.get('code')!, { device_id: device }))
  const token = await login()
  const devices = async (access: string) => {
    const response = inventory.parse(await (await f.read('/auth/devices', access)).json())
    return response.data.devices
  }
  const initial = await devices(token)
  expect(initial).toHaveLength(3)
  const choose = (replace?: string) => fetch(f.url, { method: 'POST', redirect: 'manual',
    body: new URLSearchParams({ choice: 'engineer', ...(replace && { replace }) }) })
  expect(await (await choose()).text()).toContain('Office Mac')
  await f.decide('cancel')
  expect(await devices(token)).toEqual(initial)
  const selected = initial.find(d => d.name === 'Office Mac')!
  const code = new URL((await choose(selected.id)).headers.get('location')!).searchParams.get('code')!
  expect((await f.exchange(code, { code_verifier: random() })).status).toBe(400)
  expect(await devices(token)).toEqual(initial)
  const next = await readAccess(await f.exchange(code))
  expect(await devices(next)).toHaveLength(3)
  expect(await devices(next)).not.toContainEqual(selected)
  const repeat = new URL(f.url)
  repeat.searchParams.set('device_hint', createHash('sha256').update(device).digest('base64url'))
  const response = await fetch(repeat, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ choice: 'engineer' }) })
  const repeatCode = new URL(response.headers.get('location')!).searchParams.get('code')!
  const again = await readAccess(await f.exchange(repeatCode, { device_id: device }))
  expect(await devices(again)).toHaveLength(3)
  expect((await f.read('/auth/me', token)).status).toBe(401)
})

it('refuses another employee’s devices, self-revocation and unauthorized browser destinations', async () => {
  const f = await fixture()
  const login = async (who: string) => readAccess(await f.exchange((await f.decide(who)).searchParams.get('code')!))
  const manager = await login('manager')
  const employee = await login('engineer')
  const post = (path: string, target = '') => fetch(f.api + '/auth/' + path, {
    method: 'POST', body: new URLSearchParams({ target }), headers: { Authorization: 'Bearer ' + employee },
  })
  for (const token of [manager, employee]) {
    const list = inventory.parse(await (await f.read('/auth/devices', token)).json())
    const current = list.data.devices.find(d => d.current)!
    expect((await post('devices/' + current.id + '/revoke')).status).toBe(403)
  }
  expect((await post('portal-link', 'admin')).status).toBe(403)
  expect((await post('portal-link', 'https://example.invalid')).status).toBe(400)
  const ticket = z.object({ data: z.object({ ticket: z.string() }) })
  const link = ticket.parse(await (await post('portal-link', 'profile')).json())
  const url = f.api + '/portal/visit?ticket=' + link.data.ticket
  expect(await (await fetch(url)).text()).toContain('Mock browser sign-in')
  const visit = (account: string) => fetch(url, { method: 'POST', body: new URLSearchParams({ account }) })
  expect((await visit('manager')).status).toBe(409)
  expect((await visit('cancel')).status).toBe(200)
  expect((await visit('engineer')).status).toBe(410)
})

async function inference(employee = 'engineer') {
  const f = await fixture()
  await fetch(await f.decide(employee))
  const model = 'lify-internal'
  const issue = (route = model) => fetch(f.api + '/auth/model-grant', {
    method: 'POST', body: new URLSearchParams({ model: route }), headers: { authorization: 'Bearer ' + f.access() },
  })
  async function ticket() {
    return z.object({ data: z.object({ ticket: z.string() }) }).parse(await (await issue()).json()).data.ticket
  }
  function stream(key: string, route = model) {
    return fetch(f.api + '/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({ stream: true, model: route, messages: [{ role: 'user', content: 'private prompt' }] }),
    })
  }
  return { ...f, issue, ticket, stream }
}

it('binds one model call to an employee and route, with no prompt or estimated usage in the ledger', async () => {
  const f = await inference('manager')
  expect((await f.issue('lify-external')).status).toBe(403)
  expect((await f.stream(f.access())).status).toBe(403)
  expect((await f.stream(await f.ticket(), 'lify-external')).status).toBe(403)
  const key = await f.ticket()
  const response = await f.stream(key)
  expect(await response.text()).toContain('data: [DONE]')
  expect((await f.stream(key)).status).toBe(403)
  expect(f.usage).toMatchObject([{ user: 'mock-002', department: 'd2', source: 'internal', status: 'success' }])
  expect(JSON.stringify(f.usage)).not.toMatch(/private prompt|tokens|Lify Dev/i)
  const outstanding = await f.ticket()
  await f.read('/auth/revoke')
  expect((await f.stream(outstanding)).status).toBe(403)
})

it('releases cancelled streams, interrupts withdrawn access and keeps failed calls internal', async () => {
  const f = await inference()
  f.controls.streamDelay = 150
  const response = await f.stream(await f.ticket())
  await response.body?.cancel()
  await expect.poll(() => f.usage[0]?.status).toBe('cancelled')
  f.controls.failModel = true
  expect((await f.stream(await f.ticket())).status).toBe(503)
  expect(f.usage[1]).toMatchObject({ status: 'failed', source: 'internal' })
  f.controls.failModel = false
  const active = await f.stream(await f.ticket())
  await f.read('/auth/revoke')
  await expect(active.text()).rejects.toThrow()
  expect(f.usage[2]?.code).toBe('INTERRUPTED')
})

it('admits one concurrent code exchange and shares only public refusal fields for integration', async () => {
  const f = await fixture()
  const code = (await f.decide('manager')).searchParams.get('code')!
  const responses = await Promise.all([f.exchange(code), f.exchange(code)])
  expect(responses.map(r => r.status).sort()).toEqual([200, 400])
  const token = await readAccess(responses.find(r => r.ok))
  const duplicate = responses.find(r => !r.ok)!
  const oauth = z.strictObject({ error: z.literal('invalid_grant') }).parse(await duplicate.json())
  const denied = await fetch(f.api + '/auth/model-grant', {
    method: 'POST', body: new URLSearchParams({ model: 'lify-external' }), headers: { authorization: 'Bearer ' + token },
  })
  const revoke = await f.read('/auth/revoke', token)
  expect(await revoke.json()).toEqual({ ok: true })
  const revoked = await f.read('/auth/me', token)
  const business = async (response: Response) => {
    const { details } = z.object({
      ok: z.literal(false), requestId: z.literal(response.headers.get('x-request-id')),
      details: z.strictObject({ code: z.enum(['MODEL_FORBIDDEN', 'SESSION_REVOKED']) }),
    }).parse(await response.json())
    return { status: response.status, details }
  }
  const cases = [
    { method: 'POST', path: '/auth/token', status: duplicate.status, ...oauth },
    { method: 'POST', path: '/auth/model-grant', form: { model: 'lify-external' }, ...await business(denied) },
    { method: 'GET', path: '/auth/me', ...await business(revoked) },
  ]
  await expect(JSON.stringify(cases, null, 2) + '\n').toMatchFileSnapshot('./expected/lify-refusals.json')
})

it('limits concurrent streams to one per grant even when two requests race', async () => {
  const f = await inference()
  const grant = await f.ticket()
  const calls = await Promise.all([f.stream(grant), f.stream(grant)])
  expect(calls.map(r => r.status).sort()).toEqual([200, 403])
  expect(await calls.find(r => r.ok)!.text()).toContain('data: [DONE]')
  expect(f.usage).toHaveLength(1)
})
