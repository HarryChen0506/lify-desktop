/** Exercise interruption decisions without desktop or Portal credentials. */
import { expect, it, vi } from 'vitest'
import { approveInterruption } from '../src/lify-tasks.ts'

function host(activeTasks = false, scheduledTasks = false) {
  return {
    inspectQuit: vi.fn(async () => ({ activeTasks, scheduledTasks })),
    updateTasks: vi.fn(async (_action: 'lock' | 'unlock' | 'inspect') => activeTasks ? 'session' as const : null),
  }
}

it('keeps idle admission locked for shutdown without prompting', async () => {
  const service = host()
  const ask = vi.fn()
  expect(await approveInterruption(service, () => true, ask)).toBe(true)
  expect(ask).not.toHaveBeenCalled()
  expect(service.updateTasks.mock.calls).toEqual([['lock']])
})

it.each([[true, false], [false, true], [true, true]])('unlocks after cancelling active=%s scheduled=%s', async (active, scheduled) => {
  const service = host(active, scheduled)
  const ask = vi.fn(async () => false)
  expect(await approveInterruption(service, () => true, ask)).toBe(false)
  expect(ask).toHaveBeenCalledWith({ activeTasks: active, scheduledTasks: scheduled })
  expect(service.updateTasks.mock.calls).toEqual([['lock'], ['unlock']])
})

it('requires explicit approval for unknown work and surfaces failed recovery', async () => {
  const service = host()
  service.inspectQuit.mockRejectedValue(new Error('timeout'))
  const ask = vi.fn(async () => false)
  service.updateTasks.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('unlock failed'))
  await expect(approveInterruption(service, () => true, ask)).rejects.toThrow('unlock failed')
  expect(ask).toHaveBeenCalledWith(undefined)
})

it('ignores an old dialog result after account revocation without unlocking its Host', async () => {
  const service = host(true)
  let current = true
  expect(await approveInterruption(service, () => current, async () => {
    current = false
    return true
  })).toBe(false)
  expect(service.updateTasks.mock.calls).toEqual([['lock']])
})
