/** Read-only enterprise model settings for the current employee. */
import { useState } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconDataOutlineMedium,
  IconDatabaseOutlineRegular, IconGlobeOutlineRegular, IconLayersOutlineRegular, IconSearchOutlineRegular, Input, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEmployee, type EmployeeBridge, type EmployeeCatalog } from './Employee.tsx'
import css from './Employee.module.css'
import styles from './EmployeeModels.module.css'

type Props = PropsLocale<'settings.account'> & InjectFace<{ bridge: EmployeeBridge }>

/**
 * @param props - Navigation icon size.
 * @returns The standard models glyph.
 */
export function EmployeeModelsIcon({ size }: PropsRuntime<'settings.section.icon'>) {
  return <IconDataOutlineMedium size={size} />
}

/**
 * @param props - Employee bridge and localized labels.
 * @returns Read-only models grouped by provider in first-appearance order.
 */
export function EmployeeModels({ bridge, t }: Props) {
  const { catalog, busy, error, run } = useEmployee(bridge, 'models')
  return <section className={css.section} aria-busy={busy}>
    <header>
      <h2 className={styles.title}>{t('models')}</h2>
      <div className={styles.note}>{t('managedModels')}</div>
      {'dshOffline' in globalThis && <div role="status">{t('cachedModels')}</div>}
    </header>
    {error && <div className={css.row} role="alert">{t('modelsFailed')}
      <Button variant="outline" disabled={busy} onClick={() => { void run('models') }}>{t('platformRetry')}</Button>
    </div>}
    {!error && !catalog && <div role="status">{t('loading')}</div>}
    {catalog?.models.length === 0 && <div role="status">{t('noModels')}</div>}
    {catalog && catalog.models.length > 0 && <ProviderList catalog={catalog} t={t} />}
  </section>
}

type Labels = PropsLocale<'settings.account'>

function ProviderList({ catalog, t }: Labels & { catalog: EmployeeCatalog }) {
  const { models, defaultModel } = catalog
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState(() => {
    const initial = models.find(model => model.id === defaultModel) ?? models[0]
    return new Set([initial?.providerName])
  })
  const [searchCollapsed, setSearchCollapsed] = useState(() => new Set<string | undefined>())
  const term = query.trim().toLowerCase()
  const providerLabel = (name: string | undefined) => name ?? t('unnamedProvider')
  const matches = term ? models.filter(model => [model.name, model.id, providerLabel(model.providerName)]
    .some(value => value.toLowerCase().includes(term))) : models
  const groups = Map.groupBy(matches, model => model.providerName)
  const open = (name: string | undefined) => term ? !searchCollapsed.has(name) : expanded.has(name)
  const allOpen = [...groups.keys()].every(open)
  const toggle = (names: Iterable<string | undefined>, show: boolean) => {
    // Normal browsing tracks open groups. Search starts fully expanded and tracks only collapsed matches.
    const next = new Set(term ? searchCollapsed : expanded)
    for (const name of names) {
      if (term ? !show : show) next.add(name)
      else next.delete(name)
    }
    if (term) setSearchCollapsed(next)
    else setExpanded(next)
  }
  return <>
    <div className={styles.toolbar}>
      <Input type="search" icon={<IconSearchOutlineRegular size={16} />} className={styles.search as string}
        value={query} aria-label={t('searchModels')} placeholder={t('searchModels')}
        onChange={event => { setQuery(event.target.value); setSearchCollapsed(new Set()) }} />
      {groups.size > 1 && <Button size="sm" variant="ghost" onClick={() => { toggle(groups.keys(), !allOpen) }}>
        {t(allOpen ? 'collapseModels' : 'expandModels')}
      </Button>}
    </div>
    {groups.size === 0 && <div className={styles.note} role="status">{t('noMatchingModels')}</div>}
    {Array.from(groups, ([provider, items]) => (
      <div className={styles.group} key={provider ?? ''}>
        <h3 className={styles.heading}>
          <button type="button" className={styles.provider} aria-expanded={open(provider)}
            onClick={() => { toggle([provider], !open(provider)) }}>
            <IconLayersOutlineRegular size={18} />
            <span className={styles.providerName}>{providerLabel(provider)}</span>
            <Tag tone="neutral">{items.length}</Tag>
            {open(provider) ? <IconChevronDownOutlineRegular size={16} /> : <IconChevronRightOutlineRegular size={16} />}
          </button>
        </h3>
        {open(provider) && items.map(model => (
          <ModelParameters key={model.id} model={model} isDefault={model.id === defaultModel} t={t} />
        ))}
      </div>
    ))}
  </>
}

function ModelParameters({ model, isDefault, t }: Labels & { model: EmployeeCatalog['models'][number]; isDefault: boolean }) {
  const capability = (value: boolean | undefined) => {
    if (value === undefined) return t('unspecified')
    return t(value ? 'supported' : 'unsupported')
  }
  const tokens = (value: number | undefined) => value === undefined ? t('unspecified') : `${value.toLocaleString()} ${t('tokens')}`
  return (
    <article className={styles.model} aria-label={model.name}>
      <div className={css.row}>
        <h4 className={styles.name}>{model.name}
          {isDefault && <Tag tone="info">{t('modelDefault')}</Tag>}
        </h4>
        <span className={styles.source}>
          {model.source === 'internal' ? <IconDatabaseOutlineRegular size={14} /> : <IconGlobeOutlineRegular size={14} />}
          {t(model.source)}
        </span>
      </div>
      <dl className={styles.parameters}>
        <div><dt>{t('contextWindow')}</dt><dd>{tokens(model.contextWindow)}</dd></div>
        <div><dt>{t('maxOutput')}</dt><dd>{tokens(model.maxOutputTokens)}</dd></div>
        <div><dt>{t('reasoningLevels')}</dt><dd>{model.reasoning?.levels.map(level => (
          <span key={level} className={styles.level}>{t(level)}{level === model.reasoning?.defaultEffort && ` (${t('defaultEffort')})`}</span>
        )) ?? t('unspecified')}</dd></div>
        <div><dt>{t('imageInput')}</dt><dd>{capability(model.supportsImages)}</dd></div>
        <div><dt>{t('tools')}</dt><dd>{capability(model.supportsTools)}</dd></div>
        <div><dt>{t('modelId')}</dt><dd>{model.id}</dd></div>
      </dl>
    </article>
  )
}
