// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EmployeeModels } from '../src/client/EmployeeModels.tsx'
import type { EmployeeBridge } from '../src/client/Employee.tsx'
import { en, type AccountKey } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('shows the offline catalog and removes prior results when a focus refresh loses access', async () => {
  vi.stubGlobal('dshOffline', {})
  const bridge = vi.fn<EmployeeBridge>()
    .mockResolvedValueOnce({ catalog: { defaultModel: null, models: [
      { id: 'cloud', name: 'Cloud', source: 'external', contextWindow: 10000 },
    ] } })
    .mockResolvedValueOnce({ error: 'denied' })
    .mockResolvedValueOnce({ catalog: { defaultModel: null, models: [] } })
  render(<EmployeeModels bridge={bridge} t={key => key in en ? en[key as AccountKey] : key} />)
  expect(screen.getByText(en.cachedModels)).toBeTruthy()
  await screen.findByRole('article', { name: 'Cloud' })
  fireEvent.focus(window)
  await screen.findByRole('alert')
  expect(screen.queryByRole('article')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.platformRetry }))
  await screen.findByText(en.noModels)
  expect(bridge.mock.calls).toEqual([['models'], ['models'], ['models']])
})

it('opens the default provider even when listed last and keeps search toggles separate', async () => {
  const bridge: EmployeeBridge = async () => ({ catalog: { defaultModel: 'local', models: [
    { id: 'cloud', name: 'Cloud', source: 'external', contextWindow: 10000 },
    { id: 'local', name: 'Local', providerName: 'Studio', source: 'internal', contextWindow: 20000 },
  ] } })
  render(<EmployeeModels bridge={bridge} t={key => key in en ? en[key as AccountKey] : key} />)
  await screen.findByRole('article', { name: 'Local' })
  expect(screen.queryByRole('article', { name: 'Cloud' })).toBeNull()
  const search = screen.getByRole('searchbox')
  fireEvent.change(search, { target: { value: '  STUDIO  ' } })
  fireEvent.click(screen.getByRole('button', { name: /^Studio\s*1$/ }))
  expect(screen.queryByRole('article')).toBeNull()
  fireEvent.change(search, { target: { value: '' } })
  expect(screen.getByRole('article', { name: 'Local' })).toBeTruthy()
  expect(screen.queryByRole('article', { name: 'Cloud' })).toBeNull()
})
