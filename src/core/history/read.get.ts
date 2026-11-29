import type { ServiceConnection } from "../service/connect"
import { idFits, isLastPage, listed } from "../service/listing"
import { historyPageOf, historySessionOf, type HistorySession } from "../service/reply.history"
import type { ToolContext } from "../tool"
import { HISTORY_PAGE_SIZE, MAX_TREE_SESSIONS, type CallOf, type HistoryReadOutput } from "./read.schemas"
import { entryOf } from "./sessions"

/**
 * The sessions below `rootId` at any depth: each session of the tree in turn is
 * asked for its children, a page at a time. The reading stops at
 * `MAX_TREE_SESSIONS` sessions found, which `more` says: the tree may go on.
 */
async function subagentsOf(
  service: ServiceConnection,
  rootId: string,
): Promise<{ found: HistorySession[]; more: boolean }> {
  const found: HistorySession[] = []
  const seen = new Set([rootId])
  const parents = [rootId]
  for (const parentID of parents) {
    let cursor: string | undefined
    do {
      const page = historyPageOf(
        await service.client.session.list({
          parentID,
          limit: HISTORY_PAGE_SIZE,
          ...(cursor !== undefined && { cursor }),
        }),
      )
      for (const child of page.sessions) {
        // The service's own data: a session that names itself or an ancestor as its parent must not be followed twice.
        if (seen.has(child.id)) continue
        seen.add(child.id)
        found.push(child)
        parents.push(child.id)
        if (found.length >= MAX_TREE_SESSIONS) return { found, more: true }
      }
      cursor = isLastPage({ count: page.sessions.length, next: page.next }, HISTORY_PAGE_SIZE) ? undefined : page.next
    } while (cursor !== undefined)
  }
  return { found, more: false }
}

/** Method `get`: one session of any caller, and the sessions below it, oldest created first. */
export async function readGet(
  checked: CallOf<"get">,
  service: ServiceConnection,
  ctx: ToolContext,
): Promise<HistoryReadOutput> {
  const options = { caller: ctx.caller, titles: checked.titles, costs: checked.costs }
  const root = historySessionOf(await service.client.session.get({ sessionID: checked.session }))
  const { found, more } = await subagentsOf(service, root.id)
  const entries = found
    .sort((a, b) => a.time.created - b.time.created)
    .map((session) => entryOf(session, options))
    .filter((entry) => idFits(entry.session))
  const { kept } = listed(entries)
  return {
    method: "get",
    service_started: service.started,
    session: entryOf(root, options),
    subagents: kept,
    total: found.length,
    truncated: kept.length < found.length,
    ...(more && { more }),
  }
}
