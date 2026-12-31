/** Submit synthetic feedback through the retained loopback Portal and Desktop. */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type APIRequestContext } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { report } from '../src/lify-support-api.ts'
import { setup } from './lify-local-launch.ts'

const run = process.env.LIFY_LOCAL_FEEDBACK
const origin = 'http://127.0.0.1:39160'
const admin = origin + '/api/lify/admin/'
const list = admin + 'feedback'
const entries = z.array(z.object({
  id: z.uuid(), employee: z.number(), requestId: z.uuid().nullable(), category: z.string(), environment: z.string(),
  version: z.string(), platform: z.string(), arch: z.string(), status: z.string(), revision: z.number(),
  finishedAt: z.iso.datetime().nullable(), attachments: z.array(z.string()),
  actions: z.array(z.object({ status: z.string(), revision: z.number(), manager: z.number() })),
}))
const evidence = z.object({
  model: z.object({
    calls: z.number(), searches: z.number(), probes: z.number(), grants: z.number(), active: z.number(),
    interrupted: z.number(), version: z.number(), usage: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  entries,
  audit: z.array(z.object({ targetId: z.uuid(), action: z.string(), manager: z.number() })),
  samples: z.object({ expired: z.uuid(), oldImage: z.uuid() }),
})

function observe(dir: string, action: 'start' | 'state' | 'logs', since?: string): unknown {
  const script = resolve(import.meta.dirname, '../../../../agent-portal/apps/api/src/modules/lify-desktop/rehearsal/feedback.js')
  const text = execFileSync(process.env.LIFY_JOINT_NODE ?? process.execPath, [script, action, dir, ...(since ? [since] : [])], {
    env: { PATH: process.env.PATH }, encoding: 'utf8', stdio: 'pipe', timeout: 40_000,
  })
  return JSON.parse(text)
}

it.skipIf(!run)('checks local feedback delivery, attachment access and management history', async () => {
  const dir = run!
  const since = new Date().toISOString()
  const baseline = evidence.extend({ images: z.string() }).parse(observe(dir, 'start'))
  const state = () => evidence.parse(observe(dir, 'state'))
  const added = () => state().entries.filter(row => !baseline.entries.some(old => old.id === row.id))
  const { batch, passwords } = z.object({ batch: z.uuid(), passwords: z.array(z.string()).length(5) })
    .parse(JSON.parse(readFileSync(join(dir, 'batch/accounts.json'), 'utf8')))
  const paths = z.object({
    home: z.string().regex(/^desktop\/home\/g-[a-zA-Z0-9]{6}$/),
    chrome: z.string().regex(/^desktop\/chrome\/g-[a-zA-Z0-9]{6}$/),
  }).parse(JSON.parse(readFileSync(join(dir, 'G-active.json'), 'utf8')))
  for (const name of [paths.home, paths.chrome]) {
    const stat = lstatSync(join(dir, name))
    expect(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077)).toBe(true)
  }
  const { home, directory, launch } = setup(dir, join(dir, paths.home))
  const chrome = await chromium.launchPersistentContext(join(dir, paths.chrome), {
    channel: 'chrome', env: { HOME: home }, serviceWorkers: 'block', args: ['--disable-background-networking'],
  })
  onTestFinished(() => chrome.close())
  async function session(index?: number) {
    const context = await chrome.browser()!.newContext({ serviceWorkers: 'block' })
    onTestFinished(() => context.close())
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    const page = await context.newPage()
    if (index !== undefined) {
      expect((await page.request.post(origin + '/api/auth/login', {
        data: { loginMethod: 'employeeNo', account: 'joint' + String(index),
          password: index === 0 ? readFileSync(join(dir, 'batch/changed-password'), 'utf8') : passwords[index] },
        maxRedirects: 0,
      })).status()).toBe(200)
    }
    return page
  }
  const app = await launch()
  onTestFinished(() => app.close())
  app.context().setDefaultTimeout(15_000)
  const page = await app.firstWindow()
  expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(directory)
  await page.getByText(/林示例/).waitFor({ timeout: 25_000 })
  await expect.poll(() => app.windows().some(window => window.url().startsWith('dsh-app:')), { timeout: 25_000 }).toBe(true)
  const workspace = app.windows().find(window => window.url().startsWith('dsh-app:'))!
  await workspace.getByText(/New session/i).first().waitFor()
  const control = await app.evaluateHandle((_, endpoint) => {
    const send = globalThis.fetch
    const stats: { status: number; requestId?: string }[] = []
    let fault = ''
    let authorization: string | null = null
    async function post(body: string) {
      if (!authorization) throw new Error('Missing desktop authorization')
      const response = await send(endpoint, { method: 'POST', redirect: 'error',
        headers: { authorization, 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(15000) })
      const status = response.status
      if (!response.headers.get('content-type')?.includes('application/json')) {
        await response.body?.cancel()
        return { status }
      }
      const result = await response.json() as { details?: { code: string }; data?: { id: string } }
      return { status, code: result.details?.code, id: result.data?.id, requestId: response.headers.get('x-request-id') }
    }
    globalThis.fetch = async (input, options) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url !== endpoint || options?.method !== 'POST') return send(input, options)
      authorization = new Headers(options.headers).get('authorization')
      const mode = fault
      fault = ''
      if (mode === '403' || mode === '503') {
        stats.push({ status: Number(mode) })
        return new Response(null, { status: Number(mode) })
      }
      const response = await send(input, options)
      const id = response.headers.get('x-request-id') ?? ''
      stats.push({ status: response.status, requestId: id })
      if (mode === 'lost') {
        await response.body?.cancel()
        throw new TypeError('Simulated lost response')
      }
      return response
    }
    return { stats, post, setFault(value: string) { fault = value } }
  }, origin + '/api/lify/feedback')

  const details = page.getByRole('textbox', { name: 'Feedback details' })
  const reference = page.getByRole('textbox', { name: /Request ID/ })
  const attach = page.getByRole('checkbox', { name: /redacted diagnostics/ })
  const submit = page.getByRole('button', { name: 'Submit feedback' })
  const picker = page.locator('input[type=file]')
  const remove = page.getByRole('button', { name: /Remove screenshot/ })
  const back = page.getByRole('button', { name: 'Back to account' })
  const image = join(baseline.images, 'image.png')
  const marker = randomUUID()
  async function feedback() {
    await workspace.getByRole('button', { name: 'Account menu' }).press('Enter')
    await workspace.getByRole('menuitem', { name: 'Feedback' }).press('Enter')
    await details.waitFor()
  }
  console.log('I2')
  const receipts: string[] = []
  for (const files of [[], ['screenshot'], ['diagnostics'], ['diagnostics', 'screenshot']]) {
    await feedback()
    expect(await details.inputValue()).toBe('')
    expect(await reference.inputValue()).toBe('')
    expect(await remove.count()).toBe(0)
    await details.fill('Synthetic feedback ' + marker)
    expect(await attach.isChecked()).toBe(false)
    if (files.includes('diagnostics')) {
      await page.getByRole('button', { name: /About Lify/ }).click()
      await page.getByRole('button', { name: /Check connection|Check again/ }).click()
      await page.getByRole('button', { name: 'Check again' }).waitFor()
      await page.getByRole('button', { name: 'Feedback' }).click()
      await attach.check()
      await attach.uncheck()
      await attach.check()
    }
    await picker.setInputFiles(image)
    if (!files.includes('screenshot')) await remove.click()
    if (files.length === 2) await reference.fill(marker)
    await submit.click()
    const receipt = z.uuid().parse(await page.getByRole('status').filter({ hasText: 'Submitted with reference' })
      .locator('strong').textContent())
    receipts.push(receipt)
    const row = added().find(item => item.id === receipt)
    expect(row).toMatchObject({ employee: 0, attachments: files, environment: 'dev', platform: process.platform, arch: process.arch,
      requestId: files.length === 2 ? marker : null, status: 'pending', revision: 1 })
    expect(await control.evaluate(value => value.stats.at(-1))).toMatchObject({ status: 200, requestId: receipt })
    await back.click()
  }
  expect(added()).toHaveLength(4)
  const id = z.uuid().parse(receipts.at(-1))
  const client = entries.element.pick({ version: true, environment: true, platform: true, arch: true })
    .parse(added().find(row => row.id === id))
  const detail = list + '/' + id
  console.log('I3')
  await feedback()
  await details.fill('Synthetic feedback invalid')
  await picker.setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('invalid') })
  await submit.click()
  await page.getByText(/Check the request ID/).waitFor()
  expect(await control.evaluate(value => value.stats.length)).toBe(4)
  expect(await details.inputValue()).toBe('Synthetic feedback invalid')
  await remove.click()
  const payload = (path: string) => JSON.stringify({
    category: 'bug', body: 'Synthetic feedback upload boundary', client, screenshot: readFileSync(path, 'base64'),
  })
  const small = payload(image).padEnd(3 * 1024 * 1024)
  const boundary = z.object({ status: z.number(), code: z.string().optional(), id: z.uuid().optional(), requestId: z.uuid().optional() })
  async function post(body: string) {
    const result = await control.evaluate((value, input) => value.post(input), body)
    return boundary.parse(result)
  }
  const accepted = await post(small)
  expect(accepted).toMatchObject({ status: 200, requestId: accepted.id })
  expect(await post(small + ' ')).toMatchObject({ status: 413, code: 'FEEDBACK_TOO_LARGE' })
  expect(await post(payload(join(baseline.images, 'oversized.png')))).toMatchObject({ status: 400 })
  expect(await post(small.padEnd(5 * 1024 * 1024 + 1))).toEqual({ status: 413 })
  expect(added()).toHaveLength(5)
  expect(added().find(row => row.id === accepted.id)).toMatchObject({ employee: 0, attachments: ['screenshot'] })

  console.log('I4')
  const uncertain = randomUUID()
  await reference.fill(uncertain)
  await details.fill('Synthetic feedback uncertain')
  await picker.setInputFiles(image)
  for (const [index, mode] of ['403', '503', 'lost'].entries()) {
    await control.evaluate((value, next) => { value.setFault(next) }, mode)
    await submit.click()
    await page.getByText(mode === '403' ? /Submission rejected/ : /Delivery uncertain/).waitFor()
    await expect.poll(() => submit.isEnabled()).toBe(true)
    expect(await details.inputValue()).toBe('Synthetic feedback uncertain')
    expect(await reference.inputValue()).toBe(uncertain)
    expect(await remove.isVisible()).toBe(true)
    expect(added()).toHaveLength(mode === 'lost' ? 6 : 5)
    expect(await control.evaluate(value => value.stats.length)).toBe(5 + index)
  }
  const recovered = added().filter(row => row.requestId === uncertain)
  expect(recovered).toHaveLength(1)
  expect(recovered[0]).toMatchObject({ employee: 0, attachments: ['screenshot'] })
  expect(await control.evaluate(value => value.stats.at(-1))).toMatchObject({ status: 200, requestId: recovered[0]?.id })
  await back.click()

  console.log('I5')
  const manager = await session(3)
  const platform = await session(4)
  async function find(request: APIRequestContext, query: Record<string, string>) {
    const result = await request.get(list, { params: query, maxRedirects: 0 })
    expect(result.status()).toBe(200)
    return z.object({ data: z.object({ total: z.number(), items: z.array(z.object({ id: z.uuid() })) }) }).parse(await result.json()).data
  }
  expect(await find(manager.request, { reference: uncertain })).toEqual({ total: 1, items: [{ id: recovered[0]?.id }] })
  expect(await find(manager.request, { reference: id, category: 'feature', status: 'pending' }))
    .toEqual({ total: 1, items: [{ id }] })
  expect(await find(manager.request, { reference: id, status: 'closed' })).toEqual({ total: 0, items: [] })
  await manager.goto(origin + '/lify-admin')
  await manager.getByRole('button', { name: 'English' }).click()
  await manager.getByRole('tab', { name: 'Feedback' }).click()
  await manager.getByPlaceholder('Feedback or request ID').fill(marker)
  const filtered = manager.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.origin + url.pathname === list && url.searchParams.get('reference') === marker
  })
  await manager.getByRole('button', { name: 'Filter' }).click()
  expect((await filtered).status()).toBe(200)
  await manager.getByText(id, { exact: true }).first().waitFor()
  const loaded = manager.waitForResponse(detail)
  await manager.getByRole('button', { name: 'Details' }).click()
  expect((await loaded).status()).toBe(200)
  const drawer = manager.getByRole('dialog')
  await drawer.getByText('Synthetic feedback ' + marker).waitFor()
  await drawer.getByText('joint0@example.invalid').waitFor()
  const audit = () => state().audit.filter(row => row.targetId === id)
  expect(audit()).toHaveLength(0)
  for (const kind of ['Screenshot', 'Diagnostics']) {
    const loaded = manager.waitForResponse(detail + '/' + kind.toLowerCase())
    await drawer.getByRole('button', { name: kind }).click()
    const response = await loaded
    expect(response.status()).toBe(200)
    expect(response.headers()['cache-control']).toContain('no-store')
    if (kind === 'Screenshot') {
      const png = drawer.getByRole('img', { name: kind })
      await expect.poll(() => png.evaluate(node => node instanceof HTMLImageElement && node.naturalWidth > 0)).toBe(true)
    } else {
      const raw = z.object({ data: report }).parse(await response.json())
      expect(raw.data.checks).toEqual({
        portal: 'ok', authorization: 'ok', gateway: 'ok', models: 'ok', search: 'ok', directory: 'ok', storage: 'ok', loopback: 'ok',
      })
    }
  }

  console.log('I6')
  async function denied(request: APIRequestContext, status: number) {
    for (const url of [list, detail, detail + '/diagnostics', detail + '/screenshot']) {
      expect((await request.get(url, { maxRedirects: 0 })).status()).toBe(status)
    }
    expect((await request.post(detail + '/actions', {
      headers: { Origin: origin }, data: { status: 'processing', revision: 1 }, maxRedirects: 0,
    })).status()).toBe(status)
  }
  await denied((await session()).request, 401)
  for (const index of [0, 1]) await denied((await session(index)).request, 403)
  const userId = batch + '-u3'
  const administrators = admin + 'administrators'
  const headers = { Origin: origin }
  try {
    expect((await platform.request.delete(administrators + '/' + userId, { headers })).status()).toBe(200)
    await denied(manager.request, 403)
  } finally {
    expect((await platform.request.post(administrators, { headers, data: { userId } })).status()).toBe(200)
  }
  expect((await manager.request.get(detail)).status()).toBe(200)
  expect(audit()).toEqual(Array.from({ length: 2 }, () => ({ action: 'feedback.viewAttachment', targetId: id, manager: 3 })))

  console.log('I7')
  await drawer.getByPlaceholder(/Internal note/).fill('Synthetic note ' + marker)
  const saved = manager.waitForResponse(detail + '/actions')
  await drawer.getByRole('button', { name: 'Save update' }).click()
  const updated = await saved
  expect(updated.status()).toBe(200)
  expect(await updated.json()).toMatchObject({ data: { revision: 2, status: 'pending' } })
  await drawer.getByText('Synthetic note ' + marker, { exact: true }).waitFor()
  const update = (revision: number, status: string) => platform.request.post(detail + '/actions', {
    headers, data: { revision, status }, maxRedirects: 0,
  })
  const prior = added().find(row => row.id === id)
  expect((await update(1, 'processing')).status()).toBe(409)
  expect(added().find(row => row.id === id)).toEqual(prior)
  expect(audit()).toHaveLength(3)
  const statuses = ['processing', 'resolved', 'processing', 'closed']
  for (const [index, status] of statuses.entries()) {
    expect((await update(index + 2, status)).status()).toBe(200)
    const row = added().find(row => row.id === id)
    expect(row).toMatchObject({ revision: index + 3, status })
    expect(Boolean(row?.finishedAt)).toBe(status !== 'processing')
  }
  expect(added().find(row => row.id === id)?.actions).toEqual(['pending', ...statuses].map((status, index) => ({
    status, revision: index + 2, manager: index === 0 ? 3 : 4,
  })))
  expect(audit().map(row => row.action).sort()).toEqual([
    ...Array<string>(5).fill('feedback.action'), 'feedback.viewAttachment', 'feedback.viewAttachment',
  ])
  expect(await find(platform.request, { reference: id, status: 'closed' })).toEqual({ total: 1, items: [{ id }] })

  console.log('I8')
  const { expired, oldImage } = baseline.samples
  expect(await find(manager.request, { reference: expired })).toEqual({ total: 0, items: [] })
  expect((await manager.request.get(list + '/' + expired)).status()).toBe(404)
  expect((await manager.request.get(list + '/' + oldImage + '/screenshot')).status()).toBe(404)
  const old = await manager.request.get(list + '/' + oldImage)
  expect(old.status()).toBe(200)
  expect(await old.json()).toMatchObject({ data: { status: 'pending', attachments: [] } })
  const final = state()
  expect(final.entries.filter(row => baseline.entries.some(base => base.id === row.id))).toEqual(baseline.entries)
  expect(final.audit.filter(row => row.targetId !== id)).toEqual(baseline.audit)
  expect(final.model).toEqual({ ...baseline.model, probes: baseline.model.probes + 2 })
  expect(added()).toHaveLength(6)
  expect(added().flatMap(row => row.attachments)).toHaveLength(6)
  expect(observe(dir, 'logs', since)).toMatchObject({ apiRejected: 1, proxyRejected: 1 })
})
