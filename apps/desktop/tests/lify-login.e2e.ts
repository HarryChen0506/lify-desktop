/** Exercise the built macOS shell and sandboxed welcome bridge using a private browser window. */
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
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
      env: { LIFY_ENV: 'dev', LIFY_MOCK_AUTH: '1', LIFY_MOCK_ORIGIN: portal.origin, LIFY_MOCK_PUBLIC_KEY: portal.verificationKey },
    })
    let app = await launch()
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
      await page.getByText('Signed in temporarily').waitFor()
    }
    await page.getByText(/林示例/).waitFor({ timeout: 30_000 })
    await browser.close()
    expect(existsSync(recovery)).toBe(language === 'zh-CN')
    await app.close()
    portal.controls.unavailable = true
    app = await launch()
    const restored = await app.firstWindow({ timeout: 15_000 })
    restored.setDefaultTimeout(5000)
    if (language === 'zh-CN') {
      await restored.getByText('离线模式').waitFor()
      await restored.getByText(/林示例/).waitFor()
      portal.controls.unavailable = false
      await restored.getByRole('button', { name: '重新连接' }).click()
      await restored.getByText(/研发部/).waitFor()
      await restored.getByRole('button', { name: '退出登录' }).click()
      await restored.getByRole('button', { name: '登录企业账号' }).waitFor()
    } else {
      await restored.getByRole('button', { name: 'Sign in with work account' }).waitFor()
    }
    expect(existsSync(recovery)).toBe(false)
    expect(existsSync(join(home, '.lify-mock', 'harness-home'))).toBe(false)
  },
)
