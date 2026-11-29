import type { ServiceConnection } from "../service/connect"
import { idFits, isLastPage, listed } from "../service/listing"
import { historyPageOf } from "../service/reply.history"
import { MAX_LISTED } from "../service/schemas"
import type { ToolContext } from "../tool"
import { inPeriod, shownPeriod, type Period } from "./period"
import { HISTORY_PAGE_SIZE, MAX_HISTORY_PAGES, type CallOf, type HistoryReadOutput } from "./read.schemas"
import { entryOf, matches, type HistoryEntry, type SessionFilters } from "./sessions"

/** What the service can filter by on the first page of a list; the cursor it gives carries these on. */
function firstPageFilters(filters: SessionFilters) {
  return {
    ...(filters.kind === "root" && { parentID: null }),
    ...(!filters.archived && { archived: false }),
  }
}

/** Whether the page's last session was updated before the period began: the list is newest update first, so nothing after it can be in the period. */
function endsBefore(period: Period, last: { time: { updated: number } } | undefined): boolean {
  return period.from !== undefined && last !== undefined && last.time.updated < period.from
}

/**
 * The sessions of the period that pass the filters, newest update first, as
 * their entries. The service lists newest update first and has no filter by
 * time, so the list is read page by page until its last page, or the page that
 * reaches back before `from`. `more` says it was left before that: after
 * `MAX_HISTORY_PAGES` pages, or, where the period has no start, once more
 * sessions matched than `offset` and the largest list can show.
 */
async function matchedSessions(
  checked: CallOf<"list">,
  service: ServiceConnection,
  ctx: ToolContext,
): Promise<{ matched: HistoryEntry[]; more: boolean }> {
  const { period, filters, offset, titles, costs } = checked
  const matched: HistoryEntry[] = []
  let cursor: string | undefined
  for (let pages = 1; ; pages += 1) {
    const page = historyPageOf(
      await service.client.session.list({
        limit: HISTORY_PAGE_SIZE,
        ...(cursor === undefined ? firstPageFilters(filters) : { cursor }),
      }),
    )
    for (const session of page.sessions) {
      if (inPeriod(period, session.time) && matches(session, filters, ctx.caller)) {
        matched.push(entryOf(session, { caller: ctx.caller, titles, costs }))
      }
    }
    const done = isLastPage({ count: page.sessions.length, next: page.next }, HISTORY_PAGE_SIZE)
    if (done || endsBefore(period, page.sessions.at(-1))) return { matched, more: false }
    // One more than the list can show from `offset`, so that a result that stopped here is always cut and says where to go on.
    const enough = period.from === undefined && matched.length > offset + MAX_LISTED
    if (enough || pages >= MAX_HISTORY_PAGES) return { matched, more: true }
    cursor = page.next
  }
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
