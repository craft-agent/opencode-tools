import { isToolError } from "../errors"
import type { ServiceConnection } from "../service/connect"
import { statisticsOf, type Statistics, type UsageSums } from "../service/reply.history"
import type { ToolContext } from "../tool"
import { addDays, dayOf, daysBetween, partOfDay, shownPeriod } from "./period"
import type { CallOf, HistoryReadOutput } from "./read.schemas"
import { USAGE_CONCURRENCY, USAGE_RESERVE_MS } from "./read.usage"
import { addGroup, addTotals, modelValue, newTally, shownUsage, type GroupField, type Sums, type Tally } from "./usage"

/** The fields the statistics can group by: by model, they split a range themselves; by day, each day is a request of its own. */
const STATISTICS_FIELDS: readonly GroupField[] = ["model", "day"]

/** Whether the statistics can answer the call: nothing is filtered and every group field is one of theirs. */
function answers(call: CallOf<"usage">): boolean {
  const { filters, agent, model, groupBy } = call
  return (
    filters.directory === undefined &&
    filters.kind === "all" &&
    !filters.own &&
    agent === undefined &&
    model === undefined &&
    groupBy.every((field) => STATISTICS_FIELDS.includes(field))
  )
}

function sumsOf({ steps, tokens, cost }: UsageSums): Sums {
  return { messages: steps, tokens, cost }
}

/** The statistics of `range`, with no tool usage, which no result of the history holds. */
async function statisticsFor(service: ServiceConnection, range: { from: number; to: number }): Promise<Statistics> {
  return statisticsOf(await service.client.experimental.session.stats({ ...range, tools: "none" }))
}

/** Adds what one request found as groups: one for each model, the variants of a model added together, or one for the whole when the groups have no model. A request with no step makes none. */
function addGroups(tally: Tally, statistics: Statistics, day?: string): void {
  const dayValue = day === undefined ? {} : { day }
  if (tally.groupBy.includes("model")) {
    for (const entry of statistics.models)
      addGroup(tally, { ...dayValue, model: modelValue(entry.model) }, sumsOf(entry))
  } else if (statistics.steps > 0) {
    addGroup(tally, dayValue, sumsOf(statistics))
  }
}

/**
 * Reads the days of the period, newest first, `USAGE_CONCURRENCY` at a time,
 * each for the part of it that lies in the period: one request for each,
 * counted into the tally whole or not at all. With less than
 * `USAGE_RESERVE_MS` of the call left no day is started, so what is left
 * unread is the oldest. Returns how many days were not read: those not
 * started and those whose request failed; the call's own abort ends the call.
 */
async function readDays(
  tally: Tally,
  call: CallOf<"usage">,
  service: ServiceConnection,
  ctx: ToolContext,
): Promise<number> {
  const { period } = call
  const last = dayOf(period.to - 1, period.timezone)
  const total = daysBetween(dayOf(period.from, period.timezone), last)
  let started = 0
  let failed = 0
  const worker = async (): Promise<void> => {
    while (started < total && service.deadline.remaining() >= USAGE_RESERVE_MS) {
      const day = addDays(last, -started++)
      const range = partOfDay(day, period)
      if (range === undefined) continue
      try {
        addGroups(tally, await statisticsFor(service, range), day)
      } catch (error) {
        if (ctx.signal?.aborted || !isToolError(error)) throw error
        failed += 1
      }
    }
  }
  await Promise.all(Array.from({ length: USAGE_CONCURRENCY }, worker))
  return failed + total - started
}

/**
 * Method `usage` read from the service's own statistics, where they can
 * answer (`answers`): one request for the whole period gives the totals, and,
 * when the groups have no day, the groups too; with `day` in the groups, one
 * request for each day gives its groups. `undefined` where they cannot answer,
 * and where the request for the whole period failed for any reason but the
 * call's own abort, such as a service without the route: the usage is then read
 * from the messages, and a service that fails in general fails that read too.
 */
export async function readStatistics(
  call: CallOf<"usage">,
  service: ServiceConnection,
  ctx: ToolContext,
): Promise<HistoryReadOutput | undefined> {
  if (!answers(call)) return undefined
  const { period, groupBy, costs } = call
  let whole: Statistics
  try {
    whole = await statisticsFor(service, period)
  } catch (error) {
    if (ctx.signal?.aborted || !isToolError(error)) throw error
    return undefined
  }
  const tally = newTally(groupBy, period.timezone)
  addTotals(tally, sumsOf(whole), whole.sessions + whole.subagents)
  let unreadDays = 0
  if (groupBy.includes("day")) unreadDays = await readDays(tally, call, service, ctx)
  else addGroups(tally, whole)
  return {
    method: "usage",
    service_started: service.started,
    period: shownPeriod(period),
    source: "statistics",
    group_by: [...groupBy],
    ...shownUsage(tally, costs),
    ...(unreadDays > 0 && { partial: true, unread: { days: unreadDays } }),
  }
}
