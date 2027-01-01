/** Source-only Portal simulator. The launcher never starts Electron or a Host in this mode. */
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gateway, type Usage } from './gateway.ts'
import { MockGrants } from './grants.ts'

async function handle(request: IncomingMessage, response: ServerResponse, origin: string, grants: MockGrants, usage: Usage[]) {
  const id = randomUUID()
  response.setHeader('x-request-id', id)
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Referrer-Policy', 'same-origin')
  response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
  const url = new URL(request.url ?? '/', origin)
  if (url.origin !== origin || request.headers.host !== url.host
    || (request.headers.origin !== undefined && request.headers.origin !== origin)) {
    return response.writeHead(403).end()
  }
  if (url.pathname === '/api/lify/v1/chat/completions') return gateway(request, response, grants, id, usage)
  if (url.pathname === '/healthz' && grants.controls.search && request.method === 'GET') {
    return response.writeHead(grants.controls.failSearch ? 503 : 200).end()
  }
  const withMedia = url.pathname === '/api/lify/feedback/media'
  const feedback = withMedia || url.pathname === '/api/lify/feedback/report'
  const feedbackLimit = withMedia ? 68 : 3
  const bodyLimit = feedback ? feedbackLimit * 1024 * 1024 : 8192
  let form: URLSearchParams | undefined
  if (request.method === 'POST') {
    const type = request.headers['content-type']?.split(';')[0]
    if (feedback ? type !== 'application/json' : type !== 'application/x-www-form-urlencoded' && url.pathname !== '/api/lify/auth/revoke') {
      return response.writeHead(415).end()
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request) {
      const bytes = Buffer.from(chunk)
      size += bytes.length
      if (size > bodyLimit) return response.writeHead(413).end()
      chunks.push(bytes)
    }
    const data = Buffer.concat(chunks, size).toString('utf8')
    form = new URLSearchParams(feedback ? { payload: data } : data)
  } else if (request.method !== 'GET') return response.writeHead(405).end()

  if (url.pathname === '/searxng/search' && grants.controls.search && form?.get('format') === 'json' && form.get('q')) {
    grants.searches++
    return response.writeHead(grants.controls.failSearch ? 503 : 200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ results: [{ title: 'Lify Dev', url: 'https://example.invalid/', content: 'Mock search result' }] }))
  }
  const version = request.headers['x-lify-version']
  if (typeof version === 'string') grants.controls.clientVersion = version
  const result = grants.respond(url, form, request.headers.authorization, id, String(request.headers['x-lify-nonce'] ?? ''))
  if ('body' in result) {
    return response.writeHead(result.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(result.body))
  }
  if ('location' in result) return response.writeHead(result.status, { Location: result.location }).end()
  return response.writeHead(result.status, { 'Content-Type': 'text/html; charset=utf-8' }).end(result.html)
}

/**
 * Bind an ephemeral IPv4 loopback listener only on explicit source dev launches.
 * @param env - Source launcher environment. Deployment URLs and credentials are ignored.
 * @returns Local issuer, in-memory test observations including the active stream count, and listener teardown.
 */
export async function startMockPortal(env: NodeJS.ProcessEnv) {
  if (env.LIFY_MOCK_AUTH !== '1' || (env.LIFY_ENV ?? 'dev') !== 'dev') {
    throw new Error('Lify: mock authorization requires LIFY_MOCK_AUTH=1 in source dev. Unset it for normal startup.')
  }
  const grants = new MockGrants()
  const usage: Usage[] = []
  grants.controls.search = env.LIFY_MOCK_SEARCH === '1'
  const server = createServer((request, response) => {
    void handle(request, response, origin, grants, usage).catch(() => {
      console.error('Lify: mock Portal request failed')
      if (response.headersSent) response.destroy()
      else response.writeHead(500).end()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Lify: cannot determine mock Portal address')
  }
  const origin = `http://127.0.0.1:${address.port}`
  return {
    activeStreams: () => grants.streams,
    origin, usage, feedback: grants.feedback, searches: () => grants.searches, tools: () => grants.tools,
    verificationKey: grants.verificationKey, controls: grants.controls,
    async close() {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    },
  }
}

/**
 * Publish the local issuer and verification key in a private disposable directory.
 * @param env - Source development settings.
 * @returns Resolves after an interrupt or termination signal and listener shutdown.
 */
export async function runMockPortal(env: NodeJS.ProcessEnv) {
  const portal = await startMockPortal(env)
  let directory: string | undefined
  try {
    directory = mkdtempSync(join(tmpdir(), 'lify-mock-'))
    const file = join(directory, 'issuer.json')
    writeFileSync(file, JSON.stringify({ issuer: portal.origin, verificationKey: portal.verificationKey }), { mode: 0o600 })
    console.log(`Lify Dev mock Portal: ${portal.origin}/api/lify (${file}). Ctrl+C to stop.`)
    await new Promise<void>((resolve) => {
      function stop() {
        process.off('SIGINT', stop)
        process.off('SIGTERM', stop)
        resolve()
      }
      process.on('SIGINT', stop)
      process.on('SIGTERM', stop)
    })
  } finally {
    await portal.close()
    if (directory) rmSync(directory, { recursive: true })
  }
}
