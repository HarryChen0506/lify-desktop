/** Desktop preferences and notifications use private data directories and no system settings. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { lifyBackground } from '../src/lify-background.ts'

const native = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const notices: Notice[] = []
  class Notice extends EventEmitter {
    static isSupported = () => true
    show = vi.fn()
    close = vi.fn()
    constructor(readonly options: unknown) { super(); notices.push(this) }
  }
  return { notices, Notice, showMessageBox: vi.fn() }
})

vi.mock('electron', () => ({
  app: { isPackaged: false }, Notification: native.Notice, dialog: { showMessageBox: native.showMessageBox },
}))

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'lify-background-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }); native.notices.length = 0 })
  const activate = vi.fn()
  const create = () => lifyBackground(root, 'Lify', () => 'zh-CN', activate)
  return { activate, create }
}

it('persists the installation choices and leaves startup disabled in development', () => {
  const { create } = fixture()
  const settings = create()
  expect(settings.enabled()).toBe(true)
  expect(settings.preferences('preferences')).toEqual({ preferences: { background: true, notifications: true, startup: null } })
  expect(settings.preferences({ preference: 'startup', enabled: true })).toEqual({ error: 'denied' })
  expect(settings.preferences({ preference: 'background', enabled: 'no' })).toEqual({ error: 'denied' })
  settings.preferences({ preference: 'background', enabled: false })
  settings.preferences({ preference: 'notifications', enabled: false })
  const restored = create()
  expect(restored.enabled()).toBe(false)
  restored.outcome(true)
  expect(native.notices).toHaveLength(0)
})

it('publishes only a localized outcome and detaches old clicks on account change', () => {
  const { activate, create } = fixture()
  const settings = create()
  settings.outcome(true)
  const first = native.notices[0]!
  expect(first.options).toEqual({ title: 'Lify', body: '后台任务已完成。', silent: true })
  first.emit('click')
  expect(activate).toHaveBeenCalledOnce()
  settings.outcome(false)
  const last = native.notices[1]!
  expect(last.options).toMatchObject({ body: '后台任务未完成，请检查任务记录。' })
  settings.clear()
  last.emit('click')
  expect(last.close).toHaveBeenCalledOnce()
  expect(activate).toHaveBeenCalledOnce()
})
