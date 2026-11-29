import { z } from "zod"
import { read, sessionEntryOf, sessionRow, type SessionEntry } from "./reply"

/** A count or an amount a result gives: finite and not negative. */
const amount = z.number().finite().nonnegative()

const tokens = z.looseObject({
  input: amount,
  output: amount,
  reasoning: amount,
  cache: z.looseObject({ read: amount, write: amount }),
})

const historyRow = sessionRow.extend({
  cost: amount,
  tokens,
  time: sessionRow.shape.time.extend({ archived: z.number().optional() }),
})

const cursor = z.looseObject({ cursor: z.looseObject({ next: z.string().nullish() }) })

const row = z.looseObject({ type: z.string() })
const modelRef = z.looseObject({ id: z.string().min(1), providerID: z.string().min(1), variant: z.string().optional() })
const assistantRow = z.looseObject({
  time: z.looseObject({ created: z.number(), completed: z.number().optional() }),
  agent: z.string(),
  model: modelRef,
  tokens: tokens.optional(),
  cost: amount.optional(),
})

const statisticsRow = z.looseObject({
  sessions: amount,
  subagents: amount,
  steps: amount,
  tokens,
  cost: amount,
  models: z.array(z.looseObject({ model: modelRef, steps: amount, tokens, cost: amount })),
})

/** Token counts as a result gives them: five parts that do not overlap. */
export type TokenCounts = { input: number; output: number; reasoning: number; cache_read: number; cache_write: number }

/** A session with what the history reads of it beside what every tool reads. */
export type HistorySession = SessionEntry & {
  /** What the session used over its whole life. */
  tokens: TokenCounts
  /** What the service says the session cost over its whole life, in US dollars; 0 where the provider reports none. */
  cost: number
  /** When it was archived, absent for one that is not. */
  archived?: number
}

/** What an assistant message says of its usage; its content is not read. */
export type UsageMessage = {
  created: number
  /** When the message ended, absent while it is still written. */
  completed?: number
  agent: string
  model: { providerID: string; id: string; variant?: string }
  /** Absent while the message is still written, and for ever on one that ended without usage, as a step its provider refused. */
  tokens?: TokenCounts
  /** In US dollars; absent with `tokens`, and where the service wrote none. */
  cost?: number
}

/** What the service's statistics add up for a range or for one model: the assistant messages (steps), their tokens and the cost the service wrote. */
export type UsageSums = { steps: number; tokens: TokenCounts; cost: number }

/** What the service's statistics say of a range, and nothing else of its reply. */
export type Statistics = UsageSums & {
  /** The top-level sessions that had a user or an assistant message in the range. */
  sessions: number
  /** The same for the sessions with a parent. */
  subagents: number
  /** The same sums by model and variant, a model once for each variant it ran as. */
  models: (UsageSums & { model: UsageMessage["model"] })[]
}

function countsOf(value: z.output<typeof tokens>): TokenCounts {
  return {
    input: value.input,
    output: value.output,
    reasoning: value.reasoning,
    cache_read: value.cache.read,
    cache_write: value.cache.write,
  }
}

function historyEntryOf(value: z.output<typeof historyRow>): HistorySession {
  return {
    ...sessionEntryOf(value),
    tokens: countsOf(value.tokens),
    cost: value.cost,
    ...(value.time.archived !== undefined && { archived: value.time.archived }),
  }
}

function nextOf(page: z.output<typeof cursor>): { next?: string } {
  const next = page.cursor.next
  return next ? { next } : {}
}

function modelOf(model: z.output<typeof modelRef>): UsageMessage["model"] {
  return {
    providerID: model.providerID,
    id: model.id,
    ...(model.variant !== undefined && { variant: model.variant }),
  }
}

function usageOf(value: z.output<typeof assistantRow>): UsageMessage {
  const { tokens: counts, cost } = value
  return {
    created: value.time.created,
    ...(value.time.completed !== undefined && { completed: value.time.completed }),
    agent: value.agent,
    model: modelOf(value.model),
    ...(counts !== undefined && { tokens: countsOf(counts) }),
    ...(cost !== undefined && { cost }),
  }
}

/** The session of a `session.get` reply, with its totals. */
export function historySessionOf(reply: unknown): HistorySession {
  return historyEntryOf(read(historyRow, reply))
}

/** One page of `session.list` with each session's totals, and the cursor of the next page when the service gave one. */
export function historyPageOf(reply: unknown): { sessions: HistorySession[]; next?: string } {
  const page = read(cursor.extend({ data: z.array(historyRow) }), reply)
  return { sessions: page.data.map(historyEntryOf), ...nextOf(page) }
}

/** One page of `message.list`: the usage of its assistant messages, how many messages the page held of any type, and the cursor of the next page when the service gave one. */
export function usagePageOf(reply: unknown): { messages: UsageMessage[]; count: number; next?: string } {
  const page = read(cursor.extend({ data: z.array(row) }), reply)
  const messages = page.data
    .filter((item) => item.type === "assistant")
    .map((item) => usageOf(read(assistantRow, item)))
  return { messages, count: page.data.length, ...nextOf(page) }
}

/** The reply of the experimental statistics route: the fields the usage read uses; a count or an amount that is not a number or is negative is `upstream_error`. */
export function statisticsOf(reply: unknown): Statistics {
  const value = read(statisticsRow, reply)
  return {
    sessions: value.sessions,
    subagents: value.subagents,
    steps: value.steps,
    tokens: countsOf(value.tokens),
    cost: value.cost,
    models: value.models.map((entry) => ({
      model: modelOf(entry.model),
      steps: entry.steps,
      tokens: countsOf(entry.tokens),
      cost: entry.cost,
    })),
  }
}
