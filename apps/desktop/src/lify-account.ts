/** Browser authorization for the pre-workspace Cordis context. Credentials stay in this process. */
import { lifyCallbackPage } from './lify-callback.ts'
import type { DesktopLocale } from './locale.ts'
import { createSupport } from './lify-support.ts'
import { employeeCommand } from './lify-employee.ts'
import { localDeviceLabel } from './lify-device-label.ts'
import { Context } from '@deepseek-ai/cordis'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { EnterpriseView, EnterpriseWelcome } from './welcome-api.ts'
import { lifyDevice, type EnterpriseOperation } from './lify-policy.ts'
import { policyClient, type VerifiedPolicy } from './lify-policy-client.ts'
import type { LifyRecovery, LifyVault } from './lify-vault.ts'
import type { resolveLifyProfile } from './lify-profile.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    lifyAccount: { enterprise: EnterpriseWelcome['enterprise']; canUse(operation: EnterpriseOperation): boolean }
  }
}

type Profile = ReturnType<typeof resolveLifyProfile>
type Failure = Extract<EnterpriseView, { phase: 'error' }>['reason']
const random = () => randomBytes(32).toString('base64url')
const tokens = z.object({
  token_type: z.literal('Bearer'), access_token: z.string().min(1), refresh_token: z.string().min(1),
  expires_in: z.number().int().positive().max(86_400),
})
const identity = z.object({
  ok: z.literal(true),
  data: z.object({
    user: z.object({
      userId: z.string().trim().min(1), displayName: z.string().trim().min(1),
      departments: z.array(z.object({ name: z.string().trim().min(1), isPrimary: z.boolean() })),
    }),
    permissions: z.object({ canUseLify: z.boolean() }),
  }),
})
/** Bind authorization to the selected installation, including the public client and audience. */
function registration(profile: Profile) {
  const { environment, manifest, portal } = profile
  if (!portal || !profile.verificationKey) return
  const origin = new URL(portal).origin
  if (environment === 'prod' && (manifest?.environment !== 'prod' || manifest.portal !== portal
    || manifest.verificationKey !== profile.verificationKey || (origin.startsWith('http://') && !manifest.allowPrivateHttp))) return
  const suffix = environment === 'prod' ? '' : '-' + environment
  const client = 'lify-desktop' + suffix
  if (manifest && (manifest.clientId !== client || manifest.audience !== 'lify-api' + suffix
    || new URL(manifest.issuer).href !== origin + '/')) return
  return { client, key: profile.verificationKey, base: origin + '/api/lify' }
}

interface Attempt {
  server?: Server
  finishCallback?: (authorized: boolean) => void
  abort: AbortController
  deadline: number
  timer: NodeJS.Timeout
  url?: string | undefined
  rotating?: boolean
}

interface Session {
  userId: string
  access: string
  refresh: string
  expires: number
  temporary: boolean
  display: Extract<EnterpriseView, { phase: 'signedIn' }>
}

interface Shell {
  locale: DesktopLocale['id']
  clientVersion?: string
  vault: LifyVault
  open(url: string): Promise<void>
  changed(view: EnterpriseView): void
}

/**
 * Install a single login owner before loading any user workspace.
 * @param profile - Validated installation or isolated mock profile.
 * @param shell - Trusted browser and welcome window operations.
 * @returns User actions and teardown for the owning window.
 */
export async function installLifyAccount(profile: Profile, shell: Shell) {
  const callbackPage = lifyCallbackPage(shell.locale)
  const ctx = new Context()
  const target = registration(profile)
  const deviceId = target ? lifyDevice(profile.userData) : ''
  const clientVersion = shell.clientVersion ?? 'dev'
  const policies = target && policyClient({ ...target, deviceId, environment: profile.environment, clientVersion })
  let cached: VerifiedPolicy | undefined
  let suspended: LifyRecovery | undefined
  let checkTimer: NodeJS.Timeout | undefined
  let foreground = true
  let checkedAt = 0
  let offlineDeadline = Infinity
  const exchanges = new Set<Promise<unknown>>()
  let active: Attempt | undefined
  let view: EnterpriseView = { phase: 'idle' }
  let disposed = false
  let session: Session | undefined
  let rotation: Promise<void> | undefined
  let ending: Promise<void> | undefined
  let expiry: NodeJS.Timeout | undefined
  let lastActivity = 0
  const lifetime = new AbortController()
  const closed = () => disposed
  const support = createSupport({
    base: target?.base, version: clientVersion, directory: profile.userData, environment: profile.environment,
    async access() {
      if (!signedIn()) return
      await ensureAccess()
      const value = session
      const policy = modelPolicy()
      if (!value || !policy || !canUse('workspace')) return
      return {
        token: value.access, user: value.userId, models: policy.models, searchURL: policy.searchURL, recheck,
        valid: () => session === value && signedIn() && modelPolicy() === policy && canUse('workspace'),
      }
    },
  })
  function forget() {
    support.reset()
    clearTimeout(expiry)
    clearTimeout(checkTimer)
    offlineDeadline = Infinity
    cached = undefined
    suspended = undefined
    session = undefined
    lastActivity = 0
  }
  function publish(next: EnterpriseView) {
    if (closed()) return
    if (view.phase !== next.phase) support.reset()
    view = next
    shell.changed(next)
  }

  function stop(outcome: 'authorized' | 'dismissed' = 'dismissed') {
    const attempt = active
    active = undefined
    if (!attempt) return
    clearTimeout(attempt.timer)
    attempt.finishCallback?.(outcome === 'authorized')
    attempt.abort.abort()
    attempt.server?.close()
    attempt.server?.closeAllConnections()
  }

  function fail(attempt: Attempt, reason: Failure) {
    if (active !== attempt) return
    stop()
    if (attempt.rotating) forget()
    publish({ phase: 'error', reason })
  }

  function current(attempt: Attempt) {
    if (active !== attempt) return false
    if (Date.now() < attempt.deadline) return true
    fail(attempt, 'timeout')
    return false
  }

  async function request(attempt: Attempt, url: string, init: RequestInit): Promise<unknown> {
    const signal = attempt.abort.signal
    const retries = init.method === 'POST' ? [] : [2000, 5000]
    for (let index = 0; current(attempt); index++) {
      const wait = retries[index]
      let response: Response
      try {
        response = await fetch(url, {
          ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), redirect: 'manual', credentials: 'omit',
        })
      } catch (error) {
        if (wait === undefined || signal.aborted) throw error
        await delay(wait, undefined, { signal })
        continue
      }
      if (response.ok) return response.json()
      if (response.status === 409 && init.method === 'POST') {
        const full = z.object({ error_code: z.literal('DEVICE_LIMIT_EXCEEDED') }).safeParse(await response.json())
        fail(attempt, full.success ? 'full' : 'invalid')
        return
      }
      await response.body?.cancel()
      if (wait !== undefined && [408, 429, 500, 502, 503, 504].includes(response.status)) {
        const retry = response.headers.get('retry-after')
        let minimum = 0
        if (retry) minimum = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
        const pause = Math.max(wait, minimum || 0)
        if (pause >= attempt.deadline - Date.now()) {
          fail(attempt, 'timeout')
          return
        }
        await delay(pause, undefined, { signal })
        continue
      }
      if (response.status === 426) fail(attempt, 'incompatible')
      else if (response.status === 403) fail(attempt, 'denied')
      else if (response.status <= 401) fail(attempt, 'invalid')
      else fail(attempt, 'network')
      return
    }
  }

  function activate(value: Session) {
    offlineDeadline = Infinity
    suspended = undefined
    session = value
    clearTimeout(expiry)
    expiry = setTimeout(() => { void ensureAccess() }, Math.max(0, value.expires - Date.now()))
    if (view !== value.display) publish(value.display)
    schedule(true)
  }

  async function exchange(attempt: Attempt, body: URLSearchParams, owner?: string, temporary = false) {
    if (!target || !policies) return
    body.set('device_id', deviceId)
    const { base } = target
    const issued = Date.now()
    try {
      const grant = tokens.safeParse(await request(attempt, base + '/auth/token', { method: 'POST', body, headers: { 'x-lify-version': clientVersion } }))
      if (!current(attempt)) return
      if (!grant.success) {
        fail(attempt, 'invalid')
        return
      }
      const headers = { Authorization: 'Bearer ' + grant.data.access_token }
      const me = identity.safeParse(await request(attempt, base + '/auth/me', { headers }))
      if (!current(attempt)) return
      if (!me.success) {
        fail(attempt, 'invalid')
        return
      }
      if (!me.data.data.permissions.canUseLify) {
        fail(attempt, 'denied')
        return
      }
      const { user } = me.data.data
      if (owner !== undefined && owner !== user.userId) {
        fail(attempt, 'invalid')
        return
      }
      const result = await policies.online(user.userId, grant.data.access_token, attempt.abort.signal, cached, true)
      if (!current(attempt)) return
      if (!result.ok) {
        fail(attempt, result.reason)
        return
      }
      stop('authorized')
      const value: Session = {
        userId: user.userId, access: grant.data.access_token, refresh: grant.data.refresh_token,
        expires: issued + grant.data.expires_in * 1000, temporary,
        display: {
          phase: 'signedIn', ...(temporary ? { temporary: true } : {}),
          name: user.displayName, department: user.departments.find(d => d.isPrimary)?.name ?? '',
        },
      }
      await accept(value, result.value)
    } catch {
      fail(attempt, 'network')
    }
  }

  async function invalidate(reason: Failure) {
    forget()
    publish({ phase: 'ending' })
    try {
      await shell.vault.clear()
      publish({ phase: 'error', reason })
    } catch {
      publish({ phase: 'error', reason: 'storage' })
    }
  }

  async function accept(value: Session, verified: VerifiedPolicy) {
    if (closed()) return
    if (!value.temporary) {
      if (!session || view.phase === 'renewing') publish({ phase: 'saving' })
      try {
        await shell.vault.save(value.userId, value.refresh, verified.record)
      } catch {
        forget()
        try {
          await shell.vault.clear()
        } catch {
          publish({ phase: 'error', reason: 'storage' })
          return
        }
        if (closed()) return
        cached = verified
        session = value
        publish({ phase: 'consent' })
        return
      }
    }
    if (closed()) return
    const changed = cached && cached.settings.version !== verified.settings.version
    cached = verified
    if (changed) value.display = { ...value.display }
    activate(value)
  }

  function schedule(reset: boolean) {
    clearTimeout(checkTimer)
    if (disposed || !cached) return
    if (reset) checkedAt = performance.now()
    const { foregroundMinutes, backgroundMinutes } = cached.settings
    const interval = (foreground ? foregroundMinutes : backgroundMinutes) * 60_000
    checkTimer = setTimeout(() => { void recheck() }, Math.max(0, checkedAt + interval - performance.now()))
  }

  function setForeground(value: boolean) {
    foreground = value
    if (view.phase === 'signedIn' || view.phase === 'offline' || view.phase === 'locked') schedule(false)
  }

  function checkDeadline() {
    if (!cached || view.phase !== 'offline') return
    const now = Date.now()
    const { record, grant } = cached
    if (now < Math.max(record.lastSeen, grant.issuedAt)) publish({ phase: 'locked', reason: 'clock' })
    else if (now >= grant.expiresAt || performance.now() >= offlineDeadline) {
      record.lastSeen = Math.max(now, grant.expiresAt)
      publish({ phase: 'locked', reason: 'expired' })
    } else {
      record.lastSeen = now
      clearTimeout(expiry)
      expiry = setTimeout(checkDeadline, Math.min(60_000, grant.expiresAt - now, offlineDeadline - performance.now()))
    }
  }

  function canUse(operation: EnterpriseOperation) {
    if (disposed || ending) return false
    if (signedIn() && session) return session.expires > Date.now()
    checkDeadline()
    return !rotation && view.phase === 'offline' && (operation === 'history' || operation === 'draft' || operation === 'settings')
  }

  async function offline(saved: LifyRecovery, temporary: boolean) {
    if (closed()) return
    clearTimeout(expiry)
    suspended = saved
    schedule(true)
    if (temporary || !cached || !cached.settings.offlineHours) {
      publish({ phase: 'locked', reason: 'unavailable' })
      return
    }
    const { record, grant } = cached
    const now = Date.now()
    const rollback = now < Math.max(record.lastSeen, grant.issuedAt)
    offlineDeadline = Math.min(offlineDeadline, performance.now() + grant.expiresAt - now)
    record.lastSeen = Math.max(now, record.lastSeen)
    try {
      await shell.vault.save(saved.userId, saved.refresh, record)
    } catch {
      await invalidate('storage')
      return
    }
    if (closed() || view.phase === 'locked') return
    if (record.blocked) publish({ phase: 'locked', reason: 'unavailable' })
    else if (rollback) publish({ phase: 'locked', reason: 'clock' })
    else if (Date.now() >= grant.expiresAt) publish({ phase: 'locked', reason: 'expired' })
    else {
      publish({ phase: 'offline', name: grant.name, until: grant.expiresAt })
      checkDeadline()
    }
  }

  async function rotate(saved: LifyRecovery, temporary: boolean) {
    if (!target || !policies || disposed) return
    clearTimeout(expiry)
    const ready = await policies.available(lifetime.signal)
    if (closed()) return
    if (!ready.ok) {
      if (ready.reason === 'network') await offline(saved, temporary)
      else await invalidate(ready.reason)
      return
    }
    suspended = undefined
    publish({ phase: 'renewing' })
    if (!temporary) {
      // Consume the local copy before sending, including across crashes and unknown outcomes.
      try {
        await shell.vault.clear()
      } catch {
        forget()
        publish({ phase: 'error', reason: 'storage' })
        return
      }
    }
    if (lifetime.signal.aborted) return
    const attempt: Attempt = {
      abort: new AbortController(), rotating: true, deadline: Date.now() + 300_000,
      timer: setTimeout(() => { fail(attempt, 'timeout') }, 300_000),
    }
    active = attempt
    await exchange(attempt, new URLSearchParams({
      grant_type: 'refresh_token', client_id: target.client, refresh_token: saved.refresh,
    }), saved.userId, temporary)
  }

  async function check() {
    if (disposed || ending || !policies) return
    if (!session || session.expires <= Date.now()) {
      const saved = session ?? suspended
      if (saved) await rotate(saved, session?.temporary ?? false)
      return
    }
    const value = session
    const result = await policies.online(value.userId, value.access, lifetime.signal, cached, !signedIn())
    if (closed() || value !== session) return
    if (result.ok) await accept(value, result.value)
    else if (result.reason === 'network') await offline(value, value.temporary)
    else await invalidate(result.reason)
  }

  function recheck() {
    if (rotation) return rotation
    if (!signedIn() && view.phase !== 'offline' && view.phase !== 'locked') return Promise.resolve()
    checkDeadline()
    rotation = check().finally(() => { rotation = undefined })
    return rotation
  }

  async function afterWake() {
    if (rotation) await rotation
    await recheck()
    return view
  }

  function ensureAccess() {
    if (rotation) return rotation
    if (!session || disposed || ending || view.phase !== 'signedIn' || session.expires > Date.now()) return Promise.resolve()
    return recheck()
  }

  async function restore() {
    if (!target) return
    try {
      const saved = await shell.vault.read()
      if (!saved || disposed || !policies) return
      if (saved.policy) {
        try {
          cached = policies.validate(saved.policy, saved.userId)
        } catch {
          await invalidate('policy')
          return
        }
      }
      await rotate(saved, false)
    } catch {
      publish({ phase: 'error', reason: 'storage' })
    }
  }

  async function send(value: Session, path: 'revoke' | 'activity') {
    if (!target) return false
    const body = new URLSearchParams()
    try {
      if (path === 'activity') {
        const label = await localDeviceLabel().catch(() => undefined)
        if (value !== session || !signedIn()) return false
        for (const [field, text] of [['deviceName', label?.name], ['deviceSystem', label?.system]] as const) {
          const display = text?.trim()
          if (display && display.length <= 128) body.set(field, display)
        }
      }
      const response = await fetch(target.base + '/auth/' + path, {
        method: 'POST', headers: { Authorization: 'Bearer ' + value.access }, body,
        credentials: 'omit', redirect: 'error', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]),
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (path === 'activity' && [401, 403, 426].includes(response.status)) {
          if (rotation) await rotation
          if (session === value && !ending && !disposed) {
            await invalidate(response.status === 426 ? 'incompatible' : 'denied')
          }
        }
        return false
      }
      return z.object({ ok: z.literal(true) }).safeParse(await response.json()).success
    } catch {
      return false
    }
  }

  async function signOut() {
    if (rotation) await rotation
    const value = session
    forget()
    publish({ phase: 'ending' })
    let cleared = true
    try {
      await shell.vault.clear()
    } catch {
      cleared = false
    }
    const revoked = value && await send(value, 'revoke')
    if (!cleared) publish({ phase: 'error', reason: 'storage' })
    else if (!revoked) publish({ phase: 'error', reason: 'unconfirmed' })
    else publish({ phase: 'idle' })
  }

  function modelPolicy() {
    if (signedIn() && cached) return cached.settings
  }

  async function issueModel(owner: string, version: number, model: string, signal: AbortSignal) {
    await ensureAccess()
    const value = session
    const policy = modelPolicy()
    if (!target || !value || value.userId !== owner || !canUse('model') || policy?.version !== version
      || !policy.models.some(item => item.id === model)) return
    const response = await fetch(target.base + '/auth/model-grant', {
      method: 'POST', credentials: 'omit', redirect: 'error', body: new URLSearchParams({ model }),
      signal: AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(15_000)]),
      headers: { Authorization: 'Bearer ' + value.access, 'x-lify-version': clientVersion },
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (value === session) await recheck()
      return
    }
    const parsed = z.object({
      ok: z.literal(true), data: z.object({ ticket: z.string().regex(/^[\w-]{43}$/) }),
    }).safeParse(await response.json())
    if (parsed.success && session === value && modelPolicy()?.version === version && canUse('model')) return parsed.data.data.ticket
  }

  async function employee(input: unknown, signal: AbortSignal, owner: string) {
    await ensureAccess()
    const value = session
    if (!target || !value || value.userId !== owner) return { error: 'unavailable' }
    return employeeCommand(input, {
      base: target.base, userId: owner, token: value.access, signal,
      valid: () => !signal.aborted && session === value && signedIn() && canUse('workspace'),
      check: recheck, open: url => shell.open(url),
    })
  }

  function signedIn() {
    return !disposed && !ending && view.phase === 'signedIn'
  }

  async function activity() {
    if (!signedIn() || Date.now() - lastActivity < 60_000) return
    lastActivity = Date.now()
    await ensureAccess()
    if (session && signedIn()) {
      const work = send(session, 'activity')
      exchanges.add(work)
      try {
        if (!await work && signedIn()) await recheck()
      } finally {
        exchanges.delete(work)
      }
    }
  }

  function open(attempt: Attempt) {
    if (!current(attempt) || !attempt.url) return
    void shell.open(attempt.url).catch(() => {
      if (attempt.url) fail(attempt, 'browser')
    })
  }

  function start() {
    if (active || ending || rotation || (view.phase !== 'idle' && view.phase !== 'error')) return
    if (!target) {
      publish({ phase: 'error', reason: 'configuration' })
      return
    }
    const verifier = random()
    const state = random()
    const server = createServer()
    const wait = 300_000
    const attempt: Attempt = {
      server, url: undefined, abort: new AbortController(), deadline: Date.now() + wait,
      timer: setTimeout(() => { fail(attempt, 'timeout') }, wait),
    }
    active = attempt
    publish({ phase: 'opening' })
    server.on('error', () => { fail(attempt, 'listener') })
    server.listen({ host: '127.0.0.1', port: 0, signal: attempt.abort.signal }, () => {
      if (!current(attempt)) return
      const address = server.address()
      if (!address || typeof address === 'string') {
        fail(attempt, 'listener')
        return
      }
      const host = `127.0.0.1:${address.port}`
      const redirect = 'http://' + host + '/oauth/callback'
      server.on('request', (req, res) => {
        const url = URL.parse(req.url ?? '', redirect)
        if (req.method !== 'GET' || req.headers.host !== host || !req.url?.startsWith('/oauth/callback?')
          || !url || url.pathname !== '/oauth/callback' || !attempt.url || !current(attempt)) {
          res.writeHead(400).end()
          return
        }
        if (url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== state) {
          res.writeHead(400, { Connection: 'close' }).end()
          fail(attempt, 'invalid')
          return
        }
        attempt.url = undefined
        server.close()
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': callbackPage.policy,
          Connection: 'close',
        }).write(callbackPage.page)
        attempt.finishCallback = (authorized) => {
          if (!res.destroyed) res.end(authorized ? callbackPage.approved : callbackPage.dismissed)
        }
        const params = url.searchParams
        const code = params.get('code')
        if (params.has('error')) {
          if (code || params.get('error') !== 'access_denied') {
            fail(attempt, 'invalid')
            return
          }
          if (params.get('error_code') === 'DEVICE_LIMIT_EXCEEDED') {
            fail(attempt, 'full')
            return
          }
          if (params.has('error_code')) {
            fail(attempt, 'denied')
            return
          }
          stop()
          publish({ phase: 'idle' })
          return
        }
        if (!code || params.getAll('code').length !== 1) {
          fail(attempt, 'invalid')
          return
        }
        publish({ phase: 'checking' })
        const work = exchange(attempt, new URLSearchParams({
          grant_type: 'authorization_code', client_id: target.client, code, redirect_uri: redirect, code_verifier: verifier,
        }))
        exchanges.add(work)
        void work.finally(() => { exchanges.delete(work) })
      })
      const params = new URLSearchParams({
        device_hint: createHash('sha256').update(deviceId).digest('base64url'),
        response_type: 'code', client_id: target.client, redirect_uri: redirect, state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      })
      attempt.url = target.base + '/auth/authorize?' + params.toString()
      publish({ phase: 'waiting' })
      open(attempt)
    })
  }

  function workspaceOwner() {
    if (disposed || ending) return
    if (view.phase === 'signedIn') return session?.userId
    if (view.phase === 'offline') return suspended?.userId
  }

  const enterprise: EnterpriseWelcome['enterprise'] = async (action) => {
    await recovery
    if (disposed) throw new Error('Lify: login window closed')
    checkDeadline()
    if (action === 'start') start()
    if (action === 'reopen' && active) open(active)
    if (action === 'cancel' && active && !active.rotating) {
      stop()
      publish({ phase: 'idle' })
    }
    if (action === 'temporary' && session && view.phase === 'consent') {
      session.temporary = true
      session.display = { ...session.display, temporary: true }
      activate(session)
    }
    if (action === 'reconnect') await recheck()
    if (action === 'logout' && (session || suspended)) {
      ending ??= signOut().finally(() => { ending = undefined })
      await ending
    }
    return view
  }
  await ctx.plugin({
    name: 'lify-desktop-account',
    apply(owner: Context) {
      owner.provide('lifyAccount', { enterprise, canUse })
      owner.effect(() => async () => {
        disposed = true
        lifetime.abort()
        stop()
        clearTimeout(checkTimer)
        clearTimeout(expiry)
        await Promise.all([...exchanges, rotation, ending, recovery])
        try {
          if (suspended && cached && !session?.temporary && (view.phase === 'offline' || view.phase === 'locked')) {
            const { record } = cached
            record.lastSeen = Math.max(Date.now(), record.lastSeen)
            await shell.vault.save(suspended.userId, suspended.refresh, record)
          }
        } finally {
          forget()
        }
      })
    },
  })
  const recovery = restore()
  return {
    enterprise: ctx.lifyAccount.enterprise, support, employee, modelPolicy, issueModel,
    offlinePolicy: () => view.phase === 'offline' && canUse('history') ? cached : undefined,
    ensureAccess, activity, afterWake, recheck, setForeground, canUse, workspaceOwner,
    dispose: () => ctx.fiber.dispose(),
  }
}
