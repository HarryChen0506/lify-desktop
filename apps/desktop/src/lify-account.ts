/** Browser authorization for the pre-workspace Cordis context. Credentials stay in this process. */
import { Context } from '@deepseek-ai/cordis'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { EnterpriseView, EnterpriseWelcome } from './welcome-api.ts'
import type { LifyVault } from './lify-vault.ts'
import type { resolveLifyProfile } from './lify-profile.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    lifyAccount: { enterprise: EnterpriseWelcome['enterprise'] }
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
const configuration = z.object({
  ok: z.literal(true), data: z.object({ environment: z.string(), version: z.number().int().positive() }),
})

/** Bind authorization to the selected installation, including the public client and audience. */
function registration(profile: Profile) {
  const { environment, manifest, portal } = profile
  if (!portal) return
  const origin = new URL(portal).origin
  if (environment === 'prod' && !origin.startsWith('https://')) return
  const suffix = environment === 'prod' ? '' : '-' + environment
  const client = 'lify-desktop' + suffix
  if (manifest && (manifest.clientId !== client || manifest.audience !== 'lify-api' + suffix
    || new URL(manifest.issuer).href !== origin + '/')) return
  return { client, base: origin + '/api/lify' }
}

interface Attempt {
  server?: Server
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
  const ctx = new Context()
  const target = registration(profile)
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
  function forget() {
    clearTimeout(expiry)
    session = undefined
    lastActivity = 0
  }
  function publish(next: EnterpriseView) {
    if (disposed) return
    view = next
    shell.changed(next)
  }

  function stop() {
    const attempt = active
    active = undefined
    if (!attempt) return
    clearTimeout(attempt.timer)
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
      if (response.status === 403) fail(attempt, 'denied')
      else if (response.status <= 401) fail(attempt, 'invalid')
      else fail(attempt, 'network')
      return
    }
  }

  function activate(value: Session) {
    session = value
    clearTimeout(expiry)
    expiry = setTimeout(() => { void ensureAccess() }, Math.max(0, value.expires - Date.now()))
    publish(value.display)
  }

  async function exchange(attempt: Attempt, body: URLSearchParams, owner?: string, temporary = false) {
    if (!target) return
    const { base } = target
    const issued = Date.now()
    try {
      const grant = tokens.safeParse(await request(attempt, base + '/auth/token', { method: 'POST', body }))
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
      const config = configuration.safeParse(await request(attempt, base + '/client/config', { headers }))
      if (!current(attempt)) return
      if (!config.success || config.data.data.environment !== profile.environment) {
        fail(attempt, 'invalid')
        return
      }
      const { user } = me.data.data
      if (owner !== undefined && owner !== user.userId) {
        fail(attempt, 'invalid')
        return
      }
      stop()
      const value: Session = {
        userId: user.userId, access: grant.data.access_token, refresh: grant.data.refresh_token,
        expires: issued + grant.data.expires_in * 1000, temporary,
        display: {
          phase: 'signedIn', ...(temporary ? { temporary: true } : {}),
          name: user.displayName, department: user.departments.find(d => d.isPrimary)?.name ?? '',
        },
      }
      if (!temporary) {
        publish({ phase: 'saving' })
        try {
          await shell.vault.save(value.userId, value.refresh)
        } catch {
          // A failed replacement must not leave an older account recoverable in temporary mode.
          forget()
          try {
            await shell.vault.clear()
          } catch {
            publish({ phase: 'error', reason: 'storage' })
            return
          }
          if (disposed) return
          session = value
          publish({ phase: 'consent' })
          return
        }
      }
      if (!disposed) activate(value)
    } catch {
      fail(attempt, 'network')
    }
  }

  async function rotate(saved: { userId: string; refresh: string }, temporary: boolean) {
    if (!target || disposed) return
    publish({ phase: 'renewing' })
    clearTimeout(expiry)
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

  function ensureAccess() {
    if (rotation) return rotation
    if (!session || disposed || ending || view.phase !== 'signedIn' || session.expires > Date.now()) return Promise.resolve()
    rotation = rotate(session, session.temporary).finally(() => { rotation = undefined })
    return rotation
  }

  async function restore() {
    if (!target) return
    try {
      const saved = await shell.vault.read()
      if (saved && !disposed) await rotate(saved, false)
    } catch {
      publish({ phase: 'error', reason: 'storage' })
    }
  }

  async function send(value: Session, path: 'revoke' | 'activity') {
    if (!target) return false
    try {
      const response = await fetch(target.base + '/auth/' + path, {
        method: 'POST', headers: { Authorization: 'Bearer ' + value.access }, body: new URLSearchParams(),
        credentials: 'omit', redirect: 'error', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]),
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (path === 'activity' && (response.status === 401 || response.status === 403)
          && session === value && signedIn()) {
          forget()
          publish({ phase: 'ending' })
          try {
            await shell.vault.clear()
            publish({ phase: 'error', reason: 'denied' })
          } catch {
            publish({ phase: 'error', reason: 'storage' })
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
        await work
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
          'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
          Connection: 'close',
        }).end('请返回 Lify 查看登录结果。 Return to Lify to see the sign-in result.')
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
        response_type: 'code', client_id: target.client, redirect_uri: redirect, state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      })
      attempt.url = target.base + '/auth/authorize?' + params.toString()
      publish({ phase: 'waiting' })
      open(attempt)
    })
  }

  const enterprise: EnterpriseWelcome['enterprise'] = async (action) => {
    await recovery
    if (disposed) throw new Error('Lify: login window closed')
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
    if ((action === 'switch' || action === 'logout') && session) {
      ending ??= signOut().finally(() => { ending = undefined })
      await ending
    }
    return view
  }
  await ctx.plugin({
    name: 'lify-desktop-account',
    apply(owner: Context) {
      owner.provide('lifyAccount', { enterprise })
      owner.effect(() => async () => {
        disposed = true
        lifetime.abort()
        stop()
        forget()
        await Promise.all([...exchanges, rotation, ending, recovery])
      })
    },
  })
  const recovery = restore()
  return { enterprise: ctx.lifyAccount.enterprise, ensureAccess, activity, dispose: () => ctx.fiber.dispose() }
}
