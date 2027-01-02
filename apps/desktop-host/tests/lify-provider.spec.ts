/** Exercise employee routes without contacting any external provider. */
import { Context } from '@deepseek-ai/cordis'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, onTestFinished, expect, it, vi } from 'vitest'
import { LifyAdapter, modelPreference, searxng } from '../src/lify-provider.ts'

afterEach(() => { vi.unstubAllGlobals() })

async function collect<T>(stream: AsyncIterable<T>) {
  const chunks: T[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

const endpoint = 'https://mock.invalid/api/lify/v1/chat/completions'
const model = 'local'
const options = { provider: 'lify', model, messages: [] }
const routes = { endpoint, locale: 'en', models: [
  { id: model, source: 'internal' as const, contextWindow: 8192, name: 'Local' },
  { id: 'other', source: 'external' as const, contextWindow: 8192, name: 'Other', providerName: 'Cloud' },
] }

it('restores only the employee’s last allowed choice and refreshes open pickers', () => {
  const ctx = new Context()
  const root = mkdtempSync(join(tmpdir(), 'lify-model-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }); return ctx.fiber.dispose() })
  const changed = vi.fn()
  ctx.on('llm/models-updated', changed)
  const store = modelPreference(ctx, root, routes.models)
  expect(store.current()).toBeUndefined()
  store.save({ provider: 'lify', model: 'other' })
  store.save({ provider: 'lify', model: 'unknown' })
  expect(changed).toHaveBeenCalledExactlyOnceWith('lify')
  expect(store.current()).toEqual({ provider: 'lify', model: 'other' })
  expect(modelPreference(ctx, root, routes.models).current()).toEqual(store.current())
  expect(modelPreference(ctx, root, routes.models.slice(0, 1)).current()).toBeUndefined()
  expect(modelPreference(ctx, mkdtempSync(join(root, 'other-')), routes.models).current()).toBeUndefined()
})

it('denies missing routes before authorization and never dispatches denied external requests', async () => {
  const authorize = vi.fn(async () => null)
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  const adapter = new LifyAdapter(routes, authorize)
  await expect(collect(adapter.stream({ ...options, model: 'unknown' }))).rejects.toMatchObject({ code: 'UNKNOWN_MODEL' })
  expect(authorize).not.toHaveBeenCalled()
  await expect(collect(adapter.stream({ ...options, model: 'other' }))).rejects.toMatchObject({ code: 'AUTH' })
  expect(await adapter.listModels('lify')).toMatchObject([{ id: model }, { id: 'other', provider: 'lify', displayGroup: 'Cloud' }])
  expect(send).not.toHaveBeenCalled()
})

it('reports interrupted internal streams without retrying another route or returning server diagnostics', async () => {
  const send = vi.fn(async () => new Response('data: {"error":"private"}\n\n', { headers: { 'content-type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', send)
  const adapter = new LifyAdapter(routes, async () => 'grant')
  await expect(collect(adapter.stream(options))).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  expect(send).toHaveBeenCalledExactlyOnceWith(endpoint, expect.objectContaining({ redirect: 'error', credentials: 'omit' }))
})

it('posts only search parameters to SearXNG and distinguishes engine failure from an empty result', async () => {
  const url = 'https://mock.invalid/search'
  const send = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ results: [{ title: 'Example', url: 'https://example.invalid/', content: 'sample' }] }))
    .mockResolvedValueOnce(Response.json({ results: [] }))
    .mockResolvedValueOnce(Response.json({ results: [], unresponsive_engines: [['engine', 'timeout']] }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', send)
  const search = () => searxng(url).search({ query: 'example' })
  expect((await search()).sources).toEqual([{ title: 'Example', url: 'https://example.invalid/', snippet: 'sample' }])
  const [target, init] = send.mock.calls[0]!
  expect(target).toBe(url)
  expect(init?.signal).toBeInstanceOf(AbortSignal)
  expect(init).toEqual({
    method: 'POST', credentials: 'omit', redirect: 'error', signal: init?.signal,
    body: new URLSearchParams({ q: 'example', format: 'json' }),
  })
  expect((await search()).sources).toEqual([])
  await expect(search()).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
  await expect(search()).rejects.toMatchObject({ code: 'WEB_PROVIDER_ERROR' })
  expect(send).toHaveBeenCalledTimes(4)
})

it('hides search without a signed URL and rejects a direct invocation locally', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  const provider = searxng(undefined)
  expect(await provider.ready?.('lify')).toBe(false)
  await expect(provider.search({ query: 'example' })).rejects.toMatchObject({ code: 'WEB_PROVIDER_UNAVAILABLE' })
  expect(send).not.toHaveBeenCalled()
})

it('labels the model source in the employee picker', async () => {
  const adapter = new LifyAdapter({ ...routes, locale: 'zh-CN' }, async () => null)
  expect((await adapter.listModels('lify')).map(item => item.name)).toMatchInlineSnapshot(`
    [
      "Local · 内网",
      "Other · 外部",
    ]
  `)
})
