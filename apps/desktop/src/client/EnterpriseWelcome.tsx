/** Presentation for the enterprise-only native window. */
import { EnterpriseSupport } from './EnterpriseSupport.tsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { EnterpriseView, EnterpriseWelcome } from '../welcome-api.ts'

const zh = {
  entering: '正在进入工作区…',
  interrupted: '工作区中断时间', review: '外部操作可能已生效。请先检查任务进度，未完成的操作不会自动重试。',
  preferences: '后台运行与通知',
  local: '本地会话与草稿', open: '新建工作区窗口', clearLabel: '退出时清除此账号在本机的应用数据', clearAction: '清除并退出',
  clear: '未能完整清除本机数据，请检查文件权限。', workspace: '无法打开工作区，请退出后重新登录。',
  offline: '离线模式', locked: '需要联网验证', reconnect: '重新连接', until: '离线授权到期时间',
  clock: '系统时间异常，请校准后重新连接。', expired: '离线授权已到期，请连接企业网络。',
  unavailable: '当前没有可用的离线授权，请连接企业网络。', policy: '无法验证企业配置或离线授权，请重新登录。',
  incompatible: '当前版本不受支持，请联系管理员获取新版本。',
  saving: '正在安全保存登录信息…', renewing: '正在验证会话…', ending: '正在退出…',
  consent: '无法安全保存登录信息', prompt: '仅支持在线使用，关闭应用后需重新登录。',
  temporary: '仅本次在线使用', temporaryTitle: '已临时登录', logout: '退出登录',
  storage: '无法读取或清除本机登录信息。请检查系统安全存储与目录权限。',
  unconfirmed: '本机已退出，无法确认远端撤销。请在企业门户检查此设备。',

  mock: '模拟登录', idle: '欢迎使用 Lify', hint: '请在浏览器中确认企业账号',
  start: '登录企业账号', opening: '正在打开浏览器…', waiting: '请在浏览器中确认登录',
  wait: '请在 5 分钟内完成授权', checking: '正在验证账号和权限…', reopen: '重新打开浏览器',
  cancel: '取消', retry: '重新登录', error: '登录未完成', signedIn: '已登录',
  noModels: '尚未开通模型服务，请联系管理员。', switch: '切换账号',
  configuration: '请联系管理员检查企业登录配置和连接保护。',
  browser: '无法打开浏览器，请检查默认浏览器设置。',
  listener: '无法接收登录结果，请检查本机回环连接策略。',
  timeout: '登录已超时，请重新发起授权。', denied: '此账号没有使用权限，请联系管理员。',
  full: '设备数量已达上限，请先在企业门户下线一台设备。',
  invalid: '无法验证登录结果，请重新授权。', network: '无法完成验证，请检查企业网络后重新登录。',
}
const en: Record<keyof typeof zh, string> = {
  entering: 'Opening workspace…',
  interrupted: 'Workspace interrupted', review: 'External changes may persist. Check progress before retrying. Interrupted actions will not retry automatically.',
  preferences: 'Background and notifications',
  local: 'Local conversations and draft', open: 'New workspace window', clearLabel: 'Remove this account’s app data on this device', clearAction: 'Remove data and sign out',
  clear: 'Could not remove all local data. Check file permissions.', workspace: 'Workspace unavailable. Sign out and try again.',
  offline: 'Offline mode', locked: 'Online verification required', reconnect: 'Reconnect', until: 'Offline access ends',
  clock: 'Check your system clock and reconnect.', expired: 'Offline access has expired. Connect to the company network.',
  unavailable: 'Offline access is unavailable. Connect to the company network.', policy: 'Cannot verify company settings or offline access. Sign in again.',
  incompatible: 'This version is unsupported. Contact your administrator for an update.',
  saving: 'Saving sign-in securely…', renewing: 'Checking your session…', ending: 'Signing out…',
  consent: 'Secure storage unavailable', prompt: 'Continue online only until you close the app. You will need to sign in again.',
  temporary: 'Continue online only', temporaryTitle: 'Signed in temporarily', logout: 'Sign out',
  storage: 'Could not read or clear local sign-in data. Check secure storage and folder permissions.',
  unconfirmed: 'Signed out locally. Check this device in the company portal to confirm remote sign-out.',

  mock: 'Mock sign-in', idle: 'Welcome to Lify', hint: 'Confirm your work account in your browser.',
  start: 'Sign in with work account', opening: 'Opening your browser…', waiting: 'Confirm sign-in in your browser',
  wait: 'Complete sign-in within 5 minutes.', checking: 'Verifying your account and permissions…',
  reopen: 'Reopen browser', cancel: 'Cancel', retry: 'Try again', error: 'Sign-in incomplete', signedIn: 'Signed in',
  noModels: 'No models available. Contact your administrator.',
  switch: 'Switch account', configuration: 'Ask your administrator to check sign-in settings and transport protection.',
  browser: 'Check your default browser settings and try again.',
  listener: 'Check whether your device allows local loopback connections.',
  timeout: 'Sign-in timed out. Start again.', denied: 'This account lacks access. Contact your administrator.',
  full: 'Sign out a device in the company portal first.', invalid: 'Could not verify sign-in. Start again.',
  network: 'Check your company network and sign in again.',
}

/**
 * Keep a reloaded window synchronized with its current browser attempt.
 * @param props.api - Presentation-only enterprise bridge.
 * @returns The account confirmation screen.
 */
export function EnterprisePage({ api }: { api: EnterpriseWelcome }) {
  const m = api.id === 'zh-CN' ? zh : en
  const [view, setView] = useState<EnterpriseView>({ phase: 'renewing' })
  const [panel, setPanel] = useState<'about' | 'feedback'>()
  const closePanel = useCallback(() => { setPanel(undefined) }, [])
  const [clear, setClear] = useState(false)
  const actions = useRef<HTMLDivElement>(null)
  useEffect(() => {
    document.documentElement.lang = api.id
    document.title = api.messages.welcomeTitle
    let pending = true
    const stop = api.subscribe((value) => {
      pending = false
      if (value.feedback) setPanel('feedback')
      setView(value)
    })
    void api.enterprise('read').then((value) => {
      if (pending) setView(value)
    }).catch(() => { if (pending) setView({ phase: 'error', reason: 'network' }) })
    return () => { pending = false; stop() }
  }, [api])
  const entering = view.phase === 'signedIn' && view.entering
  useEffect(() => { setClear(false); actions.current?.querySelector('button')?.focus() }, [view.phase, entering])
  useEffect(() => {
    if (view.feedback) setPanel('feedback')
    else setPanel(undefined)
  }, [view.phase, view.supportEpoch])
  function run(action: Parameters<EnterpriseWelcome['enterprise']>[0]) {
    void api.enterprise(action).catch(() => { setView({ phase: 'error', reason: 'network' }) })
  }
  const { phase } = view
  const busy = phase === 'opening' || phase === 'checking' || phase === 'waiting'
  let detail = ''
  if (phase === 'consent') detail = m.prompt
  if (phase === 'idle') detail = m.hint
  if (phase === 'waiting') detail = m.wait
  if (phase === 'offline') detail = view.name + ' · ' + m.until + ' ' + new Date(view.until).toLocaleString(api.id)
  if (phase === 'error' || phase === 'locked') detail = m[view.reason]
  if (phase === 'signedIn') detail = [view.name, view.department].filter(Boolean).join(' · ')
  return <>
    <div className="titlebar">{api.messages.welcomeTitle}{api.mock && ' · ' + m.mock}</div>
    {panel && view.supportEpoch !== undefined
      ? <EnterpriseSupport key={view.supportEpoch} api={api} epoch={view.supportEpoch} online={phase === 'signedIn'}
        feedback={panel === 'feedback'} close={closePanel} />
      : <main className="welcome" aria-labelledby="auth-status">
        <img className="brand" src="assets/welcome-brand.svg" alt={api.messages.welcomeBrand} width="112" height="40" />
        <section id="auth-page" className="key-heading enterprise-status" aria-live="polite">
          <h1 id="auth-status">{entering ? m.entering : phase === 'signedIn' && view.temporary ? m.temporaryTitle : m[phase]}</h1>
          {detail && <p>{detail}</p>}
          {phase === 'signedIn' && view.noModels && <p>{m.noModels}</p>}
          {view.interruptedAt !== undefined && <p>
            {m.interrupted} · {new Date(view.interruptedAt).toLocaleString(api.id)}<br />{m.review}
          </p>}
        </section>
        {!entering && <div className="actions" ref={actions}>
          {(phase === 'signedIn' || phase === 'offline') && <>
            <button className="primary" onClick={() => { run('open') }}>{m.open}</button>
            {phase === 'signedIn' && <button className="secondary" onClick={() => { run('local') }}>{m.local}</button>}
            <button className="secondary" onClick={() => { run('preferences') }}>{m.preferences}</button>
            <label className="lify-clear"><input type="checkbox" checked={clear}
              onChange={(event) => { setClear(event.currentTarget.checked) }} />{m.clearLabel}</label>
          </>}
          {phase === 'error' && view.reason === 'workspace' && <button className="primary" onClick={() => { run('logout') }}>{m.logout}</button>}
          {(phase === 'idle' || (phase === 'error' && view.reason !== 'workspace')) && <button className="primary" onClick={() => { run('start') }}>
            {phase === 'idle' ? m.start : m.retry}
          </button>}
          {phase === 'waiting' && <button className="primary" onClick={() => { run('reopen') }}>{m.reopen}</button>}
          {busy && <button className="secondary" onClick={() => { run('cancel') }}>{m.cancel}</button>}
          {(phase === 'offline' || phase === 'locked') && <>
            <button className="primary" onClick={() => { run('reconnect') }}>{m.reconnect}</button>
            <button className="secondary" onClick={() => { run(clear && phase === 'offline' ? 'clear' : 'logout') }}>
              {clear && phase === 'offline' ? m.clearAction : m.logout}
            </button>
          </>}
          {phase === 'consent' && <>
            <button className="primary" onClick={() => { run('temporary') }}>{m.temporary}</button>
            <button className="secondary" onClick={() => { run('logout') }}>{m.cancel}</button>
          </>}
          {phase === 'signedIn' && <button className="secondary" onClick={() => { run(clear ? 'clear' : 'logout') }}>
            {clear ? m.clearAction : m.logout}
          </button>}
          {phase === 'signedIn' && !clear && <button className="secondary" onClick={() => { run('switch') }}>{m.switch}</button>}
        </div>}
        {view.supportEpoch !== undefined && ['signedIn', 'offline', 'locked', 'error'].includes(phase) && <button className="lify-about" onClick={() => { setPanel('about') }}>
          {api.messages.aboutMenu}
        </button>}
      </main>}
  </>
}
