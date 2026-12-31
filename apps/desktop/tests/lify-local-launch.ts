/** Shared local acceptance launcher. The OS retains its normal keychain environment. */
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import { localProfiles } from '../scripts/lify-local.ts'
import { developmentRuntimeDirectory } from '../scripts/desktop-build-paths.mjs'
import { writeDesktopLocaleCache } from '../src/locale-cache.ts'

const root = resolve(import.meta.dirname, '..')

/**
 * Create a private launcher or attach a new launcher to the retained employee home.
 * @param dir - Verified local batch directory.
 * @param retained - Home of the previously accepted Desktop.
 * @returns Isolated launch settings and Electron factory.
 */
export function setup(dir: string, retained?: string) {
  const { env, browser } = localProfiles(join(dir, 'desktop'), readFileSync(join(dir, 'review.sha256'), 'utf8'))
  const launcher = mkdtempSync(join(env.HOME, retained ? 'h-' : 'g-'))
  const home = retained ?? launcher
  const directory = join(home, '.lify-dev', 'electron-user-data')
  writeDesktopLocaleCache(directory, 'en')
  for (const name of ['renderer', 'lib']) {
    const link = join(launcher, name)
    symlinkSync(join(root, name), link, 'dir')
  }
  const files = {
    'package.json': JSON.stringify({ name: 'lify-local-auth', main: 'entry.mjs' }),
    'entry.mjs': [
      "import { app, shell } from 'electron'",
      "app.setPath('home', " + JSON.stringify(home) + ')',
      "shell.openExternal = async () => { throw new Error('External navigation blocked') }",
      'const send = globalThis.fetch',
      'const hosts = new Set()',
      'globalThis.fetch = (url, options) => {',
      '  const target = new URL(url)',
      "  if (target.protocol === 'http:' && target.hostname === '127.0.0.1' && Number(target.port) > 1024",
      "    && !['3101','3102','5174'].includes(target.port) && options?.method === 'POST'",
      "    && target.pathname === '/api/settings/describe') hosts.add(target.origin)",
      '  if (hosts.has(target.origin)) return send(url, options)',
      ...(retained ? [
        "  if (target.href === 'http://127.0.0.1:39162/healthz') {",
        '    if (process.env.LOCAL_SEARCH_DOWN) return new Response(null, { status: 503 })',
        '    return send(url, options)',
        '  }',
      ] : []),
      "  if (target.origin !== 'http://127.0.0.1:39160' || process.env.LOCAL_DISCONNECT) throw new TypeError('Offline')",
      '  return send(url, options)',
      '}',
      "await import('./lib/main.js')",
    ].join('\n'),
  }
  for (const [name, content] of Object.entries(files)) {
    const path = join(launcher, name)
    writeFileSync(path, content, { flag: 'wx', mode: 0o600 })
  }
  const executablePath: unknown = createRequire(import.meta.url)('electron')
  if (typeof executablePath !== 'string') throw new Error('Missing Electron executable')
  const launch = (offline = false) => _electron.launch({
    executablePath, args: [launcher], timeout: 20_000, env: {
      LIFY_ENV: env.LIFY_ENV, LIFY_CONFIG: env.LIFY_CONFIG, LIFY_PORTALS: env.LIFY_PORTALS,
      LIFY_DEV_SHA256: env.LIFY_DEV_SHA256, ...(offline && { LOCAL_DISCONNECT: '1' }),
      DSH_DESKTOP_PRIMARY_RUNTIME_DIR: developmentRuntimeDirectory(),
      DSH_DESKTOP_DSH_DIR: join(root, '.desktop-build/development/project'),
    },
  })
  return { home, browser, directory, launch, env }
}
