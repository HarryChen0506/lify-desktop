/** Each loopback listener owns a separate set of single-use grants and sessions. */
import { createHash, randomBytes } from 'node:crypto'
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

/** Isolated runtime state for one simulated dev issuer. */
export class MockGrants {
  private readonly grants = new Map<string, Grant>()
  private readonly sessions = new Map<string, { employee: Employee; expires: number; revoked: boolean }>()

  private exchange(form: URLSearchParams) {
    if (field(form, 'grant_type') !== 'authorization_code' || field(form, 'client_id') !== client) return invalid
    const key = digest(field(form, 'code'))
    const grant = this.grants.get(key)
    const verifier = field(form, 'code_verifier')
    if (!grant || grant.redirect !== field(form, 'redirect_uri') || !/^[\w.~-]{43,128}$/.test(verifier)
      || digest(verifier) !== grant.challenge) return invalidGrant
    this.grants.delete(key)
    const access = opaque()
    const expiresIn = 7200
    this.sessions.set(digest(access), { employee: grant.employee, expires: Date.now() + expiresIn * 1000, revoked: false })
    return { status: 200, body: { token_type: 'Bearer', access_token: access, expires_in: expiresIn, refresh_token: opaque() } }
  }

  /** Dispatch a parsed request without making outbound calls.
   * @param url - Listener-relative request.
   * @param form - Form fields for POST, absent for GET.
   * @param authorization - Incoming bearer header.
   * @param requestId - Public correlation identifier.
   * @returns Browser redirect, confirmation page or API response.
   */
  respond(url: URL, form: URLSearchParams | undefined, authorization: string | undefined, requestId: string) {
    for (const [key, grant] of this.grants) if (grant.expires <= Date.now()) this.grants.delete(key)
    const path = url.pathname
    if (path === '/api/lify/auth/authorize') return authorize(url.searchParams, form, this.grants)
    if (path === '/api/lify/auth/token') return form ? this.exchange(form) : invalid

    const failure = (status: number, code: string) =>
      ({ status, body: { ok: false, requestId, message: 'Mock request refused', details: { code } } })
    const token = authorization?.match(/^Bearer ([\w-]{43})$/i)?.[1]
    const session = token && this.sessions.get(digest(token))
    if (!session) return failure(401, 'SESSION_EXPIRED')
    if (path === '/api/lify/auth/revoke' && form) {
      session.revoked = true
      return { status: 200, body: { ok: true } }
    }
    if (session.revoked) return failure(401, 'SESSION_REVOKED')
    if (session.expires <= Date.now()) return failure(401, 'ACCESS_TOKEN_EXPIRED')
    if (form) return failure(404, 'NOT_FOUND')
    const profile = employees[session.employee]
    const success = (data: object) => ({ status: 200, body: { ok: true, data } })
    switch (path) {
      case '/api/lify/auth/me': return success(profile)
      case '/api/lify/client/config': return success(config)
      case '/api/lify/auth/session': return success({
        userId: profile.user.userId, canUseLify: profile.permissions.canUseLify,
        configVersion: config.version, offlineCredentialRequired: false,
      })
      default: return failure(404, 'NOT_FOUND')
    }
  }
}
