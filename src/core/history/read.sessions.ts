import type { ServiceConnection } from "../service/connect"
import { isLastPage } from "../service/listing"
import { historyPageOf, type HistorySession } from "../service/reply.history"
import type { ToolContext } from "../tool"
import { inPeriod, type Period } from "./period"
import { HISTORY_PAGE_SIZE, MAX_HISTORY_PAGES } from "./read.schemas"
import { matches, type SessionFilters } from "./sessions"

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
 * The sessions of the period that pass the filters, newest update first. The
 * service lists newest update first and has no filter by time, so the list is
 * read page by page until its last page, or the page that reaches back before
 * `from`. `more` says it was left before that: after `MAX_HISTORY_PAGES`
 * pages, or once `enough` of the sessions that matched so far says so.
 */
export async function periodSessions(
  service: ServiceConnection,
  ctx: Pick<ToolContext, "caller">,
  read: { period: Period; filters: SessionFilters; enough?: (matched: number) => boolean },
): Promise<{ sessions: HistorySession[]; more: boolean }> {
  const { period, filters, enough } = read
  const sessions: HistorySession[] = []
  let cursor: string | undefined
  for (let pages = 1; ; pages += 1) {
    const page = historyPageOf(
      await service.client.session.list({
        limit: HISTORY_PAGE_SIZE,
        ...(cursor === undefined ? firstPageFilters(filters) : { cursor }),
      }),
    )
    for (const session of page.sessions) {
      if (inPeriod(period, session.time) && matches(session, filters, ctx.caller)) sessions.push(session)
    }
    const done = isLastPage({ count: page.sessions.length, next: page.next }, HISTORY_PAGE_SIZE)
    if (done || endsBefore(period, page.sessions.at(-1))) return { sessions, more: false }
    if (enough?.(sessions.length) || pages >= MAX_HISTORY_PAGES) return { sessions, more: true }
    cursor = page.next
  }
}
