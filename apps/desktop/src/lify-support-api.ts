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
/** Feedback payload version announced by the main process after diagnostics. */
export const feedbackProtocol = 2
/** Maximum file count and combined decoded bytes in one feedback submission. */
export const feedbackMediaLimits = { count: 5, total: 50 * 1024 * 1024 }
/** Media families accepted by the picker and retained as download-only attachments. */
export const feedbackMediaType = z.string().max(127).regex(/^(?:(?:image|video)\/[a-z0-9][a-z0-9.+_-]*|application\/octet-stream)$/)
const media = z.strictObject({
  name: z.string().min(1).max(255).regex(/^[^/\\\p{Cc}]+$/u),
  type: feedbackMediaType,
  base64: z.string().min(4).max(4 * Math.ceil(feedbackMediaLimits.total / 3)).regex(/^[A-Za-z0-9+/]+={0,2}$/)
    .refine(value => value.length % 4 === 0),
})
const mediaList = z.array(media).min(1).max(feedbackMediaLimits.count).refine((files) => {
  return files.reduce((bytes, { base64 }) => {
    return bytes + base64.length * 3 / 4 - (base64.endsWith('==') ? 2 : Number(base64.endsWith('=')))
  }, 0) <= feedbackMediaLimits.total
})
const draft = z.strictObject({
  category: z.enum(['feature', 'bug', 'model', 'skill', 'other']),
  body: z.string().trim().min(1).max(4000), media: mediaList.optional(),
})
/** Mock and client agree on the exact upload fields. The server derives identity from the login. */
export const feedbackPayload = draft.extend({ client: metadata, diagnostics: report })
/** Commands accepted by the main process. */
export const command = z.strictObject({
  epoch: z.number().int(),
  action: z.union([z.enum(['check', 'export']), draft]),
})
/** Results of a manual check, without employee or endpoint identifiers. */
export type DiagnosticReport = z.infer<typeof report>
/** Commands from the isolated account page. */
export type SupportCommand = z.infer<typeof command>
/** Localized by the account page. */
export type SupportResult = { report: DiagnosticReport; feedbackProtocol?: typeof feedbackProtocol } | { receipt: string }
  | { status: 'cancelled' | 'saved' | 'invalid' | 'unconfirmed' | 'failed' | 'denied' | 'rejected' }
