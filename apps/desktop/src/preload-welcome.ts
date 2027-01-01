import type { AccountView, SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
/** Localized welcome copy and write-only credential actions. */

import { DESKTOP_IPC } from './ipc.ts'
import { markDocumentPlatform, syncWindowFullscreen } from './preload-platform.ts'
import { syncNativeTheme } from './preload-theme.ts'
import { installLinuxCaption } from './linux-caption.ts'
import { contextBridge, ipcRenderer } from 'electron'
import { lifyLocale } from './lify-locale.ts'
import { resolveDesktopLocale } from './locale.ts'
import { WELCOME_IPC, type EnterpriseView, type EnterpriseWelcome, type WelcomeApi, type WelcomeNotice, type WelcomeSaveResult } from './welcome-api.ts'

const prefix = '--dsh-welcome-locale='
const locale = process.argv.find(argument => argument.startsWith(prefix))?.slice(prefix.length)
if (locale === undefined) throw new Error('desktop welcome: missing window locale')
if (process.platform === 'linux') installLinuxCaption(locale)
const dictionary = lifyLocale(resolveDesktopLocale(locale), process.argv.findLast(arg => arg.startsWith('--lify-product='))?.slice('--lify-product='.length))
const login = process.argv.findLast(arg => arg.startsWith('--lify-login='))
if (process.argv.includes('--lify-workspace')) {
  if (location.protocol === 'dsh-app:' && location.hostname === 'app' && process.isMainFrame) {
    if (process.platform === 'darwin') {
      markDocumentPlatform('web')
      syncWindowFullscreen()
    }
    syncNativeTheme()
    if (process.argv.includes('--lify-offline')) {
      contextBridge.exposeInMainWorld('dshOffline', {
        sendNotice: dictionary.id === 'zh-CN' ? '当前处于离线状态，联网后请重新发送。' : 'You are offline. Send again after reconnecting.',
      })
    }
    contextBridge.exposeInMainWorld('lifyEmployee', (input: unknown) => ipcRenderer.invoke(WELCOME_IPC.employee, input))
    contextBridge.exposeInMainWorld('__DSH_LOCALE__', {
      read: () => Promise.resolve({ languages: [dictionary.id], preference: dictionary.id }),
      onChange: (language: string) => { ipcRenderer.send(DESKTOP_IPC.localeChanged, language) },
    })
    contextBridge.exposeInMainWorld('dshDesktopBoot', {
      ready: () => ipcRenderer.invoke(WELCOME_IPC.workspace),
      failed: () => ipcRenderer.invoke(WELCOME_IPC.bootFailure),
    })
  }
} else if (login) {
  const enterprise: EnterpriseWelcome = {
    ...dictionary,
    support: input => ipcRenderer.invoke(WELCOME_IPC.support, input) as ReturnType<EnterpriseWelcome['support']>,
    mock: login === '--lify-login=mock',
    enterprise: action => ipcRenderer.invoke(WELCOME_IPC.enterprise, action) as Promise<EnterpriseView>,
    subscribe: (listener) => {
      const receive = (_event: Electron.IpcRendererEvent, view: EnterpriseView) => { listener(view) }
      ipcRenderer.on(WELCOME_IPC.enterpriseState, receive)
      return () => { ipcRenderer.removeListener(WELCOME_IPC.enterpriseState, receive) }
    },
  }
  const reconnect = () => { void enterprise.enterprise('reconnect').catch(() => {
    // The window can close before the main process responds.
  }) }
  window.addEventListener('online', reconnect)
  window.addEventListener('offline', reconnect)
  contextBridge.exposeInMainWorld('dshWelcome', enterprise)
} else {
  const api: WelcomeApi = {
    ...dictionary,
    analytics: async (eventName, attributes) => {
      if (await api.analyticsEnabled()) await ipcRenderer.invoke(WELCOME_IPC.analytics, eventName, attributes)
    },
    analyticsEnabled: () => ipcRenderer.invoke(WELCOME_IPC.analyticsEnabled) as Promise<boolean>,
    takeNotice: () => ipcRenderer.invoke(WELCOME_IPC.takeNotice) as Promise<WelcomeNotice | undefined>,
    startSignIn: () => ipcRenderer.invoke(WELCOME_IPC.start) as Promise<AccountView>,
    cancelSignIn: (id: SignInAttemptId) => ipcRenderer.invoke(WELCOME_IPC.cancel, id) as Promise<AccountView>,
    copySignInLink: (id: SignInAttemptId) => ipcRenderer.invoke(WELCOME_IPC.copyLink, id) as Promise<void>,
    onAccountState: (listener) => {
      const receive = (_event: Electron.IpcRendererEvent, state: AccountView): void =>{  listener(state) }
      ipcRenderer.on(WELCOME_IPC.state, receive)
      return () => { ipcRenderer.removeListener(WELCOME_IPC.state, receive) }
    },
    saveApiKey: (value: string) => ipcRenderer.invoke(WELCOME_IPC.saveApiKey, value) as Promise<WelcomeSaveResult>,
    skip: () => ipcRenderer.invoke(WELCOME_IPC.skip) as Promise<void>,
  }
  contextBridge.exposeInMainWorld('dshWelcome', api)
}
