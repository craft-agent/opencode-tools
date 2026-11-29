/**
 * Helpers for tests to give the fake service (see `testing.ts`) sessions with
 * token usage and archived sessions: what the service writes when a step ends
 * and when a person archives a session. Typed by the client's own types; uses
 * no test runner's API.
 */
import type { SessionMessageAssistant } from "@opencode/client"
import { assistantOf, type FakePlayer } from "./testing.play"
import { fakeSession } from "./testing.sessions"

/** What a finished step used: each token part, left out as 0, its cost in US dollars, left out as 0, and the model and agent it ran as, left out as every played assistant message has them. */
export type FakeUsage = {
  input?: number
  output?: number
  reasoning?: number
  cacheRead?: number
  cacheWrite?: number
  cost?: number
  model?: { providerID: string; id: string; variant?: string }
  agent?: string
}

/** Appends a finished assistant message with no content that carries `usage`, at the clock; adds the same tokens and cost to the session's own totals and moves its `updated` to the clock; returns the message. */
export function fakeUsage(service: FakePlayer, sessionID: string, usage: FakeUsage): SessionMessageAssistant {
  const session = fakeSession(service, sessionID)
  const now = service.clock.now
  const tokens = {
    input: usage.input ?? 0,
    output: usage.output ?? 0,
    reasoning: usage.reasoning ?? 0,
    cache: { read: usage.cacheRead ?? 0, write: usage.cacheWrite ?? 0 },
  }
  const cost = usage.cost ?? 0
  const message: SessionMessageAssistant = {
    ...assistantOf(session, now),
    ...(usage.model !== undefined && { model: usage.model }),
    ...(usage.agent !== undefined && { agent: usage.agent }),
    tokens,
    cost,
  }
  message.time.completed = now
  session.messages.push(message)
  session.tokens.input += tokens.input
  session.tokens.output += tokens.output
  session.tokens.reasoning += tokens.reasoning
  session.tokens.cache.read += tokens.cache.read
  session.tokens.cache.write += tokens.cache.write
  session.cost += cost
  session.time.updated = now
  return message
}

/** Archives the session as the service does: its `archived` time and its `updated` at the clock. */
export function fakeArchive(service: FakePlayer, sessionID: string): void {
  const session = fakeSession(service, sessionID)
  session.time.archived = service.clock.now
  session.time.updated = service.clock.now
}
