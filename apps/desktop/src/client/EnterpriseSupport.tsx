/** Account-window diagnostics and employee feedback. No check or upload runs on mount. */
import { useEffect, useRef, useState } from 'react'
import type { EnterpriseWelcome } from '../welcome-api.ts'
import type { DiagnosticReport, SupportCommand, SupportResult } from '../lify-support-api.ts'

const zh = {
  feedback: '意见反馈', back: '返回账号', check: '检查连接', again: '重新检测', save: '导出诊断', busy: '正在处理…',
  note: '仅检查服务和本机状态，不调用模型。报告不含员工身份、对话、文件路径或凭证。',
  portal: '企业门户', authorization: '登录授权', gateway: '模型网关', models: '可用模型', search: '内网搜索',
  storage: '系统安全存储', directory: '数据目录读写', loopback: '本机回环监听',
  ok: '正常', failed: '检查失败', missing: '未配置', offline: '需在线登录',
  network: '检查内网连接及管理员下发的服务配置。', account: '请重新登录或联系管理员检查权限。',
  local: '请检查目录权限、系统钥匙串或凭据管理器，以及回环端口限制。',
  category: '反馈类型', feature: '功能建议', bug: '软件缺陷', model: '模型问题', skill: '技能需求', other: '其他',
  body: '反馈内容', request: '请求编号（可选，UUID）', image: '可选，单张 PNG，最大 2 MiB',
  pick: '选择截图', remove: '移除截图', attach: '附带本次脱敏诊断', first: '请先在「关于」中检查连接', send: '提交反馈', sent: '反馈已提交，编号为',
  privacy: '将关联当前员工、版本、系统、架构及环境。请先遮盖截图和正文中的敏感信息。',
  saved: '已导出诊断。', cancelled: '已取消导出。', invalid: '请检查请求编号和 PNG 截图（不超过 1600 万像素）。',
  error: '操作失败。请检查系统权限，导出时请选择新文件名。', rejected: '提交被拒绝，请检查内容和账号权限。',
  denied: '当前操作不可用，请返回账号并重新检查登录状态。', unconfirmed: '无法确认是否已提交，请先向管理员核实，避免重复提交。',
}
const en: typeof zh = {
  feedback: 'Feedback', back: 'Back to account', check: 'Check connection', again: 'Check again', save: 'Export diagnostics', busy: 'Working…',
  note: 'Checks services and local access without calling a model. Reports exclude identity, messages, paths and credentials.',
  portal: 'Company portal', authorization: 'Sign-in access', gateway: 'Model gateway', models: 'Available models', search: 'Internal search',
  storage: 'Secure storage', directory: 'Data folder access', loopback: 'Local callback listener',
  ok: 'Ready', failed: 'Check failed', missing: 'Not configured', offline: 'Sign in online',
  network: 'Check your network and service configuration.', account: 'Sign in again or ask your administrator to check access.',
  local: 'Check folder permissions, secure storage and local port restrictions.',
  category: 'Category', feature: 'Feature request', bug: 'Bug', model: 'Model issue', skill: 'Skill request', other: 'Other',
  body: 'Feedback details', request: 'Request ID (optional UUID)', image: 'Optional PNG, up to 2 MiB',
  pick: 'Choose screenshot', remove: 'Remove screenshot', attach: 'Include redacted diagnostics', first: 'Run a check in About first', send: 'Submit feedback', sent: 'Submitted with reference',
  privacy: 'Includes your account, version, OS, architecture and environment. Remove sensitive data from text and screenshots first.',
  saved: 'Diagnostics exported.', cancelled: 'Export cancelled.', invalid: 'Check the request ID and PNG (up to 16 megapixels).',
  error: 'Check permissions and choose a new filename when exporting.', rejected: 'Submission rejected. Check details and permissions.',
  denied: 'Return to your account and check sign-in status.', unconfirmed: 'Delivery uncertain. Check with your administrator before resubmitting.',
}
const categories = ['feature', 'bug', 'model', 'skill', 'other'] as const
const checks = ['portal', 'authorization', 'gateway', 'models', 'search', 'directory', 'storage', 'loopback'] as const

interface Props {
  api: EnterpriseWelcome
  epoch: number
  online: boolean
  feedback: boolean
  close: () => void
}

/** Keep drafts local to this login and allow a report to be reviewed before attaching it.
 * @param props - Active account page and support generation.
 * @returns Account support panel.
 */
export function EnterpriseSupport({ api, epoch, online, feedback, close }: Props) {
  const m = api.id === 'zh-CN' ? zh : en
  const [form, setForm] = useState(feedback)
  const [report, setReport] = useState<DiagnosticReport>()
  const [category, setCategory] = useState<typeof categories[number]>('feature')
  const [body, setBody] = useState('')
  const [request, setRequest] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const [image, setImage] = useState<File>()
  const [attach, setAttach] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [receipt, setReceipt] = useState('')
  const status = report?.checks
  const notice = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (message) notice.current?.scrollIntoView({ block: 'nearest' })
  }, [message])

  async function run(task: 'check' | 'export' | 'submit') {
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      let action: SupportCommand['action']
      if (task === 'submit') {
        let screenshot: string | undefined
        if (image) {
          if (image.size > 2097152 || image.type !== 'image/png') { setMessage(m.invalid); return }
          const bytes = new Uint8Array(await image.arrayBuffer())
          let binary = ''
          for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
          screenshot = btoa(binary)
        }
        action = { category, body, attach, screenshot, ...(request.trim() && { requestId: request.trim() }) }
      } else action = task
      if (task === 'check') { setReport(undefined); setAttach(false) }
      const result: SupportResult = await api.support({ epoch, action })
      if ('report' in result) setReport(result.report)
      else if ('receipt' in result) {
        setReceipt(result.receipt)
        setImage(undefined)
        setBody('')
        setRequest('')
        setAttach(false)
      } else setMessage(result.status === 'failed' ? m.error : m[result.status])
    } catch { setMessage(task === 'submit' ? m.unconfirmed : m.error) }
    finally { setBusy(false) }
  }
  function toggle() {
    setMessage('')
    setForm(!form)
  }
  return <main className="lify-support">
    <header><h1>{form ? m.feedback : api.messages.aboutMenu}</h1>
      <button disabled={busy} onClick={close}>{m.back}</button></header>
    {form ? receipt ? <p role="status">{m.sent} <strong>{receipt}</strong></p> : <>
      <p>{m.privacy}</p>
      <label>{m.category}
        <select value={category} disabled={busy} onChange={(e) => { setCategory(categories[e.currentTarget.selectedIndex] ?? 'other') }}>
          {categories.map(id => <option value={id} key={id}>{m[id]}</option>)}
        </select>
      </label>
      <label>{m.body}
        <textarea required value={body} maxLength={4000} rows={4} disabled={busy} onChange={(e) => { setBody(e.currentTarget.value) }} />
      </label>
      <label>{m.request}
        <input value={request} maxLength={36} disabled={busy} onChange={(e) => { setRequest(e.currentTarget.value) }} /></label>
      {image ? <button disabled={busy} onClick={() => { setImage(undefined) }}>{m.remove} · {image.name}</button>
        : <div className="support-file">
          <button disabled={busy} onClick={() => { picker.current?.click() }}>{m.pick}</button>
          <span>{m.image}</span>
          <input hidden ref={picker} type="file" accept="image/png" disabled={busy} onChange={(e) => { setImage(e.currentTarget.files?.[0]) }} />
        </div>}
      <label className="lify-clear"><input type="checkbox" disabled={busy || !report} checked={attach}
        onChange={(e) => { setAttach(e.currentTarget.checked) }} />{m.attach}{!report && ' · ' + m.first}</label>
      <div className="actions">
        <button className="secondary" disabled={busy} onClick={toggle}>{api.messages.aboutMenu}</button>
        <button className="primary" disabled={busy || !body.trim()} onClick={() => { void run('submit') }}>{m.send}</button>
      </div>
    </> : <>
      <p>{m.note}</p>
      {report && status && <>
        <p>{report.version} · {report.environment} · {report.platform} · {report.arch} ·
          {' '}{new Date(report.checkedAt).toLocaleTimeString(api.id)}</p>
        <dl>{checks.map(id => <div key={id}><dt>{m[id]}</dt><dd data-state={status[id]}>{m[status[id]]}</dd></div>)}</dl>
        {[status.portal, status.gateway, status.search].includes('failed') && <p>{m.network}</p>}
        {(status.authorization !== 'ok' || status.models !== 'ok') && <p>{m.account}</p>}
        {[status.directory, status.storage, status.loopback].includes('failed') && <p>{m.local}</p>}
      </>}
      <div className="actions">
        <button className="primary" disabled={busy} onClick={() => { void run('check') }}>{report ? m.again : m.check}</button>
        {report && <button className="secondary" disabled={busy} onClick={() => { void run('export') }}>{m.save}</button>}
        {online && <button className="secondary" disabled={busy} onClick={toggle}>{m.feedback}</button>}
      </div>
    </>}
    <p role="status" ref={notice}>{busy ? m.busy : message}</p>
  </main>
}
