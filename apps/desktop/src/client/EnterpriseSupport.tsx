/// <reference lib="esnext.typedarrays" />
/** Account-window diagnostics and employee feedback. Feedback collects a diagnostic report before it can be submitted. */
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Tooltip.tsx'
import { ICON_ARTWORK, ICON_MEDIUM_STROKE } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/artwork.ts'
import type { EnterpriseWelcome } from '../welcome-api.ts'
import { feedbackMediaLimits, feedbackMediaType, feedbackProtocol, type DiagnosticReport, type SupportCommand, type SupportResult } from '../lify-support-api.ts'

const zh = {
  feedback: '意见反馈', back: '关闭', check: '检查连接', again: '重新检查', save: '导出诊断',
  checking: '正在检查连接…', sending: '正在提交反馈…', exporting: '正在导出…',
  checkTitle: '连接诊断', checkIntro: '遇到登录、模型或网络问题时，可以先检查连接。',
  checkHelp: '检查服务和本机状态。报告不含员工身份、对话、文件路径或凭证。',
  report: '查看诊断结果', reportReady: '检查完成', reportIssues: '有项目需要确认',
  connectionFeedback: '反馈连接问题', connectionHelp: '问题还没解决？描述遇到的情况，也可以带上刚生成的报告。',
  portal: '企业门户', authorization: '登录授权', gateway: '模型网关', models: '可用模型', search: '内网搜索',
  storage: '系统安全存储', directory: '数据目录读写', loopback: '本机回环监听',
  ok: '正常', failed: '检查失败', missing: '未配置', offline: '需在线登录',
  network: '请检查企业网络和服务配置。', account: '请重新登录，或联系管理员检查权限。',
  local: '请检查目录权限、系统安全存储和本机端口限制。',
  category: '反馈类型', feature: '功能建议', bug: '软件缺陷', model: '模型问题', skill: '技能需求', other: '其他',
  body: '反馈内容', featureHint: '你希望增加或改进什么？它会帮助你完成什么任务？',
  bugHint: '你在做什么时遇到了问题？实际发生了什么？', modelHint: '使用了哪个模型？你期望和实际得到的结果是什么？',
  skillHint: '你想用技能完成什么任务？可以举个例子。', otherHint: '请描述你想反馈的情况。',
  optional: '可选', files: '图片或视频', pick: '添加附件', drop: '点击添加或拖入图片或视频',
  fileLimit: '最多 5 个文件，合计不超过 50 MiB', remove: '移除', fileInvalid: '请选择图片或视频文件',
  fileEmpty: '文件为空，请重新选择', fileCount: '一次最多添加 5 个文件',
  fileTooBig: '附件合计超过 50 MiB，请移除文件、缩小图片或剪短录屏', fileRead: '无法读取附件，请移除后重新添加',
  included: '诊断报告将随反馈发送，不含对话、文件路径或凭证。',
  send: '提交反馈', sent: '反馈已提交，编号为',
  restart: '反馈窗口和桌面程序版本不一致。请复制反馈内容，完全退出并重新打开 Lify 后再提交。',
  privacy: '反馈会关联你的企业账号和客户端版本。请遮盖正文和附件中的敏感信息。',
  saved: '已导出诊断。', cancelled: '已取消导出。', invalid: '请检查反馈内容和附件后重试。',
  error: '检查未完成，请重试。', exportError: '导出失败，请选择有写入权限的目录和新文件名。',
  submitError: '提交失败，请检查企业网络后重试。', rejected: '提交被拒绝，请检查内容和账号权限。',
  denied: '当前操作不可用，请检查登录状态。', unconfirmed: '无法确认是否已提交，请先向管理员核实，避免重复提交。',
}
const en: typeof zh = {
  feedback: 'Feedback', back: 'Close', check: 'Check connection', again: 'Check again', save: 'Export diagnostics',
  checking: 'Checking connection…', sending: 'Submitting feedback…', exporting: 'Exporting…',
  checkTitle: 'Connection diagnostics', checkIntro: 'Run a check if you have trouble signing in, connecting or using a model.',
  checkHelp: 'Checks services and local access. Reports exclude identity, messages, paths and credentials.',
  report: 'View diagnostic results', reportReady: 'Check complete', reportIssues: 'Needs attention',
  connectionFeedback: 'Report a connection issue', connectionHelp: 'Still having trouble? Describe what happened and optionally include the report.',
  portal: 'Company portal', authorization: 'Sign-in access', gateway: 'Model gateway', models: 'Available models', search: 'Internal search',
  storage: 'Secure storage', directory: 'Data folder access', loopback: 'Local callback listener',
  ok: 'Ready', failed: 'Check failed', missing: 'Not configured', offline: 'Sign in online',
  network: 'Check your network and service configuration.', account: 'Sign in again or ask your administrator to check access.',
  local: 'Check folder permissions, secure storage and local port restrictions.',
  category: 'Category', feature: 'Feature request', bug: 'Bug', model: 'Model issue', skill: 'Skill request', other: 'Other',
  body: 'Feedback details', featureHint: 'What would you like to change? What would it help you do?',
  bugHint: 'What were you trying to do? What happened?', modelHint: 'Which model did you use? What did you expect, and what happened?',
  skillHint: 'What should the skill help you do? An example would help.', otherHint: 'Tell us what you’d like to share.',
  optional: 'Optional', files: 'Images or videos', pick: 'Add attachments', drop: 'Choose or drop images or videos',
  fileLimit: 'Up to 5 files, 50 MiB total', remove: 'Remove', fileInvalid: 'Choose image or video files',
  fileEmpty: 'This file is empty. Choose another file.', fileCount: 'You can add up to 5 files',
  fileTooBig: 'The attachments exceed 50 MiB. Remove a file, resize an image or trim a recording.',
  fileRead: 'Could not read an attachment. Remove it and add it again.',
  included: 'The diagnostic report goes with your feedback. It excludes messages, file paths and credentials.',
  send: 'Submit feedback', sent: 'Submitted with reference',
  restart: 'The feedback window and app are running different versions. Copy your feedback, then quit and reopen Lify to submit it.',
  privacy: 'Feedback includes your work account and app version. Remove sensitive details from the text and attachment.',
  saved: 'Diagnostics exported.', cancelled: 'Export cancelled.', invalid: 'Check your feedback and attachment, then try again.',
  error: 'Could not complete the check. Try again.', exportError: 'Choose a writable folder and a new filename.',
  submitError: 'Could not submit feedback. Check your company network and try again.',
  rejected: 'Submission rejected. Check details and permissions.', denied: 'Check your sign-in status.',
  unconfirmed: 'Delivery uncertain. Check with your administrator before resubmitting.',
}
const categories = ['feature', 'bug', 'model', 'skill', 'other'] as const
const removeIcon = { __html: ICON_ARTWORK['close-outline'].svg(ICON_MEDIUM_STROKE) }
const checks = ['portal', 'authorization', 'gateway', 'models', 'search', 'directory', 'storage', 'loopback'] as const

type CheckResult = Extract<SupportResult, { report: DiagnosticReport }>

interface Props {
  api: EnterpriseWelcome
  epoch: number
  online: boolean
  feedback: boolean
  close: () => void
}

function CheckResults({ report, m, locale }: { report: DiagnosticReport; m: typeof zh; locale: string }) {
  const status = report.checks
  return <div className="support-results">
    <p>{report.version} · {report.environment} · {report.platform} · {report.arch} ·
      {' '}{new Date(report.checkedAt).toLocaleTimeString(locale)}</p>
    <dl>{checks.map(id => <div key={id}><dt>{m[id]}</dt><dd data-state={status[id]}>{m[status[id]]}</dd></div>)}</dl>
    {[status.portal, status.gateway, status.search].includes('failed') && <p>{m.network}</p>}
    {(status.authorization !== 'ok' || status.models !== 'ok') && <p>{m.account}</p>}
    {[status.directory, status.storage, status.loopback].includes('failed') && <p>{m.local}</p>}
  </div>
}

/** Keep drafts local to this login and let employees review the report before submitting.
 * @param props - Active account page and support generation.
 * @returns Account support panel.
 */
export function EnterpriseSupport({ api, epoch, online, feedback, close }: Props) {
  const m = api.id === 'zh-CN' ? zh : en
  const [form, setForm] = useState(feedback)
  const [checkResult, setCheckResult] = useState<CheckResult>()
  const report = checkResult?.report
  const requiresRestart = !!checkResult && checkResult.feedbackProtocol !== feedbackProtocol
  const [category, setCategory] = useState<typeof categories[number]>('feature')
  const [body, setBody] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [fileError, setFileError] = useState('')
  const [busy, setBusy] = useState<'check' | 'export' | 'submit'>()
  const inFlight = useRef(false)
  const [noticeText, setNoticeText] = useState<{ task: NonNullable<typeof busy>; text: string; error: boolean }>()
  const [receipt, setReceipt] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const description = useRef<HTMLTextAreaElement>(null)
  const notice = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (noticeText?.task === 'submit' || receipt) notice.current?.scrollIntoView({ block: 'nearest' })
  }, [noticeText, receipt])
  useEffect(() => {
    if (form) description.current?.focus()
  }, [form])

  function choose(selection: FileList | null) {
    if (busy === 'submit' || !selection?.length) return
    const next = [...files, ...selection]
    if (next.length > feedbackMediaLimits.count) { setFileError(m.fileCount); return }
    if (next.some(file => !feedbackMediaType.safeParse(file.type || 'application/octet-stream').success)) {
      setFileError(m.fileInvalid)
      return
    }
    if (next.some(file => !file.size)) { setFileError(m.fileEmpty); return }
    if (next.reduce((bytes, file) => bytes + file.size, 0) > feedbackMediaLimits.total) { setFileError(m.fileTooBig); return }
    setFiles(next)
    setFileError('')
  }

  async function run(task: NonNullable<typeof busy>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(task)
    setNoticeText(undefined)
    const setMessage = (text: string, error = true) => { setNoticeText({ task, text, error }) }
    let refreshedReport: CheckResult | undefined
    try {
      let action: SupportCommand['action'] = task === 'export' ? 'export' : 'check'
      if (task === 'submit') {
        const media: NonNullable<Exclude<SupportCommand['action'], string>['media']> = []
        setFileError('')
        for (const file of files) {
          let bytes: Uint8Array
          try { bytes = new Uint8Array(await file.arrayBuffer()) }
          catch { setFileError(`${file.name} · ${m.fileRead}`); return }
          media.push({ name: file.name.replace(/[/\\\p{Cc}]/gu, '_').slice(0, 255).toWellFormed(),
            type: file.type || 'application/octet-stream', base64: bytes.toBase64() })
        }
        action = { category, body, ...(media.length && { media }) }
      }
      const result: SupportResult = await api.support({ epoch, action })
      if ('report' in result) refreshedReport = result
      else if ('receipt' in result) setReceipt(result.receipt)
      else if (result.status === 'failed') {
        if (task === 'submit') setMessage(m.submitError)
        else setMessage(task === 'export' ? m.exportError : m.error)
      } else setMessage(m[result.status], result.status !== 'saved' && result.status !== 'cancelled')
    } catch {
      if (task === 'submit') setMessage(m.unconfirmed)
      else setMessage(task === 'export' ? m.exportError : m.error)
    } finally {
      if (task === 'check') setCheckResult(refreshedReport)
      inFlight.current = false
      setBusy(undefined)
    }
  }

  const startCheck = useEffectEvent(() => { if (!report) void run('check') })
  useEffect(() => { if (form) startCheck() }, [form])
  useEffect(() => { if (receipt) notice.current?.focus() }, [receipt])

  const needsAttention = report && checks.some(id => report.checks[id] !== 'ok' &&
    !(id === 'search' && report.checks[id] === 'missing'))
  const reportLabel = needsAttention ? m.reportIssues : m.reportReady
  const submitting = busy === 'submit'
  const ready = online && !!report && !!body.trim() && !busy && !requiresRestart
  const check = <button type="button" className="secondary" disabled={!!busy} onClick={() => { void run('check') }}>
    {(busy === 'check' && m.checking) || (report ? m.again : m.check)}</button>
  const save = <button type="button" className="secondary" disabled={!!busy} onClick={() => { void run('export') }}>
    {busy === 'export' ? m.exporting : m.save}</button>
  return <main className="lify-support">
    <header><h1>{form ? m.feedback : api.messages.aboutMenu}</h1>
      {form ? !receipt && <div className="actions support-submit"><button type="submit" form="support-form"
        className="primary" disabled={!ready}>{submitting ? m.sending : m.send}</button></div> :
        <button type="button" className="support-close" disabled={!!busy} onClick={close}>{m.back}</button>}
    </header>
    <div className="support-content">
      {form ? receipt ? <div className="support-card support-receipt">
        <p role="status" tabIndex={-1} ref={notice}>{m.sent} <strong>{receipt}</strong></p>
      </div> : <form id="support-form" onSubmit={(event) => { event.preventDefault(); if (ready) void run('submit') }}>
        {requiresRestart && <p role="alert">{m.restart}</p>}
        {noticeText?.task === 'submit' && <p role="alert" ref={notice}>{noticeText.text}</p>}
        <label>{m.category}
          <select value={category} disabled={submitting} onChange={(event) => { setCategory(categories[event.currentTarget.selectedIndex] ?? 'other') }}>
            {categories.map(id => <option value={id} key={id}>{m[id]}</option>)}
          </select>
        </label>
        <label>{m.body}
          <textarea ref={description} required value={body} maxLength={4000} rows={4} disabled={submitting}
            placeholder={m[`${category}Hint`]} onChange={(event) => { setBody(event.currentTarget.value) }} />
        </label>
        <section className="support-field" aria-labelledby="support-file-label">
          <h2 id="support-file-label">{m.files}<span>{m.optional}</span></h2>
          <div className="support-file" onDragOver={(event) => {
            event.preventDefault()
            event.dataTransfer.dropEffect = submitting ? 'none' : 'copy'
          }} onDrop={(event) => { event.preventDefault(); choose(event.dataTransfer.files) }}>
            {files.length > 0 && <ul className="support-file-list">
              {files.map((file, index) => <li className="support-file-selected" key={`${file.name}:${file.lastModified}:${index}`}>
                <div className="support-file-info"><strong title={file.name}>{file.name}</strong>
                  <small>{formatFileSize(file.size, api.id)}</small></div>
                <Tooltip label={m.remove} side="top" portal disabled={submitting}>
                  <button type="button" className="support-remove" disabled={submitting}
                    aria-label={`${m.remove} ${file.name}`} onClick={() => {
                      setFiles(files.filter((_, item) => index !== item)); setFileError('')
                    }}><span aria-hidden="true" dangerouslySetInnerHTML={removeIcon} /></button>
                </Tooltip>
              </li>)}
            </ul>}
            <button type="button" className="support-drop" disabled={submitting || files.length === feedbackMediaLimits.count}
              aria-label={m.pick} aria-describedby="support-file-limit" onClick={() => { picker.current?.click() }}>
              <span className="support-add" aria-hidden="true">+</span>
              <span><strong>{m.drop}</strong><small id="support-file-limit">{m.fileLimit}</small></span>
            </button>
            <input hidden ref={picker} type="file" accept="image/*,video/*" multiple disabled={submitting} onChange={(event) => {
              choose(event.currentTarget.files)
              event.currentTarget.value = ''
            }} />
          </div>
          {fileError && <p role="alert">{fileError}</p>}
        </section>
        <section className="support-card" aria-labelledby="support-diagnostics-label">
          <div className="support-diagnostics-header">
            <h2 id="support-diagnostics-label">{m.checkTitle}</h2>
            <span role="status" className="support-diagnostics-status"
              data-error={noticeText?.task === 'check' || (busy !== 'check' && !!report && Object.values(report.checks).includes('failed')) || undefined}
              data-attention={(busy !== 'check' && needsAttention) || undefined}>
              {(busy === 'check' && m.checking) || (report && reportLabel) ||
              (noticeText?.task === 'check' ? noticeText.text : m.checking)}
            </span>
          </div>
          <p>{m.included}</p>
          {report && <details><summary>{m.report}</summary>
            <CheckResults report={report} m={m} locale={api.id} />
            <div className="actions support-actions">{check}</div>
          </details>}
          {!report && noticeText?.task === 'check' && <div className="actions support-actions">{check}</div>}
        </section>
        <p className="support-privacy">{m.privacy}</p>
      </form> : <>
        <section className="support-card">
          <h2>{m.checkTitle}</h2><p>{report ? reportLabel : m.checkIntro}</p><p>{m.checkHelp}</p>
          {report && <CheckResults report={report} m={m} locale={api.id} />}
          <div className="actions support-actions">{check}{report && save}</div>
          {noticeText && <p role={noticeText.error ? 'alert' : 'status'} ref={notice}>{noticeText.text}</p>}
        </section>
        {online && <section className="support-card">
          <p>{m.connectionHelp}</p>
          <div className="actions support-actions"><button type="button" className="primary" disabled={!!busy} onClick={() => {
            setNoticeText(undefined); setCategory('bug'); setForm(true)
          }}>{m.connectionFeedback}</button></div>
        </section>}
      </>}
    </div>
  </main>
}

function formatFileSize(bytes: number, locale: string) {
  const size = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  if (bytes >= 1024 * 1024) return size.format(bytes / (1024 * 1024)) + ' MiB'
  return size.format(bytes / 1024) + ' KiB'
}
