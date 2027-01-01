/** Each loopback listener owns a separate set of single-use grants and sessions. */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import type { z } from 'zod'
import { feedbackPayload } from '../../src/lify-support-api.ts'
import { config, employees, refusals } from './examples.ts'

type Employee = keyof typeof employees
interface Grant {
  employee: Employee
  replace: string
  fingerprint: string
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
function authorize(
  params: URLSearchParams, decision: URLSearchParams | undefined,
  grants: Map<string, Grant>, active: (key: Employee) => Session[], limit: number,
) {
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
    const fingerprint = field(params, 'device_hint')
    const replace = field(decision, 'replace')
    const devices = active(choice)
    if (devices.length >= limit && !devices.some(d => digest(d.deviceId) === fingerprint) && !replace) {
      const options = devices.map(d => `<button name="replace" value="${d.id}">${d.name} · ${new Date(d.lastActiveAt).toISOString()}</button>`)
      return { status: 200, html: `<!doctype html><meta charset="utf-8"><h1>设备已满，请选择要退出的设备 / Choose a device to sign out</h1>
        <form method="post"><input type="hidden" name="choice" value="${choice}">${options.join('')}</form>
        <form method="post"><button name="choice" value="cancel">取消 / Cancel</button></form>` }
    }
    if (replace && !devices.some(d => d.id === replace)) return invalid
    const code = opaque()
    grants.set(digest(code), { employee: choice, replace, fingerprint, redirect, challenge, expires: Date.now() + 60_000 })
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
  id: string
  name: string
  lastActiveAt: number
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
  readonly controls = {
    rejectFeedback: false, noModels: false, search: false, failSearch: false, failModel: false, streamDelay: 15,
    deviceLimit: 5, clientVersion: '', version: 1, offlineHours: 24, unavailable: false, incompatible: false, revoked: false }

  private signed(data: object) {
    const signature = sign(null, Buffer.from(JSON.stringify(data)), this.keys.privateKey).toString('base64url')
    return { status: 200, body: { ok: true, data, signature } }
  }

  private readonly grants = new Map<string, Grant>()
  private readonly sessions = new Map<string, Session>()
  private readonly refreshes = new Map<string, Session>()

  tools = { search: false, fetch: false, read: false }
  readonly feedback: { id: string; employee: string; submission: z.infer<typeof feedbackPayload> }[] = []
  searches = 0
  streams = 0

  /** Recheck the current login between streamed chunks.
   * @param device - Session identifier returned by admission.
   * @returns Whether the login still has model access.
   */
  canStream(device: string) {
    if (this.controls.revoked || this.controls.unavailable || this.controls.noModels) return false
    return [...this.sessions.values()].some(s => s.id === device && !s.revoked && s.rolling > Date.now())
  }

  private readonly calls = new Map<string, { session: Session; model: string; expires: number }>()
  private models(employee: Employee) {
    return config.models.filter(m => !this.controls.noModels && (m.source === 'internal' || employee === 'engineer'))
  }

  /** Consume a single inference grant before dispatch.
   * @param authorization - Model-only bearer header.
   * @param model - Requested route.
   * @returns Metering identity or no admission.
   */
  admit(authorization: string | undefined, model: string) {
    const key = digest(authorization?.match(/^Bearer ([\w-]{43})$/)?.[1] ?? '')
    const grant = this.calls.get(key)
    this.calls.delete(key)
    if (!grant || grant.model !== model || grant.expires <= Date.now() || this.controls.revoked || this.controls.unavailable) return
    const { session } = grant
    const route = this.models(session.employee).find(m => m.id === model)
    if (!route || session.revoked || session.rolling <= Date.now()) return
    const { user } = employees[session.employee]
    return { user: user.userId, department: user.primaryDepartmentId, device: session.id, model, source: route.source }
  }

  private readonly tickets = new Map<string, { session: Session; target: string; expires: number }>()

  constructor() {
    for (const employee of ['engineer', 'manager'] as const) {
      for (const [index, name] of ['Office Mac', 'Windows PC'].entries()) {
        const now = Date.now()
        const access = opaque()
        this.sessions.set(access, {
          employee, name, access, id: opaque(), deviceId: opaque(), lastActiveAt: now - (index + 1) * day,
          absolute: now + 90 * day, rolling: now + 30 * day, revoked: false, refresh: '', expires: 0,
        })
      }
    }
  }

  private active(employee: Employee) {
    return [...this.sessions.values()].filter(d => d.employee === employee && !d.revoked && d.rolling > Date.now())
  }

  private visit(key: string, form?: URLSearchParams) {
    const link = this.tickets.get(key)
    const page = (status: number, text: string) => ({ status, html: '<!doctype html><meta charset="utf-8">' + text })
    if (!link || link.session.revoked || link.session.rolling <= Date.now() || this.controls.revoked) {
      return page(410, '链接已失效 / Link expired')
    }
    const choice = form && field(form, 'account')
    if (choice === 'cancel') {
      this.tickets.delete(key)
      return page(200, '已取消 / Cancelled')
    }
    if (!choice || choice !== link.session.employee) {
      const buttons = Object.entries(employees).map(([id, p]) => `<button name="account" value="${id}">${p.user.displayName}</button>`)
      return page(choice ? 409 : 200, `<h1>${choice ? '账号不一致，请切换账号或取消 / Account mismatch. Switch accounts or cancel' : '模拟浏览器登录 / Mock browser sign-in'}</h1>
        <form method="post">${buttons.join('')}<button name="account" value="cancel">取消 / Cancel</button></form>`)
    }
    this.tickets.delete(key)
    const rights = employees[choice].permissions
    if (!rights.canUseLify || (link.target === 'admin' && !rights.canManageLify)) return page(403, '无权限 / Access denied')
    return page(200, '<h1>Lify Dev · ' + (link.target === 'admin' ? '管理后台 / Administration'
      : '个人中心 · 资料与密码 / Profile and password') + '</h1>')
  }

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
    if (grant.fingerprint && grant.fingerprint !== digest(deviceId)) return invalidGrant
    const devices = this.active(grant.employee)
    const previous = devices.find(d => d.deviceId === deviceId)
    const replace = previous ?? (devices.length >= this.controls.deviceLimit ? devices.find(d => d.id === grant.replace) : undefined)
    if (devices.length - Number(!!replace) >= this.controls.deviceLimit) {
      return { status: 409, body: { error: 'access_denied', error_code: 'DEVICE_LIMIT_EXCEEDED' } }
    }
    if (replace) replace.revoked = true
    return this.issue({
      id: opaque(), name: 'Lify Desktop', lastActiveAt: now,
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
    if (path === '/api/lify/auth/authorize') return authorize(url.searchParams, form, this.grants, key => this.active(key), this.controls.deviceLimit)

    const failure = (status: number, code: string) =>
      ({ status, body: { ok: false, requestId, message: 'Mock request refused', details: { code } } })
    if (this.controls.unavailable) return failure(503, 'SERVICE_UNAVAILABLE')
    if (this.controls.incompatible) return failure(426, 'CLIENT_VERSION_UNSUPPORTED')
    if (path === '/api/lify/auth/availability' && !form) return { status: 200, body: { ok: true } }
    if (path === '/api/lify/auth/token') return form ? this.exchange(form) : invalid
    for (const [key, ticket] of this.tickets) if (ticket.expires <= Date.now()) this.tickets.delete(key)
    if (path === '/api/lify/portal/visit') return this.visit(digest(field(url.searchParams, 'ticket')), form)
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
      session.lastActiveAt = Date.now()
      session.rolling = Math.min(session.absolute, Date.now() + 30 * day)
      return { status: 200, body: { ok: true } }
    }
    const profile = employees[session.employee]
    const success = (data: object) => ({ status: 200, body: { ok: true, data } })
    if (path === '/api/lify/client/model-status' && !form) {
      if (this.controls.failModel) return failure(503, 'GATEWAY_UNAVAILABLE')
      return { status: 200, body: { data: this.models(session.employee).map(({ id }) => ({ id })) } }
    }
    const withMedia = path === '/api/lify/feedback/media'
    if ((withMedia || path === '/api/lify/feedback/report') && form) {
      const field = form.get('payload')
      if (!field || this.controls.rejectFeedback) return failure(400, 'FEEDBACK_REJECTED')
      let value: unknown
      try { value = JSON.parse(field) }
      catch { return invalid }
      const result = feedbackPayload.safeParse(value)
      if (!result.success || result.data.client.environment !== 'dev' || Boolean(result.data.media) !== withMedia) return invalid
      this.feedback.push({ id: requestId, employee: profile.user.userId, submission: result.data })
      return success({ id: requestId })
    }
    if (path === '/api/lify/auth/model-grant' && form) {
      for (const [key, grant] of this.calls) if (grant.expires <= Date.now()) this.calls.delete(key)
      const model = field(form, 'model')
      if (!this.models(session.employee).some(m => m.id === model)) return failure(403, 'MODEL_FORBIDDEN')
      const ticket = opaque()
      this.calls.set(digest(ticket), { session, model, expires: Date.now() + 60_000 })
      return success({ ticket })
    }
    if (path === '/api/lify/auth/portal-link' && form) {
      const target = field(form, 'target')
      if (!['profile', 'admin'].includes(target)) return invalid
      if (target === 'admin' && !profile.permissions.canManageLify) return failure(403, 'FORBIDDEN')
      const ticket = opaque()
      this.tickets.set(digest(ticket), { session, target, expires: Date.now() + 60_000 })
      return success({ ticket })
    }
    const devices = this.active(session.employee)
    if (path === '/api/lify/auth/devices' && !form) {
      return success({ limit: this.controls.deviceLimit, devices: devices.map(d => ({
        id: d.id, name: d.name, current: d === session, lastActiveAt: new Date(d.lastActiveAt).toISOString(),
      })) })
    }
    if (form && path === '/api/lify/auth/devices/revoke-others') {
      for (const device of devices) if (device !== session) device.revoked = true
      return success({})
    }
    const id = path.match(/^\/api\/lify\/auth\/devices\/([\w-]+)\/revoke$/)?.[1]
    if (form && id) {
      const device = devices.find(d => d.id === id)
      if (!device || device === session) return failure(403, 'FORBIDDEN')
      device.revoked = true
      return success({})
    }
    if (form) return failure(404, 'NOT_FOUND')
    switch (path) {
      case '/api/lify/auth/me': {
        if (url.searchParams.get('include') === 'avatar') return success(profile)
        const { avatarUrl: _avatarUrl, ...user } = profile.user
        return success({ ...profile, user })
      }
      case '/api/lify/client/config': return this.signed({
        ...config, models: this.models(session.employee), defaultModel: this.controls.noModels ? null : config.defaultModel,
        ...(this.controls.search ? { searchURL: url.origin + '/searxng/search' } : {}),
        deviceLimit: this.controls.deviceLimit, kind: 'config', issuer: url.origin, userId: profile.user.userId, deviceId: session.deviceId,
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
