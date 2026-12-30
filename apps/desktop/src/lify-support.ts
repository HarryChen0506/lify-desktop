/** Manual checks and employee submissions. Only allowlisted fields enter the diagnostic report. */
import { randomUUID } from 'node:crypto'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { z } from 'zod'

import { command, feedbackPayload, metadata, report, type DiagnosticReport, type SupportResult } from './lify-support-api.ts'

interface Access {
  token: string
  user: string
  models: { id: string }[]
  searchURL: string | undefined
  valid(): boolean
  recheck(): Promise<void>
}

interface Setup {
  base: string | undefined
  directory: string
  environment: string
  version: string
  access(): Promise<Access | undefined>
}

/** Native capabilities restricted to explicit support commands. */
export interface NativeActions {
  storage(): Promise<boolean>
  save(signal: AbortSignal, data: string): Promise<boolean>
  png(data: Buffer): Buffer | undefined
}

async function directoryCheck(directory: string) {
  const path = join(directory, '.lify-check-' + randomUUID())
  await writeFile(path, 'ok', { mode: 0o600, flag: 'wx' })
  try { return await readFile(path, 'utf8') === 'ok' }
  finally { await unlink(path) }
}

function loopbackCheck(signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    const server = createServer(socket => socket.destroy())
    server.once('error', () => { resolve(false) })
    server.once('close', () => { resolve(!signal.aborted) })
    server.listen({ host: '127.0.0.1', port: 0, signal }, () => { server.close() })
  })
}

async function probe(check: () => Promise<boolean>) {
  try { return await check() ? 'ok' : 'failed' }
  catch { return 'failed' }
}

async function diagnose(setup: Setup, access: Access | undefined, native: NativeActions, lifetime: AbortSignal) {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(6000)])
  const { base, directory } = setup
  async function get(url: string, authenticated = false): Promise<unknown> {
    const response = await fetch(url, {
      signal, redirect: 'error', credentials: 'omit',
      headers: authenticated && access ? { Authorization: 'Bearer ' + access.token } : {},
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (authenticated && response.status === 401 && access?.valid()) await access.recheck()
      return
    }
    return response.json()
  }
  const [portal, authorization, gateway, search, writable, storage, loopback] = await Promise.all([
    base ? probe(async () => z.object({ ok: z.literal(true) }).safeParse(await get(base + '/auth/availability')).success) : 'missing',
    access && base ? probe(async () => z.object({ ok: z.literal(true), data: z.object({
      user: z.object({ userId: z.literal(access.user) }), permissions: z.object({ canUseLify: z.literal(true) }),
    }) }).safeParse(await get(base + '/auth/me', true)).success) : 'offline',
    access && base ? probe(async () => {
      const list = z.object({ data: z.array(z.object({ id: z.string() })) }).parse(await get(base + '/client/model-status', true))
      return list.data.length === access.models.length && access.models.every(m => list.data.some(item => item.id === m.id))
    }) : 'offline',
    access?.searchURL ? probe(async () => {
      const response = await fetch(new URL('/healthz', access.searchURL), { signal, credentials: 'omit', redirect: 'error' })
      await response.body?.cancel()
      return response.ok
    }) : access ? 'missing' : 'offline',
    probe(() => directoryCheck(directory)), probe(async () => {
      const timeout = new Promise<boolean>((resolve) => {
        signal.addEventListener('abort', () => { resolve(false) }, { once: true })
      })
      return Promise.race([native.storage(), timeout])
    }), probe(() => loopbackCheck(signal)),
  ])
  return { portal, authorization, gateway, search, directory: writable, storage, loopback,
    models: access ? access.models.length ? 'ok' : 'missing' : 'offline' }
}

/** Scope reports, pending operations and renderer commands to a single account generation.
 * @param setup - Installation and online authorization owner.
 * @returns Generation control and the private welcome command handler.
 */
export function createSupport(setup: Setup) {
  let epoch = 0
  let controller = new AbortController()
  let latest: DiagnosticReport | undefined
  let busy = false
  function reset() {
    epoch++
    controller.abort()
    controller = new AbortController()
    latest = undefined
    busy = false
  }
  async function run(input: unknown, native: NativeActions): Promise<SupportResult> {
    const parsed = command.safeParse(input)
    if (!parsed.success) return { status: 'invalid' }
    if (busy || parsed.data.epoch !== epoch) return { status: 'denied' }
    const { action } = parsed.data
    const { signal } = controller
    busy = true
    let sent = false
    try {
      if (action === 'export') {
        if (!latest) return { status: 'denied' }
        const saved = await native.save(signal, JSON.stringify(latest, null, 2) + '\n')
        return { status: saved ? 'saved' : 'cancelled' }
      }
      const client = metadata.parse({
        version: setup.version, environment: setup.environment, platform: process.platform, arch: process.arch })
      const access = await setup.access()
      signal.throwIfAborted()
      if (action === 'check') {
        latest = undefined
        const checks = await diagnose(setup, access, native, signal)
        signal.throwIfAborted()
        if (access && !access.valid()) return { status: 'denied' }
        latest = report.parse({ ...client, checks, checkedAt: new Date().toISOString() })
        return { report: latest }
      }
      if (!setup.base || !access?.valid() || (action.attach && !latest)) return { status: 'denied' }
      const { attach, screenshot, ...fields } = action
      const png = screenshot && native.png(Buffer.from(screenshot, 'base64'))
      if (screenshot && (!png || png.length > 2097152)) return { status: 'invalid' }
      const payload = feedbackPayload.parse({ ...fields, client, ...(png && { screenshot: png.toString('base64') }),
        ...(attach && { diagnostics: latest }) })
      sent = true
      const response = await fetch(setup.base + '/feedback', {
        method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), redirect: 'error', credentials: 'omit',
        headers: { Authorization: 'Bearer ' + access.token, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 401 && access.valid()) await access.recheck()
        return { status: response.status >= 500 ? 'unconfirmed' : 'rejected' }
      }
      const result = z.object({ ok: z.literal(true), data: z.object({ id: z.uuid() }) }).parse(await response.json())
      return access.valid() && !signal.aborted ? { receipt: result.data.id } : { status: 'denied' }
    } catch {
      return { status: sent ? 'unconfirmed' : 'failed' }
    } finally {
      if (!signal.aborted) busy = false
    }
  }
  return { reset, run, epoch: () => epoch }
}
