/** The main process exchanges login credentials for single-call grants. */
import { z } from 'zod'
import type { DesktopHostChannel } from './host-process.ts'
import type { VerifiedPolicy } from './lify-policy-client.ts'

const request = z.object({
  type: z.literal('lify-grant'), id: z.uuid(), model: z.string().max(80),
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

/**
 * Select only model metadata for the employee settings page.
 * @param policy - Verified settings for this workspace.
 * @returns The enterprise default and displayable fields in policy order.
 */
export function employeeModels(policy: Pick<VerifiedPolicy['settings'], 'models' | 'defaultModel'>) {
  return {
    defaultModel: policy.defaultModel,
    models: policy.models.map(({ id, name, providerName, source, contextWindow, maxOutputTokens, supportsImages, supportsTools, reasoning }) => ({
      id, name, providerName, source, contextWindow, maxOutputTokens, supportsImages, supportsTools, reasoning,
    })),
  }
}

interface Authority {
  policy: VerifiedPolicy['settings']
  signal: AbortSignal
  issue(model: string, signal: AbortSignal): Promise<string | undefined>
}

/** Only request a single-call grant for a model in the signed employee policy.
 * @param authority - Captured employee policy and main-process access checks.
 * @returns Private child IPC handler.
 */
export function modelChannel(authority: Authority): DesktopHostChannel {
  const pending = new Map<string, AbortController>()
  async function grant(model: string, signal: AbortSignal) {
    const route = authority.policy.models.find(item => item.id === model)
    if (!route || signal.aborted) return
    return authority.issue(model, signal)
  }
  return {
    attach(child, host) {
      return (message) => {
        const stop = cancel.safeParse(message)
        if (stop.success) { pending.get(stop.data.id)?.abort(); return true }
        const parsed = request.safeParse(message)
        if (!parsed.success) return false
        const { id, model } = parsed.data
        if (pending.has(id)) return true
        const controller = new AbortController()
        pending.set(id, controller)
        const signal = AbortSignal.any([authority.signal, controller.signal])
        void grant(model, signal).catch(() => undefined).then((ticket) => {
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
