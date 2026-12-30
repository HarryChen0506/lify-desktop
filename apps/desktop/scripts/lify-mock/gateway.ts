/** Fixed synthetic OpenAI-compatible stream. No prompts, outputs or headers enter the usage ledger. */
import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { MockGrants } from './grants.ts'

const input = z.object({
  model: z.string(), stream: z.literal(true), messages: z.array(z.object({ role: z.string(), content: z.string().nullish() })).min(1),
  tools: z.array(z.object({ function: z.object({ name: z.string() }) })).optional(),
})
type Identity = NonNullable<ReturnType<MockGrants['admit']>>
/** One synthetic call. Token counts are unavailable from this fixed responder. */
export type Usage = Identity & { id: string; start: number; duration: number; status: 'success' | 'cancelled' | 'failed'; code?: string }

/** Handle one mock model request with a separate stream lifetime.
 * @param request - Bounded JSON body.
 * @param response - SSE destination.
 * @param grants - Issuing listener.
 * @param id - Public correlation ID.
 * @param usage - In-memory, listener-local usage records.
 */
export async function gateway(request: IncomingMessage, response: ServerResponse, grants: MockGrants, id: string, usage: Usage[]) {
  const fail = (status: number, code: string) => {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code, message: 'Mock gateway' } }))
  }
  if (request.method !== 'POST' || request.headers['content-type'] !== 'application/json') return fail(400, 'INVALID_REQUEST')
  let raw = ''
  request.setEncoding('utf8')
  for await (const chunk of request) {
    raw += String(chunk)
    if (raw.length > 4_194_304) return fail(413, 'REQUEST_TOO_LARGE')
  }
  let body: unknown
  try { body = JSON.parse(raw) }
  catch { return fail(400, 'INVALID_REQUEST') }
  const parsed = input.safeParse(body)
  if (!parsed.success) return fail(400, 'INVALID_REQUEST')
  const { model } = parsed.data
  const identity = grants.admit(request.headers.authorization, model)
  if (!identity) return fail(403, 'MODEL_FORBIDDEN')
  const row: Usage = { ...identity, id, start: Date.now(), duration: 0, status: 'failed' }
  if (grants.streams >= 4) {
    row.code = 'BUSY'
    usage.push(row)
    return fail(429, row.code)
  }
  grants.streams++
  const lifetime = new AbortController()
  const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(120_000)])
  response.once('close', () => { lifetime.abort() })
  try {
    if (grants.controls.failModel) {
      row.code = 'MODEL_UNAVAILABLE'
      return fail(503, row.code)
    }
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
    const tools = new Set(parsed.data.tools?.map(tool => tool.function.name))
    grants.tools = { search: tools.has('web_search'), fetch: tools.has('web_fetch'), read: tools.has('read') }
    const demo = parsed.data.messages.findLastIndex(message => message.role === 'user' && message.content?.trim() === 'Lify search demo')
    const search = grants.controls.search && demo >= 0 && !parsed.data.messages.slice(demo + 1).some(message => message.role === 'assistant')
      && grants.tools.search
    const fragments = search ? [
      { tool_calls: [{ index: 0, id: 'call_' + id, type: 'function', function: { name: 'web_search', arguments: '{"queries":' } }] },
      { tool_calls: [{ index: 0, function: { arguments: '["Lify Dev"]}' } }] },
    ] : [{ content: 'Lify ' }, { content: 'Dev · ' }, { content: model }]
    const reason = search ? 'tool_calls' : 'stop'
    for (const fragment of [...fragments, null]) {
      signal.throwIfAborted()
      if (!grants.canStream(identity.device)) { row.code = 'INTERRUPTED'; response.destroy(); return }
      const delta = fragment ?? {}
      const part = { id, object: 'chat.completion.chunk', model, created: Math.floor(row.start / 1000),
        choices: [{ index: 0, delta, finish_reason: fragment === null ? reason : null }] }
      if (!response.write('data: ' + JSON.stringify(part) + '\n\n')) await once(response, 'drain', { signal })
      if (fragment !== null) await delay(grants.controls.streamDelay, undefined, { signal })
    }
    response.end('data: [DONE]\n\n')
    row.status = 'success'
  } catch {
    row.status = lifetime.signal.aborted ? 'cancelled' : 'failed'
    row.code = lifetime.signal.aborted ? 'CANCELLED' : 'STREAM_FAILED'
    response.destroy()
  } finally {
    grants.streams--
    row.duration = Date.now() - row.start
    usage.push(row)
  }
}
