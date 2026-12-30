/** The main process owns consent and exchanges login credentials for single-call grants. */
import { dialog, type BrowserWindow } from 'electron'
import { z } from 'zod'
import type { DesktopHostChannel } from './host-process.ts'
import type { VerifiedPolicy } from './lify-policy-client.ts'

const request = z.object({
  type: z.literal('lify-grant'), id: z.uuid(), model: z.string().max(80), session: z.string().max(256).optional(),
})
const cancel = z.object({ type: z.literal('lify-cancel'), id: z.uuid() })

/** Non-secret Host restrictions applied after the employee's personal profile.
 * @param primary - Signed internal model, absent when no route is available.
 * @param personal - Explicit source-development opt-in to personal provider settings.
 * @returns Overlay entries for this launch.
 */
export function enterpriseOverlay(primary: string | null, personal: boolean) {
  const disabled = [
    'deepseek-account', 'deepseek-auth', 'session-title-llm', 'command-feedback', 'message-feedback', 'ui-message-feedback',
    'desktop-product-telemetry', 'product-analytics', 'session-telemetry-otel', 'ui-account-notifications',
    'ui-settings-web-search',
    'llm-deepseek-account', 'web-search-deepseek', 'web-deepseek-api', 'mcp-account', 'ui-connector-account',
    'plugin-package-inventory-deepseek', 'deepseek-chat-import',
    ...personal ? [] : ['llm-deepseek', 'llm-pi-ai', 'ui-settings-models'],
  ]
  return [
    ...disabled.map(id => ({ id, disabled: true })),
    { id: 'web', config: { searchProvider: 'searxng', fetchProvider: 'http' } },
    { id: 'agent-default-model', config: { provider: 'lify', model: primary ?? 'unavailable' } },
  ]
}

interface Authority {
  policy: VerifiedPolicy['settings']
  signal: AbortSignal
  language(): string
  window(): BrowserWindow | undefined
  issue(model: string, signal: AbortSignal): Promise<string | undefined>
}

/** Bind consent to this Host and session. Changing to internal inference clears the external approval.
 * @param authority - Captured employee policy and main-process access checks.
 * @returns Private child IPC handler.
 */
export function modelChannel(authority: Authority): DesktopHostChannel {
  const consent = new Map<string, string>()
  const pending = new Map<string, AbortController>()
  async function grant(model: string, session: string | undefined, signal: AbortSignal) {
    const route = authority.policy.models.find(item => item.id === model)
    if (!route || signal.aborted) return
    if (route.source === 'internal') {
      if (session) consent.delete(session)
    } else if (!session || consent.get(session) !== model) {
      const window = authority.window()
      if (!window || window.isDestroyed()) return
      const zh = authority.language() === 'zh-CN'
      const result = await dialog.showMessageBox(window, {
        signal, type: 'warning', defaultId: 0, cancelId: 0,
        buttons: zh ? ['取消', '允许本次对话外发'] : ['Cancel', 'Allow for this conversation'],
        message: (zh ? '确认使用外部模型 · ' : 'Use external model · ') + route.name,
        detail: zh ? '提问、文件、工具结果、记忆及已有对话上下文可能发送给外部供应商。请确认公司允许外发这些数据。'
          : 'Prompts, files, tool results, memory and earlier conversation context may reach an external provider. Check company policy before sending.',
      })
      if (result.response !== 1) return 'cancelled'
      signal.throwIfAborted()
      if (session) consent.set(session, model)
    }
    return authority.issue(model, signal)
  }
  return {
    attach(child, host) {
      return (message) => {
        const stop = cancel.safeParse(message)
        if (stop.success) { pending.get(stop.data.id)?.abort(); return true }
        const parsed = request.safeParse(message)
        if (!parsed.success) return false
        const { id, model, session } = parsed.data
        if (pending.has(id)) return true
        const controller = new AbortController()
        pending.set(id, controller)
        const signal = AbortSignal.any([authority.signal, controller.signal])
        void grant(model, session, signal).catch(() => undefined).then((ticket) => {
          pending.delete(id)
          if (signal.aborted || host.stopping() || !child.connected) return
          child.send({ type: 'lify-grant-result', id, ticket: ticket ?? null }, (error) => {
            if (error && !host.stopping()) host.fail(error)
          })
        })
        return true
      }
    },
  }
}
