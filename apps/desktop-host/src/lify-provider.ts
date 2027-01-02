/** Employee-only model and search providers. Host IPC carries route identifiers, never conversation content. */
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { attributionHeaders, offloadedImageText, ReasoningEffortId, type ImageBlock, LlmAdapter, LlmError, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { WebError, type WebSearchProvider } from '@deepseek-ai/dsh-web'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { z } from 'zod'

const effort = z.enum(['low', 'medium', 'high', 'xhigh'])
const routes = z.object({
  endpoint: z.url(), locale: z.string(), searchURL: z.url().optional(),
  models: z.array(z.object({
    id: z.string(), name: z.string(), providerName: z.string().optional(), source: z.enum(['internal', 'external']), contextWindow: z.number().int().positive(),
    maxOutputTokens: z.number().int().positive().optional(),
    supportsImages: z.boolean().optional(), supportsTools: z.boolean().optional(),
    reasoning: z.strictObject({
      levels: z.array(effort).min(1).max(4), defaultEffort: effort,
    }).refine(({ levels, defaultEffort }) => levels.includes(defaultEffort) && new Set(levels).size === levels.length).optional(),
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

type Model = Routes['models'][number]
type ReadImage = (image: ImageBlock, signal: AbortSignal) => Promise<{ data: Uint8Array; mediaType: string }>
const effortNames = { low: '低', medium: '中', high: '高', xhigh: '极高' }

async function imagePart(block: ImageBlock, read: ReadImage | undefined, signal: AbortSignal, zh: boolean) {
  signal.throwIfAborted()
  if (!read) throw new LlmError(zh ? '图片服务不可用，请重启客户端。' : 'Image storage unavailable. Restart the app.', 'INVALID_CONFIG')
  let image
  try {
    image = await read(block, signal)
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof LlmError) throw cause
    throw new LlmError(zh ? '无法读取图片，请重新截图或添加图片。' : 'Cannot read image. Capture or attach it again.', 'INVALID_REQUEST', { cause })
  }
  signal.throwIfAborted()
  return { type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${Buffer.from(image.data).toString('base64')}` } } as const
}

async function payload(options: GenerateOptions, model: Model, read: ReadImage | undefined, signal: AbortSignal, zh: boolean) {
  const messages = []
  const level = options.reasoningEffort ?? model.reasoning?.defaultEffort
  if (level && !model.reasoning?.levels.some(id => id === level)) {
    throw new LlmError(zh ? '请重新选择推理档位。' : 'Select an available reasoning level.', 'UNSUPPORTED_CONTENT')
  }
  let toolImages: Array<{ type: 'text'; text: string } | Awaited<ReturnType<typeof imagePart>>> = []
  let imageNumber = 0
  for (const [index, message] of options.messages.entries()) {
    const calls = message.content.filter(block => block.type === 'tool-call')
    if (model.supportsTools === false && (message.role === 'tool' || calls.length)) {
      throw new LlmError(zh ? '历史记录包含工具调用，请切换模型或新建会话。' : 'Choose a tool-capable model or start a new chat.', 'UNSUPPORTED_CONTENT')
    }
    const parts = []
    let text = ''
    for (const block of message.content) {
      if (block.type === 'text') text += block.text
      else if (block.type === 'image' && block.offloaded) text += offloadedImageText(block.attachment)
      else if (block.type === 'image') {
        if (message.role !== 'user' && message.role !== 'tool') {
          throw new LlmError(zh ? '网关不支持此消息位置的图片，请新建会话。' : 'The gateway cannot accept images in this message role. Start a new chat.', 'UNSUPPORTED_CONTENT')
        }
        if (!model.supportsImages) {
          throw new LlmError(zh ? '当前模型不支持图片，请切换到支持图片的模型。' : 'Choose a model that supports images.', 'UNSUPPORTED_CONTENT')
        }
        const image = await imagePart(block, read, signal, zh)
        if (message.role === 'tool') {
          const label = `[Tool image ${++imageNumber}]`
          text += label
          toolImages.push({ type: 'text', text: label }, image)
        } else {
          if (text) parts.push({ type: 'text', text })
          text = ''
          parts.push(image)
        }
      } else if (block.type !== 'reasoning' && block.type !== 'tool-call') {
        throw new LlmError(zh ? '当前模型不支持此内容，请切换模型。' : 'Choose a model supporting this content.', 'UNSUPPORTED_CONTENT')
      }
    }
    if (parts.length && text) parts.push({ type: 'text', text })
    const content = parts.length ? parts : text
    messages.push({
      role: message.role, content,
      ...(message.role === 'tool' && { tool_call_id: message.toolCallId }),
      ...(calls.length && { tool_calls: calls.map(call => ({
        type: 'function', id: call.id, function: { name: call.name, arguments: call.arguments },
      })) }),
    })
    // Portal accepts images only on user messages. Keep parallel tool replies contiguous.
    if (toolImages.length && options.messages[index + 1]?.role !== 'tool') {
      messages.push({ role: 'user', content: toolImages })
      toolImages = []
    }
  }
  if (options.system) messages.unshift({ role: 'system', content: options.system })
  const cap = model.maxOutputTokens
  return JSON.stringify({
    reasoning_effort: level,
    stream: true, model: options.model, messages, max_tokens: cap ? Math.min(options.maxTokens ?? cap, cap) : options.maxTokens, temperature: options.temperature,
    stop: options.stop,
    tools: model.supportsTools === false ? undefined : options.tools?.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } })),
  })
}

/** Translate OpenAI text and function fragments. Only completed streams can finish a tool call. */
export class LifyAdapter extends LlmAdapter {
  constructor(private readonly config: Routes, private readonly authorize: Authorize, private readonly read?: ReadImage) { super() }
  private text(zh: string, en: string) { return this.config.locale === 'zh-CN' ? zh : en }

  override listModels(provider: string) {
    return Promise.resolve(this.config.models.map((item) => {
      const scope = item.source === 'internal' ? this.text('内网', 'Internal') : this.text('外部', 'External')
      return { provider, id: item.id, name: item.name + ' · ' + scope,
        inputModalities: item.supportsImages ? ['text', 'image'] as const : ['text'] as const,
        ...item.maxOutputTokens && { defaultMaxTokens: item.maxOutputTokens },
        ...item.reasoning && { reasoning: {
          efforts: item.reasoning.levels.map(id => ({ id: ReasoningEffortId(id), name: this.text(effortNames[id], id) })),
          defaultEffort: ReasoningEffortId(item.reasoning.defaultEffort),
        } },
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
    const model = this.config.models.find(item => item.id === options.model)
    if (!model) throw new LlmError(this.text('模型未开通，请联系管理员。', 'Model unavailable. Contact your administrator.'), 'UNKNOWN_MODEL')
    const lifetime = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(120_000), ...options.signal ? [options.signal] : []])
    try {
      const body = await payload(options, model, this.read, signal, this.config.locale === 'zh-CN')
      const ticket = await this.authorize(options, signal)
      signal.throwIfAborted()
      if (!ticket) throw new LlmError(this.text('无法获得模型授权，请刷新账号。', 'Model access unavailable. Refresh your account.'), 'AUTH')
      const response = await fetch(this.config.endpoint, {
        method: 'POST', redirect: 'error', credentials: 'omit', signal,
        headers: { ...attributionHeaders(), 'content-type': 'application/json', authorization: 'Bearer ' + ticket },
        body,
      })
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        await response.body?.cancel()
        if (response.status === 413) throw new LlmError(this.text('请求过大，请压缩图片或减少附件。', 'Reduce image size or attachment count.'), 'UNSUPPORTED_CONTENT')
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
  ctx.llm.registerAdapter(['lify'], new LifyAdapter(config, grantChannel(ctx), async ({ attachment }, signal) => {
    const store = ctx.get('attachments')
    if (!store) throw new LlmError('Lify · 图片服务不可用 / Image storage unavailable', 'INVALID_CONFIG')
    const { width, height, bytes } = attachment
    return store.readImageRequest(attachment, { width, height, maxImageBytes: bytes, imageTargetBytes: bytes }, signal)
  }))
  const url = config.searchURL
  ctx.effect(() => ctx.web.registerSearchProvider(searxng(url)))
}
