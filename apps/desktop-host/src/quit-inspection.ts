/** Quit-time inspection of interruptible work and armed scheduled reminders for the Electron shell. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-schedule'
import { desktopActiveWork } from './update-tasks.ts'

/** What quitting the Host now would affect. */
export interface DesktopQuitInspection {
  /** Work the shared update-restart check also counts: running agents, queued messages, live jobs. */
  readonly activeTasks: boolean
  /** Armed schedules in loaded sessions or, for employee workspaces, the Host catalog. */
  readonly scheduledTasks: boolean
  /** Enterprise confirmation rows never include prompts, command lines or tool output. */
  readonly tasks?: { kind: 'session' | 'job' | 'schedule'; label: string }[]
}

/**
 * Register the quit inspector on the owning Host context.
 * @param ctx - Booted Desktop profile context; disposal makes the inspector reject.
 * @returns Inspector for work and loaded-session reminders. Detailed employee inspection also
 *   includes Host schedules with new or unloaded destinations.
 */
export function installDesktopQuitInspection(ctx: Context): (details?: boolean) => Promise<DesktopQuitInspection> {
  let stopped = false
  ctx.effect(() => () => { stopped = true })
  return async (details) => {
    if (stopped) throw new Error('desktop quit: Host is stopping')
    const agents = ctx.get('agents')
    const jobs = ctx.get('jobs')
    if (agents === undefined || jobs === undefined) throw new Error('desktop quit: task services are unavailable')
    if (details) {
      const schedule = ctx.get('schedule')
      const reminders = schedule ? await schedule.catalog() : []
      const tasks: NonNullable<DesktopQuitInspection['tasks']> = []
      const live = agents.list()
      for (const agent of live) {
        if (agent.status === 'running' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length) {
          tasks.push({ kind: 'session', label: agent.id.slice(-12) })
        }
      }
      for (const agent of [undefined, ...live]) {
        for (const job of jobs.list(agent?.id)) {
          if (job.status === 'running' || job.status === 'stopping') {
            tasks.push({ kind: 'job', label: job.kind + ' · ' + job.id.slice(-12) })
          }
        }
      }
      const activeTasks = tasks.length > 0 || reminders.some(task => task.executionActive)
      for (const task of reminders) {
        if (task.status === 'active' || task.executionActive) tasks.push({ kind: 'schedule', label: task.title })
      }
      return { activeTasks, scheduledTasks: tasks.some(task => task.kind === 'schedule'), tasks: tasks.map(task => ({
        ...task, label: task.label.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 80),
      })) }
    }
    const liveAgents = agents.list()
    const activeTasks = desktopActiveWork(liveAgents, jobs) !== null
    let scheduledTasks = false
    for (const agent of liveAgents) {
      const activity = await ctx.waterfall('workspace/session-activity', { sessionId: agent.id }, () => Promise.resolve([]))
      if (activity.some(entry => entry.kind === 'schedule')) { scheduledTasks = true; break }
    }
    return { activeTasks, scheduledTasks }
  }
}

/** Send terminal outcomes without session content or job output.
 * @param ctx - Employee Host, owning all event subscriptions.
 * @param report - Main process notification sink.
 */
export function installLifyOutcomes(ctx: Context, report: (success: boolean) => void): void {
  ctx.on('session/event', (_session, event) => {
    if (event.type !== 'turn/end') return
    const kind = event.data.reason.kind
    if (kind === 'completed' || kind === 'error' || kind === 'max-tokens' || kind === 'blocked') report(kind === 'completed')
  })
  const jobs = ctx.get('jobs')
  if (jobs) ctx.effect(() => jobs.events.subscribe({ owners: 'all' }, (event) => {
    if (event.type !== 'settled' || event.awaited) return
    if (event.job.status === 'completed' || event.job.status === 'failed') report(event.job.status === 'completed')
  }))
}
