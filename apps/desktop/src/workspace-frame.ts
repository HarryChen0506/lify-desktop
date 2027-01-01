/** Shared native workspace frame and renderer insets. */
import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'

/** A transparent background lets the active sidebar material show through on macOS. */
export const macWorkspaceOptions: BrowserWindowConstructorOptions = process.platform === 'darwin' ? {
  titleBarStyle: 'hiddenInset',
  trafficLightPosition: { x: 16, y: 18 },
  vibrancy: 'sidebar',
  visualEffectState: 'active',
  backgroundColor: '#00000000',
  acceptFirstMouse: true,
} : {}

/** Mirror fullscreen changes and restore the current state after navigation.
 * @param window - Workspace whose renderer reserves space for native controls.
 */
export function syncWorkspaceFullscreen(window: BrowserWindow): void {
  const sendFullscreen = (): void => {
    if (!window.isDestroyed()) window.webContents.send(DESKTOP_IPC.windowFullscreen, window.isFullScreen())
  }
  window.on('enter-full-screen', sendFullscreen)
  window.on('leave-full-screen', sendFullscreen)
  window.webContents.on('did-finish-load', sendFullscreen)
}
