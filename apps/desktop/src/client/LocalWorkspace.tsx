/** Offline window. Browser storage belongs to this employee's partition. */
import { useEffect, useState } from 'react'
import type { LocalWorkspace } from '../welcome-api.ts'

const zh = {
  title: '本地工作区', history: '本地会话', search: '搜索会话内容', empty: '没有匹配的本地会话',
  draft: '本地草稿', hint: '草稿仅保存在此设备，联网后可复制到对话。', large: '放大文本',
  failed: '无法读取本地会话，请重新连接。', saveFailed: '无法保存草稿，请复制内容后重试。', loading: '正在读取本地会话…',
}
const en: Record<keyof typeof zh, string> = {
  title: 'Local workspace', history: 'Local conversations', search: 'Search conversations', empty: 'No matching conversations',
  draft: 'Local draft', hint: 'Saved on this device. Copy into a conversation when online.', large: 'Larger text',
  failed: 'Could not read local conversations. Reconnect to try again.', saveFailed: 'Could not save. Copy your text and retry.',
  loading: 'Loading conversations…',
}

/**
 * Show locally retained text and a draft without access to the Host transport.
 * @param props.api - Restricted reader for this window.
 * @returns Searchable offline workspace.
 */
export function LocalPage({ api }: { api: LocalWorkspace }) {
  const m = api.id === 'zh-CN' ? zh : en
  const [history, setHistory] = useState<string[]>()
  const [error, setError] = useState(false)
  const [search, setSearch] = useState('')
  const [index, setIndex] = useState(0)
  const [draft, setDraft] = useState(() => localStorage.getItem('localDraft') ?? '')
  const [large, setLarge] = useState(() => localStorage.getItem('large') === 'true')
  const [unsaved, setUnsaved] = useState(false)
  useEffect(() => {
    document.title = m.title
    document.documentElement.lang = api.id
    void api.history().then(setHistory, () => { setError(true) })
    const sync = (event: StorageEvent) => {
      if (event.key === 'localDraft') setDraft(event.newValue ?? '')
      if (event.key === 'large') setLarge(event.newValue === 'true')
    }
    window.addEventListener('storage', sync)
    return () => { window.removeEventListener('storage', sync) }
  }, [api, m])
  const rows = history?.filter(item => item.toLowerCase().includes(search.toLowerCase()))
  return <main className={large ? 'lify-local large' : 'lify-local'}>
    <aside>
      <h1>{m.title}</h1>
      <input type="search" aria-label={m.search} placeholder={m.search} value={search}
        onChange={(event) => { setSearch(event.target.value); setIndex(0) }} />
      {error ? <p role="alert">{m.failed}</p> : !rows ? <p>{m.loading}</p> : !rows.length ? <p>{m.empty}</p>
        : rows.map((item, i) => <button key={i} aria-pressed={i === index} onClick={() => { setIndex(i) }}>{item.slice(0, 80)}</button>)}
    </aside>
    <article>
      <h2>{m.draft}</h2>
      <textarea aria-label={m.draft} placeholder={m.hint} value={draft} onChange={(event) => {
        const value = event.target.value
        setDraft(value)
        try {
          localStorage.setItem('localDraft', value)
          setUnsaved(false)
        } catch {
          setUnsaved(true)
        }
      }} />
      {unsaved && <p role="alert">{m.saveFailed}</p>}
      <label><input type="checkbox" checked={large} onChange={() => {
        localStorage.setItem('large', String(!large))
        setLarge(!large)
      }} />{m.large}</label>
      {rows?.[index] && <><h2>{m.history}</h2><p>{rows[index]}</p></>}
    </article>
  </main>
}
