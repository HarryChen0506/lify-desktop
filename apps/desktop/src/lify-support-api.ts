/** Serializable support commands and reports for the isolated account page. */
import { z } from 'zod'

const status = z.enum(['ok', 'failed', 'missing', 'offline'])
/** Public build identifiers shared with feedback. */
export const metadata = z.strictObject({
  version: z.string().regex(/^[\w.+-]{1,100}$/), environment: z.enum(['dev', 'test', 'prod']),
  platform: z.enum(['darwin', 'win32', 'linux']), arch: z.enum(['arm64', 'x64', 'ia32']),
})
/** Complete diagnostic export allowlist. */
export const report = metadata.extend({
  checkedAt: z.iso.datetime(), checks: z.strictObject({
    portal: status, authorization: status, gateway: status, models: status, search: status,
    directory: status, storage: status, loopback: status,
  }),
})
const draft = z.strictObject({
  category: z.enum(['feature', 'bug', 'model', 'skill', 'other']),
  body: z.string().trim().min(1).max(4000), requestId: z.uuid().optional(),
  screenshot: z.string().max(2796204).regex(/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/).refine((value) => {
    if (value.length < 44 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]{32}/.test(value)) return false
    const length = value.length * 3 / 4 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0)
    if (length > 2097152) return false
    const header = Uint8Array.from(atob(value.slice(0, 32)), char => char.charCodeAt(0))
    const view = new DataView(header.buffer)
    if (view.getUint32(12) !== 0x49484452) return false
    if (view.getUint32(8) !== 13) return false
    const pixels = view.getUint32(16) * view.getUint32(20)
    return pixels > 0 && pixels <= 16000000
  }).optional(),
})
/** Mock and client agree on the exact upload fields. The server derives identity from the login. */
export const feedbackPayload = draft.extend({ client: metadata, diagnostics: report.optional() })
/** Commands accepted by the main process. */
export const command = z.strictObject({
  epoch: z.number().int(),
  action: z.union([z.enum(['check', 'export']), draft.extend({ attach: z.boolean() })]),
})
/** Results of a manual check, without employee or endpoint identifiers. */
export type DiagnosticReport = z.infer<typeof report>
/** Commands from the isolated account page. */
export type SupportCommand = z.infer<typeof command>
/** Localized by the account page. */
export type SupportResult = { report: DiagnosticReport } | { receipt: string }
  | { status: 'cancelled' | 'saved' | 'invalid' | 'unconfirmed' | 'failed' | 'denied' | 'rejected' }
