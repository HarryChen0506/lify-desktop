/** The managed profile controls built-in providers without disabling personal tools. */
import { expect, it, vi } from 'vitest'
import { employeeModels, enterpriseOverlay } from '../src/lify-models.ts'
import { lifyEndpoint } from '../src/lify-endpoint.ts'

vi.mock('electron', () => ({ dialog: {} }))

it.each([false, true])('keeps official services off with personal model opt-in set to %s', (personal) => {
  const overlay = enterpriseOverlay('internal', personal)
  const disabled = overlay.filter(row => 'disabled' in row).map(row => row.id)
  for (const id of [
    'deepseek-auth', 'deepseek-account', 'llm-deepseek-account', 'ui-account-notifications', 'command-feedback',
    'desktop-product-telemetry', 'product-analytics', 'session-telemetry-otel', 'web-search-deepseek', 'web-deepseek-api',
  ]) expect(disabled).toContain(id)
  for (const id of ['llm-pi-ai', 'llm-deepseek', 'ui-settings-models']) expect(disabled.includes(id)).toBe(!personal)
  for (const id of ['tool-skill', 'tool-web', 'tool-fs', 'tool-bash', 'web-fetch-http', 'ui-plugin-manager', 'mcp-resources']) {
    expect(disabled).not.toContain(id)
  }
  expect(overlay).toContainEqual({ id: 'agent-default-model', config: { provider: 'lify', model: 'internal' } })
})

it('restricts search to deployment endpoints and reserves loopback for development', () => {
  for (const url of ['https://example.invalid:443/', 'http://127.0.0.1:8080/', 'http://10.0.0.1:80/search?q=secret']) {
    expect(() => lifyEndpoint(url, 'test')).toThrow()
  }
  expect(lifyEndpoint('https://10.0.0.1:8080/search', 'prod').pathname).toBe('/search')
})

it('projects only employee model display fields and keeps explicit capability flags', () => {
  const model = {
    id: 'local', name: 'Local', source: 'internal' as const, contextWindow: 128000, providerName: 'Lify',
    supportsImages: false, supportsTools: true, maxOutputTokens: 8192,
    reasoning: { levels: ['high' as const], defaultEffort: 'high' as const },
  }
  const policy = { defaultModel: 'local', models: [{ ...model, privateField: 'excluded' }], searchURL: 'excluded' }
  expect(employeeModels(policy)).toStrictEqual({ defaultModel: 'local', models: [model] })
  expect(employeeModels({ models: [], defaultModel: null })).toEqual({ models: [], defaultModel: null })
})
