/** Exercise the built macOS shell and sandboxed welcome bridge using a private browser window. */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { localHistory } from './lify-history.ts'
import { developmentRuntimeDirectory } from '../scripts/desktop-build-paths.mjs'
import { startMockPortal } from '../scripts/lify-mock/portal.ts'
import { writeDesktopLocaleCache } from '../src/locale-cache.ts'

const root = resolve(import.meta.dirname, '..')
const built = existsSync(join(root, 'lib/main.js'))

it.skipIf(process.platform !== 'darwin' || !built).each(['zh-CN', 'en'] as const)(
  'confirms a mock employee before opening any workspace (%s)', async (language) => {
    const home = mkdtempSync(join(tmpdir(), 'lify-welcome-'))
    onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
    const portal = await startMockPortal({ LIFY_MOCK_AUTH: '1' })
    onTestFinished(() => portal.close())
    portal.controls.search = language === 'zh-CN'
    const directory = join(home, '.lify-mock', 'electron-user-data')
    writeDesktopLocaleCache(directory, language)
    const executablePath: unknown = createRequire(import.meta.url)('electron')
    if (typeof executablePath !== 'string') throw new Error('Missing Electron executable')
    // Keep macOS Keychain available while isolating Electron's profile selection.
    for (const name of ['renderer', 'lib']) symlinkSync(join(root, name), join(home, name), 'dir')
    writeFileSync(join(home, 'package.json'), JSON.stringify({ name: 'lify-login-test', main: 'entry.mjs' }))
    writeFileSync(join(home, 'entry.mjs'), [
      "import { app } from 'electron'",
      "app.setPath('home', app.getAppPath())",
      "await import('./lib/main.js')",
    ].join('\n'))
    const launch = () => _electron.launch({
      executablePath, args: [home], timeout: 15_000,
      env: {
        DSH_DESKTOP_PRIMARY_RUNTIME_DIR: developmentRuntimeDirectory(),
        DSH_DESKTOP_DSH_DIR: join(root, '.desktop-build/development/project'),
        LIFY_ENV: 'dev', LIFY_MOCK_AUTH: '1', LIFY_MOCK_ORIGIN: portal.origin, LIFY_MOCK_PUBLIC_KEY: portal.verificationKey },
    })
    let app = await launch()
    app.context().setDefaultTimeout(12_000)
    onTestFinished(() => app.close())
    const page = await app.firstWindow()
    await page.waitForLoadState('load')
    page.setDefaultTimeout(5000)
    await page.emulateMedia({ colorScheme: language === 'en' ? 'dark' : 'light' })
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(directory)
    await app.evaluate(({ shell, BrowserWindow }, origin) => {
      shell.openExternal = async (url) => {
        if (new URL(url).origin !== origin) throw new Error('Unexpected destination')
        const browser = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false } })
        await browser.loadURL(url)
      }
    }, portal.origin)
    if (language === 'en') {
      await app.evaluate(({ safeStorage }) => { safeStorage.isAsyncEncryptionAvailable = () => Promise.resolve(false) })
    }
    expect(existsSync(join(home, '.lify-mock', 'workspaces'))).toBe(false)
    const buttons = page.locator('button')
    await page.getByRole('button', { name: language === 'en' ? 'Sign in with work account' : '登录企业账号' }).waitFor()
    expect(await buttons.count()).toBe(1)
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('BUTTON')
    async function authorize() {
      const next = app.waitForEvent('window', { timeout: 5000 })
      await page.locator('button.primary').click()
      const browser = await next
      await browser.locator('[value=engineer]').waitFor({ timeout: 5000 })
      return browser
    }
    const first = await authorize()
    await page.locator('button.secondary').click()
    await first.close()
    const full = await authorize()
    await full.locator('[value=full]').click()
    await page.getByText(/设备数量|Sign out a device/).waitFor()
    await full.close()
    const browser = await authorize()
    await browser.locator('[value=engineer]').click()
    const recovery = join(directory, 'lify-session.bin')
    if (language === 'en') {
      await page.getByText('Secure storage unavailable').waitFor()
      expect(await page.getByText(/林示例/).count()).toBe(0)
      await page.getByRole('button', { name: 'Continue online only' }).click()
    }
    await browser.close()
    async function onlineWindow() {
      await expect.poll(() => app.windows().some(w => w.url().startsWith('dsh-app:')), { timeout: 25_000 }).toBe(true)
      const workspace = app.windows().find(w => w.url().startsWith('dsh-app:'))!
      await workspace.getByText(language === 'en' ? /New session/i : /新会话/).first().waitFor({ timeout: 15_000 })
      return workspace
    }
    let firstOwner: string | undefined
    const workspace = await onlineWindow()
    expect(await workspace.locator('html').getAttribute('data-platform')).toBe('darwin')
    const en = language === 'en'
    const photo = workspace.getByRole('button', { name: en ? 'Account menu' : '账号菜单' }).locator('img')
    await photo.waitFor({ state: 'visible' })
    expect(await photo.evaluate(image => image instanceof HTMLImageElement && image.naturalWidth)).toBe(24)
    const accountVisible = () => app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().toSorted((a, b) => a.id - b.id)[0]?.isVisible())
    async function signOut(window: typeof workspace) {
      await window.getByRole('button', { name: en ? 'Account menu' : '账号菜单' }).press('Enter')
      await window.getByRole('menuitem', { name: en ? 'Sign out' : '退出登录' }).press('Enter')
    }
    await expect.poll(accountVisible).toBe(false)
    await workspace.emulateMedia({ colorScheme: en ? 'dark' : 'light' })
    async function settings(window: typeof workspace) {
      const launcher = window.getByRole('button', { name: en ? 'Account menu' : '账号菜单' })
      await launcher.press('Enter', { timeout: 5000 })
      await window.getByRole('menuitem', { name: en ? 'Settings' : '设置' }).press('Enter', { timeout: 4000 })
    }
    async function addSchedule(target: typeof workspace) {
      const created = await target.evaluate(async (rpcId) => {
        const method = 'schedule/create'
        const args = { title: '设备巡检', prompt: 'private instruction', timing: { kind: 'after', after_seconds: 3600 } }
        const response = await fetch('/api/' + method, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: { request: args } } }),
        })
        const data: unknown = await response.json()
        return JSON.stringify(data).includes('设备巡检')
      }, randomUUID())
      expect(created).toBe(true)
    }
    if (en) {
      await workspace.getByText('Lify Local · Internal').first().waitFor({ timeout: 4000 })
      const editor = workspace.locator('[contenteditable=true]:visible').first()
      await editor.fill('Hello', { timeout: 4000 })
      await editor.press('Enter')
      await workspace.getByText('Lify Dev · lify-internal').first().waitFor({ timeout: 5000 })
      expect(portal.tools()).toEqual({ search: false, fetch: true, read: true })
      expect(portal.usage).toHaveLength(1)
      const data = join(home, '.lify-mock', 'workspaces')
      const [employee] = readdirSync(data)
      const history = () => localHistory(join(data, employee!, 'harness-home'), new AbortController().signal)
      await expect.poll(history).toMatchObject([{ messages: [
        { user: true, text: 'Hello' }, { user: false, text: 'Lify Dev · lify-internal' },
      ] }])
      const delay = portal.controls.streamDelay
      portal.controls.streamDelay = 30_000
      await editor.fill('Stop this request')
      await editor.press('Enter')
      await expect.poll(() => portal.activeStreams()).toBe(1)
      await workspace.getByRole('button', { name: 'Stop generating' }).click({ timeout: 4000 })
      await expect.poll(() => portal.usage[1]?.status).toBe('cancelled')
      expect(portal.activeStreams()).toBe(0)
      portal.controls.streamDelay = delay
      async function choose(current: string, next: string) {
        await workspace.getByRole('button', { name: 'Stop generating' }).waitFor({ state: 'hidden', timeout: 4000 })
        await workspace.getByText(current, { exact: true }).first().click({ timeout: 4000 })
        await workspace.getByText('Model', { exact: true }).click({ timeout: 4000 })
        for (const label of ['Office AI', 'Cloud AI']) await workspace.getByText(label, { exact: true }).waitFor({ timeout: 4000 })
        await workspace.getByText(next, { exact: true }).first().click({ timeout: 4000 })
        await workspace.getByText('Model', { exact: true }).waitFor({ state: 'hidden', timeout: 4000 })
        await workspace.getByText(next, { exact: true }).first().waitFor({ timeout: 4000 })
      }
      const internal = 'Lify Local · Internal'
      const external = 'Lify Cloud · External'
      await choose(internal, external)
      const warning = await app.evaluateHandle(({ dialog }) => {
        const prompts: string[] = []
        dialog.showMessageBox = async (_parent: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
          prompts.push(options?.detail ?? '')
          return { response: 0, checkboxChecked: false }
        }
        return prompts
      })
      await editor.fill('Use external model')
      await editor.press('Enter')
      await workspace.getByText('Lify Dev · lify-external').first().waitFor({ timeout: 5000 })
      expect(portal.usage.filter(row => row.source === 'external')).toHaveLength(1)
      await editor.fill('Continue')
      await editor.press('Enter')
      await expect.poll(() => portal.usage.filter(row => row.source === 'external').length).toBe(2)
      expect(await warning.jsonValue()).toEqual([])
      await choose(external, internal)
      await editor.fill('Back to internal')
      await editor.press('Enter')
      await expect.poll(() => portal.usage[4]?.status).toBe('success')
      expect(portal.usage[4]?.source).toBe('internal')
      await choose(internal, external)
      await editor.fill('Ask again')
      await editor.press('Enter')
      await expect.poll(() => portal.usage[5]?.status).toBe('success')
      expect(await warning.jsonValue()).toEqual([])
      await workspace.getByRole('button', { name: 'New session', exact: true }).first().click()
      await workspace.getByText(external, { exact: true }).first().waitFor({ timeout: 5000 })
      const calls = portal.usage.map(({ model, source, status, code }) => ({ model, source, status, code }))
      await expect(JSON.stringify(calls, null, 2) + '\n').toMatchFileSnapshot('./expected/lify-model-calls.json')
    }
    await workspace.getByRole('button', { name: en ? 'Account menu' : '账号菜单' }).press('Enter')
    await workspace.getByRole('menuitem', { name: en ? 'Feedback' : '意见反馈' }).press('Enter')
    await expect.poll(accountVisible).toBe(true)
    const details = page.getByRole('textbox', { name: en ? 'Feedback details' : '反馈内容' })
    await details.fill('Synthetic feedback')
    const submit = page.getByRole('button', { name: en ? 'Submit feedback' : '提交反馈' })
    const before = portal.usage.length
    await page.emulateMedia({ colorScheme: en ? 'dark' : 'light' })
    expect(await page.getByRole('textbox', { name: /Request ID|请求编号/ }).count()).toBe(0)
    const video = { name: 'demo.webm', mimeType: 'video/webm',
      buffer: await page.evaluate(async () => {
        const canvas = document.createElement('canvas')
        const surface = canvas.getContext('2d')!
        const recorder = new MediaRecorder(canvas.captureStream(10))
        const bytes = new Promise<Blob>((resolve) => { recorder.ondataavailable = (event) => { resolve(event.data) } })
        recorder.start()
        surface.fillRect(0, 0, 20, 20)
        await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
        recorder.stop()
        return Array.from(new Uint8Array(await (await bytes).arrayBuffer()))
      }).then(bytes => Buffer.from(bytes)),
    }
    const picker = page.locator('input[type=file]')
    const png = { name: 'ScreenShot_example@2x.png', mimeType: 'image/png', buffer: await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 224
      canvas.height = 240
      const context = canvas.getContext('2d')!
      const image = context.createImageData(canvas.width, canvas.height)
      for (let index = 0; index < image.data.length; index += 4) {
        image.data[index] = Math.random() * 256
        image.data[index + 1] = Math.random() * 256
        image.data[index + 2] = Math.random() * 256
        image.data[index + 3] = 255
      }
      context.putImageData(image, 0, 0)
      return canvas.toDataURL().split(',')[1]!
    }).then(base64 => Buffer.from(base64, 'base64')) }
    expect(png.buffer.length).toBeGreaterThan(150 * 1024)
    await picker.setInputFiles(png)
    if (en) {
      await picker.setInputFiles(video)
      await page.getByText(video.name, { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Remove ' + png.name }).click()
      await page.getByText(png.name, { exact: true }).waitFor({ state: 'hidden' })
      await picker.setInputFiles(png)
    }
    const showReport = page.getByText(en ? 'View diagnostic results' : '查看诊断结果')
    await showReport.click()
    expect(await page.getByRole('checkbox').count()).toBe(0)
    expect(await page.getByRole('button', { name: en ? 'Close' : '关闭' }).count()).toBe(0)
    const submitInHeader = page.locator('.lify-support header').getByRole('button', { name: en ? 'Submit feedback' : '提交反馈' })
    expect(await submitInHeader.isVisible()).toBe(true)
    const recheck = page.getByRole('button', { name: en ? 'Check again' : '重新检查' })
    const results = page.locator('.support-card details')
    const gateway = results.locator('dl div').filter({ hasText: en ? 'Model gateway' : '模型网关' }).locator('dd')
    portal.controls.failModel = true
    await recheck.click()
    await expect.poll(() => gateway.textContent()).toBe(en ? 'Check failed' : '检查失败')
    expect(await results.getAttribute('open')).toBe('')
    portal.controls.failModel = false
    await recheck.click()
    await expect.poll(() => gateway.textContent()).toBe(en ? 'Ready' : '正常')
    expect(await results.getAttribute('open')).toBe('')
    expect(await details.inputValue()).toBe('Synthetic feedback')
    expect(portal.usage).toHaveLength(before)
    expect(portal.feedback).toHaveLength(0)
    portal.controls.rejectFeedback = true
    await submit.click()
    const failure = page.getByRole('alert').filter({ hasText: en ? /Submission rejected/ : /提交被拒绝/ })
    await failure.waitFor()
    const errorColor = await failure.evaluate(node => getComputedStyle(node).color)
    expect(errorColor).toBe(en ? 'rgb(242, 90, 90)' : 'rgb(236, 19, 19)')
    expect(await details.inputValue()).toBe('Synthetic feedback')
    portal.controls.rejectFeedback = false
    await submit.click()
    await page.getByText(en ? /Submitted with reference/ : /反馈已提交/).waitFor()
    expect(portal.feedback).toHaveLength(1)
    const submission = portal.feedback[0]?.submission
    if (en) {
      expect(submission?.media?.map(file => file.name)).toEqual([video.name, png.name])
      expect(submission?.media?.[0]).toEqual({ name: video.name, type: video.mimeType, base64: video.buffer.toString('base64') })
    } else expect(submission?.media?.map(file => file.name)).toEqual([png.name])
    expect(submission?.media?.at(-1)?.base64).toBe(png.buffer.toString('base64'))
    expect(submission?.diagnostics.checks).toMatchObject({
      gateway: 'ok', authorization: 'ok', search: en ? 'missing' : 'ok', storage: en ? 'failed' : 'ok',
    })
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/welcome.html'))?.close()
    })
    await expect.poll(accountVisible).toBe(false)
    await settings(workspace)
    const notifications = workspace.getByRole('switch', { name: en ? 'Notify me when a task succeeds or fails' : '任务完成或失败时通知我' })
    await notifications.waitFor()
    await workspace.getByRole('button', { name: en ? 'Clear local data' : '清除本机数据' }).scrollIntoViewIfNeeded()
    await notifications.click()
    await expect.poll(() => notifications.getAttribute('aria-checked')).toBe('false')
    await notifications.click()
    await expect.poll(() => notifications.getAttribute('aria-checked')).toBe('true')
    await workspace.getByText('lin@example.invalid').waitFor({ timeout: 5000 })
    await workspace.getByText('技术中心 / 研发部').waitFor()
    expect(await workspace.getByText(/充值|剩余额度|余额|Top up|Account balance/i).count()).toBe(0)
    expect(await workspace.getByText(en ? 'Lify administration' : 'Lify 管理后台').count()).toBe(0)
    await workspace.getByText('Office Mac', { exact: false }).first().waitFor({ timeout: 4000 })
    await workspace.getByText(/macOS \d+/).waitFor({ timeout: 4000 })
    const revoke = workspace.getByRole('button', { name: en ? 'Sign out device' : '退出设备' }).first()
    await revoke.press('Enter', { timeout: 4000 })
    await workspace.getByText(/当前设备将保持|This device will stay/).waitFor({ timeout: 4000 })
    await workspace.keyboard.press('Escape')
    await workspace.getByText(/当前设备将保持|This device will stay/).waitFor({ state: 'hidden' })
    await revoke.click()
    const confirm = workspace.getByRole('button', { name: en ? 'Sign out' : '退出登录', exact: true })
    await confirm.click({ timeout: 4000 })
    await workspace.getByText(/2 \/ 5/).waitFor({ timeout: 4000 })
    await workspace.getByRole('button', { name: en ? 'Sign out all other devices' : '退出其他全部设备' }).click()
    await confirm.click({ timeout: 4000 })
    await workspace.getByText(/1 \/ 5/).waitFor({ timeout: 4000 })
    await workspace.keyboard.press('Escape')
    if (language === 'zh-CN') {
      const data = join(home, '.lify-mock', 'workspaces')
      const [firstKey] = readdirSync(data)
      expect(firstKey).toBeTruthy()
      const firstRoot = join(data, firstKey!)
      await workspace.evaluate(() => { localStorage.setItem('isolation', 'employee-a') })
      await settings(workspace)
      expect(await workspace.getByText('查看草稿').count()).toBe(0)
      await workspace.close()
      await app.evaluate(({ app }) => { app.emit('activate', {}, true) })
      const other = await onlineWindow()
      expect(await other.evaluate(() => localStorage.getItem('isolation'))).toBe('employee-a')
      async function switchTo(current: typeof workspace, employee: string) {
        await signOut(current)
        await page.getByRole('button', { name: '登录企业账号' }).waitFor({ timeout: 20_000 })
        await expect.poll(accountVisible).toBe(true)
        expect(await page.getByText(/林示例|陈示例|研发部|已登录|切换账号/).count()).toBe(0)
        expect(await page.getByRole('button').count()).toBe(1)
        expect(existsSync(recovery)).toBe(false)
        expect(app.windows()).toHaveLength(1)
        const next = await authorize()
        await next.locator('[value=' + employee + ']').click()
        await next.close()
        return onlineWindow()
      }
      const second = await switchTo(other, 'manager')
      const managerMenu = second.getByRole('button', { name: '账号菜单' })
      await managerMenu.getByText('陈示例', { exact: false }).waitFor()
      await managerMenu.locator('svg').waitFor({ state: 'visible' })
      expect(await managerMenu.getByText('陈', { exact: true }).count()).toBe(0)
      expect(await managerMenu.locator('img').count()).toBe(0)
      const editor = second.locator('[contenteditable=true]:visible').first()
      await editor.fill('Lify search demo')
      await editor.press('Enter')
      await second.getByText('Lify Dev · lify-internal').first().waitFor({ timeout: 10_000 })
      expect(portal.searches()).toBe(1)
      const secondData = readdirSync(data).find(key => key !== firstKey)!
      const history = () => localHistory(join(data, secondData, 'harness-home'), new AbortController().signal)
      await expect.poll(history).toMatchObject([{ messages: [
        { user: true, text: 'Lify search demo' }, { user: false, text: 'Lify Dev · lify-internal' },
      ] }])
      await settings(second)
      const opened = app.waitForEvent('window', { timeout: 5000 })
      await second.getByRole('button', { name: 'Lify 管理后台' }).click({ timeout: 5000 })
      const portalPage = await opened
      await portalPage.locator('[value=engineer]').click()
      await portalPage.getByText(/账号不一致/).waitFor()
      await portalPage.locator('[value=manager]').click()
      await portalPage.getByText(/Administration/).waitFor()
      await portalPage.reload()
      await portalPage.getByText(/链接已失效/).waitFor()
      await portalPage.close()
      expect(other.isClosed()).toBe(true)
      expect(await second.evaluate(() => localStorage.getItem('isolation'))).toBeNull()
      await second.evaluate(() => { localStorage.setItem('isolation', 'employee-b') })
      expect(readdirSync(data)).toHaveLength(2)
      const notices = await app.evaluateHandle(({ dialog }) => {
        const details: string[] = []
        dialog.showMessageBox = async (first: Electron.BaseWindow | Electron.MessageBoxOptions, second?: Electron.MessageBoxOptions) => {
          const options = second ?? first
          details.push('detail' in options ? options.detail ?? '' : '')
          return { response: details.length === 1 ? 0 : 1, checkboxChecked: false }
        }
        return details
      })
      await addSchedule(second)
      await signOut(second)
      await expect.poll(async () => (await notices.jsonValue()).length, { timeout: 8000 }).toBe(1)
      const [message] = await notices.jsonValue()
      expect(message).toContain('设备巡检')
      expect(message).not.toContain('private instruction')
      expect(await second.evaluate(() => localStorage.getItem('isolation'))).toBe('employee-b')
      await expect.poll(() => second.evaluate(async rpcId => (await fetch('/api/schedule/catalog', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId, method: 'schedule/catalog', payload: { args: {} } }),
      })).ok, randomUUID())).toBe(true)
      const again = await switchTo(second, 'engineer')
      await expect.poll(accountVisible).toBe(false)
      expect(await notices.jsonValue()).toHaveLength(2)
      expect(await again.evaluate(() => localStorage.getItem('isolation'))).toBe('employee-a')
      expect(await page.getByRole('checkbox').count()).toBe(0)
      expect(existsSync(firstRoot)).toBe(true)
      firstOwner = firstKey
      const input = again.locator('[contenteditable=true]:visible').first()
      await input.fill('Mock employee A')
      await input.press('Enter')
      await again.getByText('Lify Dev · lify-internal').first().waitFor()
      await input.fill('未发送的输入')
      const usage = portal.usage.length
      portal.controls.unavailable = true
      await page.evaluate(() => { window.dispatchEvent(new Event('offline')) })
      await expect.poll(() => again.isClosed()).toBe(true)
      const reader = await onlineWindow()
      await reader.getByText(/离线模式/).first().waitFor()
      expect(await accountVisible()).toBe(false)
      const draft = reader.locator('[contenteditable=true]:visible').first()
      expect(await reader.getByText('Lify search demo').count()).toBe(0)
      await reader.getByRole('button', { name: '搜索会话', exact: true }).click()
      const search = reader.getByPlaceholder('搜索会话')
      await search.fill('lify-internal')
      const matches = reader.getByRole('tree', { name: '搜索结果' })
      await matches.getByRole('treeitem').first().waitFor({ timeout: 8000 })
      await search.press('Escape')
      await reader.getByText('Mock employee A').first().click()
      await reader.getByText('Lify Dev · lify-internal').first().waitFor()
      await expect.poll(() => draft.textContent()).toContain('未发送的输入')
      await draft.fill('离线草稿')
      await draft.press('Enter')
      await reader.getByText(/联网后请重新发送/).first().waitFor()
      expect(await draft.textContent()).toContain('离线草稿')
      expect(portal.usage.length).toBe(usage)
      await reader.getByRole('button', { name: '重新连接' }).click()
      await reader.getByText(/仍处于离线状态/).first().waitFor()
      const denied = await reader.evaluate(async (rpcId) => {
        const method = 'session/prompt'
        const response = await fetch('/api/' + method, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: {} } }),
        })
        return response.status
      }, randomUUID())
      expect(denied).toBe(403)
      await reader.getByText('新会话', { exact: true }).first().click()
      await expect.poll(() => draft.textContent()).toBe('')
      await draft.fill('新会话草稿')
      await reader.getByText('Mock employee A').first().click()
      await expect.poll(() => draft.textContent()).toContain('离线草稿')
    }
    if (language === 'en') {
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('file:'))?.close() })
      expect(page.isClosed()).toBe(false)
      await workspace.evaluate(() => { localStorage.setItem('restore', 'same employee') })
      await workspace.close()
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(w => !w.isVisible()))).toBe(true)
      await app.evaluate(({ app }) => {
        app.emit('activate', {}, false)
        app.emit('activate', {}, false)
      })
      const reopened = await onlineWindow()
      expect(await reopened.evaluate(() => localStorage.getItem('restore'))).toBe('same employee')
      expect(await accountVisible()).toBe(false)
      expect(app.windows()).toHaveLength(2)
      await addSchedule(reopened)
      const prompt = await app.evaluateHandle(({ dialog }) => {
        const state = { shown: false, aborted: false }
        dialog.showMessageBox = async (_parent: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
          state.shown = true
          if (options?.signal) {
            await new Promise<void>(resolve => options.signal?.addEventListener('abort', () => { resolve() }, { once: true }))
            state.aborted = true
          }
          return { response: 1, checkboxChecked: false }
        }
        return state
      })
      await signOut(reopened)
      await expect.poll(async () => (await prompt.jsonValue()).shown).toBe(true)
      await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('suspend') })
      await expect.poll(async () => (await prompt.jsonValue()).aborted).toBe(true)
      await expect.poll(() => reopened.isClosed()).toBe(true)
      portal.controls.unavailable = true
      await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume') })
      await page.getByText('Online verification required').waitFor({ timeout: 15_000 })
      await page.getByText(/Workspace interrupted/).waitFor()
      expect(app.windows()).toHaveLength(1)
      portal.controls.unavailable = false
      portal.controls.revoked = true
      await page.getByRole('button', { name: 'Reconnect' }).click()
      await page.getByText('This account lacks access. Contact your administrator.').waitFor()
      expect(readdirSync(join(home, '.lify-mock', 'workspaces'))).toHaveLength(1)
    }
    expect(existsSync(recovery)).toBe(language === 'zh-CN')
    await app.close()
    if (firstOwner) {
      portal.controls.unavailable = false
      app = await launch()
      await onlineWindow()
      expect(await accountVisible()).toBe(false)
      await app.close()
    }
    portal.controls.unavailable = true
    app = await launch()
    const restored = await app.firstWindow({ timeout: 15_000 })
    restored.setDefaultTimeout(5000)
    if (language === 'zh-CN') {
      const firstOffline = await onlineWindow()
      await firstOffline.getByText(/离线模式/).first().waitFor()
      await firstOffline.close()
      await app.evaluate(({ app }) => { app.emit('activate', {}, false) })
      const offline = await onlineWindow()
      expect(await accountVisible()).toBe(false)
      await offline.getByText('Mock employee A').first().click()
      const draft = offline.locator('[contenteditable=true]:visible').first()
      await expect.poll(() => draft.textContent()).toContain('离线草稿')
      await draft.fill('本地草稿示例')
      portal.controls.unavailable = false
      await restored.evaluate(() => { window.dispatchEvent(new Event('online')) })
      await expect.poll(() => offline.isClosed()).toBe(true)
      const returned = await onlineWindow()
      await expect.poll(accountVisible).toBe(false)
      await returned.getByText('Mock employee A').first().click()
      await expect.poll(() => returned.locator('[contenteditable=true]:visible').first().textContent()).toContain('本地草稿示例')
      await returned.getByText('新会话', { exact: true }).first().click()
      await expect.poll(() => returned.locator('[contenteditable=true]:visible').first().textContent()).toContain('新会话草稿')
      await settings(returned)
      const confirmations = await app.evaluateHandle(({ dialog }) => {
        const prompts: string[] = []
        dialog.showMessageBox = async (_parent: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
          prompts.push(options?.message ?? '')
          return { response: prompts.length === 1 ? 0 : 1, checkboxChecked: false }
        }
        return prompts
      })
      const remove = returned.getByRole('button', { name: '清除本机数据' })
      await remove.click()
      await expect.poll(() => confirmations.jsonValue()).toEqual(['清除此账号在本机的数据并退出登录？'])
      expect(existsSync(recovery)).toBe(true)
      expect(returned.isClosed()).toBe(false)
      await remove.click()
      await restored.getByRole('button', { name: '登录企业账号' }).waitFor({ timeout: 20_000 })
      const remaining = readdirSync(join(home, '.lify-mock', 'workspaces'))
      expect(remaining).toHaveLength(1)
      expect(remaining).not.toContain(firstOwner)
    } else {
      await restored.getByRole('button', { name: 'Sign in with work account' }).waitFor()
    }
    expect(existsSync(recovery)).toBe(false)
    expect(existsSync(join(home, '.lify-mock', 'harness-home'))).toBe(false)
  },
)
