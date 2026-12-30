/** Read employee-visible text through the existing storage reader without starting plugins offline. */
import { Context } from '@deepseek-ai/cordis'
import { JsonlSessionPersistence } from '@deepseek-ai/dsh-session-persistence-jsonl'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { z } from 'zod'

const text = z.object({ type: z.literal('text'), text: z.string() })
const content = z.object({ content: z.array(z.unknown()) })

/**
 * Read only user and assistant text from the selected account. Never expose raw event payloads to IPC.
 * @param home - Account Harness home.
 * @param signal - Aborted on ownership change.
 * @returns Searchable local conversation text.
 */
export async function localHistory(home: string, signal: AbortSignal) {
  const ctx = new Context()
  try {
    const root = join(home, 'sessions')
    const expected = join(await realpath(home), 'sessions')
    if (await realpath(root) !== expected) throw new HarnessError('Invalid history root', 'LIFY_HISTORY_ROOT')
    const reader = new JsonlSessionPersistence(ctx, { root })
    const entries = await reader.list({ signal })
    const conversations: string[] = []
    for (const { header, location } of entries) {
      if (location?.kind !== 'jsonl' || header.origin) continue
      if (!(await realpath(location.path)).startsWith(expected + sep)) throw new HarnessError('Invalid history path', 'LIFY_HISTORY_PATH')
      const { events } = await reader.readStoredLog(location.path, header.id, signal)
      const lines: string[] = []
      for (const event of events) {
        if (event.type !== 'user/message' && event.type !== 'assistant/message') continue
        if (event.type === 'user/message' && event.data.source.kind !== 'user') continue
        const message = event.type === 'assistant/message' ? event.data.message : event.data
        for (const part of content.safeParse(message).data?.content ?? []) {
          const value = text.safeParse(part).data
          if (value) lines.push(value.text)
        }
      }
      if (lines.length) conversations.push(lines.join('\n\n'))
    }
    return conversations
  } finally {
    await ctx.fiber.dispose()
  }
}
