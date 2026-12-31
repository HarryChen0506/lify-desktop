/** Mount local Test images read-only and exercise whole-app replacement in a disposable profile. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'
import { _electron } from 'playwright'
import { gt } from 'semver'
import { sha256 } from './inputs.ts'

function execute(tool: string, args: string[]): string {
  return execFileSync(tool, args, { encoding: 'utf8', timeout: 90000 }).trim()
}

function checkImage(image: string): string {
  const match = /^Lify-Test-(.+)-mac-arm64-unsigned\.dmg$/u.exec(basename(image))
  if (!match?.[1]) throw new Error('offline: expected mac-arm64 Test DMG')
  assert.equal(readFileSync(image + '.sha256', 'utf8').trim(), sha256(image) + '  ' + basename(image))
  return match[1]
}

function install(directory: string, image: string, version: string, archive?: string): string {
  const mount = join(directory, 'mount')
  const app = join(directory, 'Lify Test.app')
  if (archive) renameSync(app, join(directory, archive + '.app'))
  assert.ok(!existsSync(app))
  execute('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, image])
  try {
    execute('/usr/bin/ditto', [join(mount, 'Lify Test.app'), app])
  } finally {
    execute('/usr/bin/hdiutil', ['detach', mount])
  }
  const field = (key: string) => execute('/usr/libexec/PlistBuddy', ['-c', 'Print :' + key, join(app, 'Contents/Info.plist')])
  assert.equal(field('CFBundleIdentifier'), 'com.lify.desktop.test')
  assert.equal(field('CFBundleShortVersionString'), version)
  assert.equal(field('CFBundleExecutable'), 'Lify Test')
  const binary = join(app, 'Contents/MacOS/Lify Test')
  assert.match(execute('/usr/bin/file', [binary]), /arm64/u)
  assert.ok(existsSync(join(app, 'Contents/Resources/app.asar')))
  execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  return binary
}

async function launch(binary: string, home: string, version: string, proxy: string, legacy = false): Promise<void> {
  const app = await _electron.launch({
    executablePath: binary, chromiumSandbox: true, timeout: 30000,
    args: ['--proxy-server=' + proxy, '--disable-background-networking'],
    env: {
      PATH: process.env.PATH ?? '', HOME: home, CFFIXED_USER_HOME: home, LANG: 'en_US.UTF-8',
      NODE_USE_ENV_PROXY: '1', NO_PROXY: '127.0.0.1,localhost,::1', HTTP_PROXY: proxy, HTTPS_PROXY: proxy,
      ALL_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, all_proxy: proxy,
    },
  })
  try {
    const state = await app.evaluate(({ app: shell }) => ({
      packaged: shell.isPackaged, version: shell.getVersion(), root: shell.getPath('userData'),
    }))
    assert.ok(state.packaged)
    assert.equal(state.version, version)
    assert.equal(realpathSync(state.root), realpathSync(join(home, '.lify-test/electron-user-data')))
    const name = legacy ? /^(登录|Sign in)$/u : /^(Sign in with work account|登录企业账号)$/u
    const deadline = Date.now() + 60000
    while (Date.now() < deadline) {
      for (const page of app.windows()) {
        if (!await page.getByRole('button', { name }).isVisible()) continue
        assert.match(await page.title(), /^Lify Test/u)
        assert.equal(await page.getByRole('button', { name: /添加 API Key|Add API Key/iu }).isVisible(), legacy)
        console.log('Lify Test welcome verified', version)
        return
      }
      await new Promise(resolve => setTimeout(resolve, 300))
    }
    throw new Error('offline: sign-in window unavailable for ' + version)
  } finally {
    await app.close()
  }
}

/**
 * Exercise the two verified images without using the daily installation or profile.
 * @param previous - Historical image with a SHA-256 sidecar.
 * @param candidate - New image with a SHA-256 sidecar.
 * @param legacy - Expect the pre-enterprise welcome screen in the old image.
 * @param smoke - Additional runtime check from the isolated checkout.
 * @returns Verified transitions and isolated proxy counters.
 */
export async function accept(previous: string, candidate: string, legacy: boolean, smoke?: (app: string) => void) {
  const before = checkImage(previous)
  const next = checkImage(candidate)
  assert.ok(gt(next, before), 'offline: upgrade requires a newer version')
  const directory = mkdtempSync('/private/tmp/lify-install-')
  const fresh = join(directory, 'fresh')
  const profile = join(directory, 'upgrade')
  const mount = join(directory, 'mount')
  let blocked = 0
  const proxy = createServer((_request, response) => {
    blocked++
    response.writeHead(502).end()
  })
  proxy.on('connect', (_request, socket) => {
    blocked++
    socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
  })
  try {
    for (const path of [fresh, profile, mount]) mkdirSync(path, { mode: 0o700 })
    await new Promise<void>((resolve, reject) => {
      proxy.once('error', reject)
      proxy.listen(0, '127.0.0.1', resolve)
    })
    const address = proxy.address()
    assert.ok(address && typeof address === 'object')
    const url = 'http://127.0.0.1:' + address.port
    const binary = install(directory, candidate, next)
    await launch(binary, fresh, next, url)
    smoke?.(join(directory, 'Lify Test.app'))
    await launch(install(directory, previous, before, 'fresh-copy'), profile, before, url, legacy)
    const desktop = join(profile, '.lify-test/electron-user-data/desktop')
    const settings = join(desktop, 'settings.json')
    const preferences = JSON.parse(readFileSync(settings, 'utf8'))
    preferences.updates.channelUnlocked = false
    writeFileSync(settings, JSON.stringify(preferences), { mode: 0o600 })
    const locale = join(desktop, 'locale-cache')
    // The enterprise welcome page can use the system language without writing a cache.
    const seededLocale = !existsSync(locale)
    if (seededLocale) writeFileSync(locale, 'en\n', { mode: 0o600, flag: 'wx' })
    const digest = sha256(locale)
    const check = () => {
      assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), preferences)
      assert.equal(sha256(locale), digest)
    }
    const upgraded = install(directory, candidate, next, 'old-copy')
    check()
    await launch(upgraded, profile, next, url)
    check()
    const restored = install(directory, previous, before, 'new-copy')
    check()
    await launch(restored, profile, before, url, legacy)
    check()
    return { fresh: next, upgradeFrom: before, upgrade: next, rollback: before,
      preferencesRetained: true, seededLocale, localeRetained: true, blocked }
  } finally {
    proxy.close()
    if (!existsSync(join(mount, 'Lify Test.app'))) rmSync(directory, { recursive: true, force: true })
  }
}
