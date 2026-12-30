/** Exercise the dev manifest, actual Portal pages and API with a disposable database and loopback providers. */
import { fork } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, chromium, type Browser, type Page } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { preflight } from '../scripts/lify-preflight.ts'
import { developmentRuntimeDirectory } from '../scripts/desktop-build-paths.mjs'
import { writeDesktopLocaleCache } from '../src/locale-cache.ts'

const portal = process.env.LIFY_JOINT_PORTAL
const root = resolve(import.meta.dirname, '..')

it.skipIf(!portal)('runs Lify Dev against a disposable Portal and loopback inference', async () => {
  const child = fork(resolve(portal!, 'apps/api/src/modules/lify-desktop/joint-fixture.js'), [], {
    execArgv: [], execPath: process.env.LIFY_JOINT_NODE ?? process.execPath,
    env: {
      LIFY_JOINT_DATABASE_URL: process.env.LIFY_JOINT_DATABASE_URL,
      ...(process.env.LIFY_JOINT_PROXY === '1' && { LIFY_JOINT_PROXY: '1', PATH: process.env.PATH }),
    },
  })
  const exit = once(child, 'exit')
  onTestFinished(async () => {
    if (child.connected) child.disconnect()
    expect((await exit)[0]).toBe(0)
  })
  async function request(action: string): Promise<unknown> {
    const reply = once(child, 'message', { signal: AbortSignal.timeout(15_000) })
    child.send(action)
    const result = await Promise.race([reply, exit])
    return result[0]
  }
  const { origin, password, verificationKey } = z.object({
    origin: z.string().regex(/^http:\/\/127\.0\.0\.1:\d+$/), password: z.string(), verificationKey: z.string(),
  }).parse(await request('start'))
  const home = mkdtempSync(join(tmpdir(), 'lify-joint-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const directory = join(home, '.lify-dev', 'electron-user-data')
  writeDesktopLocaleCache(directory, 'en')
  const config = JSON.stringify({
    environment: 'dev', appId: 'com.lify.desktop.dev', revision: 'joint', portal: origin, issuer: origin,
    api: origin + '/api', clientId: 'lify-desktop-dev', audience: 'lify-api-dev', verificationKey,
  })
  const manifest = join(home, 'dev.json')
  const portals = join(home, 'portals.json')
  writeFileSync(manifest, config)
  writeFileSync(portals, JSON.stringify({ dev: origin, test: 'http://10.0.0.2:8080', prod: 'https://10.0.0.3:8443' }))
  const executablePath: unknown = createRequire(import.meta.url)('electron')
  if (typeof executablePath !== 'string') throw new Error('Missing Electron executable')
  for (const name of ['renderer', 'lib']) symlinkSync(join(root, name), join(home, name), 'dir')
  writeFileSync(join(home, 'package.json'), JSON.stringify({ name: 'lify-joint', main: 'entry.mjs' }))
  writeFileSync(join(home, 'entry.mjs'), [
    "import { app } from 'electron'",
    "app.setPath('home', app.getAppPath())",
    "await import('./lib/main.js')",
  ].join('\n'))
  const deployment = {
    LIFY_ENV: 'dev', LIFY_CONFIG: manifest, LIFY_PORTALS: portals,
    LIFY_DEV_SHA256: createHash('sha256').update(config).digest('hex'),
  }
  expect(preflight(deployment, home)).toBe('ok:desktop-dev')
  expect(await request('preflight:' + manifest)).toBe('ok:portal-dev')
  const launch = () => _electron.launch({
    executablePath, args: [home], timeout: 15_000,
    env: {
      DSH_DESKTOP_PRIMARY_RUNTIME_DIR: developmentRuntimeDirectory(),
      DSH_DESKTOP_DSH_DIR: join(root, '.desktop-build/development/project'),
      ...deployment,
    },
  })
  const chrome = await chromium.launch({ channel: 'chrome', env: { HOME: home } })
  onTestFinished(() => chrome.close())
  const browser = await chrome.newPage({ serviceWorkers: 'block' })
  await browser.route('**/*', (route) => {
    const url = new URL(route.request().url())
    return url.origin === origin || (url.hostname === '127.0.0.1' && url.pathname === '/oauth/callback')
      ? route.continue() : route.abort()
  })
  browser.setDefaultTimeout(8000)
  let app = await launch()
  onTestFinished(() => app.close())
  app.context().setDefaultTimeout(12_000)
  const page = await app.firstWindow()
  await page.waitForLoadState('load')
  expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(directory)
  const links = await app.evaluateHandle(({ shell }, issuer) => {
    const urls: string[] = []
    shell.openExternal = async (url) => {
      if (new URL(url).origin !== issuer) throw new Error('Unexpected destination')
      urls.push(url)
    }
    return urls
  }, origin)
  async function visit() {
    await expect.poll(async () => (await links.jsonValue()).length).toBe(1)
    await browser.goto(await links.evaluate(urls => urls.shift()!))
  }
  async function authorize() {
    await page.locator('button.primary').click()
    await visit()
  }
  async function login(account: string, secret: string) {
    if (account.includes('@')) await browser.getByText('邮箱登录', { exact: true }).click()
    await browser.locator('input[name=account]').fill(account)
    await browser.locator('input[name=password]').fill(secret)
    await browser.locator('button[type=submit]').click()
  }
  const approve = browser.locator('button[value=approve]')
  const nextPassword = randomUUID() + 'Aa1!'
  await authorize()
  await login('joint2', password)
  await browser.getByText('当前账号暂无使用权限').waitFor()
  await approve.click()
  await page.getByText('This account lacks access. Contact your administrator.').waitFor()
  expect(app.windows()).toHaveLength(1)
  await authorize()
  await browser.getByText('切换账号').click()
  await login('joint0', password)
  await browser.locator('[name=currentPassword]').fill(password)
  await browser.locator('[name=newPassword]').fill(nextPassword)
  await browser.locator('[name=confirmPassword]').fill(nextPassword)
  await browser.locator('button[type=submit]').click()
  await approve.waitFor()
  await request('fill')
  await browser.locator('button[value=cancel]').click()
  await page.getByRole('button', { name: 'Sign in with work account' }).waitFor()
  await authorize()
  await browser.getByText(/林示例/).waitFor()
  await browser.getByText(/设备已满/).waitFor()
  expect(await approve.isDisabled()).toBe(true)
  expect(await browser.locator('input[type=radio]').count()).toBe(3)
  await browser.getByRole('radio').first().check()
  const fields = await browser.locator('form').evaluate(form => form instanceof HTMLFormElement ? Array.from(new FormData(form).keys()) : [])
  expect(fields.sort()).toEqual(['replacement', 'request', 'userId'])
  await approve.click()
  await browser.getByText(/Return to Lify/).waitFor()
  async function onlineWindow() {
    await expect.poll(() => app.windows().some(w => w.url().startsWith('dsh-app:')), { timeout: 25_000 }).toBe(true)
    const window = app.windows().find(w => w.url().startsWith('dsh-app:'))!
    await window.getByText(/New session/i).first().waitFor({ timeout: 15_000 })
    return window
  }
  await page.getByText(/林示例/).waitFor({ timeout: 25_000 })
  const workspace = await onlineWindow()
  await workspace.getByText('Lify Local · Internal').first().waitFor()
  const stats = z.object({
    calls: z.array(z.string()), streams: z.number(), searches: z.number(), grants: z.number(),
    usage: z.array(z.object({
      model: z.string(), source: z.string(), status: z.string(), code: z.string().nullable(),
      inputTokens: z.number().nullable(), outputTokens: z.number().nullable(),
    })),
  })
  const state = async () => stats.parse(await request('state'))
  const editor = workspace.locator('[contenteditable=true]:visible').first()
  async function send(text: string) {
    await editor.fill(text)
    await editor.press('Enter')
  }
  await send('Hello')
  await workspace.getByText('Joint reply internal').first().waitFor()
  await expect.poll(async () => (await state()).usage[0]?.status).toBe('success')
  expect((await state()).usage[0]).toMatchObject({ inputTokens: 11, outputTokens: 4 })
  await request('hold')
  await send('Hold stream')
  await expect.poll(async () => (await state()).streams, { timeout: 8000 }).toBe(1)
  await workspace.getByText('Partial reply').first().waitFor()
  await workspace.getByRole('button', { name: 'Stop generating' }).click()
  await expect.poll(async () => (await state()).usage[1]?.status).toBe('cancelled')
  expect((await state()).streams).toBe(0)
  async function choose(current: string, next: string) {
    await workspace.getByRole('button', { name: 'Stop generating' }).waitFor({ state: 'hidden' })
    await workspace.getByText(current, { exact: true }).first().click()
    await workspace.getByText('Model', { exact: true }).click()
    await workspace.getByText(next, { exact: true }).first().click()
    await workspace.getByText('Model', { exact: true }).waitFor({ state: 'hidden', timeout: 4000 })
    await workspace.getByText(next, { exact: true }).first().waitFor({ timeout: 4000 })
  }
  const internal = 'Lify Local · Internal'
  const external = 'Lify Cloud · External'
  await choose(internal, external)
  const warnings = await app.evaluateHandle(({ dialog }) => {
    const prompts: string[] = []
    dialog.showMessageBox = async (_parent: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
      prompts.push(options?.detail ?? '')
      return { response: prompts.length === 1 ? 0 : 1, checkboxChecked: false }
    }
    return prompts
  })
  await send('Cancel this')
  await expect.poll(() => warnings.jsonValue()).toEqual([expect.stringContaining('earlier conversation context')])
  expect(await state()).toMatchObject({ calls: ['internal', 'internal'], grants: 0 })
  await send('Allow this')
  await workspace.getByText('Joint reply external').first().waitFor()
  await send('Continue')
  await expect.poll(async () => (await state()).usage[3]?.status).toBe('success')
  expect(await warnings.jsonValue()).toHaveLength(2)
  await choose(external, internal)
  await send('Back to internal')
  await expect.poll(async () => (await state()).usage[4]?.status).toBe('success')
  await choose(internal, external)
  await send('Ask again')
  await expect.poll(async () => (await state()).usage[5]?.status).toBe('success')
  expect(await warnings.jsonValue()).toHaveLength(3)
  await choose(external, internal)
  const calls = (await state()).usage.map(({ model, source, status, code }) => ({ model, source, status, ...(code && { code }) }))
  expect(calls).toEqual(JSON.parse(readFileSync(join(import.meta.dirname, 'expected/lify-model-calls.json'), 'utf8')))

  async function menu(name: string) {
    await workspace.getByRole('button', { name: 'Account menu' }).press('Enter')
    await workspace.getByRole('menuitem', { name }).press('Enter')
  }
  const baseline = await state()
  const feedback = async () => z.object({
    posts: z.number(),
    entries: z.array(z.object({
      id: z.uuid(), requestId: z.uuid().nullable(), attachments: z.array(z.string()),
      environment: z.string(), platform: z.string(), arch: z.string(), version: z.string(),
      status: z.string(), revision: z.number(),
    })),
  }).parse(await request('feedback'))
  expect(await feedback()).toEqual({ posts: 0, entries: [] })
  await menu('Feedback')
  const details = page.getByRole('textbox', { name: 'Feedback details' })
  await details.fill('Synthetic feedback')
  await page.getByRole('button', { name: /About Lify/ }).click()
  await page.getByRole('button', { name: 'Check connection' }).click()
  const output = join(home, 'report.json')
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, output)
  await page.getByRole('button', { name: 'Export diagnostics' }).click()
  await page.getByText('Diagnostics exported.').waitFor()
  const report = readFileSync(output, 'utf8')
  expect(report).not.toMatch(/127\.0\.0\.1|joint0|林示例|Synthetic feedback|Joint reply/)
  expect(JSON.parse(report)).toMatchObject({ checks: {
    portal: 'ok', authorization: 'ok', gateway: 'ok', storage: 'ok', search: 'missing',
  } })
  expect(await state()).toMatchObject({ grants: 0, searches: 0, calls: calls.map(call => call.source) })
  await page.getByRole('button', { name: 'Feedback' }).click()
  const attach = page.getByRole('checkbox', { name: /redacted diagnostics/ })
  const submit = page.getByRole('button', { name: 'Submit feedback' })
  const reference = page.getByRole('textbox', { name: /Request ID/ })
  const picker = page.locator('input[type=file]')
  const remove = page.getByRole('button', { name: /Remove screenshot/ })
  const back = page.getByRole('button', { name: 'Back to account' })
  const image = { name: 'demo.png', mimeType: 'image/png',
    buffer: await page.getByRole('heading', { name: 'Feedback' }).screenshot() }
  const problem = randomUUID()
  const receipts = new Set<string>()
  for (const files of [[], ['screenshot'], ['diagnostics'], ['diagnostics', 'screenshot']]) {
    if (receipts.size) {
      await menu('Feedback')
      await details.waitFor()
      expect(await details.inputValue()).toBe('')
      expect(await reference.inputValue()).toBe('')
      expect(await remove.count()).toBe(0)
      await details.fill('Synthetic feedback ' + files.join(' '))
    }
    expect(await attach.isChecked()).toBe(false)
    if (files.includes('diagnostics')) {
      await page.getByRole('button', { name: /About Lify/ }).click()
      await page.getByRole('button', { name: 'Check connection' }).click()
      await page.getByRole('button', { name: 'Check again' }).waitFor()
      await page.getByRole('button', { name: 'Feedback' }).click()
      await attach.check()
      await page.getByRole('button', { name: /About Lify/ }).click()
      await page.getByRole('button', { name: 'Check again' }).click()
      await page.getByRole('button', { name: 'Feedback' }).click()
      expect(await attach.isChecked()).toBe(false)
      await attach.check()
    }
    await picker.setInputFiles(image)
    if (!files.includes('screenshot')) await remove.click()
    if (files.length === 2) await reference.fill(problem)
    await submit.click()
    const id = z.uuid().parse(await page.getByRole('status').filter({ hasText: 'Submitted with reference' })
      .locator('strong').textContent())
    receipts.add(id)
    const result = await feedback()
    expect(result.posts).toBe(receipts.size)
    expect(result.entries).toHaveLength(receipts.size)
    expect(result.entries.find(entry => entry.id === id)).toMatchObject({
      attachments: files, requestId: files.length === 2 ? problem : null, status: 'pending', revision: 1,
      environment: 'dev', platform: process.platform, arch: process.arch, version: z.object({ version: z.string() }).parse(JSON.parse(report)).version,
    })
    await back.click()
  }
  const combined = (await feedback()).entries.find(entry => entry.requestId === problem)!
  await menu('Feedback')
  await details.fill('Synthetic feedback uncertain')
  await picker.setInputFiles({ ...image, buffer: Buffer.from('invalid') })
  await submit.click()
  await page.getByText(/Check the request ID/).waitFor()
  expect(await details.inputValue()).toBe('Synthetic feedback uncertain')
  expect((await feedback()).posts).toBe(4)
  await remove.click()
  await picker.setInputFiles(image)
  for (const [index, fault] of ['rejectFeedback', 'failFeedback', 'loseReceipt'].entries()) {
    expect(await request(fault)).toBe(true)
    await submit.click()
    await page.getByText(fault === 'rejectFeedback' ? /Submission rejected/ : /Delivery uncertain/).waitFor()
    await expect.poll(() => submit.isEnabled()).toBe(true)
    expect(await details.inputValue()).toBe('Synthetic feedback uncertain')
    expect(await remove.isVisible()).toBe(true)
    const result = await feedback()
    expect(result.posts).toBe(5 + index)
    expect(result.entries).toHaveLength(fault === 'loseReceipt' ? 5 : 4)
  }
  await back.click()
  const uncertain = (await feedback()).entries.find(entry => !receipts.has(entry.id))!
  expect(uncertain.attachments).toEqual(['screenshot'])
  await reviewFeedback(chrome, browser, origin, password, combined.id, problem, uncertain.id, request)
  expect((await feedback()).entries.find(entry => entry.id === combined.id)).toMatchObject({ status: 'closed', revision: 6 })
  expect(await state()).toEqual(baseline)
  await workspace.bringToFront()
  await menu('Settings')
  await workspace.getByText('joint0@example.invalid').waitFor()
  expect(await workspace.getByText(/Lify administration|Top up|Account balance/).count()).toBe(0)
  await workspace.getByText(/3 \/ 3/).waitFor()
  for (const [name, count] of [['Sign out device', 2], ['Sign out all other devices', 1]] as const) {
    await workspace.getByRole('button', { name }).first().click()
    await workspace.getByRole('button', { name: 'Sign out', exact: true }).click()
    await workspace.getByText(String(count) + ' / 3', { exact: false }).waitFor()
  }
  const profile = workspace.getByRole('button', { name: 'Profile and password' })
  await profile.click()
  await visit()
  const proceed = browser.getByText('核对账号并继续')
  await proceed.click()
  await browser.waitForURL(origin + '/profile')
  await profile.click()
  await visit()
  await browser.getByText('切换账号').click()
  await login('joint1@example.invalid', password)
  await proceed.click()
  await browser.getByText(/浏览器与桌面账号不一致/).waitFor()
  await workspace.keyboard.press('Escape')
  await workspace.evaluate(() => { localStorage.setItem('joint', 'first') })
  await page.getByRole('button', { name: 'New workspace window' }).click()
  await expect.poll(() => app.windows().length).toBe(3)
  const other = app.windows().find(w => w !== page && w !== workspace)!
  await other.waitForURL('dsh-app://app/**')
  expect(await other.evaluate(() => localStorage.getItem('joint'))).toBe('first')
  async function switchAccount() {
    await page.getByRole('button', { name: 'Switch account' }).click()
    await page.getByRole('button', { name: 'Sign in with work account' }).waitFor({ timeout: 20_000 })
    expect(app.windows()).toHaveLength(1)
    await authorize()
  }
  await request('search')
  await switchAccount()
  await browser.getByText(/陈示例/).waitFor()
  await approve.click()
  const second = await onlineWindow()
  expect(await second.evaluate(() => localStorage.getItem('joint'))).toBeNull()
  const input = second.locator('[contenteditable=true]:visible').first()
  await input.fill('Search sample')
  await input.press('Enter')
  await second.getByText('Search complete internal').first().waitFor({ timeout: 15_000 })
  expect((await state()).searches).toBe(1)
  await expect.poll(async () => (await state()).usage.at(-1)?.status).toBe('success')
  const afterSearch = await state()
  await second.getByRole('button', { name: 'Account menu' }).press('Enter')
  await second.getByRole('menuitem', { name: 'Feedback' }).press('Enter')
  await page.getByRole('button', { name: /About Lify/ }).click()
  for (const [action, label, search] of [
    ['degradeSearch', 'Check connection', 'failed'], ['restoreSearch', 'Check again', 'ok'],
  ] as const) {
    const probes = z.number().parse(await request(action))
    rmSync(output, { force: true })
    await page.getByRole('button', { name: label }).click()
    await page.getByRole('button', { name: 'Export diagnostics' }).click()
    await expect.poll(() => request('probes')).toBe(probes + 1)
    await page.getByText('Diagnostics exported.').waitFor()
    expect(JSON.parse(readFileSync(output, 'utf8'))).toMatchObject({ checks: { search } })
    expect(await state()).toEqual(afterSearch)
  }
  await back.click()
  await switchAccount()
  await browser.getByText('切换账号').click()
  await login('joint0', nextPassword)
  await approve.click()
  const again = await onlineWindow()
  expect(await again.evaluate(() => localStorage.getItem('joint'))).toBe('first')
  await request('offline')
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await page.getByText('Offline mode').waitFor()
  await page.getByRole('button', { name: /About Lify/ }).click()
  await back.waitFor()
  expect(await page.getByRole('button', { name: 'Feedback' }).count()).toBe(0)
  await back.click()
  expect((await feedback()).posts).toBe(7)
  async function offlineWindow(account: Page) {
    await expect.poll(() => app.windows().length, { timeout: 15_000 }).toBe(2)
    const window = app.windows().find(w => w !== account)!
    await window.getByRole('textbox', { name: 'Local draft' }).waitFor()
    return window
  }
  await expect.poll(() => again.isClosed(), { timeout: 15_000 }).toBe(true)
  const reader = await offlineWindow(page)
  await reader.getByRole('textbox', { name: 'Local draft' }).fill('Offline sample')
  await reader.getByRole('button', { name: /Hello/ }).first().waitFor()
  await app.close()
  app = await launch()
  const restored = await app.firstWindow()
  restored.setDefaultTimeout(15_000)
  app.context().setDefaultTimeout(15_000)
  await restored.getByText('Offline mode').waitFor()
  const offline = await offlineWindow(restored)
  expect(await offline.getByRole('textbox', { name: 'Local draft' }).inputValue()).toBe('Offline sample')
  await request('online')
  await restored.getByRole('button', { name: 'Reconnect' }).click()
  const returned = await onlineWindow()
  expect(offline.isClosed()).toBe(true)
  await returned.getByText(internal).first().waitFor({ timeout: 5000 })
  const finalEditor = returned.locator('[contenteditable=true]:visible').first()
  await request('hold')
  await finalEditor.fill('Hold stream')
  await finalEditor.press('Enter')
  await expect.poll(async () => (await state()).streams, { timeout: 8000 }).toBe(1)
  await request('deny')
  await expect.poll(async () => (await state()).streams).toBe(0)
  await expect.poll(async () => (await state()).usage.at(-1)?.code).toBe('MODEL_REVOKED')
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('suspend'); powerMonitor.emit('resume') })
  await restored.getByText('This account lacks access. Contact your administrator.').waitFor()
  expect(returned.isClosed()).toBe(true)
  expect(await request('prune')).toBe(true)
})

async function reviewFeedback(chrome: Browser, employee: Page, origin: string, password: string, id: string,
  problem: string, uncertain: string, request: (action: string) => Promise<unknown>) {
  const list = origin + '/api/lify/admin/feedback'
  const detail = list + '/' + id
  async function session(account: string) {
    const tab = await chrome.newPage({ serviceWorkers: 'block' })
    tab.setDefaultTimeout(10_000)
    await tab.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    const response = await tab.request.post(origin + '/api/auth/login', {
      data: { loginMethod: 'employeeNo', account, password }, maxRedirects: 0,
    })
    expect(response.status()).toBe(200)
    return tab
  }
  async function denied(tab: Page) {
    for (const url of [list, detail, detail + '/diagnostics', detail + '/screenshot']) {
      expect((await tab.request.get(url)).status()).toBe(403)
    }
    expect((await tab.request.post(detail + '/actions', {
      headers: { Origin: origin }, data: { status: 'processing', revision: 1 },
    })).status()).toBe(403)
  }
  await denied(employee)
  const other = await session('joint1')
  await denied(other)
  await other.close()
  const manager = await session('joint3')
  const platform = await session('joint4')
  const lookup = await platform.request.get(list + '?reference=' + uncertain)
  expect(await lookup.json()).toMatchObject({ data: { total: 1, items: [{ id: uncertain, excerpt: 'Synthetic feedback uncertain' }] } })
  await manager.goto(origin + '/lify-admin')
  await manager.getByRole('button', { name: 'English' }).click()
  await manager.getByRole('tab', { name: 'Feedback' }).click()
  await manager.getByPlaceholder('Feedback or request ID').fill(problem)
  const filtered = manager.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.origin + url.pathname === list && url.searchParams.get('reference') === problem
  })
  await manager.getByRole('button', { name: 'Filter' }).click()
  expect((await filtered).status()).toBe(200)
  const buttons = manager.getByRole('button', { name: 'Details' })
  await expect.poll(() => buttons.count()).toBe(1)
  await manager.getByText(id, { exact: true }).first().waitFor()
  const opened = manager.waitForResponse(detail)
  await buttons.click()
  expect((await opened).status()).toBe(200)
  const drawer = manager.getByRole('dialog')
  await drawer.getByText('Synthetic feedback diagnostics screenshot').waitFor()
  await drawer.getByText('joint0@example.invalid').waitFor()
  expect(await request('feedbackAudit')).toEqual([])
  for (const kind of ['Screenshot', 'Diagnostics']) {
    const loaded = manager.waitForResponse(detail + '/' + kind.toLowerCase())
    await drawer.getByRole('button', { name: kind }).click()
    const response = await loaded
    expect(response.status()).toBe(200)
    expect(response.headers()['cache-control']).toContain('no-store')
    if (kind === 'Screenshot') {
      const image = drawer.getByRole('img', { name: kind })
      await expect.poll(() => image.evaluate(node => node instanceof HTMLImageElement && node.naturalWidth > 0)).toBe(true)
    } else {
      await drawer.getByText('Loopback').waitFor()
      expect(JSON.stringify(await response.json())).not.toMatch(/127\.0\.0\.1|joint0|Synthetic feedback|Joint reply|Bearer|\/Users\//)
    }
  }
  await drawer.getByPlaceholder(/Internal note/).fill('Internal update')
  const saved = manager.waitForResponse(detail + '/actions')
  await drawer.getByRole('button', { name: 'Save update' }).click()
  const receipt = await saved
  expect(receipt.status()).toBe(200)
  expect(await receipt.json()).toMatchObject({ data: { revision: 2 } })
  await drawer.getByText('Internal update', { exact: true }).waitFor()
  const update = (revision: number, status: string) => platform.request.post(detail + '/actions', {
    headers: { Origin: origin }, data: { revision, status },
  })
  expect((await update(1, 'processing')).status()).toBe(409)
  const statuses = ['processing', 'resolved', 'processing', 'closed']
  for (const [index, status] of statuses.entries()) {
    expect((await update(index + 2, status)).status()).toBe(200)
  }
  const history = await platform.request.get(detail)
  expect(await history.json()).toMatchObject({ data: { status: 'closed', revision: 6,
    actions: ['pending', ...statuses].reverse().map(status => ({ status })) } })
  expect(await request('removeManager')).toBe(true)
  await denied(manager)
  const logs = z.array(z.object({ targetId: z.literal(id), action: z.string() })).parse(await request('feedbackAudit'))
  expect(logs.map(log => log.action).sort()).toEqual([
    ...Array<string>(5).fill('feedback.action'), 'feedback.viewAttachment', 'feedback.viewAttachment',
  ])
  await manager.close()
  await platform.close()
}
