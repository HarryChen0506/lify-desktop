/** Order a background child's completion notice after the root's first turn. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-subagent'

export const name = 'subagent-next-turn-notice'
export const inject = ['subagents']

/**
 * Hold the child at its turn boundary until the root finishes its independent reply.
 * @param ctx - Snapshot runtime hosting a single background child.
 */
export function apply(ctx: Context): void {
  ctx.on('agent/turn-stopping', async ({ agent }) => {
    if (agent.session.header.parentSession === undefined) return
    await ctx.subagents.rootOf(agent).whenIdle()
  })
}
