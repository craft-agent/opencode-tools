import type { ServiceConnection } from "../service/connect"
import { idFits, listed } from "../service/listing"
import { MAX_LISTED } from "../service/schemas"
import type { ToolContext } from "../tool"
import { shownPeriod } from "./period"
import type { CallOf, HistoryReadOutput } from "./read.schemas"
import { periodSessions } from "./read.sessions"
import { entryOf, type HistoryEntry } from "./sessions"

/**
 * The sessions of the period that pass the filters, newest update first, as
 * their entries. `more` says the list was left before its end: after
 * `MAX_HISTORY_PAGES` pages, or, where the period has no start, once more
 * sessions matched than `offset` and the largest list can show.
 */
async function matchedSessions(
  checked: CallOf<"list">,
  service: ServiceConnection,
  ctx: ToolContext,
): Promise<{ matched: HistoryEntry[]; more: boolean }> {
  const { period, filters, offset, titles, costs } = checked
  const { sessions, more } = await periodSessions(service, ctx, {
    period,
    filters,
    // One more than the list can show from `offset`, so that a result that stopped here is always cut and says where to go on.
    enough: (matched) => period.from === undefined && matched > offset + MAX_LISTED,
  })
  return { matched: sessions.map((session) => entryOf(session, { caller: ctx.caller, titles, costs })), more }
}

/**
 * The entries a result keeps of what follows the offset, and how many of them
 * were looked at: those kept, and those left out for an id that cannot be used
 * again, so that `next_offset` moves past all of them.
 */
function keptOf(window: readonly HistoryEntry[]): { kept: HistoryEntry[]; looked: number } {
  const fitting = window.flatMap((entry, index) => (idFits(entry.session) ? [{ entry, index }] : []))
  const { kept, truncated } = listed(fitting.map(({ entry }) => entry))
  if (!truncated) return { kept, looked: window.length }
  const stopped = fitting[kept.length]!.index
  // An entry that alone is over the size limit is passed over too, so that `next_offset` never stays where it was.
  return { kept, looked: kept.length === 0 ? stopped + 1 : stopped }
}

/** Method `list`: the sessions of a period, whoever made them, newest update first. */
export async function readList(
  checked: CallOf<"list">,
  service: ServiceConnection,
  ctx: ToolContext,
): Promise<HistoryReadOutput> {
  const { period, offset } = checked
  const { matched, more } = await matchedSessions(checked, service, ctx)
  const window = matched.slice(offset)
  const { kept, looked } = keptOf(window)
  const truncated = kept.length < window.length
  return {
    method: "list",
    service_started: service.started,
    ...((period.from !== undefined || period.to !== undefined) && { period: shownPeriod(period) }),
    sessions: kept,
    total: matched.length,
    offset,
    ...(truncated && { next_offset: offset + looked }),
    truncated,
    ...(more && { more }),
  }
}
