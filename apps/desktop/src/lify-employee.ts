/** Online employee commands. Only projected fields leave the desktop main process. */
import { localDeviceLabel } from './lify-device-label.ts'
import { z } from 'zod'

const text = z.string().trim().min(1)
const avatar = z.string().max(3_000_000).regex(/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+={0,2}$/i)
  .nullish().catch(undefined)
const id = z.string().regex(/^[\w-]{1,128}$/)
const command = z.union([
  z.enum(['summary', 'details', 'others', 'profile', 'admin']),
  z.object({ revoke: id }).strict(),
])
const success = z.object({ ok: z.literal(true) })
const identity = success.extend({
  data: z.object({
    user: z.object({
      userId: text, displayName: text, employeeNo: text.nullable(), email: text.nullable(), position: text.nullable(),
      avatarUrl: avatar, primaryDepartmentId: text.nullable(),
      departments: z.array(z.object({ id: text, name: text, path: text, isPrimary: z.boolean() })),
    }).refine((user) => {
      const primary = user.departments.filter(d => d.isPrimary)
      return primary.length <= 1 && (primary[0]?.id ?? null) === user.primaryDepartmentId
        && new Set(user.departments.map(d => d.id)).size === user.departments.length
    }),
    permissions: z.object({ canUseLify: z.literal(true), canManageLify: z.boolean() }),
  }),
})
const inventory = success.extend({
  data: z.object({
    limit: z.number().int().positive(),
    devices: z.array(z.object({ id, name: text, current: z.boolean(), lastActiveAt: z.iso.datetime() })),
  }).refine(({ devices }) => devices.filter(d => d.current).length === 1
    && new Set(devices.map(d => d.id)).size === devices.length),
})
const link = success.extend({ data: z.object({ ticket: z.string().regex(/^[\w-]{43}$/) }) })

interface Access {
  base: string
  userId: string
  token: string
  signal: AbortSignal
  valid(): boolean
  check(): Promise<void>
  open(url: string): Promise<void>
}

/** Run a single renderer command against the captured online session.
 * @param input - Untrusted IPC argument.
 * @param access - Main-process session and lifetime checks.
 * @returns Display data or a bounded outcome without credentials or browser links.
 */
export async function employeeCommand(input: unknown, access: Access) {
  const parsed = command.safeParse(input)
  if (!parsed.success) return { error: 'denied' }
  const action = parsed.data
  const mutation = typeof action === 'object' || action === 'others'
  const signal = AbortSignal.any([access.signal, AbortSignal.timeout(15_000)])
  let error = mutation ? 'unconfirmed' : 'unavailable'
  async function request(path: string, body?: URLSearchParams): Promise<unknown> {
    if (!access.valid()) return
    const response = await fetch(access.base + '/auth/' + path, {
      ...(body ? { method: 'POST', body } : {}), signal, redirect: 'error', credentials: 'omit',
      headers: { Authorization: 'Bearer ' + access.token },
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 403) error = 'denied'
      if (access.valid() && [401, 403, 426].includes(response.status)) await access.check()
      return
    }
    const data: unknown = await response.json()
    return access.valid() ? data : undefined
  }
  try {
    if (action === 'admin' || action === 'profile') {
      const result = link.safeParse(await request('portal-link', new URLSearchParams({ target: action })))
      if (!result.success || !access.valid()) return { error }
      await access.open(access.base + '/portal/visit?ticket=' + result.data.data.ticket)
      return { ok: true }
    }
    if (mutation) {
      const path = typeof action === 'object' ? action.revoke + '/revoke' : 'revoke-others'
      if (!success.safeParse(await request('devices/' + path, new URLSearchParams())).success) return { error }
    }
    const result = identity.safeParse(await request(action === 'summary' ? 'me?include=avatar' : 'me'))
    if (!result.success || result.data.data.user.userId !== access.userId) return { error }
    const { user, permissions } = result.data.data
    const summary = {
      name: user.displayName, department: user.departments.find(d => d.isPrimary)?.name,
      manager: permissions.canManageLify,
    }
    if (action === 'summary') return { summary: { ...summary, avatarUrl: user.avatarUrl ?? null } }
    const list = inventory.safeParse(await request('devices'))
    if (!list.success || !access.valid()) return { error }
    const local = await localDeviceLabel()
    if (!access.valid()) return { error }
    return { details: {
      ...summary, employeeNo: user.employeeNo, email: user.email, position: user.position,
      departments: user.departments.map(({ path, isPrimary }) => ({ path, isPrimary })),
      limit: list.data.data.limit,
      devices: list.data.data.devices.map(device => device.current ? { ...device, ...local } : device),
    } }
  } catch {
    return { error }
  }
}
