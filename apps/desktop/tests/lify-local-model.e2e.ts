/** Explicitly selected loopback model, search and diagnostics acceptance. */
import { Context } from '@deepseek-ai/cordis'
import { JsonlSessionPersistence } from '@deepseek-ai/dsh-session-persistence-jsonl'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, request } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { report } from '../src/lify-support-api.ts'
import { resolveLifyProfile } from '../src/lify-profile.ts'
import { lifyWorkspace } from '../src/lify-workspace.ts'
import { setup } from './lify-local-launch.ts'

const run = process.env.LIFY_LOCAL_MODEL
const origin = 'http://127.0.0.1:39160'
const admin = '/api/lify/admin/'
const internal = 'Mock internal · Internal'
const external = 'Mock external · External'
const snapshot = z.object({
  calls: z.number(), active: z.number(), interrupted: z.number(), probes: z.number(), searches: z.number(),
  version: z.number(), grants: z.number(), usage: z.array(z.object({
    employee: z.number(), model: z.string(), source: z.string(), status: z.string(), code: z.string().nullable(), version: z.number(),
  })),
})

function observe(dir: string, action = 'state') {
  const script = resolve(import.meta.dirname, '../../../../agent-portal/apps/api/src/modules/lify-desktop/rehearsal/model.js')
  const text = execFileSync(process.env.LIFY_JOINT_NODE ?? process.execPath, [script, action, dir], {
    encoding: 'utf8', env: { PATH: process.env.PATH }, stdio: 'pipe', timeout: 30_000,
  })
  return snapshot.parse(JSON.parse(text))
}

async function checkHistory(root: string, start: number, expected: [string, string][]) {
  const ctx = new Context()
  try {
    const signal = AbortSignal.timeout(12_000)
    const reader = new JsonlSessionPersistence(ctx, { root })
    const entries = await reader.list({ signal })
    for (const { header, location } of entries) {
      if (location?.kind !== 'jsonl' || header.origin) continue
      if (!realpathSync(location.path).startsWith(realpathSync(root) + '/')) throw new Error('Unexpected session path')
      const { events } = await reader.readStoredLog(location.path, header.id, signal)
      let index = 0
      for (const event of events) {
        const item = expected[index]
        if (item && event.time >= start && event.type === item[0] && JSON.stringify(event.data).includes(item[1])) index++
      }
      if (index === expected.length) return
    }
    throw new Error('Missing local acceptance history')
  } finally {
    await ctx.fiber.dispose()
  }
}

it.skipIf(!run)('streams through the retained gateway and checks search and diagnostics without external providers', async () => {
  const dir = run!
  const start = Date.now()
  const initial = observe(dir, 'start')
  const baseline = observe(dir, 'tickets')
  expect(baseline).toEqual({ ...initial, probes: initial.probes + 1 })
  const state = () => observe(dir)
  const active = z.object({
    home: z.string().regex(/^desktop\/home\/g-[a-zA-Z0-9]{6}$/),
    chrome: z.string().regex(/^desktop\/chrome\/g-[a-zA-Z0-9]{6}$/),
  }).parse(JSON.parse(readFileSync(join(dir, 'G-active.json'), 'utf8')))
  for (const name of [active.home, active.chrome]) {
    const stat = lstatSync(join(dir, name))
    expect(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077)).toBe(true)
  }
  const { batch, passwords } = z.object({ batch: z.uuid(), passwords: z.array(z.string()).length(5) })
    .parse(JSON.parse(readFileSync(join(dir, 'batch/accounts.json'), 'utf8')))
  passwords[0] = readFileSync(join(dir, 'batch/changed-password'), 'utf8')
  const manager = await request.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin }, maxRedirects: 0 })
  onTestFinished(() => manager.dispose())
  expect((await manager.post('/api/auth/login', {
    data: { account: 'joint3', loginMethod: 'employeeNo', password: passwords[3] },
  })).status()).toBe(200)
  const { home, launch, directory, env } = setup(dir, join(dir, active.home))
  const chrome = await chromium.launchPersistentContext(join(dir, active.chrome), {
    channel: 'chrome', serviceWorkers: 'block', env: { HOME: home }, args: ['--disable-background-networking'],
  })
  onTestFinished(() => chrome.close())
  await chrome.route('**/*', (route) => {
    const url = new URL(route.request().url())
    return url.origin === origin || (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/oauth/callback')
      ? route.continue() : route.abort()
  })
  const browser = await chrome.newPage()
  browser.setDefaultTimeout(12_000)
  let app = await launch()
  onTestFinished(() => app.close())
  async function account() {
    app.context().setDefaultTimeout(16_000)
    const page = await app.firstWindow()
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(directory)
    return page
  }
  let page = await account()
  async function online() {
    await expect.poll(() => app.windows().some(w => w.url().startsWith('dsh-app:')), { timeout: 25_000 }).toBe(true)
    const window = app.windows().find(w => w.url().startsWith('dsh-app:'))!
    await window.getByText(/New session/i).first().waitFor()
    return window
  }
  async function login(index: number, change: boolean) {
    if (change) {
      await stop().waitFor({ state: 'hidden' })
      await workspace.getByRole('button', { name: 'Account menu' }).press('Enter')
      await workspace.getByRole('menuitem', { name: 'Sign out' }).press('Enter')
      await page.getByRole('button', { name: 'Sign in with work account' }).waitFor()
    }
    await chrome.clearCookies()
    const links = await app.evaluateHandle(({ shell }, issuer) => {
      const urls: string[] = []
      shell.openExternal = async (url) => {
        if (new URL(url).origin !== issuer) throw new Error('Unexpected destination')
        urls.push(url)
      }
      return urls
    }, origin)
    await page.locator('button.primary').click()
    await expect.poll(() => links.evaluate(urls => urls.length)).toBe(1)
    await browser.goto(await links.evaluate(urls => urls.shift()!))
    await browser.locator('input[name=account]').fill('joint' + String(index))
    await browser.locator('input[name=password]').fill(passwords[index]!)
    await browser.locator('button[type=submit]').click()
    await browser.locator('button[value=approve]').click()
    return online()
  }
  async function restart() {
    await app.close()
    app = await launch()
    page = await account()
    return online()
  }
  const idle = page.getByRole('button', { name: 'Sign in with work account' })
  await expect.poll(async () => await idle.isVisible() || app.windows().some(w => w.url().startsWith('dsh-app:')),
    { timeout: 25_000 }).toBe(true)
  let workspace = await idle.isVisible() ? await login(0, false) : await online()
  const stop = () => workspace.getByRole('button', { name: 'Stop generating' })
  await workspace.getByRole('button', { name: 'Account menu' }).filter({ hasText: /陈示例|林示例/ }).waitFor()
  if (await workspace.getByText(/陈示例/).count()) workspace = await login(0, true)
  await workspace.getByText(/林示例/).first().waitFor()
  async function send(text: string) {
    await stop().waitFor({ state: 'hidden' })
    const editor = workspace.locator('[contenteditable=true]:visible').first()
    await editor.fill(text)
    await editor.press('Enter')
  }
  let count = baseline.calls
  async function settled(employee: number, status = 'success', source = 'internal', code: string | null = null) {
    count++
    await expect.poll(() => {
      const data = state()
      const row = data.usage[count - 1]
      return row && row.status !== 'pending' && !data.active ? row : undefined
    }, { timeout: 15_000 }).toMatchObject({ employee, source, status, code, model: 'lify-' + source })
    const data = state()
    expect(data.calls).toBe(count)
    expect(data.grants).toBe(0)
    expect(data.usage[count - 1]?.version).toBe(data.version)
  }
  async function held() {
    const before = await workspace.getByText(/Joint reply/).count()
    await send('Hold stream')
    await expect.poll(() => workspace.getByText(/Joint reply/).count(), { timeout: 8000 }).toBeGreaterThan(before)
    expect(state().active).toBe(1)
  }
  async function choose(current: string, next: string) {
    await stop().waitFor({ state: 'hidden' })
    await workspace.getByText(current, { exact: true }).first().click()
    await workspace.getByText('Model', { exact: true }).click()
    await workspace.getByText(next, { exact: true }).first().click()
    await workspace.getByText('Model', { exact: true }).waitFor({ state: 'hidden' })
    await workspace.getByText(next, { exact: true }).first().waitFor()
  }
  console.log('H2-H4')
  await workspace.getByText(internal).first().waitFor()
  await send('Hello')
  await workspace.getByText('Joint reply internal').first().waitFor()
  await settled(0)
  await held()
  await stop().click()
  await settled(0, 'cancelled', 'internal', 'CANCELLED')
  expect(state().interrupted).toBe(baseline.interrupted + 1)
  console.log('H5')
  await choose(internal, external)
  const warnings = await app.evaluateHandle(({ dialog }) => {
    const prompts: boolean[] = []
    const show = dialog.showMessageBox.bind(dialog)
    dialog.showMessageBox = async (_parent: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
      prompts.push(Boolean(options?.detail?.includes('earlier conversation context')))
      if (prompts.length === 3) dialog.showMessageBox = show
      return { response: prompts.length === 1 ? 0 : 1, checkboxChecked: false }
    }
    return prompts
  })
  const before = state()
  await send('Cancel this')
  await expect.poll(() => warnings.jsonValue()).toEqual([true])
  await stop().waitFor({ state: 'hidden' })
  expect(state()).toEqual(before)
  await send('Allow this')
  await workspace.getByText('Joint reply external').first().waitFor()
  await settled(0, 'success', 'external')
  await send('Continue')
  await settled(0, 'success', 'external')
  expect(await warnings.jsonValue()).toEqual([true, true])
  await choose(external, internal)
  await send('Back to internal')
  await settled(0)
  await choose(internal, external)
  await send('Ask again')
  await settled(0, 'success', 'external')
  expect(await warnings.jsonValue()).toEqual([true, true, true])
  await choose(external, internal)
  const calls = state().usage.slice(baseline.calls).map(({ model, source, status, code }) => ({
    model, source, status, ...(code && { code }),
  }))
  expect(calls).toEqual(JSON.parse(readFileSync(join(import.meta.dirname, 'expected/lify-model-calls.json'), 'utf8')))
  console.log('H6-H7')
  await workspace.getByRole('button', { name: 'New session', exact: true }).first().click()
  await send('Stream check')
  await settled(0)
  await send('Break stream')
  await expect.poll(() => state().interrupted, { timeout: 8000 }).toBe(baseline.interrupted + 2)
  await stop().waitFor({ state: 'hidden' })
  const broken = state().usage[count]
  if (!broken?.code) throw new Error('Missing upstream failure')
  expect(['failed', 'interrupted']).toContain(broken.status)
  await settled(0, broken.status, 'internal', broken.code)
  await send('Recovery sample')
  await settled(0)
  async function diagnose(search: 'ok' | 'missing' | 'failed') {
    const previous = state()
    const output = join(dir, 'desktop', randomUUID() + '.json')
    await app.evaluate(({ dialog }, options) => {
      if (options.failed) process.env.LOCAL_SEARCH_DOWN = '1'
      else delete process.env.LOCAL_SEARCH_DOWN
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: options.output })
    }, { output, failed: search === 'failed' })
    try {
      await workspace.getByRole('button', { name: 'Account menu' }).press('Enter')
      await workspace.getByRole('menuitem', { name: 'Feedback' }).press('Enter')
      await page.getByRole('button', { name: /About Lify/ }).click()
      await page.getByRole('button', { name: /Check connection|Check again/ }).click()
      await page.getByRole('button', { name: 'Export diagnostics' }).click()
      await page.getByText('Diagnostics exported.').waitFor()
      const raw = readFileSync(output, 'utf8')
      expect(/127\.0\.0\.1|joint\d|示例|sample|Joint reply|Bearer|\/Users\/|\/private\//i.test(raw)).toBe(false)
      const data = report.parse(JSON.parse(raw))
      expect(data.checks).toEqual({
        portal: 'ok', authorization: 'ok', gateway: 'ok', models: 'ok', search, directory: 'ok', storage: 'ok', loopback: 'ok',
      })
      expect(state()).toEqual({ ...previous, probes: previous.probes + Number(search === 'ok') })
      await page.getByRole('button', { name: 'Close' }).click()
    } finally {
      rmSync(output, { force: true })
      await app.evaluate(() => { delete process.env.LOCAL_SEARCH_DOWN })
    }
  }
  console.log('H8')
  workspace = await login(1, true)
  await workspace.getByText(internal).first().waitFor()
  await workspace.getByText(internal, { exact: true }).first().click()
  await workspace.getByText('Model', { exact: true }).click()
  expect(await workspace.getByText(external, { exact: true }).count()).toBe(0)
  await workspace.keyboard.press('Escape')
  await workspace.keyboard.press('Escape')
  await send('Search readiness')
  await settled(1)
  const results = workspace.getByText('Search complete internal', { exact: true })
  const previousResults = await results.count()
  await send('Search sample')
  await expect.poll(() => results.count(), { timeout: 15_000 }).toBeGreaterThan(previousResults)
  count++
  await settled(1)
  const searched = state()
  expect(searched.searches).toBe(baseline.searches + 1)
  expect(searched.usage[count - 2]).toMatchObject({ employee: 1, status: 'success', source: 'internal', version: searched.version })
  console.log('H9-H10')
  await diagnose('ok')
  await diagnose('failed')
  await diagnose('ok')
  const settings = async () => {
    const response = await manager.get(admin + 'settings')
    expect(response.status()).toBe(200)
    return z.object({ data: z.object({ version: z.number(), searchURL: z.string().optional() }).loose() })
      .parse(await response.json()).data
  }
  const { version, searchURL, ...without } = await settings()
  expect(searchURL).toBe('http://127.0.0.1:39162/search')
  const publish = async (revision: number, value: object) => {
    const result = await manager.put(admin + 'settings', { data: { version: revision, settings: value } })
    expect(result.status()).toBe(200)
  }
  try {
    await publish(version, without)
    workspace = await restart()
    await diagnose('missing')
    await send('No search configured')
    await settled(1)
  } finally {
    const current = await settings()
    if (current.searchURL === undefined && current.version === version + 1) {
      await publish(current.version, { ...without, searchURL })
    }
  }
  workspace = await restart()
  await diagnose('ok')
  console.log('H11')
  await send('Revocation readiness')
  await settled(1)
  await held()
  const rule = await manager.post(admin + 'rules', { data: { subject: 'user', subjectId: batch + '-u1', effect: 'deny' } })
  expect(rule.status()).toBe(200)
  const { data } = z.object({ data: z.object({ id: z.string().min(1) }) }).parse(await rule.json())
  try {
    await settled(1, 'interrupted', 'internal', 'MODEL_REVOKED')
    expect(state().interrupted).toBe(baseline.interrupted + 3)
    await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('suspend'); powerMonitor.emit('resume') })
    await page.getByText('This account lacks access. Contact your administrator.').waitFor()
    expect(workspace.isClosed()).toBe(true)
  } finally {
    expect((await manager.delete(admin + 'rules/' + encodeURIComponent(data.id))).status()).toBe(200)
  }
  console.log('H12')
  workspace = await login(1, false)
  await workspace.getByText(internal).first().waitFor()
  workspace = await login(0, true)
  await workspace.getByText(internal).first().waitFor()
  expect((await manager.post('/api/auth/logout')).status()).toBe(200)
  const profile = resolveLifyProfile(false, {}, env, home)
  const sessions = (employee: string) => join(lifyWorkspace(profile, batch + employee).home, 'sessions')
  await checkHistory(sessions('-u0'), start, [
    ['user/message', 'Break stream'], ['turn/end', 'Cannot read model response'],
    ['user/message', 'Recovery sample'], ['assistant/message', 'Joint reply internal'],
  ])
  await checkHistory(sessions('-u1'), start, [
    ['user/message', 'Search sample'], ['tool/result', 'Joint search'], ['assistant/message', 'Search complete internal'],
  ])
  const final = observe(dir, 'finish')
  expect(final.calls).toBe(count)
  expect(final.searches).toBe(baseline.searches + 1)
  expect(final.version).toBe(version + 2)
})
