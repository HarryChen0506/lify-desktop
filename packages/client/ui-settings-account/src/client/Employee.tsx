/** Enterprise-only settings in an authenticated Lify window. */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Button, Menu, Modal, Switch, Toast, Tooltip, IconWindowOutlineRegular, IconRefreshOutlineRegular, IconRightUpOutlineRegular,
  IconSettingsOutlineRegular, IconUserOutlineRegular, IconPaperPlaneOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { LogoutIcon } from './LogoutIcon.tsx'
import menu from './AccountMenu.module.css'
import dialog from './SignInDialog.module.css'
import css from './Employee.module.css'

type Failure = 'stillOffline' | 'preferenceError' | 'denied' | 'unavailable' | 'unconfirmed'
type Summary = { name: string; avatarUrl?: string | null; department?: string; manager: boolean; until?: number; interruptedAt?: number }
type Device = { id: string; name: string; system?: string; lastActiveAt: string; current: boolean }
type Details = Summary & {
  employeeNo: string | null
  email: string | null
  position: string | null
  departments: { path: string; isPrimary: boolean }[]
  limit: number
  devices: Device[]
}
type Preferences = { background: boolean; notifications: boolean; startup: boolean | null }
type Effort = 'low' | 'medium' | 'high' | 'xhigh'
/** Display fields from the current employee’s verified model policy. */
export type EmployeeCatalog = {
  defaultModel: string | null
  models: {
    id: string
    name: string
    providerName?: string | undefined
    source: 'internal' | 'external'
    contextWindow: number
    maxOutputTokens?: number | undefined
    supportsImages?: boolean | undefined
    supportsTools?: boolean | undefined
    reasoning?: { levels: Effort[]; defaultEffort: Effort } | undefined
  }[]
}
type Action = 'models' | 'preferences' | 'clear' | 'about' | 'reconnect' | { preference: keyof Preferences; enabled: boolean }
  | 'summary' | 'details' | 'admin' | 'feedback' | 'profile' | 'signout' | 'others' | { revoke: string }

/** Sandboxed workspace bridge with no URL or credential arguments. */
export type EmployeeBridge = (action: Action) => Promise<{
  error?: Failure | undefined
  catalog?: EmployeeCatalog
  details?: Details
  summary?: Summary
  preferences?: Preferences
}>
type Props = PropsLocale<'settings.account'> & InjectFace<{ bridge: EmployeeBridge }>

/**
 * Refresh the selected employee view on focus and after explicit requests.
 * @param bridge - Current workspace operations.
 * @param read - Read action for this view.
 * @returns The last response and controls for running one request at a time.
 */
export function useEmployee(bridge: EmployeeBridge, read: 'models' | 'summary' | 'details' | 'preferences') {
  const [result, setResult] = useState<Awaited<ReturnType<EmployeeBridge>>>({})
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const run = useCallback(async (action: Action) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    try {
      const response = await bridge(action)
      if (response.error === 'stillOffline') setResult(previous => ({ ...previous, error: 'stillOffline' }))
      else if (response.error || response.catalog || response.details || response.summary || response.preferences) setResult(response)
      else setResult(previous => ({ ...previous, error: undefined }))
    } catch {
      const error = typeof action === 'object' || action === 'others' ? 'unconfirmed' : 'unavailable'
      setResult({ error: read === 'preferences' ? 'preferenceError' : error })
    } finally {
      pending.current = false
      setBusy(false)
    }
  }, [bridge, read])
  useEffect(() => {
    const refresh = () => { void run(read) }
    refresh()
    window.addEventListener('focus', refresh)
    return () => { window.removeEventListener('focus', refresh) }
  }, [run, read])
  const dismiss = useCallback(() => { setResult(previous => ({ ...previous, error: undefined })) }, [])
  return { ...result, busy, run, dismiss }
}

function EmployeeAvatar({ url }: { url: string | null | undefined }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  return <span className={menu.avatar} aria-hidden="true">
    {status !== 'ready' && <IconUserOutlineRegular size={14} />}
    {url && status !== 'failed' && <img className={css.avatarImage} src={url} alt="" hidden={status === 'loading'}
      onLoad={() => { setStatus('ready') }} onError={() => { setStatus('failed') }} />}
  </span>
}

/** @param props - Sidebar navigation and the current employee bridge.
 * @returns Work account launcher.
 */
export function EmployeeMenu({ wide, openSettings, settingsShortcut, bridge, t }: Props & PropsRuntime<'settings.launcher'>) {
  const { summary, run, busy, error, dismiss } = useEmployee(bridge, 'summary')
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => { setOpen(false) }, [])
  const select = useCallback((id: string) => {
    close()
    if (id === 'settings') { trigger.current?.focus(); openSettings('account') }
    if (id === 'about' || id === 'profile' || id === 'feedback' || id === 'signout') void run(id)
  }, [close, openSettings, run])
  const until = summary?.until
  const offline = until !== undefined
  return <div className={menu.root} data-inset={wide}>
    {offline && <div className={css.offline} role="status">
      <span title={t('until') + ' ' + new Date(until).toLocaleString()}>{t('offline')}</span>
      {summary?.interruptedAt !== undefined && <small>{t('interrupted')}</small>}
      <button type="button" disabled={busy} onClick={() => { void run('reconnect') }}>{t('reconnect')}</button>
    </div>}
    {error && <Toast text={t(error)} onDone={dismiss} />}
    <Menu open={open} side="top" portal autoFocus className={menu.anchor} onClose={close} onSelect={select}
      anchor={<button ref={trigger} type="button" className={menu.trigger} data-collapsed={!wide} data-signed-out="false"
        aria-label={t('menu')} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        <EmployeeAvatar key={summary?.avatarUrl} url={summary?.avatarUrl} />
        {wide && <span className={css.identity}>{summary?.name ?? t('enterprise')}
          {summary && <small>{summary.department ?? t('unassigned')}</small>}</span>}
      </button>}
      items={[
        { id: 'settings', label: t('settings'), icon: <IconSettingsOutlineRegular size={14} />, ...(settingsShortcut && { shortcut: settingsShortcut }) },
        ...offline ? [{ id: 'about', label: t('offlineAbout'), disabled: busy }] : [
          { id: 'profile', label: t('profileLink'), icon: <IconUserOutlineRegular size={14} />, disabled: busy },
          { id: 'feedback', label: t('contactUs'), icon: <IconPaperPlaneOutlineRegular size={14} />, disabled: busy },
        ],
        { id: 'signout', label: t('signOut'), icon: <LogoutIcon />, disabled: busy },
      ]} />
  </div>
}

function deviceTitle(device: Device, t: Props['t']) {
  const legacy = /^Lify · ([a-f0-9]{8})$/i.exec(device.name)
  return legacy ? `${t('computer')} · ${legacy[1]}` : device.name
}

function RevokeButton({ busy, device, select, label }: {
  busy: boolean
  device: Device
  select: (device: Device) => void
  label: string
}) {
  const choose = useCallback(() => { select(device) }, [select, device])
  return <Button variant="outline" disabled={busy} onClick={choose}>{label}</Button>
}

function DeviceSettings({ bridge, t, offline }: Props & { offline: boolean }) {
  const { preferences, busy, run, error } = useEmployee(bridge, 'preferences')
  const background = useCallback((enabled: boolean) => { void run({ preference: 'background', enabled }) }, [run])
  const notifications = useCallback((enabled: boolean) => { void run({ preference: 'notifications', enabled }) }, [run])
  const startup = useCallback((enabled: boolean) => { void run({ preference: 'startup', enabled }) }, [run])
  const clear = useCallback(() => { void run('clear') }, [run])
  const retry = useCallback(() => { void run('preferences') }, [run])
  return <>
    <strong>{t('backgroundTitle')}</strong>
    {error && <div className={css.row} role="alert">{t(error)}
      <Button variant="outline" onClick={retry} disabled={busy}>{t('refreshDevices')}</Button>
    </div>}
    {preferences && <div className={css.card}>
      <div className={css.row}><span>{t('backgroundTasks')}</span>
        <Switch checked={preferences.background} disabled={busy} onChange={background} label={t('backgroundTasks')} /></div>
      <div className={css.row}><span>{t('taskNotifications')}</span>
        <Switch checked={preferences.notifications} disabled={busy} onChange={notifications} label={t('taskNotifications')} /></div>
      {preferences.startup !== null && <div className={css.row}><span>{t('openAtLogin')}</span>
        <Switch checked={preferences.startup} disabled={busy} onChange={startup} label={t('openAtLogin')} /></div>}
    </div>}
    {!offline && <>
      <strong>{t('deviceData')}</strong>
      <div className={css.card}>
        <div className={css.row}><small className={css.removal}>{t('clearDescription')}</small>
          <Button variant="outline" className={css.clearDevice} disabled={busy} onClick={clear}>{t('clearDevice')}</Button></div>
      </div>
    </>}
  </>
}

/** @param props - Localized labels and online employee operations.
 * @returns Employee profile with browser actions, signed-in devices and local preferences.
 */
export function EmployeeSection({ bridge, t }: Props & PropsRuntime<'settings.section'>) {
  const { details, summary, error, run, busy } = useEmployee(bridge, 'details')
  const [pending, setPending] = useState<Device | 'others'>()
  const close = useCallback(() => { setPending(undefined) }, [])
  const confirm = useCallback(() => {
    if (pending) void run(pending === 'others' ? pending : { revoke: pending.id })
    close()
  }, [pending, run, close])
  const profile = useCallback(() => { void run('profile') }, [run])
  const admin = useCallback(() => { void run('admin') }, [run])
  const others = useCallback(() => { setPending('others') }, [])
  const refresh = useCallback(() => { void run('details') }, [run])
  return <section className={css.section} aria-busy={busy}>
    {error && <div role="alert">{t(error)}</div>}
    {summary?.until !== undefined && <div role="status">{t('offline')} · {t('until')} {new Date(summary.until).toLocaleString()}</div>}
    {!summary && !details && (busy ? t('loading') : <Button variant="outline" onClick={refresh}>{t('refreshDevices')}</Button>)}
    {details && <>
      <strong>{details.name}</strong>
      <div className={css.card}>
        <dl className={css.profile}>
          <dt>{t('employeeNo')}</dt><dd>{details.employeeNo ?? t('unassigned')}</dd>
          <dt>{t('workEmail')}</dt><dd>{details.email ?? t('unassigned')}</dd>
          <dt>{t('position')}</dt><dd>{details.position ?? t('unassigned')}</dd>
          <dt>{t('departments')}</dt><dd>{details.departments.length === 0 && t('unassigned')}
            {details.departments.map((d, i) => <div key={i}>{d.path}{d.isPrimary && <small className={css.tag}>{t('primaryDepartment')}</small>}</div>)}
          </dd>
        </dl>
        <div className={css.profileLinks}>
          <Button size="sm" disabled={busy} onClick={profile}>
            {t('profileLink')}<IconRightUpOutlineRegular size={12} />
          </Button>
          {details.manager && <Button size="sm" disabled={busy} onClick={admin}>
            {t('administration')}<IconRightUpOutlineRegular size={12} />
          </Button>}
        </div>
      </div>
      <div className={css.row}>
        <div className={css.deviceHeading} aria-live="polite" aria-atomic="true">
          <strong>{t('devices')}</strong>
          <span className={css.deviceCount}>{details.devices.length} / {details.limit}</span>
        </div>
        <Tooltip label={t('refreshDeviceList')} side="left" portal>
          <Button size="sm" className={css.refresh} aria-label={t('refreshDeviceList')} disabled={busy} onClick={refresh}>
            <IconRefreshOutlineRegular size={16} />
          </Button>
        </Tooltip>
      </div>
      <div className={css.card}>
        {details.devices.toSorted((a, b) => Number(b.current) - Number(a.current)).map(device =>
          <div className={css.row} key={device.id}>
            <div className={css.device}>
              <IconWindowOutlineRegular size={20} aria-hidden="true" />
              <div>
                <div className={css.deviceTitle}>
                  <span>{deviceTitle(device, t)}</span>
                  {device.current && <small className={css.tag}>{t('currentDevice')}</small>}
                </div>
                <small>{device.system && `${device.system} · `}{t('lastActive')} {new Date(device.lastActiveAt).toLocaleString(
                  document.documentElement.lang || undefined, { dateStyle: 'medium', timeStyle: 'short' },
                )}</small>
              </div>
            </div>
            {!device.current && <RevokeButton busy={busy} device={device} select={setPending} label={t('revokeDevice')} />}
          </div>)}
      </div>
      {details.devices.length > 1 && <div className={css.actions}>
        <Button variant="outline" disabled={busy} onClick={others}>{t('revokeOthers')}</Button>
      </div>}
    </>}
    <DeviceSettings bridge={bridge} t={t} offline={'dshOffline' in globalThis} />
    {pending && <Modal open headless title={t('signOut')} onClose={close} className={dialog.dialog as string}>
      <div className={dialog.content}>
        <h2 className={dialog.title}>{pending === 'others' ? t('revokeOthers') : t('revokeDevice') + ' · ' + deviceTitle(pending, t)}</h2>
        <p className={dialog.description}>{t('keepCurrent')}</p>
      </div>
      <div className={dialog.actions}>
        <Button variant="outline" onClick={close}>{t('cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={confirm}>{t('signOut')}</Button>
      </div>
    </Modal>}
  </section>
}
