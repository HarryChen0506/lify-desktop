/** Employee-only model and search providers. Host IPC carries route identifiers, never conversation content. */
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { attributionHeaders, LlmAdapter, LlmError, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { WebError, type WebSearchProvider } from '@deepseek-ai/dsh-web'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { z } from 'zod'

const routes = z.object({
  endpoint: z.url(), locale: z.string(), searchURL: z.url().optional(),
  models: z.array(z.object({
    id: z.string(), name: z.string(), providerName: z.string().optional(), source: z.enum(['internal', 'external']), contextWindow: z.number().int().positive(),
  })),
})
type Routes = z.infer<typeof routes>
type Authorize = (options: GenerateOptions, signal: AbortSignal) => Promise<string | null>
const reply = z.object({ type: z.literal('lify-grant-result'), id: z.uuid(), ticket: z.union([z.string().regex(/^[\w-]{43}$/), z.null()]) })

function grantChannel(ctx: Context): Authorize {
  const pending = new Map<string, (ticket: string | null) => void>()
  function receive(message: unknown) {
    const result = reply.safeParse(message)
    if (result.success) pending.get(result.data.id)?.(result.data.ticket)
  }
  ctx.effect(() => {
    process.on('message', receive)
    return () => {
      process.off('message', receive)
      for (const end of pending.values()) end(null)
    }
  })
  return (options, signal) => new Promise((resolve) => {
    const id = randomUUID()
    function end(ticket: string | null) {
      pending.delete(id)
      signal.removeEventListener('abort', cancel)
      resolve(ticket)
    }
    function cancel() {
      end(null)
      if (process.connected) process.send?.({ type: 'lify-cancel', id })
    }
    if (signal.aborted || !process.connected) { end(null); return }
    pending.set(id, end)
    signal.addEventListener('abort', cancel, { once: true })
    process.send?.({ type: 'lify-grant', id, model: options.model }, (error) => { if (error) end(null) })
  })
}

const part = z.object({
  choices: z.array(z.object({
    index: z.literal(0),
    delta: z.object({
      content: z.string().nullish(),
      tool_calls: z.array(z.object({
        index: z.number().int().nonnegative(), id: z.string().min(1).optional(), type: z.literal('function').optional(),
        function: z.object({ name: z.string().min(1).optional(), arguments: z.string().optional() }),
      })).nullish(),
    }),
    finish_reason: z.enum(['stop', 'length', 'tool_calls']).nullable(),
  })).max(1),
  usage: z.object({ prompt_tokens: z.number().int().nonnegative(), completion_tokens: z.number().int().nonnegative() }).nullish(),
})

function payload(options: GenerateOptions) {
  const messages = options.messages.map((message) => {
    const content = message.content.map((block) => {
      if (block.type === 'text') return block.text
      if (block.type === 'reasoning' || block.type === 'tool-call') return ''
      throw new LlmError('Lify · Unsupported content', 'UNSUPPORTED_CONTENT')
    }).join('')
    const calls = message.content.filter(block => block.type === 'tool-call')
    return {
      role: message.role, content,
      ...(message.role === 'tool' && { tool_call_id: message.toolCallId }),
      ...(calls.length && { tool_calls: calls.map(call => ({
        type: 'function', id: call.id, function: { name: call.name, arguments: call.arguments },
      })) }),
    }
  })
  if (options.system) messages.unshift({ role: 'system', content: options.system })
  return JSON.stringify({
    stream: true, model: options.model, messages, max_tokens: options.maxTokens, temperature: options.temperature,
    stop: options.stop,
    tools: options.tools?.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } })),
  })
}

/** Translate OpenAI text and function fragments. Only completed streams can finish a tool call. */
export class LifyAdapter extends LlmAdapter {
  constructor(private readonly config: Routes, private readonly authorize: Authorize) { super() }
  private text(zh: string, en: string) { return this.config.locale === 'zh-CN' ? zh : en }

  override listModels(provider: string) {
    return Promise.resolve(this.config.models.map((item) => {
      const scope = item.source === 'internal' ? this.text('内网', 'Internal') : this.text('外部', 'External')
      return { provider, id: item.id, name: item.name + ' · ' + scope, inputModalities: ['text'] as const,
        ...item.providerName && { displayGroup: item.providerName },
        context: { contextWindow: item.contextWindow } }
    }))
  }

  override async resolveModel(provider: string, model: string) {
    const item = (await this.listModels(provider)).find(m => m.id === model)
    if (!item) throw new LlmError(this.text('模型未开通，请联系管理员。', 'Model unavailable. Contact your administrator.'), 'UNKNOWN_MODEL')
    return item
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    await this.resolveModel(options.provider, options.model)
    const lifetime = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(120_000), ...options.signal ? [options.signal] : []])
    try {
      const ticket = await this.authorize(options, signal)
      signal.throwIfAborted()
      if (!ticket) throw new LlmError(this.text('无法获得模型授权，请刷新账号。', 'Model access unavailable. Refresh your account.'), 'AUTH')
      const response = await fetch(this.config.endpoint, {
        method: 'POST', redirect: 'error', credentials: 'omit', signal,
        headers: { ...attributionHeaders(), 'content-type': 'application/json', authorization: 'Bearer ' + ticket },
        body: payload(options),
      })
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        await response.body?.cancel()
        throw new LlmError(this.text('模型网关不可用，请检查权限或稍后重试。', 'Check model access or retry later.'), 'INVALID_RESPONSE')
      }
      const events = response.body.pipeThrough(new TextDecoderStream()).pipeThrough(
        new EventSourceParserStream({ onError: 'terminate', maxBufferSize: 1_048_576 }),
      )
      let text = ''
      let finish: 'length' | 'stop' | 'tool_calls' | null = null
      const calls: { id: ToolCallId; name: string; arguments: string }[] = []
      for await (const event of events) {
        if (event.data === '[DONE]') {
          if (!finish || (!text && !calls.length) || (finish === 'tool_calls') !== Boolean(calls.length)) break
          if (text) yield { type: 'block-end', index: 0, block: { type: 'text', text } }
          for (const [i, call] of calls.entries()) {
            yield { type: 'block-end', index: i + Number(Boolean(text)), block: { type: 'tool-call', ...call } }
          }
          const kind = finish === 'tool_calls' ? 'tool-calls' : finish === 'length' ? 'max-tokens' : 'stop'
          yield { type: 'finish', reason: { kind } }
          return
        }
        const chunk = part.parse(JSON.parse(event.data))
        const choice = chunk.choices[0]
        if (choice) {
          if (finish) break
          const delta = choice.delta.content
          if (delta && calls.length) break
          if (delta) {
            if (!text) yield { type: 'block-start', index: 0, blockType: 'text' }
            text += delta
            yield { type: 'text-delta', index: 0, text: delta }
          }
          for (const fragment of choice.delta.tool_calls ?? []) {
            const index = fragment.index + Number(Boolean(text))
            const { name, arguments: piece = '' } = fragment.function
            let call = calls[fragment.index]
            if (!call) {
              if (fragment.index !== calls.length || !name || !fragment.id || calls.some(c => c.id === fragment.id)) {
                throw new LlmError(this.text('模型工具调用不完整。', 'Incomplete tool call.'), 'INVALID_RESPONSE')
              }
              call = { id: ToolCallId(fragment.id), name, arguments: '' }
              calls.push(call)
              yield { type: 'block-start', index, blockType: 'tool-call' }
            } else if ((name && name !== call.name) || (fragment.id && fragment.id !== call.id)) {
              throw new LlmError(this.text('模型工具调用不一致。', 'Inconsistent tool call.'), 'INVALID_RESPONSE')
            }
            call.arguments += piece
            yield { type: 'tool-call-delta', index, id: call.id, ...(name && { name }), argumentsDelta: piece }
          }
          finish = choice.finish_reason
        }
        if (chunk.usage) yield { type: 'usage', usage: {
          inputTokens: chunk.usage.prompt_tokens, outputTokens: chunk.usage.completion_tokens,
        } }
      }
      throw new LlmError(this.text('模型响应中断，请重试。', 'Response interrupted. Try again.'), 'INVALID_RESPONSE')
    } catch (error) {
      if (error instanceof LlmError) throw error
      if (signal.aborted) throw new LlmError(this.text('模型请求已取消或超时。', 'Request cancelled or timed out.'), 'ABORTED')
      throw new LlmError(this.text('无法读取模型响应，请检查网络。', 'Cannot read model response. Check your connection.'), 'INVALID_RESPONSE')
    } finally { lifetime.abort() }
  }
}

const searchResponse = z.object({
  results: z.array(z.object({ url: z.url({ protocol: /^https?$/ }), title: z.string(), content: z.string().optional() })),
  unresponsive_engines: z.array(z.unknown()).optional(),
})

/** Create a direct SearXNG JSON provider without desktop credentials.
 * @param url - Signed endpoint, absent when the search tool must stay hidden.
 * @returns Search provider for the existing Web service.
 */
export function searxng(url: string | undefined): WebSearchProvider {
  return {
    id: 'searxng', title: 'SearXNG', available: () => true,
    // WebRuntime treats a missing provider as ready so the operation can report selection errors.
    ready: () => Promise.resolve(Boolean(url)),
    description: { en: 'Search terms may reach external engines. Use approved data only.', zh: '搜索词可能转发至外部引擎，请仅使用获准数据。' },
    async search(request, signal) {
      if (!url) throw new WebError('未配置搜索服务。Search is not configured.', 'WEB_PROVIDER_UNAVAILABLE')
      try {
        const response = await fetch(url, {
          method: 'POST', credentials: 'omit', redirect: 'error',
          body: new URLSearchParams({ q: request.query, format: 'json' }),
          signal: AbortSignal.any([AbortSignal.timeout(15_000), ...signal ? [signal] : []]),
        })
        if (!response.ok) { await response.body?.cancel(); throw new WebError('SearXNG unavailable', 'WEB_PROVIDER_ERROR') }
        const result = searchResponse.parse(await response.json())
        if (!result.results.length && result.unresponsive_engines?.length) throw new WebError('SearXNG unavailable', 'WEB_PROVIDER_ERROR')
        const sources = result.results.map(({ url, title, content }) => ({ url, title, ...(content && { snippet: content }) }))
        return { sources, truncated: false }
      } catch {
        if (signal?.aborted) throw new WebError('Search cancelled', 'WEB_ABORTED')
        throw new WebError('SearXNG 搜索失败，请检查内网连接。Search failed. Check the internal network.', 'WEB_PROVIDER_ERROR')
      }
    },
  }
}

/** Keep the last explicit choice beside the employee's managed overlay.
 * @param ctx - Host publishing changes to open model pickers.
 * @param directory - Employee-specific desktop directory.
 * @param models - Current verified model list.
 * @returns A preference store restricted to available employee models.
 */
export function modelPreference(ctx: Context, directory: string, models: Routes['models']) {
  const path = join(directory, 'lify-last-model')
  const available = new Set(models.map(item => item.id))
  let current: string | undefined
  try {
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (info?.isFile() && info.size <= 80) {
      const id = readFileSync(path, 'utf8')
      if (available.has(id)) current = id
    }
  } catch {
    ctx.logger.warn('Lify: cannot read model preference')
  }
  return {
    current: () => current === undefined ? undefined : { provider: 'lify', model: current },
    save(next: { provider: string; model: string }) {
      if (next.provider !== 'lify' || !available.has(next.model)) return
      current = next.model
      ctx.emit('llm/models-updated', 'lify')
      const temp = path + '.' + randomUUID()
      writeFileSync(temp, current, { mode: 0o600, flag: 'wx' })
      renameSync(temp, path)
    },
  }
}

/** Bind the verified desktop catalog after profile startup and before advertising readiness.
 * @param ctx - Employee-owned Host context.
 * @param raw - Public route configuration from the main process.
 * @param overlay - Managed profile path scoped to this employee.
 */
export function installLifyProviders(ctx: Context, raw: string, overlay: string): void {
  const config = routes.parse(JSON.parse(raw))
  ctx.provide('modelPreference', modelPreference(ctx, dirname(overlay), config.models))
  ctx.llm.registerAdapter(['lify'], new LifyAdapter(config, grantChannel(ctx)))
  const url = config.searchURL
  ctx.effect(() => ctx.web.registerSearchProvider(searxng(url)))
}
