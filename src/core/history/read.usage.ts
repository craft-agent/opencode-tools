import { isToolError } from "../errors"
import type { ServiceConnection } from "../service/connect"
import { isLastPage, listed } from "../service/listing"
import { usagePageOf, type HistorySession, type UsageMessage } from "../service/reply.history"
import type { ToolContext } from "../tool"
import { shownPeriod } from "./period"
import { HISTORY_PAGE_SIZE, type CallOf, type HistoryReadOutput } from "./read.schemas"
import { periodSessions } from "./read.sessions"
import { modelMatches } from "./sessions"
import { addMessage, addSession, newTally, usageOf, type SessionGroup, type Tally } from "./usage"

/** How many sessions are read at once: a page of messages comes with their whole content, so a session's read is heavy. */
export const USAGE_CONCURRENCY = 4
/** The time of the call that is left alone: no session is started with less of it, so that the result can be given. */
export const USAGE_RESERVE_MS = 3_000
/** The time limit of every request of a usage read: a page of messages with their content can be large. */
export const USAGE_REQUEST_TIMEOUT_MS = 30_000

/** What a session's read needs of the session. */
type Candidate = {
  session: string
  group: SessionGroup
  /** The oldest creation time that can count: the period's start, or the fork's own when it is later. */
  since: number
}

/** What a session's read found: its own tally, which is joined to the call's only when the read ended, and the messages in the period without usage. */
type SessionRead = { tally: Tally; unread: number }

function candidateOf(session: HistorySession, from: number): Candidate {
  return {
    session: session.id,
    group: { directory: session.directory, kind: session.parentID === undefined ? "root" : "subagent" },
    // The messages a fork copied keep their times: those before the fork itself are its source's.
    since: session.forkedFrom === undefined ? from : Math.max(from, session.time.created),
  }
}

/** Whether the message counts: created in the period and after `since`, written by the agent and on the model asked for, where they are. */
function counts(message: UsageMessage, candidate: Candidate, call: CallOf<"usage">): boolean {
  return (
    message.created >= candidate.since &&
    message.created < call.period.to &&
    (call.agent === undefined || message.agent === call.agent) &&
    (call.model === undefined || modelMatches(call.model, message.model))
  )
}

/**
 * One session's assistant messages, newest first, page by page, until the last
 * page or the page that reaches back before what can count. The cursor carries
 * the order but not the type, and is refused together with an order.
 */
async function readSession(
  service: ServiceConnection,
  candidate: Candidate,
  call: CallOf<"usage">,
): Promise<SessionRead> {
  const tally = newTally(call.groupBy, call.period.timezone)
  let unread = 0
  let cursor: string | undefined
  for (;;) {
    const page = usagePageOf(
      await service.client.message.list({
        sessionID: candidate.session,
        type: "assistant",
        limit: HISTORY_PAGE_SIZE,
        ...(cursor === undefined ? { order: "desc" } : { cursor }),
      }),
    )
    for (const message of page.messages) {
      if (!counts(message, candidate, call)) continue
      // A message with neither usage nor an end is still being written; one that ended without usage, as a step its provider refused, counts with none.
      if (message.tokens === undefined && message.completed === undefined) unread += 1
      else addMessage(tally, message, candidate.group)
    }
    const oldest = page.messages.at(-1)
    if (isLastPage(page, HISTORY_PAGE_SIZE) || (oldest !== undefined && oldest.created < candidate.since)) {
      return { tally, unread }
    }
    cursor = page.next
  }
}

/**
 * Reads the candidates, a few at a time and newest update first, into one
 * tally: a session joins it whole or not at all. What is left unread is the
 * oldest: with less than `USAGE_RESERVE_MS` of the call left no session is
 * started, and each that was not is counted. A session whose read failed is
 * counted too, except one that is gone; the call's own abort ends the call.
 */
async function readCandidates(
  candidates: readonly Candidate[],
  service: ServiceConnection,
  ctx: ToolContext,
  call: CallOf<"usage">,
): Promise<{ tally: Tally; unread: { sessions: number; messages: number } }> {
  const tally = newTally(call.groupBy, call.period.timezone)
  const unread = { sessions: 0, messages: 0 }
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < candidates.length && service.deadline.remaining() >= USAGE_RESERVE_MS) {
      const candidate = candidates[next++]!
      try {
        const read = await readSession(service, candidate, call)
        addSession(tally, read.tally)
        unread.messages += read.unread
      } catch (error) {
        if (ctx.signal?.aborted || !isToolError(error)) throw error
        if (error.code !== "not_found") unread.sessions += 1
      }
    }
  }
  await Promise.all(Array.from({ length: USAGE_CONCURRENCY }, worker))
  unread.sessions += candidates.length - next
  return { tally, unread }
}

/** Method `usage`: the tokens the sessions used in a period, counted from their assistant messages. */
export async function readUsage(
  checked: CallOf<"usage">,
  service: ServiceConnection,
  ctx: ToolContext,
): Promise<HistoryReadOutput> {
  const { period, filters, groupBy, costs } = checked
  const { sessions, more } = await periodSessions(service, ctx, { period, filters })
  const candidates = sessions.map((session) => candidateOf(session, period.from))
  const { tally, unread } = await readCandidates(candidates, service, ctx, checked)
  const { totals, groups } = usageOf(tally, costs)
  const { kept, truncated } = listed(groups)
  const missing = {
    ...(unread.sessions > 0 && { sessions: unread.sessions }),
    ...(unread.messages > 0 && { messages: unread.messages }),
  }
  const hasMissing = Object.keys(missing).length > 0
  return {
    method: "usage",
    service_started: service.started,
    period: shownPeriod(period),
    source: "messages",
    group_by: [...groupBy],
    totals,
    groups: kept,
    total: groups.length,
    truncated,
    ...((hasMissing || more) && { partial: true }),
    ...(hasMissing && { unread: missing }),
    ...(more && { more }),
  }
}
