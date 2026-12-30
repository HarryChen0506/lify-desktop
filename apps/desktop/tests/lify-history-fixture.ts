/** A keyless conversation stored with the shipped persistence implementation. */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq, type SessionEventMap } from '@deepseek-ai/dsh-session'
import { JsonlSessionPersistence } from '@deepseek-ai/dsh-session-persistence-jsonl'
import { join } from 'node:path'

/**
 * Seed the verified employee's private test home.
 * @param home - Disposable Harness directory.
 */
export async function conversation(home: string) {
  const ctx = new Context()
  try {
    const backend = new JsonlSessionPersistence(ctx, { root: join(home, 'sessions') })
    const writer = await backend.create({
      id: SessionId('example'), version: SESSION_FORMAT_VERSION, createdAt: 1, isSeeded: false, delegationDepth: 0,
    })
    try {
      await writer.append([
        { type: 'turn/start', seq: SessionSeq(0), time: 1, data: { turn: 1 } },
        { type: 'step/start', seq: SessionSeq(1), time: 2, data: { turn: 1, step: 1 } },
        { type: 'user/message', seq: SessionSeq(2), time: 3, surfaceOp: 'append', data: {
          id: brandString<SessionEventMap['user/message']['id']>('question'), role: 'user', source: { kind: 'user' },
          content: [{ type: 'text', text: 'Mock employee A' }],
        } },
      ])
    } finally {
      await writer.close()
    }
  } finally {
    await ctx.fiber.dispose()
  }
}
