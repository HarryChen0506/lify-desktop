/** Exercise employee routes without contacting any external provider. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createToolResultMessage, ReasoningEffortId, ToolCallId, type ImageBlock } from '@deepseek-ai/dsh-llm'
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

it('projects signed capabilities and forwards user image parts with a bounded effort selection', async () => {
  const send = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 400 }))
  vi.stubGlobal('fetch', send)
  const read = vi.fn(async () => ({ data: Uint8Array.of(1, 2, 3), mediaType: 'image/png' }))
  const adapter = new LifyAdapter({ ...routes, models: [{ ...routes.models[0]!, supportsImages: true,
    supportsTools: false, maxOutputTokens: 512, reasoning: { levels: ['low', 'high'], defaultEffort: 'low' },
  }] }, async () => 'grant', read)
  expect(await adapter.resolveModel('lify', model)).toMatchObject({ inputModalities: ['text', 'image'],
    defaultMaxTokens: 512, reasoning: { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' } })
  const image: ImageBlock = { type: 'image', attachment: {
    attachmentId: brandString<ImageBlock['attachment']['attachmentId']>('image'), mediaType: 'image/png', width: 1, height: 1, bytes: 3,
  } }
  const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'look' }, image] }]
  await expect(collect(adapter.stream({ ...options, messages, maxTokens: 1024, tools: [],
    reasoningEffort: ReasoningEffortId('high') }))).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  const body = JSON.parse(String(send.mock.calls[0]![1]?.body))
  expect(body).toMatchObject({ max_tokens: 512, reasoning_effort: 'high', messages: [{ role: 'user', content: [
    { type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } },
  ] }] })
  expect(body).not.toHaveProperty('tools')
  await expect(collect(adapter.stream(options))).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  expect(JSON.parse(String(send.mock.calls[1]![1]?.body)).reasoning_effort).toBe('low')
  const legacy = new LifyAdapter(routes, async () => 'grant', read)
  await expect(collect(legacy.stream({ ...options, messages }))).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
  await expect(collect(adapter.stream({ ...options, reasoningEffort: ReasoningEffortId('medium') }))).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT' })
  expect(send).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledOnce()
})

const vision = { ...routes, models: [{ ...routes.models[0]!, supportsImages: true, supportsTools: true }] }
const screenshot: ImageBlock = { type: 'image', attachment: {
  attachmentId: brandString<ImageBlock['attachment']['attachmentId']>('screen'), mediaType: 'image/webp', width: 1, height: 1, bytes: 3,
} }
const source = { provider: 'lify', model }
function capture(id: string) {
  return { type: 'tool-call' as const, name: 'capture', arguments: '{}', id: ToolCallId(id) }
}

it('keeps parallel tool replies together and sends their images before the next turn and at history end', async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(
    'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  ))
  vi.stubGlobal('fetch', send)
  let count = 0
  const read = vi.fn(async () => ({ data: Uint8Array.of(++count, 2, 3), mediaType: 'image/webp' }))
  const adapter = new LifyAdapter(vision, async () => 'grant', read)
  const messages = [
    createAssistantMessage({ source, content: [capture('a'), capture('b')] }),
    createToolResultMessage({ callId: ToolCallId('a'), isError: false, content: [
      { type: 'text', text: 'before' }, screenshot, { type: 'text', text: 'after' },
    ] }),
    createToolResultMessage({ callId: ToolCallId('b'), isError: false, content: [screenshot] }),
    createAssistantMessage({ source, content: [capture('c')] }),
    createToolResultMessage({ callId: ToolCallId('c'), isError: false, content: [screenshot, { ...screenshot, offloaded: true }] }),
  ]
  expect((await collect(adapter.stream({ ...options, messages }))).at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  expect(read).toHaveBeenCalledTimes(3)
  const body = JSON.parse(String(send.mock.calls[0]![1]?.body))
  expect(body.messages).toMatchInlineSnapshot(`
    [
      {
        "content": "",
        "role": "assistant",
        "tool_calls": [
          {
            "function": {
              "arguments": "{}",
              "name": "capture",
            },
            "id": "a",
            "type": "function",
          },
          {
            "function": {
              "arguments": "{}",
              "name": "capture",
            },
            "id": "b",
            "type": "function",
          },
        ],
      },
      {
        "content": "before[Tool image 1]after",
        "role": "tool",
        "tool_call_id": "a",
      },
      {
        "content": "[Tool image 2]",
        "role": "tool",
        "tool_call_id": "b",
      },
      {
        "content": [
          {
            "text": "[Tool image 1]",
            "type": "text",
          },
          {
            "image_url": {
              "url": "data:image/webp;base64,AQID",
            },
            "type": "image_url",
          },
          {
            "text": "[Tool image 2]",
            "type": "text",
          },
          {
            "image_url": {
              "url": "data:image/webp;base64,AgID",
            },
            "type": "image_url",
          },
        ],
        "role": "user",
      },
      {
        "content": "",
        "role": "assistant",
        "tool_calls": [
          {
            "function": {
              "arguments": "{}",
              "name": "capture",
            },
            "id": "c",
            "type": "function",
          },
        ],
      },
      {
        "content": "[Tool image 3][image omitted to fit request image limits; screen. No local normalized image path is available; ask the user to attach it again if needed.]",
        "role": "tool",
        "tool_call_id": "c",
      },
      {
        "content": [
          {
            "text": "[Tool image 3]",
            "type": "text",
          },
          {
            "image_url": {
              "url": "data:image/webp;base64,AwID",
            },
            "type": "image_url",
          },
        ],
        "role": "user",
      },
    ]
  `)
})

it('distinguishes image capability, message role, storage and cancellation before requesting a grant', async () => {
  const authorize = vi.fn(async () => null)
  const messages = [createToolResultMessage({ callId: ToolCallId('a'), isError: false, content: [screenshot] })]
  const read = vi.fn(async (): Promise<never> => { throw new Error('private path') })
  await expect(collect(new LifyAdapter(routes, authorize, read).stream({ ...options, messages }))).rejects.toMatchObject({
    code: 'UNSUPPORTED_CONTENT', message: 'Choose a model that supports images.',
  })
  const adapter = new LifyAdapter(vision, authorize, read)
  await expect(collect(adapter.stream({ ...options, messages: [createAssistantMessage({ source, content: [screenshot] })] })))
    .rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT', message: expect.stringContaining('message role') })
  expect(read).not.toHaveBeenCalled()
  await expect(collect(new LifyAdapter(vision, authorize).stream({ ...options, messages }))).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
  await expect(collect(adapter.stream({ ...options, messages }))).rejects.toMatchObject({
    code: 'INVALID_REQUEST', message: 'Cannot read image. Capture or attach it again.',
  })
  const controller = new AbortController()
  read.mockImplementationOnce(async () => { controller.abort(); throw new Error('interrupted') })
  await expect(collect(adapter.stream({ ...options, messages, signal: controller.signal }))).rejects.toMatchObject({ code: 'ABORTED' })
  expect(authorize).not.toHaveBeenCalled()
})
