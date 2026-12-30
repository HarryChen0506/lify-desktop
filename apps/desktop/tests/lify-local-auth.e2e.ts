/** Opt-in G acceptance on the retained local batch. No model or search actions. */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, renameSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron, chromium, request, type Page } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { localProfiles } from '../scripts/lify-local.ts'
import { developmentRuntimeDirectory } from '../scripts/desktop-build-paths.mjs'
import { writeDesktopLocaleCache } from '../src/locale-cache.ts'

const run = process.env.LIFY_LOCAL_AUTH
const root = resolve(import.meta.dirname, '..')
const origin = 'http://127.0.0.1:39160'
const admin = '/api/lify/admin/'
const slot = z.object({ id: z.uuid(), userId: z.string() })

function guard(dir: string, action: 'status' | 'finish') {
  if (!/^\/private\/tmp\/lify-61f-[a-z0-9]{8,20}$/.test(dir)) throw new Error('Invalid batch')
  const tool = resolve(root, '../../../agent-portal/apps/api/src/modules/lify-desktop/rehearsal/auth.js')
  const result = execFileSync(process.env.LIFY_JOINT_NODE ?? process.execPath, [tool, action, dir], {
    env: { PATH: process.env.PATH }, encoding: 'utf8', stdio: 'pipe', timeout: 40_000,
  })
  return z.object({ changeRequired: z.boolean(), devices: z.array(z.number()) }).parse(JSON.parse(result))
}

function setup(dir: string) {
  const { env, browser } = localProfiles(join(dir, 'desktop'), readFileSync(join(dir, 'review.sha256'), 'utf8'))
  const home = mkdtempSync(join(env.HOME, 'g-'))
  const directory = join(home, '.lify-dev', 'electron-user-data')
  writeDesktopLocaleCache(directory, 'en')
  for (const name of ['renderer', 'lib']) {
    const link = join(home, name)
    if (!existsSync(link)) symlinkSync(join(root, name), link, 'dir')
    expect(readlinkSync(link)).toBe(join(root, name))
  }
  const files = {
    'package.json': JSON.stringify({ name: 'lify-local-auth', main: 'entry.mjs' }),
    'entry.mjs': [
      "import { app, shell } from 'electron'",
      "app.setPath('home', app.getAppPath())",
      "shell.openExternal = async () => { throw new Error('External navigation blocked') }",
      'const send = globalThis.fetch',
      'const hosts = new Set()',
      'globalThis.fetch = (url, options) => {',
      '  const target = new URL(url)',
      "  if (target.protocol === 'http:' && target.hostname === '127.0.0.1' && Number(target.port) > 1024",
      "    && !['3101','3102','5174'].includes(target.port) && options?.method === 'POST'",
      "    && target.pathname === '/api/settings/describe') hosts.add(target.origin)",
      '  if (hosts.has(target.origin)) return send(url, options)',
      "  if (target.origin !== 'http://127.0.0.1:39160' || process.env.LOCAL_DISCONNECT) throw new TypeError('Offline')",
      '  return send(url, options)',
      '}',
      "await import('./lib/main.js')",
    ].join('\n'),
  }
  for (const [name, content] of Object.entries(files)) {
    const path = join(home, name)
    if (!existsSync(path)) writeFileSync(path, content, { flag: 'wx', mode: 0o600 })
    if (!lstatSync(path).isFile() || readFileSync(path, 'utf8') !== content) throw new Error('Unexpected launcher')
  }
  const executablePath: unknown = createRequire(import.meta.url)('electron')
  if (typeof executablePath !== 'string') throw new Error('Missing Electron executable')
  const launch = (offline = false) => _electron.launch({
    executablePath, args: [home], timeout: 20_000, env: {
      LIFY_ENV: env.LIFY_ENV, LIFY_CONFIG: env.LIFY_CONFIG, LIFY_PORTALS: env.LIFY_PORTALS,
      LIFY_DEV_SHA256: env.LIFY_DEV_SHA256, ...(offline && { LOCAL_DISCONNECT: '1' }),
      DSH_DESKTOP_PRIMARY_RUNTIME_DIR: developmentRuntimeDirectory(),
      DSH_DESKTOP_DSH_DIR: join(root, '.desktop-build/development/project'),
    },
  })
  return { home, browser, directory, launch }
}

it.skipIf(!run)('checks local desktop identity, device ownership and revocation', async () => {
  const dir = run!
  expect(guard(dir, 'status')).toEqual({ changeRequired: true, devices: [1, 3, 0, 0, 0] })
  const { batch, passwords } = z.object({ batch: z.uuid(), passwords: z.array(z.string()).length(5) })
    .parse(JSON.parse(readFileSync(join(dir, 'batch/accounts.json'), 'utf8')))
  const changedPassword = join(dir, 'batch/changed-password')
  if (existsSync(changedPassword)) passwords[0] = readFileSync(changedPassword, 'utf8')
  const a = batch + '-u0'
  const b = batch + '-u1'
  const manager = await request.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin }, maxRedirects: 0 })
  onTestFinished(() => manager.dispose())
  const credentials = (index: number) => ({ loginMethod: 'employeeNo', account: 'joint' + String(index), password: passwords[index] })
  expect((await manager.post('/api/auth/login', { data: credentials(3) })).status()).toBe(200)
  async function devices(id: string) {
    const response = await manager.get(admin + 'devices', { params: { userId: id } })
    expect(response.status()).toBe(200)
    const rows = z.object({ data: z.array(slot) }).parse(await response.json()).data
    expect(rows.every(row => row.userId === id)).toBe(true)
    return rows.map(row => row.id).sort()
  }
  const initial = await devices(b)
  expect(initial).toHaveLength(3)
  expect(await devices(a)).toHaveLength(1)
  const { home, browser: profileDir, launch, directory } = setup(dir)
  const chrome = await chromium.launchPersistentContext(mkdtempSync(join(profileDir, 'g-')), {
    channel: 'chrome', env: { HOME: home }, serviceWorkers: 'block', args: ['--disable-background-networking'],
  })
  onTestFinished(() => chrome.close())
  await chrome.clearCookies()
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
    const window = await app.firstWindow()
    await window.waitForLoadState('load')
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(directory)
    return window
  }
  let page = await account()
  async function intercept() {
    return app.evaluateHandle(({ shell }, issuer) => {
      const urls: string[] = []
      shell.openExternal = async (url) => {
        if (new URL(url).origin !== issuer) throw new Error('Unexpected destination')
        urls.push(url)
      }
      return urls
    }, origin)
  }
  let links = await intercept()
  async function visit() {
    await expect.poll(() => links.evaluate(urls => urls.length)).toBe(1)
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
  async function onlineWindow() {
    await expect.poll(() => app.windows().some(w => w.url().startsWith('dsh-app:')), { timeout: 25_000 }).toBe(true)
    const window = app.windows().find(w => w.url().startsWith('dsh-app:'))!
    await window.getByText(/New session/i).first().waitFor({ timeout: 15_000 })
    return window
  }
  async function switchAccount() {
    await page.getByRole('button', { name: 'Switch account' }).click()
    await page.getByRole('button', { name: 'Sign in with work account' }).waitFor({ timeout: 20_000 })
    expect(app.windows()).toHaveLength(1)
    await authorize()
  }
  async function offlineDraft() {
    await page.getByText('Offline mode').waitFor()
    await expect.poll(() => app.windows().length).toBe(2)
    const reader = app.windows().find(w => w !== page)!
    const draft = reader.getByRole('textbox', { name: 'Local draft' })
    await draft.waitFor()
    return draft
  }
  async function disconnect() {
    await app.evaluate(() => { process.env.LOCAL_DISCONNECT = '1' })
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    return offlineDraft()
  }
  async function reconnect() {
    await app.evaluate(() => { delete process.env.LOCAL_DISCONNECT })
    await page.getByRole('button', { name: 'Reconnect' }).click()
    return onlineWindow()
  }
  async function cancelled() {
    await browser.locator('button[value=cancel]').click()
    await page.getByRole('button', { name: 'Sign in with work account' }).waitFor()
    expect(app.windows()).toHaveLength(1)
  }
  async function settings(window: Page, email: string) {
    await window.getByRole('button', { name: 'Account menu' }).press('Enter')
    await window.getByRole('menuitem', { name: 'Settings' }).press('Enter')
    await window.getByText(email).waitFor()
  }
  console.log('G3')
  for (const index of [2, 4]) {
    await authorize()
    if (index === 4) await browser.getByText('切换账号').click()
    await login('joint' + String(index), passwords[index]!)
    await browser.getByText('当前账号暂无使用权限').waitFor()
    await approve.click()
    await page.getByText('This account lacks access. Contact your administrator.').waitFor()
    expect(app.windows()).toHaveLength(1)
    expect(await devices(batch + '-u' + String(index))).toHaveLength(0)
  }
  console.log('G4')
  await authorize()
  await browser.getByText('切换账号').click()
  await login('joint0', passwords[0]!)
  const next = randomUUID() + 'Aa1!'
  const pending = join(dir, 'batch/pending-' + randomUUID())
  writeFileSync(pending, next, { flag: 'wx', mode: 0o600 })
  await browser.locator('[name=currentPassword]').fill(passwords[0]!)
  await browser.locator('[name=newPassword]').fill(next)
  await browser.locator('[name=confirmPassword]').fill(next)
  await browser.locator('button[type=submit]').click()
  await approve.waitFor()
  renameSync(pending, changedPassword)
  expect(await devices(a)).toHaveLength(0)
  const old = await request.newContext({ baseURL: origin, maxRedirects: 0 })
  try {
    expect((await old.post('/api/auth/login', { data: credentials(0) })).status()).toBe(401)
  } finally {
    await old.dispose()
  }
  console.log('G5')
  await cancelled()
  expect(await devices(a)).toHaveLength(0)
  await authorize()
  await browser.getByText(/林示例/).waitFor()
  await approve.click()
  await browser.getByText(/Return to Lify/).waitFor()
  const workspace = await onlineWindow()
  expect(await devices(a)).toHaveLength(1)
  await settings(workspace, 'joint0@example.invalid')
  const profile = workspace.getByRole('button', { name: 'Profile and password' })
  await profile.click()
  await visit()
  const proceed = browser.getByText('核对账号并继续')
  await proceed.click()
  await browser.waitForURL(origin + '/profile')
  await profile.click()
  await visit()
  await browser.getByText('切换账号').click()
  await login('joint1@example.invalid', passwords[1]!)
  await proceed.click()
  await browser.getByText(/浏览器与桌面账号不一致/).waitFor()
  await workspace.keyboard.press('Escape')
  await workspace.evaluate(() => { localStorage.setItem('local-auth', 'first') })
  await (await disconnect()).fill('Local sample A')
  await reconnect()
  console.log('G6')
  await switchAccount()
  await browser.getByText(/设备已满/).waitFor()
  await cancelled()
  expect(await devices(b)).toEqual(initial)
  await authorize()
  await browser.getByText(/陈示例/).waitFor()
  await browser.getByText(/设备已满/).waitFor()
  expect(await approve.isDisabled()).toBe(true)
  const radios = browser.locator('input[type=radio]')
  expect(await radios.count()).toBe(3)
  const replaced = await radios.first().inputValue()
  expect(initial.includes(replaced)).toBe(true)
  await radios.first().check()
  await approve.click()
  const second = await onlineWindow()
  const changed = await devices(b)
  expect(changed).toHaveLength(3)
  expect(changed.filter(id => initial.includes(id))).toEqual(initial.filter(id => id !== replaced))
  console.log('G7')
  expect(await second.evaluate(() => localStorage.getItem('local-auth'))).toBeNull()
  await settings(second, 'joint1@example.invalid')
  await second.getByText(/3 \/ 3/).waitFor()
  await second.keyboard.press('Escape')
  const secondDraft = await disconnect()
  expect(await secondDraft.inputValue()).toBe('')
  await secondDraft.fill('Local sample B')
  await reconnect()
  await switchAccount()
  await browser.getByText('切换账号').click()
  await login('joint0', next)
  await approve.click()
  const again = await onlineWindow()
  expect(await again.evaluate(() => localStorage.getItem('local-auth'))).toBe('first')
  const current = await devices(a)
  expect(current).toHaveLength(1)
  expect(await (await disconnect()).inputValue()).toBe('Local sample A')
  console.log('G8')
  await app.close()
  app = await launch(true)
  page = await account()
  expect(await (await offlineDraft()).inputValue()).toBe('Local sample A')
  await reconnect()
  await app.close()
  app = await launch()
  page = await account()
  links = await intercept()
  const restored = await onlineWindow()
  expect(await devices(a)).toEqual(current)
  expect(await restored.evaluate(() => localStorage.getItem('local-auth'))).toBe('first')
  console.log('G9')
  const remaining = await devices(b)
  expect(remaining.length).toBeGreaterThanOrEqual(2)
  if (!remaining[0]) throw new Error('Missing replacement device')
  const revoke = admin + 'sessions/' + remaining[0] + '/revoke'
  expect((await browser.request.post(origin + revoke, { headers: { Origin: origin }, maxRedirects: 0 })).status()).toBe(403)
  expect(await devices(b)).toEqual(remaining)
  expect((await manager.post(revoke)).status()).toBe(200)
  expect(await devices(b)).toEqual(remaining.slice(1))
  expect((await manager.post(admin + 'members/' + b + '/revoke-all')).status()).toBe(200)
  expect(await devices(b)).toHaveLength(0)
  expect(await devices(a)).toEqual(current)
  const rule = await manager.post(admin + 'rules', { data: { subject: 'user', subjectId: a, effect: 'deny' } })
  expect(rule.status()).toBe(200)
  const { data } = z.object({ data: z.object({ id: z.string().min(1) }) }).parse(await rule.json())
  try {
    expect(await devices(a)).toHaveLength(0)
    await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('suspend'); powerMonitor.emit('resume') })
    await page.getByText('This account lacks access. Contact your administrator.').waitFor()
    expect(restored.isClosed()).toBe(true)
  } finally {
    expect((await manager.delete(admin + 'rules/' + encodeURIComponent(data.id))).status()).toBe(200)
  }
  console.log('G10')
  await authorize()
  await browser.getByText(/林示例/).waitFor()
  await approve.click()
  await onlineWindow()
  expect(await devices(a)).toHaveLength(1)
  guard(dir, 'finish')
  expect((await manager.post('/api/auth/logout')).status()).toBe(200)
})
