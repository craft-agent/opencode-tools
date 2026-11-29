import { realOrGiven } from "../paths"
import { bindingOf, type Binding } from "../run/binding"
import { LIST_PAGE_SIZE } from "../run/read.schemas"
import { activeSessions, inRun, sessionIfThere } from "../run/tree"
import type { BoundTarget } from "../run/start.target"
import type { ServiceConnection } from "../service/connect"
import { MAX_SHOWN_DIRECTORY } from "../service/directory"
import { isLastPage } from "../service/listing"
import { sessionPageOf, type SessionEntry } from "../service/reply"
import { shown } from "../text"
import type { ToolContext } from "../tool"
import { requireMovable } from "./movable"
import { refused } from "./refusal"

/**
 * The most pages of the worktree's sessions a leave reads: a worktree holds a
 * few runs, not what a person's service may hold. A worktree whose sessions
 * fill more pages than that is refused (`too_many_sessions`), since a leave
 * would remove it from under sessions it never looked at.
 */
export const MAX_SESSION_PAGES = 5

/** A session of the caller's that a leave moves, with the binding it holds. */
export type Mover = { session: SessionEntry; binding: Binding }

/** The sessions that sit in the worktree to leave. */
export type Occupants = {
  /** The caller's own, which a leave moves: the named session last. */
  movers: Mover[]
  /** How many are another caller's or a person's own, and stay where they are. */
  leftBehind: number
}

/**
 * The top-level sessions the service lists for `directory`, for at most
 * `MAX_SESSION_PAGES` pages, each read once the one before was not the last;
 * `more` says the pages ran out before the last of the list.
 */
async function sessionsIn(
  service: ServiceConnection,
  directory: string,
): Promise<{ sessions: SessionEntry[]; more: boolean }> {
  const sessions: SessionEntry[] = []
  let cursor: string | undefined
  let last = false
  for (let pages = 0; pages < MAX_SESSION_PAGES && !last; pages += 1) {
    const page = sessionPageOf(
      await service.client.session.list({
        directory,
        parentID: null,
        limit: LIST_PAGE_SIZE,
        ...(cursor !== undefined && { cursor }),
      }),
    )
    sessions.push(...page.sessions)
    cursor = page.next
    last = isLastPage({ count: page.sessions.length, next: page.next }, LIST_PAGE_SIZE)
  }
  return { sessions, more: !last }
}

/**
 * Refuses a leave while a session runs in `directory`, whoever it belongs to,
 * or a session that belongs to the run of one of `roots` (a session there and
 * the subagents it started): reason `running`.
 */
async function refuseRunningInWorktree(
  service: ServiceConnection,
  directory: string,
  roots: readonly SessionEntry[],
): Promise<void> {
  const active = await activeSessions(service)
  const known = new Map(active.map((entry) => [entry.id, entry]))
  const lookup = async (id: string) => known.get(id) ?? (await sessionIfThere(service, id))
  for (const entry of active) {
    let running = (await realOrGiven(entry.directory)) === directory
    for (const root of roots) {
      if (!running) running = await inRun(entry, root.id, lookup)
    }
    if (running) {
      throw refused(
        "running",
        `A session is running in ${shown(directory, MAX_SHOWN_DIRECTORY)}, or in the run of a session there; leaving needs them idle.`,
      )
    }
  }
}

/**
 * The sessions in the worktree of `target`: none may run (`running`), the
 * service must have no more of them than a leave reads (`too_many_sessions`:
 * `MAX_SESSION_PAGES` pages of `LIST_PAGE_SIZE`), the caller's own are the
 * ones to move, each of which must be movable (`requireMovable`), and every
 * other is only counted. The named session is among the caller's whether or
 * not the service lists it under this spelling of the directory.
 */
export async function occupantsOf(
  service: ServiceConnection,
  target: BoundTarget,
  ctx: ToolContext,
): Promise<Occupants> {
  const { session, binding, worktree } = target
  const listed = await sessionsIn(service, worktree.directory)
  const others = listed.sessions.filter((entry) => entry.id !== session.id)
  await refuseRunningInWorktree(service, worktree.directory, [session, ...others])
  if (listed.more) {
    const read = MAX_SESSION_PAGES * LIST_PAGE_SIZE
    throw refused(
      "too_many_sessions",
      `${shown(worktree.directory, MAX_SHOWN_DIRECTORY)} holds more sessions than a leave reads (${read}), so none was moved; remove the sessions that are no longer needed, or move them by other means, first.`,
    )
  }

  const movers: Mover[] = []
  let leftBehind = 0
  for (const entry of others) {
    const held = bindingOf(entry.metadata)
    if (held?.caller === ctx.caller && entry.parentID === undefined) movers.push({ session: entry, binding: held })
    else leftBehind += 1
  }
  movers.push({ session, binding })
  for (const mover of movers) await requireMovable(service, mover.session, ctx)
  return { movers, leftBehind }
}
