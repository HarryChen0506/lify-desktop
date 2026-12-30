/** Installation preferences and content-free desktop notices for one employee at a time. */
import { app, dialog, Menu, Notification, type BrowserWindow } from 'electron'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { DesktopQuitInspection } from './host-process.ts'

const preferences = z.object({ background: z.boolean(), notifications: z.boolean() })

/** Create the native controls for an installation.
 * @param directory - Environment-specific Electron data.
 * @param title - Deployment display name.
 * @param language - Current shell language.
 * @param activate - Restore the current employee window.
 * @returns Window policy, task confirmation and notification lifetime.
 */
export function lifyBackground(directory: string, title: string, language: () => string, activate: () => void) {
  const path = join(directory, 'lify-background.json')
  const text = (zh: string, en: string) => language() === 'zh-CN' ? zh : en
  const failed = () => {
    dialog.showErrorBox(title, text('无法更新后台设置。请检查系统权限。', 'Check system permissions and try again.'))
  }
  let settings = { background: true, notifications: true }
  if (existsSync(path)) {
    try { settings = preferences.parse(JSON.parse(readFileSync(path, 'utf8'))) }
    catch {
      settings = { background: false, notifications: false }
      failed()
    }
  }
  let notification: Notification | undefined
  function clear() {
    notification?.removeAllListeners()
    notification?.close()
    notification = undefined
  }
  function toggle(key: keyof typeof settings) {
    const next = { ...settings, [key]: !settings[key] }
    try {
      writeFileSync(path + '.tmp', JSON.stringify(next), { mode: 0o600 })
      renameSync(path + '.tmp', path)
      settings = next
      if (!settings.notifications) clear()
    } catch { failed() }
  }
  return {
    clear,
    enabled: () => settings.background,
    menu(window: BrowserWindow) {
      const login = app.isPackaged && (process.platform === 'darwin' || process.platform === 'win32')
      try {
        Menu.buildFromTemplate([
          { type: 'checkbox', label: text('关窗后继续运行定时任务', 'Keep running schedules after closing windows'),
            checked: settings.background, click: () => { toggle('background') } },
          { type: 'checkbox', label: text('通知任务成功或失败', 'Notify on task completion or failure'),
            checked: settings.notifications, click: () => { toggle('notifications') } },
          { type: 'checkbox', label: text('开机启动', 'Open at login'), enabled: login,
            checked: login && app.getLoginItemSettings().openAtLogin,
            click: (item) => {
              if (!login) return
              try { app.setLoginItemSettings({ openAtLogin: item.checked }) }
              catch { failed() }
            } },
          { type: 'separator' },
          { label: text('退出应用', 'Quit app'), click: () => { app.quit() } },
        ]).popup({ window })
      } catch { failed() }
    },
    outcome(success: boolean) {
      if (!settings.notifications || !Notification.isSupported()) return
      clear()
      const body = success ? text('后台任务已完成。', 'Background task completed.')
        : text('后台任务未完成，请检查任务记录。', 'Background task failed. Review the task history.')
      const notice = new Notification({ title, body, silent: true })
      notification = notice
      notice.once('click', () => { if (notice === notification) { clear(); activate() } })
      notice.once('failed', () => { if (notice === notification) clear() })
      notice.show()
    },
    async confirm(parent: BrowserWindow, signal: AbortSignal, quit: boolean, work?: DesktopQuitInspection) {
      const labels = {
        session: text('运行或排队的会话', 'Running or queued session'),
        job: text('后台作业', 'Background job'),
        schedule: text('定时任务', 'Schedule'),
      }
      const rows = work?.tasks?.map(task => labels[task.kind] + ' · ' + task.label)
      const detail = rows?.length ? rows.join('\n') : text('无法确认全部任务状态。', 'Some task states are unknown.')
      if (signal.aborted || parent.isDestroyed()) return false
      if (parent.isMinimized()) parent.restore()
      parent.show()
      const result = await dialog.showMessageBox(parent, {
        signal,
        type: 'warning', title, defaultId: 0, cancelId: 0,
        buttons: [text('取消', 'Cancel'), quit ? text('退出应用', 'Quit app') : text('停止并退出账号', 'Stop and sign out')],
        message: text('退出会中断任务，是否继续？', 'Stop tasks and continue?'),
        detail: detail + '\n\n' + text('外部操作可能已经生效。已完成的文件会保留。重新登录后请检查进度，未完成的操作不会自动重试。',
          'External changes may persist. Completed files remain. Review progress after signing in. Interrupted actions will not retry.'),
      })
      return result.response === 1
    },
  }
}
