/**
 * The statistics route of the fake service (see `testing.ts`): what a real
 * OpenCode 2.4.2 service was seen to answer, typed by the client's own types,
 * and computed from what the fake holds. The route is experimental. Uses no
 * test runner's API.
 */
import type {
  SessionMessageAssistant,
  SessionMessageUser,
  SessionStatsInfo,
  SessionStatsModelUsage,
  TokenUsageInfo,
} from "@opencode/client"
import type { FakeReply, FakeSession, FakeSessionState } from "./testing.sessions"

const HTTP_OK = 200
/** What a request that leaves out a side of the range reads as: from the epoch, up to the end of time. */
const OPEN_RANGE = { from: 0, to: Number.MAX_SAFE_INTEGER }

/** The messages the statistics count: a person's prompts and the assistant's steps. */
type Counted = SessionMessageUser | SessionMessageAssistant

function noTokens(): TokenUsageInfo {
  return { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
}

function addTokens(into: TokenUsageInfo, from: TokenUsageInfo): void {
  into.input += from.input
  into.output += from.output
  into.reasoning += from.reasoning
  into.cache.read += from.cache.read
  into.cache.write += from.cache.write
}

/** The messages of the session created in `[from, to)`, those a fork copied from its source, created before the fork itself, left out. */
function countedIn(session: FakeSession, from: number, to: number): Counted[] {
  return session.messages.filter(
    (message): message is Counted =>
      (message.type === "user" || message.type === "assistant") &&
      message.time.created >= from &&
      message.time.created < to &&
      (session.fork === undefined || message.time.created >= session.time.created),
  )
}

function modelKey({ providerID, id, variant }: SessionMessageAssistant["model"]): string {
  return JSON.stringify([providerID, id, variant])
}

/**
 * The statistics of the assistant messages created in the request's `from` (included) up to its
 * `to` (not included), in epoch milliseconds, of every session the fake holds: `steps` is their
 * number, `tokens` and `cost` their sums, a message without `tokens` counting as a step with none,
 * and `models` splits the same by provider, id and variant, in the order they first appear.
 * `sessions` and `subagents` count the sessions with a prompt or a step in the range, by whether
 * they have a parent, and `prompts` the prompts. Not modelled: what compaction used, which no
 * message carries; `activeDays`, `streak` and `activity`, which no tool reads, so they are 0, 0
 * and empty; and `tools`, which is always `{ mode: "none" }`, the only mode the tools ask for.
 */
export function statsReply(state: FakeSessionState, query: Record<string, string>): FakeReply {
  const from = query.from === undefined ? OPEN_RANGE.from : Number(query.from)
  const to = query.to === undefined ? OPEN_RANGE.to : Number(query.to)
  const stats: SessionStatsInfo = {
    range: { from, to },
    sessions: 0,
    subagents: 0,
    prompts: 0,
    steps: 0,
    tokens: noTokens(),
    cost: 0,
    tools: { mode: "none" },
    activeDays: 0,
    streak: 0,
    activity: [],
    models: [],
  }
  const models = new Map<string, SessionStatsModelUsage>()
  for (const session of state.sessions) {
    const counted = countedIn(session, from, to)
    if (counted.length === 0) continue
    if (session.parentID === undefined) stats.sessions += 1
    else stats.subagents += 1
    for (const message of counted) {
      if (message.type === "user") {
        stats.prompts += 1
        continue
      }
      const tokens = message.tokens ?? noTokens()
      const cost = message.cost ?? 0
      const key = modelKey(message.model)
      const usage = models.get(key) ?? { model: { ...message.model }, steps: 0, tokens: noTokens(), cost: 0 }
      models.set(key, usage)
      for (const sums of [stats, usage]) {
        addTokens(sums.tokens, tokens)
        sums.cost += cost
      }
      usage.steps += 1
      stats.steps += 1
    }
  }
  stats.models = [...models.values()]
  return { status: HTTP_OK, body: { data: stats } satisfies { data: SessionStatsInfo } }
}
