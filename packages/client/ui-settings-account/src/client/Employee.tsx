/** Enterprise-only settings in an authenticated Lify window. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Menu, Modal, Toast, IconSettingsOutlineRegular, IconUserOutlineRegular, IconPaperPlaneOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { LogoutIcon } from './LogoutIcon.tsx'
import menu from './AccountMenu.module.css'
import dialog from './SignInDialog.module.css'
import css from './Employee.module.css'

type Failure = 'denied' | 'unavailable' | 'unconfirmed'
type Summary = { name: string; department?: string; manager: boolean }
type Device = { id: string; name: string; lastActiveAt: string; current: boolean }
type Details = Summary & {
  employeeNo: string | null
  email: string | null
  position: string | null
  departments: { path: string; isPrimary: boolean }[]
  limit: number
  devices: Device[]
}
type Action = 'summary' | 'details' | 'admin' | 'feedback' | 'profile' | 'signout' | 'others' | { revoke: string }

/** Sandboxed workspace bridge with no URL or credential arguments. */
export type EmployeeBridge = (action: Action) => Promise<{ error?: Failure | undefined; details?: Details; summary?: Summary }>
type Props = PropsLocale<'settings.account'> & InjectFace<{ bridge: EmployeeBridge }>

function useEmployee(bridge: EmployeeBridge, read: 'summary' | 'details') {
  const [result, setResult] = useState<Awaited<ReturnType<EmployeeBridge>>>({})
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const run = useCallback(async (action: Action) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    try {
      const response = await bridge(action)
      if (response.error || response.details || response.summary) setResult(response)
      else setResult(previous => ({ ...previous, error: undefined }))
    } catch {
      setResult({ error: typeof action === 'object' || action === 'others' ? 'unconfirmed' : 'unavailable' })
    } finally {
      pending.current = false
      setBusy(false)
    }
  }, [bridge])
  useEffect(() => {
    const refresh = () => { void run(read) }
    refresh()
    window.addEventListener('focus', refresh)
    return () => { window.removeEventListener('focus', refresh) }
  }, [run, read])
  const dismiss = useCallback(() => { setResult(previous => ({ ...previous, error: undefined })) }, [])
  return { ...result, busy, run, dismiss }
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
    if (id === 'profile' || id === 'feedback' || id === 'signout') void run(id)
  }, [close, openSettings, run])
  return <div className={menu.root} data-inset={wide}>
    {error && <Toast text={t(error)} onDone={dismiss} />}
    <Menu open={open} side="top" portal autoFocus className={menu.anchor} onClose={close} onSelect={select}
      anchor={<button ref={trigger} type="button" className={menu.trigger} data-collapsed={!wide} data-signed-out="false"
        aria-label={t('menu')} aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        <span className={menu.avatar}>{(summary && Array.from(summary.name)[0]) ?? <IconUserOutlineRegular size={14} />}</span>
        {wide && <span className={css.identity}>{summary?.name ?? t('enterprise')}
          {summary && <small>{summary.department ?? t('unassigned')}</small>}</span>}
      </button>}
      items={[
        { id: 'settings', label: t('settings'), icon: <IconSettingsOutlineRegular size={14} />, ...(settingsShortcut && { shortcut: settingsShortcut }) },
        { id: 'profile', label: t('profileLink'), icon: <IconUserOutlineRegular size={14} />, disabled: busy },
        { id: 'feedback', label: t('contactUs'), icon: <IconPaperPlaneOutlineRegular size={14} />, disabled: busy },
        { id: 'signout', label: t('signOut'), icon: <LogoutIcon />, disabled: busy },
      ]} />
  </div>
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

/** @param props - Localized labels and online employee operations.
 * @returns Profile and active device inventory.
 */
export function EmployeeSection({ bridge, t }: Props & PropsRuntime<'settings.section'>) {
  const { details, error, run, busy } = useEmployee(bridge, 'details')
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
    {!details && (busy ? t('loading') : <Button variant="outline" onClick={refresh}>{t('refreshDevices')}</Button>)}
    {details && <>
      <div className={css.row}><strong>{details.name}</strong><div className={css.actions}>
        <Button variant="outline" disabled={busy} onClick={profile}>{t('profileLink')}</Button>
        {details.manager && <Button variant="outline" disabled={busy} onClick={admin}>{t('administration')}</Button>}
      </div></div>
      <dl className={css.card}>
        <dt>{t('employeeNo')}</dt><dd>{details.employeeNo ?? t('unassigned')}</dd>
        <dt>{t('workEmail')}</dt><dd>{details.email ?? t('unassigned')}</dd>
        <dt>{t('position')}</dt><dd>{details.position ?? t('unassigned')}</dd>
        <dt>{t('departments')}</dt><dd>{details.departments.length === 0 && t('unassigned')}
          {details.departments.map((d, i) => <div key={i}>{d.path}{d.isPrimary && <small className={css.tag}>{t('primaryDepartment')}</small>}</div>)}
        </dd>
      </dl>
      <div className={css.row}><strong aria-live="polite">{t('devices')} · {details.devices.length} / {details.limit}</strong>
        <Button variant="outline" disabled={busy} onClick={refresh}>{t('refreshDevices')}</Button></div>
      <div className={css.card}>
        {details.devices.toSorted((a, b) => Number(b.current) - Number(a.current)).map(device =>
          <div className={css.row} key={device.id}>
            <div>{device.name}{device.current && <small className={css.tag}>{t('currentDevice')}</small>}
              <small>{t('lastActive')} · {new Date(device.lastActiveAt).toLocaleString(document.documentElement.lang || undefined)}</small></div>
            {!device.current && <RevokeButton busy={busy} device={device} select={setPending} label={t('revokeDevice')} />}
          </div>)}
      </div>
      {details.devices.length > 1 && <div className={css.actions}>
        <Button variant="outline" disabled={busy} onClick={others}>{t('revokeOthers')}</Button>
      </div>}
    </>}
    {pending && <Modal open headless title={t('signOut')} onClose={close} className={dialog.dialog as string}>
      <div className={dialog.content}>
        <h2 className={dialog.title}>{pending === 'others' ? t('revokeOthers') : t('revokeDevice') + ' · ' + pending.name}</h2>
        <p className={dialog.description}>{t('keepCurrent')}</p>
      </div>
      <div className={dialog.actions}>
        <Button variant="outline" onClick={close}>{t('cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={confirm}>{t('signOut')}</Button>
      </div>
    </Modal>}
  </section>
}
