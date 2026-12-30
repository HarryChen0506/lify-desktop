/** Exercise the built macOS shell and sandboxed welcome bridge using a private browser window. */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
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
    const app = await _electron.launch({
      executablePath, args: [root], timeout: 15_000,
      env: {
        HOME: home, CFFIXED_USER_HOME: home, LIFY_ENV: 'dev', LIFY_MOCK_AUTH: '1', LIFY_MOCK_ORIGIN: portal.origin,
      },
    })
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
    await page.getByText(/林示例/).waitFor()
    await browser.close()
    await page.locator('button.secondary').click()
    await page.locator('button.primary').waitFor()
    expect(existsSync(join(home, '.lify-mock', 'harness-home'))).toBe(false)
  },
)
