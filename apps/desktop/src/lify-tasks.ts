/** Serialize voluntary exits with Host admission. Revocation never waits for a choice. */
import type { DesktopHostProcess, DesktopQuitInspection } from './host-process.ts'

/** Hold new requests until the user cancels or the original Host shuts down.
 * @param host - Captured employee Host.
 * @param current - Whether this exact workspace still owns the decision.
 * @param ask - Shows interruption risks, including unavailable inspection.
 * @returns True only when the same owner can proceed with shutdown.
 */
export async function approveInterruption(
  host: Pick<DesktopHostProcess, 'updateTasks' | 'inspectQuit'>,
  current: () => boolean,
  ask: (work?: DesktopQuitInspection) => Promise<boolean>,
) {
  let approved = false
  try {
    let work: DesktopQuitInspection | undefined
    try {
      const active = await host.updateTasks('lock')
      if (!current()) return false
      work = await host.inspectQuit()
      if (active && !work.activeTasks) work = undefined
    } catch {
      work = undefined
    }
    if (!current()) return false
    const idle = work && !work.activeTasks && !work.scheduledTasks
    approved = (idle || await ask(work)) && current()
    return approved
  } finally {
    if (!approved && current()) await host.updateTasks('unlock')
  }
}
