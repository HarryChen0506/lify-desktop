/** Each loopback listener owns a separate set of single-use grants and sessions. */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { config, employees, refusals } from './examples.ts'

type Employee = keyof typeof employees
interface Grant {
  employee: Employee
  redirect: string
  challenge: string
  expires: number
}

const client = 'lify-desktop-dev'
const opaque = () => randomBytes(32).toString('base64url')
const digest = (value: string) => createHash('sha256').update(value).digest('base64url')
const invalid = { status: 400, body: { error: 'invalid_request' } }
const invalidGrant = { status: 400, body: { error: 'invalid_grant' } }

/** Empty, missing and repeated protocol parameters cannot select a value. */
function field(params: URLSearchParams, name: string) {
  const values = params.getAll(name)
  return values.length === 1 ? values[0] ?? '' : ''
}

/** The development browser submits a choice to the same URL, keeping state out of markup. */
function authorize(params: URLSearchParams, decision: URLSearchParams | undefined, grants: Map<string, Grant>) {
  const redirect = field(params, 'redirect_uri')
  const state = field(params, 'state')
  const challenge = field(params, 'code_challenge')
  if (field(params, 'client_id') !== client || field(params, 'response_type') !== 'code'
    || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/oauth\/callback$/.test(redirect) || !URL.canParse(redirect)
    || !state || field(params, 'code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(challenge)) return invalid

  if (!decision) {
    const buttons = Object.entries(employees).map(([key, { user }]) =>
      `<button name="choice" value="${key}">${user.displayName} · ${user.departments[0].name}</button>`)
    return { status: 200, html: `<!doctype html><meta charset="utf-8"><title>Lify Dev</title>
      <h1>Lify Dev · 模拟授权 / Mock authorization</h1><form method="post">${buttons.join('')}
      <button name="choice" value="cancel">取消 / Cancel</button>
      <button name="choice" value="denied">拒绝 / Denied</button>
      <button name="choice" value="full">设备已满 / Device limit</button></form>` }
  }
  const choice = field(decision, 'choice')
  const result = new URLSearchParams({ state })
  if (choice === 'engineer' || choice === 'manager') {
    const code = opaque()
    grants.set(digest(code), { employee: choice, redirect, challenge, expires: Date.now() + 60_000 })
    result.set('code', code)
  } else if (choice === 'cancel') {
    result.set('error', 'access_denied')
  } else if (choice === 'denied' || choice === 'full') {
    const refusal = refusals[choice]
    result.set('error', refusal.error)
    result.set('error_code', refusal.code)
  } else return invalid
  return { status: 303, location: redirect + '?' + result.toString() }
}

const day = 86_400_000
interface Session {
  deviceId: string
  employee: Employee
  absolute: number
  rolling: number
  revoked: boolean
  refresh: string
  access: string
  expires: number
}

/** Isolated runtime state for one simulated dev issuer. */
export class MockGrants {
  private readonly keys = generateKeyPairSync('ed25519')
  readonly verificationKey = this.keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  readonly controls = { clientVersion: '', version: 1, offlineHours: 8, unavailable: false, incompatible: false, revoked: false }

  private signed(data: object) {
    const signature = sign(null, Buffer.from(JSON.stringify(data)), this.keys.privateKey).toString('base64url')
    return { status: 200, body: { ok: true, data, signature } }
  }

  private readonly grants = new Map<string, Grant>()
  private readonly sessions = new Map<string, Session>()
  private readonly refreshes = new Map<string, Session>()

  private issue(session: Session) {
    const access = opaque()
    const refresh = opaque()
    const expiresIn = 7200
    if (session.access) this.sessions.delete(session.access)
    session.access = digest(access)
    session.refresh = digest(refresh)
    session.expires = Date.now() + expiresIn * 1000
    this.sessions.set(session.access, session)
    this.refreshes.set(session.refresh, session)
    return { status: 200, body: { token_type: 'Bearer', access_token: access, expires_in: expiresIn, refresh_token: refresh } }
  }

  private exchange(form: URLSearchParams) {
    if (field(form, 'client_id') !== client) return invalid
    const deviceId = field(form, 'device_id')
    if (field(form, 'grant_type') === 'refresh_token') {
      const key = digest(field(form, 'refresh_token'))
      const session = this.refreshes.get(key)
      if (!session || session.revoked || session.rolling <= Date.now()) return invalidGrant
      if (key !== session.refresh) {
        session.revoked = true
        return invalidGrant
      }
      if (deviceId !== session.deviceId) return invalidGrant
      return this.issue(session)
    }
    if (field(form, 'grant_type') !== 'authorization_code') return invalid
    if (!deviceId) return invalid
    const key = digest(field(form, 'code'))
    const grant = this.grants.get(key)
    const verifier = field(form, 'code_verifier')
    if (!grant || grant.redirect !== field(form, 'redirect_uri') || !/^[\w.~-]{43,128}$/.test(verifier)
      || digest(verifier) !== grant.challenge) return invalidGrant
    this.grants.delete(key)
    const now = Date.now()
    return this.issue({
      employee: grant.employee, deviceId, absolute: now + 90 * day, rolling: now + 30 * day,
      revoked: false, refresh: '', access: '', expires: 0,
    })
  }

  /** Dispatch a parsed request without making outbound calls.
   * @param url - Listener-relative request.
   * @param form - Form fields for POST, absent for GET.
   * @param authorization - Incoming bearer header.
   * @param requestId - Public correlation identifier.
   * @param nonce - Current desktop verification challenge.
   * @returns Browser redirect, confirmation page or API response.
   */
  respond(url: URL, form: URLSearchParams | undefined, authorization: string | undefined, requestId: string, nonce: string) {
    for (const [key, grant] of this.grants) if (grant.expires <= Date.now()) this.grants.delete(key)
    const path = url.pathname
    if (path === '/api/lify/auth/authorize') return authorize(url.searchParams, form, this.grants)

    const failure = (status: number, code: string) =>
      ({ status, body: { ok: false, requestId, message: 'Mock request refused', details: { code } } })
    if (this.controls.unavailable) return failure(503, 'SERVICE_UNAVAILABLE')
    if (this.controls.incompatible) return failure(426, 'CLIENT_VERSION_UNSUPPORTED')
    if (path === '/api/lify/auth/availability' && !form) return { status: 200, body: { ok: true } }
    if (path === '/api/lify/auth/token') return form ? this.exchange(form) : invalid
    const token = authorization?.match(/^Bearer ([\w-]{43})$/i)?.[1]
    const session = token && this.sessions.get(digest(token))
    if (!session) return failure(401, 'SESSION_EXPIRED')
    if (path === '/api/lify/auth/revoke' && form) {
      session.revoked = true
      return { status: 200, body: { ok: true } }
    }
    if (this.controls.revoked) session.revoked = true
    if (session.revoked) return failure(401, 'SESSION_REVOKED')
    if (session.rolling <= Date.now()) return failure(401, 'SESSION_EXPIRED')
    if (session.expires <= Date.now()) return failure(401, 'ACCESS_TOKEN_EXPIRED')
    if (form && path === '/api/lify/auth/activity') {
      session.rolling = Math.min(session.absolute, Date.now() + 30 * day)
      return { status: 200, body: { ok: true } }
    }
    if (form) return failure(404, 'NOT_FOUND')
    const profile = employees[session.employee]
    const success = (data: object) => ({ status: 200, body: { ok: true, data } })
    switch (path) {
      case '/api/lify/auth/me': return success(profile)
      case '/api/lify/client/config': return this.signed({
        ...config, kind: 'config', issuer: url.origin, userId: profile.user.userId, deviceId: session.deviceId,
        version: this.controls.version, offlineHours: this.controls.offlineHours,
      })
      case '/api/lify/auth/session': {
        if (!nonce) return invalid
        const issuedAt = Date.now()
        return this.signed({
          kind: 'offline', issuer: url.origin, environment: 'dev', deviceId: session.deviceId,
          userId: profile.user.userId, canUseLify: true, configVersion: this.controls.version, nonce,
          name: profile.user.displayName, department: profile.user.departments.find(d => d.isPrimary)?.name ?? '',
          issuedAt, expiresAt: Math.min(session.rolling, issuedAt + this.controls.offlineHours * 3_600_000),
        })
      }
      default: return failure(404, 'NOT_FOUND')
    }
  }
}
