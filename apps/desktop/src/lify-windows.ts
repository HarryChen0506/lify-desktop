/** A single authenticated owner shares one Host across its windows. No Host runs in local-only mode. */
import { randomUUID } from 'node:crypto'
import { enterpriseOverlay, modelChannel } from './lify-models.ts'
import { approveInterruption } from './lify-tasks.ts'
import type { lifyBackground } from './lify-background.ts'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { app, BrowserWindow, ipcMain, nativeTheme, session } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DesktopHostProcess, type DesktopHostReady } from './host-process.ts'
import { DesktopProjectManager } from './project-manager.ts'
import { resolveDesktopPaths } from './paths.ts'
import { connectDesktopWelcome } from './welcome-backend.ts'
import { writeDesktopLocaleCache } from './locale-cache.ts'
import { resolveDesktopLocale } from './locale.ts'
import { DESKTOP_IPC, SCHEME } from './ipc.ts'
import { serveWebDocument, forwardWebRequest } from './web-document.ts'
import { localHistory } from './lify-history.ts'
import { lifyWorkspace, type LifyWorkspace } from './lify-workspace.ts'
import { WELCOME_IPC } from './welcome-api.ts'
import type { installLifyAccount } from './lify-account.ts'
import type { resolveLifyProfile } from './lify-profile.ts'

type Account = Awaited<ReturnType<typeof installLifyAccount>>
interface Runtime {
  focusAccount(feedback?: boolean): void
  workspaceShown(): void
  lastClosed(): void
  background: ReturnType<typeof lifyBackground>
  node: string
  dsh: string
  primaryRuntime: string
  pnpm: string
  nodeBin: string
  clientVersion: string
  locale: string
}

interface Owner {
  id: string
  space: LifyWorkspace
  browser: Electron.Session
  policyVersion?: number
  online: boolean
  abort: AbortController
  windows: Set<BrowserWindow>
  host?: DesktopHostProcess
  shutdown?: Promise<boolean>
  ready?: DesktopHostReady
}

/**
 * Bind desktop requests to the windows issued for this login generation.
 * @param profile - Selected deployment.
 * @param account - Main-process permission owner.
 * @param runtime - Bundled Host and shell settings.
 * @param failed - Show an actionable startup or teardown failure in the login window.
 * @returns Serialized workspace transitions and final shutdown.
 */
export function enterpriseWindows(profile: ReturnType<typeof resolveLifyProfile>, account: Account, runtime: Runtime, failed: () => void) {
  const themeFile = join(profile.userData, 'lify-theme')
  if (existsSync(themeFile)) {
    const theme = readFileSync(themeFile, 'utf8')
    if (theme === 'light' || theme === 'dark' || theme === 'system') nativeTheme.themeSource = theme
  }
  let owner: Owner | undefined
  let queue = Promise.resolve()
  let generation = 0
  let stopped = false
  const authorized = (value: Owner) => owner === value && !value.abort.signal.aborted
    && account.workspaceOwner() === value.id && account.canUse(value.online ? 'workspace' : 'history')

  function invalidate() {
    const value = owner
    if (!value) return
    value.abort.abort()
    runtime.background.clear()
    for (const window of value.windows) if (!window.isDestroyed()) window.destroy()
    if (value.host) value.shutdown ??= value.host.stop(true).then(() => true, () => false)
  }

  async function close(clearFor?: string) {
    const value = owner
    if (!value) {
      if (clearFor) throw new HarnessError('No current workspace', 'LIFY_NO_WORKSPACE')
      return
    }
    invalidate()
    if (value.shutdown && !await value.shutdown) {
      // A later attempt must still confirm exit before admitting a different employee.
      delete value.shutdown
      throw new HarnessError('Host did not stop cleanly', 'LIFY_HOST_STOP')
    }
    if (clearFor && clearFor !== value.id) throw new HarnessError('Workspace changed', 'LIFY_OWNER_CHANGED')
    const { browser } = value
    if (browser.protocol.isProtocolHandled(SCHEME)) browser.protocol.unhandle(SCHEME)
    browser.webRequest.onBeforeSendHeaders(null)
    await browser.closeAllConnections()
    if (clearFor) {
      await browser.clearData()
      await browser.clearCache()
      await value.space.remove()
    } else browser.flushStorageData()
    owner = undefined
  }

  function owns(event: Electron.IpcMainInvokeEvent) {
    const value = owner
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!value || !window || !value.windows.has(window) || event.senderFrame !== event.sender.mainFrame || !authorized(value)) {
      throw new HarnessError('Workspace no longer available', 'LIFY_WORKSPACE_CLOSED')
    }
    return value
  }
  ipcMain.handle(WELCOME_IPC.workspace, (event) => {
    const value = owns(event)
    const ready = value.ready
    if (!ready || !event.sender.getURL().startsWith(SCHEME + '://app/')) {
      throw new HarnessError('Host not ready', 'LIFY_HOST_NOT_READY')
    }
    return { injections: ready.injections, streamBaseUrl: new URL(ready.url).origin }
  })
  ipcMain.handle(WELCOME_IPC.employee, async (event, input: unknown) => {
    const value = owns(event)
    if (!value.ready || !event.sender.getURL().startsWith(SCHEME + '://app/')) return { error: 'denied' }
    if (input === 'signout' || input === 'feedback') {
      runtime.focusAccount(input === 'feedback')
      return { ok: true }
    }
    const result = await account.employee(input, value.abort.signal, value.id)
    owns(event)
    return result
  })
  ipcMain.handle(WELCOME_IPC.local, async (event) => {
    const value = owns(event)
    if (!event.sender.getURL().startsWith('file:')) throw new HarnessError('Not a local reader', 'LIFY_NOT_LOCAL')
    const items = await localHistory(value.space.home, value.abort.signal)
    owns(event)
    return items
  })
  ipcMain.handle(WELCOME_IPC.bootFailure, (event) => {
    owns(event)
    invalidate()
    failed()
  })
  function trustedWindow(event: Electron.IpcMainEvent) {
    return owner && authorized(owner) && [...owner.windows].some(window => window.webContents === event.sender)
      && event.senderFrame === event.sender.mainFrame && event.sender.getURL().startsWith(SCHEME + '://app/')
  }
  function languageChanged(event: Electron.IpcMainEvent, language: unknown) {
    if (!trustedWindow(event) || typeof language !== 'string' || runtime.locale === language) return
    const locale = resolveDesktopLocale(language)
    if (locale.id !== language) return
    runtime.locale = language
    writeDesktopLocaleCache(profile.userData, locale.id)
  }
  function themeChanged(event: Electron.IpcMainEvent, theme: unknown) {
    if (!trustedWindow(event) || (theme !== 'system' && theme !== 'light' && theme !== 'dark') || nativeTheme.themeSource === theme) return
    nativeTheme.themeSource = theme
    try {
      writeFileSync(themeFile, theme, { mode: 0o600 })
    } catch {
      console.warn('Lify: could not persist the shared desktop appearance')
    }
  }
  ipcMain.on(DESKTOP_IPC.localeChanged, languageChanged)
  ipcMain.on(DESKTOP_IPC.nativeThemeSet, themeChanged)

  async function start(value: Owner) {
    const { space, browser } = value
    browser.setPermissionRequestHandler((_contents, _permission, respond) => { respond(false) })
    browser.setPermissionCheckHandler(() => false)
    if (!value.online) return
    const paths = resolveDesktopPaths(space.home)
    await new DesktopProjectManager(paths, runtime).applyRelease()
    if (!authorized(value)) return
    const policy = account.modelPolicy()
    if (!policy || !profile.api) throw new HarnessError('Missing model policy', 'LIFY_NO_POLICY')
    value.policyVersion = policy.version
    const overlay = join(space.desktop, 'lify-managed.json')
    const personal = !app.isPackaged && profile.environment === 'dev' && process.env.LIFY_PERSONAL_PROVIDERS === '1'
    const temp = overlay + '.' + randomUUID()
    writeFileSync(temp, JSON.stringify(enterpriseOverlay(policy.defaultModel, personal)), { mode: 0o600, flag: 'wx' })
    renameSync(temp, overlay)
    const routes = {
      models: policy.models, searchURL: policy.searchURL, endpoint: profile.api + '/lify/v1/chat/completions', locale: runtime.locale,
    }
    value.host = new DesktopHostProcess(runtime.node, runtime.dsh, paths.profile, {
      onOutcome(success) {
        if (authorized(value) && ![...value.windows].some(w => w.isFocused())) runtime.background.outcome(success)
      },
      channels: [modelChannel({
        policy, signal: value.abort.signal, language: () => runtime.locale,
        window: () => [...value.windows].find(window => !window.isDestroyed() && window.webContents.getURL().startsWith(SCHEME + '://app/')),
        issue: (model, signal) => account.issueModel(value.id, policy.version, model, signal),
      })],
      environment: { ...space.environment, LIFY_EMPLOYEE_HOST: '1', DSH_CLIENT_VERSION: runtime.clientVersion,
        LIFY_MODEL_ROUTES: JSON.stringify(routes), LIFY_OVERLAY: overlay },
      primaryRuntime: runtime.primaryRuntime, packageManager: runtime,
      onFailure() {
        if (authorized(value)) {
          invalidate()
          failed()
        }
      },
    })
    const ready = await value.host.start()
    if (!authorized(value)) return
    await connectDesktopWelcome(ready.url, ready.authenticationCookie).applyAppearance(
      runtime.locale, nativeTheme.themeSource, AbortSignal.any([value.abort.signal, AbortSignal.timeout(15_000)]),
    )
    if (!authorized(value)) return
    value.ready = ready
    const target = new URL(ready.url)
    browser.protocol.handle(SCHEME, (request) => {
      const url = new URL(request.url)
      if (!authorized(value) || url.host !== 'app') return new Response(null, { status: 403 })
      if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.startsWith('/assets/')
        || ['/favicon.svg', '/manifest.webmanifest'].includes(url.pathname)) {
        return serveWebDocument(request, join(runtime.dsh, 'node_modules', '@deepseek-ai', 'dsh-web-frontend', 'dist'))
      }
      return forwardWebRequest(request, ready.url, ready.authenticationCookie)
    })
    browser.webRequest.onBeforeSendHeaders({ urls: ['ws://*/*', 'wss://*/*'] }, (details, done) => {
      const headers = Object.fromEntries(Object.entries(details.requestHeaders).map(([key, field]) => [key.toLowerCase(), field]))
      if (!authorized(value) || new URL(details.url).host !== target.host || headers.origin !== SCHEME + '://app'
        || ![...value.windows].some(w => w.webContents.id === details.webContentsId)) {
        done({ cancel: true })
        return
      }
      done({ requestHeaders: { ...headers, origin: target.origin, cookie: ready.authenticationCookie, 'sec-fetch-site': 'same-origin' } })
    })
  }

  async function open(value: Owner, local: boolean) {
    const window = new BrowserWindow({
      width: 1150, height: 780, minWidth: 700, minHeight: 500, show: false,
      title: profile.productName, autoHideMenuBar: true,
      webPreferences: {
        session: value.browser, sandbox: true, nodeIntegration: false, contextIsolation: true,
        preload: join(app.getAppPath(), 'lib', 'preload-welcome.cjs'),
        additionalArguments: ['--dsh-welcome-locale=' + runtime.locale, local ? '--lify-local' : '--lify-workspace'],
      },
    })
    value.windows.add(window)
    window.once('closed', () => {
      value.windows.delete(window)
      if (value.windows.size === 0 && authorized(value)) runtime.lastClosed()
    })
    window.on('focus', () => { account.setForeground(true) })
    window.on('blur', () => { account.setForeground(false) })
    const contents = window.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event) => { event.preventDefault() })
    contents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && !input.isAutoRepeat) void account.activity()
    })
    contents.on('before-mouse-event', (_event, input) => { if (input.type === 'mouseDown') void account.activity() })
    if (!local) await window.loadURL(SCHEME + '://app/')
    else await window.loadFile(join(app.getAppPath(), 'renderer', 'welcome.html'))
    if (!authorized(value) || window.isDestroyed()) return
    window.show()
    if (!local) runtime.workspaceShown()
  }

  function transition(online?: boolean, clear = false, local = false, visible = true) {
    const id = account.workspaceOwner()
    const ticket = generation
    if (online === undefined || owner?.online !== online || owner.id !== id
      || (online && owner.policyVersion !== account.modelPolicy()?.version)) {
      generation++
      invalidate()
    }
    const next = generation
    const work = queue.then(async () => {
      if (ticket !== next) await close(clear ? id : undefined)
      if (online !== undefined) await account.ensureAccess()
      if (stopped || next !== generation || !id || online === undefined || id !== account.workspaceOwner()) return
      if (!owner) {
        const space = lifyWorkspace(profile, id)
        const browser = session.fromPartition(space.partition)
        owner = { id, space, browser, online, windows: new Set(), abort: new AbortController() }
        await start(owner)
      }
      if (visible && authorized(owner)) await open(owner, local || !online)
    })
    queue = work.catch(() => {
      if (next === generation) {
        invalidate()
        failed()
      }
    })
    return work
  }

  return {
    transition,
    policyVersion: () => owner?.policyVersion,
    hasWindows: () => !!owner?.windows.size,
    language: () => runtime.locale,
    async approve(quit: boolean, parent: BrowserWindow | undefined) {
      const ticket = generation
      await queue
      if (ticket !== generation || stopped) return false
      const value = owner
      if (!value?.host || value.abort.signal.aborted) return true
      if (!parent || parent.isDestroyed()) return false
      try {
        return await approveInterruption(value.host, () => owner === value && !value.abort.signal.aborted,
          work => runtime.background.confirm(parent, value.abort.signal, quit, work))
      } catch {
        if (owner === value) { invalidate(); failed() }
        return false
      }
    },
    focus() {
      const window = owner?.windows.values().next().value
      if (!window || window.isDestroyed()) return false
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      return true
    },
    async dispose() {
      stopped = true
      await transition()
      ipcMain.removeHandler(WELCOME_IPC.workspace)
      ipcMain.removeHandler(WELCOME_IPC.employee)
      ipcMain.removeHandler(WELCOME_IPC.local)
      ipcMain.removeHandler(WELCOME_IPC.bootFailure)
      ipcMain.off(DESKTOP_IPC.localeChanged, languageChanged)
      ipcMain.off(DESKTOP_IPC.nativeThemeSet, themeChanged)
    },
  }
}
